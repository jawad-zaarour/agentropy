//! Hooks listed inside a JSON document.
//!
//! Two shapes are in use. Codex (`hooks.json`) follows Claude Code: under
//! `hooks`, each event has groups of `{ matcher, hooks: [handler] }`.
//! Antigravity (`hooks.json`) names its hooks:
//! `{ "<name>": { enabled, "<Event>": [...] } }`, where only the tool events
//! have groups and the others list handlers directly.
//!
//! A timeout is given in seconds to and from this module, whatever the file
//! counts in.

use std::path::PathBuf;

use serde_json::{Map, Value, json};

use super::Kit;
use super::docs;
use super::mcp::rewrite;
use crate::fsutil::path_string;
use crate::host::{Host, ReadError};
use crate::ids::{pointer_token, truncate};
use crate::model::{Entity, HookHandlerType, HookInput, Kind, Scope, Status};
use crate::provider::Landing;
use crate::safety::{ChangePlan, PlanError};
use crate::transfer::{HookMoment, PortableHook};

/// How much of a hook's command is kept in the inventory.
const ACTION_CHARS: usize = 400;

/// How one tool writes its hooks down.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Flavor {
    /// True where hooks have names (Antigravity). Otherwise the events are
    /// under the key `hooks`.
    pub named: bool,
    /// Every event the tool has.
    pub events: &'static [&'static str],
    /// The events whose entries are groups with a matcher. `None`: all of them.
    pub grouped: Option<&'static [&'static str]>,
    /// How many milliseconds one unit of a written timeout is.
    pub timeout_unit_ms: u32,
    /// What each moment the tools share is called here.
    pub moments: &'static [(HookMoment, &'static str)],
}

pub(crate) const CODEX: Flavor = Flavor {
    named: false,
    events: &[
        "PreToolUse",
        "PermissionRequest",
        "PostToolUse",
        "PreCompact",
        "PostCompact",
        "UserPromptSubmit",
        "SubagentStart",
        "SubagentStop",
        "Stop",
        "PreModelRequest",
        "PostModelRequest",
        "Interrupt",
        "SessionStart",
        "SessionEnd",
    ],
    grouped: None,
    timeout_unit_ms: 1000,
    moments: &[
        (HookMoment::SessionStart, "SessionStart"),
        (HookMoment::SessionEnd, "SessionEnd"),
        (HookMoment::BeforePrompt, "UserPromptSubmit"),
        (HookMoment::BeforeTool, "PreToolUse"),
        (HookMoment::AfterTool, "PostToolUse"),
        (HookMoment::AfterAnswer, "Stop"),
        (HookMoment::BeforeCompact, "PreCompact"),
    ],
};

pub(crate) const ANTIGRAVITY: Flavor = Flavor {
    named: true,
    events: &[
        "SessionStart",
        "PreToolUse",
        "PostToolUse",
        "PreInvocation",
        "PostInvocation",
        "Stop",
    ],
    grouped: Some(&["PreToolUse", "PostToolUse"]),
    timeout_unit_ms: 1000,
    moments: &[
        (HookMoment::SessionStart, "SessionStart"),
        (HookMoment::BeforePrompt, "PreInvocation"),
        (HookMoment::BeforeTool, "PreToolUse"),
        (HookMoment::AfterTool, "PostToolUse"),
        (HookMoment::AfterAnswer, "Stop"),
    ],
};

impl Flavor {
    fn is_grouped(&self, event: &str) -> bool {
        self.grouped.is_none_or(|events| events.contains(&event))
    }

    /// A written timeout as seconds, rounded up.
    fn seconds(&self, written: &Value) -> Option<u32> {
        let units = written.as_u64()?;
        let ms = units.saturating_mul(u64::from(self.timeout_unit_ms));
        u32::try_from(ms.div_ceil(1000)).ok()
    }

    /// Seconds as this tool writes a timeout.
    fn written(&self, seconds: u32) -> u64 {
        u64::from(seconds) * 1000 / u64::from(self.timeout_unit_ms)
    }
}

/// One handler found in a document.
struct Found<'a> {
    /// Where it is: a JSON pointer.
    pointer: String,
    /// The name of the hook it belongs to, where hooks have names.
    hook: Option<&'a str>,
    event: &'a str,
    matcher: &'a str,
    handler: &'a Value,
    enabled: bool,
}

