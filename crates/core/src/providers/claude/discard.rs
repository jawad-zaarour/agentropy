//! Plans the removal of one skill or one memory file.
//!
//! Both are plain files that Claude Code reads and has no command for, so
//! agentropy moves them into its trash, from where they can be put back.
//!
//! Some of them do not live in Claude Code's own data folder but inside a
//! project: `<project>/.claude/skills/<name>/`, `<project>/CLAUDE.md`. Those
//! are the only project files agentropy ever moves, and the plan says so.
//!
//! What is refused, with the reason: anything a plugin provides, anything
//! synced from the account (it would come back), links to folders elsewhere,
//! organisation-managed files, and `AGENTS.md`, which other tools read too.

use std::fs;
use std::path::{Path, PathBuf};

use super::Own;
use super::agents::check_agent_path;
use super::layout::Layout;
use super::purge::megabytes;
use super::running::live_sessions;
use crate::fsutil::{dir_stats, name_of, path_string};
use crate::host::Host;
use crate::model::{Entity, Kind, Scope};
use crate::paths::project_key;
use crate::safety::{ChangePlan, FileOp, PlanError, TRASH_DAYS};

fn flag(entity: &Entity, key: &str) -> bool {
    entity.attrs.get(key).and_then(|value| value.as_bool()) == Some(true)
}

fn is_link(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink())
}

/// True when `path` is inside Claude Code's own data folder.
fn in_config(host: &Host, layout: &Layout, path: &Path) -> bool {
    let root = project_key(&path_string(&layout.config_dir), host.os);
    project_key(&path_string(path), host.os).starts_with(&format!("{root}/"))
}

/// How many sessions are recorded as having used this item.
pub(super) fn used_by(entities: Own<'_>, item: &Entity, list: &str) -> usize {
    entities
        .iter()
        .filter(|entity| entity.kind == Kind::Session)
        .filter(|session| {
            session
                .attrs
                .get(list)
                .and_then(|value| value.as_array())
                .is_some_and(|uses| {
                    uses.iter()
                        .any(|entry| entry["id"].as_str() == Some(item.id.as_str()))
                })
        })
        .count()
}

/// The note every plan for a file inside a project folder carries.
fn project_file_warning(what: &str, path: &Path) -> String {
    format!(
        "This {what} is in your project folder ({}), not in Claude Code's own data. If the project is under version control, the removal shows up there as a change.",
        path_string(path)
    )
}

