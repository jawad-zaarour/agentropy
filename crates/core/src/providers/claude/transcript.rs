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
//! A conversation can be read from either end:
//!
//! - [`read_page`] reads forward from an offset, and stops when the page holds
//!   enough to read;
//! - [`read_page_before`] reads the page that ends at an offset, or at the end
//!   of the transcript. Such a page starts where a prompt starts, so it holds
//!   whole answers: a prompt, the work that followed and how long it took.
//!   Only an answer too large for one page is cut, and then at a place where
//!   no tool is parted from what it returned.
//!
//! Every entry carries the time of its record, a tool also the time its
//! result came back, and the last entry of a response what the response used.
//! That is what a timeline of the session is drawn from.
//!
//! Everything that leaves this module is masked first: what a tool was given
//! goes through [`mask_json`], and all text through [`mask_url`]. A secret
//! pasted into the conversation as plain words is not recognisable, and is
//! shown as it was written.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use serde::Deserialize;
use serde_json::Value;

use super::sessions::{LenientBool, LenientString, Present};
use crate::host::{Host, ReadError};
use crate::mask::{mask_json, mask_url};
use crate::model::{Entity, Kind, SessionPage, SessionTurn, TurnRole, TurnTokens};

/// The longest line that is read. A longer one is passed over with a note.
const MAX_LINE: usize = 4 * 1024 * 1024;
/// A page ends after this many entries,
const PAGE_TURNS: usize = 60;
/// or this much shown text,
const PAGE_TEXT: usize = 96 * 1024;
/// or this much of the file, whichever comes first. The last bound keeps a
/// page quick where the transcript holds nothing to show for a long stretch.
const PAGE_SCAN: u64 = 16 * 1024 * 1024;
/// A page read from the end holds whole answers, so one long answer makes a
/// long page. Past this many records the answer is cut.
const BACK_MAX_RECORDS: usize = 1500;
/// How much of the file is read at once while looking for line starts.
const BLOCK: u64 = 256 * 1024;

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
const TASK_NOTICE: &str = "Background task";
const SENT_NOTICE: &str = "Sent by Claude Code";

/// One page of a session's conversation, starting at `offset` bytes into its
/// transcript. The window passes an item of the last scan and a number; the
/// path comes from the item.
pub fn read_session(host: &Host, entity: &Entity, offset: u64) -> Result<SessionPage, ReadError> {
    read_page(transcript_of(host, entity)?, offset)
}

/// The page of a session's conversation that ends at `before` bytes into its
/// transcript, or at its end: the newest part first. The page's `offset` is
/// where it starts, and so where the page before it ends.
pub fn read_session_before(
    host: &Host,
    entity: &Entity,
    before: Option<u64>,
) -> Result<SessionPage, ReadError> {
    read_page_before(transcript_of(host, entity)?, before)
}

/// The transcript of a session that may be read.
fn transcript_of<'a>(host: &Host, entity: &'a Entity) -> Result<&'a Path, ReadError> {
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
    Ok(path)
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
    read_from(path, offset, Until::Full)
}

/// Read the page of the transcript at `path` that ends at `before`, or at the
/// end of the file.
///
/// The page ends on a whole line: an offset inside a line moves back to the
/// start of that line, so any number is safe to pass. It starts where a
/// prompt starts whenever one is in reach. Following each page's `offset`
/// from the end visits every line exactly once, the newest first.
pub fn read_page_before(path: &Path, before: Option<u64>) -> Result<SessionPage, ReadError> {
    let (start, end) = {
        let mut file = File::open(path).map_err(read_error)?;
        let total = file.metadata().map(|meta| meta.len()).unwrap_or(0);
        let mut lines = LineFinder::default();
        let end = lines
            .page_end(&mut file, before, total)
            .map_err(read_error)?;
        let start = lines.page_start(&mut file, end).map_err(read_error)?;
        (start, end)
    };
    read_from(path, start, Until::Offset(end))
}

/// Where the reading of a page stops.
#[derive(Clone, Copy)]
enum Until {
    /// When the page holds enough to read.
    Full,
    /// At this offset, the start of a line.
    Offset(u64),
}

