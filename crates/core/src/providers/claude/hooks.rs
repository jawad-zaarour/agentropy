//! Plans for creating, copying, and deleting Claude Code hooks in settings files:
//! - User scope: `~/.claude/settings.json`
//! - Project shared: `<project>/.claude/settings.json`
//! - Project local: `<project>/.claude/settings.local.json`

use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};

use super::Own;
use super::layout::Layout;
use super::scan::truncate;
use crate::fsutil::{content_hash, normalize_lf, path_string};
use crate::hook_files::{HookFileBase, place_of};
use crate::host::{Host, Os, ReadError};
use crate::mask::{mask_url, sanitize_url, unmask_url};
use crate::model::{Entity, HookFile, HookHandlerType, HookInput, Kind, Scope};
use crate::safety::{ChangePlan, FileOp, PlanError, TRASH_DAYS};

/// The hook events in Claude Code's reference, in the order of its table
/// (<https://code.claude.com/docs/en/hooks>, read 2026-11-22).
pub const HOOK_EVENTS: &[&str] = &[
    "SessionStart",
    "Setup",
    "SessionEnd",
    "UserPromptSubmit",
    "UserPromptExpansion",
    "PreToolUse",
    "PermissionRequest",
    "PermissionDenied",
    "PostToolUse",
    "PostToolUseFailure",
    "PostToolBatch",
    "Notification",
    "MessageDisplay",
    "SubagentStart",
    "SubagentStop",
    "TaskCreated",
    "TaskCompleted",
    "TeammateIdle",
    "Stop",
    "StopFailure",
    "InstructionsLoaded",
    "ConfigChange",
    "CwdChanged",
    "DirectoryAdded",
    "FileChanged",
    "WorktreeCreate",
    "WorktreeRemove",
    "PreCompact",
    "PostCompact",
    "PreModelSwitch",
    "PostModelSwitch",
    "Elicitation",
    "ElicitationResult",
];

fn resolve_settings_file(
    host: &Host,
    scope: Scope,
    project: Option<&str>,
    entities: Own<'_>,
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

/// The most a hook brings along: scripts are small, and a plan is read by a person.
const HOOK_FILES_MAX: usize = 20;
const HOOK_FILE_MAX_BYTES: usize = 256 * 1024;
const HOOK_FILES_MAX_BYTES: usize = 2 * 1024 * 1024;

/// One of a hook's files, with the place on this machine it goes to.
struct PlacedFile<'a> {
    file: &'a HookFile,
    path: PathBuf,
    /// The same content is at that place already: nothing is written.
    already_there: bool,
}

