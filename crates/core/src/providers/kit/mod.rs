//! What tools have in common, written once.
//!
//! Most of what an AI coding tool keeps on disk has one of a few forms: a
//! folder per skill, a file per subagent or command, a memory file, a list of
//! MCP servers or of hooks inside a settings document. A provider says
//! *where* its tool keeps these, as a list of [`Place`]s, and gets from here
//! the scan, the reading, the plans that create, change, copy and remove, and
//! the hand-over to other tools. Only what is truly a tool's own (its
//! sessions, its plugins) is left for the provider to write.
//!
//! Adding a tool is then a matter of describing it: see `providers/codex`.

pub(crate) mod docs;
pub(crate) mod hooks;
pub(crate) mod mcp;
pub(crate) mod pager;
pub(crate) mod plans;
pub(crate) mod scan;
pub(crate) mod tool;

use std::path::{Path, PathBuf};

use crate::fsutil::{children, dir_stats, fnv1a, name_of, path_string};
use crate::host::Host;
use crate::model::{
    Capabilities, Entity, HookHandlerType, Kind, KindCapability, Scope, Support, WatchPath,
};
use crate::safety::{FileOp, OwnedPaths, PlanError};

/// Where a place is.
#[derive(Clone, Debug)]
pub(crate) enum At {
    /// One folder or file on this machine.
    Path(PathBuf),
    /// The same path inside every project folder.
    InProject(&'static str),
}

/// What a place holds, and so how it is read.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Shape {
    /// A folder of skills: each folder in it that holds `SKILL.md` is one.
    Skills,
    /// A folder of items, one file each. `depth` is how many folders down
    /// files are looked for.
    Files {
        extension: &'static str,
        depth: usize,
    },
    /// One file that is one item.
    File,
    /// A document that lists MCP servers.
    Servers(&'static mcp::Flavor),
    /// A document that lists hooks.
    Hooks(&'static hooks::Flavor),
    /// A settings document, listed as itself.
    Settings,
}

/// One place a tool keeps one kind of thing.
#[derive(Clone, Debug)]
pub(crate) struct Place {
    pub kind: Kind,
    pub scope: Scope,
    pub at: At,
    pub shape: Shape,
    /// The surfaces of the tool that read it.
    pub readers: &'static [&'static str],
    /// New items of this kind and scope are written here.
    pub for_new: bool,
}

/// A place inside a folder. A place is spelled `.agents/skills` on every
/// system; the path is built part by part, so that it is written with the
/// machine's own separators and reads as one path.
pub(crate) fn under(dir: &Path, relative: &str) -> PathBuf {
    relative
        .split('/')
        .filter(|part| !part.is_empty())
        .fold(dir.to_path_buf(), |path, part| path.join(part))
}

impl Place {
    pub(crate) fn new(
        kind: Kind,
        scope: Scope,
        at: At,
        shape: Shape,
        readers: &'static [&'static str],
    ) -> Place {
        Place {
            kind,
            scope,
            at,
            shape,
            readers,
            for_new: false,
        }
    }

    /// Mark the place as the one new items go to.
    pub(crate) fn for_new(mut self) -> Place {
        self.for_new = true;
        self
    }

    /// Where the place is, for a project folder when it is inside projects.
    pub(crate) fn path(&self, project_dir: Option<&Path>) -> Option<PathBuf> {
        match (&self.at, project_dir) {
            (At::Path(path), _) => Some(path.clone()),
            (At::InProject(relative), Some(dir)) => Some(under(dir, relative)),
            (At::InProject(_), None) => None,
        }
    }

    fn in_project(&self) -> bool {
        matches!(self.at, At::InProject(_))
    }

    /// True when `file` is this place, or lies in it.
    fn holds(&self, here: &Path, file: &Path) -> bool {
        match self.shape {
            Shape::Skills | Shape::Files { .. } => file.starts_with(here),
            Shape::File | Shape::Servers(_) | Shape::Hooks(_) | Shape::Settings => file == here,
        }
    }
}

/// Finds what a tool keeps about a project besides its sessions, as the steps that remove it.
pub(crate) type ProjectRecords = fn(&Host, &Entity) -> Result<Vec<FileOp>, PlanError>;

