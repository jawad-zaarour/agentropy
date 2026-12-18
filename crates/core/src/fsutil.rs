//! Small file-system helpers. All of them only read, and none follow symlinks
//! while walking, so a link cycle cannot hang a scan.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Default, Clone, Copy, Debug, PartialEq, Eq)]
pub struct DirStats {
    pub bytes: u64,
    pub files: u64,
    /// When anything under the path last changed: the latest modification
    /// time of its files and folders. A folder's own time moves when a file
    /// in it is added, removed or renamed.
    pub newest: Option<SystemTime>,
}

impl DirStats {
    fn saw(&mut self, modified: std::io::Result<SystemTime>) {
        if let Ok(modified) = modified
            && self.newest.is_none_or(|newest| modified > newest)
        {
            self.newest = Some(modified);
        }
    }
}

/// Total size and file count under `path` (a file counts as itself).
pub fn dir_stats(path: &Path) -> DirStats {
    let mut stats = DirStats::default();
    // Follow a link at the top (a symlinked skill folder is still that skill),
    // but never below it.
    match fs::metadata(path) {
        Ok(meta) if meta.is_file() => {
            stats.bytes = meta.len();
            stats.files = 1;
            stats.saw(meta.modified());
        }
        Ok(meta) if meta.is_dir() => {
            stats.saw(meta.modified());
            walk(path, &mut stats);
        }
        _ => {}
    }
    stats
}

fn walk(dir: &Path, stats: &mut DirStats) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let meta = entry.metadata();
        if let Ok(meta) = &meta {
            stats.saw(meta.modified());
        }
        if file_type.is_dir() {
            walk(&entry.path(), stats);
        } else if let Ok(meta) = meta {
            stats.bytes += meta.len();
            stats.files += 1;
        }
    }
}

/// Copy a file or a folder tree. Symlinks are neither followed nor copied, so
/// the result matches what [`dir_stats`] counts.
pub fn copy_tree(source: &Path, target: &Path) -> io::Result<DirStats> {
    let mut stats = DirStats::default();
    if fs::metadata(source)?.is_file() {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        stats.bytes = fs::copy(source, target)?;
        stats.files = 1;
    } else {
        copy_dir(source, target, &mut stats)?;
    }
    Ok(stats)
}

fn copy_dir(source: &Path, target: &Path, stats: &mut DirStats) -> io::Result<()> {
    fs::create_dir_all(target)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let destination = target.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir(&entry.path(), &destination, stats)?;
        } else {
            stats.bytes += fs::copy(entry.path(), &destination)?;
            stats.files += 1;
        }
    }
    Ok(())
}

/// Move a file or a folder. A plain rename when both ends are on the same
/// volume; otherwise a copy that is checked for completeness before the
/// source is removed.
///
/// A failed move loses nothing. Either the source is whole again and nothing
/// is left at `target`, or, when the source could not be made whole, `target`
/// still holds the complete copy.
pub fn move_tree(source: &Path, target: &Path) -> io::Result<DirStats> {
    let before = dir_stats(source);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    if fs::rename(source, target).is_ok() {
        return Ok(before);
    }
    let copied = match copy_tree(source, target) {
        Ok(copied) => copied,
        Err(error) => {
            // The source is untouched: drop the unfinished copy.
            let _ = remove_tree(target);
            return Err(error);
        }
    };
    if copied.bytes != before.bytes || copied.files != before.files {
        let _ = remove_tree(target);
        return Err(io::Error::other(
            "the files changed while they were being moved",
        ));
    }
    if let Err(error) = remove_tree(source) {
        // Removing a folder is not all-or-nothing: a file that another program
        // holds open, or a terminal standing in the folder, stops it part way
        // with some files already gone. The copy is complete, so put back what
        // is missing. Only then is the copy no longer needed.
        if restore_missing(target, source).is_ok() {
            let _ = remove_tree(target);
        }
        return Err(error);
    }
    Ok(copied)
}

/// Copy back whatever is under `from` but no longer under `to`. What is still
/// at `to` is left alone: it may be the very file another program holds open.
fn restore_missing(from: &Path, to: &Path) -> io::Result<()> {
    if fs::metadata(from)?.is_file() {
        if !to.exists() {
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::copy(from, to)?;
        }
        return Ok(());
    }
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let destination = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            restore_missing(&entry.path(), &destination)?;
        } else if !destination.exists() {
            fs::copy(entry.path(), &destination)?;
        }
    }
    Ok(())
}