/// What a handler does, in a line: its kind and its command.
fn summary(handler: &Value) -> (String, String) {
    let kind = handler
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("command");
    let action = ["command", "url", "prompt", "tool"]
        .iter()
        .find_map(|key| handler.get(*key).and_then(Value::as_str))
        .unwrap_or("");
    (kind.to_string(), action.to_string())
}

/// Every handler of a document, in the order written.
fn found<'a>(document: &'a Value, flavor: &Flavor) -> Vec<Found<'a>> {
    let mut out = Vec::new();
    let mut events_in =
        |events: &'a Map<String, Value>, prefix: String, hook: Option<&'a str>, enabled: bool| {
            for (event, entries) in events {
                let Some(entries) = entries.as_array() else {
                    continue;
                };
                for (index, entry) in entries.iter().enumerate() {
                    let at = format!("{prefix}/{}/{index}", pointer_token(event));
                    match entry.get("hooks").and_then(Value::as_array) {
                        // A group: a matcher and the handlers it runs.
                        Some(handlers) => {
                            let matcher =
                                entry.get("matcher").and_then(Value::as_str).unwrap_or("");
                            for (place, handler) in handlers.iter().enumerate() {
                                out.push(Found {
                                    pointer: format!("{at}/hooks/{place}"),
                                    hook,
                                    event,
                                    matcher,
                                    handler,
                                    enabled,
                                });
                            }
                        }
                        // A handler listed directly.
                        None if entry.is_object() => out.push(Found {
                            pointer: at,
                            hook,
                            event,
                            matcher: "",
                            handler: entry,
                            enabled,
                        }),
                        None => {}
                    }
                }
            }
        };
    if flavor.named {
        for (name, hook) in document.as_object().into_iter().flatten() {
            let Some(fields) = hook.as_object() else {
                continue;
            };
            let enabled = fields.get("enabled").and_then(Value::as_bool) != Some(false);
            events_in(
                fields,
                format!("/{}", pointer_token(name)),
                Some(name),
                enabled,
            );
        }
    } else if let Some(events) = document.get("hooks").and_then(Value::as_object) {
        events_in(events, "/hooks".to_string(), None, true);
    }
    out
}

/// What the scan says about one hook.
pub(crate) struct Listed {
    pub pointer: String,
    pub name: String,
    pub description: String,
    pub status: Status,
    pub attrs: Value,
}

pub(crate) fn listed(document: &Value, flavor: &Flavor) -> Vec<Listed> {
    found(document, flavor)
        .into_iter()
        .map(|hook| {
            let (kind, action) = summary(hook.handler);
            let mut attrs = json!({
                "event": hook.event,
                "matcher": hook.matcher,
                "type": kind,
                "action": truncate(&action, ACTION_CHARS),
            });
            if let Some(seconds) = hook
                .handler
                .get("timeout")
                .and_then(|written| flavor.seconds(written))
            {
                attrs["timeout"] = json!(seconds);
            }
            if let Some(name) = hook.hook {
                attrs["hookName"] = json!(name);
            }
            Listed {
                pointer: hook.pointer,
                name: if hook.matcher.is_empty() {
                    hook.event.to_string()
                } else {
                    format!("{} [{}]", hook.event, hook.matcher)
                },
                description: truncate(&action, 200),
                status: if hook.enabled {
                    Status::Active
                } else {
                    Status::Disabled
                },
                attrs,
            }
        })
        .collect()
}

fn checked(input: &HookInput, flavor: &Flavor, tool: &str) -> Result<(), PlanError> {
    if !flavor.events.contains(&input.event.as_str()) {
        return Err(PlanError::Blocked(format!(
            "{tool} has no hook event called '{}'. It has: {}.",
            input.event,
            flavor.events.join(", ")
        )));
    }
    if input.handler_type != HookHandlerType::Command {
        return Err(PlanError::Unsupported(format!(
            "A hook of {tool} runs a command. Other kinds of hook can be added for Claude Code only."
        )));
    }
    if input.action.trim().is_empty() {
        return Err(PlanError::Blocked(
            "A hook needs the command it runs.".to_string(),
        ));
    }
    Ok(())
}

