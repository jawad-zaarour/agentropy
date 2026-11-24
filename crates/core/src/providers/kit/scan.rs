//! The read-only scan of what a tool's places hold. Nothing here writes or
//! starts a program, and credential files are never opened
//! (see `Host::is_denied`).

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use serde_json::{Value, json};

use super::{At, Kit, Place, Shape, docs, hooks, mcp};
use crate::frontmatter;
use crate::fsutil::{
    children, dir_content_hash_for_scan, dir_stats, file_size, files_with_extension, modified_ms,
    name_of, path_string, side_by_side, stem_of,
};
use crate::host::Host;
use crate::ids::{entity_id, pointer_token, project_id, truncate};
use crate::model::{
    Diagnostic, DiskEntry, Edge, Entity, Kind, Level, Relation, Scan, Scope, Source, Status,
};
use crate::paths::{display_path, file_name, project_key};

/// How much of a file is read to find its name and description.
const HEAD_BYTES: u64 = 64 * 1024;

/// What is known about one project folder the tool has worked in.
#[derive(Default)]
struct Known {
    display: String,
    sources: Vec<String>,
    sessions: u64,
    transcript_bytes: u64,
    last_activity: Option<String>,
}

pub(crate) struct Finder<'a> {
    pub kit: &'a Kit,
    pub host: &'a Host,
    pub out: Scan,
    projects: BTreeMap<String, Known>,
}

