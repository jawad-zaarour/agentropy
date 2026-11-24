//! Plans for creating, copying, and promoting Claude Code skills.

use std::path::{Path, PathBuf};

use super::Own;
use super::layout::Layout;
use super::markdown::{is_symlink, resolve_claude_root, validate_slug};
use crate::fsutil::{dir_content_hash, dir_stats, is_portable_name, path_string};
use crate::host::Host;
use crate::model::{Entity, Kind, Scope, SkillExtraFile};
use crate::safety::{ChangePlan, FileOp, PlanError, TRASH_DAYS};

pub(super) struct SkillCreateRequest<'a> {
    pub scope: Scope,
    pub project: Option<&'a str>,
    pub slug: &'a str,
    pub content: &'a str,
    pub extra_files: &'a [SkillExtraFile],
    pub overwrite: bool,
}

fn validate_companion_rel_path(raw: &str) -> Result<PathBuf, PlanError> {
    let trimmed = raw.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed.len() > 180 {
        return Err(PlanError::Blocked(format!(
            "Invalid companion file path '{raw}'."
        )));
    }
    if trimmed.starts_with('/') || trimmed.contains(':') || trimmed.eq_ignore_ascii_case("skill.md")
    {
        return Err(PlanError::Blocked(format!(
            "Companion file path '{raw}' is not allowed."
        )));
    }
    let segments: Vec<&str> = trimmed.split('/').collect();
    if segments.len() > 6 {
        return Err(PlanError::Blocked(format!(
            "Companion file path '{raw}' is nested too deeply."
        )));
    }
    let mut rel = PathBuf::new();
    for seg in &segments {
        if seg.is_empty()
            || *seg == "."
            || *seg == ".."
            || seg.starts_with(".git")
            || seg.starts_with(".env")
            // `SKILL.md.` is `SKILL.md` on Windows: it would replace the
            // instructions that were shown for review.
            || !is_portable_name(seg)
        {
            return Err(PlanError::Blocked(format!(
                "Unsafe segment '{seg}' in companion file path '{raw}'."
            )));
        }
        rel.push(seg);
    }
    Ok(rel)
}

pub(super) fn plan_create(
    host: &Host,
    entities: Own<'_>,
    req: SkillCreateRequest<'_>,
) -> Result<ChangePlan, PlanError> {
    let slug = validate_slug(req.slug, "Skill")?;
    let (claude_dir, _) = resolve_claude_root(host, req.scope, req.project, entities)?;
    let skill_dir = claude_dir.join("skills").join(&slug);
    let skill_file = skill_dir.join("SKILL.md");

    let mut validated_extras: Vec<(PathBuf, &str, &str)> =
        Vec::with_capacity(req.extra_files.len());
    for extra in req.extra_files {
        let rel = validate_companion_rel_path(&extra.relative_path)?;
        let full = skill_dir.join(&rel);
        if host.is_denied(&full) {
            return Err(PlanError::Blocked(format!(
                "Refusing to install credential-like companion file '{}'.",
                extra.relative_path
            )));
        }
        validated_extras.push((full, &extra.relative_path, &extra.content));
    }

    let exists = skill_file.exists() || skill_dir.exists();
    if exists && !req.overwrite {
        return Err(PlanError::Blocked(format!(
            "Skill '{slug}' already exists at {}. Choose another name, or agree to replace it.",
            path_string(&skill_dir)
        )));
    }

    let mut ops = Vec::new();
    let mut steps = Vec::new();
    let mut warnings = Vec::new();

    if exists {
        let dir_str = path_string(&skill_dir);
        ops.push(FileOp::Backup {
            path: dir_str.clone(),
        });
        steps.push(format!(
            "Back up existing skill folder {dir_str} to agentropy's trash for {TRASH_DAYS} days."
        ));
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
        after: req.content.to_string(),
    });
    steps.push(format!("Write skill instructions to {file_str}."));

    if !validated_extras.is_empty() {
        for (full_path, _, text) in &validated_extras {
            ops.push(FileOp::Write {
                path: path_string(full_path),
                before_hash: None,
                after: (*text).to_string(),
            });
        }
        let sample_names: Vec<&str> = validated_extras
            .iter()
            .take(4)
            .map(|(_, rel, _)| *rel)
            .collect();
        let suffix = if validated_extras.len() > 4 {
            format!(", +{} more", validated_extras.len() - 4)
        } else {
            String::new()
        };
        steps.push(format!(
            "Write {} companion file(s) ({}{}) inside {}.",
            validated_extras.len(),
            sample_names.join(", "),
            suffix,
            path_string(&skill_dir)
        ));
    }

    if req.scope == Scope::Project {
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
    entities: Own<'_>,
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
            "Target skill '{slug}' already exists at {}. Choose another name, or agree to replace it.",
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
    entities: Own<'_>,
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
    // The group of duplicates the user is looking at comes from the last scan.
    // A source that was edited since then is not the skill that was shown.
    let scanned_hash = source.attrs.get("contentHash").and_then(|v| v.as_str());
    if scanned_hash.is_some_and(|hash| hash != src_hash) {
        return Err(PlanError::Blocked(format!(
            "The skill in {} was changed after the last scan. Check again before removing copies.",
            path_string(&src_dir)
        )));
    }

    // A Global skill that already holds these very files is the copy to keep,
    // whatever its folder is called. Without this, a project copy under
    // another folder name would be copied into Global a second time.
    let global_twin = entities
        .iter()
        .filter(|e| {
            e.kind == Kind::Skill
                && e.scope == Scope::User
                && e.attrs.get("syncedFromAccount").and_then(|v| v.as_bool()) != Some(true)
        })
        .filter_map(|e| resolve_skill_dir(e).ok())
        .find(|dir| dir_content_hash(dir).as_deref() == Some(&src_hash));

    let (global_dir, global_exists, global_same) = match global_twin {
        Some(dir) => (dir, true, true),
        None => {
            let slug = validate_slug(
                &src_dir
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| source.name.clone()),
                "Skill",
            )?;
            let dir = Layout::resolve(host).config_dir.join("skills").join(&slug);
            let exists = dir.exists();
            let same = exists && dir_content_hash(&dir).as_deref() == Some(&src_hash);
            (dir, exists, same)
        }
    };

    if global_exists && !global_same && !overwrite_global {
        return Err(PlanError::Blocked(format!(
            "A different Global skill already exists at {}. It is not replaced: compare the two first.",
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
        // The list of duplicates comes from the last scan. A copy that was
        // edited since then is no longer a duplicate, and must not be removed.
        if dir_content_hash(&dup_dir).as_deref() != Some(&src_hash) {
            return Err(PlanError::Blocked(format!(
                "The copy in {} was changed after the last scan and is no longer identical. Check again before removing copies.",
                path_string(&dup_dir)
            )));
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
