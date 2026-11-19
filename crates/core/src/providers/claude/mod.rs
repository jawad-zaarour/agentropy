//! The Claude provider: the Claude Code CLI and the Claude desktop app.

mod discard;
mod forget;
mod layout;
mod mcp;
mod purge;
mod running;
mod scan;
mod sessions;

use std::path::Path;

use crate::fsutil::path_string;
use crate::host::{Host, ReadError};
use crate::mask::mask_json;
use crate::model::{
    Body, Capabilities, Detection, Entity, Kind, KindCapability, Page, ProviderInfo,
    RunningInstance, Scan, ScanRequest, Support, SurfaceDetection, SurfaceInfo, WatchPath,
};
use crate::provider::Provider;
use crate::safety::{Change, ChangePlan, OwnedPaths, PlanError};

use layout::Layout;
pub use layout::{CLI, DESKTOP, PROVIDER};

pub struct ClaudeProvider;

impl Provider for ClaudeProvider {
    fn info(&self) -> ProviderInfo {
        ProviderInfo {
            id: PROVIDER.to_string(),
            name: "Claude".to_string(),
            surfaces: vec![
                SurfaceInfo {
                    id: CLI.to_string(),
                    name: "Claude Code".to_string(),
                },
                SurfaceInfo {
                    id: DESKTOP.to_string(),
                    name: "Claude desktop".to_string(),
                },
            ],
            docs_url: "https://code.claude.com/docs/en/claude-directory".to_string(),
        }
    }

    fn detect(&self, host: &Host) -> Detection {
        let layout = Layout::resolve(host);

        let cli_installed = layout.config_dir.is_dir();
        let mut cli_roots = vec![path_string(&layout.config_dir)];
        if layout.state_file.is_file() {
            cli_roots.push(path_string(&layout.state_file));
        }
        let mut cli_notes = Vec::new();
        if layout.relocated {
            cli_notes
                .push("Location set by the CLAUDE_CONFIG_DIR environment variable.".to_string());
        }

        let desktop_installed = !layout.desktop_dirs.is_empty();
        let mut desktop_notes = Vec::new();
        if desktop_installed {
            desktop_notes.push(
                "Chat conversations are kept with your account, not in local files, so they are not listed."
                    .to_string(),
            );
        }

        Detection {
            surfaces: vec![
                SurfaceDetection {
                    surface: CLI.to_string(),
                    installed: cli_installed,
                    version: None,
                    roots: if cli_installed { cli_roots } else { Vec::new() },
                    notes: cli_notes,
                },
                SurfaceDetection {
                    surface: DESKTOP.to_string(),
                    installed: desktop_installed,
                    version: None,
                    roots: layout
                        .desktop_dirs
                        .iter()
                        .map(|dir| path_string(dir))
                        .collect(),
                    notes: desktop_notes,
                },
            ],
        }
    }

    fn capabilities(&self) -> Capabilities {
        let read_only = || Support::No {
            reason: "Not available in this version; it arrives in v0.2.".to_string(),
        };
        let kinds = Kind::ALL
            .iter()
            .map(|kind| KindCapability {
                kind: *kind,
                read: match kind {
                    Kind::Session => Support::Experimental {
                        note: "Metadata only for now. The transcript format is internal to Claude Code and can change in any release.".to_string(),
                    },
                    _ => Support::Yes,
                },
                create: read_only(),
                edit: read_only(),
                delete: match kind {
                    // Removes Claude Code's records of the project through its
                    // own `claude purge`, after keeping a copy in the trash.
                    Kind::Project => Support::Yes,
                    // Moves the session's files into the trash.
                    Kind::Session => Support::Yes,
                    // Moves the skill folder or the memory file into the trash.
                    Kind::Skill | Kind::Memory => Support::Experimental {
                        note: "Your own skills and memory files. Not what a plugin provides, what is synced from your account, or AGENTS.md.".to_string(),
                    },
                    // Removed by `claude mcp remove`, after keeping the definition.
                    Kind::McpServer => Support::Experimental {
                        note: "Servers set up in Claude Code. Not what a plugin provides or what belongs to the desktop app.".to_string(),
                    },
                    _ => read_only(),
                },
            })
            .collect();
        Capabilities { kinds }
    }

    fn scan(&self, host: &Host, request: &ScanRequest) -> Scan {
        scan::Scanner::new(host).run(request)
    }

