//! Plans for creating, copying, and deleting Claude Code hooks in settings files:
//! - User scope: `~/.claude/settings.json`
//! - Project shared: `<project>/.claude/settings.json`
//! - Project local: `<project>/.claude/settings.local.json`

use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};

use super::layout::Layout;
use crate::fsutil::{content_hash, path_string};
use crate::host::Host;
use crate::model::{Entity, HookHandlerType, HookInput, Kind, Scope};
use crate::safety::{ChangePlan, FileOp, PlanError, TRASH_DAYS};

/// Documented Claude Code hook lifecycle events.
pub const HOOK_EVENTS: &[&str] = &[
    "PreToolUse",
    "PostToolUse",
    "PostToolUseFailure",
    "Notification",
    "UserPromptSubmit",
    "Stop",
    "SubagentStart",
    "SubagentStop",
    "PreCompact",
    "SessionStart",
    "SessionEnd",
    "PermissionRequest",
];

fn resolve_settings_file(
    host: &Host,
    scope: Scope,
    project: Option<&str>,
    entities: &[Entity],
) -> Result<PathBuf, PlanError> {
    let layout = Layout::resolve(host);
    match scope {
        Scope::User => Ok(layout.config_dir.join("settings.json")),
        Scope::Project | Scope::ProjectLocal => {
            let key = project.ok_or_else(|| {
                PlanError::Blocked("Choose a target project for a project-scoped hook.".to_string())
            })?;
            let proj = entities
                .iter()
                .find(|e| e.kind == Kind::Project && e.project.as_deref() == Some(key))
                .ok_or_else(|| PlanError::Blocked("Target project was not found.".to_string()))?;
            let dir = host.project_dir(&proj.source.path).ok_or_else(|| {
                PlanError::Blocked(format!(
                    "Project folder ({}) does not exist on disk.",
                    proj.source.path
                ))
            })?;
            let file_name = if scope == Scope::ProjectLocal {
                "settings.local.json"
            } else {
                "settings.json"
            };
            Ok(dir.join(".claude").join(file_name))
        }
        other => Err(PlanError::Unsupported(format!(
            "Cannot write hooks to scope '{other:?}'."
        ))),
    }
}

fn build_handler_json(input: &HookInput) -> Result<Value, PlanError> {
    let action = input.action.trim();
    if action.is_empty() {
        return Err(PlanError::Blocked(
            "Hook command, URL, or prompt cannot be empty.".to_string(),
        ));
    }
    let mut obj = Map::new();
    match input.handler_type {
        HookHandlerType::Command => {
            obj.insert("type".to_string(), json!("command"));
            obj.insert("command".to_string(), json!(action));
        }
        HookHandlerType::Http => {
            if !action.starts_with("http://") && !action.starts_with("https://") {
                return Err(PlanError::Blocked(
                    "HTTP hook URL must start with http:// or https://.".to_string(),
                ));
            }
            obj.insert("type".to_string(), json!("http"));
            obj.insert("url".to_string(), json!(action));
        }
        HookHandlerType::Prompt => {
            obj.insert("type".to_string(), json!("prompt"));
            obj.insert("prompt".to_string(), json!(action));
        }
        HookHandlerType::Agent => {
            obj.insert("type".to_string(), json!("agent"));
            obj.insert("prompt".to_string(), json!(action));
        }
    }
    if let Some(timeout) = input.timeout
        && timeout > 0
    {
        obj.insert("timeout".to_string(), json!(timeout));
    }
    Ok(Value::Object(obj))
}

pub(super) fn plan_create(
    host: &Host,
    input: &HookInput,
    entities: &[Entity],
) -> Result<ChangePlan, PlanError> {
    let event = input.event.trim();
    if !HOOK_EVENTS.contains(&event) {
        return Err(PlanError::Blocked(format!(
            "Unsupported hook event '{event}'. Expected one of: {}.",
            HOOK_EVENTS.join(", ")
        )));
    }
    let handler = build_handler_json(input)?;
    let matcher = input.matcher.trim();
    let settings_file =
        resolve_settings_file(host, input.scope, input.project.as_deref(), entities)?;

    append_hook_to_file(&settings_file, event, matcher, handler, input.scope)
}

