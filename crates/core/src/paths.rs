//! Path handling for paths that come out of tool data files.
//!
//! These are plain string operations on purpose: a transcript written on
//! Windows holds `C:\work\app`, and that must be understood the same way when
//! a test runs on Linux, where `\` is not a separator for `std::path`.

use crate::host::Os;

/// A comparable key for a project path.
///
/// Tools disagree with themselves about spelling: Claude Code writes
/// `C:/work/app` in `~/.claude.json` and `C:\work\app` in transcripts. The key
/// uses forward slashes, no trailing slash, and lower case on Windows (where
/// the file system ignores case).
pub fn project_key(raw: &str, os: Os) -> String {
    let unified = strip_trailing_separators(&raw.trim().replace('\\', "/"));
    match os {
        Os::Windows => unified.to_lowercase(),
        Os::MacOs | Os::Linux => unified,
    }
}

/// The path as the user expects to read it on this operating system.
pub fn display_path(raw: &str, os: Os) -> String {
    let unified = strip_trailing_separators(&raw.trim().replace('\\', "/"));
    match os {
        Os::Windows => {
            let mut text = unified.replace('/', "\\");
            // Upper-case the drive letter: `c:\x` -> `C:\x`.
            let bytes = text.as_bytes();
            if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_lowercase() {
                let upper = (bytes[0] as char).to_ascii_uppercase().to_string();
                text.replace_range(0..1, &upper);
            }
            // A bare drive needs its separator back to stay a valid path.
            if text.len() == 2 && text.ends_with(':') {
                text.push('\\');
            }
            text
        }
        Os::MacOs | Os::Linux => unified,
    }
}

/// The last segment of a path, whichever separator it uses.
pub fn file_name(raw: &str) -> &str {
    let trimmed = raw.trim_end_matches(['/', '\\']);
    trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed)
}

/// Claude Code's folder name for a project under `~/.claude/projects/`:
/// every character that is not a letter or digit becomes `-`.
///
/// The encoding is lossy (`C:\a\b-c` and `C:\a\b\c` collide), so it must never
/// be decoded. agentropy only uses it to *match* a known path to a folder.
pub fn claude_encode(path: &str) -> String {
    path.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

fn strip_trailing_separators(unified: &str) -> String {
    let trimmed = unified.trim_end_matches('/');
    if trimmed.is_empty() && unified.starts_with('/') {
        "/".to_string()
    } else {
        trimmed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_windows_slash_styles_give_one_key() {
        let a = project_key("C:/Work/App", Os::Windows);
        let b = project_key("c:\\work\\app\\", Os::Windows);
        assert_eq!(a, "c:/work/app");
        assert_eq!(a, b);
    }

    #[test]
    fn unix_keys_keep_case() {
        assert_eq!(project_key("/home/me/App/", Os::Linux), "/home/me/App");
        assert_eq!(project_key("/", Os::Linux), "/");
    }

    #[test]
    fn display_uses_the_native_style() {
        assert_eq!(display_path("c:/work/app/", Os::Windows), "C:\\work\\app");
        assert_eq!(display_path("C:", Os::Windows), "C:\\");
        assert_eq!(display_path("/home/me/app/", Os::MacOs), "/home/me/app");
    }

    #[test]
    fn file_name_handles_either_separator() {
        assert_eq!(file_name("C:\\work\\app"), "app");
        assert_eq!(file_name("/home/me/app/"), "app");
        assert_eq!(file_name("app"), "app");
    }

    #[test]
    fn claude_folder_encoding_is_lossy() {
        assert_eq!(claude_encode("C:\\work\\b-c"), "C--work-b-c");
        assert_eq!(claude_encode("C:\\work\\b\\c"), "C--work-b-c");
        assert_eq!(claude_encode("C:\\work\\b_c"), "C--work-b-c");
    }
}
