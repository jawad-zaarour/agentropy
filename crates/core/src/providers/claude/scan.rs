//! The read-only scan of everything Claude Code and the Claude desktop app
//! keep on disk. Nothing in this file writes, and credential files are never
//! opened (see `Host::is_denied`).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Value, json};

use super::hooks::{ACTION_CHARS, handler_summary};
use super::layout::{CLI, DESKTOP, Layout, PROVIDER};
use super::running::live_sessions;
use super::sessions::read_transcript;
use crate::frontmatter;
use crate::fsutil::{
    DirStats, children, dir_content_hash_for_scan, dir_stats, file_size, files_with_extension,
    fnv1a, modified_ms, name_of, path_string, stem_of,
};
use crate::host::{Host, Os};
use crate::mask::{mask_args, sanitize_url};
use crate::model::{
    Diagnostic, DiskEntry, Edge, Entity, Kind, Level, Relation, RunningInstance, Scan, ScanRequest,
    Scope, Source, Status,
};
use crate::paths::{claude_encode, display_path, file_name, project_key};

/// How much of a Markdown file is read to find its front matter.
const FRONT_MATTER_BYTES: u64 = 64 * 1024;

pub(super) fn entity_id(kind: Kind, path: &str, pointer: Option<&str>, os: Os) -> String {
    let key = format!("{}|{}", project_key(path, os), pointer.unwrap_or(""));
    format!("{}:{}", kind.as_str(), fnv1a(&key))
}

pub(super) fn project_id(key: &str) -> String {
    format!("project:{}", fnv1a(key))
}

/// RFC 6901: escape one reference token of a JSON pointer.
pub(super) fn pointer_token(token: &str) -> String {
    token.replace('~', "~0").replace('/', "~1")
}

pub(super) fn truncate(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        text.to_string()
    } else {
        let cut: String = text.chars().take(max_chars).collect();
        format!("{cut}…")
    }
}

/// What is known about one project, gathered from several places.
struct ProjectAcc {
    display: String,
    sources: BTreeSet<&'static str>,
    sessions: u64,
    transcript_bytes: u64,
    last_activity: Option<String>,
    auto_memory: bool,
}

/// Where a group of items comes from.
#[derive(Clone, Copy)]
struct Origin<'a> {
    scope: Scope,
    project: Option<&'a str>,
    plugin: Option<&'a str>,
    status: Status,
}

impl<'a> Origin<'a> {
    fn user() -> Origin<'a> {
        Origin {
            scope: Scope::User,
            project: None,
            plugin: None,
            status: Status::Active,
        }
    }

    fn project(scope: Scope, key: &'a str) -> Origin<'a> {
        Origin {
            scope,
            project: Some(key),
            plugin: None,
            status: Status::Active,
        }
    }
}

pub(super) struct Scanner<'a> {
    host: &'a Host,
    layout: Layout,
    out: Scan,
    projects: BTreeMap<String, ProjectAcc>,
    /// Surfaces that read Claude Code's configuration.
    consumers: Vec<String>,
    enabled_plugins: HashMap<String, bool>,
    /// Sessions that are open right now (a heuristic, see `running.rs`).
    live: Vec<RunningInstance>,
    /// What each session used, to be matched to items once all are known.
    usage: Vec<SessionUse>,
}

/// One thing a session used, as its transcript names it.
struct SessionUse {
    session: String,
    project: Option<String>,
    kind: Kind,
    name: String,
    count: u64,
    /// A subagent type that ships with Claude Code, so no local file defines it.
    built_in: bool,
}

/// An item a session's usage can point at.
struct UseTarget {
    id: String,
    kind: Kind,
    name: String,
    scope: Scope,
    project: Option<String>,
    plugin: Option<String>,
}

/// Find the item a usage name refers to, the way Claude Code would: a name
/// qualified with a plugin (`figma:figma-use`, `plugin:demo:docs`) means that
/// plugin's item; a plain name means the nearest definition, local before
/// project before user before plugin.
fn resolve_use(
    targets: &[UseTarget],
    kind: Kind,
    name: &str,
    project: Option<&str>,
) -> Option<String> {
    let of_kind = || targets.iter().filter(move |target| target.kind == kind);
    if kind == Kind::Plugin {
        return of_kind()
            .find(|target| target.name == name)
            .map(|target| target.id.clone());
    }
    let qualified = name.strip_prefix("plugin:").unwrap_or(name);
    if let Some((plugin, item)) = qualified.split_once(':') {
        let prefix = format!("{plugin}@");
        let from_plugin = of_kind().find(|target| {
            target.scope == Scope::Plugin
                && target.name == item
                && target
                    .plugin
                    .as_deref()
                    .is_some_and(|id| id.starts_with(&prefix))
        });
        if let Some(found) = from_plugin {
            return Some(found.id.clone());
        }
    }
    let rank = |target: &UseTarget| -> Option<u8> {
        let same_project = target.project.is_some() && target.project.as_deref() == project;
        match target.scope {
            Scope::ProjectLocal if same_project => Some(0),
            Scope::Project if same_project => Some(1),
            Scope::User | Scope::Managed if target.project.is_none() => Some(2),
            Scope::Plugin => Some(3),
            _ => None,
        }
    };
    of_kind()
        .filter(|target| target.name == name)
        .filter_map(|target| rank(target).map(|rank| (rank, target)))
        .min_by_key(|(rank, _)| *rank)
        .map(|(_, target)| target.id.clone())
}

