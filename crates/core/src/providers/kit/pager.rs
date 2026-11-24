//! Sessions of tools whose transcripts are read whole.
//!
//! Claude Code's transcripts run to hundreds of megabytes and are read a page
//! at a time from the file. The transcripts of the other tools are small
//! enough to read once: a provider turns a file into [`Entries`], shortened
//! and masked, and pages are cut from those. The entries of the file read
//! last are kept, so that turning a page does not read the file again.
//!
//! A place in such a conversation is the number of an entry, where Claude
//! Code's reader counts bytes. The window treats both as places it was given.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::SystemTime;

use serde_json::{Value, json};

use crate::fsutil::{file_size, modified_ms, path_string};
use crate::host::{Host, ReadError};
use crate::ids::{entity_id, truncate};
use crate::mask::{mask_json, mask_url};
use crate::model::{
    Entity, Kind, Scope, SessionFrom, SessionPage, SessionTurn, Source, Status, TurnRole,
    TurnTokens,
};

/// How much of a prompt or an answer is shown,
pub(crate) const TEXT_CHARS: usize = 6000;
/// of a note,
pub(crate) const NOTE_CHARS: usize = 600;
/// of what a tool was given,
const INPUT_CHARS: usize = 240;
/// and of what it returned.
const RESULT_CHARS: usize = 400;
/// Text is masked before it is cut, on at most this much of its beginning.
const MASK_WINDOW: usize = 64 * 1024;
/// The longest line of a transcript that is read. A longer one is passed over.
const MAX_LINE: usize = 8 * 1024 * 1024;

/// A page holds whole answers, and at least this many entries when there are more.
const PAGE_ENTRIES: usize = 60;
/// An answer longer than this is cut.
const PAGE_MOST: usize = 1500;

const THINKING: &str = "Thinking";

/// A conversation, put together from a transcript.
#[derive(Default)]
pub(crate) struct Entries {
    pub turns: Vec<SessionTurn>,
    /// True when something that looked like a secret was replaced.
    pub masked: bool,
    /// Lines that could not be read.
    pub skipped: u32,
    /// The tool calls so far, by id: the entry their result belongs to.
    calls: HashMap<String, usize>,
}

/// The beginning of a text: at most `max` bytes, ending on a whole character.
fn head(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// What a tool was given, in a line: the field that says most, then one more.
pub(crate) fn summarise(input: &Value) -> String {
    const LEADING: &[&str] = &[
        "command",
        "cmd",
        "CommandLine",
        "file_path",
        "path",
        "Path",
        "AbsolutePath",
        "TargetFile",
        "pattern",
        "query",
        "Query",
        "url",
        "Url",
        "description",
        "prompt",
    ];
    let scalar = |value: &Value| -> Option<String> {
        let text = match value {
            Value::String(text) => head(text, 1024).to_string(),
            Value::Number(_) | Value::Bool(_) => value.to_string(),
            // A command given as a list of words.
            Value::Array(words) if !words.is_empty() && words.iter().all(Value::is_string) => words
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" "),
            _ => return None,
        };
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
    parts.join(" · ")
}

/// A moment given as milliseconds since 1970, as the text transcripts write:
/// `2026-11-12T09:00:01.500Z`.
pub(crate) fn iso(ms: u64) -> String {
    let (days, rest) = (ms / 86_400_000, ms % 86_400_000);
    // Days to a date: Howard Hinnant's `civil_from_days`.
    let shifted = days as i64 + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rest / 3_600_000,
        rest / 60_000 % 60,
        rest / 1_000 % 60,
        rest % 1_000
    )
}

impl Entries {
    /// Forget the entries from `len` on.
    pub(crate) fn cut(&mut self, len: usize) {
        self.turns.truncate(len);
        self.calls.retain(|_, index| *index < len);
    }

    /// Text as it leaves the core: addresses masked, then cut to `limit`
    /// characters. Gives the text and how many characters were left out.
    fn clip(&mut self, text: &str, limit: usize) -> (String, u32) {
        let text = text.trim();
        let window = head(text, MASK_WINDOW.max(limit * 4));
        let masked = mask_url(window);
        if masked != window {
            self.masked = true;
        }
        let total = masked.chars().count() + text[window.len()..].chars().count();
        let kept: String = masked.chars().take(limit).collect();
        (
            kept.trim_end().to_string(),
            u32::try_from(total.saturating_sub(limit)).unwrap_or(u32::MAX),
        )
    }

