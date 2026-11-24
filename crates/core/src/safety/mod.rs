//! The only place that is ever allowed to change anything.
//!
//! A provider turns a requested [`Change`] into a [`ChangePlan`]: a list of
//! operations, shown to the user before anything happens. The [`Executor`]
//! then applies the plan. Providers never touch the disk themselves.
//!
//! What the executor can do in this version:
//!
//! - keep a restorable copy of files in agentropy's own [`Trash`];
//! - keep one value from inside a JSON file (a server definition), with the
//!   tool's command that puts it back;
//! - move files into that trash, which is how agentropy deletes;
//! - ask a tool to make a change with the tool's own command.
//!
//! It starts read-only and refuses everything until editing is switched on,
//! and it never touches anything outside what the provider owns
//! ([`OwnedPaths`]).
//! Rewriting tool files (`Write`, `CreateDir`) is defined but not carried
//! out yet; that arrives with the editing features in v0.2.

mod executor;
mod trash;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::mask::{MASK, mask_args, mask_json};
use crate::model::{HookFile, HookInput, McpTransport, Scope, SkillExtraFile};

pub use executor::{Executor, Receipt, SafetyError};
pub use trash::{RestoreReport, SkippedItem, Trash, TrashEntry, TrashError, TrashItem};

/// How long a copy stays in the trash before it is removed for good.
pub const TRASH_DAYS: i64 = 30;

/// Target location for a Claude Code rule / memory file.
#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum RuleTarget {
    /// `<project>/.claude/rules/<name>.md` or `~/.claude/rules/<name>.md`
    ModularRule,
    /// `<project>/CLAUDE.md` or `~/.claude/CLAUDE.md`
    ClaudeMd,
    /// `<project>/CLAUDE.local.md`
    ClaudeLocalMd,
}

/// How an env var or HTTP header key should be handled when adding/editing an MCP server.
#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "action", rename_all = "kebab-case")]
#[ts(export)]
pub enum SecretFieldOp {
    /// Keep the existing secret value from disk (never exposed to the UI).
    Keep { key: String },
    /// Set or replace with a new value entered by the user.
    Set { key: String, value: String },
}

/// Typed input for adding or updating an MCP server.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct McpServerInput {
    pub name: String,
    pub scope: Scope,
    pub project: Option<String>,
    pub transport: McpTransport,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub url: Option<String>,
    pub env: Vec<SecretFieldOp>,
    pub headers: Vec<SecretFieldOp>,
    /// Set when editing an existing MCP server.
    pub source_entity_id: Option<String>,
    /// The tool to add the server to. Left out: Claude, or the tool of the server being edited.
    #[serde(default)]
    #[ts(optional)]
    pub provider: Option<String>,
}

/// What the user asked for, in tool-neutral terms.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(
    tag = "change",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