impl<'a> Scanner<'a> {
    pub(super) fn new(host: &'a Host) -> Scanner<'a> {
        let layout = Layout::resolve(host);
        let live = live_sessions(host, &layout);
        // The desktop app's Code tab shares settings, memory, skills, hooks,
        // plugins and MCP servers with the CLI.
        let mut consumers = vec![CLI.to_string()];
        if !layout.desktop_dirs.is_empty() {
            consumers.push(DESKTOP.to_string());
        }
        Scanner {
            host,
            layout,
            out: Scan::default(),
            projects: BTreeMap::new(),
            consumers,
            enabled_plugins: HashMap::new(),
            live,
            usage: Vec::new(),
        }
    }

    pub(super) fn run(mut self, request: &ScanRequest) -> Scan {
        let cli_present = self.layout.config_dir.is_dir();
        if !cli_present && self.layout.desktop_dirs.is_empty() {
            return self.out;
        }
        // Measuring folders touches every file under them, and none of the
        // rest waits for it: it runs beside the reading of the configuration.
        let places = DiskPlaces {
            config_dir: self.layout.config_dir.clone(),
            state_file: self.layout.state_file.clone(),
            desktop_dirs: self.layout.desktop_dirs.clone(),
            extra: self.layout.extra_disk_roots.clone(),
        };
        let disk = std::thread::scope(|scope| {
            let measuring = scope.spawn(|| disk_usage(&places));
            if cli_present {
                let state = self.load_state();
                self.projects_from_state(state.as_ref());
                self.projects_from_history();
                self.sessions(request);
                self.settings();
                self.user_items();
                self.plugins();
                self.mcp_from_state(state.as_ref());
                self.project_items();
            }
            self.desktop();
            self.link_usage();
            self.emit_projects();
            measuring.join().unwrap_or_default()
        });
        self.out.disk = disk;
        self.out
    }

    // ---- helpers -----------------------------------------------------------

    fn diagnostic(&mut self, level: Level, message: impl Into<String>, path: Option<&Path>) {
        self.out.diagnostics.push(Diagnostic {
            level,
            provider: PROVIDER.to_string(),
            message: message.into(),
            path: path.map(path_string),
        });
    }

    fn new_entity(
        &self,
        kind: Kind,
        origin: Origin,
        name: impl Into<String>,
        path: &Path,
        pointer: Option<String>,
    ) -> Entity {
        let path_text = path_string(path);
        Entity {
            id: entity_id(kind, &path_text, pointer.as_deref(), self.host.os),
            provider: PROVIDER.to_string(),
            kind,
            scope: origin.scope,
            name: name.into(),
            description: None,
            source: Source {
                path: path_text,
                pointer,
            },
            project: origin.project.map(str::to_string),
            consumers: self.consumers.clone(),
            status: origin.status,
            size_bytes: file_size(path),
            modified_ms: modified_ms(path),
            sensitive: false,
            attrs: match origin.plugin {
                Some(plugin) => json!({ "plugin": plugin }),
                None => json!({}),
            },
        }
    }

    fn set_attr(entity: &mut Entity, key: &str, value: Value) {
        if let Some(map) = entity.attrs.as_object_mut() {
            map.insert(key.to_string(), value);
        }
    }

    /// Read a JSON file, turning problems into diagnostics.
    fn json_file(&mut self, path: &Path) -> Option<Value> {
        match self.host.read_json(path) {
            Ok(value) => value,
            Err(error) => {
                self.diagnostic(
                    Level::Warn,
                    format!("{}: {error}", name_of(path)),
                    Some(path),
                );
                None
            }
        }
    }

    fn front_matter(&self, path: &Path) -> frontmatter::FrontMatter {
        match self.host.read_text(path, FRONT_MATTER_BYTES) {
            Ok((text, _)) => frontmatter::parse(&text),
            Err(_) => frontmatter::FrontMatter::default(),
        }
    }

    /// Record that a project exists, and return its key.
    fn note_project(&mut self, raw: &str, source: &'static str) -> Option<String> {
        let raw = raw.trim();
        if raw.is_empty() {
            return None;
        }
        let key = project_key(raw, self.host.os);
        let os = self.host.os;
        let acc = self
            .projects
            .entry(key.clone())
            .or_insert_with(|| ProjectAcc {
                display: display_path(raw, os),
                sources: BTreeSet::new(),
                sessions: 0,
                transcript_bytes: 0,
                last_activity: None,
                auto_memory: false,
            });
        acc.sources.insert(source);
        Some(key)
    }

    /// The project a transcript folder belongs to, when exactly one known
    /// project encodes to that folder name. The encoding is lossy, so this is
    /// only a fallback for folders whose transcripts carry no `cwd`.
    fn project_for_folder(&self, folder: &str) -> Option<String> {
        let mut matches = self
            .projects
            .iter()
            .filter(|(_, acc)| claude_encode(&acc.display) == folder)
            .map(|(key, _)| key.clone());
        let first = matches.next()?;
        matches.next().is_none().then_some(first)
    }

    // ---- projects ----------------------------------------------------------

    fn load_state(&mut self) -> Option<Value> {
        let path = self.layout.state_file.clone();
        let state = self.json_file(&path)?;

        // Listed so its size and location are visible, but never shown: it
        // holds account identifiers and the first prompt of recent sessions.
        let mut entity =
            self.new_entity(Kind::Setting, Origin::user(), name_of(&path), &path, None);
        entity.sensitive = true;
        entity.description = Some(
            "Global state written by Claude Code: account, MCP servers, per-project state."
                .to_string(),
        );
        let key_count = state.as_object().map_or(0, |o| o.len());
        let project_count = state
            .get("projects")
            .and_then(Value::as_object)
            .map_or(0, |o| o.len());
        entity.attrs = json!({ "keyCount": key_count, "projectEntries": project_count });
        self.out.entities.push(entity);
        Some(state)
    }

    fn projects_from_state(&mut self, state: Option<&Value>) {
        let Some(projects) = state
            .and_then(|s| s.get("projects"))
            .and_then(Value::as_object)
        else {
            return;
        };
        for path in projects.keys() {
            self.note_project(path, "state");
        }
    }

    fn projects_from_history(&mut self) {
        let path = self.layout.config_dir.join("history.jsonl");
        let Ok(file) = fs::File::open(&path) else {
            return;
        };
        let mut seen: BTreeSet<String> = BTreeSet::new();
        for line in BufReader::new(file).split(b'\n').flatten() {
            let Ok(value) = serde_json::from_slice::<HistoryLine>(&line) else {
                continue;
            };
            if let Some(project) = value.project {
                seen.insert(project);
            }
        }
        for project in seen {
            self.note_project(&project, "history");
        }
    }

    fn emit_projects(&mut self) {
        let mut entities = Vec::with_capacity(self.projects.len());
        for (key, acc) in &self.projects {
            let exists = self.host.project_dir(&acc.display).is_some();
            let name = file_name(&acc.display);
            entities.push(Entity {
                id: project_id(key),
                provider: PROVIDER.to_string(),
                kind: Kind::Project,
                scope: Scope::Project,
                name: if name.is_empty() {
                    acc.display.clone()
                } else {
                    name.to_string()
                },
                description: Some(acc.display.clone()),
                source: Source {
                    path: acc.display.clone(),
                    pointer: None,
                },
                project: Some(key.clone()),
                consumers: self.consumers.clone(),
                status: if exists {
                    Status::Active
                } else {
                    Status::Orphaned
                },
                size_bytes: acc.transcript_bytes,
                modified_ms: None,
                sensitive: false,
                attrs: json!({
                    "path": acc.display,
                    "folderExists": exists,
                    "knownFrom": acc.sources,
                    "sessions": acc.sessions,
                    "transcriptBytes": acc.transcript_bytes,
                    "lastActivity": acc.last_activity,
                    "autoMemory": acc.auto_memory,
                    "openSessions": Some(
                        self.live
                            .iter()
                            .filter(|session| session.project.as_deref() == Some(key.as_str()))
                            .count(),
                    )
                    .filter(|open| *open > 0),
                }),
            });
        }

        // Every item that belongs to a project hangs off it in the graph.
        let mut edges = Vec::new();
        for entity in &self.out.entities {
            if let Some(key) = &entity.project {
                edges.push(Edge {
                    from: project_id(key),
                    to: entity.id.clone(),
                    rel: Relation::Contains,
                });
            }
        }
        self.out.edges.extend(edges);
        self.out.entities.extend(entities);
    }

    // ---- sessions and auto memory -------------------------------------------

    fn sessions(&mut self, request: &ScanRequest) {
        let projects_dir = self.layout.config_dir.join("projects");
        let mut bad_lines = 0u64;
        let mut bad_files = 0u64;
        let mut unknown_records = 0u64;
        let mut unknown_types: BTreeSet<String> = BTreeSet::new();

        let folders: Vec<PathBuf> = children(&projects_dir)
            .into_iter()
            .filter(|folder| folder.is_dir())
            .collect();
        let transcripts: Vec<Vec<PathBuf>> = folders
            .iter()
            .map(|folder| {
                children(folder)
                    .into_iter()
                    .filter(|file| name_of(file).ends_with(".jsonl") && file.is_file())
                    .collect()
            })
            .collect();
        // Reading transcripts is most of a scan, and each one is a file of
        // its own: they are read side by side, then used in order below.
        let mut read = if request.skip_sessions {
            Vec::new()
        } else {
            let every: Vec<&PathBuf> = transcripts.iter().flatten().collect();
            side_by_side(&every, |file| read_transcript(file))
        }
        .into_iter();

        for (folder, files) in folders.iter().zip(&transcripts) {
            let folder_name = name_of(folder);
            let mut folder_project: Option<String> = None;

            for file in files {
                let file_name = name_of(file);
                // `<id>.orphaned-<time>-<suffix>.jsonl` is a copy Claude Code set aside.
                let (session_id, set_aside) = match file_name.split_once(".orphaned-") {
                    Some((id, _)) => (id.to_string(), true),
                    None => (stem_of(file), false),
                };
                let short_id: String = session_id.chars().take(8).collect();
                let transcript_bytes = file_size(file);

                let origin = Origin {
                    scope: Scope::Project,
                    project: None,
                    plugin: None,
                    status: if set_aside {
                        Status::Orphaned
                    } else {
                        Status::Active
                    },
                };
                let mut entity = self.new_entity(Kind::Session, origin, short_id, file, None);
                let mut attrs = json!({
                    "sessionId": session_id,
                    "folder": folder_name,
                    "transcriptBytes": transcript_bytes,
                });
                let mut project = None;
                let mut last_timestamp = None;
                // (kind, name as the transcript writes it, count, built in)
                let mut used: Vec<(Kind, String, u64, bool)> = Vec::new();

                if !request.skip_sessions {
                    match read.next().unwrap_or_else(|| read_transcript(file)) {
                        Ok(meta) => {
                            if let Some(cwd) = &meta.cwd {
                                project = self.note_project(cwd, "transcripts");
                            }
                            if let Some(title) = meta.title() {
                                entity.name = truncate(title, 120);
                            }
                            if meta.bad_lines > 0 {
                                bad_lines += meta.bad_lines;
                                bad_files += 1;
                            }
                            unknown_records += meta.unknown_records;
                            unknown_types.extend(meta.unknown_types.iter().cloned());
                            last_timestamp = meta.last_timestamp.clone();
                            let extra = json!({
                                "cwd": meta.cwd,
                                "started": meta.first_timestamp,
                                "lastActivity": meta.last_timestamp,
                                "userMessages": meta.user_messages,
                                "assistantMessages": meta.assistant_messages,
                                "records": meta.records,
                                "unknownRecords": meta.unknown_records,
                                "unreadableLines": meta.bad_lines,
                                "stillBeingWritten": meta.partial_tail,
                                "startedFrom": meta.entrypoint,
                                "toolVersion": meta.version,
                                "gitBranch": meta.git_branch,
                            });
                            merge_objects(&mut attrs, extra);
                            for (kind, uses) in [
                                (Kind::Skill, meta.used_skills),
                                (Kind::McpServer, meta.used_mcp_servers),
                                (Kind::Plugin, meta.used_plugins),
                            ] {
                                used.extend(
                                    uses.into_iter()
                                        .map(|(name, count)| (kind, name, count, false)),
                                );
                            }
                        }
                        Err(error) => {
                            entity.status = Status::Broken;
                            self.diagnostic(
                                Level::Warn,
                                format!("Could not read a transcript: {error}"),
                                Some(file),
                            );
                        }
                    }
                }
                if project.is_none() {
                    project = self.project_for_folder(&folder_name);
                }

                // Subagent transcripts and spilled tool output live next to the file.
                let sidecar = folder.join(&session_id);
                let sidecar_stats = if sidecar.is_dir() {
                    dir_stats(&sidecar)
                } else {
                    DirStats::default()
                };
                let subagents = children(&sidecar.join("subagents"))
                    .iter()
                    .filter(|p| name_of(p).ends_with(".jsonl"))
                    .count();
                merge_objects(
                    &mut attrs,
                    json!({ "sidecarBytes": sidecar_stats.bytes, "subagents": subagents }),
                );
                if self
                    .live
                    .iter()
                    .any(|live| live.session_id.as_deref() == Some(session_id.as_str()))
                {
                    merge_objects(&mut attrs, json!({ "openNow": true }));
                }

                // Each subagent transcript has a small record beside it naming
                // the kind of subagent that ran.
                if !request.skip_sessions {
                    let mut agents: BTreeMap<String, (u64, bool)> = BTreeMap::new();
                    for file in children(&sidecar.join("subagents")) {
                        if !name_of(&file).ends_with(".meta.json") {
                            continue;
                        }
                        let Ok(Some(record)) = self.host.read_json(&file) else {
                            continue;
                        };
                        let Some(agent) = record.get("agentType").and_then(Value::as_str) else {
                            continue;
                        };
                        let built_in = record
                            .get("isBuiltIn")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        agents.entry(agent.to_string()).or_insert((0, built_in)).0 += 1;
                    }
                    used.extend(
                        agents
                            .into_iter()
                            .map(|(name, (count, built_in))| (Kind::Agent, name, count, built_in)),
                    );
                }
                for (kind, name, count, built_in) in used {
                    self.usage.push(SessionUse {
                        session: entity.id.clone(),
                        project: project.clone(),
                        kind,
                        name,
                        count,
                        built_in,
                    });
                }

                entity.size_bytes = transcript_bytes + sidecar_stats.bytes;
                entity.attrs = attrs;
                entity.project = project.clone();
                if let Some(key) = &project
                    && let Some(acc) = self.projects.get_mut(key)
                {
                    acc.sessions += 1;
                    acc.transcript_bytes += entity.size_bytes;
                    if last_timestamp > acc.last_activity {
                        acc.last_activity = last_timestamp;
                    }
                }
                if folder_project.is_none() {
                    folder_project = project;
                }
                self.out.entities.push(entity);
            }

            self.auto_memory(folder, &folder_name, folder_project);
        }

        if bad_lines > 0 {
            self.diagnostic(
                Level::Warn,
                format!(
                    "{bad_lines} transcript line(s) in {bad_files} file(s) are not valid JSON and were skipped."
                ),
                Some(&projects_dir),
            );
        }
        if unknown_records > 0 {
            let names: Vec<String> = unknown_types.into_iter().collect();
            self.diagnostic(
                Level::Info,
                format!(
                    "{unknown_records} transcript record(s) of unrecognised type were skipped ({}). \
                     The transcript format is internal to Claude Code and changes between versions.",
                    names.join(", ")
                ),
                Some(&projects_dir),
            );
        }
    }

    /// Match what each session used to the items found on this machine.
    ///
    /// Every use is listed on the session (`usedSkills`, `usedMcpServers`,
    /// `usedAgents`, `usedPlugins`), with the id of the item when one was
    /// found. A use with no id is something that has no local file: a
    /// claude.ai connector, a built-in subagent, a skill that was removed.
    /// Matched uses also become `Uses` relations.
    fn link_usage(&mut self) {
        let targets: Vec<UseTarget> = self
            .out
            .entities
            .iter()
            .filter(|entity| {
                matches!(
                    entity.kind,
                    Kind::Skill | Kind::McpServer | Kind::Agent | Kind::Plugin
                )
            })
            .map(|entity| UseTarget {
                id: entity.id.clone(),
                kind: entity.kind,
                name: entity.name.clone(),
                scope: entity.scope,
                project: entity.project.clone(),
                plugin: entity
                    .attrs
                    .get("plugin")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            })
            .collect();

        let mut lists: BTreeMap<String, BTreeMap<&'static str, Vec<Value>>> = BTreeMap::new();
        for item in std::mem::take(&mut self.usage) {
            let target = resolve_use(&targets, item.kind, &item.name, item.project.as_deref());
            if let Some(id) = &target {
                self.out.edges.push(Edge {
                    from: item.session.clone(),
                    to: id.clone(),
                    rel: Relation::Uses,
                });
            }
            let list = match item.kind {
                Kind::Skill => "usedSkills",
                Kind::McpServer => "usedMcpServers",
                Kind::Agent => "usedAgents",
                _ => "usedPlugins",
            };
            let mut entry = json!({ "name": item.name, "count": item.count, "id": target });
            if item.built_in {
                merge_objects(&mut entry, json!({ "builtIn": true }));
            }
            lists
                .entry(item.session)
                .or_default()
                .entry(list)
                .or_default()
                .push(entry);
        }
        for entity in &mut self.out.entities {
            if let Some(found) = lists.remove(&entity.id) {
                for (list, entries) in found {
                    Self::set_attr(entity, list, Value::Array(entries));
                }
            }
        }
    }

    /// `projects/<folder>/memory/*.md`: notes Claude Code keeps per repository.
    ///
    /// If two real projects share one lossy folder name, the notes are shown
    /// under the first of them; the `folder` attribute tells the full story.
    fn auto_memory(&mut self, folder: &Path, folder_name: &str, known_project: Option<String>) {
        let memory_dir = folder.join("memory");
        if !memory_dir.is_dir() {
            return;
        }
        let project = known_project.or_else(|| self.project_for_folder(folder_name));
        if let Some(key) = &project
            && let Some(acc) = self.projects.get_mut(key)
        {
            acc.auto_memory = true;
        }
        for file in files_with_extension(&memory_dir, "md", 2) {
            let origin = Origin {
                scope: Scope::Project,
                project: project.as_deref(),
                plugin: None,
                status: Status::Active,
            };
            let mut entity = self.new_entity(Kind::Memory, origin, name_of(&file), &file, None);
            entity.description = Some("Auto memory written by Claude Code".to_string());
            entity.attrs = json!({ "auto": true, "folder": folder_name });
            self.out.entities.push(entity);
        }
    }

    // ---- settings and hooks ---------------------------------------------------

    fn settings(&mut self) {
        let user = self.layout.config_dir.join("settings.json");
        self.settings_file(&user, Origin::user());
        if let Some(managed) = self.layout.managed_dir.clone() {
            let origin = Origin {
                scope: Scope::Managed,
                ..Origin::user()
            };
            self.settings_file(&managed.join("managed-settings.json"), origin);
        }
    }

    fn settings_file(&mut self, path: &Path, origin: Origin) {
        if !path.is_file() {
            return;
        }
        let mut entity = self.new_entity(Kind::Setting, origin, name_of(path), path, None);
        match self.host.read_json(path) {
            Ok(Some(value)) => {
                let keys: Vec<&String> = value
                    .as_object()
                    .map(|o| o.keys().collect())
                    .unwrap_or_default();
                entity.attrs = json!({ "keys": keys });
                if origin.scope == Scope::User
                    && let Some(map) = value.get("enabledPlugins").and_then(Value::as_object)
                {
                    for (id, enabled) in map {
                        if let Some(enabled) = enabled.as_bool() {
                            self.enabled_plugins.insert(id.clone(), enabled);
                        }
                    }
                }
                self.hooks_from(&value, path, origin);
            }
            Ok(None) => return,
            Err(error) => {
                entity.status = Status::Broken;
                self.diagnostic(
                    Level::Warn,
                    format!("{}: {error}", name_of(path)),
                    Some(path),
                );
            }
        }
        self.out.entities.push(entity);
    }

    /// One item per hook handler: `hooks.<Event>[i].hooks[j]`.
    fn hooks_from(&mut self, document: &Value, path: &Path, origin: Origin) -> Vec<String> {
        let mut ids = Vec::new();
        let Some(events) = document.get("hooks").and_then(Value::as_object) else {
            return ids;
        };
        for (event, groups) in events {
            let Some(groups) = groups.as_array() else {
                continue;
            };
            for (group_index, group) in groups.iter().enumerate() {
                let matcher = group.get("matcher").and_then(Value::as_str).unwrap_or("");
                let Some(handlers) = group.get("hooks").and_then(Value::as_array) else {
                    continue;
                };
                for (handler_index, handler) in handlers.iter().enumerate() {
                    let (kind, action) = handler_summary(handler);
                    let pointer = format!(
                        "/hooks/{}/{group_index}/hooks/{handler_index}",
                        pointer_token(event)
                    );
                    let name = if matcher.is_empty() {
                        event.clone()
                    } else {
                        format!("{event} [{matcher}]")
                    };
                    let mut entity = self.new_entity(Kind::Hook, origin, name, path, Some(pointer));
                    entity.size_bytes = 0;
                    entity.description = Some(truncate(&action, 200));
                    Self::set_attr(&mut entity, "event", json!(event));
                    Self::set_attr(&mut entity, "matcher", json!(matcher));
                    Self::set_attr(&mut entity, "type", json!(kind));
                    Self::set_attr(
                        &mut entity,
                        "action",
                        json!(truncate(&action, ACTION_CHARS)),
                    );
                    if let Some(timeout) = handler.get("timeout") {
                        Self::set_attr(&mut entity, "timeout", timeout.clone());
                    }
                    ids.push(entity.id.clone());
                    self.out.entities.push(entity);
                }
            }
        }
        ids
    }

    // ---- memory, skills, commands, agents ------------------------------------

    fn user_items(&mut self) {
        let dir = self.layout.config_dir.clone();
        self.memory_file(&dir.join("CLAUDE.md"), Origin::user(), None);
        self.rules(&dir.join("rules"), Origin::user());
        self.skills_in(&dir.join("skills"), Origin::user());
        self.markdown_items(&dir.join("commands"), Kind::Command, Origin::user());
        self.markdown_items(&dir.join("agents"), Kind::Agent, Origin::user());
    }

    fn memory_file(&mut self, path: &Path, origin: Origin, note: Option<&str>) {
        if !path.is_file() {
            return;
        }
        let mut entity = self.new_entity(Kind::Memory, origin, name_of(path), path, None);
        entity.description = note.map(str::to_string);
        self.out.entities.push(entity);
    }

    fn rules(&mut self, dir: &Path, origin: Origin) {
        for file in files_with_extension(dir, "md", 4) {
            let relative = relative_name(dir, &file, "/");
            let mut entity = self.new_entity(
                Kind::Memory,
                origin,
                format!("rules/{relative}.md"),
                &file,
                None,
            );
            let paths = self.front_matter(&file).get("paths").map(str::to_string);
            entity.description = Some(match &paths {
                Some(paths) => format!("Rule, loaded for paths: {}", truncate(paths, 160)),
                None => "Rule, loaded at launch".to_string(),
            });
            Self::set_attr(&mut entity, "rule", json!(true));
            self.out.entities.push(entity);
        }
    }

    /// A skill is a folder holding `SKILL.md`. Folders can be nested (synced
    /// skills sit one level deeper) and can be symlinks.
    fn skills_in(&mut self, root: &Path, origin: Origin) -> Vec<String> {
        let mut skill_files = Vec::new();
        find_skill_files(root, 3, &mut skill_files);
        let mut ids = Vec::new();
        for skill_md in skill_files {
            let Some(dir) = skill_md.parent() else {
                continue;
            };
            let front = self.front_matter(&skill_md);
            let name = front
                .get("name")
                .map(str::to_string)
                .unwrap_or_else(|| name_of(dir));
            let stats = dir_stats(dir);
            let synced = dir
                .strip_prefix(root)
                .ok()
                .and_then(|relative| relative.components().next())
                .is_some_and(|first| first.as_os_str() == "synced");
            let linked = fs::symlink_metadata(dir).is_ok_and(|m| m.file_type().is_symlink());

            let mut entity = self.new_entity(Kind::Skill, origin, name, &skill_md, None);
            entity.description = front.get("description").map(|d| truncate(d, 400));
            entity.size_bytes = stats.bytes;
            Self::set_attr(&mut entity, "folder", json!(path_string(dir)));
            Self::set_attr(&mut entity, "files", json!(stats.files));
            if !linked && let Some(hash) = dir_content_hash_for_scan(dir, &stats) {
                Self::set_attr(&mut entity, "contentHash", json!(hash));
            }
            if synced {
                Self::set_attr(&mut entity, "syncedFromAccount", json!(true));
            }
            if linked {
                Self::set_attr(&mut entity, "symlink", json!(true));
            }
            ids.push(entity.id.clone());
            self.out.entities.push(entity);
        }
        ids
    }

    /// Commands and agents: one Markdown file each, with YAML front matter.
    fn markdown_items(&mut self, dir: &Path, kind: Kind, origin: Origin) -> Vec<String> {
        let depth = if kind == Kind::Command { 4 } else { 0 };
        let mut ids = Vec::new();
        for file in files_with_extension(dir, "md", depth) {
            let front = self.front_matter(&file);
            let name = match kind {
                // Sub-folders namespace commands: `git/commit.md` is `/git:commit`.
                Kind::Command => relative_name(dir, &file, ":"),
                _ => front
                    .get("name")
                    .map(str::to_string)
                    .unwrap_or_else(|| stem_of(&file)),
            };
            let mut entity = self.new_entity(kind, origin, name, &file, None);
            entity.description = front.get("description").map(|d| truncate(d, 400));
            for key in ["model", "tools", "argument-hint"] {
                if let Some(value) = front.get(key) {
                    Self::set_attr(&mut entity, key, json!(truncate(value, 200)));
                }
            }
            ids.push(entity.id.clone());
            self.out.entities.push(entity);
        }
        ids
    }

    // ---- plugins --------------------------------------------------------------

    fn plugins(&mut self) {
        let plugins_dir = self.layout.config_dir.join("plugins");
        if let Some(record) = self.json_file(&plugins_dir.join("installed_plugins.json"))
            && let Some(installed) = record.get("plugins").and_then(Value::as_object)
        {
            for (id, installs) in installed {
                let installs: Vec<&Value> = match installs {
                    Value::Array(list) => list.iter().collect(),
                    single => vec![single],
                };
                for install in installs {
                    self.recorded_plugin(&plugins_dir, id, install);
                }
            }
        }
        self.synced_plugins(&plugins_dir);
    }

    /// A plugin listed in `installed_plugins.json`.
    fn recorded_plugin(&mut self, plugins_dir: &Path, id: &str, install: &Value) {
        let (name, marketplace) = id.split_once('@').unwrap_or((id, ""));
        let version = install.get("version").and_then(Value::as_str).unwrap_or("");
        let cache_path = plugins_dir
            .join("cache")
            .join(marketplace)
            .join(name)
            .join(version);
        // The recorded path is absolute, so it is stale after a home folder
        // moves; fall back to the documented cache layout.
        let recorded = install
            .get("installPath")
            .and_then(Value::as_str)
            .map(PathBuf::from);
        let root = match recorded {
            Some(path) if !self.host.is_fixture() && path.is_dir() => path,
            _ => cache_path,
        };
        let details = json!({
            "version": version,
            "installScope": install.get("scope"),
            // For a plugin installed for one project: the project's folder.
            "projectPath": install.get("projectPath"),
            "installedAt": install.get("installedAt"),
            "lastUpdated": install.get("lastUpdated"),
        });
        self.plugin_at(&root, id, details);
    }

    /// Plugins synced from the claude.ai account. They live under
    /// `plugins/synced/<account>/<name>~<generation>/` and are *not* listed in
    /// `installed_plugins.json`; Claude Code reports them as `<name>@synced`.
    fn synced_plugins(&mut self, plugins_dir: &Path) {
        for account_dir in children(&plugins_dir.join("synced")) {
            for root in children(&account_dir) {
                let manifest_path = root.join(".claude-plugin").join("plugin.json");
                if !manifest_path.is_file() {
                    continue;
                }
                let manifest = self.host.read_json(&manifest_path).ok().flatten();
                let field = |key: &str| {
                    manifest
                        .as_ref()
                        .and_then(|m| m.get(key))
                        .and_then(Value::as_str)
                        .map(str::to_string)
                };
                let folder = name_of(&root);
                let name = field("name")
                    .unwrap_or_else(|| folder.split('~').next().unwrap_or(&folder).to_string());
                let details = json!({
                    "version": field("version"),
                    "installScope": "synced",
                    "syncedFromAccount": true,
                });
                self.plugin_at(&root, &format!("{name}@synced"), details);
            }
        }
    }

    /// The plugin item itself, plus everything it provides.
    fn plugin_at(&mut self, root: &Path, id: &str, details: Value) {
        let (name, marketplace) = id.split_once('@').unwrap_or((id, ""));
        let exists = root.is_dir();
        let enabled = self.enabled_plugins.get(id).copied();
        let status = if !exists {
            Status::Broken
        } else if enabled == Some(false) {
            Status::Disabled
        } else {
            Status::Active
        };

        let origin = Origin {
            status,
            ..Origin::user()
        };
        let mut entity = self.new_entity(Kind::Plugin, origin, name, root, Some(id.to_string()));
        // One plugin can be installed in several places: for every project,
        // and again for one project. Each install is an item of its own, so
        // each can be told apart and removed. They share the plugin's folder,
        // so the place goes into the id.
        let place = |key: &str| details.get(key).and_then(Value::as_str).unwrap_or("");
        let (install_scope, project_path) = (place("installScope"), place("projectPath"));
        if matches!(install_scope, "project" | "local") {
            entity.id = entity_id(
                Kind::Plugin,
                &entity.source.path,
                Some(&format!(
                    "{id}|{install_scope}|{}",
                    project_key(project_path, self.host.os)
                )),
                self.host.os,
            );
        }
        // What the plugin provides is listed once, under the first of its installs.
        let listed_before = self
            .out
            .entities
            .iter()
            .any(|other| other.kind == Kind::Plugin && other.source.path == entity.source.path);
        let stats = dir_stats(root);
        entity.size_bytes = stats.bytes;
        let manifest = self
            .host
            .read_json(&root.join(".claude-plugin").join("plugin.json"))
            .ok()
            .flatten();
        entity.description = manifest
            .as_ref()
            .and_then(|m| m.get("description"))
            .and_then(Value::as_str)
            .map(|d| truncate(d, 400));
        entity.attrs = json!({
            "pluginId": id,
            "marketplace": marketplace,
            "files": stats.files,
            "enabledInUserSettings": enabled,
        });
        merge_objects(&mut entity.attrs, details);
        let plugin_entity_id = entity.id.clone();
        self.out.entities.push(entity);

        if listed_before {
            return;
        }
        if !exists {
            self.diagnostic(
                Level::Warn,
                format!("Plugin {id} is recorded as installed but its folder is missing."),
                Some(root),
            );
            return;
        }

        let origin = Origin {
            scope: Scope::Plugin,
            project: None,
            plugin: Some(id),
            status: if status == Status::Disabled {
                Status::Disabled
            } else {
                Status::Active
            },
        };
        let mut provided = self.skills_in(&root.join("skills"), origin);
        provided.extend(self.markdown_items(&root.join("commands"), Kind::Command, origin));
        provided.extend(self.markdown_items(&root.join("agents"), Kind::Agent, origin));
        let hooks_file = root.join("hooks").join("hooks.json");
        if let Some(hooks) = self.json_file(&hooks_file) {
            provided.extend(self.hooks_from(&hooks, &hooks_file, origin));
        }
        let mcp_file = root.join(".mcp.json");
        if let Some(document) = self.json_file(&mcp_file) {
            // Plugins may wrap the servers in `mcpServers` or list them at the top level.
            let (servers, prefix) = match document.get("mcpServers") {
                Some(servers) => (servers, "/mcpServers"),
                None => (&document, ""),
            };
            provided.extend(self.mcp_servers(Some(servers), &mcp_file, prefix, origin, None, &[]));
        }
        for item in provided {
            self.out.edges.push(Edge {
                from: plugin_entity_id.clone(),
                to: item,
                rel: Relation::Provides,
            });
        }
    }

    // ---- MCP servers ----------------------------------------------------------

    fn mcp_from_state(&mut self, state: Option<&Value>) {
        let Some(state) = state else { return };
        let path = self.layout.state_file.clone();
        self.mcp_servers(
            state.get("mcpServers"),
            &path,
            "/mcpServers",
            Origin::user(),
            None,
            &[],
        );

        let Some(projects) = state.get("projects").and_then(Value::as_object) else {
            return;
        };
        for (project_path, entry) in projects {
            let Some(key) = self.note_project(project_path, "state") else {
                continue;
            };
            let disabled: Vec<String> = entry
                .get("disabledMcpServers")
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let prefix = format!("/projects/{}/mcpServers", pointer_token(project_path));
            let origin = Origin::project(Scope::ProjectLocal, &key);
            self.mcp_servers(
                entry.get("mcpServers"),
                &path,
                &prefix,
                origin,
                None,
                &disabled,
            );
        }
    }

    /// One item per entry of an `mcpServers` map. Secrets never leave here:
    /// only the *names* of environment variables and headers are kept, and
    /// arguments and URLs are masked.
    fn mcp_servers(
        &mut self,
        servers: Option<&Value>,
        path: &Path,
        pointer_prefix: &str,
        origin: Origin,
        consumers: Option<Vec<String>>,
        disabled: &[String],
    ) -> Vec<String> {
        let mut ids = Vec::new();
        let Some(servers) = servers.and_then(Value::as_object) else {
            return ids;
        };
        for (name, config) in servers {
            if !config.is_object() {
                continue;
            }
            let command = config.get("command").and_then(Value::as_str);
            let url = ["url", "serverUrl", "httpUrl"]
                .iter()
                .find_map(|key| config.get(*key).and_then(Value::as_str))
                .map(sanitize_url);
            let args: Vec<String> = config
                .get("args")
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let args = mask_args(&args);
            let transport =
                config
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or(if command.is_some() {
                        "stdio"
                    } else if url.is_some() {
                        "http"
                    } else {
                        "unknown"
                    });
            let key_names = |field: &str| -> Vec<String> {
                config
                    .get(field)
                    .and_then(Value::as_object)
                    .map(|map| map.keys().cloned().collect())
                    .unwrap_or_default()
            };

            let pointer = format!("{pointer_prefix}/{}", pointer_token(name));
            let mut entity = self.new_entity(Kind::McpServer, origin, name, path, Some(pointer));
            entity.size_bytes = 0;
            if let Some(consumers) = &consumers {
                entity.consumers = consumers.clone();
            }
            if disabled.contains(name)
                || config.get("disabled").and_then(Value::as_bool) == Some(true)
            {
                entity.status = Status::Disabled;
            }
            entity.description = Some(truncate(
                &match (command, &url) {
                    (Some(command), _) => format!("{command} {}", args.join(" ")),
                    (None, Some(url)) => url.clone(),
                    (None, None) => String::new(),
                },
                200,
            ));
            Self::set_attr(&mut entity, "transport", json!(transport));
            Self::set_attr(&mut entity, "command", json!(command));
            Self::set_attr(&mut entity, "args", json!(args));
            Self::set_attr(&mut entity, "url", json!(url));
            Self::set_attr(&mut entity, "envNames", json!(key_names("env")));
            Self::set_attr(&mut entity, "headerNames", json!(key_names("headers")));
            ids.push(entity.id.clone());
            self.out.entities.push(entity);
        }
        ids
    }

    // ---- project-level items ----------------------------------------------------

    fn project_items(&mut self) {
        let known: Vec<(String, String)> = self
            .projects
            .iter()
            .map(|(key, acc)| (key.clone(), acc.display.clone()))
            .collect();
        let config_dir = fs::canonicalize(&self.layout.config_dir).ok();

        for (key, display) in known {
            let Some(dir) = self.host.project_dir(&display) else {
                continue;
            };
            let shared = Origin::project(Scope::Project, &key);
            let local = Origin::project(Scope::ProjectLocal, &key);

            self.memory_file(&dir.join("CLAUDE.md"), shared, None);
            self.memory_file(&dir.join("CLAUDE.local.md"), local, None);
            self.memory_file(
                &dir.join("AGENTS.md"),
                shared,
                Some("Read by Claude Code only when the project has no CLAUDE.md"),
            );
            let mcp_file = dir.join(".mcp.json");
            if let Some(document) = self.json_file(&mcp_file) {
                self.mcp_servers(
                    document.get("mcpServers"),
                    &mcp_file,
                    "/mcpServers",
                    shared,
                    None,
                    &[],
                );
            }

            let dot_claude = dir.join(".claude");
            if !dot_claude.is_dir() {
                continue;
            }
            // When the home folder itself was used as a project, its `.claude`
            // is the user configuration, which is already listed.
            if config_dir.is_some() && fs::canonicalize(&dot_claude).ok() == config_dir {
                continue;
            }
            self.memory_file(&dot_claude.join("CLAUDE.md"), shared, None);
            self.rules(&dot_claude.join("rules"), shared);
            self.skills_in(&dot_claude.join("skills"), shared);
            self.markdown_items(&dot_claude.join("commands"), Kind::Command, shared);
            self.markdown_items(&dot_claude.join("agents"), Kind::Agent, shared);
            self.settings_file(&dot_claude.join("settings.json"), shared);
            self.settings_file(&dot_claude.join("settings.local.json"), local);
        }
    }

    // ---- desktop app --------------------------------------------------------------

    fn desktop(&mut self) {
        for dir in self.layout.desktop_dirs.clone() {
            // `config.json` in this folder holds an OAuth token cache and is
            // deliberately never opened.
            let config = dir.join("claude_desktop_config.json");
            let Some(document) = self.json_file(&config) else {
                continue;
            };
            let desktop_only = vec![DESKTOP.to_string()];

            let mut entity = self.new_entity(
                Kind::Setting,
                Origin::user(),
                name_of(&config),
                &config,
                None,
            );
            entity.consumers = desktop_only.clone();
            let keys: Vec<&String> = document
                .as_object()
                .map(|o| o.keys().collect())
                .unwrap_or_default();
            entity.attrs = json!({ "keys": keys });
            self.out.entities.push(entity);

            self.mcp_servers(
                document.get("mcpServers"),
                &config,
                "/mcpServers",
                Origin::user(),
                Some(desktop_only),
                &[],
            );
        }
    }

    // ---- disk usage -----------------------------------------------------------------
}

/// The folders whose size the overview reports.
struct DiskPlaces {
    config_dir: PathBuf,
    state_file: PathBuf,
    desktop_dirs: Vec<PathBuf>,
    extra: Vec<(&'static str, &'static str, PathBuf)>,
}

fn disk_usage(places: &DiskPlaces) -> Vec<DiskEntry> {
    let mut disk = Vec::new();
    disk_children(&mut disk, CLI, &places.config_dir);

    if places.state_file.is_file() {
        disk.push(DiskEntry {
            surface: CLI.to_string(),
            label: name_of(&places.state_file),
            path: path_string(&places.state_file),
            bytes: file_size(&places.state_file),
            files: 1,
        });
    }
    for dir in &places.desktop_dirs {
        disk_children(&mut disk, DESKTOP, dir);
    }
    for (surface, label, root) in &places.extra {
        if !root.exists() {
            continue;
        }
        let stats = dir_stats(root);
        disk.push(DiskEntry {
            surface: surface.to_string(),
            label: label.to_string(),
            path: path_string(root),
            bytes: stats.bytes,
            files: stats.files,
        });
    }
    disk
}

/// One entry per top-level folder, plus one for the loose files beside them.
/// The folders are measured side by side: one of them is often far larger
/// than the rest, and the others need not wait for it.
fn disk_children(disk: &mut Vec<DiskEntry>, surface: &str, root: &Path) {
    let mut loose = DirStats::default();
    let mut folders = Vec::new();
    for child in children(root) {
        let Ok(meta) = fs::symlink_metadata(&child) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            folders.push(child);
        } else {
            loose.bytes += meta.len();
            loose.files += 1;
        }
    }
    let sizes = side_by_side(&folders, |folder| dir_stats(folder));
    for (folder, stats) in folders.iter().zip(sizes) {
        disk.push(DiskEntry {
            surface: surface.to_string(),
            label: name_of(folder),
            path: path_string(folder),
            bytes: stats.bytes,
            files: stats.files,
        });
    }
    if loose.files > 0 {
        disk.push(DiskEntry {
            surface: surface.to_string(),
            label: "(loose files)".to_string(),
            path: path_string(root),
            bytes: loose.bytes,
            files: loose.files,
        });
    }
}

