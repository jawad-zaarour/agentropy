//! A provider made from a description.
//!
//! A tool says what it is ([`Tool`]): its name, where it keeps things, how it
//! is detected, and the little that is its own (its sessions). [`Described`]
//! makes a full provider of that: the scan, the reading, every plan and the
//! hand-over to other tools come from the kit.

use std::path::PathBuf;

use super::scan::Finder;
use super::{Kit, find_entity, hooks, mcp, plans};
use crate::host::{Host, Os, ReadError};
use crate::model::{
    Body, Capabilities, Detection, Entity, HookInput, Kind, McpEditDraft, Page, ProviderInfo, Scan,
    ScanRequest, SessionFrom, SessionPage, Support, WatchPath,
};
use crate::paths::project_key;
use crate::provider::{Landing, Provider};
use crate::resume::Resume;
use crate::safety::{Change, ChangePlan, OwnedPaths, PlanError};
use crate::transfer::Portable;

pub(crate) trait Tool: Send + Sync + 'static {
    fn info(&self) -> ProviderInfo;

    /// Which of the tool's surfaces are on this machine.
    fn detect(&self, host: &Host) -> Detection;

    /// The tool described, for a machine.
    fn kit(&self, host: &Host) -> Kit;

    /// How well its conversations can be read.
    fn sessions(&self) -> Support;

    /// What only this tool has: its sessions, the projects it has worked in,
    /// its plugins, the space it takes.
    fn scan_own(&self, _found: &mut Finder<'_>, _request: &ScanRequest) {}

    fn read_session(
        &self,
        _host: &Host,
        _entity: &Entity,
        _from: SessionFrom,
    ) -> Result<SessionPage, ReadError> {
        Err(ReadError::Unsupported(
            "Conversations of this tool cannot be read yet.".to_string(),
        ))
    }

    /// How one of its sessions is resumed. See [`Provider::resume`].
    fn resume(&self, _host: &Host, _entity: &Entity) -> Result<Resume, ReadError> {
        Err(ReadError::Unsupported(
            "Sessions of this tool cannot be resumed from here.".to_string(),
        ))
    }
}

pub(crate) struct Described<T>(pub T);

impl<T: Tool> Described<T> {
    /// A tool that is not on this machine is not looked for: a folder it
    /// shares with another tool would otherwise be listed under its name.
    fn installed(&self, host: &Host) -> bool {
        self.0
            .detect(host)
            .surfaces
            .iter()
            .any(|surface| surface.installed)
    }
}

impl<T: Tool> Provider for Described<T> {
    fn info(&self) -> ProviderInfo {
        self.0.info()
    }

    fn detect(&self, host: &Host) -> Detection {
        self.0.detect(host)
    }

    fn capabilities(&self) -> Capabilities {
        // What a tool can do does not depend on where its files are, so any
        // machine will do to describe it.
        let anywhere = Host::fixture(PathBuf::new(), Os::current());
        self.0.kit(&anywhere).capabilities(self.0.sessions())
    }

    /// What the tool keeps outside the project folders, and the projects it
    /// knows. What is inside them comes from `scan_projects`.
    fn scan(&self, host: &Host, request: &ScanRequest) -> Scan {
        if !self.installed(host) {
            return Scan::default();
        }
        let kit = self.0.kit(host);
        let mut found = Finder::new(&kit, host);
        found.fixed();
        self.0.scan_own(&mut found, request);
        found.own_projects();
        let mut scan = found.finish();
        // A session the tool has open now is marked, for every tool that leaves a sign of it.
        if let Some(open) = kit.session_open {
            for entity in scan.entities.iter_mut().filter(|e| e.kind == Kind::Session) {
                if open(entity)
                    && let Some(attrs) = entity.attrs.as_object_mut()
                {
                    attrs.insert("openNow".to_string(), serde_json::Value::Bool(true));
                }
            }
        }
        scan
    }

    fn scan_projects(&self, host: &Host, projects: &[String]) -> Scan {
        if !self.installed(host) {
            return Scan::default();
        }
        let kit = self.0.kit(host);
        let mut found = Finder::new(&kit, host);
        for raw in projects {
            if let Some(dir) = host.project_dir(raw) {
                found.project(&project_key(raw, host.os), &dir);
            }
        }
        found.finish()
    }

    fn read(&self, host: &Host, entity: &Entity, page: Page) -> Result<Body, ReadError> {
        plans::read(host, entity, page)
    }

    fn read_session(
        &self,
        host: &Host,
        entity: &Entity,
        from: SessionFrom,
    ) -> Result<SessionPage, ReadError> {
        self.0.read_session(host, entity, from)
    }

    fn resume(&self, host: &Host, entity: &Entity) -> Result<Resume, ReadError> {
        self.0.resume(host, entity)
    }

