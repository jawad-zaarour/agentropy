//! The Codex provider: OpenAI's Codex, whose terminal, editor and desktop
//! forms all keep their data in one folder (`~/.codex`).
//!
//! Almost all of it is a description of where Codex keeps things; the kit
//! does the rest. See `docs/storage-layouts.md` for the sources.

mod sessions;

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use super::kit::scan::Finder;
use super::kit::tool::{Described, Tool};
use super::kit::{At, Kit, Place, Shape, docs, hooks, mcp, pager};
use crate::fsutil::{
    children, dir_stats, file_size, files_with_extension, locked_by_another, name_of, path_string,
    side_by_side,
};
use crate::host::{Host, ReadError};
use crate::ids::truncate;
use crate::model::{
    Detection, Entity, Kind, Level, ProviderInfo, ScanRequest, Scope, SessionFrom, SessionPage,
    Status, Support, SurfaceDetection, SurfaceInfo,
};
use crate::provider::Provider;
use crate::resume::{self, Resume};

pub const PROVIDER: &str = "codex";
/// The one surface: every form of Codex reads the same folder.
pub const SURFACE: &str = "codex";

const READERS: &[&str] = &[SURFACE];

/// The Codex provider.
pub fn provider() -> Box<dyn Provider> {
    Box::new(Described(Codex))
}

struct Codex;

/// Where Codex keeps its data on this machine.
struct Layout {
    /// `~/.codex`, or where `CODEX_HOME` points.
    home: PathBuf,
    /// `~/.agents`: skills that every tool following the convention reads.
    agents: PathBuf,
    relocated: bool,
}

impl Layout {
    fn resolve(host: &Host) -> Layout {
        let relocated = host.env("CODEX_HOME").map(PathBuf::from);
        Layout {
            home: relocated
                .clone()
                .unwrap_or_else(|| host.home.join(".codex")),
            agents: host.home.join(".agents"),
            relocated: relocated.is_some(),
        }
    }
}

impl Tool for Codex {
    fn info(&self) -> ProviderInfo {
        ProviderInfo {
            id: PROVIDER.to_string(),
            name: "Codex".to_string(),
            surfaces: vec![SurfaceInfo {
                id: SURFACE.to_string(),
                name: "Codex".to_string(),
            }],
            docs_url: "https://developers.openai.com/codex".to_string(),
        }
    }

    fn detect(&self, host: &Host) -> Detection {
        let layout = Layout::resolve(host);
        let installed = layout.home.is_dir();
        Detection {
            surfaces: vec![SurfaceDetection {
                surface: SURFACE.to_string(),
                installed,
                version: None,
                roots: if installed {
                    vec![path_string(&layout.home)]
                } else {
                    Vec::new()
                },
                notes: if layout.relocated {
                    vec!["Location set by the CODEX_HOME environment variable.".to_string()]
                } else {
                    Vec::new()
                },
            }],
        }
    }

