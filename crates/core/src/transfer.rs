//! Handing an item from one tool to another, and sending each change to the
//! tool it is for.
//!
//! Tools write the same things down differently: a subagent is Markdown in
//! one and TOML in the next, a remote server's address is `url` here and
//! `serverUrl` there. So an item never goes from one tool's form straight
//! into another's. The tool it comes from gives it in a form that says only
//! what it *is* ([`Portable`]), and the tool it goes to writes that in its own
//! way. With three tools that is three readers and three writers, not six
//! converters; a fourth tool adds one of each.

use std::fmt;
use std::path::PathBuf;

use crate::host::Host;
use crate::model::{Entity, Kind, McpTransport};
use crate::provider::{Landing, Registry};
use crate::providers::claude::PROVIDER as CLAUDE;
use crate::safety::{Change, ChangePlan, PlanError};

/// An item as what it is, without how one tool writes it down.
#[derive(Debug)]
pub enum Portable {
    Skill(PortableSkill),
    Agent(PortableAgent),
    Memory(PortableMemory),
    Command(PortableCommand),
    Mcp(PortableMcp),
    Hook(PortableHook),
}

impl Portable {
    /// What the item is called where it comes from.
    pub fn name(&self) -> &str {
        match self {
            Portable::Skill(skill) => &skill.name,
            Portable::Agent(agent) => &agent.name,
            Portable::Memory(memory) => &memory.name,
            Portable::Command(command) => &command.name,
            Portable::Mcp(server) => &server.name,
            Portable::Hook(_) => "hook",
        }
    }

    /// The kind of item, in a word for messages.
    pub fn what(&self) -> &'static str {
        match self {
            Portable::Skill(_) => "skill",
            Portable::Agent(_) => "subagent",
            Portable::Memory(_) => "memory file",
            Portable::Command(_) => "command",
            Portable::Mcp(_) => "MCP server",
            Portable::Hook(_) => "hook",
        }
    }
}

/// A skill is a folder with `SKILL.md`, the same in every tool: it is copied
/// as it is.
#[derive(Debug)]
pub struct PortableSkill {
    pub name: String,
    pub dir: PathBuf,
}

/// A subagent: who it is and what it is told. What only its own tool
/// understands (a model's name, a list of that tool's tools) stays behind.
#[derive(Debug)]
pub struct PortableAgent {
    pub name: String,
    pub description: Option<String>,
    pub instructions: String,
    /// The settings that stay behind, by name, to say so in the plan.
    pub left_behind: Vec<String>,
    /// The tool it comes from and its file as written, for a copy that stays
    /// in the same tool: nothing is lost then.
    pub origin: String,
    pub file_text: String,
}

#[derive(Debug)]
pub struct PortableMemory {
    /// The name of the file it comes from.
    pub name: String,
    pub text: String,
}

/// A custom command: a prompt with a name. Where the user's own words go is
/// marked `{{args}}`, whatever the tool it comes from writes there.
#[derive(Debug)]
pub struct PortableCommand {
    pub name: String,
    pub description: Option<String>,
    pub prompt: String,
    pub origin: String,
    pub file_text: String,
}

/// An MCP server with its real values. It is made and used inside the core
/// and never shown: printing it gives the names only.
pub struct PortableMcp {
    pub name: String,
    pub transport: McpTransport,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub url: Option<String>,
    pub headers: Vec<(String, String)>,
}

impl fmt::Debug for PortableMcp {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let names = |pairs: &[(String, String)]| {
            pairs.iter().map(|(key, _)| key.clone()).collect::<Vec<_>>()
        };
        formatter
            .debug_struct("PortableMcp")
            .field("name", &self.name)
            .field("transport", &self.transport)
            .field("env", &names(&self.env))
            .field("headers", &names(&self.headers))
            .finish_non_exhaustive()
    }
}

/// The moments a hook can run at that more than one tool has.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HookMoment {
    SessionStart,
    SessionEnd,
    /// When a prompt is sent, before the assistant starts on it.
    BeforePrompt,
    BeforeTool,
    AfterTool,
    /// When the assistant has finished answering.
    AfterAnswer,
    BeforeCompact,
    Notification,
}

