//! Applies change plans. There is exactly one executor, and providers cannot
//! change anything any other way.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::trash::{Trash, TrashError};
use super::{ChangePlan, FileOp};
use crate::host::Host;
use crate::paths::project_key;

#[derive(Debug, thiserror::Error)]
pub enum SafetyError {
    #[error("agentropy is read-only. Switch editing on first; nothing was changed.")]
    ReadOnly,
    #[error("{0}")]
    Unsupported(String),
    #[error(
        "The plan reaches outside the tool's own data folder ({0}). agentropy stopped; nothing was changed."
    )]
    OutsideOwnedFolders(String),
    #[error("a safe copy could not be made, so nothing was removed: {0}")]
    Backup(#[from] TrashError),
    #[error("the item could not be moved to the trash, and everything was put back: {0}")]
    Move(String),
    #[error("{0}")]
    Tool(String),
}

/// What an applied plan did.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Receipt {
    /// The trash entry holding the copies, if any were made.
    pub trash_id: Option<String>,
    #[ts(type = "number")]
    pub kept_bytes: u64,
    #[ts(type = "number")]
    pub kept_files: u64,
    /// What the tool printed.
    pub tool_output: String,
}

#[derive(Debug)]
pub struct Executor {
    read_only: AtomicBool,
    trash: Trash,
}

impl Executor {
    /// A new executor is read-only until editing is switched on.
    pub fn new(trash: Trash) -> Executor {
        Executor {
            read_only: AtomicBool::new(true),
            trash,
        }
    }

    pub fn is_read_only(&self) -> bool {
        self.read_only.load(Ordering::SeqCst)
    }

    pub fn set_read_only(&self, read_only: bool) {
        self.read_only.store(read_only, Ordering::SeqCst);
    }

    pub fn trash(&self) -> &Trash {
        &self.trash
    }

    /// Carry out a plan, in a fixed order whatever order the plan lists:
    ///
    /// 1. every safe copy (`Backup`);
    /// 2. every move into the trash (`Trash`);
    /// 3. the tool's own commands (`RunTool`).
    ///
    /// `owned_roots` are the tool's own folders: a plan that copies or moves
    /// anything outside them is refused before anything happens.
    ///
    /// If a copy or a move fails, what was moved is put back and nothing is
    /// removed. If a command fails, the copies stay in the trash.
    pub fn apply(
        &self,
        host: &Host,
        provider: &str,
        plan: &ChangePlan,
        owned_roots: &[String],
    ) -> Result<Receipt, SafetyError> {
        if self.is_read_only() {
            return Err(SafetyError::ReadOnly);
        }

        let mut copies: Vec<&str> = Vec::new();
        let mut moves: Vec<&str> = Vec::new();
        let mut commands: Vec<(&str, &[String])> = Vec::new();
        for op in &plan.ops {
            match op {
                FileOp::Backup { path } => copies.push(path),
                FileOp::Trash { path } => moves.push(path),
                FileOp::RunTool { program, args } => commands.push((program, args)),
                FileOp::Write { .. } | FileOp::CreateDir { .. } => {
                    return Err(SafetyError::Unsupported(
                        "Editing files directly is not available in this version. Nothing was changed."
                            .to_string(),
                    ));
                }
            }
        }

        let roots: Vec<String> = owned_roots
            .iter()
            .map(|root| project_key(root, host.os))
            .collect();
        for path in copies.iter().chain(moves.iter()) {
            let key = project_key(path, host.os);
            let inside = roots
                .iter()
                .any(|root| key.starts_with(&format!("{root}/")));
            // `..` could climb back out of an owned folder.
            if !inside || key.split('/').any(|part| part == "..") {
                return Err(SafetyError::OutsideOwnedFolders((*path).to_string()));
            }
        }

        let mut kept = None;
        if !copies.is_empty() || !moves.is_empty() {
            let mut writer = self.trash.begin(&plan.summary, provider)?;
            for path in &copies {
                if let Err(error) = writer.keep(Path::new(path)) {
                    writer.abort();
                    return Err(SafetyError::Backup(error));
                }
            }
            for path in &moves {
                if let Err(error) = writer.take(Path::new(path)) {
                    writer.abort();
                    return Err(SafetyError::Move(error.to_string()));
                }
            }
            kept = Some(writer.commit()?);
        }

        let mut tool_output = String::new();
        for (program, args) in commands {
            let args: Vec<&str> = args.iter().map(String::as_str).collect();
            let kept_note = if kept.is_some() {
                " A copy of the data is in agentropy's trash."
            } else {
                ""
            };
            let output = host.run(program, &args).map_err(|error| {
                SafetyError::Tool(format!(
                    "The tool's command could not be started: {error}.{kept_note}"
                ))
            })?;
            if !tool_output.is_empty() {
                tool_output.push('\n');
            }
            tool_output.push_str(&output.text());
            if !output.success {
                return Err(SafetyError::Tool(format!(
                    "The tool's command failed: {}.{kept_note}",
                    output.text()
                )));
            }
        }

        if let Some(entry) = &kept {
            self.trash.mark_completed(&entry.id)?;
        }
        Ok(Receipt {
            trash_id: kept.as_ref().map(|entry| entry.id.clone()),
            kept_bytes: kept.as_ref().map_or(0, |entry| entry.bytes),
            kept_files: kept.as_ref().map_or(0, |entry| entry.files),
            tool_output,
        })
    }
}
