//! Antigravity's transcripts: one JSON record a line, one record a step.
//!
//! A step of the model (`PLANNER_RESPONSE`) holds what it wrote and the
//! tools it called; what each tool gave back follows as a step of its own, in
//! the order of the calls. The steps carry no id that ties the two together,
//! so they are matched by that order.
//!
//! The format is Antigravity's own: what is not understood is passed over.

use std::collections::VecDeque;
use std::io;
use std::path::Path;

use serde::Deserialize;
use serde_json::Value;

use super::super::kit::pager::{self, Entries, SessionInfo, count};
use crate::model::TurnTokens;

const SUMMARY: &str = "Summary of the earlier conversation";

/// What the user typed, out of what Antigravity wraps around it.
fn typed(content: &str) -> &str {
    let content = content.trim();
    match content.strip_prefix("<USER_REQUEST>") {
        Some(rest) => rest.split("</USER_REQUEST>").next().unwrap_or(rest).trim(),
        None => content,
    }
}

/// What a tool gave back, without the line that only says when.
fn returned(content: &str) -> &str {
    let content = content.trim_start();
    if content.starts_with("Created At:") {
        content
            .split_once('\n')
            .map_or("", |(_, rest)| rest)
            .trim_start()
    } else {
        content
    }
}

/// Antigravity writes a text a tool was given inside quotes of its own, as
/// JSON would. This is the text itself.
fn unquoted(text: &str) -> String {
    let text = text.trim();
    if text.len() >= 2 && text.starts_with('"') && text.ends_with('"') {
        serde_json::from_str::<String>(text).unwrap_or_else(|_| text[1..text.len() - 1].to_string())
    } else {
        text.to_string()
    }
}

/// What a tool was given, with every text in it out of its quotes.
fn given(args: Option<&Value>) -> Value {
    match args {
        Some(Value::Object(fields)) => Value::Object(
            fields
                .iter()
                .map(|(key, value)| match value {
                    Value::String(text) => (key.clone(), Value::String(unquoted(text))),
                    other => (key.clone(), other.clone()),
                })
                .collect(),
        ),
        Some(other) => other.clone(),
        None => Value::Null,
    }
}

/// A step, as far as a scan needs it. The rest is passed over unread.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Step {
    #[serde(rename = "type")]
    kind: Option<String>,
    created_at: Option<String>,
    model: Option<String>,
    content: Option<String>,
    tool_calls: Vec<Call>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Call {
    args: Option<Args>,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "PascalCase")]
struct Args {
    cwd: Option<String>,
}

/// What a scan lists of a conversation. `cwd` is the folder its first
/// command ran in, which says which workspace it belongs to.
pub(super) fn info(path: &Path) -> io::Result<SessionInfo> {
    let mut info = SessionInfo::default();
    pager::lines(path, |line, _| {
        let Ok(step) = serde_json::from_slice::<Step>(line) else {
            return;
        };
        info.records += 1;
        info.seen_at(step.created_at.as_deref());
        match step.kind.as_deref() {
            Some("USER_INPUT") => info.typed(typed(step.content.as_deref().unwrap_or(""))),
            Some("PLANNER_RESPONSE") => {
                info.answers += 1;
                if step.model.is_some() {
                    info.model = step.model;
                }
                if info.cwd.is_none() {
                    info.cwd = step
                        .tool_calls
                        .into_iter()
                        .find_map(|call| call.args?.cwd)
                        .map(|folder| unquoted(&folder));
                }
            }
            _ => {}
        }
    })?;
    Ok(info)
}

