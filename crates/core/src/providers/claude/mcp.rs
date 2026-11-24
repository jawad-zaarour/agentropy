//! Plans the removal of one MCP server.
//!
//! The removal is done by Claude Code's own command, `claude mcp remove`,
//! which knows its file formats and takes its own locks on `~/.claude.json`.
//! agentropy adds what the command lacks: before it runs, the server's
//! definition is kept in the trash together with the command that puts it
//! back (`claude mcp add-json`). A definition often holds a token that exists
//! nowhere else, so losing it is the real cost of a mistaken removal.
//!
//! Where a server is defined decides how it is removed:
//!
//! | Scope | Defined in | Command |
//! |---|---|---|
//! | user | `~/.claude.json` → `mcpServers` | `-s user`, from any folder |
//! | local | `~/.claude.json` → `projects[<path>].mcpServers` | `-s local`, run in that project folder |
//! | project | `<project>/.mcp.json` | `-s project`, run in that project folder |
//!
//! `local` and `project` mean "the project you are in": the command only
//! finds the server when it is started from exactly that folder. A server
//! that comes with a plugin, or belongs to the Claude desktop app, has no
//! such command and is refused with the reason.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};

use super::Own;
use super::discard::used_by;
use super::layout::{DESKTOP, Layout};
use crate::fsutil::{content_hash, name_of, path_string};
use crate::host::{Host, ReadError};
use crate::mask::{MASK, mask_args, mask_url, unmask_args, unmask_url};
use crate::model::{Entity, Kind, McpEditDraft, McpSecretKey, McpTransport, Scope};
use crate::paths::project_key;
use crate::safety::{
    ChangePlan, FileOp, McpServerInput, PlanError, SecretFieldOp, TRASH_DAYS, ToolCommand,
    VALUE_ARG,
};

