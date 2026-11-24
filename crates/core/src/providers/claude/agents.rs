//! Plans for creating and copying Claude Code subagents (`.claude/agents/*.md`).

use std::path::{Path, PathBuf};

use super::Own;
use super::markdown::{is_symlink, resolve_claude_root, validate_slug};
use crate::fsutil::{path_string, stem_of};
use crate::host::Host;
use crate::model::{Entity, Scope};
use crate::safety::{ChangePlan, FileOp, PlanError, TRASH_DAYS};

pub(super) fn plan_create(
    host: &Host,
    entities: Own<'_>,
    scope: Scope,
    project: Option<&str>,
    slug: &str,
    content: &str,
    overwrite: bool,
) -> Result<ChangePlan, PlanError> {
    let slug = validate_slug(slug, "Agent")?;
    let (claude_dir, _) = resolve_claude_root(host, scope, project, entities)?;
    let agents_dir = claude_dir.join("agents");
    let agent_file = agents_dir.join(format!("{slug}.md"));

    let exists = agent_file.exists();
    if exists && !overwrite {
        return Err(PlanError::Blocked(format!(
            "Agent '{slug}' already exists at {}. Choose another name, or agree to replace it.",
            path_string(&agent_file)
        )));
    }

    let mut ops = Vec::new();
    let mut steps = Vec::new();

    if exists {
        let path_str = path_string(&agent_file);
        ops.push(FileOp::Backup {
            path: path_str.clone(),
        });
        steps.push(format!(
            "Back up existing {path_str} to trash for {TRASH_DAYS} days."
        ));
    } else if !agents_dir.exists() {
        ops.push(FileOp::CreateDir {
            path: path_string(&agents_dir),
        });
        steps.push(format!("Create folder {}.", path_string(&agents_dir)));
    }

    let file_str = path_string(&agent_file);
    ops.push(FileOp::Write {
        path: file_str.clone(),
        before_hash: None,
        after: content.to_string(),
    });
    steps.push(format!("Write subagent definition to {file_str}."));

    let scope_note = if scope == Scope::Project {
        "This subagent is scoped to the selected project (.claude/agents/)."
    } else {
        "This subagent is global (~/.claude/agents/) and available in all projects."
    };

    Ok(ChangePlan {
        summary: format!("{} agent {slug}", if exists { "Update" } else { "Create" }),
        steps,
        ops,
        warnings: vec![scope_note.to_string()],
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}

pub(super) fn plan_copy(
    host: &Host,
    entities: Own<'_>,
    source: &Entity,
    target_scope: Scope,
    target_project: Option<&str>,
    new_name: Option<&str>,
    overwrite: bool,
) -> Result<ChangePlan, PlanError> {
    let src_file = PathBuf::from(&source.source.path);
    if !src_file.is_file() {
        return Err(PlanError::NothingToDo(
            "Source agent file no longer exists.".to_string(),
        ));
    }
    if is_symlink(&src_file) {
        return Err(PlanError::Unsupported(
            "Symlinked agent files cannot be copied.".to_string(),
        ));
    }
    let content = std::fs::read_to_string(&src_file)
        .map_err(|e| PlanError::Blocked(format!("Could not read source agent: {e}")))?;

    let default_slug = stem_of(&src_file);
    let slug = validate_slug(new_name.unwrap_or(&default_slug), "Agent")?;
    let (claude_dir, _) = resolve_claude_root(host, target_scope, target_project, entities)?;
    let agents_dir = claude_dir.join("agents");
    let dest_file = agents_dir.join(format!("{slug}.md"));

    if src_file == dest_file {
        return Err(PlanError::NothingToDo(
            "Source and destination agent paths are identical.".to_string(),
        ));
    }

    let exists = dest_file.exists();
    if exists && !overwrite {
        return Err(PlanError::Blocked(format!(
            "Target agent '{slug}' already exists at {}.",
            path_string(&dest_file)
        )));
    }

    let mut ops = Vec::new();
    let mut steps = Vec::new();
    if exists {
        ops.push(FileOp::Backup {
            path: path_string(&dest_file),
        });
        steps.push(format!(
            "Back up existing {} to trash.",
            path_string(&dest_file)
        ));
    } else if !agents_dir.exists() {
        ops.push(FileOp::CreateDir {
            path: path_string(&agents_dir),
        });
    }
    ops.push(FileOp::Write {
        path: path_string(&dest_file),
        before_hash: None,
        after: content,
    });
    steps.push(format!(
        "Copy agent {} to {}.",
        source.name,
        path_string(&dest_file)
    ));

    Ok(ChangePlan {
        summary: format!("Copy agent {} to {slug}", source.name),
        steps,
        ops,
        warnings: vec![],
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}

pub(super) fn check_agent_path(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        && path
            .parent()
            .and_then(|p| p.file_name())
            .is_some_and(|n| n == "agents")
}
