//! Plans the removal of one Claude Code session.
//!
//! Claude Code has no command for this; its documentation says transcript
//! files may simply be deleted. agentropy does not delete: it *moves* the
//! session's files into its trash, from where they can be put back.
//!
//! What belongs to a session `<id>`:
//!
//! ```text
//! projects/<folder>/<id>.jsonl      the conversation
//! projects/<folder>/<id>/           subagent transcripts, saved tool output
//! file-history/<id>/                checkpoint snapshots (for rewind)
//! session-env/<id>/  tasks/<id>/  debug/<id>.txt
//! ```
//!
//! Two refusals keep a live conversation from being pulled out from under
//! Claude Code: the session is registered as open, or its transcript was
//! written to moments ago.

use std::path::PathBuf;

use super::layout::Layout;
use super::purge::megabytes;
use super::running::live_sessions;
use crate::fsutil::{dir_stats, modified_ms, name_of, path_string};
use crate::host::Host;
use crate::model::Entity;
use crate::safety::{ChangePlan, FileOp, PlanError, TRASH_DAYS};

/// A transcript written to this recently may belong to a session that is
/// still running, even if it is not registered as open.
const RECENT_MS: i64 = 2 * 60 * 1000;

/// Session ids become folder names below, so anything that is not a plain
/// name (a path separator, `..`) must never be used that way.
fn is_plain_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub(super) fn plan(host: &Host, session: &Entity) -> Result<ChangePlan, PlanError> {
    let layout = Layout::resolve(host);
    let transcript = PathBuf::from(&session.source.path);
    if !transcript.is_file() {
        return Err(PlanError::NothingToDo(
            "This session's transcript is already gone. Rescan to refresh the list.".to_string(),
        ));
    }
    let session_id = session
        .attrs
        .get("sessionId")
        .and_then(|id| id.as_str())
        .unwrap_or_default()
        .to_string();

    if let Some(open) = live_sessions(host, &layout)
        .iter()
        .find(|open| !session_id.is_empty() && open.session_id.as_deref() == Some(&session_id))
    {
        return Err(PlanError::Blocked(format!(
            "This session is open in Claude Code right now (process {}). Close it, rescan, and try again.",
            open.pid
        )));
    }
    if let Some(modified) = modified_ms(&transcript) {
        let age = host.now_ms() - modified;
        if (0..RECENT_MS).contains(&age) {
            return Err(PlanError::Blocked(
                "This session was written to less than two minutes ago, so it may still be open. Try again shortly."
                    .to_string(),
            ));
        }
    }

    // The transcript, plus whatever else carries this session's id. A copy
    // Claude Code set aside (`<id>.orphaned-…jsonl`) owns nothing else.
    let mut paths = vec![transcript.clone()];
    let set_aside = name_of(&transcript).contains(".orphaned-");
    if !set_aside && is_plain_id(&session_id) {
        let config = &layout.config_dir;
        let mut companions = Vec::new();
        if let Some(folder) = transcript.parent() {
            companions.push(folder.join(&session_id));
        }
        companions.push(config.join("file-history").join(&session_id));
        companions.push(config.join("session-env").join(&session_id));
        companions.push(config.join("tasks").join(&session_id));
        companions.push(config.join("debug").join(format!("{session_id}.txt")));
        paths.extend(companions.into_iter().filter(|path| path.exists()));
    }

    let (mut bytes, mut files) = (0u64, 0u64);
    for path in &paths {
        let stats = dir_stats(path);
        bytes += stats.bytes;
        files += stats.files;
    }

    let mut warnings = vec![
        "Until you restore it, this session cannot be resumed or rewound in Claude Code."
            .to_string(),
        "Prompts you typed in this session stay in Claude Code's prompt recall (history.jsonl)."
            .to_string(),
    ];
    if session.attrs.get("startedFrom").and_then(|v| v.as_str()) == Some("claude-desktop") {
        warnings.push(
            "This session was started in the Claude desktop app. It may stay in that app's list, but will no longer open there."
                .to_string(),
        );
    }

    Ok(ChangePlan {
        summary: format!("Delete session {}", session.name),
        steps: vec![
            format!(
                "Move the conversation and its files ({files} file(s), {}) to agentropy's trash for {TRASH_DAYS} days.",
                megabytes(bytes)
            ),
            "Nothing else is changed. Your project files are not touched.".to_string(),
        ],
        ops: paths
            .iter()
            .map(|path| FileOp::Trash {
                path: path_string(path),
            })
            .collect(),
        warnings,
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}

#[cfg(test)]
mod tests {
    use super::is_plain_id;

    #[test]
    fn only_plain_names_count_as_session_ids() {
        assert!(is_plain_id("33333333-3333-4333-8333-333333333333"));
        assert!(is_plain_id("agent_7"));
        for unsafe_id in ["", "..", ".", "a/b", "a\\b", "../x", "C:", "x y"] {
            assert!(!is_plain_id(unsafe_id), "{unsafe_id:?} must be refused");
        }
    }
}
