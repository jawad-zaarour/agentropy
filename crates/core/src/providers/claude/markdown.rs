//! Shared helpers for creating, editing, and resolving markdown-based items
//! (skills, subagents, rules, CLAUDE.md, and commands) inside Claude Code.

use std::fs;
use std::path::{Path, PathBuf};

use super::Own;
use super::layout::Layout;
use crate::fsutil::{content_hash, name_of, path_string};
use crate::host::Host;
use crate::model::{Entity, Kind, Scope};
use crate::safety::{ChangePlan, FileOp, PlanError, TRASH_DAYS};

/// Validate and normalise a slug (for a skill folder or agent `.md` file name).
pub(super) fn validate_slug(raw: &str, what: &str) -> Result<String, PlanError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(PlanError::Blocked(format!("{what} name cannot be empty.")));
    }
    if trimmed.len() > 64 {
        return Err(PlanError::Blocked(format!(
            "{what} name must be 64 characters or fewer."
        )));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        || trimmed.starts_with('-')
        || trimmed.ends_with('-')
        || trimmed.contains("--")
    {
        return Err(PlanError::Blocked(format!(
            "{what} slug '{trimmed}' may only contain lowercase letters, digits, and single hyphens (e.g. 'code-review')."
        )));
    }
    Ok(trimmed.to_string())
}

/// Validate a relative `.claude/rules/` path (allows nested subfolders like `api/endpoints`).
pub(super) fn validate_rule_relative_path(raw: &str) -> Result<PathBuf, PlanError> {
    let trimmed = raw.trim().trim_matches('/').trim_matches('\\');
    let without_ext = trimmed.strip_suffix(".md").unwrap_or(trimmed);
    if without_ext.is_empty() {
        return Err(PlanError::Blocked(
            "Rule file name cannot be empty.".to_string(),
        ));
    }
    let mut rel = PathBuf::new();
    for segment in without_ext.split(['/', '\\']) {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(PlanError::Blocked(format!(
                "Invalid rule path segment in '{raw}'."
            )));
        }
        if !segment
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        {
            return Err(PlanError::Blocked(format!(
                "Rule file names may only contain letters, digits, '-' and '_' (got '{segment}')."
            )));
        }
        rel.push(segment);
    }
    rel.set_extension("md");
    Ok(rel)
}

/// Resolve the `.claude` directory for a target scope (`User` or `Project`).
pub(super) fn resolve_claude_root(
    host: &Host,
    scope: Scope,
    project: Option<&str>,
    entities: Own<'_>,
) -> Result<(PathBuf, Option<PathBuf>), PlanError> {
    let layout = Layout::resolve(host);
    match scope {
        Scope::User => Ok((layout.config_dir, None)),
        Scope::Project => {
            let project_key_str = project
                .ok_or_else(|| PlanError::Blocked("Choose a target project first.".to_string()))?;
            let project_entity = entities
                .iter()
                .find(|e| e.kind == Kind::Project && e.project.as_deref() == Some(project_key_str))
                .ok_or_else(|| {
                    PlanError::Blocked(
                        "The chosen project was not found in the last scan.".to_string(),
                    )
                })?;
            let project_dir = host
                .project_dir(&project_entity.source.path)
                .ok_or_else(|| {
                    PlanError::Blocked(format!(
                        "The project folder ({}) does not exist on disk.",
                        project_entity.source.path
                    ))
                })?;
            Ok((project_dir.join(".claude"), Some(project_dir)))
        }
        other => Err(PlanError::Unsupported(format!(
            "Scope '{other:?}' cannot be targeted for writing."
        ))),
    }
}

pub(super) fn is_symlink(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink())
}

/// Whether a markdown item can be edited directly by the user.
pub(super) fn check_editable(entity: &Entity) -> Result<(), String> {
    match entity.scope {
        Scope::Plugin => {
            return Err(
                "Plugin files are read-only. Copy to a project or user scope to customise."
                    .to_string(),
            );
        }
        Scope::Managed | Scope::Builtin => {
            return Err("Managed and built-in items are read-only.".to_string());
        }
        Scope::User | Scope::Project | Scope::ProjectLocal => {}
    }
    if entity
        .attrs
        .get("syncedFromAccount")
        .and_then(|v| v.as_bool())
        == Some(true)
    {
        return Err(
            "Synced from your claude.ai account; edit in claude.ai or copy locally.".to_string(),
        );
    }
    if entity.attrs.get("symlink").and_then(|v| v.as_bool()) == Some(true)
        || is_symlink(Path::new(&entity.source.path))
    {
        return Err("Symlinked items are read-only in agentropy.".to_string());
    }
    if entity.kind == Kind::Memory && name_of(Path::new(&entity.source.path)) == "AGENTS.md" {
        return Err(
            "AGENTS.md is shared with other tools; edit it in your editor or create CLAUDE.md."
                .to_string(),
        );
    }
    Ok(())
}

/// Plan a direct markdown edit with automatic 30-day Trash backup and hash check.
pub(super) fn plan_edit(
    entity: &Entity,
    new_text: &str,
    expected_hash: &str,
) -> Result<ChangePlan, PlanError> {
    if !matches!(
        entity.kind,
        Kind::Skill | Kind::Agent | Kind::Memory | Kind::Command
    ) {
        return Err(PlanError::Unsupported(
            "Only Markdown items (skills, agents, rules, memory, commands) can be edited here."
                .to_string(),
        ));
    }
    if let Err(reason) = check_editable(entity) {
        return Err(PlanError::Unsupported(reason));
    }
    let path = PathBuf::from(&entity.source.path);
    if !path.is_file() {
        return Err(PlanError::NothingToDo(
            "This file no longer exists on disk. Rescan and try again.".to_string(),
        ));
    }
    let current = fs::read_to_string(&path)
        .map_err(|e| PlanError::Blocked(format!("Could not read current file: {e}")))?;
    if content_hash(&current) != expected_hash {
        return Err(PlanError::Blocked(
            "This file changed on disk since you opened it. Reload the item and try again."
                .to_string(),
        ));
    }
    if current == new_text {
        return Err(PlanError::NothingToDo("No changes to save.".to_string()));
    }

    let path_str = path_string(&path);
    Ok(ChangePlan {
        summary: format!("Edit {} {}", entity.kind.as_str(), entity.name),
        steps: vec![
            format!("Keep a backup of the previous file in trash for {TRASH_DAYS} days."),
            format!("Write updated content to {path_str}."),
        ],
        ops: vec![
            FileOp::Backup {
                path: path_str.clone(),
            },
            FileOp::Write {
                path: path_str,
                before_hash: Some(expected_hash.to_string()),
                after: new_text.to_string(),
            },
        ],
        warnings: vec![],
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}