impl HookMoment {
    /// When that is, to finish the sentence "has no hook that runs ...".
    pub fn words(self) -> &'static str {
        match self {
            HookMoment::SessionStart => "when a session starts",
            HookMoment::SessionEnd => "when a session ends",
            HookMoment::BeforePrompt => "when a prompt is sent",
            HookMoment::BeforeTool => "before a tool is used",
            HookMoment::AfterTool => "after a tool was used",
            HookMoment::AfterAnswer => "when an answer is finished",
            HookMoment::BeforeCompact => "before a conversation is summarised",
            HookMoment::Notification => "when the tool notifies you",
        }
    }
}

/// A hook that runs a command. The command is carried as it is.
#[derive(Debug)]
pub struct PortableHook {
    pub moment: HookMoment,
    pub matcher: String,
    pub command: String,
    pub timeout_secs: Option<u32>,
}

/// The providers a change involves.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Routed {
    /// The provider that plans the change, and whose files it writes.
    pub planner: String,
    /// Others whose files the plan touches: the tool an item is copied from,
    /// the tools of the other items of one delete.
    pub also: Vec<String>,
}

fn gone() -> PlanError {
    PlanError::NothingToDo(
        "This item is no longer in the inventory. Rescan and try again.".to_string(),
    )
}

/// The tools that keep records of a project: those whose scan found it.
fn keepers_of(project: &Entity) -> Vec<String> {
    project
        .attrs
        .get("byTool")
        .and_then(|shares| shares.as_object())
        .map(|shares| shares.keys().cloned().collect::<Vec<_>>())
        .filter(|tools| !tools.is_empty())
        .unwrap_or_else(|| vec![project.provider.clone()])
}

fn provider_of<'a>(entities: &'a [Entity], id: &str) -> Result<&'a Entity, PlanError> {
    entities
        .iter()
        .find(|entity| entity.id == id)
        .ok_or_else(gone)
}

