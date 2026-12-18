//! The Claude provider: the Claude Code CLI and the Claude desktop app.

mod agents;
mod bulk;
mod changes;
mod discard;
mod duplicates;
mod forget;
mod handover;
mod hooks;
mod layout;
mod markdown;
mod mcp;
mod plugins;
mod purge;
mod rules;
mod running;
mod scan;
mod sessions;
mod skills;
mod switches;
mod transcript;

use std::path::Path;

use crate::catalog::Reach;
use crate::fsutil::{content_hash, path_string};
use crate::host::{Host, ReadError};
use crate::mask::mask_json;
use crate::model::{
    Body, Capabilities, CatalogDetail, CatalogItem, Detection, Entity, HookHandlerType, HookInput,
    Kind, KindCapability, McpEditDraft, Page, ProviderInfo, RunningInstance, Scan, ScanRequest,
    SessionFrom, SessionPage, Support, SurfaceDetection, SurfaceInfo, WatchPath,
};
use crate::provider::{Landing, Provider};
use crate::resume::{self, Resume};
use crate::safety::{Change, ChangePlan, OwnedPaths, PlanError};
use crate::transfer::Portable;

pub use duplicates::{analyze_duplicate_skills, diff_skills};
pub use hooks::{HOOK_EVENTS, get_hook_edit_draft};
use layout::Layout;
pub use layout::{CLI, DESKTOP, PROVIDER};
pub use mcp::get_mcp_edit_draft;
pub use transcript::{read_session, read_session_before};

pub struct ClaudeProvider;

/// What a plan of Claude Code's is worked out from: Claude Code's own items,
/// and the projects, which every tool shares. The list a planner is handed
/// holds every tool's items, and the planners here take a session, a skill or
/// a server for one of Claude Code's: a session Codex keeps of a project is
/// not in Claude Code's store, and is not Claude Code's to keep a copy of or
/// to remove. The others are left out as the list is read; nothing is copied.
#[derive(Clone, Copy)]
pub(super) struct Own<'a>(&'a [Entity]);

impl<'a> Own<'a> {
    pub(super) fn of(entities: &'a [Entity]) -> Own<'a> {
        Own(entities)
    }

    /// The whole list, for shared code that tells the tools apart itself.
    pub(super) fn all(self) -> &'a [Entity] {
        self.0
    }

    pub(super) fn iter(self) -> impl Iterator<Item = &'a Entity> {
        self.0
            .iter()
            .filter(|entity| entity.provider == PROVIDER || entity.kind == Kind::Project)
    }
}