pub(super) fn plan_skill(
    host: &Host,
    skill: &Entity,
    entities: Own<'_>,
) -> Result<ChangePlan, PlanError> {
    let layout = Layout::resolve(host);
    match skill.scope {
        Scope::Plugin => {
            let plugin = skill
                .attrs
                .get("plugin")
                .and_then(|value| value.as_str())
                .unwrap_or("a plugin");
            return Err(PlanError::Unsupported(format!(
                "This skill comes with the plugin {plugin}, so it cannot be removed on its own. To stop using it, disable or uninstall the plugin in Claude Code (/plugin)."
            )));
        }
        Scope::Managed | Scope::Builtin => {
            return Err(PlanError::Unsupported(
                "This skill is provided by your organisation or by Claude Code itself and cannot be removed here."
                    .to_string(),
            ));
        }
        Scope::User | Scope::Project | Scope::ProjectLocal => {}
    }
    if flag(skill, "syncedFromAccount") {
        return Err(PlanError::Unsupported(
            "This skill is synced from your claude.ai account. Removing the local copy would not last: Claude downloads it again. Remove it in your claude.ai settings instead."
                .to_string(),
        ));
    }

    let skill_file = PathBuf::from(&skill.source.path);
    if !skill_file.is_file() {
        return Err(PlanError::NothingToDo(
            "This skill is already gone. Rescan to refresh the list.".to_string(),
        ));
    }
    let Some(folder) = skill_file.parent().map(Path::to_path_buf) else {
        return Err(PlanError::Unsupported(
            "This skill is not in a folder agentropy can remove.".to_string(),
        ));
    };
    if flag(skill, "symlink") || is_link(&folder) || is_link(&skill_file) {
        return Err(PlanError::Unsupported(
            "This skill is a link to a folder somewhere else. agentropy does not remove links yet; delete the link yourself."
                .to_string(),
        ));
    }
    // A skill is a folder under `skills/`. Anything else is not what the
    // scanner is known to report, so it is left alone.
    let under_skills = folder
        .ancestors()
        .skip(1)
        .any(|ancestor| name_of(ancestor) == "skills");
    let is_skills_root = name_of(&folder) == "skills";
    if name_of(&skill_file) != "SKILL.md" || !(under_skills || is_skills_root) {
        return Err(PlanError::Unsupported(
            "This skill is not in a skills folder, so agentropy leaves it alone.".to_string(),
        ));
    }
    // A `SKILL.md` placed directly in `skills/` has no folder of its own.
    let target = if is_skills_root && !under_skills {
        skill_file.clone()
    } else {
        folder.clone()
    };

    let stats = dir_stats(&target);
    let mut warnings = Vec::new();
    if !in_config(host, &layout, &target) {
        warnings.push(project_file_warning("skill", &target));
    }
    let uses = used_by(entities, skill, "usedSkills");
    if uses > 0 {
        warnings.push(format!(
            "{uses} session(s) on this machine used this skill. Their transcripts are not changed."
        ));
    }
    // Another definition with the same name takes over.
    let same_name: Vec<&Entity> = entities
        .iter()
        .filter(|other| {
            other.kind == Kind::Skill
                && other.id != skill.id
                && other.name == skill.name
                && (other.project.is_none() || other.project == skill.project)
        })
        .collect();
    if let Some(other) = same_name.first() {
        warnings.push(format!(
            "Another skill named {} exists ({}). Claude Code will use that one instead.",
            skill.name,
            path_string(Path::new(&other.source.path))
        ));
    }

    Ok(ChangePlan {
        summary: format!("Delete skill {}", skill.name),
        steps: vec![
            format!(
                "Move the skill ({} file(s), {}) to agentropy's trash for {TRASH_DAYS} days.",
                stats.files,
                megabytes(stats.bytes)
            ),
            "Claude Code stops offering this skill. Nothing else is changed.".to_string(),
        ],
        ops: vec![FileOp::Trash {
            path: path_string(&target),
        }],
        warnings,
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}

pub(super) fn plan_memory(host: &Host, memory: &Entity) -> Result<ChangePlan, PlanError> {
    let layout = Layout::resolve(host);
    if matches!(
        memory.scope,
        Scope::Managed | Scope::Builtin | Scope::Plugin
    ) {
        return Err(PlanError::Unsupported(
            "This memory file is provided by your organisation or by a plugin and cannot be removed here."
                .to_string(),
        ));
    }
    let file = PathBuf::from(&memory.source.path);
    if !file.is_file() {
        return Err(PlanError::NothingToDo(
            "This file is already gone. Rescan to refresh the list.".to_string(),
        ));
    }
    let file_name = name_of(&file);
    if file_name == "AGENTS.md" {
        return Err(PlanError::Unsupported(
            "AGENTS.md is shared with other tools (Codex, Cursor and others read it too), so agentropy does not remove it. Delete it yourself if no tool needs it."
                .to_string(),
        ));
    }
    if is_link(&file) {
        return Err(PlanError::Unsupported(
            "This file is a link to a file somewhere else. agentropy does not remove links yet; delete the link yourself."
                .to_string(),
        ));
    }
    if !file_name.to_lowercase().ends_with(".md") {
        return Err(PlanError::Unsupported(
            "This is not a memory file agentropy knows how to remove.".to_string(),
        ));
    }

    let auto = flag(memory, "auto");
    let own_data = in_config(host, &layout, &file);
    let mut warnings = Vec::new();
    if auto {
        if file_name == "MEMORY.md" {
            warnings.push(
                "MEMORY.md is the index of this project's auto memory. The notes beside it stay, but Claude Code will not load them until an index exists again."
                    .to_string(),
            );
        } else {
            warnings.push(
                "MEMORY.md may still point to this note. Claude Code will not find it there until you restore it."
                    .to_string(),
            );
        }
        if let Some(key) = &memory.project
            && let Some(open) = live_sessions(host, &layout)
                .iter()
                .find(|session| session.project.as_deref() == Some(key.as_str()))
        {
            warnings.push(format!(
                "A Claude Code session is open in this project (process {}) and may write this file again.",
                open.pid
            ));
        }
    } else if !own_data {
        warnings.push(project_file_warning("file", &file));
    } else if memory.scope == Scope::User && file_name == "CLAUDE.md" {
        warnings.push(
            "This is your personal CLAUDE.md. Its instructions apply in every project.".to_string(),
        );
    }
    warnings.push(
        "Sessions that are already open keep the instructions they loaded when they started."
            .to_string(),
    );

    let bytes = dir_stats(&file).bytes;
    Ok(ChangePlan {
        summary: format!("Delete memory file {}", memory.name),
        steps: vec![
            format!(
                "Move {} ({}) to agentropy's trash for {TRASH_DAYS} days.",
                memory.name,
                megabytes(bytes)
            ),
            "Claude Code no longer loads it when a session starts. Nothing else is changed."
                .to_string(),
        ],
        ops: vec![FileOp::Trash {
            path: path_string(&file),
        }],
        warnings,
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}

pub(super) fn plan_agent(
    host: &Host,
    agent: &Entity,
    entities: Own<'_>,
) -> Result<ChangePlan, PlanError> {
    let layout = Layout::resolve(host);
    match agent.scope {
        Scope::Plugin => {
            let plugin = agent
                .attrs
                .get("plugin")
                .and_then(|value| value.as_str())
                .unwrap_or("a plugin");
            return Err(PlanError::Unsupported(format!(
                "This subagent comes with the plugin {plugin}, so it cannot be removed on its own."
            )));
        }
        Scope::Managed | Scope::Builtin => {
            return Err(PlanError::Unsupported(
                "This subagent is provided by your organisation or by Claude Code itself and cannot be removed here."
                    .to_string(),
            ));
        }
        Scope::User | Scope::Project | Scope::ProjectLocal => {}
    }

    let file = PathBuf::from(&agent.source.path);
    if !file.is_file() {
        return Err(PlanError::NothingToDo(
            "This subagent is already gone. Rescan to refresh the list.".to_string(),
        ));
    }
    if is_link(&file) {
        return Err(PlanError::Unsupported(
            "This subagent is a link to a file somewhere else; delete the link yourself."
                .to_string(),
        ));
    }
    if !check_agent_path(&file) {
        return Err(PlanError::Unsupported(
            "This subagent is not inside an agents folder, so agentropy leaves it alone."
                .to_string(),
        ));
    }

    let mut warnings = Vec::new();
    if !in_config(host, &layout, &file) {
        warnings.push(project_file_warning("subagent", &file));
    }
    let uses = used_by(entities, agent, "usedAgents");
    if uses > 0 {
        warnings.push(format!(
            "{uses} session(s) on this machine delegated to this subagent. Their transcripts are not changed."
        ));
    }

    let bytes = dir_stats(&file).bytes;
    Ok(ChangePlan {
        summary: format!("Delete subagent {}", agent.name),
        steps: vec![
            format!(
                "Move {} ({}) to agentropy's trash for {TRASH_DAYS} days.",
                agent.name,
                megabytes(bytes)
            ),
            "Claude Code stops offering this subagent. Nothing else is changed.".to_string(),
        ],
        ops: vec![FileOp::Trash {
            path: path_string(&file),
        }],
        warnings,
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}

/// True when `path` is a Markdown file somewhere under a `commands` folder:
/// a command can sit in folders of its own (`commands/git/commit.md`).
fn check_command_path(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        && path
            .ancestors()
            .skip(1)
            .any(|folder| folder.file_name().is_some_and(|name| name == "commands"))
}

/// A command is one file of your own, like a subagent: it goes to the trash.
pub(super) fn plan_command(host: &Host, command: &Entity) -> Result<ChangePlan, PlanError> {
    let layout = Layout::resolve(host);
    match command.scope {
        Scope::Plugin => {
            let plugin = command
                .attrs
                .get("plugin")
                .and_then(|value| value.as_str())
                .unwrap_or("a plugin");
            return Err(PlanError::Unsupported(format!(
                "This command comes with the plugin {plugin}, so it cannot be removed on its own."
            )));
        }
        Scope::Managed | Scope::Builtin => {
            return Err(PlanError::Unsupported(
                "This command is provided by your organisation or by Claude Code itself and cannot be removed here."
                    .to_string(),
            ));
        }
        Scope::User | Scope::Project | Scope::ProjectLocal => {}
    }

    let file = PathBuf::from(&command.source.path);
    if !file.is_file() {
        return Err(PlanError::NothingToDo(
            "This command is already gone. Rescan to refresh the list.".to_string(),
        ));
    }
    if is_link(&file) {
        return Err(PlanError::Unsupported(
            "This command is a link to a file somewhere else; delete the link yourself."
                .to_string(),
        ));
    }
    if !check_command_path(&file) {
        return Err(PlanError::Unsupported(
            "This command is not inside a commands folder, so agentropy leaves it alone."
                .to_string(),
        ));
    }

    let mut warnings = Vec::new();
    if !in_config(host, &layout, &file) {
        warnings.push(project_file_warning("command", &file));
    }
    let bytes = dir_stats(&file).bytes;
    Ok(ChangePlan {
        summary: format!("Delete command {}", command.name),
        steps: vec![
            format!(
                "Move {} ({}) to agentropy's trash for {TRASH_DAYS} days.",
                command.name,
                megabytes(bytes)
            ),
            "Claude Code stops offering this command. Nothing else is changed.".to_string(),
        ],
        ops: vec![FileOp::Trash {
            path: path_string(&file),
        }],
        warnings,
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}