fn handler_of(input: &HookInput, flavor: &Flavor, before: Option<&Value>) -> Value {
    // What the form does not show (a name, a status message) stays.
    let mut handler = before
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    handler.insert("type".to_string(), json!("command"));
    handler.insert("command".to_string(), json!(input.action.trim()));
    match input.timeout {
        Some(seconds) => {
            handler.insert("timeout".to_string(), json!(flavor.written(seconds)));
        }
        None => {
            handler.shift_remove("timeout");
        }
    }
    Value::Object(handler)
}

/// Put a handler into the events of one hook list.
fn add(events: &mut Map<String, Value>, input: &HookInput, flavor: &Flavor, handler: Value) {
    let entries = events
        .entry(input.event.clone())
        .or_insert_with(|| json!([]));
    let Some(entries) = entries.as_array_mut() else {
        return;
    };
    if !flavor.is_grouped(&input.event) {
        entries.push(handler);
        return;
    }
    // Beside the handlers that already run for the same matcher, or in a group of its own.
    let same = entries.iter_mut().find(|group| {
        group.get("matcher").and_then(Value::as_str).unwrap_or("") == input.matcher
            && group.get("hooks").is_some_and(Value::is_array)
    });
    match same
        .and_then(|group| group.get_mut("hooks"))
        .and_then(Value::as_array_mut)
    {
        Some(handlers) => handlers.push(handler),
        None => entries.push(json!({ "matcher": input.matcher, "hooks": [handler] })),
    }
}

/// Take the handler at `pointer` out, and whatever that leaves empty: its
/// group, its event, and the hook that owned it (a named hook, or the `hooks`
/// key). Gives the handler.
fn take(document: &mut Value, pointer: &str, flavor: &Flavor) -> Option<Value> {
    let tokens: Vec<String> = pointer
        .split('/')
        .skip(1)
        .map(|token| token.replace("~1", "/").replace("~0", "~"))
        .collect();
    // `<owner>/<event>/<entry>` for a handler listed directly, and
    // `<owner>/<event>/<group>/hooks/<handler>` for one in a group.
    let (owner, event, entry, inner) = match tokens.as_slice() {
        [owner, event, entry] => (owner, event, entry, None),
        [owner, event, entry, hooks, handler] if hooks == "hooks" => {
            (owner, event, entry, Some(handler))
        }
        _ => return None,
    };
    if !flavor.named && owner != "hooks" {
        return None;
    }
    let entry: usize = entry.parse().ok()?;
    let fields = document.as_object_mut()?;
    let events = fields.get_mut(owner)?.as_object_mut()?;
    let entries = events.get_mut(event)?.as_array_mut()?;
    let handler = match inner {
        None => {
            if entry >= entries.len() || entries[entry].get("hooks").is_some() {
                return None;
            }
            entries.remove(entry)
        }
        Some(inner) => {
            let inner: usize = inner.parse().ok()?;
            let handlers = entries.get_mut(entry)?.get_mut("hooks")?.as_array_mut()?;
            if inner >= handlers.len() {
                return None;
            }
            let handler = handlers.remove(inner);
            if handlers.is_empty() {
                entries.remove(entry);
            }
            handler
        }
    };
    if entries.is_empty() {
        events.shift_remove(event);
    }
    // A named hook holds nothing but its switch; the `hooks` key nothing at all.
    if events.keys().all(|key| flavor.named && key == "enabled") {
        fields.shift_remove(owner);
    }
    Some(handler)
}

/// A name for a new hook where hooks have names: the event, numbered when taken.
fn free_name(document: &Value, event: &str) -> String {
    let mut base = String::new();
    for (index, letter) in event.chars().enumerate() {
        if letter.is_ascii_uppercase() && index > 0 {
            base.push('-');
        }
        base.push(letter.to_ascii_lowercase());
    }
    let taken = |name: &str| document.get(name).is_some();
    if !taken(&base) {
        return base;
    }
    (2..)
        .map(|n| format!("{base}-{n}"))
        .find(|name| !taken(name))
        .unwrap_or(base)
}

fn serialise(document: &Value) -> String {
    serde_json::to_string_pretty(document).unwrap_or_default() + "\n"
}

struct Opened {
    path: PathBuf,
    text: Option<String>,
    document: Value,
}