/// The plan for a change, made by the tool the change is for.
///
/// A change that makes something new names its tool (Claude when it names
/// none, as before there were others). A change to something that exists
/// goes to the tool that has it. A copy to another tool is handed over.
pub fn plan(
    registry: &Registry,
    host: &Host,
    change: &Change,
    entities: &[Entity],
) -> Result<(ChangePlan, Routed), PlanError> {
    let unknown =
        |id: &str| PlanError::Unsupported(format!("No tool called '{id}' is known here."));
    let by = |id: &str| registry.get(id).ok_or_else(|| unknown(id));
    let one = |provider: &str| Routed {
        planner: provider.to_string(),
        also: Vec::new(),
    };
    let named = |provider: &Option<String>| provider.clone().unwrap_or_else(|| CLAUDE.to_string());

    let planner = match change {
        Change::CreateSkill { provider, .. }
        | Change::CreateAgent { provider, .. }
        | Change::CreateRule { provider, .. } => named(provider),
        Change::CreateHook { input, .. } => named(&input.provider),
        Change::InstallPlugin { provider, .. } => provider.clone(),
        Change::UpsertMcp { input } => match &input.source_entity_id {
            Some(id) => provider_of(entities, id)?.provider.clone(),
            None => named(&input.provider),
        },
        Change::EditMarkdown { entity_id, .. }
        | Change::UpdateHook { entity_id, .. }
        | Change::SetEnabled { entity_id, .. }
        | Change::PromoteSkill {
            source_entity_id: entity_id,
            ..
        } => provider_of(entities, entity_id)?.provider.clone(),

        Change::CopyItem {
            entity_id,
            target_scope,
            target_project,
            new_name,
            overwrite,
            target_provider,
        } => {
            let entity = provider_of(entities, entity_id)?;
            match target_provider {
                Some(target) if *target != entity.provider => {
                    let item = by(&entity.provider)?.export(host, entity, entities)?;
                    let landing = Landing {
                        scope: *target_scope,
                        project: target_project.as_deref(),
                        new_name: new_name.as_deref(),
                        overwrite: *overwrite,
                    };
                    let plan = by(target)?.import(host, &item, landing, entities)?;
                    return Ok((
                        plan,
                        Routed {
                            planner: target.clone(),
                            also: vec![entity.provider.clone()],
                        },
                    ));
                }
                _ => entity.provider.clone(),
            }
        }

        Change::Delete {
            entity_ids,
            provider,
        } => {
            // Each tool plans the removal of what is its own, and the plans
            // are carried out as one. A project is not one tool's: every tool
            // that keeps records of it removes its own, or only the tool the
            // change names.
            let mut groups: Vec<(String, Vec<String>)> = Vec::new();
            for id in entity_ids {
                let entity = provider_of(entities, id)?;
                let owners = match (entity.kind, provider) {
                    (Kind::Project, Some(tool)) => vec![tool.clone()],
                    (Kind::Project, None) => keepers_of(entity),
                    _ => vec![entity.provider.clone()],
                };
                for owner in owners {
                    match groups.iter_mut().find(|(name, _)| *name == owner) {
                        Some((_, ids)) => ids.push(id.clone()),
                        None => groups.push((owner, vec![id.clone()])),
                    }
                }
            }
            if groups.is_empty() {
                return Err(PlanError::NothingToDo("Nothing is selected.".to_string()));
            }
            let mut whole: Option<ChangePlan> = None;
            let mut planners: Vec<String> = Vec::new();
            let mut nothing: Option<PlanError> = None;
            for (tool, ids) in &groups {
                let ours = Change::Delete {
                    entity_ids: ids.clone(),
                    provider: None,
                };
                let part = match by(tool)?.plan(host, &ours, entities) {
                    Ok(part) => part,
                    // A tool that keeps nothing of a project has nothing to
                    // remove. The others do.
                    Err(PlanError::NothingToDo(reason)) if groups.len() > 1 => {
                        nothing.get_or_insert(PlanError::NothingToDo(reason));
                        continue;
                    }
                    Err(error) => return Err(error),
                };
                planners.push(tool.clone());
                whole = Some(match whole {
                    None => part,
                    Some(mut whole) => {
                        if whole.confirm_word.is_some() && part.confirm_word.is_some() {
                            return Err(PlanError::Unsupported(
                                "Two of these ask to be confirmed by name. Delete them one at a time."
                                    .to_string(),
                            ));
                        }
                        // What every part says is said once, where the last
                        // part says it: "your project folder is not touched".
                        for step in part.steps {
                            whole.steps.retain(|said| *said != step);
                            whole.steps.push(step);
                        }
                        whole.ops.extend(part.ops);
                        for warning in part.warnings {
                            if !whole.warnings.contains(&warning) {
                                whole.warnings.push(warning);
                            }
                        }
                        whole.reversible &= part.reversible;
                        whole.confirm_word = whole.confirm_word.or(part.confirm_word);
                        // What one tool says it will do is not the whole plan.
                        whole.tool_preview = None;
                        whole
                    }
                });
            }
            let Some(mut whole) = whole else {
                return Err(nothing.unwrap_or_else(gone));
            };
            if planners.len() > 1 {
                whole.summary = match entity_ids.as_slice() {
                    [id] => format!(
                        "Delete every tool's records of {}",
                        provider_of(entities, id)?.name
                    ),
                    many => format!("Delete {} items", many.len()),
                };
            }
            let planner = planners.remove(0);
            return Ok((
                whole,
                Routed {
                    planner,
                    also: planners,
                },
            ));
        }
    };
    let plan = by(&planner)?.plan(host, change, entities)?;
    Ok((plan, one(&planner)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_handed_over_never_prints_its_values() {
        let server = PortableMcp {
            name: "docs".to_string(),
            transport: McpTransport::Stdio,
            command: Some("npx".to_string()),
            args: vec!["--token".to_string(), "arg-secret".to_string()],
            env: vec![("TOKEN".to_string(), "env-secret".to_string())],
            url: Some("https://user:url-secret@example.invalid".to_string()),
            headers: vec![("Authorization".to_string(), "header-secret".to_string())],
        };
        let printed = format!("{:?}", Portable::Mcp(server));
        assert!(
            printed.contains("TOKEN") && printed.contains("Authorization"),
            "{printed}"
        );
        for secret in ["arg-secret", "env-secret", "url-secret", "header-secret"] {
            assert!(!printed.contains(secret), "{secret} is printed: {printed}");
        }
    }
}
