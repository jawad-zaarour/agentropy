//! agentropy's own trash: restorable copies of what a change removes.
//!
//! Layout, under the data folder:
//!
//! ```text
//! trash/<entry id>/manifest.json     what was kept, and where it came from
//! trash/<entry id>/items/<n>/<name>  the copies
//! ```
//!
//! The manifest is written as the entry is filled: after each copy, and before
//! anything is moved. If agentropy stops in the middle of a change, what
//! reached the trash is listed and can be put back. An entry without a
//! manifest holds nothing that was ever removed from its place, and is ignored.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{TRASH_DAYS, ToolCommand};
use crate::fsutil::{
    children, copy_tree, dir_stats, fnv1a, move_tree, name_of, path_string, remove_tree,
};

const MANIFEST: &str = "manifest.json";
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, thiserror::Error)]
pub enum TrashError {
    #[error("this trash entry does not exist any more")]
    NotFound,
    #[error("the trash could not be read or written: {0}")]
    Io(String),
    #[error(
        "the files changed while they were being copied, so the copy is not reliable. Nothing was removed."
    )]
    ChangedDuringCopy,
    #[error(
        "it could not be removed, and not everything could be put back. A complete copy is kept in the trash: {0}"
    )]
    KeptInTrash(String),
}

impl From<std::io::Error> for TrashError {
    fn from(error: std::io::Error) -> Self {
        TrashError::Io(error.to_string())
    }
}

/// One file or folder kept in a trash entry, or one value that lived inside
/// a file (see [`TrashWriter::keep_value`]).
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TrashItem {
    /// Where it lived. For a value: what it is called.
    pub original: String,
    /// Where the copy is, relative to the entry folder.
    pub stored: String,
    #[ts(type = "number")]
    pub bytes: u64,
    #[ts(type = "number")]
    pub files: u64,
    /// Set for a kept value: the tool's command that puts it back. Such an
    /// item is restored by running this command, not by copying a file.
    #[serde(default)]
    pub undo: Option<ToolCommand>,
}

/// Runs a tool's command to put a kept value back. Given the command and the
/// value; returns what went wrong, if anything.
pub type UndoRunner<'a> = dyn FnMut(&ToolCommand, &str) -> Result<(), String> + 'a;

/// A file name made from a value's name: letters, digits, `.`, `-` and `_` only.
fn plain_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('.');
    if trimmed.is_empty() {
        "value".to_string()
    } else {
        trimmed.chars().take(80).collect()
    }
}

/// Everything kept by one change.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TrashEntry {
    pub id: String,
    pub summary: String,
    pub provider: String,
    #[ts(type = "number")]
    pub created_ms: i64,
    /// When the entry is removed for good.
    #[ts(type = "number")]
    pub expires_ms: i64,
    #[ts(type = "number")]
    pub bytes: u64,
    #[ts(type = "number")]
    pub files: u64,
    pub items: Vec<TrashItem>,
    /// False if the change that followed the copy did not finish.
    pub completed: bool,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SkippedItem {
    pub path: String,
    pub reason: String,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RestoreReport {
    pub restored: Vec<String>,
    /// Items left in the trash, with the reason.
    pub skipped: Vec<SkippedItem>,
    /// When what was in the way was moved aside to make room: the trash entry
    /// that now holds it.
    #[serde(default)]
    pub replaced_trash_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Trash {
    dir: PathBuf,
}

/// Collects copies for one entry. The entry is recorded as it grows, so it is
/// listed even if the change never reaches [`commit`](Self::commit).
pub struct TrashWriter<'a> {
    trash: &'a Trash,
    entry: TrashEntry,
    /// What was moved (not copied) into the entry: where from, and where to.
    moved: Vec<(PathBuf, PathBuf)>,
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| i64::try_from(elapsed.as_millis()).ok())
        .unwrap_or(0)
}