    fn push(
        &mut self,
        role: TurnRole,
        label: Option<&str>,
        text: &str,
        limit: usize,
        at: Option<&str>,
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
            timestamp: at.map(str::to_string),
            ended: None,
            duration_ms: None,
            tokens: None,
        });
        self.turns.len() - 1
    }

    /// Something the user typed.
    pub(crate) fn prompt(&mut self, text: &str, at: Option<&str>) {
        if !text.trim().is_empty() {
            self.push(TurnRole::User, None, text, TEXT_CHARS, at);
        }
    }

    /// Text the assistant wrote. `failed`: it is an error it reported.
    pub(crate) fn said(&mut self, text: &str, failed: bool, at: Option<&str>) {
        if !text.trim().is_empty() {
            let index = self.push(TurnRole::Assistant, None, text, TEXT_CHARS, at);
            self.turns[index].failed = failed;
        }
    }

    pub(crate) fn note(&mut self, label: &str, text: &str, at: Option<&str>) {
        self.push(TurnRole::Note, Some(label), text, NOTE_CHARS, at);
    }

    /// The assistant thought. What it thought is not shown, only that it
    /// did; several thoughts in a row are one mark, which ends with the last.
    pub(crate) fn thinking(&mut self, lasted_ms: Option<u64>, at: Option<&str>) {
        let repeated = self.turns.last().is_some_and(|turn| {
            turn.role == TurnRole::Note && turn.label.as_deref() == Some(THINKING)
        });
        if !repeated {
            self.note(THINKING, "", at);
        }
        let Some(mark) = self.turns.last_mut() else {
            return;
        };
        if repeated && at.is_some() {
            mark.timestamp = at.map(str::to_string);
        }
        if let Some(lasted) = lasted_ms {
            mark.duration_ms = Some(mark.duration_ms.unwrap_or(0).saturating_add(lasted));
        }
    }

    /// A tool the assistant called. `given` is what it was handed, as the
    /// transcript holds it; secrets in it are masked here.
    pub(crate) fn tool(&mut self, id: Option<&str>, name: &str, given: &Value, at: Option<&str>) {
        // Some tools are handed their arguments as text that holds JSON.
        let mut given = match given {
            Value::String(text) => {
                serde_json::from_str::<Value>(text).unwrap_or_else(|_| json!(text))
            }
            other => other.clone(),
        };
        if mask_json(&mut given) {
            self.masked = true;
        }
        let index = self.push(
            TurnRole::Tool,
            Some(name),
            &summarise(&given),
            INPUT_CHARS,
            at,
        );
        if let Some(id) = id {
            self.calls.insert(id.to_string(), index);
        }
    }

    /// What a tool returned. It goes with its call; without one it stands alone.
    pub(crate) fn result(&mut self, id: Option<&str>, text: &str, failed: bool, at: Option<&str>) {
        let (result, omitted) = self.clip(text, RESULT_CHARS);
        let index = match id.and_then(|id| self.calls.get(id).copied()) {
            Some(index) => index,
            None => self.push(TurnRole::Tool, None, "", INPUT_CHARS, at),
        };
        let turn = &mut self.turns[index];
        turn.result = Some(result);
        turn.result_omitted = omitted;
        turn.failed = failed;
        turn.ended = at.map(str::to_string);
    }

    /// The work on a prompt ended, and the tool says how long it took.
    pub(crate) fn done(&mut self, duration_ms: Option<u64>, at: Option<&str>) {
        let index = self.push(TurnRole::Done, None, "", NOTE_CHARS, at);
        self.turns[index].duration_ms = duration_ms;
    }

    /// What the last response of the model used goes on the last entry it made.
    pub(crate) fn used(&mut self, tokens: TurnTokens) {
        if tokens == TurnTokens::default() {
            return;
        }
        if let Some(turn) = self
            .turns
            .iter_mut()
            .rev()
            .find(|turn| turn.role != TurnRole::Done)
        {
            turn.tokens = Some(match turn.tokens {
                Some(held) => TurnTokens {
                    input: held.input.saturating_add(tokens.input),
                    output: held.output.saturating_add(tokens.output),
                    cache_read: held.cache_read.saturating_add(tokens.cache_read),
                    cache_write: held.cache_write.saturating_add(tokens.cache_write),
                },
                None => tokens,
            });
        }
    }
}

