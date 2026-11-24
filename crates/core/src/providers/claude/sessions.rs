//! Reads the metadata of a Claude Code transcript (`<session-id>.jsonl`).
//!
//! Anthropic documents this format as internal: it "changes between versions,
//! so scripts that parse these files directly can break on any release". The
//! reader is therefore deliberately tolerant:
//!
//! - it looks at a handful of fields and ignores everything else;
//! - a field with an unexpected type is treated as absent, not as an error;
//! - unknown record types are counted and reported, never fatal;
//! - a half-written last line (a live session) is expected and skipped.

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

use serde::Deserialize;
use serde::de::{Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};

/// Record types seen in Claude Code 2.1.x transcripts. Anything else is
/// counted as unknown so format drift shows up in diagnostics.
const KNOWN_TYPES: &[&str] = &[
    "user",
    "assistant",
    "system",
    "attachment",
    "summary",
    "custom-title",
    "ai-title",
    "agent-name",
    "last-prompt",
    "mode",
    "permission-mode",
    "relocated",
    "session-owner",
    "tools-used",
    "cost-state",
    "queue-operation",
    "atis-latch",
    "bridge-session",
    "fork-context-ref",
    "file-history-snapshot",
    "file-history-delta",
    "api-request",
    "api-request-blob",
    "api-request-shape",
];

#[derive(Default, Debug, Clone)]
pub struct SessionMeta {
    pub records: u64,
    pub user_messages: u64,
    pub assistant_messages: u64,
    pub unknown_records: u64,
    /// Distinct unknown record types, capped.
    pub unknown_types: Vec<String>,
    /// Complete lines that are not valid JSON objects.
    pub bad_lines: u64,
    /// The file ends in an incomplete line: normal while a session is running.
    pub partial_tail: bool,
    pub first_timestamp: Option<String>,
    pub last_timestamp: Option<String>,
    /// The real project folder. Folder names under `projects/` are a lossy
    /// encoding, so this field is the only reliable source.
    pub cwd: Option<String>,
    pub custom_title: Option<String>,
    pub ai_title: Option<String>,
    pub entrypoint: Option<String>,
    pub version: Option<String>,
    pub git_branch: Option<String>,
    /// What the session used, by name, with how many records name it. Claude
    /// Code marks each line with the skill, MCP server or plugin it belongs to.
    pub used_skills: BTreeMap<String, u64>,
    pub used_mcp_servers: BTreeMap<String, u64>,
    pub used_plugins: BTreeMap<String, u64>,
}

/// Count one use of `name`, keeping at most a sensible number of distinct names.
fn count_use(uses: &mut BTreeMap<String, u64>, name: Option<String>) {
    const MAX_DISTINCT: usize = 200;
    let Some(name) = name.filter(|name| !name.is_empty()) else {
        return;
    };
    if let Some(count) = uses.get_mut(&name) {
        *count += 1;
    } else if uses.len() < MAX_DISTINCT {
        uses.insert(name, 1);
    }
}

impl SessionMeta {
    pub fn title(&self) -> Option<&str> {
        self.custom_title.as_deref().or(self.ai_title.as_deref())
    }

    fn absorb(&mut self, record: Record) {
        self.records += 1;
        match record.kind.0.as_deref() {
            // A `user` record is not always something the user typed: tool
            // results come back as `user` records, and so do the notes Claude
            // Code injects and the summary a compaction leaves. Counting them
            // would report several prompts for each one typed.
            Some("user") if record.is_sidechain.0 != Some(true) => {
                let typed = !record.tool_use_result.0
                    && record.source_tool_assistant_uuid.0.is_none()
                    && record.is_meta.0 != Some(true)
                    && record.is_compact_summary.0 != Some(true);
                if typed {
                    self.user_messages += 1;
                }
            }
            Some("assistant") if record.is_sidechain.0 != Some(true) => {
                self.assistant_messages += 1
            }
            Some(kind) if !KNOWN_TYPES.contains(&kind) => {
                self.unknown_records += 1;
                if self.unknown_types.len() < 8 && !self.unknown_types.iter().any(|t| t == kind) {
                    self.unknown_types.push(kind.to_string());
                }
            }
            _ => {}
        }
        if let Some(timestamp) = record.timestamp.0 {
            if self.first_timestamp.is_none() {
                self.first_timestamp = Some(timestamp.clone());
            }
            self.last_timestamp = Some(timestamp);
        }
        if self.cwd.is_none() {
            self.cwd = record.cwd.0;
        }
        if record.custom_title.0.is_some() {
            self.custom_title = record.custom_title.0;
        }
        if record.ai_title.0.is_some() {
            self.ai_title = record.ai_title.0;
        }
        if self.entrypoint.is_none() {
            self.entrypoint = record.entrypoint.0;
        }
        if record.version.0.is_some() {
            self.version = record.version.0;
        }
        if record.git_branch.0.is_some() {
            self.git_branch = record.git_branch.0;
        }
        count_use(&mut self.used_skills, record.attribution_skill.0);
        count_use(&mut self.used_mcp_servers, record.attribution_mcp_server.0);
        count_use(&mut self.used_plugins, record.attribution_plugin.0);
    }
}