impl Trash {
    pub fn new(data_dir: &Path) -> Trash {
        Trash {
            dir: data_dir.join("trash"),
        }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Start a new entry.
    pub fn begin(&self, summary: &str, provider: &str) -> Result<TrashWriter<'_>, TrashError> {
        let created_ms = now_ms();
        let base = format!(
            "{created_ms}-{}",
            &fnv1a(&format!("{created_ms}|{summary}"))[..8]
        );
        // Two changes in the same millisecond must not share an entry.
        let mut id = base.clone();
        let mut attempt = 1;
        while self.dir.join(&id).exists() {
            attempt += 1;
            id = format!("{base}-{attempt}");
        }
        fs::create_dir_all(self.dir.join(&id).join("items"))?;
        Ok(TrashWriter {
            trash: self,
            moved: Vec::new(),
            entry: TrashEntry {
                id,
                summary: summary.to_string(),
                provider: provider.to_string(),
                created_ms,
                expires_ms: created_ms + TRASH_DAYS * DAY_MS,
                bytes: 0,
                files: 0,
                items: Vec::new(),
                completed: false,
            },
        })
    }

    /// Every finished entry, newest first.
    pub fn list(&self) -> Vec<TrashEntry> {
        let mut entries: Vec<TrashEntry> = children(&self.dir)
            .iter()
            .filter_map(|dir| self.read_manifest(&name_of(dir)).ok())
            .collect();
        entries.sort_by_key(|entry| std::cmp::Reverse(entry.created_ms));
        entries
    }

    /// Put an entry's files back where they came from. Kept values need the
    /// tool's command, so they are skipped here: use [`restore_with`](Self::restore_with).
    pub fn restore(&self, id: &str) -> Result<RestoreReport, TrashError> {
        self.restore_with(id, &mut |_, _| {
            Err("this copy is put back with the tool's own command".to_string())
        })
    }

    /// Put an entry's items back where they came from. A file or folder is
    /// skipped, never overwritten, if something already exists at its path.
    /// A kept value is handed to `undo`, which runs the tool's command for
    /// it. The entry is removed only when everything was restored.
    pub fn restore_with(
        &self,
        id: &str,
        undo: &mut UndoRunner<'_>,
    ) -> Result<RestoreReport, TrashError> {
        self.put_back(id, undo, false)
    }

    /// Put an entry's items back like [`restore_with`](Self::restore_with),
    /// and where something already exists at an item's path, move that aside
    /// first: into a new entry of the trash, so it can be put back in turn.
    ///
    /// This is what undoes a save or a replacement. The copy kept before the
    /// change is still in the trash, but the file the change wrote is in its
    /// place, and a plain restore never overwrites. Here the old version
    /// returns and the new one is kept, so nothing is lost either way.
    pub fn restore_replacing(
        &self,
        id: &str,
        undo: &mut UndoRunner<'_>,
    ) -> Result<RestoreReport, TrashError> {
        self.put_back(id, undo, true)
    }

    fn put_back(
        &self,
        id: &str,
        undo: &mut UndoRunner<'_>,
        replace: bool,
    ) -> Result<RestoreReport, TrashError> {
        let entry = self.read_manifest(id)?;
        let mut report = RestoreReport {
            restored: Vec::new(),
            skipped: Vec::new(),
            replaced_trash_id: None,
        };
        // Where what is in the way goes. Started only when it is needed.
        let mut aside: Option<TrashWriter<'_>> = None;
        for item in &entry.items {
            if let Some(command) = &item.undo {
                let stored = self.dir.join(id).join(&item.stored);
                let outcome = fs::read_to_string(&stored)
                    .map_err(|error| error.to_string())
                    .and_then(|value| undo(command, &value));
                match outcome {
                    Ok(()) => report.restored.push(item.original.clone()),
                    Err(reason) => report.skipped.push(SkippedItem {
                        path: item.original.clone(),
                        reason: format!("{reason} (the copy is kept at {})", path_string(&stored)),
                    }),
                }
                continue;
            }
            let original = PathBuf::from(&item.original);
            let mut moved_aside = false;
            if original.exists() {
                if !replace {
                    report.skipped.push(SkippedItem {
                        path: item.original.clone(),
                        reason: "something already exists at this path".to_string(),
                    });
                    continue;
                }
                let writer = match aside.as_mut() {
                    Some(writer) => writer,
                    None => aside.insert(self.begin(
                        &format!("Replaced when putting back: {}", entry.summary),
                        &entry.provider,
                    )?),
                };
                if let Err(error) = writer.take(&original) {
                    report.skipped.push(SkippedItem {
                        path: item.original.clone(),
                        reason: format!(
                            "what is there now could not be moved out of the way: {error}"
                        ),
                    });
                    continue;
                }
                moved_aside = true;
            }
            match copy_tree(&self.dir.join(id).join(&item.stored), &original) {
                Ok(_) => report.restored.push(item.original.clone()),
                Err(error) => report.skipped.push(SkippedItem {
                    path: item.original.clone(),
                    reason: if moved_aside {
                        format!("{error}. What was at this path is kept in the trash.")
                    } else {
                        error.to_string()
                    },
                }),
            }
        }
        if let Some(writer) = aside {
            if writer.is_empty() {
                writer.abort();
            } else {
                let kept = writer.commit()?;
                report.replaced_trash_id = Some(self.mark_completed(&kept.id)?.id);
            }
        }
        if report.skipped.is_empty() {
            self.remove(id)?;
        }
        Ok(report)
    }