/// Run `work` on every item, on a few threads, and give the results in the
/// order of the items.
fn side_by_side<T: Sync, R: Send>(items: &[T], work: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let threads = std::thread::available_parallelism()
        .map_or(1, |count| count.get())
        .min(8)
        .min(items.len());
    if threads <= 1 {
        return items.iter().map(work).collect();
    }
    let next = AtomicUsize::new(0);
    let done: Mutex<Vec<Option<R>>> = Mutex::new(items.iter().map(|_| None).collect());
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| {
                loop {
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some(item) = items.get(index) else {
                        break;
                    };
                    let result = work(item);
                    done.lock().unwrap_or_else(|p| p.into_inner())[index] = Some(result);
                }
            });
        }
    });
    done.into_inner()
        .unwrap_or_else(|p| p.into_inner())
        .into_iter()
        .zip(items)
        .map(|(result, item)| result.unwrap_or_else(|| work(item)))
        .collect()
}

#[derive(serde::Deserialize)]
struct HistoryLine {
    #[serde(default)]
    project: Option<String>,
}

fn merge_objects(target: &mut Value, extra: Value) {
    if let (Some(target), Value::Object(extra)) = (target.as_object_mut(), extra) {
        target.extend(extra);
    }
}

/// `dir/a/b.md` relative to `dir`, without the extension, joined by `separator`.
fn relative_name(dir: &Path, file: &Path, separator: &str) -> String {
    let relative = file.strip_prefix(dir).unwrap_or(file).with_extension("");
    relative
        .components()
        .map(|part| part.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join(separator)
}

fn find_skill_files(root: &Path, depth_left: usize, found: &mut Vec<PathBuf>) {
    for child in children(root) {
        // `.trash` and other dot folders are not live skills.
        if name_of(&child).starts_with('.') || !child.is_dir() {
            continue;
        }
        let skill_md = child.join("SKILL.md");
        if skill_md.is_file() {
            found.push(skill_md);
        } else if depth_left > 0 {
            find_skill_files(&child, depth_left - 1, found);
        }
    }
}
