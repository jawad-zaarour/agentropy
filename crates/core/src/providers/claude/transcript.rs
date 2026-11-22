//! Reads a Claude Code transcript one page at a time, for a person to read.
//!
//! [`sessions`](super::sessions) collects a transcript's metadata in one pass.
//! This turns the same file into a conversation: what was typed, what the
//! assistant answered, which tools ran and what came back, each shortened.
//!
//! The format is internal to Claude Code and changes between versions, so the
//! reader is as tolerant as the metadata reader:
//!
//! - it looks at a few fields and ignores the rest;
//! - a field with an unexpected type is treated as absent;
//! - a record of an unknown type is passed over, and a line that is not JSON
//!   is counted, never fatal;
//! - a half-written last line (a session that is running) is expected.
//!
//! A transcript can be hundreds of megabytes, and one line of it can be many
//! megabytes (an image, a large file a tool returned). So a page is read from
//! a byte offset, line by line, and a line longer than [`MAX_LINE`] is passed
//! over without being held in memory.
//!
//! Everything that leaves this module is masked first: what a tool was given
//! goes through [`mask_json`], and all text through [`mask_url`]. A secret
//! pasted into the conversation as plain words is not recognisable, and is
//! shown as it was written.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use serde_json::Value;

use crate::host::{Host, ReadError};
use crate::mask::{mask_json, mask_url};
use crate::model::{Entity, Kind, SessionPage, SessionTurn, TurnRole};

/// The longest line that is read. A longer one is passed over with a note.
const MAX_LINE: usize = 4 * 1024 * 1024;
/// A page ends after this many entries,
const PAGE_TURNS: usize = 60;
/// or this much shown text,
const PAGE_TEXT: usize = 96 * 1024;
/// or this much of the file, whichever comes first. The last bound keeps a
/// page quick where the transcript holds nothing to show for a long stretch.
const PAGE_SCAN: u64 = 16 * 1024 * 1024;

/// How much of a prompt or an answer is shown.
const TEXT_CHARS: usize = 6000;
/// How much of a note is shown: notes are context, not the conversation.
const NOTE_CHARS: usize = 600;
/// How much of what a tool was given is shown,
const INPUT_CHARS: usize = 240;
/// and of what it returned.
const RESULT_CHARS: usize = 400;
/// Text is masked before it is clipped, on at most this much of its beginning.
const MASK_WINDOW: usize = 64 * 1024;

const THINKING: &str = "Thinking";
const INJECTED: &str = "Note added by Claude Code";
const SUMMARY: &str = "Summary of the earlier conversation";

/// One page of a session's conversation, starting at `offset` bytes into its
/// transcript. The window passes an item of the last scan and a number; the
/// path comes from the item.
pub fn read_session(host: &Host, entity: &Entity, offset: u64) -> Result<SessionPage, ReadError> {
    if entity.kind != Kind::Session {
        return Err(ReadError::Unsupported("Item is not a session.".to_string()));
    }
    if entity.sensitive {
        return Err(ReadError::Sensitive);
    }
    let path = Path::new(&entity.source.path);
    if host.is_denied(path) {
        return Err(ReadError::Denied);
    }
    read_page(path, offset)
}

fn read_error(error: io::Error) -> ReadError {
    match error.kind() {
        io::ErrorKind::NotFound => ReadError::NotFound,
        _ => ReadError::Io(error.to_string()),
    }
}