    fn mcp_draft(
        &self,
        host: &Host,
        entity: &Entity,
        entities: &[Entity],
    ) -> Result<McpEditDraft, ReadError> {
        mcp::draft(&self.0.kit(host), host, entity, entities)
    }

    fn hook_draft(
        &self,
        host: &Host,
        entity: &Entity,
        entities: &[Entity],
    ) -> Result<HookInput, ReadError> {
        hooks::draft(&self.0.kit(host), host, entity, entities)
    }

    fn plan(
        &self,
        host: &Host,
        change: &Change,
        entities: &[Entity],
    ) -> Result<ChangePlan, PlanError> {
        let kit = self.0.kit(host);
        let kit = &kit;
        match change {
            Change::CreateSkill {
                scope,
                project,
                slug,
                content,
                extra_files,
                overwrite,
                ..
            } => plans::create_skill(
                kit,
                host,
                entities,
                *scope,
                project.as_deref(),
                slug,
                content,
                extra_files,
                *overwrite,
            ),
            Change::CreateAgent {
                scope,
                project,
                slug,
                content,
                overwrite,
                ..
            } => plans::create_agent(
                kit,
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
            } => plans::create_rule(
                kit,
                host,
                entities,
                *scope,
                project.as_deref(),
                *target,
                relative_name,
                content,
                *overwrite,
            ),
            Change::CreateHook { input, files } => {
                if !files.is_empty() {
                    return Err(PlanError::Unsupported(format!(
                        "A hook that comes with its own script can be installed for Claude Code only. For {}, add the command by hand.",
                        kit.name
                    )));
                }
                hooks::plan_create(kit, host, input, entities)
            }
            Change::UpdateHook { entity_id, input } => hooks::plan_update(
                kit,
                host,
                find_entity(entities, entity_id)?,
                input,
                entities,
            ),
            Change::EditMarkdown {
                entity_id,
                new_text,
                expected_hash,
            } => plans::edit_text(
                kit,
                find_entity(entities, entity_id)?,
                new_text,
                expected_hash,
            ),
            Change::UpsertMcp { input } => mcp::plan_upsert(kit, host, input, entities),
            Change::CopyItem {
                entity_id,
                target_scope,
                target_project,
                new_name,
                overwrite,
                ..
            } => {
                let entity = find_entity(entities, entity_id)?;
                let item = plans::export(kit, host, entity, entities)?;
                let landing = Landing {
                    scope: *target_scope,
                    project: target_project.as_deref(),
                    new_name: new_name.as_deref(),
                    overwrite: *overwrite,
                };
                plans::import(kit, host, &item, landing, entities)
            }
            Change::Delete { entity_ids, .. } => match entity_ids.as_slice() {
                [] => Err(PlanError::NothingToDo("Nothing is selected.".to_string())),
                [id] => plans::delete(kit, host, find_entity(entities, id)?, entities),
                many => plans::delete_many(kit, host, many, entities),
            },
            Change::PromoteSkill { .. } => Err(PlanError::Unsupported(format!(
                "Merging the copies of a skill into one works for Claude's skills. For {}, delete the copies you do not need.",
                kit.name
            ))),
            Change::InstallPlugin { .. } => Err(PlanError::Unsupported(format!(
                "{} installs its plugins itself. Use its own command for that.",
                kit.name
            ))),
            Change::SetEnabled { entity_id, .. } => {
                let entity = find_entity(entities, entity_id)?;
                Err(PlanError::Unsupported(format!(
                    "A {} of {} is switched on and off in {} itself.",
                    match entity.kind {
                        Kind::McpServer => "server",
                        Kind::Plugin => "plugin",
                        _ => "item like this",
                    },
                    kit.name,
                    kit.name
                )))
            }
        }
    }

    fn export(
        &self,
        host: &Host,
        entity: &Entity,
        entities: &[Entity],
    ) -> Result<Portable, PlanError> {
        plans::export(&self.0.kit(host), host, entity, entities)
    }

    fn import(
        &self,
        host: &Host,
        item: &Portable,
        landing: Landing<'_>,
        entities: &[Entity],
    ) -> Result<ChangePlan, PlanError> {
        plans::import(&self.0.kit(host), host, item, landing, entities)
    }

    fn owned_paths(&self, host: &Host, entities: &[Entity]) -> OwnedPaths {
        self.0.kit(host).owned_paths(host, entities)
    }

    fn watch(&self, host: &Host) -> Vec<WatchPath> {
        if self.installed(host) {
            self.0.kit(host).watch()
        } else {
            Vec::new()
        }
    }

    fn fingerprint(&self, host: &Host, entities: &[Entity]) -> String {
        if self.installed(host) {
            self.0.kit(host).fingerprint(host, entities)
        } else {
            String::new()
        }
    }
}
