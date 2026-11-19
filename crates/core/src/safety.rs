//! The only place that is ever allowed to change files.
//!
//! In this milestone agentropy is read-only: the types below define what a
//! change looks like, and [`Executor::apply`] refuses every one of them. The
//! write path (diff preview, hash check, backup, atomic write, journal, undo,
//! trash) is built on these types in v0.2.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::model::{Kind, Scope};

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

/// One file-system operation in a plan.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(tag = "op", rename_all = "kebab-case")]
#[ts(export)]
pub enum FileOp {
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
    pub summary: String,
    pub ops: Vec<FileOp>,
    pub warnings: Vec<String>,
    pub reversible: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum PlanError {
    #[error("agentropy is read-only in this version; changes arrive in v0.2")]
    ReadOnly,
    #[error("{0}")]
    Unsupported(String),
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum SafetyError {
    #[error("agentropy is read-only in this version; nothing was changed")]
    ReadOnly,
}

/// Applies change plans. There is exactly one of these, and providers cannot
/// reach the file system for writing any other way.
#[derive(Debug)]
pub struct Executor {
    read_only: bool,
}

impl Executor {
    pub fn new() -> Executor {
        Executor { read_only: true }
    }

    pub fn is_read_only(&self) -> bool {
        self.read_only
    }

    pub fn apply(&self, _plan: &ChangePlan) -> Result<(), SafetyError> {
        // Deliberately the whole implementation for now. See the module docs.
        Err(SafetyError::ReadOnly)
    }
}

impl Default for Executor {
    fn default() -> Self {
        Executor::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_executor_refuses_every_write() {
        let plan = ChangePlan {
            summary: "delete a skill".into(),
            ops: vec![FileOp::Trash {
                path: "/tmp/does-not-matter".into(),
            }],
            warnings: vec![],
            reversible: true,
        };
        let executor = Executor::new();
        assert!(executor.is_read_only());
        assert_eq!(executor.apply(&plan), Err(SafetyError::ReadOnly));
    }
}
