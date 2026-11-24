//! Settings documents, in JSON or in TOML.
//!
//! Tools list their MCP servers and hooks inside a settings document. Most
//! write JSON; Codex writes TOML. Reading turns either into one value, so
//! the rest of the kit does not care. Writing changes one entry and leaves
//! the rest of the file as it is: a TOML file keeps its comments and order,
//! a JSON file the order of its keys.

use std::path::Path;

use serde_json::{Map, Value};
use toml_edit::{Array, DocumentMut, InlineTable, Item, Table};

use crate::host::{Host, ReadError};

/// The most of a settings document that is read.
const MAX_BYTES: u64 = 8 * 1024 * 1024;

pub(crate) fn is_toml(path: &Path) -> bool {
    path.extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("toml"))
}

/// The text of a document, or `None` when it is not there.
pub(crate) fn text(host: &Host, path: &Path) -> Result<Option<String>, ReadError> {
    match host.read_text(path, MAX_BYTES) {
        Ok((text, _)) => Ok(Some(text)),
        Err(ReadError::NotFound) => Ok(None),
        Err(error) => Err(error),
    }
}

/// A document's text as a value, whatever it is written in.
pub(crate) fn parse(path: &Path, text: &str) -> Result<Value, String> {
    if is_toml(path) {
        toml::from_str::<Value>(text).map_err(|error| error.message().to_string())
    } else if text.trim().is_empty() {
        Ok(Value::Object(Map::new()))
    } else {
        serde_json::from_str(text).map_err(|error| error.to_string())
    }
}

/// A document as a value. `None` when the file is not there.
pub(crate) fn load(host: &Host, path: &Path) -> Result<Option<Value>, ReadError> {
    let Some(text) = text(host, path)? else {
        return Ok(None);
    };
    parse(path, &text)
        .map(Some)
        .map_err(|error| ReadError::Io(format!("not valid: {error}")))
}

/// A value as text to show, in the language of the file it comes from.
/// Gives the text and the name of the language.
pub(crate) fn show(path: &Path, value: &Value) -> (String, &'static str) {
    if is_toml(path)
        && let Ok(text) = toml::to_string_pretty(&without_nulls(value))
    {
        return (text, "toml");
    }
    (
        serde_json::to_string_pretty(value).unwrap_or_default(),
        "json",
    )
}

/// TOML has no null: a key without a value is left out.
fn without_nulls(value: &Value) -> Value {
    match value {
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .filter(|(_, field)| !field.is_null())
                .map(|(key, field)| (key.clone(), without_nulls(field)))
                .collect(),
        ),
        Value::Array(items) => Value::Array(
            items
                .iter()
                .filter(|item| !item.is_null())
                .map(without_nulls)
                .collect(),
        ),
        other => other.clone(),
    }
}

/// What to do with one entry of a document.
pub(crate) enum Edit<'a> {
    Set(&'a Value),
    Remove,
}

/// The text of a document after one entry was set or taken out. `keys` lead
/// to the entry through nested tables, from the top. `current` is the text
/// now, or `None` for a file that does not exist yet.
pub(crate) fn edited(
    path: &Path,
    current: Option<&str>,
    keys: &[&str],
    edit: Edit<'_>,
) -> Result<String, String> {
    let Some((last, parents)) = keys.split_last() else {
        return Err("No entry was named.".to_string());
    };
    if is_toml(path) {
        let mut document: DocumentMut = current
            .unwrap_or("")
            .parse()
            .map_err(|error: toml_edit::TomlError| error.message().to_string())?;
        let mut table = document.as_table_mut();
        for key in parents {
            let next = table.entry(key).or_insert_with(implicit_table);
            table = next
                .as_table_mut()
                .ok_or_else(|| format!("`{key}` is not a table in this file."))?;
        }
        match edit {
            Edit::Set(value) => {
                table.insert(last, toml_item(value));
            }
            Edit::Remove => {
                table.remove(last);
            }
        }
        Ok(document.to_string())
    } else {
        let mut document = match current {
            Some(text) if !text.trim().is_empty() => {
                serde_json::from_str::<Value>(text).map_err(|error| error.to_string())?
            }
            _ => Value::Object(Map::new()),
        };
        let mut node = &mut document;
        for key in parents {
            let fields = node
                .as_object_mut()
                .ok_or_else(|| format!("`{key}` cannot be reached in this file."))?;
            node = fields
                .entry(key.to_string())
                .or_insert_with(|| Value::Object(Map::new()));
        }
        let fields = node
            .as_object_mut()
            .ok_or_else(|| format!("`{last}` cannot be reached in this file."))?;
        match edit {
            Edit::Set(value) => {
                fields.insert(last.to_string(), value.clone());
            }
            Edit::Remove => {
                fields.shift_remove(*last);
            }
        }
        serde_json::to_string_pretty(&document)
            .map(|text| text + "\n")
            .map_err(|error| error.to_string())
    }
}