/// `git/commit.toml` under `commands` is `git:commit`.
fn relative_name(root: &Path, file: &Path, separator: &str) -> String {
    let relative = file.strip_prefix(root).unwrap_or(file).with_extension("");
    relative
        .components()
        .map(|part| part.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join(separator)
}

impl<'a> Finder<'a> {
    pub(crate) fn new(kit: &'a Kit, host: &'a Host) -> Finder<'a> {
        Finder {
            kit,
            host,
            out: Scan::default(),
            projects: BTreeMap::new(),
        }
    }

    /// A folder the tool has worked in. `source` says where that is known
    /// from. Gives the project's key.
    pub(crate) fn note_project(&mut self, raw_path: &str, source: &str) -> Option<String> {
        let raw = raw_path.trim();
        if raw.is_empty() {
            return None;
        }
        let key = project_key(raw, self.host.os);
        let known = self.projects.entry(key.clone()).or_default();
        if known.display.is_empty() {
            known.display = display_path(raw, self.host.os);
        }
        if !known.sources.iter().any(|seen| seen == source) {
            known.sources.push(source.to_string());
        }
        Some(key)
    }

    /// A session that ran in a folder: it counts for the folder's project.
    pub(crate) fn note_session(
        &mut self,
        raw_path: &str,
        source: &str,
        bytes: u64,
        last: Option<&str>,
    ) -> Option<String> {
        let key = self.note_project(raw_path, source)?;
        if let Some(known) = self.projects.get_mut(&key) {
            known.sessions += 1;
            known.transcript_bytes += bytes;
            if let Some(last) = last
                && known
                    .last_activity
                    .as_deref()
                    .is_none_or(|seen| seen < last)
            {
                known.last_activity = Some(last.to_string());
            }
        }
        Some(key)
    }

    /// What takes up space in one of the tool's folders: each folder in it
    /// that `mine` accepts, and its loose files as one entry.
    pub(crate) fn disk(&mut self, surface: &str, root: &Path, mine: impl Fn(&str) -> bool) {
        let mut folders = Vec::new();
        let (mut loose_bytes, mut loose_files) = (0u64, 0u64);
        for child in children(root) {
            if !mine(&name_of(&child)) {
                continue;
            }
            if child.is_dir() {
                folders.push(child);
            } else {
                loose_bytes += file_size(&child);
                loose_files += 1;
            }
        }
        let sizes = side_by_side(&folders, |folder| dir_stats(folder));
        for (folder, stats) in folders.iter().zip(sizes) {
            self.out.disk.push(DiskEntry {
                surface: surface.to_string(),
                label: name_of(folder),
                path: path_string(folder),
                bytes: stats.bytes,
                files: stats.files,
            });
        }
        if loose_files > 0 {
            self.out.disk.push(DiskEntry {
                surface: surface.to_string(),
                label: "(loose files)".to_string(),
                path: path_string(root),
                bytes: loose_bytes,
                files: loose_files,
            });
        }
    }

    /// The scan, with the projects that were noted and the edges of the map.
    pub(crate) fn finish(mut self) -> Scan {
        let mut readers: Vec<String> = Vec::new();
        for reader in self
            .kit
            .places
            .iter()
            .flat_map(|place| place.readers.iter())
        {
            if !readers.iter().any(|seen| seen == reader) {
                readers.push((*reader).to_string());
            }
        }
        for (key, known) in std::mem::take(&mut self.projects) {
            let exists = self.host.project_dir(&known.display).is_some();
            let name = file_name(&known.display);
            self.out.entities.push(Entity {
                id: project_id(&key),
                provider: self.kit.provider.to_string(),
                kind: Kind::Project,
                scope: Scope::Project,
                name: if name.is_empty() {
                    known.display.clone()
                } else {
                    name.to_string()
                },
                description: Some(known.display.clone()),
                source: Source {
                    path: known.display.clone(),
                    pointer: None,
                },
                project: Some(key),
                consumers: readers.clone(),
                status: if exists {
                    Status::Active
                } else {
                    Status::Orphaned
                },
                size_bytes: known.transcript_bytes,
                modified_ms: None,
                sensitive: false,
                attrs: json!({
                    "path": known.display,
                    "folderExists": exists,
                    "knownFrom": known.sources,
                    "sessions": known.sessions,
                    "transcriptBytes": known.transcript_bytes,
                    "lastActivity": known.last_activity,
                }),
            });
        }
        self.link_projects();
        self.out
    }

    pub(crate) fn diagnostic(
        &mut self,
        level: Level,
        message: impl Into<String>,
        path: Option<&Path>,
    ) {
        self.out.diagnostics.push(Diagnostic {
            level,
            provider: self.kit.provider.to_string(),
            message: message.into(),
            path: path.map(path_string),
        });
    }

    /// Everything the tool keeps outside the projects.
    pub(crate) fn fixed(&mut self) {
        for place in &self.kit.places {
            if let At::Path(path) = &place.at {
                self.place(place, path, None);
            }
        }
    }

    /// Look into every project folder the tool named itself.
    pub(crate) fn own_projects(&mut self) {
        let named: Vec<(String, String)> = self
            .projects
            .iter()
            .map(|(key, known)| (key.clone(), known.display.clone()))
            .collect();
        for (key, display) in named {
            if let Some(dir) = self.host.project_dir(&display) {
                self.project(&key, &dir);
            }
        }
    }

    /// Everything the tool's places hold inside one project folder.
    pub(crate) fn project(&mut self, key: &str, dir: &Path) {
        for place in &self.kit.places {
            if let At::InProject(relative) = place.at {
                self.place(place, &super::under(dir, relative), Some(key));
            }
        }
    }

    /// Hang every item that belongs to a project on it, for the map.
    fn link_projects(&mut self) {
        let edges: Vec<Edge> = self
            .out
            .entities
            .iter()
            .filter(|entity| entity.kind != Kind::Project)
            .filter_map(|entity| {
                Some(Edge {
                    from: project_id(entity.project.as_deref()?),
                    to: entity.id.clone(),
                    rel: Relation::Contains,
                })
            })
            .collect();
        self.out.edges.extend(edges);
    }

    pub(crate) fn entity(
        &self,
        place: &Place,
        project: Option<&str>,
        name: impl Into<String>,
        path: &Path,
        pointer: Option<String>,
    ) -> Entity {
        let path_text = path_string(path);
        Entity {
            id: entity_id(place.kind, &path_text, pointer.as_deref(), self.host.os),
            provider: self.kit.provider.to_string(),
            kind: place.kind,
            scope: place.scope,
            name: name.into(),
            description: None,
            source: Source {
                path: path_text,
                pointer,
            },
            project: project.map(str::to_string),
            consumers: place
                .readers
                .iter()
                .map(|reader| (*reader).to_string())
                .collect(),
            status: Status::Active,
            size_bytes: file_size(path),
            modified_ms: modified_ms(path),
            sensitive: false,
            attrs: json!({}),
        }
    }

    fn place(&mut self, place: &Place, path: &Path, project: Option<&str>) {
        match place.shape {
            Shape::Skills => self.skills(place, path, project),
            Shape::Files { extension, depth } => self.files(place, path, project, extension, depth),
            Shape::File => {
                if path.is_file() {
                    let entity = self.entity(place, project, name_of(path), path, None);
                    self.out.entities.push(entity);
                }
            }
            Shape::Servers(flavor) => self.servers(place, path, project, flavor),
            Shape::Hooks(flavor) => self.hooks(place, path, project, flavor),
            Shape::Settings => {
                if path.is_file() {
                    let mut entity = self.entity(place, project, name_of(path), path, None);
                    entity.description = Some(format!("{} settings", self.kit.name));
                    self.out.entities.push(entity);
                }
            }
        }
    }

    fn head(&self, path: &Path) -> String {
        self.host
            .read_text(path, HEAD_BYTES)
            .map(|(text, _)| text)
            .unwrap_or_default()
    }

    /// A skill is a folder holding `SKILL.md`. A folder whose name starts
    /// with a dot holds something else (the skills a tool ships with).
    fn skills(&mut self, place: &Place, root: &Path, project: Option<&str>) {
        for dir in children(root) {
            let skill_md = dir.join("SKILL.md");
            if name_of(&dir).starts_with('.') || !skill_md.is_file() {
                continue;
            }
            let front = frontmatter::parse(&self.head(&skill_md));
            let stats = dir_stats(&dir);
            let linked = fs::symlink_metadata(&dir).is_ok_and(|meta| meta.file_type().is_symlink());
            let name = front
                .get("name")
                .map(str::to_string)
                .unwrap_or_else(|| name_of(&dir));
            let mut entity = self.entity(place, project, name, &skill_md, None);
            entity.description = front.get("description").map(|text| truncate(text, 400));
            entity.size_bytes = stats.bytes;
            entity.attrs = json!({ "folder": path_string(&dir), "files": stats.files });
            if linked {
                entity.attrs["symlink"] = json!(true);
            } else if let Some(hash) = dir_content_hash_for_scan(&dir, &stats) {
                entity.attrs["contentHash"] = json!(hash);
            }
            self.out.entities.push(entity);
        }
    }

    /// Subagents, commands and rules: one file each, in Markdown with front
    /// matter or in TOML.
    fn files(
        &mut self,
        place: &Place,
        root: &Path,
        project: Option<&str>,
        extension: &str,
        depth: usize,
    ) {
        for file in files_with_extension(root, extension, depth) {
            // In a folder of its own, a subagent is the file `agent.md`: what
            // lies beside it belongs to it.
            if place.kind == Kind::Agent && file.parent() != Some(root) && stem_of(&file) != "agent"
            {
                continue;
            }
            let text = self.head(&file);
            let (named, description, extra) = if extension == "toml" {
                let parsed = docs::parse(&file, &text).unwrap_or(Value::Null);
                let field = |key: &str| parsed.get(key).and_then(Value::as_str).map(str::to_string);
                (
                    field("name"),
                    field("description"),
                    field("model").map(|model| ("model", model)),
                )
            } else {
                let front = frontmatter::parse(&text);
                let field = |key: &str| front.get(key).map(str::to_string);
                let extra = ["trigger", "model"]
                    .iter()
                    .find_map(|key| Some((*key, field(key)?)));
                (field("name"), field("description"), extra)
            };
            let name = match place.kind {
                // Folders give commands their namespace: `git/commit` is `/git:commit`.
                Kind::Command => relative_name(root, &file, ":"),
                Kind::Memory => format!(
                    "{}/{}.{extension}",
                    name_of(root),
                    relative_name(root, &file, "/")
                ),
                // `<name>/agent.md` is the subagent `<name>`.
                _ => named.unwrap_or_else(|| match stem_of(&file).as_str() {
                    "agent" => file.parent().map(name_of).unwrap_or_default(),
                    stem => stem.to_string(),
                }),
            };
            let mut entity = self.entity(place, project, name, &file, None);
            entity.description = description.map(|text| truncate(&text, 400));
            if let Some((key, value)) = extra {
                entity.attrs[key] = json!(truncate(&value, 200));
            }
            if place.kind == Kind::Memory {
                entity.attrs["rule"] = json!(true);
                if entity.description.is_none() {
                    entity.description = Some("Rule".to_string());
                }
            }
            self.out.entities.push(entity);
        }
    }

    /// A document as a value, with a note for the user when it cannot be read.
    fn document(&mut self, path: &Path) -> Option<Value> {
        match docs::load(self.host, path) {
            Ok(document) => document,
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

    fn servers(&mut self, place: &Place, path: &Path, project: Option<&str>, flavor: &mcp::Flavor) {
        let Some(document) = self.document(path) else {
            return;
        };
        for (name, server) in mcp::servers(&document, flavor) {
            let listed = mcp::listed(server, flavor);
            let pointer = format!("/{}/{}", flavor.list, pointer_token(name));
            let mut entity = self.entity(place, project, name, path, Some(pointer));
            entity.size_bytes = 0;
            entity.description = Some(listed.description);
            entity.status = listed.status;
            entity.attrs = listed.attrs;
            self.out.entities.push(entity);
        }
    }

    fn hooks(&mut self, place: &Place, path: &Path, project: Option<&str>, flavor: &hooks::Flavor) {
        let Some(document) = self.document(path) else {
            return;
        };
        for hook in hooks::listed(&document, flavor) {
            let mut entity = self.entity(place, project, hook.name, path, Some(hook.pointer));
            entity.size_bytes = 0;
            entity.description = Some(hook.description);
            entity.status = hook.status;
            entity.attrs = hook.attrs;
            self.out.entities.push(entity);
        }
    }
}
