//! The Antigravity provider: Google's agent, as a desktop app, an editor and
//! a terminal program (`agy`). The three share one configuration
//! (`~/.gemini/config`) and keep their conversations each in a folder of its
//! own (`~/.gemini/antigravity`, `-ide`, `-cli`).

mod sessions;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use super::kit::scan::Finder;
use super::kit::tool::{Described, Tool};
use super::kit::{At, Kit, Place, Shape, hooks, mcp, pager};
use crate::fsutil::{
    children, content_hash, dir_stats, file_size, locked_by_another, name_of, path_string,
    side_by_side,
};
use crate::host::{Host, Os, ReadError};
use crate::ids::truncate;
use crate::model::{
    Detection, Entity, Kind, Level, ProviderInfo, ScanRequest, Scope, SessionFrom, SessionPage,
    Support, SurfaceDetection, SurfaceInfo,
};
use crate::paths::project_key;
use crate::provider::Provider;
use crate::resume::{self, Resume};
use crate::safety::{FileOp, PlanError};

pub const PROVIDER: &str = "antigravity";
pub const SURFACE: &str = "antigravity";

const READERS: &[&str] = &[SURFACE];

/// The folder each form of Antigravity keeps its conversations in, and what
/// that form is called.
const FORMS: &[(&str, &str)] = &[
    ("antigravity", "Antigravity"),
    ("antigravity-ide", "Antigravity IDE"),
    ("antigravity-cli", CLI_FORM),
];

/// What the form `agy` uses is called: its conversations are the ones `agy` resumes.
const CLI_FORM: &str = "Antigravity CLI";

/// `~/.gemini`: the folder Antigravity took over from Gemini CLI, and still
/// shares with what that tool left behind.
fn gemini_dir(host: &Host) -> PathBuf {
    host.home.join(".gemini")
}

/// What in `~/.gemini` is Antigravity's. The rest is Gemini CLI's, which is
/// not a tool agentropy lists: Google moved it into Antigravity.
fn is_antigravity(name: &str) -> bool {
    name == "config" || name.starts_with("antigravity")
}

/// The Antigravity provider.
pub fn provider() -> Box<dyn Provider> {
    Box::new(Described(Antigravity))
}

struct Antigravity;

impl Tool for Antigravity {
    fn info(&self) -> ProviderInfo {
        ProviderInfo {
            id: PROVIDER.to_string(),
            name: "Antigravity".to_string(),
            surfaces: vec![SurfaceInfo {
                id: SURFACE.to_string(),
                name: "Antigravity".to_string(),
            }],
            docs_url: "https://antigravity.google/docs".to_string(),
        }
    }

    fn detect(&self, host: &Host) -> Detection {
        let dir = gemini_dir(host);
        let roots: Vec<String> = FORMS
            .iter()
            .map(|(folder, _)| dir.join(folder))
            .chain([dir.join("config")])
            .filter(|path| path.is_dir())
            .map(|path| path_string(&path))
            .collect();
        Detection {
            surfaces: vec![SurfaceDetection {
                surface: SURFACE.to_string(),
                installed: !roots.is_empty(),
                version: None,
                roots,
                notes: Vec::new(),
            }],
        }
    }