/// A table that is only there to hold others: `[a.b]` is written, `[a]` is not.
fn implicit_table() -> Item {
    let mut table = Table::new();
    table.set_implicit(true);
    Item::Table(table)
}

/// A value as TOML. An object becomes a table of its own (`[servers.name]`,
/// and `[servers.name.env]` for one inside it), as the tools write them
/// themselves; a list of objects becomes an array of tables.
fn toml_item(value: &Value) -> Item {
    match value {
        Value::Object(fields) => {
            let mut table = Table::new();
            for (key, field) in fields {
                if field.is_null() {
                    continue;
                }
                let item = match field {
                    Value::Object(_) => toml_item(field),
                    Value::Array(items)
                        if !items.is_empty() && items.iter().all(Value::is_object) =>
                    {
                        let mut tables = toml_edit::ArrayOfTables::new();
                        for item in items {
                            if let Item::Table(table) = toml_item(item) {
                                tables.push(table);
                            }
                        }
                        Item::ArrayOfTables(tables)
                    }
                    other => toml_value(other).map(Item::Value).unwrap_or(Item::None),
                };
                table.insert(key, item);
            }
            Item::Table(table)
        }
        other => toml_value(other).map(Item::Value).unwrap_or(Item::None),
    }
}

fn toml_value(value: &Value) -> Option<toml_edit::Value> {
    Some(match value {
        Value::Null => return None,
        Value::Bool(flag) => (*flag).into(),
        Value::Number(number) => match number.as_i64() {
            Some(whole) => whole.into(),
            None => number.as_f64()?.into(),
        },
        Value::String(text) => text.as_str().into(),
        Value::Array(items) => {
            let mut array = Array::new();
            for item in items.iter().filter_map(toml_value) {
                array.push(item);
            }
            toml_edit::Value::Array(array)
        }
        Value::Object(fields) => {
            let mut table = InlineTable::new();
            for (key, field) in fields {
                if let Some(item) = toml_value(field) {
                    table.insert(key, item);
                }
            }
            toml_edit::Value::InlineTable(table)
        }
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_toml_file_keeps_its_comments_and_order_when_one_entry_changes() {
        let path = Path::new("config.toml");
        let before = "# my settings\nmodel = \"x\"  # the model\n\n[mcp_servers.docs]\ncommand = \"npx\"\nargs = [\"-y\", \"docs\"]\n\n[features]\nhooks = true\n";
        let server = json!({ "command": "node", "args": ["server.js"], "env": { "TOKEN": "abc" }, "note": null });
        let after = edited(
            path,
            Some(before),
            &["mcp_servers", "files"],
            Edit::Set(&server),
        )
        .unwrap();
        assert!(
            after.starts_with("# my settings\nmodel = \"x\"  # the model\n"),
            "{after}"
        );
        assert!(
            after.contains("[mcp_servers.docs]\ncommand = \"npx\""),
            "{after}"
        );
        assert!(
            after.contains("[mcp_servers.files]\ncommand = \"node\"\nargs = [\"server.js\"]"),
            "{after}"
        );
        assert!(after.contains("[features]\nhooks = true"), "{after}");
        assert!(
            !after.contains("note"),
            "a key without a value is left out: {after}"
        );
        // What was written reads back as what was asked for.
        let read = parse(path, &after).unwrap();
        assert_eq!(read["mcp_servers"]["files"]["env"]["TOKEN"], "abc");
        assert_eq!(read["mcp_servers"]["docs"]["args"], json!(["-y", "docs"]));

        let removed = edited(path, Some(&after), &["mcp_servers", "docs"], Edit::Remove).unwrap();
        assert!(!removed.contains("mcp_servers.docs"), "{removed}");
        assert!(
            removed.contains("[mcp_servers.files]") && removed.contains("# the model"),
            "{removed}"
        );
        // Taking out what is not there changes nothing.
        assert_eq!(
            edited(path, Some(&removed), &["mcp_servers", "docs"], Edit::Remove).unwrap(),
            removed
        );
    }

    #[test]
    fn a_new_toml_file_gets_only_the_table_that_was_asked_for() {
        let server =
            json!({ "url": "https://example.invalid/mcp", "http_headers": { "X-Key": "k" } });
        let text = edited(
            Path::new("config.toml"),
            None,
            &["mcp_servers", "remote"],
            Edit::Set(&server),
        )
        .unwrap();
        assert_eq!(
            text.trim(),
            "[mcp_servers.remote]\nurl = \"https://example.invalid/mcp\"\n\n[mcp_servers.remote.http_headers]\nX-Key = \"k\""
        );
        assert_eq!(
            parse(Path::new("config.toml"), &text).unwrap(),
            json!({ "mcp_servers": { "remote": server } })
        );
    }

    #[test]
    fn a_json_file_keeps_the_order_of_its_keys() {
        let path = Path::new("settings.json");
        let before = r#"{ "theme": "dark", "mcpServers": { "b": { "command": "b" } }, "zeta": 1 }"#;
        let after = edited(
            path,
            Some(before),
            &["mcpServers", "a"],
            Edit::Set(&json!({ "command": "a" })),
        )
        .unwrap();
        let read = parse(path, &after).unwrap();
        assert_eq!(
            read.as_object().unwrap().keys().collect::<Vec<_>>(),
            ["theme", "mcpServers", "zeta"]
        );
        assert_eq!(
            read["mcpServers"]
                .as_object()
                .unwrap()
                .keys()
                .collect::<Vec<_>>(),
            ["b", "a"]
        );
        assert!(after.ends_with("}\n"));
        // A file that is not there, or empty, starts as an empty document.
        for start in [None, Some(""), Some("  \n")] {
            let made = edited(
                path,
                start,
                &["mcpServers", "a"],
                Edit::Set(&json!({ "command": "a" })),
            )
            .unwrap();
            assert_eq!(
                parse(path, &made).unwrap(),
                json!({ "mcpServers": { "a": { "command": "a" } } })
            );
        }
    }

    #[test]
    fn a_file_that_is_not_valid_is_never_rewritten() {
        assert!(
            edited(
                Path::new("config.toml"),
                Some("model = "),
                &["a", "b"],
                Edit::Remove
            )
            .is_err()
        );
        assert!(
            edited(
                Path::new("settings.json"),
                Some("{ not json"),
                &["a", "b"],
                Edit::Remove
            )
            .is_err()
        );
        // An entry cannot be put inside something that is not a table.
        assert!(
            edited(
                Path::new("config.toml"),
                Some("mcp_servers = 3\n"),
                &["mcp_servers", "x"],
                Edit::Set(&json!({}))
            )
            .is_err()
        );
        assert!(
            edited(
                Path::new("settings.json"),
                Some(r#"{"mcpServers": 3}"#),
                &["mcpServers", "x"],
                Edit::Set(&json!({}))
            )
            .is_err()
        );
        assert!(edited(Path::new("settings.json"), None, &[], Edit::Remove).is_err());
    }

    #[test]
    fn a_value_is_shown_in_the_language_of_its_file() {
        let value = json!({ "command": "npx", "args": ["a"], "gone": null, "env": { "K": "v" } });
        let (toml_text, language) = show(Path::new("config.toml"), &value);
        assert_eq!(language, "toml");
        assert!(
            toml_text.contains("command = \"npx\"") && !toml_text.contains("gone"),
            "{toml_text}"
        );
        let (json_text, language) = show(Path::new("settings.json"), &value);
        assert_eq!(language, "json");
        assert!(json_text.contains("\"gone\": null"));
    }
}