/// One tool, described.
pub(crate) struct Kit {
    /// The provider's id, and the tool's name as people say it.
    pub provider: &'static str,
    pub name: &'static str,
    pub places: Vec<Place>,
    /// The tool's own data folders. Plans may write inside them.
    pub roots: Vec<PathBuf>,
    /// Where its sessions are kept, and how many folders deep. A session
    /// that grows is not a change worth a new scan; one that appears or goes is.
    pub session_roots: Vec<(PathBuf, usize)>,
    /// What one session is made of on disk: the files and folders that go to
    /// the trash with it. `None`: sessions of this tool are not removed here.
    pub session_files: Option<fn(&Entity) -> Vec<PathBuf>>,
    /// Whether the tool has a session open now. Asked by the scan, to mark it,
    /// and again by a plan, which leaves an open session alone. `None`: the
    /// tool leaves no sign of it.
    pub session_open: Option<fn(&Entity) -> bool>,
    /// Extra records this tool keeps for a project besides its sessions (such
    /// as workspace entries or prompt history): returns the ops to remove them.
    pub project_records: Option<ProjectRecords>,
    /// Something to say whenever a hook is added or changed.
    pub hook_note: Option<&'static str>,
    /// Something to say when a rule is written without what the tool needs
    /// to apply it.
    pub rule_note: Option<&'static str>,
}

pub(crate) fn find_entity<'a>(entities: &'a [Entity], id: &str) -> Result<&'a Entity, PlanError> {
    entities
        .iter()
        .find(|entity| entity.id == id)
        .ok_or_else(|| {
            PlanError::NothingToDo(
                "This item is no longer in the inventory. Rescan and try again.".to_string(),
            )
        })
}

/// The folder of a project that was found by the scan.
pub(crate) fn project_dir(
    host: &Host,
    project: Option<&str>,
    entities: &[Entity],
) -> Result<PathBuf, PlanError> {
    let key = project.ok_or_else(|| PlanError::Blocked("Choose a project first.".to_string()))?;
    let found = entities
        .iter()
        .find(|entity| entity.kind == Kind::Project && entity.project.as_deref() == Some(key))
        .ok_or_else(|| {
            PlanError::Blocked("The chosen project was not found in the last scan.".to_string())
        })?;
    host.project_dir(&found.source.path).ok_or_else(|| {
        PlanError::Blocked(format!(
            "The project folder ({}) does not exist on disk.",
            found.source.path
        ))
    })
}

impl Kit {
    /// The place a listed item was found in, and where that place is.
    pub(crate) fn place_of(
        &self,
        host: &Host,
        entity: &Entity,
        entities: &[Entity],
    ) -> Option<(&Place, PathBuf)> {
        let file = Path::new(&entity.source.path);
        let dir = project_dir(host, entity.project.as_deref(), entities).ok();
        self.places
            .iter()
            .filter(|place| place.kind == entity.kind)
            .find_map(|place| {
                let here = place.path(dir.as_deref())?;
                place.holds(&here, file).then_some((place, here))
            })
    }

    pub(crate) fn flavor_of(
        &self,
        host: &Host,
        entity: &Entity,
        entities: &[Entity],
    ) -> Option<(&mcp::Flavor, PathBuf)> {
        match self.place_of(host, entity, entities)? {
            (
                Place {
                    shape: Shape::Servers(flavor),
                    ..
                },
                path,
            ) => Some((*flavor, path)),
            _ => None,
        }
    }

    pub(crate) fn hooks_of(
        &self,
        host: &Host,
        entity: &Entity,
        entities: &[Entity],
    ) -> Option<(&hooks::Flavor, PathBuf)> {
        match self.place_of(host, entity, entities)? {
            (
                Place {
                    shape: Shape::Hooks(flavor),
                    ..
                },
                path,
            ) => Some((*flavor, path)),
            _ => None,
        }
    }