    fn kit(&self, host: &Host) -> Kit {
        let dir = gemini_dir(host);
        let config = dir.join("config");
        let at = |path: PathBuf| At::Path(path);
        let place = |kind, scope, at, shape| Place::new(kind, scope, at, shape, READERS);
        let md = |depth| Shape::Files {
            extension: "md",
            depth,
        };
        Kit {
            provider: PROVIDER,
            name: "Antigravity",
            places: vec![
                place(
                    Kind::Skill,
                    Scope::User,
                    at(config.join("skills")),
                    Shape::Skills,
                )
                .for_new(),
                // What only some of its forms read: the terminal program, the editor.
                place(
                    Kind::Skill,
                    Scope::User,
                    at(dir.join("skills")),
                    Shape::Skills,
                ),
                place(
                    Kind::Skill,
                    Scope::User,
                    at(dir.join("antigravity-cli").join("skills")),
                    Shape::Skills,
                ),
                place(
                    Kind::Skill,
                    Scope::User,
                    at(dir.join("antigravity").join("skills")),
                    Shape::Skills,
                ),
                place(
                    Kind::Skill,
                    Scope::Project,
                    At::InProject(".agents/skills"),
                    Shape::Skills,
                )
                .for_new(),
                // A subagent is `<name>.md`, or `agent.md` in a folder named after it.
                place(Kind::Agent, Scope::User, at(config.join("agents")), md(1)).for_new(),
                place(
                    Kind::Agent,
                    Scope::Project,
                    At::InProject(".agents/agents"),
                    md(1),
                )
                .for_new(),
                place(
                    Kind::Memory,
                    Scope::User,
                    at(dir.join("GEMINI.md")),
                    Shape::File,
                )
                .for_new(),
                place(
                    Kind::Memory,
                    Scope::User,
                    at(dir.join("AGENTS.md")),
                    Shape::File,
                ),
                place(
                    Kind::Memory,
                    Scope::User,
                    at(config.join("GEMINI.md")),
                    Shape::File,
                ),
                place(
                    Kind::Memory,
                    Scope::User,
                    at(config.join("AGENTS.md")),
                    Shape::File,
                ),
                place(Kind::Memory, Scope::User, at(config.join("rules")), md(0)),
                place(
                    Kind::Memory,
                    Scope::Project,
                    At::InProject("AGENTS.md"),
                    Shape::File,
                )
                .for_new(),
                place(
                    Kind::Memory,
                    Scope::Project,
                    At::InProject("GEMINI.md"),
                    Shape::File,
                ),
                place(
                    Kind::Memory,
                    Scope::Project,
                    At::InProject(".agents/AGENTS.md"),
                    Shape::File,
                ),
                place(
                    Kind::Memory,
                    Scope::Project,
                    At::InProject(".agents/GEMINI.md"),
                    Shape::File,
                ),
                place(
                    Kind::Memory,
                    Scope::Project,
                    At::InProject(".agents/rules"),
                    md(0),
                ),
                place(
                    Kind::McpServer,
                    Scope::User,
                    at(config.join("mcp_config.json")),
                    Shape::Servers(&mcp::ANTIGRAVITY),
                )
                .for_new(),
                // Where the editor kept its servers before the forms shared one file.
                place(
                    Kind::McpServer,
                    Scope::User,
                    at(dir.join("antigravity-ide").join("mcp_config.json")),
                    Shape::Servers(&mcp::ANTIGRAVITY),
                ),
                place(
                    Kind::McpServer,
                    Scope::Project,
                    At::InProject(".agents/mcp_config.json"),
                    Shape::Servers(&mcp::ANTIGRAVITY),
                )
                .for_new(),
                place(
                    Kind::Hook,
                    Scope::User,
                    at(config.join("hooks.json")),
                    Shape::Hooks(&hooks::ANTIGRAVITY),
                )
                .for_new(),
                place(
                    Kind::Hook,
                    Scope::Project,
                    At::InProject(".agents/hooks.json"),
                    Shape::Hooks(&hooks::ANTIGRAVITY),
                )
                .for_new(),
                place(
                    Kind::Setting,
                    Scope::User,
                    at(config.join("config.json")),
                    Shape::Settings,
                ),
            ],
            roots: vec![dir.clone()],
            session_roots: FORMS
                .iter()
                .map(|(folder, _)| (dir.join(folder).join("brain"), 0))
                .collect(),
            session_files: Some(conversation_parts),
            session_open: Some(conversation_open),
            project_records: Some(project_records),
            hook_note: None,
            rule_note: Some(
                "Antigravity applies a rule as the `trigger` in its front matter says (for example `trigger: always_on`). This rule has none, so add one.",
            ),
        }
    }

    fn sessions(&self) -> Support {
        Support::Experimental {
            note: "Read with tool calls shortened and thinking left out. The format of Antigravity's transcripts is its own and can change in any release.".to_string(),
        }
    }

    fn scan_own(&self, found: &mut Finder<'_>, request: &ScanRequest) {
        let dir = gemini_dir(found.host);
        let known = Known::read(found.host, &dir);
        for folder in &known.folders {
            found.note_project(folder, "Antigravity workspaces");
        }
        if !request.skip_sessions {
            list_sessions(found, &dir, &known);
        }
        list_plugins(found, &dir.join("config").join("plugins"));
        found.disk(SURFACE, &dir, is_antigravity);
    }