/// A conversation, whole.
pub(super) fn read(path: &Path) -> io::Result<Entries> {
    let mut entries = Entries::default();
    // The calls whose results have not come yet, oldest first.
    let mut waiting: VecDeque<String> = VecDeque::new();
    let mut calls = 0u64;
    let skipped = pager::json_lines(path, |step| {
        let text = |key: &str| step.get(key).and_then(Value::as_str);
        let at = text("created_at");
        let content = text("content").unwrap_or("");
        let failed = text("status") == Some("ERROR");
        match (text("source").unwrap_or(""), text("type").unwrap_or("")) {
            ("USER_EXPLICIT", "USER_INPUT") => {
                // A new prompt: results that never came are not waited for.
                waiting.clear();
                entries.prompt(typed(content), at);
            }
            ("MODEL", "PLANNER_RESPONSE") => {
                if text("thinking").is_some_and(|thought| !thought.trim().is_empty()) {
                    entries.thinking(None, at);
                }
                entries.said(content, failed, at);
                for call in step
                    .get("tool_calls")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    calls += 1;
                    let id = format!("call-{calls}");
                    let name = call.get("name").and_then(Value::as_str).unwrap_or("tool");
                    entries.tool(Some(&id), name, &given(call.get("args")), at);
                    waiting.push_back(id);
                }
                entries.used(TurnTokens {
                    input: count(step.get("input_tokens")),
                    output: count(step.get("output_tokens")),
                    cache_read: count(step.get("cache_read_tokens")),
                    cache_write: 0,
                });
            }
            // What a tool gave back: a step named after the kind of tool.
            ("MODEL", _) => {
                if let Some(id) = waiting.pop_front() {
                    entries.result(Some(&id), returned(content), failed, at);
                }
            }
            ("SYSTEM", "ERROR_MESSAGE") => entries.said(text("error").unwrap_or(content), true, at),
            ("SYSTEM", "CHECKPOINT") => entries.note(SUMMARY, "", at),
            // The rest is what Antigravity tells the model, not the conversation.
            _ => {}
        }
    })?;
    entries.skipped = skipped;
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::model::TurnRole;

    fn file(name: &str, lines: &[Value]) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "agentropy-agy-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(
            &path,
            lines
                .iter()
                .map(|line| format!("{line}\n"))
                .collect::<String>(),
        )
        .unwrap();
        path
    }

    fn step(index: u32, source: &str, kind: &str, more: Value) -> Value {
        let mut step = json!({ "step_index": index, "source": source, "type": kind, "status": "DONE",
            "created_at": format!("2026-11-12T09:00:{index:02}Z") });
        step.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        step
    }

    #[test]
    fn results_go_to_their_calls_in_the_order_of_the_calls() {
        let path = file(
            "transcript.jsonl",
            &[
                step(
                    0,
                    "USER_EXPLICIT",
                    "USER_INPUT",
                    json!({ "content": "<USER_REQUEST>\nrun the tests\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe time is now.\n</ADDITIONAL_METADATA>" }),
                ),
                step(1, "SYSTEM", "EPHEMERAL_MESSAGE", json!({})),
                step(
                    2,
                    "MODEL",
                    "PLANNER_RESPONSE",
                    json!({ "model": "model-x", "thinking": "I should look first.", "input_tokens": 10, "output_tokens": 5, "cache_read_tokens": 100,
                "tool_calls": [
                    { "name": "view_file", "args": { "AbsolutePath": "C:\\work\\app\\Cargo.toml" } },
                    // As Antigravity writes them: texts inside quotes of their own.
                    { "name": "run_command", "args": { "CommandLine": "\"cargo test\"", "Cwd": "\"C:\\\\work\\\\app\\\\core\"", "WaitMsBeforeAsync": 500 } } ] }),
                ),
                step(
                    3,
                    "MODEL",
                    "VIEW_FILE",
                    json!({ "content": "Created At: now\n[package]" }),
                ),
                step(
                    4,
                    "MODEL",
                    "GENERIC",
                    json!({ "content": "Created At: now\ntest failed", "status": "ERROR" }),
                ),
                step(
                    5,
                    "MODEL",
                    "PLANNER_RESPONSE",
                    json!({ "content": "One test fails." }),
                ),
                step(
                    6,
                    "SYSTEM",
                    "ERROR_MESSAGE",
                    json!({ "content": "", "error": "The model is busy." }),
                ),
                step(
                    7,
                    "SYSTEM",
                    "CHECKPOINT",
                    json!({ "content": "Earlier: ..." }),
                ),
            ],
        );
        let info = info(&path).unwrap();
        assert_eq!(
            (info.title.as_deref(), info.prompts, info.answers),
            (Some("run the tests"), 1, 2)
        );
        assert_eq!(
            (info.cwd.as_deref(), info.model.as_deref()),
            (Some("C:\\work\\app\\core"), Some("model-x"))
        );
        assert_eq!(info.started.as_deref(), Some("2026-11-12T09:00:00Z"));

        let entries = read(&path).unwrap();
        let roles: Vec<(TurnRole, &str)> = entries
            .turns
            .iter()
            .map(|turn| (turn.role, turn.label.as_deref().unwrap_or(&turn.text)))
            .collect();
        assert_eq!(
            roles,
            [
                (TurnRole::User, "run the tests"),
                (TurnRole::Note, "Thinking"),
                (TurnRole::Tool, "view_file"),
                (TurnRole::Tool, "run_command"),
                (TurnRole::Assistant, "One test fails."),
                (TurnRole::Assistant, "The model is busy."),
                (TurnRole::Note, SUMMARY),
            ]
        );
        assert_eq!(
            (entries.turns[2].result.as_deref(), entries.turns[2].failed),
            (Some("[package]"), false)
        );
        assert_eq!(
            (entries.turns[3].result.as_deref(), entries.turns[3].failed),
            (Some("test failed"), true)
        );
        assert_eq!(entries.turns[3].text, "cargo test");
        assert_eq!(
            entries.turns[3].ended.as_deref(),
            Some("2026-11-12T09:00:04Z")
        );
        assert_eq!(
            entries.turns[3].tokens,
            Some(TurnTokens {
                input: 10,
                output: 5,
                cache_read: 100,
                cache_write: 0
            })
        );
        assert!(entries.turns[5].failed);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn what_is_wrapped_around_text_is_taken_off() {
        assert_eq!(
            typed(
                "<USER_REQUEST>\nhello\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>"
            ),
            "hello"
        );
        assert_eq!(typed("  plain  "), "plain");
        assert_eq!(typed("<USER_REQUEST>cut short"), "cut short");
        assert_eq!(returned("Created At: 2026\nbody\nmore"), "body\nmore");
        assert_eq!(returned("Created At: 2026"), "");
        assert_eq!(returned("body"), "body");
        assert_eq!(unquoted(r#""C:\\work\\app""#), r"C:\work\app");
        assert_eq!(unquoted("plain"), "plain");
        // Quotes that hold no valid text are taken off as they are.
        assert_eq!(unquoted(r#""cut \ short""#), r"cut \ short");
        assert_eq!(unquoted("\""), "\"");
    }
}