fn open(host: &Host, path: PathBuf) -> Result<Opened, PlanError> {
    if docs::is_toml(&path) {
        return Err(PlanError::Unsupported(format!(
            "This hook is written in {}, which agentropy does not rewrite. Change it there.",
            path_string(&path)
        )));
    }
    let text = docs::text(host, &path).map_err(|error| PlanError::Blocked(error.to_string()))?;
    let document = match &text {
        Some(text) => docs::parse(&path, text).map_err(|error| {
            PlanError::Blocked(format!(
                "{} is not valid, so it is left alone: {error}",
                path_string(&path)
            ))
        })?,
        None => json!({}),
    };
    if !document.is_object() {
        return Err(PlanError::Blocked(format!(
            "{} does not hold what a hooks file holds, so it is left alone.",
            path_string(&path)
        )));
    }
    Ok(Opened {
        path,
        text,
        document,
    })
}

fn insert(
    document: &mut Value,
    input: &HookInput,
    flavor: &Flavor,
    handler: Value,
    into: Option<&str>,
) {
    if flavor.named {
        let name = into
            .map(str::to_string)
            .unwrap_or_else(|| free_name(document, &input.event));
        let Some(fields) = document.as_object_mut() else {
            return;
        };
        let hook = fields
            .entry(name)
            .or_insert_with(|| json!({ "enabled": true }));
        if let Some(events) = hook.as_object_mut() {
            add(events, input, flavor, handler);
        }
    } else {
        let Some(fields) = document.as_object_mut() else {
            return;
        };
        let events = fields.entry("hooks").or_insert_with(|| json!({}));
        if let Some(events) = events.as_object_mut() {
            add(events, input, flavor, handler);
        }
    }
}

fn located<'a>(
    kit: &'a Kit,
    host: &Host,
    entity: &Entity,
    entities: &[Entity],
) -> Result<(&'a Flavor, PathBuf), PlanError> {
    if entity.kind != Kind::Hook {
        return Err(PlanError::Unsupported("Item is not a hook.".to_string()));
    }
    if !matches!(
        entity.scope,
        Scope::User | Scope::Project | Scope::ProjectLocal
    ) {
        return Err(PlanError::Unsupported(
            "This hook comes with a plugin or with the tool itself, so it cannot be changed here."
                .to_string(),
        ));
    }
    kit.hooks_of(host, entity, entities).ok_or_else(|| {
        PlanError::Unsupported(format!(
            "{} is not a file {} lists its hooks in.",
            entity.source.path, kit.name
        ))
    })
}

/// The handler a listed hook stands for, checked against what was listed:
/// when the file was edited since the scan, the place can hold another hook.
fn same_hook<'a>(document: &'a Value, entity: &Entity) -> Result<&'a Value, PlanError> {
    let moved = || {
        PlanError::Blocked(
            "The hooks file changed since it was listed. Rescan, then try again.".to_string(),
        )
    };
    let pointer = entity.source.pointer.as_deref().ok_or_else(moved)?;
    let handler = document.pointer(pointer).ok_or_else(moved)?;
    let (_, action) = summary(handler);
    let listed = entity
        .attrs
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("");
    if truncate(&action, ACTION_CHARS) != listed {
        return Err(moved());
    }
    Ok(handler)
}

/// Add a hook to the file for its scope.
pub(crate) fn plan_create(
    kit: &Kit,
    host: &Host,
    input: &HookInput,
    entities: &[Entity],
) -> Result<ChangePlan, PlanError> {
    let (flavor, path) = kit.hooks_file(host, input.scope, input.project.as_deref(), entities)?;
    checked(input, flavor, kit.name)?;
    let mut opened = open(host, path)?;
    insert(
        &mut opened.document,
        input,
        flavor,
        handler_of(input, flavor, None),
        None,
    );

    let mut plan = rewrite(
        &opened.path,
        opened.text.as_deref(),
        serialise(&opened.document),
    );
    plan.summary = format!("Add a {} hook to {}", input.event, kit.name);
    plan.steps.push(format!(
        "Add the hook to {}. It will run: {}",
        path_string(&opened.path),
        truncate(input.action.trim(), 200)
    ));
    plan.warnings.push(format!(
        "A hook runs its command on your machine whenever {} reaches '{}'. Add only commands you trust.",
        kit.name, input.event
    ));
    if let Some(note) = kit.hook_note {
        plan.warnings.push(note.to_string());
    }
    Ok(plan)
}

