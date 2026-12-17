//! The Antigravity provider: Google's agent, as a desktop app, an editor and
//! a terminal program (`agy`). The three share one configuration
//! (`~/.gemini/config`) and keep their conversations each in a folder of its
//! own (`~/.gemini/antigravity`, `-ide`, `-cli`).

mod sessions;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use super::kit::scan::Finder;
use super::kit::tool::{Described, Tool};
use super::kit::{At, Kit, Place, Shape, hooks, mcp, pager};
use crate::fsutil::{
    children, content_hash, dir_stats, file_size, name_of, path_string, side_by_side,
};
use crate::host::{Host, ReadError};
use crate::model::{
    Detection, Entity, Kind, Level, ProviderInfo, ScanRequest, Scope, SessionFrom, SessionPage,
    Support, SurfaceDetection, SurfaceInfo,
};
use crate::paths::project_key;
use crate::provider::Provider;
use crate::safety::{FileOp, PlanError};

pub const PROVIDER: &str = "antigravity";
pub const SURFACE: &str = "antigravity";

const READERS: &[&str] = &[SURFACE];

/// The folder each form of Antigravity keeps its conversations in, and what
/// that form is called.
const FORMS: &[(&str, &str)] = &[
    ("antigravity", "Antigravity"),
    ("antigravity-ide", "Antigravity IDE"),
    ("antigravity-cli", "Antigravity CLI"),
];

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
            // The terminal program keeps what was typed, with the folder it was typed in.
            #[derive(serde::Deserialize)]
            struct Typed {
                workspace: String,
            }
            let _ = pager::lines(&dir.join(form).join("history.jsonl"), |line, _| {
                if let Ok(typed) = serde_json::from_slice::<Typed>(line) {
                    add(&mut known.folders, &typed.workspace);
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
    let mut files: Vec<(PathBuf, String, &str)> = Vec::new();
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
                files.push((file, name_of(&conversation), name));
            }
        }
    }
    let infos = side_by_side(&files, |(file, _, _)| {
        pager::remembered(file, sessions::info)
    });
    for ((file, id, form), info) in files.iter().zip(infos) {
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
        // The folder it belongs to: the workspace it was last open in, or the
        // workspace that holds the folder its first command ran in, or that
        // folder itself.
        let ran_in = info.cwd.take().filter(|folder| is_whole_path(folder));
        let workspace = known
            .last_in
            .get(id)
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
        let entity = pager::session_entity(found.host, PROVIDER, READERS, file, &info, project);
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
    use crate::host::Os;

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
