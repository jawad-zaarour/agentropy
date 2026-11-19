//! Plans the removal of Claude Code's records of one project.
//!
//! The removal itself is done by Claude Code's own command, `claude purge`,
//! which knows its file formats and takes its own locks on `~/.claude.json`.
//! agentropy adds what that command lacks:
//!
//! - a restorable copy of the transcripts and notes, kept in the trash first;
//! - a refusal when a session is open in the project;
//! - a warning when the transcript folder is shared with another project.
//!   Folder names are a lossy encoding of the path (`C:\a\b-c` and `C:\a\b\c`
//!   share one), and the purge removes the whole folder.
//!
//! The project's own folder and the files in it are never involved.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use super::layout::Layout;
use super::running::live_sessions;
use crate::fsutil::{dir_stats, path_string};
use crate::host::Host;
use crate::model::{Entity, Kind, Scope};
use crate::paths::project_key;
use crate::safety::{Change, ChangePlan, FileOp, PlanError, TRASH_DAYS};

pub(super) fn plan(
    host: &Host,
    change: &Change,
    entities: &[Entity],
) -> Result<ChangePlan, PlanError> {
    let Change::Delete { entity_ids } = change else {
        return Err(PlanError::Unsupported(
            "Creating and editing items arrives in v0.2.".to_string(),
        ));
    };
    let [entity_id] = entity_ids.as_slice() else {
        return Err(PlanError::Unsupported(
            "Delete one project at a time.".to_string(),
        ));
    };
    let project = entities
        .iter()
        .find(|entity| &entity.id == entity_id)
        .ok_or_else(|| {
            PlanError::NothingToDo(
                "This item is no longer in the inventory. Rescan and try again.".to_string(),
            )
        })?;
    if project.kind != Kind::Project {
        return Err(PlanError::Unsupported(
            "Only projects can be deleted in this version. Other kinds arrive in v0.2.".to_string(),
        ));
    }
    let key = project.project.clone().unwrap_or_default();
    let path = project.source.path.clone();
    let layout = Layout::resolve(host);

    if let Some(session) = live_sessions(host, &layout)
        .iter()
        .find(|session| session.project.as_deref() == Some(key.as_str()))
    {
        return Err(PlanError::Blocked(format!(
            "A Claude Code session is open in this project (process {}). Close it, rescan, and try again.",
            session.pid
        )));
    }

    let program = host
        .find_program(&layout.cli_candidates, "claude")
        .ok_or_else(|| {
            PlanError::Unsupported(
                "Claude Code's command-line tool (claude) was not found, and it is the tool that removes project records."
                    .to_string(),
            )
        })?;

    // Ask Claude Code what it would remove. This changes nothing.
    let preview = host
        .run(&program, &["purge", &path, "--dry-run"])
        .map_err(|error| PlanError::Tool(format!("Could not start Claude Code: {error}")))?;
    if !preview.success {
        let said = preview.text();
        return Err(if said.contains("No Claude Code project data found") {
            PlanError::NothingToDo(
                "Claude Code has no records left for this project. Rescan to refresh the list."
                    .to_string(),
            )
        } else {
            PlanError::Tool(format!("Claude Code could not prepare the removal: {said}"))
        });
    }
    let preview_text = preview.text();

    // The folders that will be removed: the ones Claude Code names, plus the
    // ones agentropy knows hold this project's sessions.
    // The real purge also lists per-session folders such as `file-history/<id>`,
    // so anything inside Claude Code's own data folder is accepted.
    let projects_root = project_key(&path_string(&layout.config_dir), host.os);
    let mut folders: Vec<PathBuf> = Vec::new();
    let mut folder_keys: BTreeSet<String> = BTreeSet::new();
    let mut add_folder = |folder: PathBuf| -> Result<(), PlanError> {
        let folder_key = project_key(&path_string(&folder), host.os);
        if !folder_key.starts_with(&format!("{projects_root}/")) {
            return Err(PlanError::Tool(format!(
                "Claude Code plans to remove a folder outside its transcript store ({}). agentropy stopped; nothing was changed.",
                path_string(&folder)
            )));
        }
        if folder.is_dir() && folder_keys.insert(folder_key) {
            folders.push(folder);
        }
        Ok(())
    };
    for line in preview_text.lines() {
        if let Some(folder) = line.trim().strip_prefix("dir:") {
            add_folder(PathBuf::from(folder.trim()))?;
        }
    }
    let sessions: Vec<&Entity> = entities
        .iter()
        .filter(|entity| entity.kind == Kind::Session)
        .collect();
    for session in &sessions {
        if session.project.as_deref() == Some(key.as_str())
            && let Some(folder) = Path::new(&session.source.path).parent()
        {
            add_folder(folder.to_path_buf())?;
        }
    }

    // Everything inside those folders goes, whoever it belongs to.
    let in_folders = |entity: &Entity| {
        Path::new(&entity.source.path)
            .parent()
            .is_some_and(|folder| folder_keys.contains(&project_key(&path_string(folder), host.os)))
    };
    let removed_sessions: Vec<&Entity> = sessions
        .iter()
        .copied()
        .filter(|session| in_folders(session))
        .collect();
    let other_projects: BTreeSet<String> = removed_sessions
        .iter()
        .filter_map(|session| session.project.clone())
        .filter(|other| *other != key)
        .collect();
    let others_sessions = removed_sessions
        .iter()
        .filter(|session| session.project.as_deref() != Some(key.as_str()))
        .count();

    let mut ops: Vec<FileOp> = Vec::new();
    let mut kept_bytes = 0u64;
    for folder in &folders {
        kept_bytes += dir_stats(folder).bytes;
        ops.push(FileOp::Backup {
            path: path_string(folder),
        });
    }
    // Checkpoint snapshots for the same sessions are removed by the purge too.
    for session in &removed_sessions {
        let Some(session_id) = session.attrs.get("sessionId").and_then(|id| id.as_str()) else {
            continue;
        };
        let history = layout.config_dir.join("file-history").join(session_id);
        let already_kept = folder_keys.contains(&project_key(&path_string(&history), host.os));
        if history.is_dir() && !already_kept {
            kept_bytes += dir_stats(&history).bytes;
            ops.push(FileOp::Backup {
                path: path_string(&history),
            });
        }
    }
    let reversible = !ops.is_empty();
    ops.push(FileOp::RunTool {
        program,
        args: vec!["purge".to_string(), path.clone(), "--yes".to_string()],
    });

    let mut steps = Vec::new();
    if reversible {
        steps.push(format!(
            "Keep a copy of {} session(s) and their notes ({}) in agentropy's trash for {TRASH_DAYS} days.",
            removed_sessions.len(),
            megabytes(kept_bytes)
        ));
    }
    steps.push(
        "Ask Claude Code to remove its records of this project: sessions, notes, prompt history and the entry in its project list."
            .to_string(),
    );
    steps.push(format!(
        "Your project folder ({path}) and the files in it are not touched."
    ));

    let mut warnings = Vec::new();
    let mut confirm_word = None;
    if !other_projects.is_empty() {
        let names: Vec<String> = other_projects
            .iter()
            .map(|other| display_of(entities, other))
            .collect();
        warnings.push(format!(
            "This transcript folder is shared with another project: {}. Claude Code removes the whole folder, so {} session(s) of that project are removed too. They are included in the trash copy.",
            names.join(", "),
            others_sessions
        ));
        confirm_word = Some(project.name.clone());
    }
    let local_servers: Vec<&str> = entities
        .iter()
        .filter(|entity| {
            entity.kind == Kind::McpServer
                && entity.scope == Scope::ProjectLocal
                && entity.project.as_deref() == Some(key.as_str())
        })
        .map(|entity| entity.name.as_str())
        .collect();
    if !local_servers.is_empty() {
        warnings.push(format!(
            "MCP servers set up only for this project are removed and are not kept in the trash: {}.",
            local_servers.join(", ")
        ));
    }
    warnings.push(
        "The prompt history and the project-list entry cannot be restored from the trash."
            .to_string(),
    );

    Ok(ChangePlan {
        summary: format!("Delete Claude Code's records of {}", project.name),
        steps,
        ops,
        warnings,
        tool_preview: Some(preview_text),
        reversible,
        confirm_word,
    })
}

fn display_of(entities: &[Entity], key: &str) -> String {
    entities
        .iter()
        .find(|entity| entity.kind == Kind::Project && entity.project.as_deref() == Some(key))
        .map(|entity| entity.source.path.clone())
        .unwrap_or_else(|| key.to_string())
}

fn megabytes(bytes: u64) -> String {
    if bytes < 1024 * 1024 {
        format!("{:.0} KB", (bytes as f64 / 1024.0).ceil())
    } else {
        format!("{:.1} MB", bytes as f64 / 1_048_576.0)
    }
}