/// A count of tokens as the model holds it, from whatever number is there.
pub(crate) fn count(value: Option<&Value>) -> u32 {
    u32::try_from(value.and_then(Value::as_u64).unwrap_or(0)).unwrap_or(u32::MAX)
}

/// Every line of a file that is a JSON object, in order. Lines that are not,
/// and lines too long to hold, are counted in `skipped`.
pub(crate) fn json_lines(path: &Path, mut each: impl FnMut(Value)) -> io::Result<u32> {
    let mut unreadable = 0u32;
    let too_long = lines(path, |line, whole| {
        match serde_json::from_slice::<Value>(line) {
            Ok(record) if record.is_object() => each(record),
            // A last line without its newline is one still being written.
            _ if !whole => {}
            _ => unreadable += 1,
        }
    })?;
    Ok(too_long + unreadable)
}

/// Every line of a file that holds something, in order, as it is written.
/// `whole` is false for a last line that has no newline yet. Gives how many
/// lines were too long to hold and were passed over.
pub(crate) fn lines(path: &Path, mut each: impl FnMut(&[u8], bool)) -> io::Result<u32> {
    let mut reader = BufReader::with_capacity(256 * 1024, File::open(path)?);
    let mut line: Vec<u8> = Vec::new();
    let mut skipped = 0u32;
    loop {
        line.clear();
        // A line is never held beyond the cap: the rest of it is passed over.
        let mut taken = 0usize;
        let mut too_long = false;
        loop {
            let available = reader.fill_buf()?;
            if available.is_empty() {
                break;
            }
            let (chunk, ended) = match available.iter().position(|byte| *byte == b'\n') {
                Some(newline) => (&available[..=newline], true),
                None => (available, false),
            };
            if !too_long {
                if line.len() + chunk.len() > MAX_LINE {
                    too_long = true;
                    line.clear();
                } else {
                    line.extend_from_slice(chunk);
                }
            }
            let used = chunk.len();
            taken += used;
            reader.consume(used);
            if ended {
                break;
            }
        }
        if taken == 0 {
            return Ok(skipped);
        }
        if too_long {
            skipped += 1;
            continue;
        }
        let content = line.trim_ascii();
        if !content.is_empty() {
            each(content, line.last() == Some(&b'\n'));
        }
    }
}

fn opens(turn: &SessionTurn) -> bool {
    matches!(turn.role, TurnRole::User | TurnRole::Notice)
}

/// One page of a conversation. Read from the end, a page starts where a
/// prompt does, so it holds whole answers; one too long for a page is cut.
pub(crate) fn page(entries: &Entries, from: SessionFrom) -> SessionPage {
    let total = entries.turns.len();
    let (start, end) = match from {
        SessionFrom::Start(place) => {
            let start = usize::try_from(place).unwrap_or(usize::MAX).min(total);
            (start, (start + PAGE_ENTRIES).min(total))
        }
        SessionFrom::End(before) => {
            let end = before
                .and_then(|place| usize::try_from(place).ok())
                .unwrap_or(total)
                .min(total);
            let mut start = end;
            // The earliest prompt reached: from there the page is whole answers.
            let mut whole = None;
            while start > 0 {
                start -= 1;
                if opens(&entries.turns[start]) {
                    whole = Some(start);
                    if end - start >= PAGE_ENTRIES {
                        break;
                    }
                }
                if end - start >= PAGE_MOST {
                    start = whole.unwrap_or(start);
                    break;
                }
            }
            (start, end)
        }
    };
    SessionPage {
        turns: entries.turns[start..end].to_vec(),
        offset: start as u64,
        next_offset: (end < total).then_some(end as u64),
        total_bytes: total as u64,
        masked: entries.masked,
        skipped_lines: entries.skipped,
    }
}