/// Change a hook where it is: its command, timeout, matcher or event.
pub(crate) fn plan_update(
    kit: &Kit,
    host: &Host,
    entity: &Entity,
    input: &HookInput,
    entities: &[Entity],
) -> Result<ChangePlan, PlanError> {
    let (flavor, path) = located(kit, host, entity, entities)?;
    checked(input, flavor, kit.name)?;
    let mut opened = open(host, path)?;
    same_hook(&opened.document, entity)?;
    let pointer = entity.source.pointer.clone().unwrap_or_default();
    let hook_name = entity
        .attrs
        .get("hookName")
        .and_then(Value::as_str)
        .map(str::to_string);
    let before = take(&mut opened.document, &pointer, flavor).ok_or_else(|| {
        PlanError::Blocked(
            "The hooks file changed since it was listed. Rescan, then try again.".to_string(),
        )
    })?;
    insert(
        &mut opened.document,
        input,
        flavor,
        handler_of(input, flavor, Some(&before)),
        hook_name.as_deref(),
    );

    let mut plan = rewrite(
        &opened.path,
        opened.text.as_deref(),
        serialise(&opened.document),
    );
    plan.summary = format!("Change hook {} of {}", entity.name, kit.name);
    plan.steps.push(format!(
        "Change the hook in {}. It will run: {}",
        path_string(&opened.path),
        truncate(input.action.trim(), 200)
    ));
    if let Some(note) = kit.hook_note {
        plan.warnings.push(note.to_string());
    }
    Ok(plan)
}

/// Take a hook out of its file. The file as it was is kept in the trash.
pub(crate) fn plan_delete(
    kit: &Kit,
    host: &Host,
    entity: &Entity,
    entities: &[Entity],
) -> Result<ChangePlan, PlanError> {
    let (flavor, path) = located(kit, host, entity, entities)?;
    let mut opened = open(host, path)?;
    let (_, action) = summary(same_hook(&opened.document, entity)?);
    let pointer = entity.source.pointer.clone().unwrap_or_default();
    take(&mut opened.document, &pointer, flavor);

    let mut plan = rewrite(
        &opened.path,
        opened.text.as_deref(),
        serialise(&opened.document),
    );
    plan.summary = format!("Remove hook {} from {}", entity.name, kit.name);
    plan.steps.push(format!(
        "Take the hook out of {}. It runs: {}",
        path_string(&opened.path),
        truncate(&action, 200)
    ));
    Ok(plan)
}

/// What the form for changing a hook is filled with.
pub(crate) fn draft(
    kit: &Kit,
    host: &Host,
    entity: &Entity,
    entities: &[Entity],
) -> Result<HookInput, ReadError> {
    let (flavor, path) = located(kit, host, entity, entities)
        .map_err(|error| ReadError::Unsupported(error.to_string()))?;
    let document = docs::load(host, &path)?.ok_or(ReadError::NotFound)?;
    let pointer = entity
        .source
        .pointer
        .as_deref()
        .ok_or(ReadError::NotFound)?;
    let hook = found(&document, flavor)
        .into_iter()
        .find(|hook| hook.pointer == pointer)
        .ok_or(ReadError::NotFound)?;
    let (_, action) = summary(hook.handler);
    Ok(HookInput {
        provider: Some(kit.provider.to_string()),
        scope: entity.scope,
        project: entity.project.clone(),
        event: hook.event.to_string(),
        matcher: hook.matcher.to_string(),
        handler_type: HookHandlerType::Command,
        action,
        timeout: hook
            .handler
            .get("timeout")
            .and_then(|written| flavor.seconds(written)),
    })
}

/// A hook in the form any tool can take.
pub(crate) fn export(
    kit: &Kit,
    host: &Host,
    entity: &Entity,
    entities: &[Entity],
) -> Result<PortableHook, PlanError> {
    let (flavor, _) = kit
        .hooks_of(host, entity, entities)
        .ok_or_else(|| PlanError::Unsupported("This hook's file is not known.".to_string()))?;
    let input = draft(kit, host, entity, entities)
        .map_err(|error| PlanError::Blocked(error.to_string()))?;
    portable(&input, flavor.moments, kit.name)
}

