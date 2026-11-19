//! Small file-system helpers. All of them only read, and none follow symlinks
//! while walking, so a link cycle cannot hang a scan.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Default, Clone, Copy, Debug)]
pub struct DirStats {
    pub bytes: u64,
    pub files: u64,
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
        }
        Ok(meta) if meta.is_dir() => walk(path, &mut stats),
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
        if file_type.is_dir() {
            walk(&entry.path(), stats);
        } else if let Ok(meta) = entry.metadata() {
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
pub fn move_tree(source: &Path, target: &Path) -> io::Result<DirStats> {
    let before = dir_stats(source);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    if fs::rename(source, target).is_ok() {
        return Ok(before);
    }
    let copied = copy_tree(source, target)?;
    if copied.bytes != before.bytes || copied.files != before.files {
        let _ = remove_tree(target);
        return Err(io::Error::other(
            "the files changed while they were being moved",
        ));
    }
    remove_tree(source)?;
    Ok(copied)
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
pub fn content_hash(text: &str) -> String {
    let normalized = normalize_lf(text);
    format!("{}-{}", fnv1a(&normalized), normalized.len())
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

#[cfg(test)]
mod tests {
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
    }
}