type Kept = (PathBuf, u64, Option<SystemTime>, Arc<Entries>);

/// The conversation of the file read last.
static LAST_READ: LazyLock<Mutex<Option<Kept>>> = LazyLock::new(Default::default);

fn stamp(path: &Path) -> (u64, Option<SystemTime>) {
    match fs::metadata(path) {
        Ok(meta) => (meta.len(), meta.modified().ok()),
        Err(_) => (0, None),
    }
}

/// One page of a session whose transcript is read whole by `read`.
pub(crate) fn read_session(
    host: &Host,
    entity: &Entity,
    from: SessionFrom,
    read: impl FnOnce(&Path) -> io::Result<Entries>,
) -> Result<SessionPage, ReadError> {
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
    let (size, modified) = stamp(path);
    let kept = {
        let last = LAST_READ
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        last.as_ref()
            .filter(|(file, len, time, _)| file == path && *len == size && *time == modified)
            .map(|(_, _, _, entries)| Arc::clone(entries))
    };
    let entries = match kept {
        Some(entries) => entries,
        None => {
            let entries = Arc::new(read(path).map_err(|error| match error.kind() {
                io::ErrorKind::NotFound => ReadError::NotFound,
                _ => ReadError::Io(error.to_string()),
            })?);
            *LAST_READ
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) =
                Some((path.to_path_buf(), size, modified, Arc::clone(&entries)));
            entries
        }
    };
    Ok(page(&entries, from))
}

/// What a scan keeps of a session: what its list entry shows.
#[derive(Clone, Debug, Default)]
pub(crate) struct SessionInfo {
    pub id: String,
    pub title: Option<String>,
    pub cwd: Option<String>,
    pub started: Option<String>,
    pub last: Option<String>,
    pub prompts: u64,
    pub answers: u64,
    pub records: u64,
    pub version: Option<String>,
    pub branch: Option<String>,
    pub model: Option<String>,
    /// Where it was started from: a terminal, an app, an editor.
    pub origin: Option<String>,
    /// Something to say about it in the list.
    pub note: Option<String>,
}

impl SessionInfo {
    /// A record's time: the first seen is the start, the last seen the end.
    pub(crate) fn seen_at(&mut self, at: Option<&str>) {
        if let Some(at) = at {
            if self.started.is_none() {
                self.started = Some(at.to_string());
            }
            self.last = Some(at.to_string());
        }
    }

    /// The first thing typed names a session that has no title of its own.
    pub(crate) fn typed(&mut self, text: &str) {
        self.prompts += 1;
        if self.title.is_none() {
            let line = text.trim().lines().next().unwrap_or("").trim();
            if !line.is_empty() {
                self.title = Some(truncate(line, 80));
            }
        }
    }
}

type Remembered = (u64, Option<SystemTime>, SessionInfo);

static SEEN_BEFORE: LazyLock<Mutex<HashMap<PathBuf, Remembered>>> = LazyLock::new(Default::default);

/// What `read` finds in a transcript, without reading again one that has
/// not changed since it was last read: a scan after every change would
/// otherwise read every transcript every time.
pub(crate) fn remembered(
    path: &Path,
    read: impl FnOnce(&Path) -> io::Result<SessionInfo>,
) -> io::Result<SessionInfo> {
    let before = stamp(path);
    {
        let seen = SEEN_BEFORE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((len, modified, info)) = seen.get(path)
            && (*len, *modified) == before
        {
            return Ok(info.clone());
        }
    }
    let info = read(path)?;
    // A session that is running appends while it is read: not remembered then.
    if stamp(path) == before {
        let mut seen = SEEN_BEFORE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if seen.len() >= 50_000 {
            seen.clear();
        }
        seen.insert(path.to_path_buf(), (before.0, before.1, info.clone()));
    }
    Ok(info)
}