/// A hook's form input as something another tool can take. Refused when the
/// hook runs at a moment only its own tool has.
pub(crate) fn portable(
    input: &HookInput,
    moments: &[(HookMoment, &str)],
    tool: &str,
) -> Result<PortableHook, PlanError> {
    if input.handler_type != HookHandlerType::Command {
        return Err(PlanError::Unsupported(format!(
            "Only a hook that runs a command can be copied to another tool. This one is of another kind that only {tool} has."
        )));
    }
    let moment = moments
        .iter()
        .find(|(_, event)| *event == input.event)
        .map(|(moment, _)| *moment)
        .ok_or_else(|| {
            PlanError::Unsupported(format!(
                "This hook runs at '{}', a moment only {tool} has. It cannot be copied to another tool.",
                input.event
            ))
        })?;
    Ok(PortableHook {
        moment,
        matcher: input.matcher.clone(),
        command: input.action.clone(),
        timeout_secs: input.timeout,
    })
}

/// The form input that adds a hook handed over from another tool. Refused
/// when this tool has nothing that runs at the same moment.
pub(crate) fn input_from(
    item: &PortableHook,
    landing: Landing<'_>,
    moments: &[(HookMoment, &str)],
    provider: &str,
    tool: &str,
) -> Result<HookInput, PlanError> {
    let event = moments
        .iter()
        .find(|(moment, _)| *moment == item.moment)
        .map(|(_, event)| *event)
        .ok_or_else(|| {
            PlanError::Unsupported(format!(
                "{tool} has no hook that runs {}. This hook cannot be copied to it.",
                item.moment.words()
            ))
        })?;
    Ok(HookInput {
        provider: Some(provider.to_string()),
        scope: landing.scope,
        project: landing.project.map(str::to_string),
        event: event.to_string(),
        matcher: item.matcher.clone(),
        handler_type: HookHandlerType::Command,
        action: item.command.clone(),
        timeout: item.timeout_secs,
    })
}

/// What a plan says when a hook arrives from another tool: it is copied as
/// it is, and that is not always enough.
pub(crate) const HANDED_OVER: &str = "The command is copied as it is. Each tool hands a hook its own input and has its own names for its tools: check the command and the matcher before relying on it.";

#[cfg(test)]
mod tests {
    use super::*;

    /// A tool with words of its own for the same moments, that counts a timeout in milliseconds.
    const MILLIS: Flavor = Flavor {
        named: false,
        events: &[
            "SessionStart",
            "SessionEnd",
            "BeforeAgent",
            "AfterAgent",
            "BeforeModel",
            "AfterModel",
            "BeforeToolSelection",
            "BeforeTool",
            "AfterTool",
            "PreCompress",
            "Notification",
        ],
        grouped: None,
        timeout_unit_ms: 1,
        moments: &[
            (HookMoment::SessionStart, "SessionStart"),
            (HookMoment::SessionEnd, "SessionEnd"),
            (HookMoment::BeforePrompt, "BeforeAgent"),
            (HookMoment::BeforeTool, "BeforeTool"),
            (HookMoment::AfterTool, "AfterTool"),
            (HookMoment::AfterAnswer, "AfterAgent"),
            (HookMoment::BeforeCompact, "PreCompress"),
            (HookMoment::Notification, "Notification"),
        ],
    };

    fn input(event: &str, matcher: &str, command: &str, timeout: Option<u32>) -> HookInput {
        HookInput {
            provider: None,
            scope: Scope::User,
            project: None,
            event: event.to_string(),
            matcher: matcher.to_string(),
            handler_type: HookHandlerType::Command,
            action: command.to_string(),
            timeout,
        }
    }

    fn names(document: &Value, flavor: &Flavor) -> Vec<(String, String, String)> {
        listed(document, flavor)
            .into_iter()
            .map(|hook| (hook.name, hook.description, hook.pointer))
            .collect()
    }