/// Stream a transcript once and collect its metadata. Memory use is bounded by
/// the longest line, not by the file size.
pub fn parse_transcript(path: &Path) -> io::Result<SessionMeta> {
    let mut reader = BufReader::with_capacity(256 * 1024, File::open(path)?);
    let mut meta = SessionMeta::default();
    let mut line: Vec<u8> = Vec::with_capacity(64 * 1024);
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line)? == 0 {
            break;
        }
        let complete = line.last() == Some(&b'\n');
        let content = line.trim_ascii();
        if content.is_empty() {
            continue;
        }
        match serde_json::from_slice::<Record>(content) {
            Ok(record) => meta.absorb(record),
            Err(_) if !complete => meta.partial_tail = true,
            Err(_) => meta.bad_lines += 1,
        }
    }
    Ok(meta)
}

/// What a transcript held when it was last read, with the size and the
/// modification time the file had then.
type Remembered = (u64, SystemTime, SessionMeta);

static READ_BEFORE: LazyLock<Mutex<HashMap<PathBuf, Remembered>>> = LazyLock::new(Default::default);

/// More entries than this and the memory starts over: it is a shortcut, never
/// the record of anything.
const MAX_REMEMBERED: usize = 50_000;

/// [`parse_transcript`], without reading again a transcript that has not
/// changed since it was last read.
///
/// agentropy scans after every change it makes, and transcripts are most of
/// what a scan reads: hundreds of megabytes that are the same as a moment ago.
/// A transcript is only ever appended to, so one with the same size and the
/// same modification time holds what it held before.
pub fn read_transcript(path: &Path) -> io::Result<SessionMeta> {
    let stamp = |path: &Path| {
        let meta = fs::metadata(path).ok()?;
        Some((meta.len(), meta.modified().ok()?))
    };
    let before = stamp(path);
    if let Some((len, modified)) = before {
        let remembered = READ_BEFORE.lock().unwrap_or_else(|p| p.into_inner());
        if let Some((seen_len, seen_modified, meta)) = remembered.get(path)
            && *seen_len == len
            && *seen_modified == modified
        {
            return Ok(meta.clone());
        }
    }
    let meta = parse_transcript(path)?;
    // A running session appends while its transcript is read. What was read
    // is then already out of date, and is not remembered.
    if let Some((len, modified)) = before
        && stamp(path) == before
    {
        let mut remembered = READ_BEFORE.lock().unwrap_or_else(|p| p.into_inner());
        if remembered.len() >= MAX_REMEMBERED {
            remembered.clear();
        }
        remembered.insert(path.to_path_buf(), (len, modified, meta.clone()));
    }
    Ok(meta)
}

/// The few fields agentropy needs from each line.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Record {
    #[serde(rename = "type")]
    kind: LenientString,
    timestamp: LenientString,
    cwd: LenientString,
    #[serde(rename = "customTitle")]
    custom_title: LenientString,
    #[serde(rename = "aiTitle")]
    ai_title: LenientString,
    entrypoint: LenientString,
    version: LenientString,
    #[serde(rename = "gitBranch")]
    git_branch: LenientString,
    #[serde(rename = "isSidechain")]
    is_sidechain: LenientBool,
    #[serde(rename = "isMeta")]
    is_meta: LenientBool,
    #[serde(rename = "isCompactSummary")]
    is_compact_summary: LenientBool,
    /// What a tool returned: present on the `user` record that carries a tool result.
    #[serde(rename = "toolUseResult")]
    tool_use_result: Present,
    #[serde(rename = "sourceToolAssistantUUID")]
    source_tool_assistant_uuid: LenientString,
    #[serde(rename = "attributionSkill")]
    attribution_skill: LenientString,
    #[serde(rename = "attributionMcpServer")]
    attribution_mcp_server: LenientString,
    #[serde(rename = "attributionPlugin")]
    attribution_plugin: LenientString,
}

/// A string if the value is a string, otherwise nothing. Never an error.
#[derive(Default)]
pub(super) struct LenientString(pub(super) Option<String>);

/// A bool if the value is a bool, otherwise nothing. Never an error.
#[derive(Default)]
pub(super) struct LenientBool(pub(super) Option<bool>);

/// True when the field is there with any value but `null`. Never an error.
#[derive(Default)]
pub(super) struct Present(pub(super) bool);

impl<'de> Deserialize<'de> for Present {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(Present(
            Option::<IgnoredAny>::deserialize(deserializer)?.is_some(),
        ))
    }
}