#[ts(export)]
pub enum Change {
    CreateSkill {
        scope: Scope,
        project: Option<String>,
        slug: String,
        content: String,
        #[serde(default)]
        extra_files: Vec<SkillExtraFile>,
        overwrite: bool,
        /// The tool to create it for. Left out: Claude, as before there were others.
        #[serde(default)]
        #[ts(optional)]
        provider: Option<String>,
    },
    CreateAgent {
        scope: Scope,
        project: Option<String>,
        slug: String,
        content: String,
        overwrite: bool,
        /// The tool to create it for. Left out: Claude, as before there were others.
        #[serde(default)]
        #[ts(optional)]
        provider: Option<String>,
    },
    CreateRule {
        scope: Scope,
        project: Option<String>,
        target: RuleTarget,
        relative_name: String,
        content: String,
        overwrite: bool,
        /// The tool to create it for. Left out: Claude, as before there were others.
        #[serde(default)]
        #[ts(optional)]
        provider: Option<String>,
    },
    CreateHook {
        input: HookInput,
        /// The files the hook's command runs, written with it.
        #[serde(default)]
        files: Vec<HookFile>,
    },
    /// Change an existing hook where it is.
    UpdateHook {
        entity_id: String,
        input: HookInput,
    },
    /// Have a tool install one of the plugins it offers. `provider` names
    /// the tool, since nothing that exists yet does; `plugin_id` is the id
    /// the tool itself lists the plugin under.
    InstallPlugin {
        provider: String,
        plugin_id: String,
        scope: Scope,
        project: Option<String>,
    },
    EditMarkdown {
        entity_id: String,
        new_text: String,
        expected_hash: String,
    },
    UpsertMcp {
        input: McpServerInput,
    },
    CopyItem {
        entity_id: String,
        target_scope: Scope,
        target_project: Option<String>,
        new_name: Option<String>,
        overwrite: bool,
        /// The tool to copy it to. Left out: the tool the item belongs to.
        /// Another tool: the item is handed over in that tool's own form.
        #[serde(default)]
        #[ts(optional)]
        target_provider: Option<String>,
    },
    PromoteSkill {
        source_entity_id: String,
        duplicate_entity_ids: Vec<String>,
        overwrite_global: bool,
    },
    /// Delete one item, or several in one plan with one trash entry.
    Delete {
        entity_ids: Vec<String>,
        /// For a project, which several tools can keep records of: the tool
        /// whose records to remove. Left out: every tool's.
        #[serde(default)]
        #[ts(optional)]
        provider: Option<String>,
    },
    /// Switch an item on or off without removing it, with the tool's own setting.
    SetEnabled {
        entity_id: String,
        enabled: bool,
    },
}

/// In a [`ToolCommand`], an argument that is exactly this is replaced by the
/// kept value when the command runs.
pub const VALUE_ARG: &str = "{value}";

/// A command of the tool itself, and the folder to run it in.
#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ToolCommand {
    pub program: String,
    pub args: Vec<String>,
    /// The folder to run in, when the command depends on it.
    pub cwd: Option<String>,
}

/// What a provider's plans may touch. The executor refuses everything else,
/// whatever a plan says.
#[derive(Clone, Debug, Default)]
pub struct OwnedPaths {
    /// Folders: anything inside may be copied or moved to the trash.
    pub roots: Vec<String>,
    /// Single files that may be copied or moved to the trash.
    pub files: Vec<String>,
    /// JSON files a value may be kept from. They are read, never moved.
    pub documents: Vec<String>,
}

impl OwnedPaths {
    /// What belongs to this tool or to another: for a plan that takes from
    /// one and writes to the other.
    pub fn with(mut self, other: OwnedPaths) -> OwnedPaths {
        self.roots.extend(other.roots);
        self.files.extend(other.files);
        self.documents.extend(other.documents);
        self
    }
}

/// One operation in a plan.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(tag = "op", rename_all = "kebab-case")]
#[ts(export)]
pub enum FileOp {
    /// Keep a restorable copy of a file or folder in agentropy's trash.
    Backup {
        path: String,
    },
    /// Ask the tool itself to make the change, with its own command. The tool
    /// knows its file formats and locks; agentropy does not edit them.
    RunTool {
        program: String,
        args: Vec<String>,
        /// The folder to run in, when the command depends on it.
        #[serde(default)]
        cwd: Option<String>,
    },
    /// Keep one value from inside a JSON file in agentropy's trash: a server
    /// definition, say, that the tool is about to remove. `undo` is the tool's
    /// command that puts it back. The value never appears in the plan itself,
    /// because it can hold secrets.
    KeepValue {
        path: String,
        /// JSON pointer to the value inside the file.
        pointer: String,
        /// What the value is called, for the trash list.
        name: String,
        undo: Option<ToolCommand>,
    },
    /// Replace a file's content. `before_hash` is the content the plan was
    /// computed from; the executor refuses if the file has changed since.
    Write {
        path: String,
        before_hash: Option<String>,
        after: String,
    },
    /// Move to agentropy's trash (restorable), never a direct delete.
    Trash {
        path: String,
    },
    CreateDir {
        path: String,
    },
    /// Copy a file or folder tree (e.g. copying a skill folder to another project).
    CopyTree {
        from: String,
        to: String,
    },
    /// Mark a file this plan writes as a program that can be run, the way
    /// `chmod +x` does. Windows has no such mark, so nothing happens there.
    MakeExecutable {
        path: String,
    },
}

