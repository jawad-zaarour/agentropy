//! Codex's session files ("rollouts"): one JSON record a line.
//!
//! Two forms are in use. Older files hold what was sent to the model and what
//! it sent back (`response_item`). Newer ones also say what happened as items
//! (`item_completed`): a message, a command that ran, a file that was changed,
//! each with the time it started and ended. Where a file has items they are
//! read, since they say what the user saw; otherwise the older records are.
//!
//! The format is Codex's own and not documented: what is not understood is
//! passed over, never guessed at.

use std::io;
use std::path::Path;

use serde::Deserialize;
use serde_json::{Value, json};

use super::super::kit::pager::{self, Entries, SessionInfo, count, iso};
use crate::model::TurnTokens;

const SUMMARY: &str = "Summary of the earlier conversation";
const INTERRUPTED: &str = "Interrupted";
const PLAN: &str = "Plan";

/// Text Codex itself puts where a user's message goes: the state of the
/// machine, the instructions of the project. It starts with a tag of its own,
/// or, in newer versions, is the project's `AGENTS.md` under a heading of its
/// own: `# AGENTS.md instructions for <folder>`, then `<INSTRUCTIONS>…`.
fn typed(text: &str) -> Option<&str> {
    let text = text.trim();
    let tagged = text.strip_prefix('<').is_some_and(|rest| {
        let name: &str = rest.split('>').next().unwrap_or("");
        !name.is_empty()
            && name.len() <= 40
            && name.chars().all(|c| c.is_ascii_lowercase() || c == '_')
    });
    let instructions =
        text.starts_with("# AGENTS.md instructions for ") && text.contains("<INSTRUCTIONS>");
    (!text.is_empty() && !tagged && !instructions).then_some(text)
}

// ---- what a scan takes from a session -----------------------------------------------------------