pub(super) fn plan_remove(
    host: &Host,
    server: &Entity,
    entities: Own<'_>,
) -> Result<ChangePlan, PlanError> {
    let layout = Layout::resolve(host);
    let name = server.name.as_str();
    let file = Path::new(&server.source.path);

    if server.scope == Scope::Plugin {
        let plugin = server
            .attrs
            .get("plugin")
            .and_then(|value| value.as_str())
            .unwrap_or("a plugin");
        return Err(PlanError::Unsupported(format!(
            "This server comes with the plugin {plugin}, so it cannot be removed on its own. To stop using it, disable or uninstall the plugin in Claude Code (/plugin)."
        )));
    }
    if matches!(server.scope, Scope::Managed | Scope::Builtin) {
        return Err(PlanError::Unsupported(
            "This server is set by your organisation and cannot be removed here.".to_string(),
        ));
    }
    let desktop_only =
        !server.consumers.is_empty() && server.consumers.iter().all(|surface| surface == DESKTOP);
    if desktop_only || name_of(file) == "claude_desktop_config.json" {
        return Err(PlanError::Unsupported(
            "This server belongs to the Claude desktop app, and Claude Code has no command for it. Remove it in the desktop app's settings (Developer)."
                .to_string(),
        ));
    }
    // The name becomes a command argument: it must not read as an option.
    if name.is_empty() || name.starts_with('-') {
        return Err(PlanError::Unsupported(
            "This server's name cannot be passed to Claude Code safely, so agentropy leaves it alone."
                .to_string(),
        ));
    }
    let Some(pointer) = server.source.pointer.clone() else {
        return Err(PlanError::Unsupported(
            "agentropy does not know where this server is defined.".to_string(),
        ));
    };

    let same_file = |other: &Path| {
        project_key(&path_string(other), host.os) == project_key(&server.source.path, host.os)
    };
    let project_dir = || {
        entities
            .iter()
            .find(|entity| entity.kind == Kind::Project && entity.project == server.project)
            .map(|project| project.source.path.clone())
            .and_then(|display| host.project_dir(&display).map(|dir| (display, dir)))
    };

    let (scope, cwd) = match server.scope {
        Scope::User if same_file(&layout.state_file) => ("user", None),
        Scope::ProjectLocal if same_file(&layout.state_file) => {
            let Some((_, dir)) = project_dir() else {
                return Err(PlanError::Unsupported(
                    "This server is set up only for a project whose folder no longer exists, and Claude Code can only remove it from inside that folder. Deleting the project's records removes it too."
                        .to_string(),
                ));
            };
            ("local", Some(dir))
        }
        Scope::Project if name_of(file) == ".mcp.json" => {
            let Some((_, dir)) = project_dir() else {
                return Err(PlanError::Unsupported(
                    "The project folder this server belongs to no longer exists.".to_string(),
                ));
            };
            ("project", Some(dir))
        }
        _ => {
            return Err(PlanError::Unsupported(
                "This server is defined in a file Claude Code has no remove command for."
                    .to_string(),
            ));
        }
    };

    let program = host
        .find_program(&layout.cli_candidates, "claude")
        .ok_or_else(|| {
            PlanError::Unsupported(
                "Claude Code's command-line tool (claude) was not found, and it is the tool that removes MCP servers."
                    .to_string(),
            )
        })?;
    let cwd_text = cwd.as_deref().map(path_string);
    let strings =
        |args: &[&str]| -> Vec<String> { args.iter().map(|arg| arg.to_string()).collect() };

    let ops = vec![
        FileOp::KeepValue {
            path: server.source.path.clone(),
            pointer,
            name: format!("MCP server {name}"),
            undo: Some(ToolCommand {
                program: program.clone(),
                args: strings(&["mcp", "add-json", "-s", scope, name, VALUE_ARG]),
                cwd: cwd_text.clone(),
            }),
        },
        FileOp::RunTool {
            program,
            args: strings(&["mcp", "remove", name, "-s", scope]),
            cwd: cwd_text.clone(),
        },
    ];

    let mut steps = vec![
        format!(
            "Keep a copy of this server's definition in agentropy's trash for {TRASH_DAYS} days. The copy includes its secrets (environment values, headers) and stays on this machine."
        ),
        match &cwd_text {
            Some(dir) => format!(
                "Ask Claude Code to remove the server: claude mcp remove {name} -s {scope}, run in {dir}."
            ),
            None => format!(
                "Ask Claude Code to remove the server: claude mcp remove {name} -s {scope}."
            ),
        },
    ];
    let mut warnings = Vec::new();
    if scope == "project" {
        steps.push(format!(
            "This changes {} in your project folder.",
            server.source.path
        ));
        warnings.push(
            ".mcp.json is shared with everyone who works on this project. If the project is under version control, the removal shows up there as a change."
                .to_string(),
        );
    }
    let uses = used_by(entities, server, "usedMcpServers");
    if uses > 0 {
        warnings.push(format!(
            "{uses} session(s) on this machine used this server. Their transcripts are not changed."
        ));
    }
    warnings.push(
        "Claude Code sessions that are already open keep the server until they are restarted."
            .to_string(),
    );

    Ok(ChangePlan {
        summary: format!("Remove MCP server {name}"),
        steps,
        ops,
        warnings,
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}

fn validate_server_name(raw: &str) -> Result<String, PlanError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return Err(PlanError::Blocked(
            "Server name cannot be empty or start with '-'.".to_string(),
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(PlanError::Blocked(
            "Server name may only contain letters, digits, '-', '_', and '.'.".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

pub(super) fn read_server_fragment(host: &Host, entity: &Entity) -> Result<Value, ReadError> {
    let doc = host
        .read_json(Path::new(&entity.source.path))?
        .ok_or(ReadError::NotFound)?;
    match &entity.source.pointer {
        Some(pointer) => doc.pointer(pointer).cloned().ok_or(ReadError::NotFound),
        None => Err(ReadError::NotFound),
    }
}

/// The arguments of a server definition, as they are on disk.
fn fragment_args(fragment: &Value) -> Vec<String> {
    fragment
        .get("args")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// The address of a remote server, as it is on disk.
fn fragment_url(fragment: &Value) -> Option<String> {
    ["url", "serverUrl", "httpUrl"]
        .iter()
        .find_map(|k| fragment.get(*k).and_then(Value::as_str))
        .map(str::to_string)
}

/// Build a UI-safe draft for editing an MCP server: secrets are never returned.
/// Environment and header values are reduced to their names. An argument or a
/// part of the address that looks like a secret is replaced by the mask; sent
/// back unchanged, [`plan_upsert`] puts the value on disk in its place.
pub fn get_mcp_edit_draft(host: &Host, entity: &Entity) -> Result<McpEditDraft, ReadError> {
    if entity.kind != Kind::McpServer {
        return Err(ReadError::Unsupported(
            "Item is not an MCP server.".to_string(),
        ));
    }
    let fragment = read_server_fragment(host, entity)?;
    let command = fragment
        .get("command")
        .and_then(Value::as_str)
        .map(str::to_string);
    let args = mask_args(&fragment_args(&fragment));
    let url = fragment_url(&fragment).map(|url| mask_url(&url));

    let transport = match fragment.get("type").and_then(Value::as_str) {
        Some("sse") => McpTransport::Sse,
        Some("http") => McpTransport::Http,
        Some("stdio") => McpTransport::Stdio,
        _ if url.is_some() => McpTransport::Http,
        _ => McpTransport::Stdio,
    };

    let keys_from = |field: &str| -> Vec<McpSecretKey> {
        fragment
            .get(field)
            .and_then(Value::as_object)
            .map(|map| {
                map.keys()
                    .map(|k| McpSecretKey {
                        key: k.clone(),
                        masked_preview: MASK.to_string(),
                    })
                    .collect()
            })
            .unwrap_or_default()
    };

    Ok(McpEditDraft {
        entity_id: entity.id.clone(),
        name: entity.name.clone(),
        scope: entity.scope,
        project: entity.project.clone(),
        transport,
        command,
        args,
        url,
        env_keys: keys_from("env"),
        header_keys: keys_from("headers"),
    })
}

struct TargetScope {
    cli_scope: &'static str,
    cwd: Option<PathBuf>,
    config_file: PathBuf,
    existing_in_target: bool,
}

fn resolve_target_scope(
    host: &Host,
    layout: &Layout,
    scope: Scope,
    project: Option<&str>,
    server_name: &str,
    entities: Own<'_>,
) -> Result<TargetScope, PlanError> {
    let find_project_dir = || -> Result<PathBuf, PlanError> {
        let key = project.ok_or_else(|| {
            PlanError::Blocked(
                "Choose a target project for a project-scoped MCP server.".to_string(),
            )
        })?;
        let proj = entities
            .iter()
            .find(|e| e.kind == Kind::Project && e.project.as_deref() == Some(key))
            .ok_or_else(|| PlanError::Blocked("Target project was not found.".to_string()))?;
        host.project_dir(&proj.source.path).ok_or_else(|| {
            PlanError::Blocked(format!(
                "Project folder ({}) does not exist on disk.",
                proj.source.path
            ))
        })
    };

    let existing_in_target = entities.iter().any(|e| {
        e.kind == Kind::McpServer
            && e.name == server_name
            && e.scope == scope
            && e.project.as_deref() == project
    });

    match scope {
        Scope::User => Ok(TargetScope {
            cli_scope: "user",
            cwd: None,
            config_file: layout.state_file.clone(),
            existing_in_target,
        }),
        Scope::ProjectLocal => {
            let dir = find_project_dir()?;
            Ok(TargetScope {
                cli_scope: "local",
                cwd: Some(dir),
                config_file: layout.state_file.clone(),
                existing_in_target,
            })
        }
        Scope::Project => {
            let dir = find_project_dir()?;
            Ok(TargetScope {
                cli_scope: "project",
                config_file: dir.join(".mcp.json"),
                cwd: Some(dir),
                existing_in_target,
            })
        }
        other => Err(PlanError::Unsupported(format!(
            "Cannot create or edit MCP servers in scope '{other:?}'."
        ))),
    }
}

/// The fields of a server definition that the form fills in. Every other
/// field of an existing definition is carried over as it is.
const FORM_FIELDS: &[&str] = &[
    "type",
    "command",
    "args",
    "url",
    "serverUrl",
    "httpUrl",
    "env",
    "headers",
];

/// Whether a definition starts a program on this machine.
fn is_local(fragment: &Value) -> bool {
    match fragment.get("type").and_then(Value::as_str) {
        Some("stdio") => true,
        Some(_) => false,
        None => fragment_url(fragment).is_none(),
    }
}

fn build_server_json(input: &McpServerInput, existing: Option<&Value>) -> Result<Value, PlanError> {
    let local = input.transport == McpTransport::Stdio;
    // What the form does not show (a timeout, an OAuth block, a helper
    // command) stays, as long as the server is still reached the same way.
    let mut obj: Map<String, Value> = existing
        .filter(|fragment| is_local(fragment) == local)
        .and_then(Value::as_object)
        .map(|fields| {
            fields
                .iter()
                .filter(|(key, _)| !FORM_FIELDS.contains(&key.as_str()))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect()
        })
        .unwrap_or_default();

    let hidden = || {
        PlanError::Blocked(format!(
            "A hidden value ({MASK}) has nothing behind it on disk any more. Type the real value in its place."
        ))
    };
    match input.transport {
        McpTransport::Stdio => {
            let command = input
                .command
                .as_deref()
                .map(str::trim)
                .filter(|c| !c.is_empty())
                .ok_or_else(|| {
                    PlanError::Blocked("Stdio MCP server requires a command.".to_string())
                })?;
            obj.insert("type".to_string(), json!("stdio"));
            obj.insert("command".to_string(), json!(command));
            if !input.args.is_empty() {
                // Arguments the form showed masked take their value on disk.
                let on_disk = existing.map(fragment_args).unwrap_or_default();
                let args = unmask_args(&input.args, &on_disk).ok_or_else(hidden)?;
                obj.insert("args".to_string(), json!(args));
            }
        }
        McpTransport::Http | McpTransport::Sse => {
            let url = input
                .url
                .as_deref()
                .map(str::trim)
                .filter(|u| !u.is_empty())
                .ok_or_else(|| {
                    PlanError::Blocked("HTTP/SSE MCP server requires a URL.".to_string())
                })?;
            let on_disk = existing.and_then(fragment_url);
            let url = unmask_url(url, on_disk.as_deref()).ok_or_else(hidden)?;
            let kind_str = if input.transport == McpTransport::Sse {
                "sse"
            } else {
                "http"
            };
            obj.insert("type".to_string(), json!(kind_str));
            obj.insert("url".to_string(), json!(url));
        }
    }

    let resolve_map = |ops: &[SecretFieldOp], field: &str| -> Result<Option<Value>, PlanError> {
        if ops.is_empty() {
            return Ok(None);
        }
        let existing_map = existing
            .and_then(|v| v.get(field))
            .and_then(Value::as_object);
        let mut out = BTreeMap::new();
        for op in ops {
            match op {
                SecretFieldOp::Keep { key } => {
                    let val = existing_map
                        .and_then(|m| m.get(key))
                        .and_then(Value::as_str)
                        .ok_or_else(|| {
                            PlanError::Blocked(format!(
                                "Existing {field} key '{key}' is no longer available on disk."
                            ))
                        })?;
                    out.insert(key.clone(), json!(val));
                }
                SecretFieldOp::Set { key, value } => {
                    let trimmed = key.trim();
                    if !trimmed.is_empty() {
                        out.insert(trimmed.to_string(), json!(value));
                    }
                }
            }
        }
        if out.is_empty() {
            Ok(None)
        } else {
            Ok(Some(json!(out)))
        }
    };

    if let Some(env_val) = resolve_map(&input.env, "env")? {
        obj.insert("env".to_string(), env_val);
    }
    if let Some(hdr_val) = resolve_map(&input.headers, "headers")? {
        obj.insert("headers".to_string(), hdr_val);
    }
    Ok(Value::Object(obj))
}

fn plan_with_server_json(
    host: &Host,
    layout: &Layout,
    target: &TargetScope,
    server_name: &str,
    server_json: &Value,
    summary: String,
    source_for_backup: Option<&Entity>,
) -> Result<ChangePlan, PlanError> {
    let cwd_text = target.cwd.as_deref().map(path_string);
    let json_payload = serde_json::to_string(server_json)
        .map_err(|e| PlanError::Blocked(format!("Failed to encode MCP JSON: {e}")))?;

    let mut ops = Vec::new();
    let mut steps = Vec::new();
    let mut warnings = Vec::new();

    if let Some(existing_entity) = source_for_backup
        && let Some(pointer) = &existing_entity.source.pointer
    {
        ops.push(FileOp::KeepValue {
            path: existing_entity.source.path.clone(),
            pointer: pointer.clone(),
            name: format!("MCP server {server_name}"),
            undo: host
                .find_program(&layout.cli_candidates, "claude")
                .map(|program| ToolCommand {
                    program,
                    args: vec![
                        "mcp".into(),
                        "add-json".into(),
                        "-s".into(),
                        target.cli_scope.into(),
                        server_name.into(),
                        VALUE_ARG.into(),
                    ],
                    cwd: cwd_text.clone(),
                }),
        });
        steps.push(format!(
            "Keep a backup of existing MCP server '{server_name}' in trash for {TRASH_DAYS} days."
        ));
    }

    if let Some(program) = host.find_program(&layout.cli_candidates, "claude") {
        if target.existing_in_target || source_for_backup.is_some() {
            ops.push(FileOp::RunTool {
                program: program.clone(),
                args: vec![
                    "mcp".into(),
                    "remove".into(),
                    server_name.into(),
                    "-s".into(),
                    target.cli_scope.into(),
                ],
                cwd: cwd_text.clone(),
            });
            steps.push(format!(
                "Remove previous '{server_name}' entry via `claude mcp remove`."
            ));
        }
        ops.push(FileOp::RunTool {
            program,
            args: vec![
                "mcp".into(),
                "add-json".into(),
                "-s".into(),
                target.cli_scope.into(),
                server_name.into(),
                json_payload,
            ],
            cwd: cwd_text.clone(),
        });
        steps.push(match &cwd_text {
            Some(dir) => format!(
                "Register MCP server '{server_name}' (-s {}) in {dir}.",
                target.cli_scope
            ),
            None => format!(
                "Register MCP server '{server_name}' (-s {}).",
                target.cli_scope
            ),
        });
    } else if target.cli_scope == "project" {
        // Fallback when `claude` CLI is not installed: write `<project>/.mcp.json` safely.
        let mut doc = if target.config_file.is_file() {
            let raw = std::fs::read_to_string(&target.config_file)
                .map_err(|e| PlanError::Blocked(format!("Could not read .mcp.json: {e}")))?;
            let before_hash = content_hash(&raw);
            let parsed: Value = serde_json::from_str(&raw)
                .map_err(|e| PlanError::Blocked(format!("Invalid .mcp.json: {e}")))?;
            (parsed, Some(before_hash))
        } else {
            (json!({ "mcpServers": {} }), None)
        };
        let root_obj = doc.0.as_object_mut().ok_or_else(|| {
            PlanError::Blocked(".mcp.json root must be a JSON object.".to_string())
        })?;
        let servers = root_obj
            .entry("mcpServers")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .ok_or_else(|| {
                PlanError::Blocked(".mcp.json mcpServers must be an object.".to_string())
            })?;
        servers.insert(server_name.to_string(), server_json.clone());
        let after = serde_json::to_string_pretty(&doc.0)
            .map_err(|e| PlanError::Blocked(format!("Could not serialise .mcp.json: {e}")))?;
        ops.push(FileOp::Write {
            path: path_string(&target.config_file),
            before_hash: doc.1,
            after,
        });
        steps.push(format!(
            "Update {} with MCP server '{server_name}'.",
            path_string(&target.config_file)
        ));
    } else {
        return Err(PlanError::Unsupported(
            "Claude Code's CLI (`claude`) was not found, and it is required for user and local MCP server changes."
                .to_string(),
        ));
    }

    if target.cli_scope == "project" {
        warnings.push(
            ".mcp.json is checked into your project folder. Avoid putting raw API keys inside it; prefer ${ENV_VAR} references."
                .to_string(),
        );
    }

    Ok(ChangePlan {
        summary,
        steps,
        ops,
        warnings,
        tool_preview: None,
        reversible: source_for_backup.is_some(),
        confirm_word: None,
    })
}

pub(super) fn plan_upsert(
    host: &Host,
    input: &McpServerInput,
    entities: Own<'_>,
) -> Result<ChangePlan, PlanError> {
    let layout = Layout::resolve(host);
    let name = validate_server_name(&input.name)?;
    let source_entity = match &input.source_entity_id {
        Some(id) => {
            let found = entities
                .iter()
                .find(|e| e.id == *id && e.kind == Kind::McpServer)
                .ok_or_else(|| {
                    PlanError::NothingToDo("MCP server no longer exists.".to_string())
                })?;
            if found.scope == Scope::Plugin
                || matches!(found.scope, Scope::Managed | Scope::Builtin)
            {
                return Err(PlanError::Unsupported(
                    "Plugin and managed MCP servers cannot be edited.".to_string(),
                ));
            }
            if name_of(Path::new(&found.source.path)) == "claude_desktop_config.json" {
                return Err(PlanError::Unsupported(
                    "Claude Desktop MCP servers must be edited in the Desktop app.".to_string(),
                ));
            }
            Some(found)
        }
        None => None,
    };

    let existing_json = match source_entity {
        Some(entity) => Some(
            read_server_fragment(host, entity).map_err(|e| PlanError::Blocked(e.to_string()))?,
        ),
        None => None,
    };

    let target = resolve_target_scope(
        host,
        &layout,
        input.scope,
        input.project.as_deref(),
        &name,
        entities,
    )?;

    if source_entity.is_none() && target.existing_in_target {
        return Err(PlanError::Blocked(format!(
            "An MCP server named '{name}' already exists in this scope."
        )));
    }
    // An edit changes a server where it is. Writing it somewhere else would
    // leave the original behind, and would replace a server of that name
    // there without keeping a copy of it.
    if let Some(source) = source_entity
        && (source.name != name || source.scope != input.scope || source.project != input.project)
    {
        return Err(PlanError::Blocked(
            "An edit keeps a server where it is and under its name. To put it in another place or under another name, use Copy to… and then remove this one."
                .to_string(),
        ));
    }

    let server_json = build_server_json(input, existing_json.as_ref())?;
    let summary = if source_entity.is_some() {
        format!("Update MCP server {name}")
    } else {
        format!("Add MCP server {name}")
    };
    plan_with_server_json(
        host,
        &layout,
        &target,
        &name,
        &server_json,
        summary,
        source_entity,
    )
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
    if source.kind != Kind::McpServer {
        return Err(PlanError::Unsupported(
            "Item is not an MCP server.".to_string(),
        ));
    }
    let layout = Layout::resolve(host);
    let server_name = validate_server_name(new_name.unwrap_or(&source.name))?;
    let server_json = read_server_fragment(host, source)
        .map_err(|e| PlanError::Blocked(format!("Could not read source MCP definition: {e}")))?;

    let target = resolve_target_scope(
        host,
        &layout,
        target_scope,
        target_project,
        &server_name,
        entities,
    )?;

    if source.scope == target_scope
        && source.project.as_deref() == target_project
        && source.name == server_name
    {
        return Err(PlanError::NothingToDo(
            "Source and destination MCP server are identical.".to_string(),
        ));
    }

    let existing_dest = entities.iter().find(|e| {
        e.kind == Kind::McpServer
            && e.name == server_name
            && e.scope == target_scope
            && e.project.as_deref() == target_project
    });

    if existing_dest.is_some() && !overwrite {
        return Err(PlanError::Blocked(format!(
            "MCP server '{server_name}' already exists in that place. Choose another name, or agree to replace it."
        )));
    }

    plan_with_server_json(
        host,
        &layout,
        &target,
        &server_name,
        &server_json,
        format!("Copy MCP server {} to {}", source.name, server_name),
        existing_dest,
    )
}