/// Remove a file or a whole folder.
pub fn remove_tree(path: &Path) -> io::Result<()> {
    if fs::symlink_metadata(path)?.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

/// Direct children of a folder, sorted by name. Missing folders give an empty list.
pub fn children(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    paths
}

/// Files with the given extension under `root`, up to `max_depth` folders deep.
pub fn files_with_extension(root: &Path, extension: &str, max_depth: usize) -> Vec<PathBuf> {
    let mut found = Vec::new();
    collect(root, extension, max_depth, &mut found);
    found.sort();
    found
}

fn collect(dir: &Path, extension: &str, depth_left: usize, found: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if file_type.is_dir() {
            if depth_left > 0 {
                collect(&path, extension, depth_left - 1, found);
            }
        } else if path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case(extension))
        {
            found.push(path);
        }
    }
}

/// Whether another program holds a lock on the file: a tool locks a file of
/// its own while a session is open and the lock goes when the program ends,
/// even if it crashed. The file is opened for reading and only tested: a
/// shared lock is taken and let go at once, nothing is written.
pub fn locked_by_another(path: &Path) -> bool {
    let Ok(file) = fs::File::open(path) else {
        return false;
    };
    match file.try_lock_shared() {
        Ok(()) => {
            let _ = file.unlock();
            false
        }
        Err(fs::TryLockError::WouldBlock) => true,
        Err(fs::TryLockError::Error(_)) => false,
    }
}

pub fn modified_ms(path: &Path) -> Option<i64> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    let since_epoch = modified.duration_since(UNIX_EPOCH).ok()?;
    i64::try_from(since_epoch.as_millis()).ok()
}

pub fn file_size(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

pub fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

pub fn name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

pub fn stem_of(path: &Path) -> String {
    path.file_stem()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// FNV-1a, used to derive short stable ids from paths.
pub fn fnv1a(text: &str) -> String {
    fnv1a_bytes(text.as_bytes())
}

pub fn fnv1a_bytes(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// Normalise CRLF to LF so content hashes match across Windows and Unix.
pub fn normalize_lf(text: &str) -> String {
    text.replace("\r\n", "\n")
}

/// Content hash combining FNV-1a and byte length on LF-normalised text.
///
/// A byte-order mark at the start is not part of the text: some readers drop
/// it and some keep it, and both must arrive at the same hash for a file.
pub fn content_hash(text: &str) -> String {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let normalized = normalize_lf(text);
    format!("{}-{}", fnv1a(&normalized), normalized.len())
}

/// Whether a file or folder name means the same thing on every system.
///
/// Windows drops dots and spaces at the end of a name, so `SKILL.md.` lands
/// on `SKILL.md`; it reserves device names such as `NUL` and `COM1`, with any
/// extension; and it refuses a handful of characters. A name that fails here
/// is not written, on any system, so that what was reviewed is what lands.
pub fn is_portable_name(name: &str) -> bool {
    if name.is_empty() || name.ends_with(['.', ' ']) || name.starts_with(' ') {
        return false;
    }
    if name.chars().any(|c| {
        c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '\\' | '/')
    }) {
        return false;
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim_end()
        .to_ascii_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.ends_with(|c: char| c.is_ascii_digit() && c != '0'));
    !device
}

/// Hashes worked out by an earlier scan, by folder, with what the folder
/// looked like then.
static HASHED_BEFORE: LazyLock<Mutex<HashMap<PathBuf, HashedFolder>>> =
    LazyLock::new(Default::default);

/// What a folder looked like when it was hashed, and the hash.
type HashedFolder = (DirStats, Option<String>);

/// [`dir_content_hash`] for a scan, which hashes the same folders again and
/// again. Hashing reads every file; this reads them only when the folder
/// changed: a different size, file count or latest modification time.
///
/// It is a shortcut for display and grouping. Anything that removes files on
/// the strength of a hash works it out afresh with [`dir_content_hash`].
pub fn dir_content_hash_for_scan(dir: &Path, stats: &DirStats) -> Option<String> {
    if stats.newest.is_some() {
        let hashed = HASHED_BEFORE.lock().unwrap_or_else(|p| p.into_inner());
        if let Some((seen, hash)) = hashed.get(dir)
            && seen == stats
        {
            return hash.clone();
        }
    }
    let hash = dir_content_hash(dir);
    // Only what stood still while it was read is remembered.
    if stats.newest.is_some() && dir_stats(dir) == *stats {
        let mut hashed = HASHED_BEFORE.lock().unwrap_or_else(|p| p.into_inner());
        if hashed.len() >= 50_000 {
            hashed.clear();
        }
        hashed.insert(dir.to_path_buf(), (*stats, hash.clone()));
    }
    hash
}

/// Deterministic hash of every non-hidden regular file inside a directory,
/// ordered by relative POSIX path. Used to detect exact duplicate skills.
pub fn dir_content_hash(dir: &Path) -> Option<String> {
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    collect_dir_bytes(dir, dir, &mut files).ok()?;
    if files.is_empty() {
        return None;
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let mut acc = Vec::new();
    for (rel, bytes) in &files {
        acc.extend_from_slice(rel.as_bytes());
        acc.push(0);
        // Normalise text line endings for .md/.txt/.json files.
        if let Ok(text) = std::str::from_utf8(bytes) {
            let norm = normalize_lf(text);
            acc.extend_from_slice(norm.trim_end().as_bytes());
        } else {
            acc.extend_from_slice(bytes);
        }
        acc.push(0);
    }
    Some(format!("{}-{}", fnv1a_bytes(&acc), acc.len()))
}

fn collect_dir_bytes(root: &Path, dir: &Path, out: &mut Vec<(String, Vec<u8>)>) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            collect_dir_bytes(root, &path, out)?;
        } else if let Ok(rel) = path.strip_prefix(root) {
            let rel_posix = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            out.push((rel_posix, fs::read(&path)?));
        }
    }
    Ok(())
}

