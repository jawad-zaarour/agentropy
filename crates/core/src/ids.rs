//! How items are named, the same way by every provider.
//!
//! An id comes from what an item is and where it is, never from the tool that
//! found it. A file that two tools read (`~/.agents/skills`, `AGENTS.md`) is
//! then reported once, and lists both tools as its readers.

use crate::fsutil::fnv1a;
use crate::host::Os;
use crate::model::Kind;
use crate::paths::project_key;

pub(crate) fn entity_id(kind: Kind, path: &str, pointer: Option<&str>, os: Os) -> String {
    let key = format!("{}|{}", project_key(path, os), pointer.unwrap_or(""));
    format!("{}:{}", kind.as_str(), fnv1a(&key))
}

pub(crate) fn project_id(key: &str) -> String {
    format!("project:{}", fnv1a(key))
}

/// RFC 6901: escape one reference token of a JSON pointer.
pub(crate) fn pointer_token(token: &str) -> String {
    token.replace('~', "~0").replace('/', "~1")
}

pub(crate) fn truncate(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        text.to_string()
    } else {
        let cut: String = text.chars().take(max_chars).collect();
        format!("{cut}…")
    }
}
