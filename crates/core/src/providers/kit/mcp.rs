//! MCP servers listed inside a settings document.
//!
//! Every tool keeps the same few facts about a server: a command with its
//! arguments and environment, or an address with its headers. They differ in
//! what they call the keys, which a [`Flavor`] says.

use std::path::Path;

use serde_json::{Map, Value, json};

use super::docs::{self, Edit};
use super::{Kit, find_entity};
use crate::fsutil::{content_hash, path_string};
use crate::host::{Host, ReadError};
use crate::ids::truncate;
use crate::mask::{MASK, mask_args, mask_url, sanitize_url, unmask_args, unmask_url};
use crate::model::{Entity, Kind, McpEditDraft, McpSecretKey, McpTransport, Scope, Status};
use crate::provider::Landing;
use crate::safety::{ChangePlan, FileOp, McpServerInput, PlanError, SecretFieldOp, TRASH_DAYS};
use crate::transfer::PortableMcp;

/// How one tool writes a server down.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Flavor {
    /// The key the servers are listed under.
    pub list: &'static str,
    /// The key for the address of a server reached over HTTP,
    pub http_key: &'static str,
    /// and of one reached over SSE.
    pub sse_key: &'static str,
    pub headers_key: &'static str,
}

/// Codex: `[mcp_servers.<name>]` in `config.toml`.
pub(crate) const CODEX: Flavor = Flavor {
    list: "mcp_servers",
    http_key: "url",
    sse_key: "url",
    headers_key: "http_headers",
};

/// Antigravity: `mcpServers` in `mcp_config.json`.
pub(crate) const ANTIGRAVITY: Flavor = Flavor {
    list: "mcpServers",
    http_key: "serverUrl",
    sse_key: "serverUrl",
    headers_key: "headers",
};

/// Every key an address has been seen under.
const URL_KEYS: &[&str] = &["url", "serverUrl", "httpUrl"];
const HEADER_KEYS: &[&str] = &["headers", "http_headers"];

/// The fields the form fills in. Any other field of an existing server is
/// carried over as it is.
const FORM_FIELDS: &[&str] = &[
    "type",
    "command",
    "args",
    "url",
    "serverUrl",
    "httpUrl",
    "env",
    "headers",
    "http_headers",
];

fn strings(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn url_of(server: &Value) -> Option<(&'static str, &str)> {
    URL_KEYS.iter().find_map(|key| {
        server
            .get(*key)
            .and_then(Value::as_str)
            .map(|url| (*key, url))
    })
}

fn headers_of(server: &Value) -> Option<&Map<String, Value>> {
    HEADER_KEYS
        .iter()
        .find_map(|key| server.get(*key).and_then(Value::as_object))
}

fn transport_of(server: &Value, flavor: &Flavor) -> McpTransport {
    match server.get("type").and_then(Value::as_str) {
        Some("sse") => return McpTransport::Sse,
        Some("http" | "streamable_http" | "streamable-http") => return McpTransport::Http,
        Some("stdio") => return McpTransport::Stdio,
        _ => {}
    }
    match url_of(server) {
        // Where the two have keys of their own, the key says which it is.
        Some((key, _)) if flavor.sse_key != flavor.http_key && key == flavor.sse_key => {
            McpTransport::Sse
        }
        Some(_) => McpTransport::Http,
        None => McpTransport::Stdio,
    }
}

fn transport_name(transport: McpTransport) -> &'static str {
    match transport {
        McpTransport::Stdio => "stdio",
        McpTransport::Http => "http",
        McpTransport::Sse => "sse",
    }
}

/// What the scan says about one server: nothing that could be a secret.
pub(crate) struct Listed {
    pub description: String,
    pub status: Status,
    pub attrs: Value,
}