    fn read_session(
        &self,
        host: &Host,
        entity: &Entity,
        from: SessionFrom,
    ) -> Result<SessionPage, ReadError> {
        pager::read_session(host, entity, from, sessions::read)
    }

    /// `agy --conversation <id>`, in the workspace the conversation belongs
    /// to. Only `agy`'s own conversations: the app and the editor keep theirs
    /// apart, and open them themselves.
    fn resume(&self, host: &Host, entity: &Entity) -> Result<Resume, ReadError> {
        let id = resume::session_id(entity)?;
        let form = entity.attrs.get("startedFrom").and_then(Value::as_str);
        if form != Some(CLI_FORM) {
            return Err(ReadError::Unsupported(format!(
                "Only conversations of agy, the Antigravity CLI, can be resumed in a terminal. Open this one in {}.",
                form.unwrap_or("Antigravity")
            )));
        }
        // Where its installer puts it.
        let candidates: Vec<PathBuf> = match host.os {
            Os::Windows => host
                .env("LOCALAPPDATA")
                .map(|local| vec![Path::new(local).join("agy").join("bin").join("agy.exe")])
                .unwrap_or_default(),
            Os::MacOs | Os::Linux => vec![host.home.join(".local").join("bin").join("agy")],
        };
        Ok(Resume {
            tool: "Antigravity CLI".to_string(),
            program: "agy".to_string(),
            args: vec!["--conversation".to_string(), id.to_string()],
            cwd: resume::folder(host, entity, false)?,
            candidates,
        })
    }
}

/// Whether a program has the conversation open now. While it does, it keeps
/// `<form>/presence/<id>.lock` locked; the lock goes when it ends, even if it
/// crashed. A lock file that nobody holds is only left behind.
fn conversation_open(session: &Entity) -> bool {
    let transcript = Path::new(&session.source.path);
    let (Some(folder), Some(form)) = (transcript.ancestors().nth(3), transcript.ancestors().nth(5))
    else {
        return false;
    };
    let id = name_of(folder);
    if id.is_empty() || id.contains(['/', '\\']) || id.starts_with('.') {
        return false;
    }
    locked_by_another(&form.join("presence").join(format!("{id}.lock")))
}

/// What a conversation is made of, from its transcript at
/// `<form>/brain/<id>/.system_generated/logs/transcript.jsonl`: the folder of
/// its artifacts and transcripts, the conversation itself as the form keeps
/// it, and its title.
fn conversation_parts(session: &Entity) -> Vec<PathBuf> {
    let transcript = Path::new(&session.source.path);
    let Some(folder) = transcript.ancestors().nth(3) else {
        return Vec::new();
    };
    let (Some(form), id) = (folder.parent().and_then(Path::parent), name_of(folder)) else {
        return Vec::new();
    };
    // The id is a folder's name read from disk, and is used as one: nothing else.
    if id.is_empty() || id.contains(['/', '\\']) || id.starts_with('.') {
        return Vec::new();
    }
    vec![
        folder.to_path_buf(),
        form.join("conversations").join(format!("{id}.pb")),
        form.join("conversations").join(format!("{id}.db")),
        form.join("annotations").join(format!("{id}.pbtxt")),
    ]
}