    /// Where a new item of a kind goes, for a scope.
    pub(crate) fn landing(
        &self,
        host: &Host,
        kind: Kind,
        scope: Scope,
        project: Option<&str>,
        entities: &[Entity],
    ) -> Result<(&Place, PathBuf), PlanError> {
        if !matches!(scope, Scope::User | Scope::Project) {
            return Err(PlanError::Unsupported(format!(
                "{} keeps what you add for every project (Global) or in one project.",
                self.name
            )));
        }
        let place = self
            .places
            .iter()
            .find(|place| place.kind == kind && place.scope == scope && place.for_new)
            .ok_or_else(|| {
                PlanError::Unsupported(format!(
                    "{} has no place for this kind of item {}.",
                    self.name,
                    if scope == Scope::User {
                        "for every project"
                    } else {
                        "inside a project"
                    }
                ))
            })?;
        let dir = if place.in_project() {
            Some(project_dir(host, project, entities)?)
        } else {
            None
        };
        let path = place
            .path(dir.as_deref())
            .ok_or_else(|| PlanError::Blocked("Choose a project first.".to_string()))?;
        Ok((place, path))
    }

    pub(crate) fn servers_file(
        &self,
        host: &Host,
        scope: Scope,
        project: Option<&str>,
        entities: &[Entity],
    ) -> Result<(&mcp::Flavor, PathBuf), PlanError> {
        match self.landing(host, Kind::McpServer, scope, project, entities)? {
            (
                Place {
                    shape: Shape::Servers(flavor),
                    ..
                },
                path,
            ) => Ok((*flavor, path)),
            _ => Err(PlanError::Unsupported(format!(
                "{} has no file for MCP servers there.",
                self.name
            ))),
        }
    }

    pub(crate) fn hooks_file(
        &self,
        host: &Host,
        scope: Scope,
        project: Option<&str>,
        entities: &[Entity],
    ) -> Result<(&hooks::Flavor, PathBuf), PlanError> {
        match self.landing(host, Kind::Hook, scope, project, entities)? {
            (
                Place {
                    shape: Shape::Hooks(flavor),
                    ..
                },
                path,
            ) => Ok((*flavor, path)),
            _ => Err(PlanError::Unsupported(format!(
                "{} has no file for hooks there.",
                self.name
            ))),
        }
    }

    /// What plans of this tool may touch: its own folders, and inside each
    /// project only the folders and files its places name.
    pub(crate) fn owned_paths(&self, host: &Host, entities: &[Entity]) -> OwnedPaths {
        let mut owned = OwnedPaths {
            roots: self.roots.iter().map(|root| path_string(root)).collect(),
            files: Vec::new(),
            documents: Vec::new(),
        };
        let mut add = |place: &Place, path: PathBuf| match place.shape {
            Shape::Skills | Shape::Files { .. } => owned.roots.push(path_string(&path)),
            Shape::File | Shape::Settings => owned.files.push(path_string(&path)),
            Shape::Servers(_) | Shape::Hooks(_) => {
                owned.files.push(path_string(&path));
                owned.documents.push(path_string(&path));
            }
        };
        for place in self.places.iter().filter(|place| !place.in_project()) {
            if let Some(path) = place.path(None) {
                add(place, path);
            }
        }
        let mut dot_folders: Vec<String> = Vec::new();
        for project in entities
            .iter()
            .filter(|entity| entity.kind == Kind::Project)
        {
            let Some(dir) = host.project_dir(&project.source.path) else {
                continue;
            };
            for place in self.places.iter().filter(|place| place.in_project()) {
                let At::InProject(relative) = place.at else {
                    continue;
                };
                add(place, under(&dir, relative));
                // A place under a dot folder (`.agents/skills`) makes that folder
                // the tool's, so that it can be created: never more of the
                // project than that.
                let mut parts = Path::new(relative).components();
                if let (Some(first), Some(_)) = (parts.next(), parts.next())
                    && first.as_os_str().to_string_lossy().starts_with('.')
                {
                    dot_folders.push(path_string(&dir.join(first.as_os_str())));
                }
            }
        }
        owned.roots.extend(dot_folders);
        owned.roots.sort();
        owned.roots.dedup();
        owned.files.sort();
        owned.files.dedup();
        owned.documents.sort();
        owned.documents.dedup();
        owned
    }