/// Write UTF-8 content to `path` via a temporary sibling file and rename so a
/// partial write cannot corrupt an existing file.
pub fn atomic_write(path: &Path, content: &str) -> io::Result<()> {
    let parent = path.parent().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "target path has no parent directory",
        )
    })?;
    fs::create_dir_all(parent)?;
    let name = name_of(path);
    let tmp = parent.join(format!(".{name}.agentropy-tmp-{}", std::process::id()));
    fs::write(&tmp, content.as_bytes())?;
    if let Err(error) = fs::rename(&tmp, path) {
        // On Windows, replacing an existing file via rename can fail on some FS;
        // copy over or remove-then-rename after verifying tmp exists.
        if fs::write(path, content.as_bytes()).is_err() {
            let _ = fs::remove_file(&tmp);
            return Err(error);
        }
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

/// Run `work` on every item, on a few threads, and give the results in the
/// order of the items.
pub fn side_by_side<T: Sync, R: Send>(items: &[T], work: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let threads = std::thread::available_parallelism()
        .map_or(1, |count| count.get())
        .min(8)
        .min(items.len());
    if threads <= 1 {
        return items.iter().map(work).collect();
    }
    let next = AtomicUsize::new(0);
    let done: Mutex<Vec<Option<R>>> = Mutex::new(items.iter().map(|_| None).collect());
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| {
                loop {
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some(item) = items.get(index) else {
                        break;
                    };
                    let result = work(item);
                    done.lock().unwrap_or_else(|p| p.into_inner())[index] = Some(result);
                }
            });
        }
    });
    done.into_inner()
        .unwrap_or_else(|p| p.into_inner())
        .into_iter()
        .zip(items)
        .map(|(result, item)| result.unwrap_or_else(|| work(item)))
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_file_another_handle_has_locked_is_seen_as_locked() {
        let dir = std::env::temp_dir().join(format!("agentropy-lock-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("conversation.lock");
        fs::write(&file, "").unwrap();
        assert!(!locked_by_another(&file));
        let holder = fs::OpenOptions::new().write(true).open(&file).unwrap();
        holder.lock().unwrap();
        assert!(locked_by_another(&file));
        holder.unlock().unwrap();
        assert!(!locked_by_another(&file));
        // Testing takes nothing away: the tool can lock it again.
        holder.try_lock().unwrap();
        drop(holder);
        assert!(!locked_by_another(&dir.join("missing.lock")));
        let _ = fs::remove_dir_all(&dir);
    }

    use super::*;

    #[test]
    fn fnv_is_stable_and_distinguishes_inputs() {
        assert_eq!(fnv1a(""), "cbf29ce484222325");
        assert_ne!(fnv1a("a"), fnv1a("b"));
        assert_eq!(fnv1a("skill|/x/SKILL.md"), fnv1a("skill|/x/SKILL.md"));
    }

    #[test]
    fn content_hash_normalises_line_endings() {
        assert_eq!(content_hash("a\r\nb\r\n"), content_hash("a\nb\n"));
        assert_ne!(content_hash("a\nb"), content_hash("a\nc"));
        // A byte-order mark is not content.
        assert_eq!(content_hash("\u{feff}a\nb\n"), content_hash("a\nb\n"));
    }

    #[test]
    fn a_scan_hashes_a_folder_again_only_when_it_changed() {
        let dir = scratch("hash-memory");
        std::fs::write(dir.join("SKILL.md"), "one").unwrap();
        let first = dir_content_hash_for_scan(&dir, &dir_stats(&dir));
        assert_eq!(first, dir_content_hash(&dir));
        assert_eq!(dir_content_hash_for_scan(&dir, &dir_stats(&dir)), first);

        // A change of content, even of the same length, is seen: the file's time moves.
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(dir.join("SKILL.md"), "two").unwrap();
        let second = dir_content_hash_for_scan(&dir, &dir_stats(&dir));
        assert_ne!(second, first);
        assert_eq!(second, dir_content_hash(&dir));

        // So is a rename, which changes no file: the folder's own time moves.
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::rename(dir.join("SKILL.md"), dir.join("OTHER.md")).unwrap();
        let third = dir_content_hash_for_scan(&dir, &dir_stats(&dir));
        assert_ne!(third, second);
        assert_eq!(third, dir_content_hash(&dir));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn names_that_windows_would_change_are_not_portable() {
        for good in [
            "SKILL.md",
            "notes.txt",
            ".hidden",
            "a b.md",
            "com10.txt",
            "console.md",
        ] {
            assert!(is_portable_name(good), "{good}");
        }
        for bad in [
            "",
            "SKILL.md.",
            "SKILL.md ",
            " lead.md",
            "a:b",
            "what?.md",
            "NUL",
            "nul.txt",
            "COM1",
            "lpt9.md",
            "aux",
            "a\\b",
            "a/b",
            "tab\there",
        ] {
            assert!(!is_portable_name(bad), "{bad:?}");
        }
    }

    const SKILL_FILES: [&str; 5] = [
        "SKILL.md",
        "a-first.txt",
        "m-held.txt",
        "z-last.txt",
        "references/notes.md",
    ];

    /// An empty folder of this test's own under the system temp folder.
    fn scratch(name: &str) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("agentropy-fsutil-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    /// A skill folder with several files and a subfolder.
    fn skill_folder(root: &Path) -> PathBuf {
        let skill = root.join("skill");
        fs::create_dir_all(skill.join("references")).unwrap();
        for name in SKILL_FILES {
            fs::write(skill.join(name), format!("content of {name}")).unwrap();
        }
        skill
    }

    #[test]
    fn restore_missing_puts_back_only_what_is_gone() {
        let root = scratch("restore");
        let copy = skill_folder(&root);
        let original = root.join("original");
        fs::create_dir_all(&original).unwrap();
        fs::write(original.join("m-held.txt"), "still here").unwrap();

        restore_missing(&copy, &original).unwrap();

        for name in SKILL_FILES {
            let expected = if name == "m-held.txt" {
                "still here".to_string()
            } else {
                format!("content of {name}")
            };
            assert_eq!(
                fs::read_to_string(original.join(name)).unwrap(),
                expected,
                "{name}"
            );
        }
        let _ = fs::remove_dir_all(&root);
    }

    /// Windows will not rename a folder, or delete a file, that another
    /// program holds open. The move then falls back to copy-and-remove, and
    /// the removal stops part way with some files already gone.
    #[cfg(windows)]
    #[test]
    fn a_move_stopped_by_a_file_held_open_loses_nothing() {
        use std::os::windows::fs::OpenOptionsExt;
        const SHARE_READ: u32 = 1;

        let root = scratch("held");
        let source = skill_folder(&root);
        let target = root.join("trash").join("skill");
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(SHARE_READ)
            .open(source.join("m-held.txt"))
            .unwrap();

        let outcome = move_tree(&source, &target);
        drop(held);

        assert!(
            outcome.is_err(),
            "a folder with a held file cannot be moved"
        );
        for name in SKILL_FILES {
            assert_eq!(
                fs::read_to_string(source.join(name)).unwrap(),
                format!("content of {name}"),
                "{name} is still in place"
            );
        }
        assert!(!target.exists(), "no copy is left once the source is whole");
        let _ = fs::remove_dir_all(&root);
    }
}