    /// Remove an entry for good.
    pub fn remove(&self, id: &str) -> Result<(), TrashError> {
        let dir = self.entry_dir(id)?;
        remove_tree(&dir)?;
        Ok(())
    }

    /// Remove whatever has expired as of now.
    pub fn sweep(&self) -> usize {
        self.purge_expired(now_ms())
    }

    /// Remove entries past their expiry, and unfinished copies older than a day.
    pub fn purge_expired(&self, now: i64) -> usize {
        let mut removed = 0;
        for dir in children(&self.dir) {
            let id = name_of(&dir);
            let expired = match self.read_manifest(&id) {
                Ok(entry) => entry.expires_ms <= now,
                // No manifest: the copy never finished. The id starts with its
                // creation time.
                Err(_) => id
                    .split('-')
                    .next()
                    .and_then(|ms| ms.parse::<i64>().ok())
                    .is_some_and(|created| created + DAY_MS <= now),
            };
            if expired && remove_tree(&dir).is_ok() {
                removed += 1;
            }
        }
        removed
    }

    /// Record that the change following the copy finished.
    pub(super) fn mark_completed(&self, id: &str) -> Result<TrashEntry, TrashError> {
        let mut entry = self.read_manifest(id)?;
        entry.completed = true;
        self.write_manifest(&entry)?;
        Ok(entry)
    }

    /// The folder of an entry. Ids come from the UI, so anything that is not a
    /// plain entry name is refused.
    fn entry_dir(&self, id: &str) -> Result<PathBuf, TrashError> {
        let plain = !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
        let dir = self.dir.join(id);
        if plain && dir.is_dir() {
            Ok(dir)
        } else {
            Err(TrashError::NotFound)
        }
    }

    fn read_manifest(&self, id: &str) -> Result<TrashEntry, TrashError> {
        let text = fs::read_to_string(self.entry_dir(id)?.join(MANIFEST))
            .map_err(|_| TrashError::NotFound)?;
        serde_json::from_str(&text).map_err(|error| TrashError::Io(error.to_string()))
    }

    fn write_manifest(&self, entry: &TrashEntry) -> Result<(), TrashError> {
        let text = serde_json::to_string_pretty(entry)
            .map_err(|error| TrashError::Io(error.to_string()))?;
        fs::write(self.dir.join(&entry.id).join(MANIFEST), text)?;
        Ok(())
    }
}