/// A line as far as its kind. Everything else is passed over unread, which
/// is what makes listing many long sessions quick.
#[derive(Deserialize)]
struct Skim {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    timestamp: Option<String>,
    #[serde(default)]
    payload: Option<SkimPayload>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct SkimPayload {
    #[serde(rename = "type")]
    kind: Option<String>,
    role: Option<String>,
    item: Option<SkimItem>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct SkimItem {
    #[serde(rename = "type")]
    kind: Option<String>,
}

#[derive(Deserialize)]
struct Of<T> {
    payload: T,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Meta {
    id: Option<String>,
    cwd: Option<String>,
    cli_version: Option<String>,
    originator: Option<String>,
    thread_source: Option<String>,
    git: Option<Git>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Git {
    branch: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Context {
    model: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Message {
    content: Vec<Part>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Part {
    text: Option<String>,
}

#[derive(Deserialize)]
struct Item {
    item: Message,
}

/// The first text of a message that the user typed.
fn first_typed(message: &Message) -> Option<&str> {
    message
        .content
        .iter()
        .filter_map(|part| part.text.as_deref())
        .find_map(typed)
}

/// What a scan lists of a session.
pub(super) fn info(path: &Path) -> io::Result<SessionInfo> {
    let mut info = SessionInfo::default();
    // Counted both ways, since a file says only at its end which form it has.
    let (mut items, mut sent) = ((0u64, 0u64, None::<String>), (0u64, 0u64, None::<String>));
    pager::lines(path, |line, _| {
        let Ok(skim) = serde_json::from_slice::<Skim>(line) else {
            return;
        };
        info.records += 1;
        info.seen_at(skim.timestamp.as_deref());
        let payload = skim.payload.unwrap_or_default();
        match (skim.kind.as_str(), payload.kind.as_deref().unwrap_or("")) {
            ("session_meta", _) => {
                if let Ok(Of { payload: meta }) = serde_json::from_slice::<Of<Meta>>(line) {
                    // A session that was resumed holds the earlier one's start too: the first counts.
                    if info.id.is_empty() {
                        info.id = meta.id.unwrap_or_default();
                        info.cwd = meta.cwd;
                        info.version = meta.cli_version;
                        info.origin = meta.originator;
                        info.branch = meta.git.and_then(|git| git.branch);
                        if meta.thread_source.as_deref() == Some("guardian_review") {
                            info.note = Some("Codex checking its own work".to_string());
                        }
                    }
                }
            }
            ("turn_context", _) => {
                if let Ok(Of { payload: context }) = serde_json::from_slice::<Of<Context>>(line)
                    && context.model.is_some()
                {
                    info.model = context.model;
                }
            }
            ("event_msg", "item_completed") => {
                match payload.item.and_then(|item| item.kind).as_deref() {
                    Some("UserMessage") => {
                        items.0 += 1;
                        if items.2.is_none()
                            && let Ok(Of {
                                payload: Item { item },
                            }) = serde_json::from_slice::<Of<Item>>(line)
                        {
                            items.2 = first_typed(&item).map(str::to_string);
                        }
                    }
                    Some("AgentMessage") => items.1 += 1,
                    _ => {}
                }
            }
            ("response_item", "message") => match payload.role.as_deref() {
                Some("user") => {
                    if let Ok(Of { payload: message }) = serde_json::from_slice::<Of<Message>>(line)
                        && let Some(text) = first_typed(&message)
                    {
                        sent.0 += 1;
                        if sent.2.is_none() {
                            sent.2 = Some(text.to_string());
                        }
                    }
                }
                Some("assistant") => sent.1 += 1,
                _ => {}
            },
            _ => {}
        }
    })?;
    let (prompts, answers, first) = if items.0 + items.1 > 0 { items } else { sent };
    info.prompts = prompts;
    info.answers = answers;
    if let Some(first) = first {
        info.typed(&first);
        // `typed` counts the prompt it is given; the count is already known.
        info.prompts = prompts;
    }
    Ok(info)
}

// ---- reading a conversation ---------------------------------------------------------------------

#[derive(Default)]
struct Reader {
    entries: Entries,
    /// The file says what happened as items.
    items: bool,
    /// Where the entries of the work on the current prompt start.
    turn_start: usize,
    /// Which of the two records of token use this file is read from.
    usage_from: Option<&'static str>,
}

fn text_of(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str)
}

/// The texts of a list of parts (`[{ "text": … }]`), joined.
fn parts(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(|part| {
                part.get("text")
                    .and_then(Value::as_str)
                    .or_else(|| part.as_str())
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// A time given in milliseconds since 1970, as the text other records carry.
fn at_ms(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_u64).map(iso)
}

impl Reader {
    fn record(&mut self, record: &Value) {
        let at = text_of(record.get("timestamp"));
        let payload = record.get("payload").unwrap_or(&Value::Null);
        let kind = text_of(record.get("type")).unwrap_or("");
        let inner = text_of(payload.get("type")).unwrap_or("");
        match (kind, inner) {
            ("event_msg", "task_started") => self.turn_start = self.entries.turns.len(),
            ("event_msg", "task_complete") => {
                self.entries
                    .done(payload.get("duration_ms").and_then(Value::as_u64), at);
            }
            ("event_msg", "turn_aborted") => {
                self.entries.note(
                    INTERRUPTED,
                    text_of(payload.get("reason")).unwrap_or(""),
                    at,
                );
                self.entries
                    .done(payload.get("duration_ms").and_then(Value::as_u64), at);
            }
            ("event_msg", "item_completed") => {
                if !self.items {
                    // What the older records gave of this prompt is said again by the items.
                    self.items = true;
                    self.entries.cut(self.turn_start);
                }
                self.item(payload);
            }
            ("event_msg", "token_count") => {
                self.used("token_count", payload.pointer("/info/last_token_usage"))
            }
            ("token_usage_record", _) => self.used("token_usage_record", payload.get("usage")),
            ("compacted", _) if !self.items => self.entries.note(SUMMARY, "", at),
            ("response_item", inner) if !self.items => self.sent(inner, payload, at),
            _ => {}
        }
    }

    /// What one response of the model used. A file can say it in two records;
    /// the kind seen first is the one that counts.
    fn used(&mut self, from: &'static str, usage: Option<&Value>) {
        let Some(usage) = usage.filter(|usage| usage.is_object()) else {
            return;
        };
        if *self.usage_from.get_or_insert(from) != from {
            return;
        }
        let cached = count(usage.get("cached_input_tokens"));
        self.entries.used(TurnTokens {
            // Codex counts what was read from the cache as input too.
            input: count(usage.get("input_tokens")).saturating_sub(cached),
            output: count(usage.get("output_tokens")),
            cache_read: cached,
            cache_write: count(usage.get("cache_write_input_tokens")),
        });
    }

    /// Something that happened, as newer files say it.
    fn item(&mut self, event: &Value) {
        let Some(item) = event.get("item") else {
            return;
        };
        let started = at_ms(event.get("started_at_ms"));
        let ended = at_ms(event.get("completed_at_ms"));
        let (started, ended) = (started.as_deref(), ended.as_deref());
        let id = text_of(item.get("id"));
        let entries = &mut self.entries;
        match text_of(item.get("type")).unwrap_or("") {
            "UserMessage" => {
                if let Some(text) = typed(&parts(item.get("content"))) {
                    entries.prompt(text, ended);
                }
            }
            "AgentMessage" => entries.said(&parts(item.get("content")), false, ended),
            "Reasoning" => {
                let lasted = event
                    .get("completed_at_ms")
                    .and_then(Value::as_u64)
                    .zip(event.get("started_at_ms").and_then(Value::as_u64))
                    .map(|(end, start)| end.saturating_sub(start));
                entries.thinking(lasted, ended);
            }
            "CommandExecution" => {
                entries.tool(
                    id,
                    "shell",
                    &json!({ "command": item.get("command") }),
                    started,
                );
                let failed = item
                    .get("exit_code")
                    .and_then(Value::as_i64)
                    .is_some_and(|code| code != 0)
                    || text_of(item.get("status")) == Some("failed");
                entries.result(
                    id,
                    text_of(item.get("aggregated_output")).unwrap_or(""),
                    failed,
                    ended,
                );
            }
            "McpToolCall" => {
                let name = format!(
                    "{}.{}",
                    text_of(item.get("server")).unwrap_or("mcp"),
                    text_of(item.get("tool")).unwrap_or("tool")
                );
                entries.tool(
                    id,
                    &name,
                    item.get("arguments").unwrap_or(&Value::Null),
                    started,
                );
                let result = item.get("result").unwrap_or(&Value::Null);
                let failed = result.get("isError").and_then(Value::as_bool) == Some(true)
                    || text_of(item.get("status")) == Some("failed");
                entries.result(id, &parts(result.get("content")), failed, ended);
            }
            "FileChange" => {
                let changes: Vec<String> = item
                    .get("changes")
                    .and_then(Value::as_object)
                    .into_iter()
                    .flatten()
                    .map(|(path, change)| {
                        format!("{} {path}", text_of(change.get("type")).unwrap_or("change"))
                    })
                    .collect();
                entries.tool(id, "edit files", &json!(changes.join(", ")), started);
                let failed = text_of(item.get("status")) == Some("failed");
                let said = [item.get("stdout"), item.get("stderr")]
                    .into_iter()
                    .filter_map(text_of)
                    .filter(|text| !text.trim().is_empty())
                    .collect::<Vec<_>>()
                    .join("\n");
                entries.result(id, &said, failed, ended);
            }
            "Extension" => {
                let name = text_of(item.get("kind"))
                    .unwrap_or("extension")
                    .replace('.', " ");
                let given =
                    json!({ "query": item.get("query"), "url": item.pointer("/action/url") });
                entries.tool(id, &name, &given, started);
                let results = item
                    .get("results")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len);
                entries.result(id, &format!("{results} result(s)"), false, ended);
            }
            "ImageView" => {
                entries.tool(
                    id,
                    "view image",
                    &json!({ "path": item.get("path") }),
                    started,
                );
                entries.result(id, "", false, ended);
            }
            "ContextCompaction" => entries.note(SUMMARY, "", ended),
            "Plan" => entries.note(PLAN, text_of(item.get("text")).unwrap_or(""), ended),
            _ => {}
        }
    }

    /// What was sent to the model or came back from it, as older files say it.
    fn sent(&mut self, kind: &str, payload: &Value, at: Option<&str>) {
        let id = text_of(payload.get("call_id"));
        let entries = &mut self.entries;
        match kind {
            "message" => match text_of(payload.get("role")) {
                Some("user") => {
                    for part in payload
                        .get("content")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                    {
                        if let Some(text) = text_of(part.get("text")).and_then(typed) {
                            entries.prompt(text, at);
                        }
                    }
                }
                Some("assistant") => entries.said(&parts(payload.get("content")), false, at),
                _ => {}
            },
            "reasoning" => entries.thinking(None, at),
            "function_call" => {
                let name = text_of(payload.get("name")).unwrap_or("tool");
                entries.tool(
                    id,
                    name,
                    payload.get("arguments").unwrap_or(&Value::Null),
                    at,
                );
            }
            "custom_tool_call" => {
                let name = text_of(payload.get("name")).unwrap_or("tool");
                entries.tool(id, name, payload.get("input").unwrap_or(&Value::Null), at);
            }
            "local_shell_call" => entries.tool(
                id,
                "shell",
                payload.get("action").unwrap_or(&Value::Null),
                at,
            ),
            "web_search_call" => entries.tool(
                None,
                "web search",
                payload.get("action").unwrap_or(&Value::Null),
                at,
            ),
            "function_call_output" | "custom_tool_call_output" => {
                let (text, failed) = returned(payload.get("output"));
                entries.result(id, &text, failed, at);
            }
            _ => {}
        }
    }
}

/// What a tool gave back, and whether it failed. Older files wrap it:
/// `{ "output": "…", "metadata": { "exit_code": 1 } }`, as an object or as
/// text that holds one.
fn returned(output: Option<&Value>) -> (String, bool) {
    let wrapped = |value: &Value| -> Option<(String, bool)> {
        let text = value.get("output").or_else(|| value.get("content"))?;
        let failed = value
            .pointer("/metadata/exit_code")
            .and_then(Value::as_i64)
            .is_some_and(|code| code != 0)
            || value.get("success").and_then(Value::as_bool) == Some(false);
        Some((parts(Some(text)), failed))
    };
    match output {
        Some(Value::String(text)) => serde_json::from_str::<Value>(text)
            .ok()
            .filter(Value::is_object)
            .and_then(|parsed| wrapped(&parsed))
            .unwrap_or_else(|| (text.clone(), false)),
        Some(value @ Value::Object(_)) => wrapped(value).unwrap_or_default(),
        other => (parts(other), false),
    }
}

/// A session's conversation, whole.
pub(super) fn read(path: &Path) -> io::Result<Entries> {
    let mut reader = Reader::default();
    let skipped = pager::json_lines(path, |record| reader.record(&record))?;
    reader.entries.skipped = skipped;
    Ok(reader.entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::TurnRole;

    fn read_lines(lines: &[Value]) -> Entries {
        let mut reader = Reader::default();
        for line in lines {
            reader.record(line);
        }
        reader.entries
    }

    fn roles(entries: &Entries) -> Vec<(TurnRole, String)> {
        entries
            .turns
            .iter()
            .map(|turn| {
                (
                    turn.role,
                    turn.label.clone().unwrap_or_else(|| turn.text.clone()),
                )
            })
            .collect()
    }

    fn item(kind: &str, start: u64, end: u64, fields: Value) -> Value {
        let mut item = json!({ "type": kind, "id": format!("{kind}-{start}") });
        item.as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        json!({ "timestamp": "2026-11-12T09:00:00.000Z", "type": "event_msg", "payload": {
            "type": "item_completed", "started_at_ms": 1_794_474_000_000u64 + start, "completed_at_ms": 1_794_474_000_000u64 + end, "item": item } })
    }

    #[test]
    fn a_file_with_items_is_read_from_them_alone() {
        let entries = read_lines(&[
            json!({ "type": "session_meta", "payload": { "id": "s1", "cwd": "C:\\work\\app" } }),
            json!({ "type": "event_msg", "payload": { "type": "task_started" } }),
            // The same prompt as it was sent to the model: said again by the item below.
            json!({ "type": "response_item", "payload": { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "fix the test" }] } }),
            item(
                "UserMessage",
                0,
                0,
                json!({ "content": [{ "type": "text", "text": "fix the test" }] }),
            ),
            item("Reasoning", 0, 1500, json!({ "summary_text": [] })),
            json!({ "type": "response_item", "payload": { "type": "custom_tool_call", "name": "exec", "call_id": "c1", "input": "ls" } }),
            item(
                "CommandExecution",
                1500,
                4000,
                json!({ "command": ["bash", "-lc", "cargo test"], "aggregated_output": "1 failed", "exit_code": 101 }),
            ),
            item(
                "FileChange",
                4000,
                4200,
                json!({ "changes": { "src/lib.rs": { "type": "update" } }, "status": "completed", "stdout": "Done", "stderr": "" }),
            ),
            item(
                "McpToolCall",
                4200,
                4300,
                json!({ "server": "docs", "tool": "search", "arguments": { "query": "assert" }, "result": { "content": [{ "type": "text", "text": "two hits" }], "isError": false } }),
            ),
            json!({ "type": "event_msg", "payload": { "type": "token_count", "info": { "last_token_usage": { "input_tokens": 1000, "cached_input_tokens": 900, "output_tokens": 50 } } } }),
            json!({ "type": "token_usage_record", "payload": { "usage": { "input_tokens": 1000, "cached_input_tokens": 900, "output_tokens": 50 } } }),
            item(
                "AgentMessage",
                4300,
                5000,
                json!({ "content": [{ "type": "Text", "text": "Fixed." }], "phase": "final_answer" }),
            ),
            json!({ "timestamp": "2026-11-12T09:00:05.000Z", "type": "event_msg", "payload": { "type": "task_complete", "duration_ms": 5000 } }),
        ]);
        assert_eq!(
            roles(&entries),
            [
                (TurnRole::User, "fix the test".to_string()),
                (TurnRole::Note, "Thinking".to_string()),
                (TurnRole::Tool, "shell".to_string()),
                (TurnRole::Tool, "edit files".to_string()),
                (TurnRole::Tool, "docs.search".to_string()),
                (TurnRole::Assistant, "Fixed.".to_string()),
                (TurnRole::Done, String::new()),
            ]
        );
        let shell = &entries.turns[2];
        assert_eq!(
            (shell.text.as_str(), shell.result.as_deref(), shell.failed),
            ("bash -lc cargo test", Some("1 failed"), true)
        );
        // A tool has the time it was called and the time it came back.
        assert_eq!(
            (shell.timestamp.as_deref(), shell.ended.as_deref()),
            (
                Some("2026-11-12T09:00:01.500Z"),
                Some("2026-11-12T09:00:04.000Z")
            )
        );
        assert_eq!(entries.turns[1].duration_ms, Some(1500));
        assert_eq!(entries.turns[3].text, "update src/lib.rs");
        assert_eq!(entries.turns[4].result.as_deref(), Some("two hits"));
        // What the response used is counted once, though the file says it twice.
        assert_eq!(
            entries.turns[4].tokens,
            Some(TurnTokens {
                input: 100,
                output: 50,
                cache_read: 900,
                cache_write: 0
            })
        );
        assert_eq!(entries.turns[6].duration_ms, Some(5000));
    }

    #[test]
    fn an_older_file_is_read_from_what_was_sent_to_the_model() {
        let at = |second: u32, payload: Value| json!({ "timestamp": format!("2026-11-12T09:00:{second:02}.000Z"), "type": "response_item", "payload": payload });
        let entries = read_lines(&[
            at(
                0,
                json!({ "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "<environment_context>\n  <cwd>/work/app</cwd>\n</environment_context>" }] }),
            ),
            at(
                0,
                json!({ "type": "message", "role": "developer", "content": [{ "type": "input_text", "text": "Be careful." }] }),
            ),
            at(
                1,
                json!({ "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "list the files" }] }),
            ),
            at(2, json!({ "type": "reasoning", "summary": [] })),
            at(
                3,
                json!({ "type": "function_call", "name": "shell", "call_id": "c1", "arguments": "{\"command\":[\"ls\"]}" }),
            ),
            at(
                4,
                json!({ "type": "function_call_output", "call_id": "c1", "output": "{\"output\":\"a.txt\\n\",\"metadata\":{\"exit_code\":0}}" }),
            ),
            at(
                5,
                json!({ "type": "custom_tool_call", "name": "apply_patch", "call_id": "c2", "input": "*** Begin Patch" }),
            ),
            at(
                6,
                json!({ "type": "custom_tool_call_output", "call_id": "c2", "output": [{ "type": "input_text", "text": "no such file" }] }),
            ),
            at(
                7,
                json!({ "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": "There is one file." }] }),
            ),
            json!({ "timestamp": "2026-11-12T09:00:08.000Z", "type": "event_msg", "payload": { "type": "turn_aborted", "reason": "interrupted" } }),
        ]);
        assert_eq!(
            roles(&entries),
            [
                (TurnRole::User, "list the files".to_string()),
                (TurnRole::Note, "Thinking".to_string()),
                (TurnRole::Tool, "shell".to_string()),
                (TurnRole::Tool, "apply_patch".to_string()),
                (TurnRole::Assistant, "There is one file.".to_string()),
                (TurnRole::Note, "Interrupted".to_string()),
                (TurnRole::Done, String::new()),
            ]
        );
        assert_eq!(
            (
                entries.turns[2].text.as_str(),
                entries.turns[2].result.as_deref()
            ),
            ("ls", Some("a.txt"))
        );
        assert_eq!(entries.turns[3].result.as_deref(), Some("no such file"));
        assert_eq!(
            entries.turns[2].ended.as_deref(),
            Some("2026-11-12T09:00:04.000Z")
        );
    }

    #[test]
    fn what_codex_adds_in_the_users_place_is_not_a_prompt() {
        assert_eq!(typed("  fix it  "), Some("fix it"));
        assert_eq!(typed("<environment_context>\n<cwd>x</cwd>"), None);
        assert_eq!(
            typed("<user_instructions>be brief</user_instructions>"),
            None
        );
        assert_eq!(typed(""), None);
        // Newer versions send the project's AGENTS.md as plain text.
        assert_eq!(
            typed(
                "# AGENTS.md instructions for C:\\work\\app\n\n<INSTRUCTIONS>\nBe brief.\n</INSTRUCTIONS>"
            ),
            None
        );
        assert_eq!(
            typed("# AGENTS.md instructions for my repo: what do they say?"),
            Some("# AGENTS.md instructions for my repo: what do they say?")
        );
        // A prompt may well start with a sign or with markup of the user's own.
        assert_eq!(typed("< 5 items please"), Some("< 5 items please"));
        assert_eq!(typed("<Button> is broken"), Some("<Button> is broken"));
    }

    #[test]
    fn what_a_tool_returned_is_unwrapped() {
        assert_eq!(
            returned(Some(&json!("plain"))),
            ("plain".to_string(), false)
        );
        assert_eq!(
            returned(Some(&json!(
                "{\"output\":\"boom\",\"metadata\":{\"exit_code\":2}}"
            ))),
            ("boom".to_string(), true)
        );
        assert_eq!(
            returned(Some(&json!({ "content": "nope", "success": false }))),
            ("nope".to_string(), true)
        );
        assert_eq!(
            returned(Some(
                &json!([{ "type": "input_text", "text": "a" }, { "type": "input_text", "text": "b" }])
            )),
            ("a\nb".to_string(), false)
        );
        assert_eq!(returned(None), (String::new(), false));
        // Text that happens to be JSON of another kind stays as it is.
        assert_eq!(
            returned(Some(&json!("[1,2]"))),
            ("[1,2]".to_string(), false)
        );
    }
}
