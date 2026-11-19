//! Small file-system helpers. All of them only read, and none follow symlinks
//! while walking, so a link cycle cannot hang a scan.

use std::fs;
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
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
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
}