/// Read one page of the transcript at `path`.
///
/// An offset that is not at the start of a line moves to the start of the
/// next one, so any number is safe to pass. The page says where the next one
/// starts; following that from zero visits every line exactly once.
pub fn read_page(path: &Path, offset: u64) -> Result<SessionPage, ReadError> {
    let mut file = File::open(path).map_err(read_error)?;
    let total_bytes = file.metadata().map(|meta| meta.len()).unwrap_or(0);
    let mut position = offset.min(total_bytes);
    let mut line: Vec<u8> = Vec::new();

    // One byte back tells whether the offset is at the start of a line.
    file.seek(SeekFrom::Start(position.saturating_sub(1)))
        .map_err(read_error)?;
    let mut reader = BufReader::with_capacity(256 * 1024, file);
    if position > 0 {
        let mut before = [0u8; 1];
        reader.read_exact(&mut before).map_err(read_error)?;
        if before[0] != b'\n'
            && let Some((taken, _)) =
                next_line(&mut reader, &mut line, MAX_LINE).map_err(read_error)?
        {
            position += taken;
        }
    }

    let start = position;
    let mut page = PageBuilder::default();
    let mut next_offset = None;
    loop {
        if page.is_full() || position - start >= PAGE_SCAN {
            if position < total_bytes {
                next_offset = Some(position);
            }
            break;
        }
        let Some((taken, kind)) =
            next_line(&mut reader, &mut line, MAX_LINE).map_err(read_error)?
        else {
            break;
        };
        match kind {
            LineKind::Whole => {
                position += taken;
                match parse(&line) {
                    Parsed::Record(record) => page.absorb(&record),
                    Parsed::Blank => {}
                    Parsed::Bad => page.skipped_lines += 1,
                }
            }
            LineKind::TooLong => {
                position += taken;
                page.too_long(taken);
            }
            // The file ends without a newline. A record that is whole is
            // shown; one that is still being written is left for later.
            LineKind::Unfinished => {
                if let Parsed::Record(record) = parse(&line) {
                    page.absorb(&record);
                }
                break;
            }
        }
    }

    Ok(SessionPage {
        turns: page.turns,
        offset: start,
        next_offset,
        total_bytes,
        masked: page.masked,
        skipped_lines: page.skipped_lines,
    })
}

#[derive(Debug, PartialEq, Eq)]
enum LineKind {
    /// A complete line.
    Whole,
    /// The file ended before the line did.
    Unfinished,
    /// Longer than the cap: it was passed over, and `line` holds nothing.
    TooLong,
}

/// Read the next line into `line`, without ever holding more than `cap` bytes
/// of it. Gives how many bytes of the file the line took, newline included.
/// `None` at the end of the file.
fn next_line(
    reader: &mut impl BufRead,
    line: &mut Vec<u8>,
    cap: usize,
) -> io::Result<Option<(u64, LineKind)>> {
    line.clear();
    let mut taken: u64 = 0;
    let mut too_long = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok((taken > 0).then_some((taken, LineKind::Unfinished)));
        }
        let (chunk, ended) = match available.iter().position(|byte| *byte == b'\n') {
            Some(newline) => (&available[..=newline], true),
            None => (available, false),
        };
        if !too_long {
            if line.len() + chunk.len() > cap {
                too_long = true;
                line.clear();
            } else {
                line.extend_from_slice(chunk);
            }
        }
        let used = chunk.len();
        taken += used as u64;
        reader.consume(used);
        if ended {
            let kind = if too_long {
                LineKind::TooLong
            } else {
                LineKind::Whole
            };
            return Ok(Some((taken, kind)));
        }
    }
}

enum Parsed {
    Record(Value),
    Blank,
    Bad,
}

fn parse(line: &[u8]) -> Parsed {
    let content = line.trim_ascii();
    if content.is_empty() {
        return Parsed::Blank;
    }
    match serde_json::from_slice::<Value>(content) {
        Ok(record) if record.is_object() => Parsed::Record(record),
        _ => Parsed::Bad,
    }
}

fn text_of<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn is_set(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool) == Some(true)
}

/// The text between two tags, such as a command's name.
fn between<'a>(text: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let start = text.find(open)? + open.len();
    let end = text[start..].find(close)? + start;
    Some(text[start..end].trim())
}

/// The beginning of `text`: at most `max_bytes`, ending on a whole character
/// and, when the text goes on, on a whole word.
fn head(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let cut = &text[..end];
    match cut.rfind(char::is_whitespace) {
        Some(space) if space > 0 => &cut[..space],
        _ => cut,
    }
}