/// A provider's description of how to carry out a [`Change`]. Showing this to
/// the user *is* the dry run.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ChangePlan {
    /// One line: what this plan does.
    pub summary: String,
    /// What will happen, in order, in plain language.
    pub steps: Vec<String>,
    pub ops: Vec<FileOp>,
    /// Things the user should know before agreeing.
    pub warnings: Vec<String>,
    /// What the tool itself says it will do (its dry-run output), verbatim.
    pub tool_preview: Option<String>,
    /// True when the important data can be brought back from the trash.
    pub reversible: bool,
    /// When set, the user must type this word to confirm.
    pub confirm_word: Option<String>,
}

impl ChangePlan {
    /// Return a copy safe to display in the UI: any inline JSON or CLI args
    /// that may hold secrets (such as `claude mcp add-json`) are masked.
    pub fn redacted(&self) -> ChangePlan {
        let mut copy = self.clone();
        for op in &mut copy.ops {
            match op {
                FileOp::RunTool { args, .. } => {
                    // Mask JSON payload in `mcp add-json` or secret CLI flags.
                    if args.len() >= 2 && args[0] == "mcp" && args[1] == "add-json" {
                        if let Some(last) = args.last_mut()
                            && let Ok(mut parsed) = serde_json::from_str::<serde_json::Value>(last)
                        {
                            mask_json(&mut parsed);
                            if let Ok(masked_text) = serde_json::to_string(&parsed) {
                                *last = masked_text;
                            } else {
                                *last = MASK.to_string();
                            }
                        }
                    } else {
                        *args = mask_args(args);
                    }
                }
                // Any JSON file a plan rewrites is sent whole, and a settings
                // file holds tokens in its `env` block as often as an MCP
                // file does. All of them are masked, whatever they are called.
                //
                // A file that cannot be read as what its name says, or cannot
                // be written out again once masked, is not shown at all: text
                // that could not be masked is never passed on as it is.
                FileOp::Write { path, after, .. }
                    if path.to_ascii_lowercase().ends_with(".json") =>
                {
                    *after = serde_json::from_str::<serde_json::Value>(after)
                        .ok()
                        .and_then(|mut parsed| {
                            mask_json(&mut parsed);
                            serde_json::to_string_pretty(&parsed).ok()
                        })
                        .unwrap_or_else(|| MASK.to_string());
                }
                // The same for a settings file written in TOML. With nothing
                // to hide it is shown as it is written, comments included;
                // masked, it loses them.
                FileOp::Write { path, after, .. }
                    if path.to_ascii_lowercase().ends_with(".toml") =>
                {
                    let masked = match toml::from_str::<serde_json::Value>(after) {
                        Ok(mut parsed) => mask_json(&mut parsed).then(|| {
                            toml::to_string_pretty(&parsed).unwrap_or_else(|_| MASK.to_string())
                        }),
                        Err(_) => Some(MASK.to_string()),
                    };
                    if let Some(masked) = masked {
                        *after = masked;
                    }
                }
                _ => {}
            }
        }
        copy
    }
}

/// A plan waiting for the user's decision. The UI sends back only the id, so
/// what runs is exactly what was shown.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PendingPlan {
    pub plan_id: String,
    pub plan: ChangePlan,
}

#[derive(Debug, thiserror::Error)]
pub enum PlanError {
    /// This kind of change is not available (yet, or for this item).
    #[error("{0}")]
    Unsupported(String),
    /// The change must not be made right now, for the reason given.
    #[error("{0}")]
    Blocked(String),
    /// There is nothing to change.
    #[error("{0}")]
    NothingToDo(String),
    /// The tool's own command failed or said something unexpected.
    #[error("{0}")]
    Tool(String),
}