    /// What to watch outside the projects: the tool's own folders.
    pub(crate) fn watch(&self) -> Vec<WatchPath> {
        self.roots
            .iter()
            .map(|root| WatchPath {
                path: path_string(root),
                recursive: true,
                kinds: Kind::ALL.to_vec(),
            })
            .collect()
    }

    /// A short text that changes when something a scan reads was changed.
    /// It looks at sizes and times, never at content. Of the sessions only
    /// the folders count: a folder's time moves when a file is added to it or
    /// taken away, and stands still while a file in it grows.
    pub(crate) fn fingerprint(&self, host: &Host, entities: &[Entity]) -> String {
        fn note(seen: &mut String, path: &Path) {
            let stats = dir_stats(path);
            seen.push_str(&format!(
                "{}|{}|{}|{:?}\n",
                path_string(path),
                stats.bytes,
                stats.files,
                stats.newest
            ));
        }
        fn folders(seen: &mut String, dir: &Path, depth_left: usize) {
            let modified = std::fs::metadata(dir).and_then(|meta| meta.modified()).ok();
            seen.push_str(&format!("{}|{modified:?}\n", name_of(dir)));
            if depth_left > 0 {
                for child in children(dir).into_iter().filter(|child| child.is_dir()) {
                    folders(seen, &child, depth_left - 1);
                }
            }
        }
        let mut seen = String::new();
        for place in self.places.iter().filter(|place| !place.in_project()) {
            if let Some(path) = place.path(None) {
                note(&mut seen, &path);
            }
        }
        for (root, depth) in &self.session_roots {
            folders(&mut seen, root, *depth);
        }
        for project in entities
            .iter()
            .filter(|entity| entity.kind == Kind::Project)
        {
            let Some(dir) = host.project_dir(&project.source.path) else {
                continue;
            };
            for place in self.places.iter().filter(|place| place.in_project()) {
                if let Some(path) = place.path(Some(&dir)) {
                    note(&mut seen, &path);
                }
            }
        }
        fnv1a(&seen)
    }

    /// Where a new item of a kind goes at a scope, as a path to show: from
    /// the home folder (`~/.codex/agents`) or from a project's folder.
    fn new_place(&self, kind: Kind, scope: Scope) -> Option<String> {
        let place = self
            .places
            .iter()
            .find(|place| place.kind == kind && place.scope == scope && place.for_new)?;
        Some(match &place.at {
            At::Path(path) => format!(
                "~/{}",
                path_string(path).replace('\\', "/").trim_start_matches('/')
            ),
            At::InProject(relative) => (*relative).to_string(),
        })
    }