/// The plan that removes one item, by its kind.
fn plan_delete_one(
    host: &Host,
    entity: &Entity,
    entities: Own<'_>,
) -> Result<ChangePlan, PlanError> {
    match entity.kind {
        Kind::Project => purge::plan(host, entity, entities),
        Kind::Session => forget::plan(host, entity),
        Kind::Skill => discard::plan_skill(host, entity, entities),
        Kind::Memory => discard::plan_memory(host, entity),
        Kind::Agent => discard::plan_agent(host, entity, entities),
        Kind::Command => discard::plan_command(host, entity),
        Kind::Hook => hooks::plan_delete(entity),
        Kind::McpServer => mcp::plan_remove(host, entity, entities),
        Kind::Plugin => plugins::plan_uninstall(host, entity),
        Kind::Setting => Err(PlanError::Unsupported(
            "This kind of item cannot be deleted in this version yet.".to_string(),
        )),
    }
}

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
        let unsupported = || Support::No {
            reason: "Not editable for this item kind.".to_string(),
        };
        let kinds = Kind::ALL
            .iter()
            .map(|kind| KindCapability {
                kind: *kind,
                user_place: None,
                project_place: None,
                read: match kind {
                    Kind::Session => Support::Experimental {
                        note: "Read a page at a time, with tool calls shortened and thinking left out. The transcript format is internal to Claude Code and can change in any release.".to_string(),
                    },
                    _ => Support::Yes,
                },
                create: match kind {
                    Kind::Skill | Kind::Memory | Kind::Agent | Kind::Hook | Kind::McpServer => {
                        Support::Yes
                    }
                    Kind::Command => Support::Experimental {
                        note: "By copying one, from Claude Code or from another tool. Claude Code itself now writes new ones as skills.".to_string(),
                    },
                    _ => unsupported(),
                },
                edit: match kind {
                    Kind::Skill | Kind::Memory | Kind::Agent | Kind::Command | Kind::McpServer => {
                        Support::Yes
                    }
                    _ => unsupported(),
                },
                delete: match kind {
                    Kind::Project => Support::Yes,
                    Kind::Session => Support::Yes,
                    Kind::Skill | Kind::Memory | Kind::Agent | Kind::Command | Kind::Hook => {
                        Support::Experimental {
                            note: "Your own items. Not what a plugin provides, what is synced from your account, or AGENTS.md.".to_string(),
                        }
                    }
                    Kind::McpServer => Support::Experimental {
                        note: "Servers set up in Claude Code. Not what a plugin provides or what belongs to the desktop app.".to_string(),
                    },
                    Kind::Plugin => Support::Experimental {
                        note: "Uninstalled by Claude Code's own command. Not what your organisation installed.".to_string(),
                    },
                    _ => unsupported(),
                },
            })
            .collect();
        Capabilities {
            kinds,
            hook_events: hooks::HOOK_EVENTS
                .iter()
                .map(|event| (*event).to_string())
                .collect(),
            hook_handlers: vec![
                HookHandlerType::Command,
                HookHandlerType::Http,
                HookHandlerType::Prompt,
                HookHandlerType::Agent,
            ],
        }
    }

    fn scan(&self, host: &Host, request: &ScanRequest) -> Scan {
        scan::Scanner::new(host).run(request)
    }

    fn scan_projects(&self, host: &Host, projects: &[String]) -> Scan {
        scan::Scanner::projects_of_others(host, projects)
    }

    fn read(&self, host: &Host, entity: &Entity, page: Page) -> Result<Body, ReadError> {
        if entity.sensitive {
            return Err(ReadError::Sensitive);
        }
        let path = Path::new(&entity.source.path);
        match entity.kind {
            Kind::Session => Err(ReadError::Unsupported(
                "A conversation is read a page at a time, with the session reader (read_session), not as one text."
                    .to_string(),
            )),
            Kind::Project | Kind::Plugin => Err(ReadError::Unsupported(
                "This item is a folder. Select one of the items inside it to see its content."
                    .to_string(),
            )),
            Kind::Memory | Kind::Skill | Kind::Command | Kind::Agent => {
                let (text, truncated) = host.read_text(path, page.limit)?;
                let (editable, readonly_reason) = if truncated {
                    (false, Some("File exceeds editor size limit.".to_string()))
                } else {
                    match markdown::check_editable(entity) {
                        Ok(()) => (true, None),
                        Err(reason) => (false, Some(reason)),
                    }
                };
                let hash = if truncated {
                    None
                } else {
                    Some(content_hash(&text))
                };
                Ok(Body {
                    text,
                    language: "markdown".to_string(),
                    truncated,
                    masked: false,
                    content_hash: hash,
                    editable,
                    readonly_reason,
                })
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
                Ok(Body {
                    text,
                    language: "json".to_string(),
                    truncated: false,
                    masked,
                    content_hash: None,
                    editable: false,
                    readonly_reason: None,
                })
            }
        }
    }

    fn read_session(
        &self,
        host: &Host,
        entity: &Entity,
        from: SessionFrom,
    ) -> Result<SessionPage, ReadError> {
        match from {
            SessionFrom::Start(offset) => transcript::read_session(host, entity, offset),
            SessionFrom::End(before) => transcript::read_session_before(host, entity, before),
        }
    }

    /// `claude --resume <id>`, in the folder the session ran in: Claude Code
    /// keeps sessions per folder and looks for the id in that folder's only.
    fn resume(&self, host: &Host, entity: &Entity) -> Result<Resume, ReadError> {
        let id = resume::session_id(entity)?;
        resume::not_set_aside(entity)?;
        Ok(Resume {
            tool: "Claude Code".to_string(),
            program: "claude".to_string(),
            args: vec!["--resume".to_string(), id.to_string()],
            cwd: resume::folder(host, entity, true)?,
            candidates: Layout::resolve(host).cli_candidates,
        })
    }

    fn mcp_draft(
        &self,
        host: &Host,
        entity: &Entity,
        _entities: &[Entity],
    ) -> Result<McpEditDraft, ReadError> {
        mcp::get_mcp_edit_draft(host, entity)
    }

    fn hook_draft(
        &self,
        _host: &Host,
        entity: &Entity,
        _entities: &[Entity],
    ) -> Result<HookInput, ReadError> {
        hooks::get_hook_edit_draft(entity)
    }

    fn export(
        &self,
        host: &Host,
        entity: &Entity,
        _entities: &[Entity],
    ) -> Result<Portable, PlanError> {
        handover::export(host, entity)
    }

    fn import(
        &self,
        host: &Host,
        item: &Portable,
        landing: Landing<'_>,
        entities: &[Entity],
    ) -> Result<ChangePlan, PlanError> {
        handover::import(host, item, landing, Own::of(entities))
    }

    fn plan(
        &self,
        host: &Host,
        change: &Change,
        entities: &[Entity],
    ) -> Result<ChangePlan, PlanError> {
        let entities = Own::of(entities);
        let find_entity = |id: &str| {
            entities.iter().find(|e| e.id == id).ok_or_else(|| {
                PlanError::NothingToDo(
                    "This item is no longer in the inventory. Rescan and try again.".to_string(),
                )
            })
        };

        match change {
            Change::CreateSkill {
                scope,
                project,
                slug,
                content,
                extra_files,
                overwrite,
                ..
            } => skills::plan_create(
                host,
                entities,
                skills::SkillCreateRequest {
                    scope: *scope,
                    project: project.as_deref(),
                    slug,
                    content,
                    extra_files,
                    overwrite: *overwrite,
                },
            ),
            Change::CreateAgent {
                scope,
                project,
                slug,
                content,
                overwrite,
                ..
            } => agents::plan_create(
                host,
                entities,
                *scope,
                project.as_deref(),
                slug,
                content,
                *overwrite,
            ),
            Change::CreateRule {
                scope,
                project,
                target,
                relative_name,
                content,
                overwrite,
                ..
            } => rules::plan_create(
                host,
                entities,
                rules::RuleRequest {
                    scope: *scope,
                    project: project.as_deref(),
                    target: *target,
                    relative_name,
                    content,
                    overwrite: *overwrite,
                },
            ),
            Change::CreateHook { input, files } => hooks::plan_create(host, input, files, entities),
            Change::InstallPlugin {
                plugin_id,
                scope,
                project,
                ..
            } => plugins::plan_install(host, plugin_id, *scope, project.as_deref(), entities),
            Change::UpdateHook { entity_id, input } => {
                let entity = find_entity(entity_id)?;
                if entity.kind != Kind::Hook {
                    return Err(PlanError::Unsupported("Item is not a hook.".to_string()));
                }
                hooks::plan_update(entity, input)
            }
            Change::EditMarkdown {
                entity_id,
                new_text,
                expected_hash,
            } => {
                let entity = find_entity(entity_id)?;
                markdown::plan_edit(entity, new_text, expected_hash)
            }
            Change::UpsertMcp { input } => mcp::plan_upsert(host, input, entities),
            Change::CopyItem {
                entity_id,
                target_scope,
                target_project,
                new_name,
                overwrite,
                ..
            } => {
                let entity = find_entity(entity_id)?;
                match entity.kind {
                    Kind::Skill => skills::plan_copy(
                        host,
                        entities,
                        entity,
                        *target_scope,
                        target_project.as_deref(),
                        new_name.as_deref(),
                        *overwrite,
                    ),
                    Kind::Agent => agents::plan_copy(
                        host,
                        entities,
                        entity,
                        *target_scope,
                        target_project.as_deref(),
                        new_name.as_deref(),
                        *overwrite,
                    ),
                    Kind::Memory => rules::plan_copy(
                        host,
                        entities,
                        entity,
                        *target_scope,
                        target_project.as_deref(),
                        new_name.as_deref(),
                        *overwrite,
                    ),
                    Kind::McpServer => mcp::plan_copy(
                        host,
                        entities,
                        entity,
                        *target_scope,
                        target_project.as_deref(),
                        new_name.as_deref(),
                        *overwrite,
                    ),
                    Kind::Hook => hooks::plan_copy(
                        host,
                        entities,
                        entity,
                        *target_scope,
                        target_project.as_deref(),
                    ),
                    // A command is one file: it is copied the way one from another tool is taken.
                    Kind::Command => handover::import(
                        host,
                        &handover::export(host, entity)?,
                        Landing {
                            scope: *target_scope,
                            project: target_project.as_deref(),
                            new_name: new_name.as_deref(),
                            overwrite: *overwrite,
                        },
                        entities,
                    ),
                    _ => Err(PlanError::Unsupported(
                        "Copying is supported for skills, MCP servers, agents, commands, hooks, and rules/memory."
                            .to_string(),
                    )),
                }
            }
            Change::PromoteSkill {
                source_entity_id,
                duplicate_entity_ids,
                overwrite_global,
            } => skills::plan_promote(
                host,
                entities,
                source_entity_id,
                duplicate_entity_ids,
                *overwrite_global,
            ),
            Change::Delete { entity_ids, .. } => match entity_ids.as_slice() {
                [] => Err(PlanError::NothingToDo("Nothing is selected.".to_string())),
                [entity_id] => plan_delete_one(host, find_entity(entity_id)?, entities),
                many => bulk::plan_delete_many(host, many, entities),
            },
            Change::SetEnabled { entity_id, enabled } => {
                let entity = find_entity(entity_id)?;
                match entity.kind {
                    Kind::Plugin => switches::plan_plugin(host, entity, *enabled),
                    _ => Err(PlanError::Unsupported(
                        "Only plugins can be switched on and off here in this version.".to_string(),
                    )),
                }
            }
        }
    }

    fn owned_paths(&self, host: &Host, entities: &[Entity]) -> OwnedPaths {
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
            let mcp_path = path_string(&dir.join(".mcp.json"));
            owned.documents.push(mcp_path);
        }
        owned
    }

    fn running(&self, host: &Host) -> Vec<RunningInstance> {
        running::live_sessions(host, &Layout::resolve(host))
    }

    fn fingerprint(&self, host: &Host, entities: &[Entity]) -> String {
        changes::fingerprint(host, entities)
    }

    fn plugin_search(
        &self,
        host: &Host,
        query: &str,
        reach: Reach,
    ) -> Result<Vec<CatalogItem>, String> {
        plugins::search(host, query, reach)
    }

    fn plugin_detail(&self, host: &Host, item: &CatalogItem) -> Result<CatalogDetail, String> {
        plugins::detail(host, item)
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