fn read_from(path: &Path, offset: u64, until: Until) -> Result<SessionPage, ReadError> {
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
        let enough = match until {
            Until::Full => page.is_full() || position - start >= PAGE_SCAN,
            Until::Offset(end) => position >= end,
        };
        if enough {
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

/// Finds where lines start, going backwards through a file. It keeps the
/// block it read last, so that a run of short lines costs one read.
#[derive(Default)]
struct LineFinder {
    /// The bytes of the file from `at` on.
    block: Vec<u8>,
    at: u64,
}

impl LineFinder {
    /// The place of the last newline before `position`, if there is one.
    fn newline_before(&mut self, file: &mut File, position: u64) -> io::Result<Option<u64>> {
        let mut position = position;
        while position > 0 {
            let held = self.at < position && position <= self.at + self.block.len() as u64;
            if !held {
                let from = position.saturating_sub(BLOCK);
                self.block.resize((position - from) as usize, 0);
                file.seek(SeekFrom::Start(from))?;
                file.read_exact(&mut self.block)?;
                self.at = from;
            }
            let upto = (position - self.at) as usize;
            if let Some(found) = self.block[..upto].iter().rposition(|byte| *byte == b'\n') {
                return Ok(Some(self.at + found as u64));
            }
            position = self.at;
        }
        Ok(None)
    }

    /// The bytes from `start` to `end`, when the block read last holds them.
    fn held(&self, start: u64, end: u64) -> Option<&[u8]> {
        let inside = start >= self.at && end <= self.at + self.block.len() as u64;
        inside.then(|| &self.block[(start - self.at) as usize..(end - self.at) as usize])
    }

    /// Where a page that should end at `before` does end: at the start of a
    /// line, or at the end of the file.
    fn page_end(&mut self, file: &mut File, before: Option<u64>, total: u64) -> io::Result<u64> {
        let end = before.unwrap_or(total).min(total);
        if end == 0 || end == total {
            return Ok(end);
        }
        // Inside a line: the page ends where that line starts.
        Ok(self.newline_before(file, end)?.map_or(0, |at| at + 1))
    }

    /// Where the page that ends at `end` starts.
    ///
    /// Lines are taken from the end until the page holds enough records, and
    /// then on to the prompt that opens the answer they belong to. When the
    /// next answer back does not fit, the page starts at the last prompt
    /// found and that answer is left for the page before. An answer that does
    /// not fit a page of its own is cut where the assistant starts a response
    /// after something came back, so no tool on the page is without its result.
    fn page_start(&mut self, file: &mut File, end: u64) -> io::Result<u64> {
        let mut line: Vec<u8> = Vec::new();
        let mut cursor = end;
        let mut records = 0usize;
        // The start of the line after the one looked at, when the assistant wrote it.
        let mut after: Option<u64> = None;
        // The earliest prompt found: from there the page holds whole answers.
        let mut whole: Option<u64> = None;
        // The earliest place found where an answer can be cut.
        let mut inside: Option<u64> = None;
        while cursor > 0 {
            let start = self
                .newline_before(file, cursor - 1)?
                .map_or(0, |at| at + 1);
            let length = cursor - start;
            let what = if length > MAX_LINE as u64 {
                LineIs::Other
            } else if let Some(bytes) = self.held(start, cursor) {
                glance(bytes)
            } else {
                line.resize(length as usize, 0);
                file.seek(SeekFrom::Start(start))?;
                file.read_exact(&mut line)?;
                glance(&line)
            };
            cursor = start;
            match what {
                LineIs::Prompt => {
                    records += 1;
                    if records >= PAGE_TURNS {
                        return Ok(start);
                    }
                    whole = Some(start);
                    after = None;
                }
                LineIs::Assistant => {
                    records += 1;
                    after = Some(start);
                }
                LineIs::Returned => {
                    records += 1;
                    if let Some(response) = after.take() {
                        inside = Some(response);
                    }
                }
                LineIs::Other => {}
            }
            if end - cursor >= PAGE_SCAN || records >= BACK_MAX_RECORDS {
                return Ok(whole.or(inside).unwrap_or(cursor));
            }
        }
        Ok(0)
    }
}

/// What a line of a transcript is, for finding where a page starts.
#[derive(Debug, PartialEq, Eq)]
enum LineIs {
    /// It opens an answer: a prompt, or a notice the assistant works on.
    Prompt,
    /// The assistant wrote it.
    Assistant,
    /// Something that came back to the assistant: what a tool returned, a note.
    Returned,
    /// Not part of the conversation.
    Other,
}

/// The few fields that say what a line is. The rest of the line is passed
/// over without being kept.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Glance {
    #[serde(rename = "type")]
    kind: LenientString,
    #[serde(rename = "isSidechain")]
    is_sidechain: LenientBool,
    #[serde(rename = "toolUseResult")]
    tool_use_result: Present,
    #[serde(rename = "sourceToolAssistantUUID")]
    source_tool_assistant_uuid: LenientString,
}

fn glance(line: &[u8]) -> LineIs {
    let Ok(seen) = serde_json::from_slice::<Glance>(line.trim_ascii()) else {
        return LineIs::Other;
    };
    if seen.is_sidechain.0 == Some(true) {
        return LineIs::Other;
    }
    match seen.kind.0.as_deref() {
        Some("assistant") => LineIs::Assistant,
        Some("user") if seen.tool_use_result.0 || seen.source_tool_assistant_uuid.0.is_some() => {
            LineIs::Returned
        }
        // Whether it opens an answer is what the reader itself makes of it.
        Some("user") => match parse(line) {
            Parsed::Record(record) if opens_answer(&record) => LineIs::Prompt,
            _ => LineIs::Returned,
        },
        _ => LineIs::Other,
    }
}

/// True when the record is shown as a prompt or as a notice.
fn opens_answer(record: &Value) -> bool {
    let mut probe = PageBuilder::default();
    probe.absorb(record);
    probe
        .turns
        .iter()
        .any(|turn| matches!(turn.role, TurnRole::User | TurnRole::Notice))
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
        "notebook_path",
        "pattern",
        "query",
        "url",
        "path",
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
    /// The responses of the model on this page, by id: the entry that says
    /// what the response used.
    responses: HashMap<String, usize>,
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
            ended: None,
            duration_ms: None,
            tokens: None,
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
            // Claude Code writes down how long the work on a prompt took.
            Some("system") if !sidechain && text_of(record, "subtype") == Some("turn_duration") => {
                let index = self.push(TurnRole::Done, None, "", NOTE_CHARS, timestamp);
                self.turns[index].duration_ms = record.get("durationMs").and_then(Value::as_u64);
            }
            _ => {}
        }
    }

    fn user(&mut self, record: &Value, timestamp: Option<&str>) {
        let meta = is_set(record, "isMeta");
        let summary = is_set(record, "isCompactSummary");
        // Who the record comes from, where Claude Code says so.
        let sender = record.pointer("/origin/kind").and_then(Value::as_str);
        match record.pointer("/message/content") {
            Some(Value::String(text)) => self.typed(text, meta, summary, sender, timestamp),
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
                self.typed(&typed, meta, summary, sender, timestamp);
            }
            _ => {}
        }
    }

    /// Text in a `user` record. Most of the time the user typed it; sometimes
    /// Claude Code put it there, and then it is shown as a note, or as a
    /// notice when the assistant goes to work on it.
    fn typed(
        &mut self,
        text: &str,
        meta: bool,
        summary: bool,
        sender: Option<&str>,
        timestamp: Option<&str>,
    ) {
        let text = text.trim();
        if text.is_empty() {
            return;
        }
        let of_a_task =
            sender == Some("task-notification") || text.starts_with("<task-notification>");
        if summary {
            self.note(SUMMARY, text, timestamp);
        } else if meta || text.starts_with("<system-reminder>") {
            self.note(INJECTED, text, timestamp);
        } else if of_a_task || sender.is_some_and(|kind| kind != "human") {
            // Nobody typed this: a background task finished, or another part
            // of Claude Code spoke in the user's place.
            let label = if of_a_task { TASK_NOTICE } else { SENT_NOTICE };
            let said = between(text, "<summary>", "</summary>")
                .filter(|summary| !summary.is_empty())
                .unwrap_or(text);
            self.push(TurnRole::Notice, Some(label), said, NOTE_CHARS, timestamp);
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
        // An error of the model's service is written down as an answer.
        let failed = is_set(record, "isApiErrorMessage");
        let content = record.pointer("/message/content");
        let Some(blocks) = content.and_then(Value::as_array) else {
            if let Some(text) = content.and_then(Value::as_str)
                && let Some(index) = self.said(text, failed, timestamp)
            {
                self.used(record, index);
            }
            return;
        };
        // The entry this record ends with: what the response used goes there.
        let mut last: Option<usize> = None;
        let mut thought_for = record.get("thinkingDurationMs").and_then(Value::as_u64);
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
                    self.said(&std::mem::take(&mut text), failed, timestamp);
                    last = Some(self.thinking(thought_for.take(), timestamp));
                }
                Some("tool_use" | "server_tool_use" | "mcp_tool_use") => {
                    self.said(&std::mem::take(&mut text), failed, timestamp);
                    last = Some(self.tool_call(block, timestamp));
                }
                _ => {}
            }
        }
        last = self.said(&text, failed, timestamp).or(last);
        if let Some(index) = last {
            self.used(record, index);
        }
    }

    /// Text the assistant wrote. Gives the entry, when there is something to show.
    fn said(&mut self, text: &str, failed: bool, timestamp: Option<&str>) -> Option<usize> {
        if text.trim().is_empty() {
            return None;
        }
        let index = self.push(TurnRole::Assistant, None, text, TEXT_CHARS, timestamp);
        self.turns[index].failed = failed;
        Some(index)
    }

    /// What the assistant thought is not shown, only that it did. Several
    /// thoughts in a row are one mark, which ends when the last of them does.
    fn thinking(&mut self, lasted: Option<u64>, timestamp: Option<&str>) -> usize {
        let repeated = self.turns.last().is_some_and(|turn| {
            turn.role == TurnRole::Note && turn.label.as_deref() == Some(THINKING)
        });
        if !repeated {
            self.note(THINKING, "", timestamp);
        }
        let index = self.turns.len() - 1;
        let mark = &mut self.turns[index];
        if repeated && timestamp.is_some() {
            mark.timestamp = timestamp.map(str::to_string);
        }
        if let Some(lasted) = lasted {
            mark.duration_ms = Some(mark.duration_ms.unwrap_or(0).saturating_add(lasted));
        }
        index
    }

    /// What a response of the model used goes on the last entry it made. The
    /// transcript repeats the numbers on every part of a response, so they
    /// are taken away from the part that had them before.
    fn used(&mut self, record: &Value, index: usize) {
        let Some(usage) = record
            .pointer("/message/usage")
            .filter(|usage| usage.is_object())
        else {
            return;
        };
        let count = |key: &str| {
            let tokens = usage.get(key).and_then(Value::as_u64).unwrap_or(0);
            u32::try_from(tokens).unwrap_or(u32::MAX)
        };
        let tokens = TurnTokens {
            input: count("input_tokens"),
            output: count("output_tokens"),
            cache_read: count("cache_read_input_tokens"),
            cache_write: count("cache_creation_input_tokens"),
        };
        if tokens == TurnTokens::default() {
            return;
        }
        let response = record.pointer("/message/id").and_then(Value::as_str);
        let earlier = response.and_then(|id| self.responses.insert(id.to_string(), index));
        match earlier {
            // The same entry again, for the same response: the newer numbers.
            Some(entry) if entry == index => {}
            Some(entry) => self.turns[entry].tokens = None,
            None => {}
        }
        let entry = &mut self.turns[index];
        entry.tokens = match entry.tokens {
            // Two responses ended on one entry: thoughts that became one mark.
            Some(held) if earlier != Some(index) => Some(TurnTokens {
                input: held.input.saturating_add(tokens.input),
                output: held.output.saturating_add(tokens.output),
                cache_read: held.cache_read.saturating_add(tokens.cache_read),
                cache_write: held.cache_write.saturating_add(tokens.cache_write),
            }),
            _ => Some(tokens),
        };
    }

    fn tool_call(&mut self, block: &Value, timestamp: Option<&str>) -> usize {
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
        index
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
        turn.ended = timestamp.map(str::to_string);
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
        // What is searched for comes before where.
        let search = json!({ "path": "src", "pattern": "sort\\(", "output_mode": "content" });
        assert_eq!(summarise(&search), "sort\\( · path: src");
        assert_eq!(
            summarise(&json!({ "path": "C:\\work\\app" })),
            "C:\\work\\app"
        );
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
        // Read from the end, the long record is passed over in the same way.
        assert_eq!(read_page_before(&file, None).unwrap().turns, page.turns);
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
        assert_eq!(
            read_session_before(&host, &entity, None)
                .unwrap()
                .turns
                .len(),
            1
        );

        entity.sensitive = true;
        assert!(matches!(
            read_session(&host, &entity, 0),
            Err(ReadError::Sensitive)
        ));
        assert!(matches!(
            read_session_before(&host, &entity, None),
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

    /// A record written `second` seconds past nine.
    fn at(second: u32, mut record: Value) -> String {
        record["timestamp"] = json!(format!(
            "2026-11-12T09:{:02}:{:02}.000Z",
            second / 60,
            second % 60
        ));
        record.to_string()
    }

    fn prompt(text: &str) -> Value {
        json!({ "type": "user", "origin": { "kind": "human" }, "message": { "role": "user", "content": text } })
    }

    /// One part of a response of the model. Every part repeats what the response used.
    fn part(response: &str, block: Value, output: u32) -> Value {
        json!({ "type": "assistant", "message": { "id": response, "role": "assistant", "content": [block],
            "usage": { "input_tokens": 2, "output_tokens": output, "cache_read_input_tokens": 1000, "cache_creation_input_tokens": 50 } } })
    }

    fn call(id: &str, name: &str) -> Value {
        json!({ "type": "tool_use", "id": id, "name": name, "input": { "file_path": format!("C:\\work\\{id}.ts") } })
    }

    fn returned(id: &str, text: &str) -> Value {
        json!({ "type": "user", "toolUseResult": { "ok": true }, "message": { "content": [
            { "type": "tool_result", "tool_use_id": id, "content": text }
        ] } })
    }

    fn finished(ms: u64) -> Value {
        json!({ "type": "system", "subtype": "turn_duration", "durationMs": ms })
    }

    /// Every page of a transcript, from its end: the newest page first.
    fn all_pages_back(file: &Path) -> Vec<SessionPage> {
        let mut pages = Vec::new();
        let mut before = None;
        loop {
            let page = read_page_before(file, before).unwrap();
            let start = page.offset;
            pages.push(page);
            if start == 0 {
                break;
            }
            assert!(before.is_none_or(|end| start < end), "paging does not move");
            before = Some(start);
        }
        pages
    }

    /// The pages put together again, oldest entry first.
    fn in_order(pages: &[SessionPage]) -> Vec<SessionTurn> {
        pages
            .iter()
            .rev()
            .flat_map(|page| page.turns.iter().cloned())
            .collect()
    }

    /// The whole transcript as one page.
    fn whole(file: &Path) -> SessionPage {
        let size = fs::metadata(file).unwrap().len();
        read_from(file, 0, Until::Offset(size)).unwrap()
    }

    fn opens(turn: &SessionTurn) -> bool {
        matches!(turn.role, TurnRole::User | TurnRole::Notice)
    }

    #[test]
    fn read_from_the_end_a_page_holds_whole_answers() {
        let dir = scratch("back");
        let mut lines = Vec::new();
        for n in 0..40u32 {
            let second = n * 60;
            lines.push(at(second, prompt(&format!("prompt {n}"))));
            lines.push(at(
                second + 5,
                part(
                    &format!("r{n}a"),
                    json!({ "type": "thinking", "thinking": "private" }),
                    100,
                ),
            ));
            lines.push(at(
                second + 6,
                part(&format!("r{n}a"), call(&format!("t{n}"), "Read"), 100),
            ));
            lines.push(at(second + 9, returned(&format!("t{n}"), "content")));
            lines.push(at(
                second + 20,
                part(
                    &format!("r{n}b"),
                    json!({ "type": "text", "text": format!("answer {n}") }),
                    300,
                ),
            ));
            lines.push(at(second + 20, finished(20_000)));
        }
        let file = write(&dir, &lines);

        let pages = all_pages_back(&file);
        assert!(pages.len() > 2, "{} page(s)", pages.len());
        // The first page read is the end of the conversation.
        assert_eq!(pages[0].next_offset, None);
        assert_eq!(pages[0].turns.last().unwrap().role, TurnRole::Done);
        assert_eq!(
            pages[0]
                .turns
                .iter()
                .rfind(|turn| opens(turn))
                .unwrap()
                .text,
            "prompt 39"
        );
        for page in &pages {
            // A page starts with a prompt and ends when an answer does.
            assert!(
                opens(&page.turns[0]),
                "starts with {:?}",
                page.turns[0].role
            );
            assert_eq!(page.turns.last().unwrap().role, TurnRole::Done);
            for tool in page.turns.iter().filter(|turn| turn.role == TurnRole::Tool) {
                assert_eq!(tool.label.as_deref(), Some("Read"));
                assert_eq!(tool.result.as_deref(), Some("content"));
            }
        }
        // Each page ends where the one read before it starts.
        for pair in pages.windows(2) {
            assert_eq!(pair[1].next_offset, Some(pair[0].offset));
        }
        assert_eq!(pages.last().unwrap().offset, 0);
        // Put together, the pages are the conversation: nothing twice, nothing missing.
        assert_eq!(in_order(&pages), whole(&file).turns);
        let prompts: Vec<String> = in_order(&pages)
            .into_iter()
            .filter(opens)
            .map(|turn| turn.text)
            .collect();
        let expected: Vec<String> = (0..40).map(|n| format!("prompt {n}")).collect();
        assert_eq!(prompts, expected);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn an_answer_too_long_for_a_page_is_cut_where_no_tool_loses_its_result() {
        let dir = scratch("cut");
        let mut lines = vec![at(0, prompt("do a lot"))];
        let rounds = 900u32;
        for n in 0..rounds {
            // Two tools called in one response; their results come back after both calls.
            let response = format!("r{n}");
            lines.push(at(1, part(&response, call(&format!("a{n}"), "Read"), 50)));
            lines.push(at(1, part(&response, call(&format!("b{n}"), "Grep"), 50)));
            lines.push(at(2, returned(&format!("a{n}"), "first")));
            lines.push(at(2, returned(&format!("b{n}"), "second")));
        }
        lines.push(at(
            3,
            part("last", json!({ "type": "text", "text": "all done" }), 20),
        ));
        lines.push(at(3, finished(3_000)));
        let file = write(&dir, &lines);

        let pages = all_pages_back(&file);
        assert!(pages.len() >= 3, "{} page(s)", pages.len());
        for (index, page) in pages.iter().enumerate() {
            let oldest = index == pages.len() - 1;
            // Only the oldest page has the prompt; the others start where a response does.
            assert_eq!(opens(&page.turns[0]), oldest);
            if !oldest {
                assert_eq!(page.turns[0].label.as_deref(), Some("Read"));
            }
            for tool in page.turns.iter().filter(|turn| turn.role == TurnRole::Tool) {
                assert!(
                    tool.label.is_some(),
                    "a result without its call on page {index}"
                );
                assert!(
                    tool.result.is_some(),
                    "a call without its result on page {index}"
                );
            }
            assert!(
                page.turns.len() <= BACK_MAX_RECORDS + 4,
                "{} entries",
                page.turns.len()
            );
        }
        let all = in_order(&pages);
        assert_eq!(all, whole(&file).turns);
        let tools = all
            .iter()
            .filter(|turn| turn.role == TurnRole::Tool)
            .count();
        assert_eq!(tools, 2 * rounds as usize);
        // A response is counted once, however many parts and pages it has.
        let written: u64 = all
            .iter()
            .filter_map(|turn| turn.tokens)
            .map(|tokens| u64::from(tokens.output))
            .sum();
        assert_eq!(written, u64::from(rounds) * 50 + 20);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn short_answers_after_a_long_one_are_a_page_of_their_own() {
        let dir = scratch("after-long");
        let mut lines = vec![at(0, prompt("do a lot"))];
        for n in 0..1000u32 {
            lines.push(at(
                1,
                part(&format!("r{n}"), call(&format!("t{n}"), "Read"), 50),
            ));
            lines.push(at(2, returned(&format!("t{n}"), "content")));
        }
        lines.push(at(3, finished(3_000)));
        for n in 0..3u32 {
            lines.push(at(10 + n, prompt(&format!("short {n}"))));
            lines.push(at(
                11 + n,
                part(
                    &format!("s{n}"),
                    json!({ "type": "text", "text": format!("answer {n}") }),
                    20,
                ),
            ));
            lines.push(at(11 + n, finished(1_000)));
        }
        let file = write(&dir, &lines);

        let pages = all_pages_back(&file);
        // The newest page is the three short answers, whole: the long one is not cut to fill it.
        let newest: Vec<&str> = pages[0]
            .turns
            .iter()
            .filter(|turn| opens(turn))
            .map(|turn| turn.text.as_str())
            .collect();
        assert_eq!(newest, ["short 0", "short 1", "short 2"]);
        assert_eq!(pages[0].turns.len(), 9);
        // The long answer follows on pages of its own, cut where a response starts.
        assert!(pages.len() >= 3, "{} page(s)", pages.len());
        assert_eq!(pages[1].turns.last().unwrap().role, TurnRole::Done);
        assert_eq!(pages[1].turns[0].role, TurnRole::Tool);
        assert_eq!(pages.last().unwrap().turns[0].text, "do a lot");
        assert_eq!(in_order(&pages), whole(&file).turns);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn the_end_of_a_page_read_backwards_is_safe_for_any_number() {
        let dir = scratch("back-align");
        let lines = [user("one"), said("two"), user("three")];
        let file = write(&dir, &lines);
        let second_line = lines[0].len() as u64 + 1;
        let third_line = second_line + lines[1].len() as u64 + 1;
        let size = fs::metadata(&file).unwrap().len();

        let texts = |before: Option<u64>| -> Vec<String> {
            let page = read_page_before(&file, before).unwrap();
            page.turns.into_iter().map(|turn| turn.text).collect()
        };
        // From the end, at the end, and past it: the same page.
        for before in [None, Some(size), Some(size + 1000), Some(u64::MAX)] {
            assert_eq!(texts(before), ["one", "two", "three"], "before {before:?}");
        }
        // At the start of a line: the lines before it.
        assert_eq!(texts(Some(third_line)), ["one", "two"]);
        assert_eq!(texts(Some(second_line)), ["one"]);
        // Inside a line: that line is not on the page.
        assert_eq!(texts(Some(third_line + 3)), ["one", "two"]);
        assert_eq!(texts(Some(size - 1)), ["one", "two"]);
        assert_eq!(texts(Some(third_line - 1)), ["one"]);
        let page = read_page_before(&file, Some(third_line + 3)).unwrap();
        assert_eq!((page.offset, page.next_offset), (0, Some(third_line)));
        // Inside the first line and at the very start: nothing, and no error.
        for before in [0, 1, second_line - 1] {
            let page = read_page_before(&file, Some(before)).unwrap();
            assert!(page.turns.is_empty(), "before {before}");
            assert_eq!(page.offset, 0);
        }

        // A session that is running: a record still being written is left for later,
        let half = r#"{"type":"user","message":{"content":"half a pro"#;
        fs::write(&file, format!("{}\n{}\n{half}", user("one"), said("two"))).unwrap();
        assert_eq!(texts(None), ["one", "two"]);
        // and a last record that is whole is shown, newline or not.
        fs::write(&file, format!("{}\n{}", user("one"), said("two"))).unwrap();
        assert_eq!(texts(None), ["one", "two"]);
        // A single line, an empty transcript, and one that is not there.
        fs::write(&file, user("alone")).unwrap();
        assert_eq!(texts(None), ["alone"]);
        fs::write(&file, "").unwrap();
        let empty = read_page_before(&file, None).unwrap();
        assert!(empty.turns.is_empty() && empty.offset == 0 && empty.next_offset.is_none());
        assert!(matches!(
            read_page_before(&dir.join("gone.jsonl"), None),
            Err(ReadError::NotFound)
        ));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn steps_carry_their_times_and_a_response_is_counted_once() {
        let dir = scratch("times");
        let mut thought = part(
            "r1",
            json!({ "type": "thinking", "thinking": "private" }),
            194,
        );
        thought["thinkingDurationMs"] = json!(1500);
        let file = write(
            &dir,
            &[
                at(0, prompt("fix it")),
                at(6, thought),
                at(7, part("r1", call("t1", "Read"), 194)),
                at(9, returned("t1", "content")),
                at(
                    15,
                    part("r2", json!({ "type": "text", "text": "Done." }), 452),
                ),
                at(15, finished(15_200)),
            ],
        );
        let page = read_page_before(&file, None).unwrap();
        let roles: Vec<TurnRole> = page.turns.iter().map(|turn| turn.role).collect();
        assert_eq!(
            roles,
            [
                TurnRole::User,
                TurnRole::Note,
                TurnRole::Tool,
                TurnRole::Assistant,
                TurnRole::Done
            ]
        );
        let stamp = |second: u32| Some(format!("2026-11-12T09:00:{second:02}.000Z"));

        let thinking = &page.turns[1];
        assert_eq!(thinking.label.as_deref(), Some(THINKING));
        assert_eq!(
            (thinking.timestamp.clone(), thinking.duration_ms),
            (stamp(6), Some(1500))
        );
        // What the response used is on its last part, not on both.
        assert_eq!(thinking.tokens, None);

        let tool = &page.turns[2];
        assert_eq!(
            (tool.timestamp.clone(), tool.ended.clone()),
            (stamp(7), stamp(9))
        );
        let used = TurnTokens {
            input: 2,
            output: 194,
            cache_read: 1000,
            cache_write: 50,
        };
        assert_eq!(tool.tokens, Some(used));

        let answer = &page.turns[3];
        assert_eq!(
            answer.tokens,
            Some(TurnTokens {
                output: 452,
                ..used
            })
        );
        assert_eq!(answer.ended, None);

        let done = &page.turns[4];
        assert_eq!(
            (done.timestamp.clone(), done.duration_ms),
            (stamp(15), Some(15_200))
        );
        assert_eq!(page.turns[0].duration_ms, None);

        // Read forward, the same entries come out.
        assert_eq!(read_page(&file, 0).unwrap().turns, page.turns);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn what_nobody_typed_is_a_notice_and_an_error_of_the_service_is_marked() {
        let dir = scratch("notice");
        let task = "<task-notification>\n<task-id>x1</task-id>\n<status>completed</status>\n<summary>Agent \"docs\" finished</summary>\n</task-notification>";
        let lines = [
            json!({ "type": "user", "origin": { "kind": "task-notification", "producer": "session-task" },
                "message": { "content": task } })
            .to_string(),
            // An older transcript says nothing about who sent it.
            user(task),
            json!({ "type": "user", "origin": { "kind": "channel" }, "message": { "content": "ping from a channel" } })
                .to_string(),
            json!({ "type": "user", "origin": { "kind": "human" }, "message": { "content": "typed by me" } })
                .to_string(),
            // A field of the wrong type is treated as absent.
            json!({ "type": "user", "origin": "nobody", "message": { "content": "typed as well" } }).to_string(),
            json!({ "type": "assistant", "isApiErrorMessage": true,
                "message": { "content": [{ "type": "text", "text": "API Error: 529 overloaded" }] } })
            .to_string(),
            said("fine again"),
        ];
        let file = write(&dir, &lines);
        let page = read_page(&file, 0).unwrap();
        let shape: Vec<(TurnRole, Option<&str>, &str, bool)> = page
            .turns
            .iter()
            .map(|turn| {
                (
                    turn.role,
                    turn.label.as_deref(),
                    turn.text.as_str(),
                    turn.failed,
                )
            })
            .collect();
        assert_eq!(
            shape,
            [
                (
                    TurnRole::Notice,
                    Some(TASK_NOTICE),
                    "Agent \"docs\" finished",
                    false
                ),
                (
                    TurnRole::Notice,
                    Some(TASK_NOTICE),
                    "Agent \"docs\" finished",
                    false
                ),
                (
                    TurnRole::Notice,
                    Some(SENT_NOTICE),
                    "ping from a channel",
                    false
                ),
                (TurnRole::User, None, "typed by me", false),
                (TurnRole::User, None, "typed as well", false),
                (TurnRole::Assistant, None, "API Error: 529 overloaded", true),
                (TurnRole::Assistant, None, "fine again", false),
            ]
        );

        // What a line is, when a page is looked for from the end.
        let seen: Vec<LineIs> = lines.iter().map(|line| glance(line.as_bytes())).collect();
        assert_eq!(
            seen,
            [
                LineIs::Prompt,
                LineIs::Prompt,
                LineIs::Prompt,
                LineIs::Prompt,
                LineIs::Prompt,
                LineIs::Assistant,
                LineIs::Assistant,
            ]
        );
        let others = [
            (returned("t1", "content").to_string(), LineIs::Returned),
            (
                json!({ "type": "user", "isMeta": true, "message": { "content": "<system-reminder>x</system-reminder>" } }).to_string(),
                LineIs::Returned,
            ),
            (user("[Request interrupted by user]"), LineIs::Returned),
            (
                json!({ "type": "user", "isSidechain": true, "message": { "content": "task for a subagent" } }).to_string(),
                LineIs::Other,
            ),
            (finished(10).to_string(), LineIs::Other),
            (json!({ "type": "brand-new-record" }).to_string(), LineIs::Other),
            ("this is not json".to_string(), LineIs::Other),
            ("[1, 2, 3]".to_string(), LineIs::Other),
            (String::new(), LineIs::Other),
        ];
        for (line, expected) in others {
            assert_eq!(glance(line.as_bytes()), expected, "{line}");
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn read_from_either_end_a_transcript_of_any_shape_gives_the_same_conversation() {
        let dir = scratch("shapes");
        // A fixed sequence of numbers that looks random: the same transcript every run.
        let mut seed = 0x2545_f491_4f6c_dd1du64;
        let mut roll = |sides: u64| -> u64 {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % sides
        };
        let mut lines = Vec::new();
        let mut second = 0u32;
        let mut tool = 0u32;
        for n in 0..320u32 {
            second += 30;
            match roll(12) {
                0 => lines.push(at(second, json!({ "type": "user", "origin": { "kind": "task-notification" },
                    "message": { "content": format!("<task-notification><summary>task {n} finished</summary></task-notification>") } }))),
                1 => lines.push(at(second, json!({ "type": "user", "message": { "content":
                    format!("<command-name>/cmd{n}</command-name>\n<command-args></command-args>") } }))),
                _ => lines.push(at(second, prompt(&format!("prompt {n}")))),
            }
            for round in 0..roll(7) {
                let response = format!("r{n}-{round}");
                if roll(2) == 0 {
                    lines.push(at(
                        second + 1,
                        part(
                            &response,
                            json!({ "type": "thinking", "thinking": "private" }),
                            80,
                        ),
                    ));
                }
                if roll(4) == 0 {
                    lines.push(at(
                        second + 1,
                        part(
                            &response,
                            json!({ "type": "text", "text": format!("working on {n}.{round}") }),
                            80,
                        ),
                    ));
                }
                let calls = 1 + roll(3);
                let ids: Vec<String> = (0..calls)
                    .map(|_| {
                        tool += 1;
                        format!("t{tool}")
                    })
                    .collect();
                for id in &ids {
                    lines.push(at(second + 2, part(&response, call(id, "Bash"), 80)));
                }
                // What does not belong to the conversation is scattered through it.
                match roll(9) {
                    0 => lines.push("this is not json".to_string()),
                    1 => lines.push(String::new()),
                    2 => lines.push(json!({ "type": "brand-new-record", "payload": [1, 2, 3] }).to_string()),
                    3 => lines.push(json!({ "type": "user", "isSidechain": true, "message": { "content": "for a subagent" } }).to_string()),
                    _ => {}
                }
                for id in &ids {
                    lines.push(at(second + 3, returned(id, &format!("result of {id}"))));
                }
                if roll(10) == 0 {
                    lines.push(at(second + 3, json!({ "type": "user", "isMeta": true,
                        "message": { "content": "<system-reminder>keep it short</system-reminder>" } })));
                }
            }
            match roll(8) {
                0 => lines.push(at(second + 5, json!({ "type": "user", "message": { "content": "[Request interrupted by user]" } }))),
                1 => {}
                _ => {
                    lines.push(at(second + 5, part(&format!("r{n}-end"), json!({ "type": "text", "text": format!("answer {n}") }), 200)));
                    lines.push(at(second + 5, finished(5_000)));
                }
            }
        }
        let file = write(&dir, &lines);

        let reference = whole(&file);
        assert!(
            reference.turns.len() > 1500,
            "{} entries",
            reference.turns.len()
        );
        let back = all_pages_back(&file);
        assert!(back.len() > 10, "{} page(s)", back.len());
        assert_eq!(in_order(&back), reference.turns);
        let skipped: u32 = back.iter().map(|page| page.skipped_lines).sum();
        assert_eq!(skipped, reference.skipped_lines);
        assert!(skipped > 0);
        for page in &back {
            assert!(
                opens(&page.turns[0]),
                "a page starts with {:?}",
                page.turns[0].role
            );
        }

        // Read forward, a page can end between a tool and what it returned;
        // what was typed and what was answered is the same either way.
        let said = |turns: &[SessionTurn]| -> Vec<(TurnRole, String)> {
            turns
                .iter()
                .filter(|turn| {
                    matches!(
                        turn.role,
                        TurnRole::User | TurnRole::Notice | TurnRole::Assistant | TurnRole::Done
                    )
                })
                .map(|turn| (turn.role, turn.text.clone()))
                .collect()
        };
        let forward: Vec<SessionTurn> = all_pages(&file)
            .into_iter()
            .flat_map(|page| page.turns)
            .collect();
        assert_eq!(said(&forward), said(&reference.turns));
        let _ = fs::remove_dir_all(dir);
    }

    /// A check against a real transcript, for whoever changes the reader:
    ///
    /// `AGENTROPY_TRANSCRIPT=<path> cargo test -p agentropy-core --release real_transcript -- --ignored --nocapture`
    ///
    /// It prints counts and times, never what was said.
    #[test]
    #[ignore = "needs a transcript: set AGENTROPY_TRANSCRIPT to its path"]
    fn real_transcript_reads_the_same_from_either_end() {
        let Some(path) = std::env::var_os("AGENTROPY_TRANSCRIPT") else {
            return;
        };
        let file = Path::new(&path);
        let size = fs::metadata(file).unwrap().len();

        let started = std::time::Instant::now();
        let newest = read_page_before(file, None).unwrap();
        let first_page = started.elapsed();
        let pages = all_pages_back(file);
        let all_pages = started.elapsed();
        let back = in_order(&pages);
        let reference = whole(file);

        let count = |role: TurnRole| back.iter().filter(|turn| turn.role == role).count();
        let orphans = |turns: &[SessionTurn]| {
            turns
                .iter()
                .filter(|turn| turn.role == TurnRole::Tool && turn.label.is_none())
                .count()
        };
        let unanswered = back
            .iter()
            .filter(|turn| {
                turn.role == TurnRole::Tool && turn.label.is_some() && turn.result.is_none()
            })
            .count();
        let written: u64 = back
            .iter()
            .filter_map(|turn| turn.tokens)
            .map(|tokens| u64::from(tokens.output))
            .sum();
        let inside = pages
            .iter()
            .filter(|page| !page.turns.first().is_some_and(opens))
            .count();
        let largest = pages.iter().map(|page| page.turns.len()).max().unwrap_or(0);
        let untimed = back.iter().filter(|turn| turn.timestamp.is_none()).count();

        println!(
            "size                      {:.1} MB",
            size as f64 / 1_048_576.0
        );
        println!(
            "newest page               {} entries in {first_page:?}",
            newest.turns.len()
        );
        println!(
            "every page from the end   {} pages in {all_pages:?}",
            pages.len()
        );
        println!("entries                   {}", back.len());
        println!(
            "prompts {} · notices {} · answers {} · tools {} · notes {} · ends {}",
            count(TurnRole::User),
            count(TurnRole::Notice),
            count(TurnRole::Assistant),
            count(TurnRole::Tool),
            count(TurnRole::Note),
            count(TurnRole::Done)
        );
        println!("largest page              {largest} entries");
        println!("pages starting inside an answer  {inside}");
        println!(
            "results without their call       {} (one page: {})",
            orphans(&back),
            orphans(&reference.turns)
        );
        println!("calls without a result           {unanswered}");
        println!("entries without a time           {untimed}");
        println!("tokens written                   {written}");
        println!(
            "lines passed over                {}",
            reference.skipped_lines
        );
        println!(
            "same as read in one page         {}",
            back == reference.turns
        );
        assert_eq!(back.len(), reference.turns.len());
    }
}