/// The list entry of a session.
pub(crate) fn session_entity(
    host: &Host,
    provider: &str,
    readers: &[&str],
    path: &Path,
    info: &SessionInfo,
    project: Option<String>,
) -> Entity {
    let file = path_string(path);
    let short: String = info.id.chars().take(8).collect();
    Entity {
        id: entity_id(Kind::Session, &file, None, host.os),
        provider: provider.to_string(),
        kind: Kind::Session,
        scope: Scope::Project,
        name: info.title.clone().unwrap_or(short),
        description: info.note.clone(),
        source: Source {
            path: file,
            pointer: None,
        },
        project,
        consumers: readers.iter().map(|reader| (*reader).to_string()).collect(),
        status: Status::Active,
        size_bytes: file_size(path),
        modified_ms: modified_ms(path),
        sensitive: false,
        attrs: json!({
            "sessionId": info.id,
            "transcriptBytes": file_size(path),
            "cwd": info.cwd,
            "started": info.started,
            "lastActivity": info.last,
            "userMessages": info.prompts,
            "assistantMessages": info.answers,
            "records": info.records,
            "toolVersion": info.version,
            "gitBranch": info.branch,
            "model": info.model,
            "startedFrom": info.origin,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conversation(answers: usize, steps: usize) -> Entries {
        let mut entries = Entries::default();
        for n in 0..answers {
            entries.prompt(&format!("prompt {n}"), Some("2026-11-12T09:00:00Z"));
            for step in 0..steps {
                let id = format!("call-{n}-{step}");
                entries.tool(
                    Some(&id),
                    "shell",
                    &json!({ "command": ["ls", "-la"] }),
                    Some("2026-11-12T09:00:01Z"),
                );
                entries.result(Some(&id), "ok", false, Some("2026-11-12T09:00:02Z"));
            }
            entries.said(&format!("answer {n}"), false, Some("2026-11-12T09:00:03Z"));
            entries.done(Some(3000), Some("2026-11-12T09:00:03Z"));
        }
        entries
    }

    fn pages_back(entries: &Entries) -> Vec<SessionPage> {
        let mut pages = Vec::new();
        let mut before = None;
        loop {
            let page = page(entries, SessionFrom::End(before));
            let start = page.offset;
            pages.push(page);
            if start == 0 {
                return pages;
            }
            assert!(before.is_none_or(|end| start < end), "paging does not move");
            before = Some(start);
        }
    }

    #[test]
    fn a_page_read_from_the_end_holds_whole_answers() {
        let entries = conversation(40, 3);
        let pages = pages_back(&entries);
        assert!(pages.len() > 2, "{} page(s)", pages.len());
        assert_eq!(pages[0].next_offset, None);
        for page in &pages {
            assert!(
                opens(&page.turns[0]),
                "a page starts with {:?}",
                page.turns[0].role
            );
            assert_eq!(page.turns.last().unwrap().role, TurnRole::Done);
            assert_eq!(page.total_bytes, entries.turns.len() as u64);
        }
        for pair in pages.windows(2) {
            assert_eq!(pair[1].next_offset, Some(pair[0].offset));
        }
        let together: Vec<SessionTurn> = pages
            .iter()
            .rev()
            .flat_map(|page| page.turns.clone())
            .collect();
        assert_eq!(together, entries.turns);

        // Read from the start, the same entries come in pages of a fixed size.
        let first = page(&entries, SessionFrom::Start(0));
        assert_eq!(
            (first.offset, first.next_offset),
            (0, Some(PAGE_ENTRIES as u64))
        );
        let past = page(&entries, SessionFrom::Start(u64::MAX));
        assert!(past.turns.is_empty() && past.next_offset.is_none());
    }

    #[test]
    fn an_answer_too_long_for_a_page_is_cut_and_short_ones_after_it_are_not() {
        let mut entries = conversation(1, 2000);
        let short = conversation(2, 1);
        entries.turns.extend(short.turns);
        let pages = pages_back(&entries);
        // The two short answers are a page of their own.
        assert_eq!(pages[0].turns.iter().filter(|turn| opens(turn)).count(), 2);
        assert!(opens(&pages[0].turns[0]));
        // The long one follows in pieces; only its first piece has the prompt.
        assert!(pages.len() >= 3, "{} page(s)", pages.len());
        assert!(!opens(&pages[1].turns[0]) && pages[1].turns.len() == PAGE_MOST);
        assert!(opens(&pages.last().unwrap().turns[0]));
        let together: usize = pages.iter().map(|page| page.turns.len()).sum();
        assert_eq!(together, entries.turns.len());
    }

    #[test]
    fn what_is_shown_is_shortened_and_masked() {
        let mut entries = Entries::default();
        entries.prompt(
            "deploy to https://me:hunter2@example.invalid/hook?key=abc123 please",
            None,
        );
        entries.tool(
            Some("c1"),
            "http",
            &json!({ "url": "https://me:hunter2@example.invalid/x", "api_key": "sk-live-secret" }),
            None,
        );
        entries.tool(
            Some("c2"),
            "shell",
            &json!("{\"command\":[\"bash\",\"-lc\",\"echo hi\"]}"),
            None,
        );
        entries.result(
            Some("c2"),
            &"line\n".repeat(500),
            true,
            Some("2026-11-12T09:00:02Z"),
        );
        entries.result(Some("nowhere"), "late", false, None);
        entries.thinking(Some(1200), Some("2026-11-12T09:00:03Z"));
        entries.thinking(Some(800), Some("2026-11-12T09:00:05Z"));
        entries.said(&"word ".repeat(3000), false, None);

        assert!(entries.masked);
        let shown = serde_json::to_string(&entries.turns).unwrap();
        for secret in ["hunter2", "abc123", "sk-live-secret"] {
            assert!(!shown.contains(secret), "{secret} is shown");
        }
        assert_eq!(entries.turns[2].text, "bash -lc echo hi");
        assert!(entries.turns[2].failed && entries.turns[2].result_omitted > 0);
        assert_eq!(
            entries.turns[2].ended.as_deref(),
            Some("2026-11-12T09:00:02Z")
        );
        // A result without its call stands alone.
        assert_eq!(
            (entries.turns[3].role, entries.turns[3].label.as_deref()),
            (TurnRole::Tool, None)
        );
        // Two thoughts in a row are one mark that lasts as long as both.
        let thought = &entries.turns[4];
        assert_eq!(
            (thought.duration_ms, thought.timestamp.as_deref()),
            (Some(2000), Some("2026-11-12T09:00:05Z"))
        );
        let answer = entries.turns.last().unwrap();
        assert!(answer.text.chars().count() <= TEXT_CHARS && answer.omitted > 0);
    }

    #[test]
    fn what_a_response_used_goes_on_its_last_entry_once() {
        let mut entries = Entries::default();
        entries.prompt("hi", None);
        entries.said("hello", false, None);
        entries.used(TurnTokens {
            input: 10,
            output: 5,
            cache_read: 100,
            cache_write: 0,
        });
        entries.used(TurnTokens::default());
        entries.done(Some(10), None);
        entries.used(TurnTokens {
            input: 1,
            output: 2,
            cache_read: 0,
            cache_write: 0,
        });
        assert_eq!(
            entries.turns[1].tokens,
            Some(TurnTokens {
                input: 11,
                output: 7,
                cache_read: 100,
                cache_write: 0
            })
        );
        assert_eq!(entries.turns[2].tokens, None);
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_794_474_001_500), "2026-11-12T09:00:01.500Z");
        assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00.000Z");
        assert_eq!(count(Some(&json!(12))), 12);
        assert_eq!(count(Some(&json!("many"))), 0);
        assert_eq!(count(None), 0);
    }

    #[test]
    fn lines_that_are_not_records_are_counted_and_a_half_written_one_is_not() {
        let dir = std::env::temp_dir().join(format!(
            "agentropy-pager-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("session.jsonl");
        fs::write(&file, "{\"a\":1}\nnot json\n\n[1,2]\n{\"a\":2}\n{\"a\":").unwrap();
        let mut seen = Vec::new();
        let skipped = json_lines(&file, |record| seen.push(record["a"].as_i64().unwrap())).unwrap();
        assert_eq!((seen, skipped), (vec![1, 2], 2));
        assert!(json_lines(&dir.join("gone.jsonl"), |_| {}).is_err());
        let _ = fs::remove_dir_all(dir);
    }
}
