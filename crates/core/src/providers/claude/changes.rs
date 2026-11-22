//! Noticing that something a scan reads was changed on disk.
//!
//! agentropy shows what the last scan found. Claude Code, an editor or a
//! `git pull` change the same files behind its back, and acting on a list
//! that is out of date is how the wrong hook gets removed. The window asks
//! for this fingerprint every few seconds and scans again when it differs
//! from the one taken with the last scan.
//!
//! It has to be cheap, and it has to stand still while nothing that matters
//! changes. So it looks at file sizes and modification times, never at
//! content, with two exceptions that follow from how Claude Code works:
//!
//! - `~/.claude.json` is rewritten all the time by any running session. Only
//!   the parts a scan uses are taken from it: the list of projects and the
//!   MCP servers. It is read again only when its size or time changed, and a
//!   reading that lands in the middle of a rewrite counts as no change.
//! - A transcript grows with every message of a running session. Only the
//!   names of the transcripts count, so a new or a removed session is
//!   noticed and a growing one is not.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use serde_json::Value;

use super::layout::Layout;
use crate::fsutil::{children, dir_stats, fnv1a, name_of, path_string};
use crate::host::Host;
use crate::model::{Entity, Kind};

/// The parts of a project's `.claude` folder that a scan reads. The folder
/// can also hold whole copies of the repository (`worktrees`), which are not
/// walked.
const PROJECT_FOLDERS: &[&str] = &["skills", "agents", "commands", "rules"];
const PROJECT_FILES: &[&str] = &["settings.json", "settings.local.json"];

fn note(seen: &mut String, label: &str, path: &Path) {
    let stats = dir_stats(path);
    seen.push_str(&format!(
        "{label}|{}|{}|{}|{:?}\n",
        path_string(path),
        stats.bytes,
        stats.files,
        stats.newest
    ));
}

pub(super) fn fingerprint(host: &Host, entities: &[Entity]) -> String {
    let layout = Layout::resolve(host);
    let config = &layout.config_dir;
    let mut seen = String::new();

    for name in ["settings.json", "CLAUDE.md"] {
        note(&mut seen, "file", &config.join(name));
    }
    for name in ["skills", "agents", "commands", "rules"] {
        note(&mut seen, "folder", &config.join(name));
    }
    note(
        &mut seen,
        "plugins",
        &config.join("plugins").join("installed_plugins.json"),
    );
    if let Some(managed) = &layout.managed_dir {
        note(&mut seen, "managed", &managed.join("managed-settings.json"));
    }
    for dir in &layout.desktop_dirs {
        note(
            &mut seen,
            "desktop",
            &dir.join("claude_desktop_config.json"),
        );
    }

    // Which sessions exist, not how long they have become.
    for folder in children(&config.join("projects")) {
        seen.push_str(&name_of(&folder));
        for file in children(&folder) {
            let name = name_of(&file);
            if name.ends_with(".jsonl") {
                seen.push('|');
                seen.push_str(&name);
            }
        }
        seen.push('\n');
    }

    // From the state file: only what a scan takes from it.
    seen.push_str(&state_file_parts(host, &layout.state_file));

    for project in entities.iter().filter(|e| e.kind == Kind::Project) {
        let Some(dir) = host.project_dir(&project.source.path) else {
            seen.push_str(&format!("gone|{}\n", project.source.path));
            continue;
        };
        for name in ["CLAUDE.md", "CLAUDE.local.md", ".mcp.json"] {
            note(&mut seen, "file", &dir.join(name));
        }
        let claude = dir.join(".claude");
        for name in PROJECT_FOLDERS {
            note(&mut seen, "folder", &claude.join(name));
        }
        for name in PROJECT_FILES {
            note(&mut seen, "file", &claude.join(name));
        }
    }
    fnv1a(&seen)
}

/// What the state file gave when it was last read whole, and the size and
/// time it had then.
struct StateSeen {
    file: PathBuf,
    bytes: u64,
    modified: SystemTime,
    parts: String,
}

static STATE_SEEN: Mutex<Option<StateSeen>> = Mutex::new(None);

