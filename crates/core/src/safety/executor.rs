//! Applies change plans. There is exactly one executor, and providers cannot
//! change anything any other way.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::trash::{RestoreReport, Trash, TrashError};
use super::{ChangePlan, FileOp, OwnedPaths, ToolCommand, VALUE_ARG};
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
    #[error("a copy of the definition could not be kept, so nothing was removed: {0}")]
    Value(String),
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

/// A value to keep from inside a JSON file.
struct Value<'a> {
    path: &'a str,
    pointer: &'a str,
    name: &'a str,
    undo: &'a Option<ToolCommand>,
}

/// A path with `..` in it could climb back out of an owned folder.
fn climbs(key: &str) -> bool {
    key.split('/').any(|part| part == "..")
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
    /// 1. every safe copy (`Backup`, `KeepValue`);
    /// 2. every move into the trash (`Trash`);
    /// 3. the tool's own commands (`RunTool`).
    ///
    /// `owned` is what belongs to the tool: a plan that copies, moves or
    /// reads anything else is refused before anything happens.
    ///
    /// If a copy or a move fails, what was moved is put back and nothing is
    /// removed. If a command fails, the copies stay in the trash.
    pub fn apply(
        &self,
        host: &Host,
        provider: &str,
        plan: &ChangePlan,
        owned: &OwnedPaths,
    ) -> Result<Receipt, SafetyError> {
        if self.is_read_only() {
            return Err(SafetyError::ReadOnly);
        }

        let mut copies: Vec<&str> = Vec::new();
        let mut values: Vec<Value> = Vec::new();
        let mut moves: Vec<&str> = Vec::new();
        let mut commands: Vec<(&str, &[String], Option<&str>)> = Vec::new();
        for op in &plan.ops {
            match op {
                FileOp::Backup { path } => copies.push(path),
                FileOp::KeepValue {
                    path,
                    pointer,
                    name,
                    undo,
                } => values.push(Value {
                    path,
                    pointer,
                    name,
                    undo,
                }),
                FileOp::Trash { path } => moves.push(path),
                FileOp::RunTool { program, args, cwd } => {
                    commands.push((program, args, cwd.as_deref()))
                }
                FileOp::Write { .. } | FileOp::CreateDir { .. } => {
                    return Err(SafetyError::Unsupported(
                        "Editing files directly is not available in this version. Nothing was changed."
                            .to_string(),
                    ));
                }
            }
        }

        let keys = |paths: &[String]| -> Vec<String> {
            paths
                .iter()
                .map(|path| project_key(path, host.os))
                .collect()
        };
        let roots = keys(&owned.roots);
        let files = keys(&owned.files);
        let documents = keys(&owned.documents);
        for path in copies.iter().chain(moves.iter()) {
            let key = project_key(path, host.os);
            let inside = roots
                .iter()
                .any(|root| key.starts_with(&format!("{root}/")))
                || files.contains(&key);
            if !inside || climbs(&key) {
                return Err(SafetyError::OutsideOwnedFolders((*path).to_string()));
            }
        }
        for value in &values {
            let key = project_key(value.path, host.os);
            if !documents.contains(&key) || climbs(&key) {
                return Err(SafetyError::OutsideOwnedFolders(value.path.to_string()));
            }
        }

        // Read every value before anything is written, so a value that cannot
        // be read stops the plan while nothing has happened yet.
        let mut kept_values: Vec<(&Value, String)> = Vec::new();
        for value in &values {
            let document = host
                .read_json(Path::new(value.path))
                .map_err(|error| SafetyError::Value(error.to_string()))?
                .ok_or_else(|| SafetyError::Value(format!("{} is not there", value.path)))?;
            let found = document.pointer(value.pointer).ok_or_else(|| {
                SafetyError::Value(format!("{} is no longer in {}", value.name, value.path))
            })?;
            let text = serde_json::to_string(found)
                .map_err(|error| SafetyError::Value(error.to_string()))?;
            kept_values.push((value, text));
        }

        let mut kept = None;
        if !copies.is_empty() || !moves.is_empty() || !kept_values.is_empty() {
            let mut writer = self.trash.begin(&plan.summary, provider)?;
            for path in &copies {
                if let Err(error) = writer.keep(Path::new(path)) {
                    writer.abort();
                    return Err(SafetyError::Backup(error));
                }
            }
            for (value, text) in &kept_values {
                let label = format!("{} (in {})", value.name, value.path);
                if let Err(error) = writer.keep_value(&label, value.name, text, value.undo.clone())
                {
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
        for (program, args, cwd) in commands {
            let args: Vec<&str> = args.iter().map(String::as_str).collect();
            let kept_note = if kept.is_some() {
                " A copy of the data is in agentropy's trash."
            } else {
                ""
            };
            let output = host
                .run_in(program, &args, cwd.map(Path::new))
                .map_err(|error| {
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

    /// Put a trash entry back. Files and folders return to their place, never
    /// overwriting what is there now. A kept value is put back by the tool's
    /// own command, recorded when the value was kept.
    pub fn restore(&self, host: &Host, id: &str) -> Result<RestoreReport, SafetyError> {
        if self.is_read_only() {
            return Err(SafetyError::ReadOnly);
        }
        let report = self
            .trash
            .restore_with(id, &mut |command, value| run_undo(host, command, value))?;
        Ok(report)
    }
}

/// Run the command that puts a kept value back.
fn run_undo(host: &Host, command: &ToolCommand, value: &str) -> Result<(), String> {
    if let Some(cwd) = &command.cwd
        && !host.is_fixture()
        && !Path::new(cwd).is_dir()
    {
        return Err(format!(
            "the folder this belongs to is gone ({cwd}), and the tool can only put it back from there"
        ));
    }
    let args: Vec<&str> = command
        .args
        .iter()
        .map(|arg| {
            if arg == VALUE_ARG {
                value
            } else {
                arg.as_str()
            }
        })
        .collect();
    let output = host
        .run_in(
            &command.program,
            &args,
            command.cwd.as_deref().map(Path::new),
        )
        .map_err(|error| format!("the tool's command could not be started: {error}"))?;
    if output.success {
        Ok(())
    } else {
        Err(output.text().trim().to_string())
    }
}
