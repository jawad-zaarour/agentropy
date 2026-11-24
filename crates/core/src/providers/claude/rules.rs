//! Plans for creating and copying Claude Code rules and memory files
//! (`CLAUDE.md`, `CLAUDE.local.md`, and `.claude/rules/*.md`).

use std::path::PathBuf;

use super::Own;
use super::markdown::{is_symlink, resolve_claude_root, validate_rule_relative_path};
use crate::fsutil::path_string;
use crate::host::Host;
use crate::model::{Entity, Kind, Scope};
use crate::safety::{ChangePlan, FileOp, PlanError, RuleTarget, TRASH_DAYS};

pub(super) struct RuleRequest<'a> {
    pub scope: Scope,
    pub project: Option<&'a str>,
    pub target: RuleTarget,
    pub relative_name: &'a str,
    pub content: &'a str,
    pub overwrite: bool,
}

pub(super) fn plan_create(
    host: &Host,
    entities: Own<'_>,
    req: RuleRequest<'_>,
) -> Result<ChangePlan, PlanError> {
    let dest = resolve_rule_destination(
        host,
        entities,
        req.scope,
        req.project,
        req.target,
        req.relative_name,
    )?;
    let exists = dest.exists();
    if exists && !req.overwrite {
        return Err(PlanError::Blocked(format!(
            "File already exists at {}. Pick another name, or agree to replace it.",
            path_string(&dest)
        )));
    }

    let mut ops = Vec::new();
    let mut steps = Vec::new();
    let mut warnings = Vec::new();

    if exists {
        let path_str = path_string(&dest);
        ops.push(FileOp::Backup {
            path: path_str.clone(),
        });
        steps.push(format!(
            "Back up existing {path_str} to trash for {TRASH_DAYS} days."
        ));
    } else if let Some(parent) = dest.parent()
        && !parent.exists()
    {
        ops.push(FileOp::CreateDir {
            path: path_string(parent),
        });
        steps.push(format!("Create directory {}.", path_string(parent)));
    }

    let dest_str = path_string(&dest);
    ops.push(FileOp::Write {
        path: dest_str.clone(),
        before_hash: None,
        after: req.content.to_string(),
    });
    steps.push(format!("Write instructions to {dest_str}."));

    let line_count = req.content.lines().count();
    if line_count > 200 {
        warnings.push(format!(
            "This file has {line_count} lines. Claude Code best practices recommend keeping individual CLAUDE.md and rule files under 200 lines."
        ));
    }
    if req.target == RuleTarget::ClaudeLocalMd {
        warnings.push(
            "CLAUDE.local.md is intended for personal overrides; ensure it is listed in .gitignore."
                .to_string(),
        );
    }

    Ok(ChangePlan {
        summary: format!(
            "{} {}",
            if exists { "Update" } else { "Create" },
            dest.file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "rule".to_string())
        ),
        steps,
        ops,
        warnings,
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}

fn resolve_rule_destination(
    host: &Host,
    entities: Own<'_>,
    scope: Scope,
    project: Option<&str>,
    target: RuleTarget,
    relative_name: &str,
) -> Result<PathBuf, PlanError> {
    let (claude_dir, project_dir) = resolve_claude_root(host, scope, project, entities)?;
    match target {
        RuleTarget::ModularRule => {
            let rel = validate_rule_relative_path(relative_name)?;
            Ok(claude_dir.join("rules").join(rel))
        }
        RuleTarget::ClaudeMd => match project_dir {
            Some(proj) => Ok(proj.join("CLAUDE.md")),
            None => Ok(claude_dir.join("CLAUDE.md")),
        },
        RuleTarget::ClaudeLocalMd => {
            let proj = project_dir.ok_or_else(|| {
                PlanError::Unsupported(
                    "CLAUDE.local.md only applies to a specific project.".to_string(),
                )
            })?;
            Ok(proj.join("CLAUDE.local.md"))
        }
    }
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
            "Source rule/memory file no longer exists.".to_string(),
        ));
    }
    if is_symlink(&src_file) {
        return Err(PlanError::Unsupported(
            "Symlinked rule files cannot be copied.".to_string(),
        ));
    }
    if source.kind != Kind::Memory {
        return Err(PlanError::Unsupported(
            "Not a rule or memory file.".to_string(),
        ));
    }
    let content = std::fs::read_to_string(&src_file)
        .map_err(|e| PlanError::Blocked(format!("Could not read source file: {e}")))?;

    let is_rule = source.attrs.get("rule").and_then(|v| v.as_bool()) == Some(true);
    let file_name = src_file
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "rule.md".to_string());

    let target = if is_rule {
        RuleTarget::ModularRule
    } else if file_name == "CLAUDE.local.md" && target_scope == Scope::Project {
        RuleTarget::ClaudeLocalMd
    } else {
        RuleTarget::ClaudeMd
    };

    let rel_name = new_name.map(str::to_string).unwrap_or_else(|| {
        source
            .name
            .strip_prefix("rules/")
            .unwrap_or(&file_name)
            .to_string()
    });

    plan_create(
        host,
        entities,
        RuleRequest {
            scope: target_scope,
            project: target_project,
            target,
            relative_name: &rel_name,
            content: &content,
            overwrite,
        },
    )
}