    #[test]
    fn hooks_under_events_are_added_listed_and_removed() {
        let mut document = json!({ "description": "mine" });
        let first = input("PreToolUse", "Bash", "python3 check.py", Some(30));
        insert(
            &mut document,
            &first,
            &CODEX,
            handler_of(&first, &CODEX, None),
            None,
        );
        let second = input("PreToolUse", "Bash", "./log.sh", None);
        insert(
            &mut document,
            &second,
            &CODEX,
            handler_of(&second, &CODEX, None),
            None,
        );
        let third = input("Stop", "", "./done.sh", None);
        insert(
            &mut document,
            &third,
            &CODEX,
            handler_of(&third, &CODEX, None),
            None,
        );

        // The same matcher shares a group; another event gets its own.
        assert_eq!(
            document,
            json!({ "description": "mine", "hooks": {
                "PreToolUse": [{ "matcher": "Bash", "hooks": [
                    { "type": "command", "command": "python3 check.py", "timeout": 30 },
                    { "type": "command", "command": "./log.sh" } ] }],
                "Stop": [{ "matcher": "", "hooks": [{ "type": "command", "command": "./done.sh" }] }]
            } })
        );
        assert_eq!(
            names(&document, &CODEX),
            [
                (
                    "PreToolUse [Bash]".to_string(),
                    "python3 check.py".to_string(),
                    "/hooks/PreToolUse/0/hooks/0".to_string()
                ),
                (
                    "PreToolUse [Bash]".to_string(),
                    "./log.sh".to_string(),
                    "/hooks/PreToolUse/0/hooks/1".to_string()
                ),
                (
                    "Stop".to_string(),
                    "./done.sh".to_string(),
                    "/hooks/Stop/0/hooks/0".to_string()
                ),
            ]
        );
        assert_eq!(listed(&document, &CODEX)[0].attrs["timeout"], 30);

        // Removing one of two leaves the group; removing the last removes the event.
        assert_eq!(
            take(&mut document, "/hooks/PreToolUse/0/hooks/0", &CODEX).unwrap()["command"],
            "python3 check.py"
        );
        assert_eq!(names(&document, &CODEX).len(), 2);
        take(&mut document, "/hooks/PreToolUse/0/hooks/0", &CODEX);
        assert_eq!(
            document["hooks"],
            json!({ "Stop": [{ "matcher": "", "hooks": [{ "type": "command", "command": "./done.sh" }] }] })
        );
        // A place that is not there takes nothing, and neither does another key of the file.
        assert!(take(&mut document, "/hooks/Stop/0/hooks/7", &CODEX).is_none());
        assert!(take(&mut document, "/hooks/Nope/0/hooks/0", &CODEX).is_none());
        assert!(take(&mut document, "/description/Stop/0", &CODEX).is_none());
        assert!(take(&mut document, "/hooks/Stop/0", &CODEX).is_none());
        // The last hook gone, the `hooks` key goes; the rest of the file stays.
        take(&mut document, "/hooks/Stop/0/hooks/0", &CODEX);
        assert_eq!(document, json!({ "description": "mine" }));
    }

    #[test]
    fn named_hooks_have_groups_for_tool_events_only() {
        let mut document = json!({});
        let tool = input("PreToolUse", "run_command", "./check.sh", Some(10));
        insert(
            &mut document,
            &tool,
            &ANTIGRAVITY,
            handler_of(&tool, &ANTIGRAVITY, None),
            None,
        );
        let stop = input("Stop", "", "./verify.sh", None);
        insert(
            &mut document,
            &stop,
            &ANTIGRAVITY,
            handler_of(&stop, &ANTIGRAVITY, None),
            None,
        );
        let again = input("Stop", "", "./again.sh", None);
        insert(
            &mut document,
            &again,
            &ANTIGRAVITY,
            handler_of(&again, &ANTIGRAVITY, None),
            None,
        );
        assert_eq!(
            document,
            json!({
                "pre-tool-use": { "enabled": true, "PreToolUse": [
                    { "matcher": "run_command", "hooks": [{ "type": "command", "command": "./check.sh", "timeout": 10 }] } ] },
                "stop": { "enabled": true, "Stop": [{ "type": "command", "command": "./verify.sh" }] },
                "stop-2": { "enabled": true, "Stop": [{ "type": "command", "command": "./again.sh" }] }
            })
        );
        let all = listed(&document, &ANTIGRAVITY);
        assert_eq!(all.len(), 3);
        assert_eq!(all[0].pointer, "/pre-tool-use/PreToolUse/0/hooks/0");
        assert_eq!(all[1].pointer, "/stop/Stop/0");
        assert_eq!(all[0].attrs["hookName"], "pre-tool-use");

        // A hook that is switched off is listed as such.
        document["stop"]["enabled"] = json!(false);
        assert_eq!(listed(&document, &ANTIGRAVITY)[1].status, Status::Disabled);

        // Its last handler gone, a named hook is gone.
        take(&mut document, "/stop/Stop/0", &ANTIGRAVITY);
        assert!(
            document.get("stop").is_none() && document.get("stop-2").is_some(),
            "{document}"
        );
        take(
            &mut document,
            "/pre-tool-use/PreToolUse/0/hooks/0",
            &ANTIGRAVITY,
        );
        assert_eq!(
            document.as_object().unwrap().keys().collect::<Vec<_>>(),
            ["stop-2"]
        );
    }