/// Work out where each of a hook's files goes, and refuse what cannot go
/// there. Nothing is replaced: a file that is there with other content stops
/// the plan, because it may be the user's own edit of an earlier install.
fn place_files<'a>(
    host: &Host,
    input: &HookInput,
    settings_file: &Path,
    files: &'a [HookFile],
) -> Result<Vec<PlacedFile<'a>>, PlanError> {
    if files.len() > HOOK_FILES_MAX {
        return Err(PlanError::Blocked(format!(
            "This hook comes with {} files. At most {HOOK_FILES_MAX} are installed with a hook; get it from its source instead.",
            files.len()
        )));
    }
    let layout = Layout::resolve(host);
    let mut placed: Vec<PlacedFile<'a>> = Vec::with_capacity(files.len());
    let mut total = 0usize;
    for file in files {
        let place = place_of(&file.path).map_err(|reason| {
            PlanError::Blocked(format!(
                "The hook's file {} cannot be installed: {reason}.",
                file.path
            ))
        })?;
        let shown = place.shown();
        let root = match place.base {
            HookFileBase::Home => {
                // The command says `~/.claude`: the file has to be there,
                // wherever Claude Code keeps its own folder.
                if layout.config_dir != host.home.join(".claude") {
                    return Err(PlanError::Blocked(format!(
                        "This hook looks for {shown}, and Claude Code's folder is somewhere else on this machine ({}). Its files would not be found.",
                        path_string(&layout.config_dir)
                    )));
                }
                host.home.clone()
            }
            HookFileBase::Project => match input.scope {
                Scope::Project | Scope::ProjectLocal => settings_file
                    .parent()
                    .and_then(Path::parent)
                    .map(Path::to_path_buf)
                    .ok_or_else(|| {
                        PlanError::Blocked(
                            "The project folder could not be worked out.".to_string(),
                        )
                    })?,
                _ => {
                    return Err(PlanError::Blocked(format!(
                        "This hook keeps a file in the project folder ({shown}), so it can only be installed into a project. As a Global hook it would look for that file in every project."
                    )));
                }
            },
        };

        let mut path = root;
        path.extend(place.relative.split('/'));
        if host.is_denied(&path) {
            return Err(PlanError::Blocked(format!(
                "Refusing to install the credential-like file {shown}."
            )));
        }
        if placed.iter().any(|other| other.path == path) {
            return Err(PlanError::Blocked(format!(
                "The hook lists the file {shown} twice."
            )));
        }
        total += file.content.len();
        if file.content.len() > HOOK_FILE_MAX_BYTES || total > HOOK_FILES_MAX_BYTES {
            return Err(PlanError::Blocked(format!(
                "The hook's file {shown} is too large to install with a hook."
            )));
        }
        if file.content.contains('\0') {
            return Err(PlanError::Blocked(format!(
                "The hook's file {shown} is not a text file."
            )));
        }

        let already_there = match std::fs::metadata(&path) {
            Ok(meta) if meta.is_file() => {
                let same = std::fs::read_to_string(&path)
                    .is_ok_and(|current| normalize_lf(&current) == normalize_lf(&file.content));
                if !same {
                    return Err(PlanError::Blocked(format!(
                        "A different file is already at {}. Move it away or rename it first: installing a hook does not replace a file that is there.",
                        path_string(&path)
                    )));
                }
                true
            }
            Ok(_) => {
                return Err(PlanError::Blocked(format!(
                    "{} is a folder, and the hook needs a file of that name.",
                    path_string(&path)
                )));
            }
            Err(_) => false,
        };
        placed.push(PlacedFile {
            file,
            path,
            already_there,
        });
    }
    Ok(placed)
}

fn size_of(text: &str) -> String {
    let lines = text.lines().count();
    let bytes = text.len();
    let size = if bytes < 1024 {
        format!("{bytes} B")
    } else {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    };
    format!("{lines} line{}, {size}", if lines == 1 { "" } else { "s" })
}

/// Add a hook to a settings file, together with the files its command runs.
///
/// The files are written as they were given, to the place the hook itself
/// names, and the command is not touched. A hook that is already in the
/// settings file is not added twice: only its missing files are written, so
/// installing again repairs a hook whose script was lost.
pub(super) fn plan_create(
    host: &Host,
    input: &HookInput,
    files: &[HookFile],
    entities: Own<'_>,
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
    let placed = place_files(host, input, &settings_file, files)?;
    let missing = placed.iter().filter(|file| !file.already_there).count();

    let mut plan = match append_hook_to_file(&settings_file, event, matcher, handler, input.scope) {
        Ok(plan) => plan,
        Err(PlanError::NothingToDo(_)) if missing > 0 => {
            let label = if matcher.is_empty() {
                event.to_string()
            } else {
                format!("{event} [{matcher}]")
            };
            ChangePlan {
                summary: format!("Add the files of hook {label}"),
                steps: vec![format!(
                    "The hook '{label}' is already in {}. That file is not changed; only what the hook is missing is added.",
                    path_string(&settings_file)
                )],
                ops: Vec::new(),
                warnings: Vec::new(),
                tool_preview: None,
                reversible: true,
                confirm_word: None,
            }
        }
        Err(other) => return Err(other),
    };

    let mut folders: Vec<PathBuf> = Vec::new();
    for placed_file in &placed {
        let path_str = path_string(&placed_file.path);
        if placed_file.already_there {
            plan.steps.push(format!(
                "{path_str} is already there with the same content. It is left as it is."
            ));
            continue;
        }
        if let Some(parent) = placed_file.path.parent()
            && !parent.exists()
            && !folders.iter().any(|made| made == parent)
        {
            plan.ops.push(FileOp::CreateDir {
                path: path_string(parent),
            });
            folders.push(parent.to_path_buf());
        }
        plan.ops.push(FileOp::Write {
            path: path_str.clone(),
            before_hash: None,
            after: placed_file.file.content.clone(),
        });
        let runnable = placed_file.file.executable && host.os != Os::Windows;
        if runnable {
            plan.ops.push(FileOp::MakeExecutable {
                path: path_str.clone(),
            });
        }
        plan.steps.push(format!(
            "Write the hook's file {path_str} ({}), as it was downloaded.{}",
            size_of(&placed_file.file.content),
            if runnable {
                " It is marked as a program that can be run."
            } else {
                ""
            }
        ));
    }
    if missing > 0 {
        plan.warnings.insert(
            0,
            "This hook runs a file that is written with it. Its content is under Files involved: read it before you agree. It runs on your machine, with your permissions."
                .to_string(),
        );
    }
    Ok(plan)
}

