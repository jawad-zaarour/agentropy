//! Handing Claude Code's items to other tools, and taking theirs.
//!
//! What is a file (a skill, a subagent, a command, a memory file) is read and
//! written by the kit every tool shares, given where Claude Code keeps such
//! files. Servers and hooks go through Claude Code's own plans, as they do
//! when they are added by hand.

use std::path::PathBuf;

use super::Own;
use super::layout::{CLI, Layout, PROVIDER};
use super::{hooks, mcp};
use crate::host::Host;
use crate::model::{Entity, Kind, Scope};
use crate::provider::Landing;
use crate::providers::kit::{self, At, Kit, Place, Shape};
use crate::safety::{ChangePlan, PlanError};
use crate::transfer::{HookMoment, Portable};

const NAME: &str = "Claude Code";
const READERS: &[&str] = &[CLI];

/// What Claude Code calls the moments a hook can run at that other tools
/// have too.
const MOMENTS: &[(HookMoment, &str)] = &[
    (HookMoment::SessionStart, "SessionStart"),
    (HookMoment::SessionEnd, "SessionEnd"),
    (HookMoment::BeforePrompt, "UserPromptSubmit"),
    (HookMoment::BeforeTool, "PreToolUse"),
    (HookMoment::AfterTool, "PostToolUse"),
    (HookMoment::AfterAnswer, "Stop"),
    (HookMoment::BeforeCompact, "PreCompact"),
    (HookMoment::Notification, "Notification"),
];

/// How Claude Code writes a server down: an address is `url`, and `type`
/// says whether it is reached over HTTP or SSE.
const SERVERS: kit::mcp::Flavor = kit::mcp::Flavor {
    list: "mcpServers",
    http_key: "url",
    sse_key: "url",
    headers_key: "headers",
};

/// Where Claude Code keeps what another tool can hand it as a file.
fn places(host: &Host) -> Kit {
    let config = Layout::resolve(host).config_dir;
    let at = |path: PathBuf| At::Path(path);
    let place = |kind, scope, at, shape| Place::new(kind, scope, at, shape, READERS).for_new();
    let md = Shape::Files {
        extension: "md",
        depth: 0,
    };
    Kit {
        provider: PROVIDER,
        name: NAME,
        places: vec![
            place(
                Kind::Skill,
                Scope::User,
                at(config.join("skills")),
                Shape::Skills,
            ),
            place(
                Kind::Skill,
                Scope::Project,
                At::InProject(".claude/skills"),
                Shape::Skills,
            ),
            place(Kind::Agent, Scope::User, at(config.join("agents")), md),
            place(
                Kind::Agent,
                Scope::Project,
                At::InProject(".claude/agents"),
                md,
            ),
            place(Kind::Command, Scope::User, at(config.join("commands")), md),
            place(
                Kind::Command,
                Scope::Project,
                At::InProject(".claude/commands"),
                md,
            ),
            place(
                Kind::Memory,
                Scope::User,
                at(config.join("CLAUDE.md")),
                Shape::File,
            ),
            place(
                Kind::Memory,
                Scope::Project,
                At::InProject("CLAUDE.md"),
                Shape::File,
            ),
        ],
        roots: Vec::new(),
        session_roots: Vec::new(),
        session_files: None,
        session_open: None,
        project_records: None,
        hook_note: None,
        rule_note: None,
    }
}

pub(super) fn export(host: &Host, entity: &Entity) -> Result<Portable, PlanError> {
    match entity.kind {
        Kind::McpServer => {
            let server = mcp::read_server_fragment(host, entity).map_err(|error| {
                PlanError::Blocked(format!(
                    "This server's definition could not be read: {error}"
                ))
            })?;
            Ok(Portable::Mcp(kit::mcp::portable(
                &entity.name,
                &server,
                &SERVERS,
            )))
        }
        Kind::Hook => {
            let input = hooks::get_hook_edit_draft(entity)
                .map_err(|error| PlanError::Unsupported(error.to_string()))?;
            Ok(Portable::Hook(kit::hooks::portable(&input, MOMENTS, NAME)?))
        }
        _ => kit::plans::export_file(PROVIDER, host, entity),
    }
}

pub(super) fn import(
    host: &Host,
    item: &Portable,
    landing: Landing<'_>,
    entities: Own<'_>,
) -> Result<ChangePlan, PlanError> {
    match item {
        Portable::Mcp(server) => {
            let mut input = kit::mcp::input_from(server, landing, PROVIDER);
            // Replacing a server of that name is a change to the one that is there.
            if landing.overwrite {
                input.source_entity_id = entities
                    .iter()
                    .find(|entity| {
                        entity.kind == Kind::McpServer
                            && entity.provider == PROVIDER
                            && entity.name == input.name
                            && entity.scope == landing.scope
                            && entity.project.as_deref() == landing.project
                    })
                    .map(|entity| entity.id.clone());
            }
            mcp::plan_upsert(host, &input, entities)
        }
        Portable::Hook(hook) => {
            let input = kit::hooks::input_from(hook, landing, MOMENTS, PROVIDER, NAME)?;
            let mut plan = hooks::plan_create(host, &input, &[], entities)?;
            plan.warnings.insert(0, kit::hooks::HANDED_OVER.to_string());
            Ok(plan)
        }
        _ => kit::plans::import(&places(host), host, item, landing, entities.all()),
    }
}