/// What a tool was given, in a line: the field that says most, then one more.
fn summarise(input: &Value) -> String {
    /// The fields that say what a call is about, most telling first.
    const LEADING: &[&str] = &[
        "command",
        "file_path",
        "path",
        "notebook_path",
        "pattern",
        "query",
        "url",
        "skill",
        "subagent_type",
        "description",
        "prompt",
    ];
    let scalar = |value: &Value| -> Option<String> {
        let text = match value {
            Value::String(text) => head(text, 1024).to_string(),
            Value::Number(_) | Value::Bool(_) => value.to_string(),
            _ => return None,
        };
        // A command can run over several lines; here it is one line.
        Some(text.split_whitespace().collect::<Vec<_>>().join(" "))
    };
    let Some(fields) = input.as_object() else {
        return scalar(input).unwrap_or_default();
    };

    let mut parts: Vec<String> = Vec::new();
    for key in LEADING {
        if let Some(text) = fields.get(*key).and_then(scalar) {
            parts.push(if parts.is_empty() {
                text
            } else {
                format!("{key}: {text}")
            });
            if parts.len() == 2 {
                break;
            }
        }
    }
    if parts.is_empty() {
        for (key, value) in fields {
            if let Some(text) = scalar(value) {
                parts.push(format!("{key}: {text}"));
                if parts.len() == 2 {
                    break;
                }
            }
        }
    }
    if parts.is_empty() && !fields.is_empty() {
        let names: Vec<&str> = fields.keys().take(4).map(String::as_str).collect();
        return format!("with {}", names.join(", "));
    }
    parts.join(" · ")
}