#[derive(Default)]
struct Loose {
    string: Option<String>,
    boolean: Option<bool>,
}

struct LooseVisitor;

impl<'de> Visitor<'de> for LooseVisitor {
    type Value = Loose;

    fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str("any JSON value")
    }

    fn visit_str<E>(self, value: &str) -> Result<Loose, E> {
        Ok(Loose {
            string: Some(value.to_owned()),
            boolean: None,
        })
    }

    fn visit_string<E>(self, value: String) -> Result<Loose, E> {
        Ok(Loose {
            string: Some(value),
            boolean: None,
        })
    }

    fn visit_bool<E>(self, value: bool) -> Result<Loose, E> {
        Ok(Loose {
            string: None,
            boolean: Some(value),
        })
    }

    fn visit_i64<E>(self, _: i64) -> Result<Loose, E> {
        Ok(Loose::default())
    }

    fn visit_u64<E>(self, _: u64) -> Result<Loose, E> {
        Ok(Loose::default())
    }

    fn visit_f64<E>(self, _: f64) -> Result<Loose, E> {
        Ok(Loose::default())
    }

    fn visit_unit<E>(self) -> Result<Loose, E> {
        Ok(Loose::default())
    }

    fn visit_none<E>(self) -> Result<Loose, E> {
        Ok(Loose::default())
    }

    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<Loose, D::Error> {
        deserializer.deserialize_any(LooseVisitor)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Loose, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(Loose::default())
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Loose, A::Error> {
        while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
        Ok(Loose::default())
    }
}

impl<'de> Deserialize<'de> for LenientString {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(LenientString(
            deserializer.deserialize_any(LooseVisitor)?.string,
        ))
    }
}

impl<'de> Deserialize<'de> for LenientBool {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(LenientBool(
            deserializer.deserialize_any(LooseVisitor)?.boolean,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(json: &str) -> Record {
        serde_json::from_str(json).expect("lenient records never fail on a JSON object")
    }

    #[test]
    fn wrong_typed_fields_are_treated_as_absent() {
        let r =
            record(r#"{"type":"user","timestamp":1731000000000,"cwd":["x"],"isSidechain":"no"}"#);
        assert_eq!(r.kind.0.as_deref(), Some("user"));
        assert_eq!(r.timestamp.0, None);
        assert_eq!(r.cwd.0, None);
        assert_eq!(r.is_sidechain.0, None);
    }

    #[test]
    fn an_unchanged_transcript_is_not_read_twice_and_a_grown_one_is() {
        let dir = std::env::temp_dir().join(format!(
            "agentropy-sessions-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("session.jsonl");
        let line =
            |text: &str| format!("{{\"type\":\"user\",\"message\":{{\"content\":\"{text}\"}}}}\n");
        fs::write(&file, line("one")).unwrap();
        assert_eq!(read_transcript(&file).unwrap().user_messages, 1);
        assert_eq!(read_transcript(&file).unwrap().user_messages, 1);

        // The session goes on: the file grows, and the new prompt is seen.
        let mut text = fs::read_to_string(&file).unwrap();
        text.push_str(&line("two"));
        fs::write(&file, text).unwrap();
        assert_eq!(read_transcript(&file).unwrap().user_messages, 2);

        // A transcript that is gone is an error, remembered or not.
        fs::remove_file(&file).unwrap();
        assert!(read_transcript(&file).is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn only_typed_prompts_count_as_user_messages() {
        let lines = [
            r#"{"type":"user","message":{"role":"user","content":"first prompt"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Read"}]}}"#,
            // What a tool returned comes back as a `user` record.
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1"}]},"toolUseResult":{"ok":true}}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t2"}]},"toolUseResult":"Error: no such file"}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t3"}]},"sourceToolAssistantUUID":"a-b-c"}"#,
            // A note injected by Claude Code, and the summary a compaction leaves.
            r#"{"type":"user","isMeta":true,"message":{"content":"<system-reminder>note</system-reminder>"}}"#,
            r#"{"type":"user","isCompactSummary":true,"message":{"content":"Summary of the conversation so far"}}"#,
            // A subagent's own turns are not the user's prompts either.
            r#"{"type":"user","isSidechain":true,"message":{"content":"task for the subagent"}}"#,
            r#"{"type":"user","toolUseResult":null,"message":{"content":"second prompt"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"done"}]}}"#,
        ];
        let mut meta = SessionMeta::default();
        for line in lines {
            meta.absorb(record(line));
        }
        assert_eq!(meta.records, 10);
        assert_eq!(meta.user_messages, 2);
        assert_eq!(meta.assistant_messages, 2);
    }

    #[test]
    fn nested_content_is_skipped_without_error() {
        let r = record(
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]},"cwd":"C:\\w"}"#,
        );
        assert_eq!(r.cwd.0.as_deref(), Some("C:\\w"));
    }
}