pub(crate) fn listed(server: &Value, flavor: &Flavor) -> Listed {
    let command = server.get("command").and_then(Value::as_str);
    let url = url_of(server).map(|(_, url)| sanitize_url(url));
    let args = mask_args(&strings(server.get("args")));
    let names = |fields: Option<&Map<String, Value>>| -> Vec<String> {
        fields
            .map(|map| map.keys().cloned().collect())
            .unwrap_or_default()
    };
    let off = server.get("disabled").and_then(Value::as_bool) == Some(true)
        || server.get("enabled").and_then(Value::as_bool) == Some(false);
    let description = match (command, &url) {
        (Some(command), _) => format!("{command} {}", args.join(" ")),
        (None, Some(url)) => url.clone(),
        (None, None) => String::new(),
    };
    Listed {
        description: truncate(description.trim(), 200),
        status: if off {
            Status::Disabled
        } else {
            Status::Active
        },
        attrs: json!({
            "transport": if command.is_none() && url.is_none() { "unknown" } else { transport_name(transport_of(server, flavor)) },
            "command": command,
            "args": args,
            "url": url,
            "envNames": names(server.get("env").and_then(Value::as_object)),
            "headerNames": names(headers_of(server)),
        }),
    }
}

/// The servers of a document, in the order they are written.
pub(crate) fn servers<'a>(document: &'a Value, flavor: &Flavor) -> Vec<(&'a String, &'a Value)> {
    document
        .get(flavor.list)
        .and_then(Value::as_object)
        .map(|list| {
            list.iter()
                .filter(|(_, server)| server.is_object())
                .collect()
        })
        .unwrap_or_default()
}

/// A server's name as it may be written: it is a key of a table, and part
/// of the path to it.
fn valid_name(raw: &str) -> Result<String, PlanError> {
    let name = raw.trim();
    let plain = !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if plain {
        Ok(name.to_string())
    } else {
        Err(PlanError::Blocked(
            "A server name may hold letters, digits, '-', '_' and '.', and at most 64 of them."
                .to_string(),
        ))
    }
}

fn hidden() -> PlanError {
    PlanError::Blocked(format!(
        "A hidden value ({MASK}) has nothing behind it on disk any more. Type the real value in its place."
    ))
}

/// The values of an environment or of headers: those typed, and those kept
/// from disk without ever having been shown.
fn secrets(
    ops: &[SecretFieldOp],
    on_disk: Option<&Map<String, Value>>,
) -> Result<Map<String, Value>, PlanError> {
    let mut out = Map::new();
    for op in ops {
        match op {
            SecretFieldOp::Set { key, value } => {
                out.insert(key.clone(), json!(value));
            }
            SecretFieldOp::Keep { key } => {
                let kept = on_disk.and_then(|fields| fields.get(key)).ok_or_else(|| {
                    PlanError::Blocked(format!(
                        "The value of {key} is no longer on disk. Type it again."
                    ))
                })?;
                out.insert(key.clone(), kept.clone());
            }
        }
    }
    Ok(out)
}

/// A server as this tool writes it, from what the form holds.
fn build(
    input: &McpServerInput,
    existing: Option<&Value>,
    flavor: &Flavor,
) -> Result<Value, PlanError> {
    let local = input.transport == McpTransport::Stdio;
    // What the form does not show (a timeout, a list of allowed tools) stays,
    // as long as the server is still reached the same way.
    let mut out: Map<String, Value> = existing
        .filter(|server| (url_of(server).is_none()) == local)
        .and_then(Value::as_object)
        .map(|fields| {
            fields
                .iter()
                .filter(|(key, _)| !FORM_FIELDS.contains(&key.as_str()))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect()
        })
        .unwrap_or_default();

    if local {
        let command = input.command.as_deref().map(str::trim).unwrap_or("");
        if command.is_empty() {
            return Err(PlanError::Blocked(
                "A local server needs the command that starts it.".to_string(),
            ));
        }
        let on_disk = strings(existing.and_then(|server| server.get("args")));
        let args = unmask_args(&input.args, &on_disk).ok_or_else(hidden)?;
        let mut fields = Map::new();
        fields.insert("command".to_string(), json!(command));
        if !args.is_empty() {
            fields.insert("args".to_string(), json!(args));
        }
        let env = secrets(
            &input.env,
            existing
                .and_then(|server| server.get("env"))
                .and_then(Value::as_object),
        )?;
        if !env.is_empty() {
            fields.insert("env".to_string(), Value::Object(env));
        }
        fields.extend(out);
        out = fields;
    } else {
        let typed = input.url.as_deref().map(str::trim).unwrap_or("");
        if typed.is_empty() {
            return Err(PlanError::Blocked(
                "A remote server needs its address.".to_string(),
            ));
        }
        let on_disk = existing.and_then(url_of).map(|(_, url)| url);
        let url = unmask_url(typed, on_disk).ok_or_else(hidden)?;
        if !(url.starts_with("https://") || url.starts_with("http://")) {
            return Err(PlanError::Blocked(
                "The address must start with https:// or http://.".to_string(),
            ));
        }
        let key = if input.transport == McpTransport::Sse {
            flavor.sse_key
        } else {
            flavor.http_key
        };
        let mut fields = Map::new();
        fields.insert(key.to_string(), json!(url));
        let headers = secrets(&input.headers, existing.and_then(headers_of))?;
        if !headers.is_empty() {
            fields.insert(flavor.headers_key.to_string(), Value::Object(headers));
        }
        fields.extend(out);
        out = fields;
    }
    Ok(Value::Object(out))
}