/// The text of a tool result: a string, or a list of parts.
fn result_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(|part| match text_of(part, "type") {
                Some("text") => text_of(part, "text").map(str::to_string),
                Some("image") => Some("[image]".to_string()),
                Some("document") => Some("[document]".to_string()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

#[derive(Default)]
struct PageBuilder {
    turns: Vec<SessionTurn>,
    /// The tool calls on this page, by id: the entry their result belongs to.
    calls: HashMap<String, usize>,
    /// How much text the page holds so far.
    shown: usize,
    masked: bool,
    skipped_lines: u32,
}

impl PageBuilder {
    fn is_full(&self) -> bool {
        self.turns.len() >= PAGE_TURNS || self.shown >= PAGE_TEXT
    }

    /// Text as it leaves the core: addresses masked, then clipped to `limit`
    /// characters. Gives the text and how many characters were left out.
    fn clip(&mut self, text: &str, limit: usize) -> (String, u32) {
        let text = text.trim();
        // A tool can return megabytes: only a bounded beginning is looked at.
        // It ends on a whole word, so that no address is cut before its
        // secret part was found.
        let window = head(text, MASK_WINDOW.max(limit * 4));
        let masked = mask_url(window);
        if masked != window {
            self.masked = true;
        }
        let total = masked.chars().count() + text[window.len()..].chars().count();
        let kept: String = masked.chars().take(limit).collect();
        let kept = kept.trim_end().to_string();
        let omitted = total.saturating_sub(limit);
        self.shown += kept.len();
        (kept, u32::try_from(omitted).unwrap_or(u32::MAX))
    }

    fn push(
        &mut self,
        role: TurnRole,
        label: Option<&str>,
        text: &str,
        limit: usize,
        timestamp: Option<&str>,
    ) -> usize {
        let (text, omitted) = self.clip(text, limit);
        self.turns.push(SessionTurn {
            role,
            label: label.map(str::to_string),
            text,
            omitted,
            result: None,
            result_omitted: 0,
            failed: false,
            timestamp: timestamp.map(str::to_string),
        });
        self.turns.len() - 1
    }

    fn note(&mut self, label: &str, text: &str, timestamp: Option<&str>) {
        self.push(TurnRole::Note, Some(label), text, NOTE_CHARS, timestamp);
    }

    /// A line too long to read: say so, with its size.
    fn too_long(&mut self, bytes: u64) {
        let megabytes = bytes as f64 / (1024.0 * 1024.0);
        self.note(
            "Too large to show",
            &format!("One record of {megabytes:.1} MB was passed over."),
            None,
        );
    }

    fn absorb(&mut self, record: &Value) {
        let timestamp = text_of(record, "timestamp");
        // A subagent's own conversation is not the user's.
        let sidechain = is_set(record, "isSidechain");
        match text_of(record, "type") {
            Some("user") if !sidechain => self.user(record, timestamp),
            Some("assistant") if !sidechain => self.assistant(record, timestamp),
            Some("system") if text_of(record, "subtype") == Some("compact_boundary") => self.note(
                "Compaction",
                "The conversation up to here was summarised to make room.",
                timestamp,
            ),
            _ => {}
        }
    }

    fn user(&mut self, record: &Value, timestamp: Option<&str>) {
        let meta = is_set(record, "isMeta");
        let summary = is_set(record, "isCompactSummary");
        match record.pointer("/message/content") {
            Some(Value::String(text)) => self.typed(text, meta, summary, timestamp),
            Some(Value::Array(blocks)) => {
                let mut typed = String::new();
                let mut add = |part: &str| {
                    if !typed.is_empty() {
                        typed.push_str("\n\n");
                    }
                    typed.push_str(part);
                };
                for block in blocks {
                    match text_of(block, "type") {
                        Some("text") => {
                            if let Some(text) = text_of(block, "text") {
                                add(text);
                            }
                        }
                        Some("image") => add("[image]"),
                        Some("document") => add("[document]"),
                        Some("tool_result") => self.tool_result(block, timestamp),
                        _ => {}
                    }
                }
                self.typed(&typed, meta, summary, timestamp);
            }
            _ => {}
        }
    }

    /// Text in a `user` record. Most of the time the user typed it; sometimes
    /// Claude Code put it there, and then it is shown as a note.
    fn typed(&mut self, text: &str, meta: bool, summary: bool, timestamp: Option<&str>) {
        let text = text.trim();
        if text.is_empty() {
            return;
        }
        if summary {
            self.note(SUMMARY, text, timestamp);
        } else if meta || text.starts_with("<system-reminder>") {
            self.note(INJECTED, text, timestamp);
        } else if let Some(name) = between(text, "<command-name>", "</command-name>") {
            // A slash command, as Claude Code writes it down.
            let arguments = between(text, "<command-args>", "</command-args>").unwrap_or("");
            let command = format!("{name} {arguments}");
            self.push(TurnRole::User, None, &command, TEXT_CHARS, timestamp);
        } else if text.starts_with("<local-command-") {
            let output = between(text, ">", "</local-command-").unwrap_or(text);
            if !output.is_empty() {
                self.note("Command output", output, timestamp);
            }
        } else if text.starts_with("[Request interrupted") {
            self.note("Interrupted", text, timestamp);
        } else {
            self.push(TurnRole::User, None, text, TEXT_CHARS, timestamp);
        }
    }

    fn assistant(&mut self, record: &Value, timestamp: Option<&str>) {
        let content = record.pointer("/message/content");
        let Some(blocks) = content.and_then(Value::as_array) else {
            if let Some(text) = content.and_then(Value::as_str) {
                self.said(text, timestamp);
            }
            return;
        };
        let mut text = String::new();
        for block in blocks {
            match text_of(block, "type") {
                Some("text") => {
                    if let Some(part) = text_of(block, "text") {
                        if !text.is_empty() {
                            text.push_str("\n\n");
                        }
                        text.push_str(part);
                    }
                }
                Some("thinking" | "redacted_thinking") => {
                    self.said(&std::mem::take(&mut text), timestamp);
                    self.thinking(timestamp);
                }
                Some("tool_use" | "server_tool_use" | "mcp_tool_use") => {
                    self.said(&std::mem::take(&mut text), timestamp);
                    self.tool_call(block, timestamp);
                }
                _ => {}
            }
        }
        self.said(&text, timestamp);
    }

    fn said(&mut self, text: &str, timestamp: Option<&str>) {
        if !text.trim().is_empty() {
            self.push(TurnRole::Assistant, None, text, TEXT_CHARS, timestamp);
        }
    }

    /// What the assistant thought is not shown, only that it did. Several
    /// thoughts in a row are one mark.
    fn thinking(&mut self, timestamp: Option<&str>) {
        let repeated = self.turns.last().is_some_and(|turn| {
            turn.role == TurnRole::Note && turn.label.as_deref() == Some(THINKING)
        });
        if !repeated {
            self.note(THINKING, "", timestamp);
        }
    }

    fn tool_call(&mut self, block: &Value, timestamp: Option<&str>) {
        let name = text_of(block, "name").unwrap_or("tool");
        let mut input = block.get("input").cloned().unwrap_or(Value::Null);
        if mask_json(&mut input) {
            self.masked = true;
        }
        let index = self.push(
            TurnRole::Tool,
            Some(name),
            &summarise(&input),
            INPUT_CHARS,
            timestamp,
        );
        if let Some(id) = text_of(block, "id") {
            self.calls.insert(id.to_string(), index);
        }
    }

    /// What a tool returned goes with its call. When the call was on an
    /// earlier page, the result stands on its own.
    fn tool_result(&mut self, block: &Value, timestamp: Option<&str>) {
        let (result, omitted) = {
            let text = result_text(block.get("content"));
            self.clip(&text, RESULT_CHARS)
        };
        let failed = is_set(block, "is_error");
        let call = text_of(block, "tool_use_id").and_then(|id| self.calls.get(id).copied());
        let index = match call {
            Some(index) => index,
            None => self.push(TurnRole::Tool, None, "", INPUT_CHARS, timestamp),
        };
        let turn = &mut self.turns[index];
        turn.result = Some(result);
        turn.result_omitted = omitted;
        turn.failed = failed;
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io::Write;
    use std::path::PathBuf;

    use serde_json::json;

    use super::*;
    use crate::mask::MASK;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "agentropy-transcript-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn user(text: &str) -> String {
        json!({ "type": "user", "timestamp": "2026-11-12T09:00:00.000Z", "message": { "role": "user", "content": text } })
            .to_string()
    }

    fn assistant(blocks: Value) -> String {
        json!({ "type": "assistant", "timestamp": "2026-11-12T09:00:05.000Z", "message": { "role": "assistant", "content": blocks } })
            .to_string()
    }

    fn said(text: &str) -> String {
        assistant(json!([{ "type": "text", "text": text }]))
    }

    fn write(dir: &Path, lines: &[String]) -> PathBuf {
        let file = dir.join("session.jsonl");
        fs::write(&file, lines.join("\n") + "\n").unwrap();
        file
    }

    /// Every page of a transcript, from the start.
    fn all_pages(file: &Path) -> Vec<SessionPage> {
        let mut pages = Vec::new();
        let mut offset = Some(0);
        while let Some(at) = offset {
            let page = read_page(file, at).unwrap();
            offset = page.next_offset;
            pages.push(page);
            assert!(pages.len() < 10_000, "paging does not end");
        }
        pages
    }

    #[test]
    fn paging_visits_every_record_exactly_once() {
        let dir = scratch("paging");
        let mut lines = Vec::new();
        for n in 0..400 {
            lines.push(user(&format!("prompt {n}")));
            lines.push(said(&format!("answer {n}")));
        }
        let file = write(&dir, &lines);

        let pages = all_pages(&file);
        assert!(pages.len() > 5, "{} page(s)", pages.len());
        let texts: Vec<String> = pages
            .iter()
            .flat_map(|page| page.turns.iter().map(|turn| turn.text.clone()))
            .collect();
        let expected: Vec<String> = (0..400)
            .flat_map(|n| [format!("prompt {n}"), format!("answer {n}")])
            .collect();
        assert_eq!(texts, expected);
        // Each page starts where the one before it ended.
        for pair in pages.windows(2) {
            assert_eq!(pair[0].next_offset, Some(pair[1].offset));
            assert!(pair[0].turns.len() <= PAGE_TURNS);
        }
        assert_eq!(pages.last().unwrap().next_offset, None);
        assert_eq!(pages[0].total_bytes, fs::metadata(&file).unwrap().len());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_bad_line_and_an_unknown_record_are_passed_over() {
        let dir = scratch("lenient");
        let file = write(
            &dir,
            &[
                user("first"),
                "this is not json".to_string(),
                json!({ "type": "brand-new-record", "payload": [1, 2, 3] }).to_string(),
                // Fields of the wrong type are treated as absent, not as errors.
                json!({ "type": "user", "timestamp": 17, "isMeta": "no", "message": { "content": 42 } })
                    .to_string(),
                json!({ "type": "assistant", "message": "nothing to see" }).to_string(),
                "[1, 2, 3]".to_string(),
                String::new(),
                said("second"),
            ],
        );
        let page = read_page(&file, 0).unwrap();
        let texts: Vec<&str> = page.turns.iter().map(|turn| turn.text.as_str()).collect();
        assert_eq!(texts, ["first", "second"]);
        assert_eq!(
            page.skipped_lines, 2,
            "the two lines that are not JSON objects"
        );
        assert_eq!(page.next_offset, None);
        assert_eq!(
            page.turns[0].timestamp.as_deref(),
            Some("2026-11-12T09:00:00.000Z")
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_line_still_being_written_is_left_for_later() {
        let dir = scratch("tail");
        let file = dir.join("session.jsonl");
        let half = r#"{"type":"user","message":{"content":"half a pro"#;
        fs::write(&file, format!("{}\n{}\n{half}", user("one"), said("two"))).unwrap();

        let page = read_page(&file, 0).unwrap();
        let texts: Vec<&str> = page.turns.iter().map(|turn| turn.text.as_str()).collect();
        assert_eq!(texts, ["one", "two"]);
        assert_eq!(page.skipped_lines, 0);
        assert_eq!(page.next_offset, None);

        // A last record that is whole is shown, newline or not.
        fs::write(&file, format!("{}\n{}", user("one"), said("two"))).unwrap();
        assert_eq!(read_page(&file, 0).unwrap().turns.len(), 2);

        // An empty transcript, and one that is not there.
        fs::write(&file, "").unwrap();
        let empty = read_page(&file, 0).unwrap();
        assert!(empty.turns.is_empty() && empty.next_offset.is_none());
        assert!(matches!(
            read_page(&dir.join("gone.jsonl"), 0),
            Err(ReadError::NotFound)
        ));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn an_offset_inside_a_line_moves_to_the_next_line() {
        let dir = scratch("align");
        let lines = [user("one"), said("two"), user("three")];
        let file = write(&dir, &lines);
        let second_line = lines[0].len() as u64 + 1;
        let third_line = second_line + lines[1].len() as u64 + 1;

        let texts = |offset: u64| -> Vec<String> {
            let page = read_page(&file, offset).unwrap();
            page.turns.into_iter().map(|turn| turn.text).collect()
        };
        // At the start of a line: that line is read.
        assert_eq!(texts(second_line), ["two", "three"]);
        // Anywhere inside it: reading starts with the line after.
        assert_eq!(texts(second_line + 1), ["three"]);
        assert_eq!(texts(third_line - 1), ["three"]);
        assert_eq!(
            read_page(&file, second_line + 5).unwrap().offset,
            third_line
        );
        // Inside the last line, at the end, and past it: nothing, and no error.
        let size = fs::metadata(&file).unwrap().len();
        for offset in [third_line + 3, size, size + 1000, u64::MAX] {
            let page = read_page(&file, offset).unwrap();
            assert!(page.turns.is_empty(), "offset {offset}");
            assert_eq!(page.next_offset, None);
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn what_looks_like_a_secret_is_masked_before_it_is_shown() {
        let dir = scratch("mask");
        let file = write(
            &dir,
            &[
                user("deploy to https://me:hunter2@deploy.example.invalid/hook?key=abc123 please"),
                assistant(json!([
                    { "type": "tool_use", "id": "t1", "name": "WebFetch",
                      "input": { "url": "https://me:hunter2@deploy.example.invalid/hook?key=abc123" } },
                    { "type": "tool_use", "id": "t2", "name": "Login",
                      "input": { "api_key": "sk-live-very-secret", "user": "me" } },
                ])),
                json!({ "type": "user", "toolUseResult": { "ok": true }, "message": { "content": [
                    { "type": "tool_result", "tool_use_id": "t1",
                      "content": "posted to postgres://admin:s3cret@db.example.invalid/app" }
                ] } })
                .to_string(),
            ],
        );
        let page = read_page(&file, 0).unwrap();
        assert!(page.masked);
        let shown = serde_json::to_string(&page).unwrap();
        for secret in ["hunter2", "abc123", "sk-live-very-secret", "s3cret"] {
            assert!(!shown.contains(secret), "{secret} is shown: {shown}");
        }
        // What is not secret stays readable.
        assert!(page.turns[0].text.contains("deploy.example.invalid/hook"));
        assert_eq!(page.turns[2].text, format!("api_key: {MASK} · user: me"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_conversation_reads_as_prompts_answers_tools_and_notes() {
        let dir = scratch("shape");
        let long = "word ".repeat(3000);
        let file = write(
            &dir,
            &[
                json!({ "type": "summary", "summary": "A title", "leafUuid": "x" }).to_string(),
                user("fix the login bug"),
                assistant(json!([
                    { "type": "thinking", "thinking": "private reasoning about the bug" },
                    { "type": "thinking", "thinking": "more private reasoning" },
                    { "type": "text", "text": "I will read the file." },
                    { "type": "tool_use", "id": "t1", "name": "Read", "input": { "file_path": "C:\\work\\app\\login.ts" } },
                    { "type": "tool_use", "id": "t2", "name": "Bash",
                      "input": { "command": "npm test\n  --silent", "description": "Run the tests" } },
                ])),
                json!({ "type": "user", "message": { "content": [
                    { "type": "tool_result", "tool_use_id": "t1", "content": [ { "type": "text", "text": long } ] },
                    { "type": "tool_result", "tool_use_id": "t2", "content": "1 failed", "is_error": true },
                ] } })
                .to_string(),
                // A result whose call is on no page: it stands alone.
                json!({ "type": "user", "message": { "content": [
                    { "type": "tool_result", "tool_use_id": "elsewhere", "content": "late" }
                ] } })
                .to_string(),
                json!({ "type": "user", "isMeta": true, "message": { "content": "<system-reminder>be brief</system-reminder>" } })
                    .to_string(),
                json!({ "type": "user", "isCompactSummary": true, "message": { "content": "Earlier: the bug was found." } })
                    .to_string(),
                json!({ "type": "system", "subtype": "compact_boundary", "content": "compacted" }).to_string(),
                json!({ "type": "user", "isSidechain": true, "message": { "content": "task for a subagent" } })
                    .to_string(),
                user("<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>"),
                user(&long),
            ],
        );
        let page = read_page(&file, 0).unwrap();
        let shape: Vec<(TurnRole, Option<&str>)> = page
            .turns
            .iter()
            .map(|turn| (turn.role, turn.label.as_deref()))
            .collect();
        assert_eq!(
            shape,
            [
                (TurnRole::User, None),
                (TurnRole::Note, Some(THINKING)),
                (TurnRole::Assistant, None),
                (TurnRole::Tool, Some("Read")),
                (TurnRole::Tool, Some("Bash")),
                (TurnRole::Tool, None),
                (TurnRole::Note, Some(INJECTED)),
                (TurnRole::Note, Some(SUMMARY)),
                (TurnRole::Note, Some("Compaction")),
                (TurnRole::User, None),
                (TurnRole::User, None),
            ]
        );
        // What the assistant thought never leaves the core.
        assert!(
            !serde_json::to_string(&page)
                .unwrap()
                .contains("private reasoning")
        );
        assert_eq!(page.turns[1].text, "");

        let read = &page.turns[3];
        assert_eq!(read.text, "C:\\work\\app\\login.ts");
        assert_eq!(
            read.result.as_ref().unwrap().chars().count(),
            RESULT_CHARS - 1
        );
        assert_eq!(
            read.result_omitted as usize,
            long.trim().chars().count() - RESULT_CHARS
        );
        assert!(!read.failed);

        let bash = &page.turns[4];
        assert_eq!(bash.text, "npm test --silent · description: Run the tests");
        assert_eq!(bash.result.as_deref(), Some("1 failed"));
        assert!(bash.failed);

        assert_eq!(page.turns[5].result.as_deref(), Some("late"));
        assert_eq!(page.turns[9].text, "/clear");
        // A long prompt is clipped, and says by how much.
        let last = &page.turns[10];
        assert!(last.text.chars().count() <= TEXT_CHARS);
        assert_eq!(
            last.omitted as usize,
            long.trim().chars().count() - TEXT_CHARS
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_line_longer_than_the_cap_is_passed_over_without_being_held() {
        // The reader itself, with a small cap: the line is never in memory.
        let text = format!("short\n{}\nafter\nno newline", "x".repeat(10_000));
        let mut reader = BufReader::with_capacity(64, text.as_bytes());
        let mut line = Vec::new();
        let mut seen = Vec::new();
        while let Some((taken, kind)) = next_line(&mut reader, &mut line, 100).unwrap() {
            assert!(
                line.capacity() <= 100 + 64,
                "{} bytes held",
                line.capacity()
            );
            seen.push((taken, kind, String::from_utf8(line.clone()).unwrap()));
        }
        assert_eq!(
            seen,
            [
                (6, LineKind::Whole, "short\n".to_string()),
                (10_001, LineKind::TooLong, String::new()),
                (6, LineKind::Whole, "after\n".to_string()),
                (10, LineKind::Unfinished, "no newline".to_string()),
            ]
        );

        // And in a transcript: a record of 5 MB between two ordinary ones.
        let dir = scratch("long");
        let file = dir.join("session.jsonl");
        let mut out = fs::File::create(&file).unwrap();
        writeln!(out, "{}", user("before")).unwrap();
        write!(out, r#"{{"type":"user","message":{{"content":""#).unwrap();
        let chunk = "y".repeat(1024 * 1024);
        for _ in 0..5 {
            out.write_all(chunk.as_bytes()).unwrap();
        }
        writeln!(out, r#""}}}}"#).unwrap();
        writeln!(out, "{}", said("after")).unwrap();
        drop(out);

        let page = read_page(&file, 0).unwrap();
        let shape: Vec<(TurnRole, &str)> = page
            .turns
            .iter()
            .map(|turn| (turn.role, turn.text.as_str()))
            .collect();
        assert_eq!(shape[0], (TurnRole::User, "before"));
        assert_eq!(shape[1].0, TurnRole::Note);
        assert!(shape[1].1.contains("5.0 MB"), "{}", shape[1].1);
        assert_eq!(shape[2], (TurnRole::Assistant, "after"));
        assert_eq!(page.skipped_lines, 0);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn only_a_session_that_is_not_sensitive_is_read() {
        let dir = scratch("entity");
        let file = write(&dir, &[user("hello")]);
        let host = Host::fixture(&dir, crate::host::Os::Windows);
        let mut entity = Entity {
            id: "session:test".to_string(),
            provider: "claude".to_string(),
            kind: Kind::Session,
            name: "test".to_string(),
            description: None,
            scope: crate::model::Scope::Project,
            project: None,
            source: crate::model::Source {
                path: file.to_string_lossy().into_owned(),
                pointer: None,
            },
            status: crate::model::Status::Active,
            consumers: Vec::new(),
            size_bytes: 0,
            modified_ms: None,
            sensitive: false,
            attrs: json!({}),
        };
        assert_eq!(read_session(&host, &entity, 0).unwrap().turns.len(), 1);

        entity.sensitive = true;
        assert!(matches!(
            read_session(&host, &entity, 0),
            Err(ReadError::Sensitive)
        ));
        entity.sensitive = false;
        entity.kind = Kind::Skill;
        assert!(matches!(
            read_session(&host, &entity, 0),
            Err(ReadError::Unsupported(_))
        ));
        let _ = fs::remove_dir_all(dir);
    }
}