/// Workspace records Antigravity keeps for a project outside its session
/// folders: per-project files in `~/.gemini/config/projects/`, entries in
/// each form's `cache/last_conversations.json`, and lines in `history.jsonl`.
fn project_records(host: &Host, project: &Entity) -> Result<Vec<FileOp>, PlanError> {
    let key = project
        .project
        .clone()
        .unwrap_or_else(|| project_key(&project.source.path, host.os));
    let dir = gemini_dir(host);
    let mut ops = Vec::new();

    for file in children(&dir.join("config").join("projects")) {
        if let Ok(Some(entry)) = host.read_json(&file)
            && let Some(name) = entry.get("name").and_then(Value::as_str)
            && project_key(name, host.os) == key
        {
            ops.push(FileOp::Trash {
                path: path_string(&file),
            });
        }
    }

    #[derive(serde::Deserialize)]
    struct Typed {
        workspace: String,
    }

    for (form, _) in FORMS {
        let history = dir.join(form).join("history.jsonl");
        if history.is_file() {
            let raw = fs::read_to_string(&history).map_err(|error| {
                PlanError::Blocked(format!(
                    "{} could not be read: {error}",
                    path_string(&history)
                ))
            })?;
            let mut kept = String::with_capacity(raw.len());
            let mut removed = false;
            for line in raw.split_inclusive('\n') {
                let matches = serde_json::from_str::<Typed>(line.trim())
                    .ok()
                    .is_some_and(|typed| project_key(&typed.workspace, host.os) == key);
                if matches {
                    removed = true;
                } else {
                    kept.push_str(line);
                }
            }
            if removed {
                let path = path_string(&history);
                ops.push(FileOp::Backup { path: path.clone() });
                ops.push(FileOp::Write {
                    path,
                    before_hash: Some(content_hash(&raw)),
                    after: kept,
                });
            }
        }

        let last = dir.join(form).join("cache").join("last_conversations.json");
        if last.is_file() {
            let raw = fs::read_to_string(&last).map_err(|error| {
                PlanError::Blocked(format!("{} could not be read: {error}", path_string(&last)))
            })?;
            if let Ok(Value::Object(mut map)) = serde_json::from_str::<Value>(&raw) {
                let before = map.len();
                map.retain(|folder, _| project_key(folder, host.os) != key);
                if map.len() != before {
                    let mut after = serde_json::to_string_pretty(&Value::Object(map))
                        .map_err(|error| PlanError::Blocked(error.to_string()))?;
                    after.push('\n');
                    let path = path_string(&last);
                    ops.push(FileOp::Backup { path: path.clone() });
                    ops.push(FileOp::Write {
                        path,
                        before_hash: Some(content_hash(&raw)),
                        after,
                    });
                }
            }
        }
    }

    Ok(ops)
}

/// The title Antigravity keeps for a conversation in
/// `<form>/annotations/<id>.pbtxt`, a text-format protobuf such as
/// `last_user_view_time:{seconds:1} title:"Fix the build"`.
fn annotation_title(host: &Host, form_dir: &Path, id: &str) -> Option<String> {
    if id.is_empty() || id.contains(['/', '\\']) || id.starts_with('.') {
        return None;
    }
    let file = form_dir.join("annotations").join(format!("{id}.pbtxt"));
    let (text, _) = host.read_text(&file, 64 * 1024).ok()?;
    pbtxt_title(&text)
        .map(|title| title.trim().to_string())
        .filter(|title| !title.is_empty())
        .map(|title| truncate(&title, 120))
}

/// The top-level `title` string of a text-format protobuf. Nested messages and
/// strings are passed over, so a `title` inside them is not taken.
fn pbtxt_title(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let (mut at, mut depth) = (0usize, 0usize);
    while at < bytes.len() {
        match bytes[at] {
            b'"' | b'\'' => at = string_end(bytes, at),
            b'{' | b'<' => depth += 1,
            b'}' | b'>' => depth = depth.saturating_sub(1),
            b't' if depth == 0
                && bytes[at..].starts_with(b"title")
                && (at == 0 || !is_name_byte(bytes[at - 1])) =>
            {
                let mut next = at + "title".len();
                while next < bytes.len() && bytes[next].is_ascii_whitespace() {
                    next += 1;
                }
                if bytes.get(next) == Some(&b':') {
                    next += 1;
                    while next < bytes.len() && bytes[next].is_ascii_whitespace() {
                        next += 1;
                    }
                    if matches!(bytes.get(next), Some(b'"' | b'\'')) {
                        return Some(unescape(&bytes[next + 1..string_end(bytes, next) - 1]));
                    }
                }
            }
            _ => {}
        }
        at += 1;
    }
    None
}

fn is_name_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// The index just past the quote that closes the string opened at `open`.
fn string_end(bytes: &[u8], open: usize) -> usize {
    let quote = bytes[open];
    let mut at = open + 1;
    while at < bytes.len() {
        match bytes[at] {
            b'\\' => at += 2,
            byte if byte == quote => return at + 1,
            _ => at += 1,
        }
    }
    bytes.len() + 1
}