fn append_hook_to_file(
    settings_file: &Path,
    event: &str,
    matcher: &str,
    handler: Value,
    scope: Scope,
) -> Result<ChangePlan, PlanError> {
    let mut ops = Vec::new();
    let mut steps = Vec::new();
    let mut warnings = Vec::new();

    let (mut root_doc, before_hash) = if settings_file.is_file() {
        let raw = std::fs::read_to_string(settings_file)
            .map_err(|e| PlanError::Blocked(format!("Could not read settings file: {e}")))?;
        let hash = content_hash(&raw);
        let parsed: Value = serde_json::from_str(&raw)
            .map_err(|e| PlanError::Blocked(format!("Settings file is not valid JSON: {e}")))?;
        let path_str = path_string(settings_file);
        ops.push(FileOp::Backup {
            path: path_str.clone(),
        });
        steps.push(format!(
            "Back up existing {path_str} to trash for {TRASH_DAYS} days."
        ));
        (parsed, Some(hash))
    } else {
        if let Some(parent) = settings_file.parent()
            && !parent.exists()
        {
            ops.push(FileOp::CreateDir {
                path: path_string(parent),
            });
            steps.push(format!("Create directory {}.", path_string(parent)));
        }
        (json!({}), None)
    };

    let root_obj = root_doc
        .as_object_mut()
        .ok_or_else(|| PlanError::Blocked("Settings JSON root must be an object.".to_string()))?;
    let hooks_obj = root_obj
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| {
            PlanError::Blocked("`hooks` key in settings must be an object.".to_string())
        })?;
    let groups = hooks_obj
        .entry(event.to_string())
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or_else(|| {
            PlanError::Blocked(format!("`hooks.{event}` in settings must be an array."))
        })?;

    // Merge into an existing group with the exact same matcher if one exists.
    let existing_group = groups.iter_mut().find(|g| {
        let m = g.get("matcher").and_then(Value::as_str).unwrap_or("");
        m == matcher
    });

    if let Some(group) = existing_group
        && let Some(arr) = group.get_mut("hooks").and_then(Value::as_array_mut)
    {
        if arr.contains(&handler) {
            return Err(PlanError::NothingToDo(
                "This exact hook is already configured in that settings file.".to_string(),
            ));
        }
        arr.push(handler);
    } else {
        let mut group = Map::new();
        if !matcher.is_empty() {
            group.insert("matcher".to_string(), json!(matcher));
        }
        group.insert("hooks".to_string(), json!([handler]));
        groups.push(Value::Object(group));
    }

    let after = serde_json::to_string_pretty(&root_doc)
        .map_err(|e| PlanError::Blocked(format!("Failed to serialise settings JSON: {e}")))?;
    let path_str = path_string(settings_file);
    ops.push(FileOp::Write {
        path: path_str.clone(),
        before_hash,
        after: format!("{after}\n"),
    });

    let label = if matcher.is_empty() {
        event.to_string()
    } else {
        format!("{event} [{matcher}]")
    };
    steps.push(format!("Add hook '{label}' to {path_str}."));

    if scope == Scope::Project {
        warnings.push(
            ".claude/settings.json is shared with everyone on this project. Make sure referenced scripts exist in the repository."
                .to_string(),
        );
    }
    warnings.push(
        "Hooks execute shell commands or requests automatically; review the command carefully before applying."
            .to_string(),
    );

    Ok(ChangePlan {
        summary: format!("Add hook {label}"),
        steps,
        ops,
        warnings,
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}

pub(super) fn plan_copy(
    host: &Host,
    entities: &[Entity],
    source: &Entity,
    target_scope: Scope,
    target_project: Option<&str>,
) -> Result<ChangePlan, PlanError> {
    if source.kind != Kind::Hook {
        return Err(PlanError::Unsupported("Item is not a hook.".to_string()));
    }
    let doc = host
        .read_json(Path::new(&source.source.path))
        .map_err(|e| PlanError::Blocked(format!("Could not read source hook file: {e}")))?
        .ok_or_else(|| {
            PlanError::NothingToDo("Source settings file no longer exists.".to_string())
        })?;
    let pointer = source
        .source
        .pointer
        .as_deref()
        .ok_or_else(|| PlanError::Unsupported("Hook has no JSON pointer.".to_string()))?;
    let handler = doc.pointer(pointer).cloned().ok_or_else(|| {
        PlanError::NothingToDo("Hook entry was not found in source file.".to_string())
    })?;

    let event = source
        .attrs
        .get("event")
        .and_then(Value::as_str)
        .ok_or_else(|| PlanError::Blocked("Hook is missing its event name.".to_string()))?;
    let matcher = source
        .attrs
        .get("matcher")
        .and_then(Value::as_str)
        .unwrap_or("");

    let dest_file = resolve_settings_file(host, target_scope, target_project, entities)?;
    append_hook_to_file(&dest_file, event, matcher, handler, target_scope)
}

pub(super) fn plan_delete(hook: &Entity) -> Result<ChangePlan, PlanError> {
    match hook.scope {
        Scope::Plugin => {
            let plugin = hook
                .attrs
                .get("plugin")
                .and_then(Value::as_str)
                .unwrap_or("a plugin");
            return Err(PlanError::Unsupported(format!(
                "This hook comes with the plugin {plugin} and cannot be removed on its own."
            )));
        }
        Scope::Managed | Scope::Builtin => {
            return Err(PlanError::Unsupported(
                "Managed and built-in hooks cannot be removed here.".to_string(),
            ));
        }
        Scope::User | Scope::Project | Scope::ProjectLocal => {}
    }

    let pointer = hook
        .source
        .pointer
        .as_deref()
        .ok_or_else(|| PlanError::Unsupported("Hook has no JSON pointer.".to_string()))?;
    // Expected pointer format: `/hooks/<event>/<group_idx>/hooks/<handler_idx>`
    let parts: Vec<&str> = pointer.split('/').collect();
    if parts.len() != 6 || parts[1] != "hooks" || parts[4] != "hooks" {
        return Err(PlanError::Unsupported(format!(
            "Unrecognised hook pointer '{pointer}'."
        )));
    }
    let event = parts[2].replace("~1", "/").replace("~0", "~");
    let group_idx: usize = parts[3]
        .parse()
        .map_err(|_| PlanError::Unsupported("Invalid hook group index.".to_string()))?;
    let handler_idx: usize = parts[5]
        .parse()
        .map_err(|_| PlanError::Unsupported("Invalid hook handler index.".to_string()))?;

    let file = PathBuf::from(&hook.source.path);
    if !file.is_file() {
        return Err(PlanError::NothingToDo(
            "Settings file no longer exists on disk.".to_string(),
        ));
    }
    let raw = std::fs::read_to_string(&file)
        .map_err(|e| PlanError::Blocked(format!("Could not read settings file: {e}")))?;
    let before_hash = content_hash(&raw);
    let mut doc: Value = serde_json::from_str(&raw)
        .map_err(|e| PlanError::Blocked(format!("Settings file is not valid JSON: {e}")))?;

    let groups = doc
        .get_mut("hooks")
        .and_then(Value::as_object_mut)
        .and_then(|h| h.get_mut(&event))
        .and_then(Value::as_array_mut)
        .ok_or_else(|| PlanError::NothingToDo("Hook group is already gone.".to_string()))?;

    if group_idx >= groups.len() {
        return Err(PlanError::NothingToDo(
            "Hook group is already gone.".to_string(),
        ));
    }
    let handlers = groups[group_idx]
        .get_mut("hooks")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| PlanError::NothingToDo("Hook handler list is already gone.".to_string()))?;
    if handler_idx >= handlers.len() {
        return Err(PlanError::NothingToDo(
            "Hook handler is already gone.".to_string(),
        ));
    }
    handlers.remove(handler_idx);
    if handlers.is_empty() {
        groups.remove(group_idx);
    }
    if groups.is_empty()
        && let Some(hooks_obj) = doc.get_mut("hooks").and_then(Value::as_object_mut)
    {
        hooks_obj.remove(&event);
        if hooks_obj.is_empty()
            && let Some(root_obj) = doc.as_object_mut()
        {
            root_obj.remove("hooks");
        }
    }

    let after = serde_json::to_string_pretty(&doc)
        .map_err(|e| PlanError::Blocked(format!("Could not serialise settings JSON: {e}")))?;
    let path_str = path_string(&file);

    Ok(ChangePlan {
        summary: format!("Remove hook {}", hook.name),
        steps: vec![
            format!("Keep a backup of {path_str} in agentropy's trash for {TRASH_DAYS} days."),
            format!("Remove hook '{}' from {path_str}.", hook.name),
        ],
        ops: vec![
            FileOp::Backup {
                path: path_str.clone(),
            },
            FileOp::Write {
                path: path_str,
                before_hash: Some(before_hash),
                after: format!("{after}\n"),
            },
        ],
        warnings: vec![],
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}