/// What a scan takes from the state file, as text.
///
/// The file can be large and this is asked every few seconds, so it is read
/// again only when its size or time changed. Claude Code rewrites it while a
/// session runs, and a reading can land in the middle of that: for a moment
/// the file is cut short or cannot be opened. What it held just before still
/// stands then, so a half-written file is not taken for a change.
fn state_file_parts(host: &Host, file: &Path) -> String {
    let stamp = std::fs::metadata(file)
        .ok()
        .and_then(|meta| Some((meta.len(), meta.modified().ok()?)));
    let mut seen = STATE_SEEN
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let before = seen.as_ref().filter(|before| before.file == file);
    if let (Some(before), Some((bytes, modified))) = (before, stamp)
        && before.bytes == bytes
        && before.modified == modified
    {
        return before.parts.clone();
    }
    let last_whole = before.map(|before| before.parts.clone());
    match host.read_json(file) {
        Ok(Some(state)) => {
            let parts = state_parts(&state);
            *seen = stamp.map(|(bytes, modified)| StateSeen {
                file: file.to_path_buf(),
                bytes,
                modified,
                parts: parts.clone(),
            });
            parts
        }
        // The file is not there: nothing is taken from it.
        Ok(None) => {
            if last_whole.is_some() {
                *seen = None;
            }
            String::new()
        }
        Err(_) => last_whole.unwrap_or_default(),
    }
}

/// A value as text, with the keys of every object in order. Claude Code can
/// write the same servers back with their keys in another order, and that is
/// not a change.
fn in_key_order(value: &Value, out: &mut String) {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            out.push('{');
            for key in keys {
                out.push_str(&format!("{key:?}:"));
                in_key_order(&map[key.as_str()], out);
                out.push(',');
            }
            out.push('}');
        }
        Value::Array(items) => {
            out.push('[');
            for item in items {
                in_key_order(item, out);
                out.push(',');
            }
            out.push(']');
        }
        other => out.push_str(&other.to_string()),
    }
}

fn state_parts(state: &Value) -> String {
    let mut parts = String::new();
    if let Some(servers) = state.get("mcpServers") {
        in_key_order(servers, &mut parts);
    }
    if let Some(projects) = state.get("projects").and_then(Value::as_object) {
        let mut lines: Vec<String> = projects
            .iter()
            .map(|(key, project)| {
                let mut line = key.clone();
                if let Some(servers) = project.get("mcpServers") {
                    line.push('|');
                    in_key_order(servers, &mut line);
                }
                line
            })
            .collect();
        lines.sort();
        for line in lines {
            parts.push('\n');
            parts.push_str(&line);
        }
    }
    parts
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::state_parts;

    #[test]
    fn the_same_servers_in_another_order_read_the_same() {
        let one: serde_json::Value = serde_json::from_str(
            r#"{"mcpServers":{"a":{"command":"x","args":["1","2"]},"b":{"url":"u"}},
                "projects":{"C:/one":{"mcpServers":{"p":{"command":"y"}}},"C:/two":{}}}"#,
        )
        .unwrap();
        let other: serde_json::Value = serde_json::from_str(
            r#"{"projects":{"C:/two":{},"C:/one":{"mcpServers":{"p":{"command":"y"}}}},
                "mcpServers":{"b":{"url":"u"},"a":{"args":["1","2"],"command":"x"}}}"#,
        )
        .unwrap();
        assert_eq!(state_parts(&one), state_parts(&other));
    }

    #[test]
    fn what_a_scan_reads_still_counts() {
        let base = json!({ "mcpServers": { "a": { "command": "x", "args": ["1", "2"] } } });
        let parts = state_parts(&base);
        // The order of a list is part of what it says.
        let turned = json!({ "mcpServers": { "a": { "command": "x", "args": ["2", "1"] } } });
        assert_ne!(state_parts(&turned), parts);
        let renamed = json!({ "mcpServers": { "b": { "command": "x", "args": ["1", "2"] } } });
        assert_ne!(state_parts(&renamed), parts);
        let with_project = json!({
            "mcpServers": { "a": { "command": "x", "args": ["1", "2"] } },
            "projects": { "C:/one": {} }
        });
        assert_ne!(state_parts(&with_project), parts);
        // Counters and the like are not read by a scan.
        let busy = json!({
            "numStartups": 7,
            "mcpServers": { "a": { "command": "x", "args": ["1", "2"] } }
        });
        assert_eq!(state_parts(&busy), parts);
    }
}
