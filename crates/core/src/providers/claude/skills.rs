//! Plans for creating, copying, and promoting Claude Code skills.

use std::path::{Path, PathBuf};

use super::layout::Layout;
use super::markdown::{is_symlink, resolve_claude_root, validate_slug};
use crate::fsutil::{dir_content_hash, dir_stats, path_string};
use crate::host::Host;
use crate::model::{Entity, Kind, Scope};
use crate::safety::{ChangePlan, FileOp, PlanError, TRASH_DAYS};

pub(super) fn plan_create(
    host: &Host,
    entities: &[Entity],
    scope: Scope,
    project: Option<&str>,
    slug: &str,
    content: &str,
    overwrite: bool,
) -> Result<ChangePlan, PlanError> {
    let slug = validate_slug(slug, "Skill")?;
    let (claude_dir, _) = resolve_claude_root(host, scope, project, entities)?;
    let skill_dir = claude_dir.join("skills").join(&slug);
    let skill_file = skill_dir.join("SKILL.md");

    let exists = skill_file.exists() || skill_dir.exists();
    if exists && !overwrite {
        return Err(PlanError::Blocked(format!(
            "Skill '{slug}' already exists at {}. Choose another name or enable overwrite.",
            path_string(&skill_dir)
        )));
    }

    let mut ops = Vec::new();
    let mut steps = Vec::new();
    let mut warnings = Vec::new();

    if exists {
        let target_str = path_string(&skill_file);
        if skill_file.is_file() {
            ops.push(FileOp::Backup {
                path: target_str.clone(),
            });
            steps.push(format!(
                "Back up existing {} to agentropy's trash for {TRASH_DAYS} days.",
                target_str
            ));
        }
    } else {
        ops.push(FileOp::CreateDir {
            path: path_string(&skill_dir),
        });
        steps.push(format!("Create folder {}.", path_string(&skill_dir)));
    }

    let file_str = path_string(&skill_file);
    ops.push(FileOp::Write {
        path: file_str.clone(),
        before_hash: None,
        after: content.to_string(),
    });
    steps.push(format!("Write skill instructions to {file_str}."));

    if scope == Scope::Project {
        warnings.push(
            "This skill lives inside the project's .claude/skills/ folder. Commit it to share with your team."
                .to_string(),
        );
    } else {
        warnings.push(
            "This skill lives in your user ~/.claude/skills/ folder and applies in every project."
                .to_string(),
        );
    }

    Ok(ChangePlan {
        summary: format!("{} skill {slug}", if exists { "Update" } else { "Create" }),
        steps,
        ops,
        warnings,
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}

pub(super) fn resolve_skill_dir(skill: &Entity) -> Result<PathBuf, PlanError> {
    if is_symlink(Path::new(&skill.source.path)) {
        return Err(PlanError::Unsupported(
            "Symlinked skills cannot be copied or promoted automatically.".to_string(),
        ));
    }
    let skill_md = PathBuf::from(&skill.source.path);
    let dir = skill_md
        .parent()
        .ok_or_else(|| PlanError::Unsupported("Skill has no parent folder.".to_string()))?;
    if is_symlink(dir) {
        return Err(PlanError::Unsupported(
            "Symlinked skill folders cannot be copied or promoted automatically.".to_string(),
        ));
    }
    Ok(dir.to_path_buf())
}

pub(super) fn plan_copy(
    host: &Host,
    entities: &[Entity],
    source: &Entity,
    target_scope: Scope,
    target_project: Option<&str>,
    new_name: Option<&str>,
    overwrite: bool,
) -> Result<ChangePlan, PlanError> {
    let src_dir = resolve_skill_dir(source)?;
    let default_slug = src_dir
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| source.name.clone());
    let slug = validate_slug(new_name.unwrap_or(&default_slug), "Skill")?;
    let (claude_dir, _) = resolve_claude_root(host, target_scope, target_project, entities)?;
    let dest_dir = claude_dir.join("skills").join(&slug);

    if src_dir == dest_dir {
        return Err(PlanError::NothingToDo(
            "Source and destination are the same skill folder.".to_string(),
        ));
    }

    let exists = dest_dir.exists();
    if exists && !overwrite {
        return Err(PlanError::Blocked(format!(
            "Target skill '{slug}' already exists at {}. Choose another name or enable overwrite.",
            path_string(&dest_dir)
        )));
    }

    let stats = dir_stats(&src_dir);
    let mut ops = Vec::new();
    let mut steps = Vec::new();

    if exists {
        ops.push(FileOp::Trash {
            path: path_string(&dest_dir),
        });
        steps.push(format!(
            "Move existing target {} to trash for {TRASH_DAYS} days.",
            path_string(&dest_dir)
        ));
    }
    ops.push(FileOp::CopyTree {
        from: path_string(&src_dir),
        to: path_string(&dest_dir),
    });
    steps.push(format!(
        "Copy skill folder ({} file(s)) from {} to {}.",
        stats.files,
        path_string(&src_dir),
        path_string(&dest_dir)
    ));

    Ok(ChangePlan {
        summary: format!("Copy skill {} to {}", source.name, slug),
        steps,
        ops,
        warnings: vec![],
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}

pub(super) fn plan_promote(
    host: &Host,
    entities: &[Entity],
    source_id: &str,
    duplicate_ids: &[String],
    overwrite_global: bool,
) -> Result<ChangePlan, PlanError> {
    let source = entities
        .iter()
        .find(|e| e.id == source_id && e.kind == Kind::Skill)
        .ok_or_else(|| PlanError::NothingToDo("Source skill was not found.".to_string()))?;

    let src_dir = resolve_skill_dir(source)?;
    let src_hash = dir_content_hash(&src_dir).ok_or_else(|| {
        PlanError::Blocked("Could not read source skill folder for verification.".to_string())
    })?;
    let slug = validate_slug(
        &src_dir
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| source.name.clone()),
        "Skill",
    )?;

    let layout = Layout::resolve(host);
    let global_dir = layout.config_dir.join("skills").join(&slug);
    let global_exists = global_dir.exists();
    let global_same = global_exists && dir_content_hash(&global_dir).as_deref() == Some(&src_hash);

    if global_exists && !global_same && !overwrite_global {
        return Err(PlanError::Blocked(format!(
            "A different global skill already exists at {}. Enable overwrite to replace it.",
            path_string(&global_dir)
        )));
    }

    let mut ops = Vec::new();
    let mut steps = Vec::new();

    if !global_same {
        if global_exists {
            ops.push(FileOp::Trash {
                path: path_string(&global_dir),
            });
            steps.push(format!(
                "Move existing differing global skill {} to trash.",
                path_string(&global_dir)
            ));
        }
        ops.push(FileOp::CopyTree {
            from: path_string(&src_dir),
            to: path_string(&global_dir),
        });
        steps.push(format!(
            "Promote '{}' to global user skills ({}).",
            source.name,
            path_string(&global_dir)
        ));
    } else {
        steps.push(format!(
            "Global skill '{}' already matches at {}.",
            source.name,
            path_string(&global_dir)
        ));
    }

    let mut trashed_count = 0usize;
    for dup_id in duplicate_ids {
        let Some(dup) = entities
            .iter()
            .find(|e| e.id == *dup_id && e.kind == Kind::Skill)
        else {
            continue;
        };
        if dup.scope == Scope::User || dup.scope == Scope::Plugin || dup.scope == Scope::Managed {
            continue;
        }
        let dup_dir = resolve_skill_dir(dup)?;
        if dup_dir == global_dir {
            continue;
        }
        ops.push(FileOp::Trash {
            path: path_string(&dup_dir),
        });
        steps.push(format!(
            "Move duplicate project copy {} to trash ({TRASH_DAYS}-day restore).",
            path_string(&dup_dir)
        ));
        trashed_count += 1;
    }

    if ops.is_empty() {
        return Err(PlanError::NothingToDo(
            "No duplicate project copies selected to clean up.".to_string(),
        ));
    }

    Ok(ChangePlan {
        summary: format!(
            "Promote skill {} to global and remove {trashed_count} duplicate(s)",
            source.name
        ),
        steps,
        ops,
        warnings: vec![
            "Removed project skill copies are kept in agentropy's trash for 30 days and can be restored anytime."
                .to_string(),
        ],
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}