    /// What can be done with each kind of item, worked out from the places.
    /// `sessions` says how conversations can be read.
    pub(crate) fn capabilities(&self, sessions: Support) -> Capabilities {
        let no = |reason: &str| Support::No {
            reason: reason.to_string(),
        };
        let has = |kind: Kind| self.places.iter().any(|place| place.kind == kind);
        let takes_new = |kind: Kind| {
            self.places
                .iter()
                .any(|place| place.kind == kind && place.for_new)
        };
        let kinds = Kind::ALL
            .iter()
            .map(|kind| {
                let file_kind = matches!(kind, Kind::Skill | Kind::Agent | Kind::Command | Kind::Memory);
                let listed = matches!(kind, Kind::McpServer | Kind::Hook);
                let none = || no(&format!("{} has none of these.", self.name));
                KindCapability {
                    kind: *kind,
                    user_place: self.new_place(*kind, Scope::User),
                    project_place: self.new_place(*kind, Scope::Project),
                    read: match kind {
                        Kind::Session => sessions.clone(),
                        Kind::Project | Kind::Plugin => Support::Yes,
                        _ if has(*kind) => Support::Yes,
                        _ => none(),
                    },
                    create: if takes_new(*kind) { Support::Yes } else if has(*kind) { no("Not created here yet.") } else { none() },
                    edit: if (file_kind || listed) && has(*kind) { Support::Yes } else { no("Not editable for this item kind.") },
                    delete: if (file_kind || listed) && has(*kind) {
                        Support::Yes
                    } else if matches!(kind, Kind::Session | Kind::Project) {
                        match self.session_files {
                            Some(_) => Support::Experimental {
                                note: format!(
                                    "The files of a session go to the trash. {} keeps a list of its sessions too, which agentropy does not change.",
                                    self.name
                                ),
                            },
                            None => no(&format!("Sessions of {} are removed in {} itself.", self.name, self.name)),
                        }
                    } else {
                        no("Not removable for this item kind.")
                    },
                }
            })
            .collect();
        // The events of the file new hooks go to.
        let hook_events: Vec<String> = self
            .places
            .iter()
            .find_map(|place| match place.shape {
                Shape::Hooks(flavor) if place.for_new => Some(flavor.events),
                _ => None,
            })
            .map(|events| events.iter().map(|event| (*event).to_string()).collect())
            .unwrap_or_default();
        Capabilities {
            kinds,
            hook_handlers: if hook_events.is_empty() {
                Vec::new()
            } else {
                vec![HookHandlerType::Command]
            },
            hook_events,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kit() -> Kit {
        const READERS: &[&str] = &["tool"];
        Kit {
            provider: "tool",
            name: "Tool",
            places: vec![
                Place::new(
                    Kind::Skill,
                    Scope::User,
                    At::Path(PathBuf::from("/home/.tool/skills")),
                    Shape::Skills,
                    READERS,
                )
                .for_new(),
                Place::new(
                    Kind::Skill,
                    Scope::Project,
                    At::InProject(".agents/skills"),
                    Shape::Skills,
                    READERS,
                )
                .for_new(),
                Place::new(
                    Kind::Memory,
                    Scope::Project,
                    At::InProject("AGENTS.md"),
                    Shape::File,
                    READERS,
                )
                .for_new(),
                Place::new(
                    Kind::McpServer,
                    Scope::User,
                    At::Path(PathBuf::from("/home/.tool/config.toml")),
                    Shape::Servers(&mcp::CODEX),
                    READERS,
                )
                .for_new(),
            ],
            roots: vec![PathBuf::from("/home/.tool")],
            session_roots: Vec::new(),
            session_files: None,
            session_open: None,
            project_records: None,
            hook_note: None,
            rule_note: None,
        }
    }

    #[test]
    fn capabilities_follow_the_places() {
        let caps = kit().capabilities(Support::Yes);
        let of = |kind: Kind| {
            caps.kinds
                .iter()
                .find(|cap| cap.kind == kind)
                .unwrap()
                .clone()
        };
        assert_eq!(of(Kind::Skill).create, Support::Yes);
        assert_eq!(of(Kind::McpServer).delete, Support::Yes);
        // A kind the tool has no place for can be neither read nor made.
        assert!(matches!(of(Kind::Agent).read, Support::No { .. }));
        assert!(matches!(of(Kind::Hook).create, Support::No { .. }));
        assert!(matches!(of(Kind::Session).delete, Support::No { .. }));
        assert_eq!(of(Kind::Project).read, Support::Yes);
    }

    #[test]
    fn a_place_inside_projects_needs_a_project() {
        let kit = kit();
        let place = &kit.places[1];
        assert_eq!(place.path(None), None);
        assert_eq!(
            place.path(Some(Path::new("/work/app"))),
            Some(PathBuf::from("/work/app/.agents/skills"))
        );
        assert!(place.holds(
            Path::new("/work/app/.agents/skills"),
            Path::new("/work/app/.agents/skills/review/SKILL.md")
        ));
        assert!(!place.holds(
            Path::new("/work/app/.agents/skills"),
            Path::new("/work/app/.claude/skills/review/SKILL.md")
        ));
        // One file is only itself.
        let memory = &kit.places[2];
        assert!(memory.holds(
            Path::new("/work/app/AGENTS.md"),
            Path::new("/work/app/AGENTS.md")
        ));
        assert!(!memory.holds(
            Path::new("/work/app/AGENTS.md"),
            Path::new("/work/app/AGENTS.md.bak")
        ));
    }
}