/// Text-format escapes: `\n`, `\"`, `\\`, and bytes written as `\303` or `\xC3`.
fn unescape(raw: &[u8]) -> String {
    let mut out = Vec::with_capacity(raw.len());
    let mut at = 0;
    while at < raw.len() {
        if raw[at] != b'\\' || at + 1 >= raw.len() {
            out.push(raw[at]);
            at += 1;
            continue;
        }
        let next = raw[at + 1];
        at += 2;
        match next {
            b'n' => out.push(b'\n'),
            b't' => out.push(b'\t'),
            b'r' => out.push(b'\r'),
            b'0'..=b'7' => {
                let mut value = u32::from(next - b'0');
                for _ in 0..2 {
                    match raw.get(at) {
                        Some(digit @ b'0'..=b'7') => {
                            value = value * 8 + u32::from(digit - b'0');
                            at += 1;
                        }
                        _ => break,
                    }
                }
                out.push(value as u8);
            }
            b'x' => {
                let digits: Vec<u8> = raw[at..]
                    .iter()
                    .take(2)
                    .take_while(|byte| byte.is_ascii_hexdigit())
                    .copied()
                    .collect();
                at += digits.len();
                match u8::from_str_radix(std::str::from_utf8(&digits).unwrap_or(""), 16) {
                    Ok(value) => out.push(value),
                    Err(_) => out.push(b'x'),
                }
            }
            other => out.push(other),
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The folder a `file://` address names: `file:///C:/work/my%20app` is
/// `C:\work\my app` on Windows, `file:///home/ann/app` is `/home/ann/app`
/// elsewhere. Anything else is not a folder.
fn file_uri_path(uri: &str, os: Os) -> Option<String> {
    let rest = uri.strip_prefix("file://")?;
    // A host part (`file://server/share`) is not a folder of this machine's.
    let rest = rest.strip_prefix('/')?;
    let bytes = rest.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%'
            && let Some(value) = rest
                .get(at + 1..at + 3)
                .and_then(|hex| u8::from_str_radix(hex, 16).ok())
        {
            decoded.push(value);
            at += 3;
        } else {
            decoded.push(bytes[at]);
            at += 1;
        }
    }
    let path = String::from_utf8(decoded).ok()?;
    let path = match os {
        Os::Windows => path.replace('/', "\\"),
        Os::MacOs | Os::Linux => format!("/{path}"),
    };
    is_whole_path(&path).then_some(path)
}

/// True for a path written whole: `C:\work\app` or `/work/app`.
fn is_whole_path(text: &str) -> bool {
    let bytes = text.as_bytes();
    text.starts_with('/') || (bytes.len() > 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
}

/// What Antigravity's own files say about the folders it has worked in.
#[derive(Default)]
struct Known {
    /// The workspaces, as written.
    folders: Vec<String>,
    /// For the conversation each workspace was last in: the workspace.
    last_in: HashMap<String, String>,
    /// The workspace Antigravity recorded for a conversation: in its metadata
    /// (`summary.WorkspaceURIs`), else in what was typed in it (`history.jsonl`).
    recorded: HashMap<String, String>,
    /// Conversations Antigravity started by itself, which its own list leaves out.
    internal: HashSet<String>,
}

impl Known {
    fn read(host: &Host, dir: &Path) -> Known {
        let mut known = Known::default();
        let add = |folders: &mut Vec<String>, folder: &str| {
            if is_whole_path(folder) && !folders.iter().any(|seen| seen == folder) {
                folders.push(folder.to_string());
            }
        };
        // A project file is named by an id and holds the folder as its name.
        for file in children(&dir.join("config").join("projects")) {
            if let Ok(Some(project)) = host.read_json(&file)
                && let Some(name) = project.get("name").and_then(Value::as_str)
            {
                add(&mut known.folders, name);
            }
        }
        for (form, _) in FORMS {
            // `{"conversations": {"<id>": {"is_internal": true, "summary":
            // {"WorkspaceURIs": ["file:///C:/work/app"]}}}}`
            let metadata = dir
                .join(form)
                .join("cache")
                .join("conversation_metadata.json");
            if let Ok(Some(metadata)) = host.read_json(&metadata)
                && let Some(Value::Object(conversations)) = metadata.get("conversations")
            {
                for (id, conversation) in conversations {
                    if conversation.get("is_internal").and_then(Value::as_bool) == Some(true) {
                        known.internal.insert(id.clone());
                    }
                    let workspace = conversation
                        .pointer("/summary/WorkspaceURIs/0")
                        .and_then(Value::as_str)
                        .and_then(|uri| file_uri_path(uri, host.os));
                    // It places a conversation, and makes no project by itself: the
                    // metadata outlives the conversation, and a project whose records
                    // were deleted would come back for a conversation that is gone.
                    if let Some(workspace) = workspace {
                        known.recorded.insert(id.clone(), workspace);
                    }
                }
            }
            // The terminal program keeps what was typed, with the folder it was
            // typed in and, mostly, the conversation it went to.
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Typed {
                workspace: String,
                conversation_id: Option<String>,
            }
            let _ = pager::lines(&dir.join(form).join("history.jsonl"), |line, _| {
                if let Ok(typed) = serde_json::from_slice::<Typed>(line) {
                    add(&mut known.folders, &typed.workspace);
                    if let Some(id) = typed.conversation_id
                        && is_whole_path(&typed.workspace)
                    {
                        known.recorded.entry(id).or_insert(typed.workspace);
                    }
                }
            });
            let last = dir.join(form).join("cache").join("last_conversations.json");
            if let Ok(Some(Value::Object(last))) = host.read_json(&last) {
                for (folder, conversation) in last {
                    add(&mut known.folders, &folder);
                    if let Some(conversation) = conversation.as_str() {
                        known.last_in.insert(conversation.to_string(), folder);
                    }
                }
            }
        }
        known
    }

    /// The workspace a folder lies in: itself, or the nearest one above it.
    fn workspace_of(&self, host: &Host, folder: &str) -> Option<&String> {
        let key = project_key(folder, host.os);
        self.folders
            .iter()
            .filter(|workspace| {
                let above = project_key(workspace, host.os);
                key == above
                    || key
                        .strip_prefix(&above)
                        .is_some_and(|rest| rest.starts_with('/'))
            })
            .max_by_key(|workspace| workspace.len())
    }
}

/// Every conversation that has a transcript:
/// `<form>/brain/<id>/.system_generated/logs/transcript.jsonl`.
fn list_sessions(found: &mut Finder<'_>, dir: &Path, known: &Known) {
    let mut files: Vec<(PathBuf, String, &str, PathBuf)> = Vec::new();
    for (form, name) in FORMS {
        for conversation in children(&dir.join(form).join("brain"))
            .into_iter()
            .filter(|path| path.is_dir())
        {
            let logs = conversation.join(".system_generated").join("logs");
            // The shorter transcript will do: what is shown is shortened anyway.
            if let Some(file) = [
                logs.join("transcript.jsonl"),
                logs.join("transcript_full.jsonl"),
            ]
            .into_iter()
            .find(|file| file.is_file())
            {
                files.push((file, name_of(&conversation), name, dir.join(form)));
            }
        }
    }
    let infos = side_by_side(&files, |(file, _, _, _)| {
        pager::remembered(file, sessions::info)
    });
    for ((file, id, form, form_dir), info) in files.iter().zip(infos) {
        let Ok(mut info) = info else {
            found.diagnostic(
                Level::Warn,
                "This transcript could not be read.",
                Some(file),
            );
            continue;
        };
        info.id = id.clone();
        info.origin = Some((*form).to_string());
        // The title Antigravity gave the conversation, as its own list shows it.
        if let Some(title) = annotation_title(found.host, form_dir, id) {
            info.title = Some(title);
        } else if known.internal.contains(id) && info.prompts == 0 {
            info.title = Some("Background conversation".to_string());
        }
        if known.internal.contains(id) {
            info.note =
                Some("Antigravity started it by itself, and agy does not list it.".to_string());
        }
        // The folder it belongs to: the workspace Antigravity recorded for it,
        // or the one it was last open in, or the workspace that holds the
        // folder its first command ran in, or that folder itself.
        let ran_in = info.cwd.take().filter(|folder| is_whole_path(folder));
        let workspace = known
            .recorded
            .get(id)
            .or_else(|| known.last_in.get(id))
            .or_else(|| {
                ran_in
                    .as_deref()
                    .and_then(|folder| known.workspace_of(found.host, folder))
            })
            .cloned()
            .or(ran_in);
        info.cwd = workspace.clone();
        let project = workspace.and_then(|folder| {
            found.note_session(
                &folder,
                "Antigravity conversations",
                file_size(file),
                info.last.as_deref(),
            )
        });
        let mut entity = pager::session_entity(found.host, PROVIDER, READERS, file, &info, project);
        if conversation_open(&entity)
            && let Some(attrs) = entity.attrs.as_object_mut()
        {
            attrs.insert("openNow".to_string(), Value::Bool(true));
        }
        found.out.entities.push(entity);
    }
}

/// Plugins are folders under `config/plugins`. They are listed. Installing
/// and removing them is Antigravity's own business.
fn list_plugins(found: &mut Finder<'_>, root: &Path) {
    let place = Place::new(
        Kind::Plugin,
        Scope::User,
        At::Path(root.to_path_buf()),
        Shape::Settings,
        READERS,
    );
    for folder in children(root).into_iter().filter(|path| path.is_dir()) {
        let mut entity = found.entity(&place, None, name_of(&folder), &folder, None);
        entity.size_bytes = dir_stats(&folder).bytes;
        entity.attrs = json!({ "pluginId": name_of(&folder), "installPath": path_string(&folder) });
        found.out.entities.push(entity);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_address_is_a_folder_of_this_system() {
        assert_eq!(
            file_uri_path("file:///C:/work/shop", Os::Windows).as_deref(),
            Some("C:\\work\\shop")
        );
        assert_eq!(
            file_uri_path(
                "file:///C:/Users/Ann/R&D/Course%20Notes%20-%202026",
                Os::Windows
            )
            .as_deref(),
            Some("C:\\Users\\Ann\\R&D\\Course Notes - 2026")
        );
        assert_eq!(
            file_uri_path("file:///home/ann/caf%C3%A9", Os::Linux).as_deref(),
            Some("/home/ann/café")
        );
        // A lone `%` stays as it is.
        assert_eq!(
            file_uri_path("file:///Users/ann/100%", Os::MacOs).as_deref(),
            Some("/Users/ann/100%")
        );
        for not_a_folder in [
            "https://example.com/x",
            "file://server/share",
            "C:/work",
            "file:///work",
        ] {
            assert_eq!(
                file_uri_path(not_a_folder, Os::Windows),
                None,
                "{not_a_folder}"
            );
        }
    }

    #[test]
    fn the_title_is_read_from_the_top_level_of_an_annotation() {
        assert_eq!(
            pbtxt_title("last_user_view_time:{seconds:1 nanos:2} title:\"Fix the build\""),
            Some("Fix the build".to_string())
        );
        assert_eq!(
            pbtxt_title("title : 'it\\'s \\\"done\\\"\\n'\n"),
            Some("it's \"done\"\n".to_string())
        );
        assert_eq!(
            pbtxt_title(r#"title:"Caf\303\251 \xC3\xA9t\303\251""#),
            Some("Café été".to_string())
        );
        // Not at the top level, or not the field itself: not the title.
        assert_eq!(pbtxt_title("inner:{title:\"no\"} subtitle:\"no\""), None);
        assert_eq!(pbtxt_title("note:\"title:x\""), None);
        assert_eq!(
            pbtxt_title("title:\"unclosed"),
            Some("unclosed".to_string())
        );
        assert_eq!(pbtxt_title(""), None);
    }

    #[test]
    fn a_folder_belongs_to_the_nearest_workspace_above_it() {
        let host = Host::fixture("/home/u", Os::Windows);
        let known = Known {
            folders: vec![
                "C:\\work\\app".to_string(),
                "C:\\work\\app\\packages\\ui".to_string(),
                "C:\\work".to_string(),
            ],
            last_in: HashMap::new(),
            internal: HashSet::new(),
            recorded: HashMap::new(),
        };
        let of = |folder: &str| known.workspace_of(&host, folder).map(String::as_str);
        assert_eq!(of("c:/work/app"), Some("C:\\work\\app"));
        assert_eq!(of("C:\\work\\app\\src\\main"), Some("C:\\work\\app"));
        assert_eq!(
            of("C:\\work\\app\\packages\\ui\\src"),
            Some("C:\\work\\app\\packages\\ui")
        );
        // A name that only starts the same is another folder.
        assert_eq!(of("C:\\work\\application"), Some("C:\\work"));
        assert_eq!(of("D:\\elsewhere"), None);
        assert!(
            is_whole_path("/work/app")
                && is_whole_path("C:\\work")
                && !is_whole_path("app")
                && !is_whole_path("my project")
        );
    }
}