    #[test]
    fn a_timeout_is_seconds_whatever_the_file_counts_in() {
        let slow = input("BeforeTool", "", "./x.sh", Some(5));
        let handler = handler_of(&slow, &MILLIS, None);
        assert_eq!(handler["timeout"], 5000);
        let mut document = json!({ "theme": "dark" });
        insert(&mut document, &slow, &MILLIS, handler, None);
        assert_eq!(listed(&document, &MILLIS)[0].attrs["timeout"], 5);
        assert_eq!(document["theme"], "dark");
        // 1500 ms is two seconds here, never one.
        assert_eq!(MILLIS.seconds(&json!(1500)), Some(2));
        assert_eq!(CODEX.seconds(&json!(30)), Some(30));
        assert_eq!(CODEX.seconds(&json!("soon")), None);
        // What the form does not show stays on the handler; a timeout taken away goes.
        let kept = handler_of(
            &input("BeforeTool", "", "./y.sh", None),
            &MILLIS,
            Some(&json!({ "name": "check", "timeout": 9, "command": "./x.sh" })),
        );
        assert_eq!(
            kept,
            json!({ "name": "check", "command": "./y.sh", "type": "command" })
        );
    }

    #[test]
    fn a_hook_goes_to_another_tool_only_where_the_moment_exists() {
        let from_codex = portable(
            &input("PreToolUse", "Bash", "./guard.sh", Some(30)),
            CODEX.moments,
            "Codex",
        )
        .unwrap();
        assert_eq!(from_codex.moment, HookMoment::BeforeTool);
        let landing = Landing {
            scope: Scope::User,
            project: None,
            new_name: None,
            overwrite: false,
        };
        let for_other = input_from(
            &from_codex,
            landing,
            MILLIS.moments,
            "other",
            "Another tool",
        )
        .unwrap();
        assert_eq!(
            (for_other.event.as_str(), for_other.timeout),
            ("BeforeTool", Some(30))
        );
        let for_antigravity = input_from(
            &from_codex,
            landing,
            ANTIGRAVITY.moments,
            "antigravity",
            "Antigravity",
        )
        .unwrap();
        assert_eq!(for_antigravity.event, "PreToolUse");

        // A moment only one tool has does not travel, in either direction.
        assert!(
            portable(
                &input("PermissionRequest", "", "./x.sh", None),
                CODEX.moments,
                "Codex"
            )
            .is_err()
        );
        let ending = portable(
            &input("SessionEnd", "", "./bye.sh", None),
            CODEX.moments,
            "Codex",
        )
        .unwrap();
        assert!(
            input_from(
                &ending,
                landing,
                ANTIGRAVITY.moments,
                "antigravity",
                "Antigravity"
            )
            .is_err()
        );
        // Nor does a hook that is not a command.
        let mut other = input("Stop", "", "summarise", None);
        other.handler_type = HookHandlerType::Prompt;
        assert!(portable(&other, CODEX.moments, "Codex").is_err());
    }

    #[test]
    fn what_cannot_be_a_hook_of_the_tool_is_refused() {
        assert!(checked(&input("BeforeTool", "", "./x.sh", None), &CODEX, "Codex").is_err());
        assert!(checked(&input("PreToolUse", "", "  ", None), &CODEX, "Codex").is_err());
        assert!(checked(&input("PreToolUse", "", "./x.sh", None), &CODEX, "Codex").is_ok());
    }
}