    fn read(&self, host: &Host, entity: &Entity, page: Page) -> Result<Body, ReadError> {
        if entity.sensitive {
            return Err(ReadError::Sensitive);
        }
        let path = Path::new(&entity.source.path);
        match entity.kind {
            Kind::Session => Err(ReadError::Unsupported(
                "The session reader arrives in v0.1. Size, dates and message counts are listed above."
                    .to_string(),
            )),
            Kind::Project | Kind::Plugin => Err(ReadError::Unsupported(
                "This item is a folder. Select one of the items inside it to see its content."
                    .to_string(),
            )),
            Kind::Memory | Kind::Skill | Kind::Command | Kind::Agent => {
                let (text, truncated) = host.read_text(path, page.limit)?;
                Ok(Body { text, language: "markdown".to_string(), truncated, masked: false })
            }
            // JSON is never shown raw: it is re-serialised with secrets masked,
            // and narrowed to the fragment that defines this item.
            Kind::Setting | Kind::Hook | Kind::McpServer => {
                let document = host.read_json(path)?.ok_or(ReadError::NotFound)?;
                let mut fragment = match &entity.source.pointer {
                    Some(pointer) => document.pointer(pointer).cloned().ok_or(ReadError::NotFound)?,
                    None => document,
                };
                let masked = mask_json(&mut fragment);
                let text = serde_json::to_string_pretty(&fragment)
                    .map_err(|error| ReadError::Io(error.to_string()))?;
                Ok(Body { text, language: "json".to_string(), truncated: false, masked })
            }
        }
    }

    fn plan(
        &self,
        host: &Host,
        change: &Change,
        entities: &[Entity],
    ) -> Result<ChangePlan, PlanError> {
        let Change::Delete { entity_ids } = change else {
            return Err(PlanError::Unsupported(
                "Creating and editing items arrives in v0.2.".to_string(),
            ));
        };
        let [entity_id] = entity_ids.as_slice() else {
            return Err(PlanError::Unsupported(
                "Delete one item at a time.".to_string(),
            ));
        };
        let entity = entities
            .iter()
            .find(|entity| &entity.id == entity_id)
            .ok_or_else(|| {
                PlanError::NothingToDo(
                    "This item is no longer in the inventory. Rescan and try again.".to_string(),
                )
            })?;
        match entity.kind {
            Kind::Project => purge::plan(host, entity, entities),
            Kind::Session => forget::plan(host, entity),
            Kind::Skill => discard::plan_skill(host, entity, entities),
            Kind::Memory => discard::plan_memory(host, entity),
            Kind::McpServer => mcp::plan_remove(host, entity, entities),
            Kind::Command | Kind::Agent | Kind::Hook | Kind::Plugin | Kind::Setting => {
                Err(PlanError::Unsupported(
                    "This kind of item cannot be deleted in this version yet.".to_string(),
                ))
            }
        }
    }

    fn owned_paths(&self, host: &Host, entities: &[Entity]) -> OwnedPaths {
        // Claude Code's own data folder, and inside each project that still
        // exists only what is Claude Code's: the `.claude` folder and its two
        // memory files. Nothing else in a project is ever moved.
        // `~/.claude.json` and `.mcp.json` are only read (to keep a server's
        // definition); Claude Code itself is the one that changes them.
        let layout = Layout::resolve(host);
        let mut owned = OwnedPaths {
            roots: vec![path_string(&layout.config_dir)],
            files: Vec::new(),
            documents: vec![path_string(&layout.state_file)],
        };
        for project in entities.iter().filter(|e| e.kind == Kind::Project) {
            let Some(dir) = host.project_dir(&project.source.path) else {
                continue;
            };
            owned.roots.push(path_string(&dir.join(".claude")));
            for name in ["CLAUDE.md", "CLAUDE.local.md"] {
                owned.files.push(path_string(&dir.join(name)));
            }
            owned.documents.push(path_string(&dir.join(".mcp.json")));
        }
        owned
    }

    fn running(&self, host: &Host) -> Vec<RunningInstance> {
        running::live_sessions(host, &Layout::resolve(host))
    }

    fn watch(&self, host: &Host) -> Vec<WatchPath> {
        let layout = Layout::resolve(host);
        vec![
            WatchPath {
                path: path_string(&layout.config_dir),
                recursive: true,
                kinds: Kind::ALL.to_vec(),
            },
            WatchPath {
                path: path_string(&layout.state_file),
                recursive: false,
                kinds: vec![Kind::Project, Kind::McpServer, Kind::Setting],
            },
        ]
    }
}
