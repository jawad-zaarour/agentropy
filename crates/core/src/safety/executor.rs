//! Applies change plans. There is exactly one executor, and providers cannot
//! change anything any other way.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::trash::{RestoreReport, Trash, TrashError};
use super::{ChangePlan, FileOp, OwnedPaths, ToolCommand, VALUE_ARG};
use crate::fsutil::{atomic_write, content_hash, copy_tree};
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
    #[error("the file changed on disk since you opened it ({0}). Reload and try again.")]
    Conflict(String),
    #[error(
        "something already exists at {0}. Nothing was changed. Rescan, then choose another name or agree to replace it."
    )]
    AlreadyExists(String),
    #[error("a safe copy could not be made, so nothing was removed: {0}")]
    Backup(#[from] TrashError),
    #[error("a copy of the definition could not be kept, so nothing was removed: {0}")]
    Value(String),
    #[error("the item could not be moved to the trash, and everything was put back: {0}")]
    Move(String),
    #[error("the item could not be moved to the trash: {0}")]
    MoveIncomplete(String),
    #[error("could not write the file ({0}): {1}")]
    Write(String, String),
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

/// Why a move into the trash stopped. Only a move that left nothing behind may
/// say that everything was put back.
/// Mark a file as a program that can be run, for its owner, group and others,
/// the way `chmod +x` does.
#[cfg(unix)]
fn make_executable(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let mut permissions = std::fs::metadata(path)?.permissions();
    permissions.set_mode(permissions.mode() | 0o111);
    std::fs::set_permissions(path, permissions)
}

/// Windows decides by the file's name what can be run: there is nothing to mark.
#[cfg(not(unix))]
fn make_executable(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

fn move_error(error: TrashError) -> SafetyError {
    match error {
        TrashError::KeptInTrash(_) => SafetyError::MoveIncomplete(error.to_string()),
        other => SafetyError::Move(other.to_string()),
    }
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
    /// 1. validate every path against `owned` and check preconditions (`before_hash`, existence);
    /// 2. every safe copy (`Backup`, `KeepValue`) and move (`Trash`) into trash;
    /// 3. directory creation, tree copies, and atomic file writes (`CreateDir`, `CopyTree`, `Write`);
    /// 4. the tool's own commands (`RunTool`).
    ///
    /// `owned` is what belongs to the tool: a plan that touches anything else
    /// is refused before anything happens.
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
        let mut dirs: Vec<&str> = Vec::new();
        let mut tree_copies: Vec<(&str, &str)> = Vec::new();
        let mut writes: Vec<(&str, Option<&str>, &str)> = Vec::new();
        let mut runnables: Vec<&str> = Vec::new();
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
                FileOp::CreateDir { path } => dirs.push(path),
                FileOp::CopyTree { from, to } => tree_copies.push((from, to)),
                FileOp::Write {
                    path,
                    before_hash,
                    after,
                } => writes.push((path, before_hash.as_deref(), after)),
                FileOp::MakeExecutable { path } => runnables.push(path),
                FileOp::RunTool { program, args, cwd } => {
                    commands.push((program, args, cwd.as_deref()))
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
        let is_owned = |path: &str| -> bool {
            let key = project_key(path, host.os);
            if climbs(&key) {
                return false;
            }
            roots
                .iter()
                .any(|root| key == *root || key.starts_with(&format!("{root}/")))
                || files.contains(&key)
        };

        let is_writable = |path: &str| -> bool {
            let key = project_key(path, host.os);
            if climbs(&key) {
                return false;
            }
            is_owned(path) || (documents.contains(&key) && key.ends_with("/.mcp.json"))
        };

        for path in copies.iter().chain(moves.iter()).chain(dirs.iter()) {
            if !is_owned(path) {
                return Err(SafetyError::OutsideOwnedFolders((*path).to_string()));
            }
        }
        for (path, _, _) in &writes {
            if !is_writable(path) {
                return Err(SafetyError::OutsideOwnedFolders((*path).to_string()));
            }
        }
        // Only a file this same plan writes can be marked as runnable: the
        // mark is part of creating it, not a way to change another file.
        for path in &runnables {
            let key = project_key(path, host.os);
            let written = writes
                .iter()
                .any(|(target, _, _)| project_key(target, host.os) == key);
            if !is_writable(path) || !written {
                return Err(SafetyError::OutsideOwnedFolders((*path).to_string()));
            }
        }
        for (from, to) in &tree_copies {
            if !is_owned(from) {
                return Err(SafetyError::OutsideOwnedFolders((*from).to_string()));
            }
            if !is_owned(to) {
                return Err(SafetyError::OutsideOwnedFolders((*to).to_string()));
            }
            if !Path::new(from).exists() {
                return Err(SafetyError::Write(
                    (*from).to_string(),
                    "source folder or file does not exist".to_string(),
                ));
            }
            // A copy never lands on something that is there: the files of the
            // two would be mixed, and what was there would be lost without a
            // copy. A plan that replaces a folder moves it to the trash first.
            let moved_away = moves
                .iter()
                .any(|path| project_key(path, host.os) == project_key(to, host.os));
            if Path::new(to).exists() && !moved_away {
                return Err(SafetyError::AlreadyExists((*to).to_string()));
            }
        }
        for value in &values {
            let key = project_key(value.path, host.os);
            if !documents.contains(&key) || climbs(&key) {
                return Err(SafetyError::OutsideOwnedFolders(value.path.to_string()));
            }
        }

        // Verify write preconditions (hash match / no accidental clobber) before touching disk.
        let copy_keys: Vec<String> = copies
            .iter()
            .chain(moves.iter())
            .map(|p| project_key(p, host.os))
            .collect();
        for (path, before_hash, _) in &writes {
            let target = Path::new(path);
            let target_key = project_key(path, host.os);
            let backed_up = copy_keys
                .iter()
                .any(|k| target_key == *k || target_key.starts_with(&format!("{k}/")));
            if let Some(expected) = before_hash {
                let current = std::fs::read_to_string(target)
                    .map_err(|_| SafetyError::Conflict((*path).to_string()))?;
                if content_hash(&current) != *expected {
                    return Err(SafetyError::Conflict((*path).to_string()));
                }
            } else if target.exists() && !backed_up {
                return Err(SafetyError::AlreadyExists((*path).to_string()));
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
        let has_trash_ops = !copies.is_empty() || !moves.is_empty() || !kept_values.is_empty();
        if has_trash_ops || !dirs.is_empty() || !tree_copies.is_empty() {
            if has_trash_ops {
                let mut writer = self.trash.begin(&plan.summary, provider)?;
                for path in &copies {
                    if let Err(error) = writer.keep(Path::new(path)) {
                        writer.abort();
                        return Err(SafetyError::Backup(error));
                    }
                }
                for (value, text) in &kept_values {
                    let label = format!("{} (in {})", value.name, value.path);
                    if let Err(error) =
                        writer.keep_value(&label, value.name, text, value.undo.clone())
                    {
                        writer.abort();
                        return Err(SafetyError::Backup(error));
                    }
                }
                // Move any destination paths out of the way before CopyTree runs,
                // while keeping source paths on disk until after CopyTree succeeds.
                let tree_dest_keys: Vec<String> = tree_copies
                    .iter()
                    .map(|(_, to)| project_key(to, host.os))
                    .collect();
                let mut deferred_moves: Vec<&str> = Vec::new();
                for path in &moves {
                    let key = project_key(path, host.os);
                    if tree_dest_keys.contains(&key) {
                        if let Err(error) = writer.take(Path::new(path)) {
                            writer.abort();
                            return Err(move_error(error));
                        }
                    } else {
                        deferred_moves.push(path);
                    }
                }
                for dir in &dirs {
                    if let Err(error) = std::fs::create_dir_all(Path::new(dir)) {
                        writer.abort();
                        return Err(SafetyError::Write((*dir).to_string(), error.to_string()));
                    }
                }
                for (from, to) in &tree_copies {
                    if let Err(error) = copy_tree(Path::new(from), Path::new(to)) {
                        writer.abort();
                        return Err(SafetyError::Write((*to).to_string(), error.to_string()));
                    }
                }
                for path in deferred_moves {
                    if let Err(error) = writer.take(Path::new(path)) {
                        writer.abort();
                        return Err(move_error(error));
                    }
                }
                kept = Some(writer.commit()?);
            } else {
                for dir in &dirs {
                    std::fs::create_dir_all(Path::new(dir)).map_err(|error| {
                        SafetyError::Write((*dir).to_string(), error.to_string())
                    })?;
                }
                for (from, to) in &tree_copies {
                    copy_tree(Path::new(from), Path::new(to)).map_err(|error| {
                        SafetyError::Write((*to).to_string(), error.to_string())
                    })?;
                }
            }
        }
        for (path, _, after) in writes {
            atomic_write(Path::new(path), after)
                .map_err(|error| SafetyError::Write(path.to_string(), error.to_string()))?;
        }
        for path in runnables {
            make_executable(Path::new(path))
                .map_err(|error| SafetyError::Write(path.to_string(), error.to_string()))?;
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

    /// Put a trash entry back, moving what is in the way into the trash
    /// first. This undoes a save or a replacement: the earlier version
    /// returns, and the version the change wrote is kept for 30 days.
    pub fn restore_replacing(&self, host: &Host, id: &str) -> Result<RestoreReport, SafetyError> {
        if self.is_read_only() {
            return Err(SafetyError::ReadOnly);
        }
        let report = self
            .trash
            .restore_replacing(id, &mut |command, value| run_undo(host, command, value))?;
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