    fn kit(&self, host: &Host) -> Kit {
        let layout = Layout::resolve(host);
        let home = &layout.home;
        let at = |path: PathBuf| At::Path(path);
        let place = |kind, scope, at, shape| Place::new(kind, scope, at, shape, READERS);
        let toml = |depth| Shape::Files {
            extension: "toml",
            depth,
        };
        Kit {
            provider: PROVIDER,
            name: "Codex",
            places: vec![
                // Skills. `~/.agents/skills` is where Codex looks first; its own
                // folder is the older place, which it still reads.
                place(
                    Kind::Skill,
                    Scope::User,
                    at(layout.agents.join("skills")),
                    Shape::Skills,
                )
                .for_new(),
                place(
                    Kind::Skill,
                    Scope::User,
                    at(home.join("skills")),
                    Shape::Skills,
                ),
                place(
                    Kind::Skill,
                    Scope::Builtin,
                    at(home.join("skills").join(".system")),
                    Shape::Skills,
                ),
                place(
                    Kind::Skill,
                    Scope::Project,
                    At::InProject(".agents/skills"),
                    Shape::Skills,
                )
                .for_new(),
                place(
                    Kind::Skill,
                    Scope::Project,
                    At::InProject(".codex/skills"),
                    Shape::Skills,
                ),
                // Subagents, one TOML file each.
                place(Kind::Agent, Scope::User, at(home.join("agents")), toml(1)).for_new(),
                place(
                    Kind::Agent,
                    Scope::Project,
                    At::InProject(".codex/agents"),
                    toml(1),
                )
                .for_new(),
                // Memory.
                place(
                    Kind::Memory,
                    Scope::User,
                    at(home.join("AGENTS.md")),
                    Shape::File,
                )
                .for_new(),
                place(
                    Kind::Memory,
                    Scope::User,
                    at(home.join("AGENTS.override.md")),
                    Shape::File,
                ),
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
                    At::InProject("AGENTS.override.md"),
                    Shape::File,
                ),
                // Custom prompts: the older kind of command. Skills replace them.
                place(
                    Kind::Command,
                    Scope::User,
                    at(home.join("prompts")),
                    Shape::Files {
                        extension: "md",
                        depth: 1,
                    },
                ),
                // Servers and hooks.
                place(
                    Kind::McpServer,
                    Scope::User,
                    at(home.join("config.toml")),
                    Shape::Servers(&mcp::CODEX),
                )
                .for_new(),
                place(
                    Kind::McpServer,
                    Scope::Project,
                    At::InProject(".codex/config.toml"),
                    Shape::Servers(&mcp::CODEX),
                ),
                place(
                    Kind::Hook,
                    Scope::User,
                    at(home.join("hooks.json")),
                    Shape::Hooks(&hooks::CODEX),
                )
                .for_new(),
                place(
                    Kind::Hook,
                    Scope::Project,
                    At::InProject(".codex/hooks.json"),
                    Shape::Hooks(&hooks::CODEX),
                )
                .for_new(),
                place(
                    Kind::Setting,
                    Scope::User,
                    at(home.join("config.toml")),
                    Shape::Settings,
                ),
                place(
                    Kind::Setting,
                    Scope::Project,
                    At::InProject(".codex/config.toml"),
                    Shape::Settings,
                ),
            ],
            roots: vec![home.clone()],
            session_roots: vec![
                (home.join("sessions"), 3),
                (home.join("archived_sessions"), 0),
            ],
            // A session is its one file.
            session_files: Some(|session| vec![PathBuf::from(&session.source.path)]),
            session_open: Some(thread_open),
            project_records: None,
            hook_note: Some(
                "Codex asks you to trust a hook that is new or was changed before it runs it. Open /hooks in Codex to do that.",
            ),
            rule_note: None,
        }
    }

    fn sessions(&self) -> Support {
        Support::Experimental {
            note: "Read with tool calls shortened and thinking left out. The format of Codex's session files is its own and can change in any release.".to_string(),
        }
    }

    fn scan_own(&self, found: &mut Finder<'_>, request: &ScanRequest) {
        let layout = Layout::resolve(found.host);
        let config = docs::load(found.host, &layout.home.join("config.toml"))
            .ok()
            .flatten();
        // The folders Codex was told it may work in.
        for path in config
            .as_ref()
            .and_then(|config| config.get("projects"))
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .map(|(path, _)| path)
        {
            found.note_project(path, "Codex settings");
        }
        if !request.skip_sessions {
            list_sessions(found, &layout);
        }
        list_plugins(found, &layout, config.as_ref());
        found.disk(SURFACE, &layout.home, |_| true);
    }

    fn read_session(
        &self,
        host: &Host,
        entity: &Entity,
        from: SessionFrom,
    ) -> Result<SessionPage, ReadError> {
        pager::read_session(host, entity, from, sessions::read)
    }

    /// `codex resume <id>`. Codex finds the session by its id from any
    /// folder; it is resumed in the one it ran in, when that is still there.
    /// Started elsewhere, Codex asks which folder to use; `-C .` says: this
    /// one, which is the session's own.
    fn resume(&self, host: &Host, entity: &Entity) -> Result<Resume, ReadError> {
        let id = resume::session_id(entity)?;
        let own = resume::own_folder(host, entity);
        let mut args = vec!["resume".to_string(), id.to_string()];
        if own.is_some() {
            args.extend(["-C".to_string(), ".".to_string()]);
        }
        Ok(Resume {
            tool: "Codex".to_string(),
            program: "codex".to_string(),
            args,
            cwd: match own {
                Some(folder) => folder,
                None => resume::folder(host, entity, false)?,
            },
            candidates: Vec::new(),
        })
    }
}

/// Whether a program has the session open now. While Codex has a thread open
/// it keeps `thread-writer-locks/<id>.lock` locked, beside `sessions/`; the
/// lock goes when it ends, even if it crashed. The files stay behind.
fn thread_open(session: &Entity) -> bool {
    let Some(id) = session
        .attrs
        .get("sessionId")
        .and_then(Value::as_str)
        .filter(|id| {
            !id.is_empty()
                && id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        })
    else {
        return false;
    };
    // `<home>/sessions/<year>/<month>/<day>/rollout-….jsonl`, or `<home>/archived_sessions/rollout-….jsonl`.
    let home = Path::new(&session.source.path)
        .ancestors()
        .find(|folder| matches!(name_of(folder).as_str(), "sessions" | "archived_sessions"))
        .and_then(Path::parent);
    home.is_some_and(|home| {
        locked_by_another(&home.join("thread-writer-locks").join(format!("{id}.lock")))
    })
}