/// The flavor and the file of a server that is listed.
fn located<'a>(
    kit: &'a Kit,
    host: &Host,
    entity: &Entity,
    entities: &[Entity],
) -> Result<(&'a Flavor, std::path::PathBuf), PlanError> {
    if entity.kind != Kind::McpServer {
        return Err(PlanError::Unsupported(
            "Item is not an MCP server.".to_string(),
        ));
    }
    match entity.scope {
        Scope::User | Scope::Project | Scope::ProjectLocal => {}
        _ => {
            return Err(PlanError::Unsupported(
                "This server comes with a plugin or with the tool itself, so it cannot be changed here."
                    .to_string(),
            ));
        }
    }
    kit.flavor_of(host, entity, entities).ok_or_else(|| {
        PlanError::Unsupported(format!(
            "{} is not a file {} lists its servers in.",
            entity.source.path, kit.name
        ))
    })
}

/// One server as it is on disk, secrets included. Never leaves the core.
fn on_disk(host: &Host, path: &Path, flavor: &Flavor, name: &str) -> Result<Value, ReadError> {
    docs::load(host, path)?
        .as_ref()
        .and_then(|document| document.get(flavor.list))
        .and_then(|list| list.get(name))
        .cloned()
        .ok_or(ReadError::NotFound)
}

