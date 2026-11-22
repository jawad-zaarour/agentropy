//! Switching something off without removing it.
//!
//! Claude Code keeps the switch for a plugin in its settings: `enabledPlugins`
//! maps a plugin's id (`name@marketplace`) to `true` or `false`, and `false`
//! is the documented way to disable a plugin without uninstalling it
//! (<https://code.claude.com/docs/en/plugins/install.md>, read 2026-11-22).
//! agentropy writes that key in the user settings file, the same place the
//! scan reads it from, after keeping a copy of the file.
//!
//! Skills and MCP servers have switches of their own in Claude Code
//! (`skillOverrides`, `disabledMcpServers`). They are not written here: the
//! documentation does not pin down their exact shape, and a switch that shows
//! "off" while Claude Code still loads the item would be worse than none.

use serde_json::{Value, json};

use super::layout::Layout;
use crate::fsutil::{content_hash, path_string};
use crate::host::Host;
use crate::model::{Entity, Kind};
use crate::safety::{ChangePlan, FileOp, PlanError, TRASH_DAYS};

pub(super) fn plan_plugin(
    host: &Host,
    plugin: &Entity,
    enabled: bool,
) -> Result<ChangePlan, PlanError> {
    if plugin.kind != Kind::Plugin {
        return Err(PlanError::Unsupported("Item is not a plugin.".to_string()));
    }
    let id = plugin
        .attrs
        .get("pluginId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| {
            PlanError::Unsupported(
                "agentropy does not know this plugin's id, so it cannot switch it.".to_string(),
            )
        })?;

    let file = Layout::resolve(host).config_dir.join("settings.json");
    let path_str = path_string(&file);
    let mut ops = Vec::new();
    let mut steps = Vec::new();

    let (mut doc, before_hash) = if file.is_file() {
        let raw = std::fs::read_to_string(&file)
            .map_err(|e| PlanError::Blocked(format!("Could not read settings file: {e}")))?;
        let parsed: Value = serde_json::from_str(&raw)
            .map_err(|e| PlanError::Blocked(format!("Settings file is not valid JSON: {e}")))?;
        ops.push(FileOp::Backup {
            path: path_str.clone(),
        });
        steps.push(format!(
            "Keep a backup of {path_str} in agentropy's trash for {TRASH_DAYS} days."
        ));
        (parsed, Some(content_hash(&raw)))
    } else {
        (json!({}), None)
    };

    let root = doc
        .as_object_mut()
        .ok_or_else(|| PlanError::Blocked("Settings JSON root must be an object.".to_string()))?;
    let switches = root
        .entry("enabledPlugins")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| {
            PlanError::Blocked("`enabledPlugins` in settings must be an object.".to_string())
        })?;
    // The file is read now, not taken from the last scan: the switch may have
    // been flipped in Claude Code since.
    let now = switches.get(id).and_then(Value::as_bool);
    if now == Some(enabled) || (enabled && now.is_none()) {
        return Err(PlanError::NothingToDo(format!(
            "The plugin {} is already switched {} in {path_str}.",
            plugin.name,
            if enabled { "on" } else { "off" }
        )));
    }
    switches.insert(id.to_string(), json!(enabled));

    let after = serde_json::to_string_pretty(&doc)
        .map_err(|e| PlanError::Blocked(format!("Could not serialise settings JSON: {e}")))?;
    ops.push(FileOp::Write {
        path: path_str.clone(),
        before_hash,
        after: format!("{after}\n"),
    });
    steps.push(format!(
        "Set enabledPlugins[\"{id}\"] to {enabled} in {path_str}. The plugin stays installed."
    ));

    let effect = if enabled {
        "Claude Code loads the plugin's skills, subagents, commands, hooks and MCP servers again."
    } else {
        "Claude Code stops loading the plugin's skills, subagents, commands, hooks and MCP servers."
    };
    Ok(ChangePlan {
        summary: format!(
            "Switch plugin {} {}",
            plugin.name,
            if enabled { "on" } else { "off" }
        ),
        steps,
        ops,
        warnings: vec![
            effect.to_string(),
            "A session that is already open keeps what it loaded until you run /reload-plugins in it or start a new one."
                .to_string(),
            "A project's own settings (.claude/settings.json, .claude/settings.local.json) come before this file: if one of them names this plugin, it decides for that project."
                .to_string(),
        ],
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}
