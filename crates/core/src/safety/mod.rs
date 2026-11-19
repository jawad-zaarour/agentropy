//! The only place that is ever allowed to change anything.
//!
//! A provider turns a requested [`Change`] into a [`ChangePlan`]: a list of
//! operations, shown to the user before anything happens. The [`Executor`]
//! then applies the plan. Providers never touch the disk themselves.
//!
//! What the executor can do in this version:
//!
//! - keep a restorable copy of files in agentropy's own [`Trash`];
//! - move files into that trash, which is how agentropy deletes;
//! - ask a tool to make a change with the tool's own command.
//!
//! It starts read-only and refuses everything until editing is switched on,
//! and it never copies or moves anything outside the tool's own folders.
//! Rewriting tool files (`Write`, `CreateDir`) is defined but not carried
//! out yet; that arrives with the editing features in v0.2.

mod executor;
mod trash;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::model::{Kind, Scope};

pub use executor::{Executor, Receipt, SafetyError};
pub use trash::{RestoreReport, SkippedItem, Trash, TrashEntry, TrashError, TrashItem};

/// How long a copy stays in the trash before it is removed for good.
pub const TRASH_DAYS: i64 = 30;

/// What the user asked for, in tool-neutral terms.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(tag = "change", rename_all = "kebab-case")]
#[ts(export)]
pub enum Change {
    Create {
        kind: Kind,
        scope: Scope,
        project: Option<String>,
        name: String,
    },
    Edit {
        entity_id: String,
        new_text: String,
    },
    Delete {
        entity_ids: Vec<String>,
    },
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