/// What the form for editing a server is filled with: names, never values.
pub(crate) fn draft(
    kit: &Kit,
    host: &Host,
    entity: &Entity,
    entities: &[Entity],
) -> Result<McpEditDraft, ReadError> {
    let (flavor, path) = located(kit, host, entity, entities)
        .map_err(|error| ReadError::Unsupported(error.to_string()))?;
    let server = on_disk(host, &path, flavor, &entity.name)?;
    let keys = |fields: Option<&Map<String, Value>>| -> Vec<McpSecretKey> {
        fields
            .map(|map| {
                map.keys()
                    .map(|key| McpSecretKey {
                        key: key.clone(),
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
        transport: transport_of(&server, flavor),
        command: server
            .get("command")
            .and_then(Value::as_str)
            .map(str::to_string),
        args: mask_args(&strings(server.get("args"))),
        url: url_of(&server).map(|(_, url)| mask_url(url)),
        env_keys: keys(server.get("env").and_then(Value::as_object)),
        header_keys: keys(headers_of(&server)),
    })
}

/// Add a server, or change one where it is.
pub(crate) fn plan_upsert(
    kit: &Kit,
    host: &Host,
    input: &McpServerInput,
    entities: &[Entity],
) -> Result<ChangePlan, PlanError> {
    let name = valid_name(&input.name)?;
    let editing = match &input.source_entity_id {
        Some(id) => Some(find_entity(entities, id)?),
        None => None,
    };
    let (flavor, path) = match editing {
        Some(entity) => located(kit, host, entity, entities)?,
        None => kit.servers_file(host, input.scope, input.project.as_deref(), entities)?,
    };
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
    let list = document.get(flavor.list).and_then(Value::as_object);
    let existing = editing.and_then(|entity| list.and_then(|list| list.get(&entity.name)));
    if editing.is_some() && existing.is_none() {
        return Err(PlanError::NothingToDo(
            "This server is no longer in its file. Rescan and try again.".to_string(),
        ));
    }
    let renamed = editing.is_some_and(|entity| entity.name != name);
    if (editing.is_none() || renamed) && list.is_some_and(|list| list.contains_key(&name)) {
        return Err(PlanError::Blocked(format!(
            "A server named '{name}' is already in {}. Edit that one, or choose another name.",
            path_string(&path)
        )));
    }

    let server = build(input, existing, flavor)?;
    let invalid = |error: String| {
        PlanError::Blocked(format!(
            "{} could not be changed: {error}",
            path_string(&path)
        ))
    };
    let mut after = docs::edited(
        &path,
        text.as_deref(),
        &[flavor.list, &name],
        Edit::Set(&server),
    )
    .map_err(invalid)?;
    if renamed && let Some(entity) = editing {
        after = docs::edited(
            &path,
            Some(&after),
            &[flavor.list, &entity.name],
            Edit::Remove,
        )
        .map_err(invalid)?;
    }

    let file = path_string(&path);
    let mut plan = rewrite(&path, text.as_deref(), after);
    plan.summary = match editing {
        Some(entity) => format!("Change MCP server {} of {}", entity.name, kit.name),
        None => format!("Add MCP server {name} to {}", kit.name),
    };
    plan.steps.push(match editing {
        Some(_) => format!(
            "Change the entry of '{name}' in {file}. Everything else in the file stays as it is."
        ),
        None => format!("Add '{name}' to {file}. Everything else in the file stays as it is."),
    });
    if input.transport == McpTransport::Stdio {
        plan.warnings.push(format!(
            "{} starts this server's command on your machine. Add only servers you trust.",
            kit.name
        ));
    }
    plan.warnings.push(format!(
        "{} reads this file when a session starts: restart it to see the change.",
        kit.name
    ));
    Ok(plan)
}

/// Take a server out of its file. The file as it was is kept in the trash.
pub(crate) fn plan_remove(
    kit: &Kit,
    host: &Host,
    entity: &Entity,
    entities: &[Entity],
) -> Result<ChangePlan, PlanError> {
    let (flavor, path) = located(kit, host, entity, entities)?;
    let text = docs::text(host, &path)
        .map_err(|error| PlanError::Blocked(error.to_string()))?
        .ok_or_else(|| {
            PlanError::NothingToDo("The file is no longer there. Rescan and try again.".to_string())
        })?;
    let listed = docs::parse(&path, &text)
        .ok()
        .and_then(|document| document.get(flavor.list)?.get(&entity.name).cloned())
        .is_some();
    if !listed {
        return Err(PlanError::NothingToDo(
            "This server is no longer in its file. Rescan and try again.".to_string(),
        ));
    }
    let after = docs::edited(
        &path,
        Some(&text),
        &[flavor.list, &entity.name],
        Edit::Remove,
    )
    .map_err(|error| {
        PlanError::Blocked(format!(
            "{} could not be changed: {error}",
            path_string(&path)
        ))
    })?;
    let mut plan = rewrite(&path, Some(&text), after);
    plan.summary = format!("Remove MCP server {} from {}", entity.name, kit.name);
    plan.steps.push(format!(
        "Take '{}' out of {}. Everything else in the file stays as it is.",
        entity.name,
        path_string(&path)
    ));
    Ok(plan)
}

/// The two operations every change to a settings document is made of: keep
/// the file as it was, then write it again. `text` is what the file holds
/// now; the write is refused if it holds something else by then.
pub(crate) fn rewrite(path: &Path, text: Option<&str>, after: String) -> ChangePlan {
    let file = path_string(path);
    let mut ops = Vec::new();
    let mut steps = Vec::new();
    match text {
        Some(_) => {
            ops.push(FileOp::Backup { path: file.clone() });
            steps.push(format!(
                "Keep a copy of {file} in agentropy's trash for {TRASH_DAYS} days."
            ));
        }
        None => {
            if let Some(parent) = path.parent().filter(|parent| !parent.is_dir()) {
                ops.push(FileOp::CreateDir {
                    path: path_string(parent),
                });
            }
            steps.push(format!("Create {file}."));
        }
    }
    ops.push(FileOp::Write {
        path: file,
        before_hash: text.map(content_hash),
        after,
    });
    ChangePlan {
        summary: String::new(),
        steps,
        ops,
        warnings: Vec::new(),
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    }
}

/// A server in the form any tool can take. It holds the real values: it is
/// made and used inside the core, and never shown.
pub(crate) fn export(
    kit: &Kit,
    host: &Host,
    entity: &Entity,
    entities: &[Entity],
) -> Result<PortableMcp, PlanError> {
    let (flavor, path) = kit
        .flavor_of(host, entity, entities)
        .ok_or_else(|| PlanError::Unsupported("This server's file is not known.".to_string()))?;
    let server = on_disk(host, &path, flavor, &entity.name)
        .map_err(|error| PlanError::Blocked(error.to_string()))?;
    Ok(portable(&entity.name, &server, flavor))
}

pub(crate) fn portable(name: &str, server: &Value, flavor: &Flavor) -> PortableMcp {
    let pairs = |fields: Option<&Map<String, Value>>| -> Vec<(String, String)> {
        fields
            .map(|map| {
                map.iter()
                    .filter_map(|(key, value)| Some((key.clone(), value.as_str()?.to_string())))
                    .collect()
            })
            .unwrap_or_default()
    };
    PortableMcp {
        name: name.to_string(),
        transport: transport_of(server, flavor),
        command: server
            .get("command")
            .and_then(Value::as_str)
            .map(str::to_string),
        args: strings(server.get("args")),
        env: pairs(server.get("env").and_then(Value::as_object)),
        url: url_of(server).map(|(_, url)| url.to_string()),
        headers: pairs(headers_of(server)),
    }
}

/// The form input that adds a server handed over from another tool.
pub(crate) fn input_from(
    item: &PortableMcp,
    landing: Landing<'_>,
    provider: &str,
) -> McpServerInput {
    let set = |pairs: &[(String, String)]| -> Vec<SecretFieldOp> {
        pairs
            .iter()
            .map(|(key, value)| SecretFieldOp::Set {
                key: key.clone(),
                value: value.clone(),
            })
            .collect()
    };
    McpServerInput {
        name: landing.new_name.unwrap_or(&item.name).to_string(),
        scope: landing.scope,
        project: landing.project.map(str::to_string),
        transport: item.transport,
        command: item.command.clone(),
        args: item.args.clone(),
        url: item.url.clone(),
        env: set(&item.env),
        headers: set(&item.headers),
        source_entity_id: None,
        provider: Some(provider.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tool with one word for an address reached over HTTP and another for one reached over SSE.
    const TWO_WORDS: Flavor = Flavor {
        list: "mcpServers",
        http_key: "httpUrl",
        sse_key: "url",
        headers_key: "headers",
    };

    fn input(transport: McpTransport) -> McpServerInput {
        McpServerInput {
            name: "docs".to_string(),
            scope: Scope::User,
            project: None,
            transport,
            command: Some("npx".to_string()),
            args: vec!["-y".to_string(), "docs-server".to_string()],
            url: Some("https://example.invalid/mcp".to_string()),
            env: vec![SecretFieldOp::Set {
                key: "TOKEN".to_string(),
                value: "abc".to_string(),
            }],
            headers: vec![SecretFieldOp::Set {
                key: "X-Key".to_string(),
                value: "k".to_string(),
            }],
            source_entity_id: None,
            provider: None,
        }
    }

    #[test]
    fn each_tool_gets_a_server_in_its_own_words() {
        let local = build(&input(McpTransport::Stdio), None, &CODEX).unwrap();
        assert_eq!(
            local,
            json!({ "command": "npx", "args": ["-y", "docs-server"], "env": { "TOKEN": "abc" } })
        );

        let cases = [
            (
                CODEX,
                McpTransport::Http,
                json!({ "url": "https://example.invalid/mcp", "http_headers": { "X-Key": "k" } }),
            ),
            (
                TWO_WORDS,
                McpTransport::Http,
                json!({ "httpUrl": "https://example.invalid/mcp", "headers": { "X-Key": "k" } }),
            ),
            (
                TWO_WORDS,
                McpTransport::Sse,
                json!({ "url": "https://example.invalid/mcp", "headers": { "X-Key": "k" } }),
            ),
            (
                ANTIGRAVITY,
                McpTransport::Http,
                json!({ "serverUrl": "https://example.invalid/mcp", "headers": { "X-Key": "k" } }),
            ),
        ];
        for (flavor, transport, expected) in cases {
            let built = build(&input(transport), None, &flavor).unwrap();
            assert_eq!(built, expected, "{flavor:?} {transport:?}");
            // Read back, it is the server that was asked for.
            assert_eq!(transport_of(&built, &flavor), transport);
            let back = portable("docs", &built, &flavor);
            assert_eq!(back.url.as_deref(), Some("https://example.invalid/mcp"));
            assert_eq!(back.headers, [("X-Key".to_string(), "k".to_string())]);
        }
    }

    #[test]
    fn what_the_form_does_not_show_is_kept_and_a_hidden_value_comes_from_disk() {
        let existing = json!({
            "command": "npx", "args": ["--token", "s3cret-value-1234567890"],
            "env": { "TOKEN": "on-disk", "OLD": "x" }, "startup_timeout_sec": 20, "enabled_tools": ["a"]
        });
        let mut edit = input(McpTransport::Stdio);
        edit.args = mask_args(&strings(existing.get("args")));
        assert!(edit.args.contains(&MASK.to_string()), "{:?}", edit.args);
        edit.env = vec![SecretFieldOp::Keep {
            key: "TOKEN".to_string(),
        }];
        let built = build(&edit, Some(&existing), &CODEX).unwrap();
        assert_eq!(built["args"], json!(["--token", "s3cret-value-1234567890"]));
        assert_eq!(built["env"], json!({ "TOKEN": "on-disk" }));
        assert_eq!(built["startup_timeout_sec"], 20);
        assert_eq!(built["enabled_tools"], json!(["a"]));

        // A value kept that is not on disk, and a mask with nothing behind it, are refused.
        edit.env = vec![SecretFieldOp::Keep {
            key: "GONE".to_string(),
        }];
        assert!(matches!(
            build(&edit, Some(&existing), &CODEX),
            Err(PlanError::Blocked(_))
        ));
        let mut fresh = input(McpTransport::Stdio);
        fresh.args = vec![MASK.to_string()];
        assert!(matches!(
            build(&fresh, None, &CODEX),
            Err(PlanError::Blocked(_))
        ));

        // Reached another way, the old extras no longer apply.
        let remote = build(&input(McpTransport::Http), Some(&existing), &CODEX).unwrap();
        assert!(remote.get("startup_timeout_sec").is_none() && remote.get("command").is_none());
    }

    #[test]
    fn what_is_listed_never_holds_a_value_that_could_be_a_secret() {
        let server = json!({
            "command": "npx", "args": ["--api-key", "sk-live-0123456789abcdef"],
            "env": { "TOKEN": "tok-secret" }, "enabled": false
        });
        let listed = listed(&server, &CODEX);
        let shown = format!("{} {}", listed.description, listed.attrs);
        assert!(
            !shown.contains("sk-live") && !shown.contains("tok-secret"),
            "{shown}"
        );
        assert_eq!(listed.attrs["envNames"], json!(["TOKEN"]));
        assert_eq!(listed.status, Status::Disabled);

        let remote = json!({ "serverUrl": "https://user:pw@example.invalid/mcp?key=abc", "headers": { "Authorization": "Bearer x" } });
        let listed = super::listed(&remote, &ANTIGRAVITY);
        let shown = format!("{} {}", listed.description, listed.attrs);
        assert!(
            !shown.contains("pw@") && !shown.contains("abc") && !shown.contains("Bearer"),
            "{shown}"
        );
        assert_eq!(listed.attrs["transport"], "http");
        assert_eq!(listed.attrs["headerNames"], json!(["Authorization"]));
    }

    #[test]
    fn a_name_that_is_not_plain_is_refused() {
        for bad in ["", " ", "a b", "a/b", "../x", "a\"b", &"x".repeat(65)] {
            assert!(valid_name(bad).is_err(), "{bad:?}");
        }
        assert_eq!(valid_name(" my-server_1.2 ").unwrap(), "my-server_1.2");
        let mut local = input(McpTransport::Stdio);
        local.command = Some("  ".to_string());
        assert!(build(&local, None, &CODEX).is_err());
        let mut remote = input(McpTransport::Http);
        remote.url = Some("ftp://example.invalid".to_string());
        assert!(build(&remote, None, &CODEX).is_err());
    }
}