/// Add a handler to a settings document, under its event and matcher. A group
/// with the same matcher takes it; otherwise it gets a group of its own.
fn insert_handler(
    root_doc: &mut Value,
    event: &str,
    matcher: &str,
    handler: Value,
) -> Result<(), PlanError> {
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
    Ok(())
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

    insert_handler(&mut root_doc, event, matcher, handler)?;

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
    entities: Own<'_>,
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

/// What a hook does, as the lists show it: its handler type, and the command,
/// address or prompt it runs. An address loses whatever could be a secret.
pub(super) fn handler_summary(handler: &Value) -> (String, String) {
    let kind = handler
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("command");
    let action = ["command", "url", "prompt", "tool"]
        .iter()
        .find_map(|key| handler.get(*key).and_then(Value::as_str))
        .unwrap_or("");
    let action = if kind == "http" {
        sanitize_url(action)
    } else {
        action.to_string()
    };
    (kind.to_string(), action)
}

/// How many characters of a hook's action the scan keeps for the lists.
pub(super) const ACTION_CHARS: usize = 600;

const STALE: &str = "The settings file was changed after the last scan, and this hook is no longer where it was. Rescan (F5), then try again.";

const GONE: &str = "This hook is already gone from the settings file. Rescan to refresh the list.";

/// A hook found again in its settings file.
struct Located {
    file: PathBuf,
    before_hash: String,
    doc: Value,
    event: String,
    group: usize,
    handler: usize,
}

impl Located {
    fn group_value(&self) -> &Value {
        &self.doc["hooks"][&self.event][self.group]
    }

    fn handler_value(&self) -> &Value {
        &self.group_value()["hooks"][self.handler]
    }

    fn matcher(&self) -> &str {
        self.group_value()
            .get("matcher")
            .and_then(Value::as_str)
            .unwrap_or("")
    }
}

/// Hooks that a plugin or the organisation provides are not the user's to change.
fn refuse_foreign(hook: &Entity, done: &str) -> Result<(), PlanError> {
    match hook.scope {
        Scope::Plugin => {
            let plugin = hook
                .attrs
                .get("plugin")
                .and_then(Value::as_str)
                .unwrap_or("a plugin");
            Err(PlanError::Unsupported(format!(
                "This hook comes with the plugin {plugin} and cannot be {done} on its own."
            )))
        }
        Scope::Managed | Scope::Builtin => Err(PlanError::Unsupported(format!(
            "Managed and built-in hooks cannot be {done} here."
        ))),
        Scope::User | Scope::Project | Scope::ProjectLocal => Ok(()),
    }
}

/// Find a hook again where the last scan saw it, and make sure it is still
/// the same hook. The position comes from the scan: when the file was edited
/// since, another hook can stand at that position, and acting on the position
/// alone would hit the wrong one.
fn locate(hook: &Entity) -> Result<Located, PlanError> {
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
    let group: usize = parts[3]
        .parse()
        .map_err(|_| PlanError::Unsupported("Invalid hook group index.".to_string()))?;
    let handler: usize = parts[5]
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
    let doc: Value = serde_json::from_str(&raw)
        .map_err(|e| PlanError::Blocked(format!("Settings file is not valid JSON: {e}")))?;

    let found = Located {
        file,
        before_hash,
        doc,
        event,
        group,
        handler,
    };
    if found.handler_value().is_null() {
        return Err(PlanError::NothingToDo(GONE.to_string()));
    }
    let (kind, action) = handler_summary(found.handler_value());
    let listed = |key: &str| hook.attrs.get(key).and_then(Value::as_str).unwrap_or("");
    if found.matcher() != listed("matcher")
        || kind != listed("type")
        || truncate(&action, ACTION_CHARS) != listed("action")
    {
        return Err(PlanError::Blocked(STALE.to_string()));
    }
    Ok(found)
}

/// Take a handler out of the document, and with it the group and the event
/// that it leaves empty. The order of what stays is kept.
fn remove_handler(doc: &mut Value, event: &str, group: usize, handler: usize) -> Option<Value> {
    let (removed, groups_left) = {
        let groups = doc.get_mut("hooks")?.get_mut(event)?.as_array_mut()?;
        let handlers = groups.get_mut(group)?.get_mut("hooks")?.as_array_mut()?;
        if handler >= handlers.len() {
            return None;
        }
        let removed = handlers.remove(handler);
        if handlers.is_empty() {
            groups.remove(group);
        }
        (removed, groups.len())
    };
    if groups_left == 0
        && let Some(hooks) = doc.get_mut("hooks").and_then(Value::as_object_mut)
    {
        hooks.shift_remove(event);
        if hooks.is_empty()
            && let Some(root) = doc.as_object_mut()
        {
            root.shift_remove("hooks");
        }
    }
    Some(removed)
}

/// The plan that writes a changed settings file back, with a backup first.
fn rewrite_plan(found: &Located, summary: String, step: String) -> Result<ChangePlan, PlanError> {
    let after = serde_json::to_string_pretty(&found.doc)
        .map_err(|e| PlanError::Blocked(format!("Could not serialise settings JSON: {e}")))?;
    let path_str = path_string(&found.file);
    Ok(ChangePlan {
        summary,
        steps: vec![
            format!("Keep a backup of {path_str} in agentropy's trash for {TRASH_DAYS} days."),
            step,
        ],
        ops: vec![
            FileOp::Backup {
                path: path_str.clone(),
            },
            FileOp::Write {
                path: path_str,
                before_hash: Some(found.before_hash.clone()),
                after: format!("{after}\n"),
            },
        ],
        warnings: vec![],
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}

/// What the hook runs, for a plan step: the reader must be able to tell which
/// hook is meant when several share an event.
fn what_it_runs(hook: &Entity) -> String {
    match hook.description.as_deref().filter(|text| !text.is_empty()) {
        Some(action) => format!(" It runs: {action}"),
        None => String::new(),
    }
}

pub(super) fn plan_delete(hook: &Entity) -> Result<ChangePlan, PlanError> {
    refuse_foreign(hook, "removed")?;
    let mut found = locate(hook)?;
    let event = found.event.clone();
    remove_handler(&mut found.doc, &event, found.group, found.handler)
        .ok_or_else(|| PlanError::NothingToDo(GONE.to_string()))?;
    let path_str = path_string(&found.file);
    rewrite_plan(
        &found,
        format!("Remove hook {}", hook.name),
        format!(
            "Remove hook '{}' from {path_str}.{}",
            hook.name,
            what_it_runs(hook)
        ),
    )
}

/// The handler types the form can fill in.
fn handler_type_of(handler: &Value) -> Option<HookHandlerType> {
    match handler
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("command")
    {
        "command" => Some(HookHandlerType::Command),
        "http" => Some(HookHandlerType::Http),
        "prompt" => Some(HookHandlerType::Prompt),
        "agent" => Some(HookHandlerType::Agent),
        _ => None,
    }
}

/// The field of a handler that holds what it runs.
fn action_key(kind: HookHandlerType) -> &'static str {
    match kind {
        HookHandlerType::Command => "command",
        HookHandlerType::Http => "url",
        HookHandlerType::Prompt | HookHandlerType::Agent => "prompt",
    }
}

/// What the edit form starts from. The command or prompt is returned whole
/// (the lists keep only its beginning). An address has the parts that can be
/// secret replaced by the mask; sent back unchanged, [`plan_update`] keeps
/// what is on disk.
pub fn get_hook_edit_draft(hook: &Entity) -> Result<HookInput, ReadError> {
    if hook.kind != Kind::Hook {
        return Err(ReadError::Unsupported("Item is not a hook.".to_string()));
    }
    let unsupported = |error: PlanError| ReadError::Unsupported(error.to_string());
    refuse_foreign(hook, "changed").map_err(unsupported)?;
    let found = locate(hook).map_err(unsupported)?;
    let handler = found.handler_value();
    let Some(handler_type) = handler_type_of(handler) else {
        return Err(ReadError::Unsupported(format!(
            "This hook uses the handler type '{}', which cannot be edited here yet. Edit it in its settings file.",
            handler.get("type").and_then(Value::as_str).unwrap_or("?")
        )));
    };
    let action = handler
        .get(action_key(handler_type))
        .and_then(Value::as_str)
        .unwrap_or("");
    let action = if handler_type == HookHandlerType::Http {
        mask_url(action)
    } else {
        action.to_string()
    };
    Ok(HookInput {
        scope: hook.scope,
        project: hook.project.clone(),
        event: found.event.clone(),
        matcher: found.matcher().to_string(),
        handler_type,
        action,
        timeout: handler
            .get("timeout")
            .and_then(Value::as_u64)
            .and_then(|seconds| u32::try_from(seconds).ok()),
        provider: None,
    })
}

/// The handler as the form describes it, keeping every field of the existing
/// handler that the form does not show (`async`, `statusMessage`, `if`, ...).
fn rebuild_handler(before: &Value, input: &HookInput) -> Result<Value, PlanError> {
    let mut input = input.clone();
    if input.handler_type == HookHandlerType::Http {
        let on_disk = before.get("url").and_then(Value::as_str);
        input.action = unmask_url(input.action.trim(), on_disk).ok_or_else(|| {
            PlanError::Blocked(
                "The address still holds a hidden value with nothing behind it on disk. Type the real value in its place."
                    .to_string(),
            )
        })?;
    }
    let fresh = build_handler_json(&input)?;
    let same_type = handler_type_of(before) == Some(input.handler_type);
    let mut handler = match before.as_object() {
        Some(fields) if same_type => fields.clone(),
        _ => Map::new(),
    };
    for key in ["command", "url", "prompt", "timeout"] {
        if fresh.get(key).is_none() {
            handler.shift_remove(key);
        }
    }
    if let Value::Object(fields) = fresh {
        for (key, value) in fields {
            handler.insert(key, value);
        }
    }
    Ok(Value::Object(handler))
}

/// Change a hook where it is: what it runs, its timeout, its matcher or its
/// event. It stays in its settings file; Copy to… is what moves a hook.
pub(super) fn plan_update(hook: &Entity, input: &HookInput) -> Result<ChangePlan, PlanError> {
    refuse_foreign(hook, "changed")?;
    if input.scope != hook.scope || input.project != hook.project {
        return Err(PlanError::Blocked(
            "An edit keeps a hook in its settings file. To put it in another place, use Copy to… and then remove this one."
                .to_string(),
        ));
    }
    let mut found = locate(hook)?;
    let event = input.event.trim().to_string();
    let matcher = input.matcher.trim().to_string();
    // An event this version does not offer is kept as long as it is not changed.
    if event != found.event && !HOOK_EVENTS.contains(&event.as_str()) {
        return Err(PlanError::Blocked(format!(
            "Unsupported hook event '{event}'. Expected one of: {}.",
            HOOK_EVENTS.join(", ")
        )));
    }
    let before = found.handler_value().clone();
    let handler = rebuild_handler(&before, input)?;
    let moved = event != found.event || matcher != found.matcher();

    if !moved && handler == before {
        return Err(PlanError::NothingToDo("Nothing was changed.".to_string()));
    }
    if moved {
        let old_event = found.event.clone();
        remove_handler(&mut found.doc, &old_event, found.group, found.handler)
            .ok_or_else(|| PlanError::NothingToDo(GONE.to_string()))?;
        insert_handler(&mut found.doc, &event, &matcher, handler)?;
    } else {
        let pointer = hook.source.pointer.as_deref().unwrap_or_default();
        let slot = found
            .doc
            .pointer_mut(pointer)
            .ok_or_else(|| PlanError::NothingToDo(GONE.to_string()))?;
        *slot = handler;
    }

    let label = if matcher.is_empty() {
        event.clone()
    } else {
        format!("{event} [{matcher}]")
    };
    let path_str = path_string(&found.file);
    let mut plan = rewrite_plan(
        &found,
        format!("Update hook {label}"),
        format!(
            "Change hook '{}' in {path_str}. It will run: {}",
            hook.name,
            truncate(input.action.trim(), 200)
        ),
    )?;
    plan.warnings.push(
        "Hooks execute shell commands or requests automatically; review the command carefully before applying."
            .to_string(),
    );
    Ok(plan)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Source;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "agentropy-hooks-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    const SETTINGS: &str = r#"{
  "model": "opus",
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          { "type": "command", "command": "echo checking", "timeout": 10, "async": true }
        ]
      }
    ]
  },
  "env": { "B": "2", "A": "1" }
}
"#;

    /// The hook as a scan of `SETTINGS` lists it.
    fn listed(file: &Path) -> Entity {
        let doc: Value = serde_json::from_str(SETTINGS).unwrap();
        let handler = &doc["hooks"]["PreToolUse"][0]["hooks"][0];
        let (kind, action) = handler_summary(handler);
        Entity {
            id: "hook:test".to_string(),
            provider: "claude".to_string(),
            kind: Kind::Hook,
            name: "PreToolUse [Bash]".to_string(),
            description: Some(action.clone()),
            scope: Scope::User,
            project: None,
            source: Source {
                path: path_string(file),
                pointer: Some("/hooks/PreToolUse/0/hooks/0".to_string()),
            },
            status: crate::model::Status::Active,
            consumers: Vec::new(),
            size_bytes: 0,
            modified_ms: None,
            sensitive: false,
            attrs: json!({ "event": "PreToolUse", "matcher": "Bash", "type": kind, "action": action, "timeout": 10 }),
        }
    }

    fn written(plan: &ChangePlan) -> Value {
        let after = plan
            .ops
            .iter()
            .find_map(|op| match op {
                FileOp::Write { after, .. } => Some(after.as_str()),
                _ => None,
            })
            .expect("the plan writes the settings file");
        serde_json::from_str(after).unwrap()
    }

    fn input(event: &str, matcher: &str, action: &str, timeout: Option<u32>) -> HookInput {
        HookInput {
            scope: Scope::User,
            project: None,
            event: event.to_string(),
            matcher: matcher.to_string(),
            handler_type: HookHandlerType::Command,
            action: action.to_string(),
            timeout,
            provider: None,
        }
    }

    #[test]
    fn a_delete_refuses_when_another_hook_took_the_place() {
        let dir = scratch("stale");
        let file = dir.join("settings.json");
        std::fs::write(&file, SETTINGS).unwrap();
        let hook = listed(&file);

        // Untouched file: the hook is removed, and the plan says what it runs.
        let plan = plan_delete(&hook).unwrap();
        assert!(written(&plan).get("hooks").is_none());
        assert!(plan.steps[1].contains("echo checking"), "{:?}", plan.steps);

        // Someone puts another hook in front of it, behind agentropy's back.
        let mut doc: Value = serde_json::from_str(SETTINGS).unwrap();
        doc["hooks"]["PreToolUse"][0]["hooks"]
            .as_array_mut()
            .unwrap()
            .insert(0, json!({ "type": "command", "command": "echo inserted" }));
        std::fs::write(&file, serde_json::to_string_pretty(&doc).unwrap()).unwrap();

        match plan_delete(&hook) {
            Err(PlanError::Blocked(reason)) => assert!(reason.contains("Rescan"), "{reason}"),
            other => panic!("expected a refusal, got {other:?}"),
        }
        // And the edit form is refused the same way.
        assert!(get_hook_edit_draft(&hook).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_edit_changes_the_hook_in_place_and_keeps_what_the_form_does_not_show() {
        let dir = scratch("edit");
        let file = dir.join("settings.json");
        std::fs::write(&file, SETTINGS).unwrap();
        let hook = listed(&file);

        let draft = get_hook_edit_draft(&hook).unwrap();
        assert_eq!(draft.action, "echo checking");
        assert_eq!(draft.timeout, Some(10));
        assert_eq!(draft.matcher, "Bash");

        // Nothing changed: nothing to do.
        assert!(matches!(
            plan_update(&hook, &draft),
            Err(PlanError::NothingToDo(_))
        ));

        // A new command and no timeout, same event and matcher.
        let plan = plan_update(&hook, &input("PreToolUse", "Bash", "echo changed", None)).unwrap();
        let doc = written(&plan);
        let handler = &doc["hooks"]["PreToolUse"][0]["hooks"][0];
        assert_eq!(handler["command"], "echo changed");
        assert_eq!(
            handler["async"], true,
            "a field the form does not show stays"
        );
        assert!(handler.get("timeout").is_none());
        // The rest of the file keeps its content and its order.
        let keys: Vec<&String> = doc.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["model", "hooks", "env"]);
        let env: Vec<&String> = doc["env"].as_object().unwrap().keys().collect();
        assert_eq!(env, ["B", "A"]);

        // Another event: the hook moves, and the group it leaves empty goes.
        let plan = plan_update(&hook, &input("Stop", "", "echo changed", Some(5))).unwrap();
        let doc = written(&plan);
        assert!(doc["hooks"].get("PreToolUse").is_none());
        assert_eq!(
            doc["hooks"]["Stop"][0]["hooks"][0]["command"],
            "echo changed"
        );
        assert_eq!(doc["hooks"]["Stop"][0]["hooks"][0]["timeout"], 5);

        // Another place is refused: that is what Copy to… is for.
        let mut elsewhere = input("PreToolUse", "Bash", "echo changed", None);
        elsewhere.scope = Scope::Project;
        elsewhere.project = Some("p".to_string());
        assert!(matches!(
            plan_update(&hook, &elsewhere),
            Err(PlanError::Blocked(_))
        ));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_hidden_address_is_kept_as_it_is_on_disk() {
        let dir = scratch("http");
        let file = dir.join("settings.json");
        let settings = json!({ "hooks": { "Stop": [ { "hooks": [
            { "type": "http", "url": "https://me:pw@hooks.example.invalid/done?key=abc" }
        ] } ] } });
        std::fs::write(&file, serde_json::to_string_pretty(&settings).unwrap()).unwrap();
        let (kind, action) = handler_summary(&settings["hooks"]["Stop"][0]["hooks"][0]);
        let mut hook = listed(&file);
        hook.name = "Stop".to_string();
        hook.source.pointer = Some("/hooks/Stop/0/hooks/0".to_string());
        hook.attrs = json!({ "event": "Stop", "matcher": "", "type": kind, "action": action });

        let mut draft = get_hook_edit_draft(&hook).unwrap();
        assert!(
            !draft.action.contains("pw") && !draft.action.contains("abc"),
            "{}",
            draft.action
        );

        // Only the timeout is changed: the address goes back exactly as it was.
        draft.timeout = Some(30);
        let doc = written(&plan_update(&hook, &draft).unwrap());
        let handler = &doc["hooks"]["Stop"][0]["hooks"][0];
        assert_eq!(
            handler["url"],
            "https://me:pw@hooks.example.invalid/done?key=abc"
        );
        assert_eq!(handler["timeout"], 30);
        let _ = std::fs::remove_dir_all(dir);
    }
}