/// The names Codex gave its threads, from `session_index.jsonl`: one line per
/// naming (`{"id", "thread_name", "updated_at"}`), so the last line for an id
/// counts. An empty name leaves the thread to be named by its first prompt.
fn thread_names(index: &Path) -> HashMap<String, String> {
    #[derive(serde::Deserialize)]
    struct Named {
        id: String,
        #[serde(default)]
        thread_name: Option<String>,
    }
    let mut names = HashMap::new();
    let _ = pager::lines(index, |line, whole| {
        if !whole {
            return;
        }
        if let Ok(named) = serde_json::from_slice::<Named>(line) {
            match named.thread_name.map(|name| name.trim().to_string()) {
                Some(name) if !name.is_empty() => {
                    names.insert(named.id, name);
                }
                _ => {
                    names.remove(&named.id);
                }
            }
        }
    });
    names
}

/// Every session file: `sessions/<year>/<month>/<day>/rollout-*.jsonl`, and
/// those put aside in `archived_sessions`.
fn list_sessions(found: &mut Finder<'_>, layout: &Layout) {
    let mut files = files_with_extension(&layout.home.join("sessions"), "jsonl", 3);
    let archived = files_with_extension(&layout.home.join("archived_sessions"), "jsonl", 0);
    let first_archived = files.len();
    files.extend(archived);

    let titles = thread_names(&layout.home.join("session_index.jsonl"));
    let infos = side_by_side(&files, |file| pager::remembered(file, sessions::info));
    for (index, (file, info)) in files.iter().zip(infos).enumerate() {
        let Ok(mut info) = info else {
            found.diagnostic(
                Level::Warn,
                "This session file could not be read.",
                Some(file),
            );
            continue;
        };
        if info.id.is_empty() {
            info.id = name_of(file);
        }
        // The name Codex gave the thread, as its own list shows it.
        if let Some(title) = titles.get(&info.id) {
            info.title = Some(truncate(title, 120));
        }
        let size = file_size(file);
        let project = info
            .cwd
            .clone()
            .and_then(|cwd| found.note_session(&cwd, "Codex sessions", size, info.last.as_deref()));
        let mut entity = pager::session_entity(found.host, PROVIDER, READERS, file, &info, project);
        if index >= first_archived {
            entity.attrs["archived"] = json!(true);
        }
        found.out.entities.push(entity);
    }

    // Codex compresses old sessions. They are counted, not read.
    let packed = files_with_extension(&layout.home.join("sessions"), "zst", 3).len()
        + files_with_extension(&layout.home.join("archived_sessions"), "zst", 0).len();
    if packed > 0 {
        found.diagnostic(
            Level::Info,
            format!("{packed} older Codex session(s) are compressed and are not listed."),
            Some(&layout.home.join("sessions")),
        );
    }
}

/// The plugins Codex has installed: `plugins/cache/<marketplace>/<plugin>/<version>/`.
/// They are listed. Installing and removing them is Codex's own business.
fn list_plugins(found: &mut Finder<'_>, layout: &Layout, config: Option<&Value>) {
    let cache = layout.home.join("plugins").join("cache");
    let place = Place::new(
        Kind::Plugin,
        Scope::User,
        At::Path(cache.clone()),
        Shape::Settings,
        READERS,
    );
    for marketplace in children(&cache).into_iter().filter(|path| path.is_dir()) {
        for plugin in children(&marketplace)
            .into_iter()
            .filter(|path| path.is_dir())
        {
            // The newest version is the one in use.
            let Some(version) = children(&plugin).into_iter().rfind(|path| path.is_dir()) else {
                continue;
            };
            let Some(manifest_file) = [
                version.join("plugin.json"),
                version.join(".codex-plugin").join("plugin.json"),
            ]
            .into_iter()
            .find(|file| file.is_file()) else {
                continue;
            };
            let manifest = found
                .host
                .read_json(&manifest_file)
                .ok()
                .flatten()
                .unwrap_or(Value::Null);
            let field = |key: &str| {
                manifest
                    .get(key)
                    .and_then(Value::as_str)
                    .map(str::to_string)
            };
            let name = field("name").unwrap_or_else(|| name_of(&plugin));
            let id = format!("{}@{}", name_of(&plugin), name_of(&marketplace));
            let off = config
                .and_then(|config| config.get("plugins")?.get(&id)?.get("enabled")?.as_bool())
                == Some(false);
            let mut entity = found.entity(&place, None, name, &manifest_file, None);
            entity.description = field("description").map(|text| truncate(&text, 400));
            entity.status = if off {
                Status::Disabled
            } else {
                Status::Active
            };
            entity.size_bytes = dir_stats(&version).bytes;
            entity.attrs = json!({
                "pluginId": id,
                "marketplace": name_of(&marketplace),
                "version": field("version").unwrap_or_else(|| name_of(&version)),
                "installPath": path_string(&version),
            });
            found.out.entities.push(entity);
        }
    }
}
