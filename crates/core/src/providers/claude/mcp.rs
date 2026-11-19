//! Plans the removal of one MCP server.
//!
//! The removal is done by Claude Code's own command, `claude mcp remove`,
//! which knows its file formats and takes its own locks on `~/.claude.json`.
//! agentropy adds what the command lacks: before it runs, the server's
//! definition is kept in the trash together with the command that puts it
//! back (`claude mcp add-json`). A definition often holds a token that exists
//! nowhere else, so losing it is the real cost of a mistaken removal.
//!
//! Where a server is defined decides how it is removed:
//!
//! | Scope | Defined in | Command |
//! |---|---|---|
//! | user | `~/.claude.json` → `mcpServers` | `-s user`, from any folder |
//! | local | `~/.claude.json` → `projects[<path>].mcpServers` | `-s local`, run in that project folder |
//! | project | `<project>/.mcp.json` | `-s project`, run in that project folder |
//!
//! `local` and `project` mean "the project you are in": the command only
//! finds the server when it is started from exactly that folder. A server
//! that comes with a plugin, or belongs to the Claude desktop app, has no
//! such command and is refused with the reason.

use std::path::Path;

use super::discard::used_by;
use super::layout::{DESKTOP, Layout};
use crate::fsutil::{name_of, path_string};
use crate::host::Host;
use crate::model::{Entity, Kind, Scope};
use crate::paths::project_key;
use crate::safety::{ChangePlan, FileOp, PlanError, TRASH_DAYS, ToolCommand, VALUE_ARG};

pub(super) fn plan_remove(
    host: &Host,
    server: &Entity,
    entities: &[Entity],
) -> Result<ChangePlan, PlanError> {
    let layout = Layout::resolve(host);
    let name = server.name.as_str();
    let file = Path::new(&server.source.path);

    if server.scope == Scope::Plugin {
        let plugin = server
            .attrs
            .get("plugin")
            .and_then(|value| value.as_str())
            .unwrap_or("a plugin");
        return Err(PlanError::Unsupported(format!(
            "This server comes with the plugin {plugin}, so it cannot be removed on its own. To stop using it, disable or uninstall the plugin in Claude Code (/plugin)."
        )));
    }
    if matches!(server.scope, Scope::Managed | Scope::Builtin) {
        return Err(PlanError::Unsupported(
            "This server is set by your organisation and cannot be removed here.".to_string(),
        ));
    }
    let desktop_only =
        !server.consumers.is_empty() && server.consumers.iter().all(|surface| surface == DESKTOP);
    if desktop_only || name_of(file) == "claude_desktop_config.json" {
        return Err(PlanError::Unsupported(
            "This server belongs to the Claude desktop app, and Claude Code has no command for it. Remove it in the desktop app's settings (Developer)."
                .to_string(),
        ));
    }
    // The name becomes a command argument: it must not read as an option.
    if name.is_empty() || name.starts_with('-') {
        return Err(PlanError::Unsupported(
            "This server's name cannot be passed to Claude Code safely, so agentropy leaves it alone."
                .to_string(),
        ));
    }
    let Some(pointer) = server.source.pointer.clone() else {
        return Err(PlanError::Unsupported(
            "agentropy does not know where this server is defined.".to_string(),
        ));
    };

    let same_file = |other: &Path| {
        project_key(&path_string(other), host.os) == project_key(&server.source.path, host.os)
    };
    let project_dir = || {
        entities
            .iter()
            .find(|entity| entity.kind == Kind::Project && entity.project == server.project)
            .map(|project| project.source.path.clone())
            .and_then(|display| host.project_dir(&display).map(|dir| (display, dir)))
    };

    let (scope, cwd) = match server.scope {
        Scope::User if same_file(&layout.state_file) => ("user", None),
        Scope::ProjectLocal if same_file(&layout.state_file) => {
            let Some((_, dir)) = project_dir() else {
                return Err(PlanError::Unsupported(
                    "This server is set up only for a project whose folder no longer exists, and Claude Code can only remove it from inside that folder. Deleting the project's records removes it too."
                        .to_string(),
                ));
            };
            ("local", Some(dir))
        }
        Scope::Project if name_of(file) == ".mcp.json" => {
            let Some((_, dir)) = project_dir() else {
                return Err(PlanError::Unsupported(
                    "The project folder this server belongs to no longer exists.".to_string(),
                ));
            };
            ("project", Some(dir))
        }
        _ => {
            return Err(PlanError::Unsupported(
                "This server is defined in a file Claude Code has no remove command for."
                    .to_string(),
            ));
        }
    };

    let program = host
        .find_program(&layout.cli_candidates, "claude")
        .ok_or_else(|| {
            PlanError::Unsupported(
                "Claude Code's command-line tool (claude) was not found, and it is the tool that removes MCP servers."
                    .to_string(),
            )
        })?;
    let cwd_text = cwd.as_deref().map(path_string);
    let strings =
        |args: &[&str]| -> Vec<String> { args.iter().map(|arg| arg.to_string()).collect() };

    let ops = vec![
        FileOp::KeepValue {
            path: server.source.path.clone(),
            pointer,
            name: format!("MCP server {name}"),
            undo: Some(ToolCommand {
                program: program.clone(),
                args: strings(&["mcp", "add-json", "-s", scope, name, VALUE_ARG]),
                cwd: cwd_text.clone(),
            }),
        },
        FileOp::RunTool {
            program,
            args: strings(&["mcp", "remove", name, "-s", scope]),
            cwd: cwd_text.clone(),
        },
    ];

    let mut steps = vec![
        format!(
            "Keep a copy of this server's definition in agentropy's trash for {TRASH_DAYS} days. The copy includes its secrets (environment values, headers) and stays on this machine."
        ),
        match &cwd_text {
            Some(dir) => format!(
                "Ask Claude Code to remove the server: claude mcp remove {name} -s {scope}, run in {dir}."
            ),
            None => format!(
                "Ask Claude Code to remove the server: claude mcp remove {name} -s {scope}."
            ),
        },
    ];
    let mut warnings = Vec::new();
    if scope == "project" {
        steps.push(format!(
            "This changes {} in your project folder.",
            server.source.path
        ));
        warnings.push(
            ".mcp.json is shared with everyone who works on this project. If the project is under version control, the removal shows up there as a change."
                .to_string(),
        );
    }
    let uses = used_by(entities, server, "usedMcpServers");
    if uses > 0 {
        warnings.push(format!(
            "{uses} session(s) on this machine used this server. Their transcripts are not changed."
        ));
    }
    warnings.push(
        "Claude Code sessions that are already open keep the server until they are restarted."
            .to_string(),
    );

    Ok(ChangePlan {
        summary: format!("Remove MCP server {name}"),
        steps,
        ops,
        warnings,
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    })
}