impl TrashWriter<'_> {
    /// Copy a file or folder into the entry and check the copy is complete.
    pub fn keep(&mut self, source: &Path) -> Result<(), TrashError> {
        let stored = format!("items/{}/{}", self.entry.items.len(), name_of(source));
        let target = self.trash.dir.join(&self.entry.id).join(&stored);
        let before = dir_stats(source);
        let copied = copy_tree(source, &target)?;
        let after = dir_stats(source);
        // A live session could append to a transcript mid-copy; then the copy
        // would not match what is about to be removed.
        let stable = before.bytes == after.bytes && before.files == after.files;
        if !stable || copied.bytes != after.bytes || copied.files != after.files {
            return Err(TrashError::ChangedDuringCopy);
        }
        self.entry.bytes += copied.bytes;
        self.entry.files += copied.files;
        self.entry.items.push(TrashItem {
            original: path_string(source),
            stored,
            bytes: copied.bytes,
            files: copied.files,
            undo: None,
        });
        self.record()
    }

    /// Keep a value that lives inside a file, such as one server's definition
    /// in a settings file. `label` says what it is; `undo` is the tool's
    /// command that puts it back. The value is written as it is, secrets
    /// included: it stays in agentropy's own data folder on this machine.
    pub fn keep_value(
        &mut self,
        label: &str,
        name: &str,
        value: &str,
        undo: Option<ToolCommand>,
    ) -> Result<(), TrashError> {
        let stored = format!(
            "items/{}/{}.json",
            self.entry.items.len(),
            plain_file_name(name)
        );
        let target = self.trash.dir.join(&self.entry.id).join(&stored);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&target, value)?;
        let bytes = value.len() as u64;
        self.entry.bytes += bytes;
        self.entry.files += 1;
        self.entry.items.push(TrashItem {
            original: label.to_string(),
            stored,
            bytes,
            files: 1,
            undo,
        });
        self.record()
    }

    /// Move a file or folder into the entry. This is how agentropy "deletes":
    /// the item leaves its place but can be put back.
    pub fn take(&mut self, source: &Path) -> Result<(), TrashError> {
        let stored = format!("items/{}/{}", self.entry.items.len(), name_of(source));
        let target = self.trash.dir.join(&self.entry.id).join(&stored);
        // The item is written down before it is moved. If agentropy stops
        // between the move and the end of the change, the entry is listed and
        // the item can be put back; written down afterwards, it would sit in
        // an entry nobody can see, and be removed with the unfinished copies.
        let expected = dir_stats(source);
        self.entry.bytes += expected.bytes;
        self.entry.files += expected.files;
        self.entry.items.push(TrashItem {
            original: path_string(source),
            stored,
            bytes: expected.bytes,
            files: expected.files,
            undo: None,
        });
        if let Err(error) = self.record() {
            self.forget_last();
            return Err(error);
        }

        let moved = move_tree(source, &target);
        // A failed move leaves its copy behind only when the original could
        // not be made whole again. That copy is then the only complete one:
        // it is kept on record like a finished move, so `abort` keeps this
        // entry and lists it instead of removing it.
        if let Err(error) = &moved
            && !target.exists()
        {
            self.forget_last();
            let _ = self.record();
            return Err(TrashError::Io(error.to_string()));
        }
        self.moved.push((source.to_path_buf(), target));
        match moved {
            Ok(_) => Ok(()),
            Err(error) => Err(TrashError::KeptInTrash(error.to_string())),
        }
    }

    /// True while nothing has been kept in the entry.
    pub fn is_empty(&self) -> bool {
        self.entry.items.is_empty()
    }

    /// Write the entry down as it stands.
    fn record(&self) -> Result<(), TrashError> {
        self.trash.write_manifest(&self.entry)
    }

    /// Take the last item off the record: nothing of it reached the trash.
    fn forget_last(&mut self) {
        if let Some(item) = self.entry.items.pop() {
            self.entry.bytes -= item.bytes;
            self.entry.files -= item.files;
        }
    }

    /// Finish the entry.
    pub fn commit(self) -> Result<TrashEntry, TrashError> {
        self.record()?;
        Ok(self.entry)
    }

    /// Give up: put back everything that was moved, then remove the entry.
    /// If something cannot be put back, the entry is kept and listed instead,
    /// so nothing is lost.
    pub fn abort(self) {
        let mut all_back = true;
        for (original, stored) in self.moved.iter().rev() {
            if original.exists() || move_tree(stored, original).is_err() {
                all_back = false;
            }
        }
        if all_back {
            let _ = remove_tree(&self.trash.dir.join(&self.entry.id));
        } else {
            let _ = self.trash.write_manifest(&self.entry);
        }
    }
}
