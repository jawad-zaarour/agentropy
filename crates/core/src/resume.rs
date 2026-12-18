//! Going back into a session: the command its tool resumes it with, and the
//! folder that command is run in.
//!
//! Each provider says how its own sessions are resumed
//! ([`crate::Provider::resume`]); [`crate::terminal`] opens a terminal that
//! runs the command. Nothing here runs anything.

use std::path::PathBuf;

use crate::host::{Host, ReadError};
use crate::model::{Entity, Kind, Status};

/// A command that resumes one session, run in a terminal in `cwd`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Resume {
    /// The tool's name, as the user knows it ("Claude Code").
    pub tool: String,
    /// The program's name. Where it is is looked up only when a terminal is
    /// opened for it ([`Resume::located`]), so describing a resume is cheap.
    pub program: String,
    pub args: Vec<String>,
    /// The folder to resume in: the session's project.
    pub cwd: String,
    /// Where the tool's installer puts the program, looked at before the PATH.
    pub candidates: Vec<PathBuf>,
}

impl Resume {
    /// The command as a person would type it, for showing.
    pub fn display(&self) -> String {
        std::iter::once(&self.program)
            .chain(&self.args)
            .cloned()
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// The same, with the program's full path when it is found. Otherwise its
    /// name stays, for the terminal's shell to look up on its own PATH: an app
    /// started from the desktop may have a shorter PATH than the user's shell.
    pub fn located(mut self, host: &Host) -> Resume {
        if let Some(found) = host.find_program(&self.candidates, &self.program) {
            self.program = found;
        }
        self
    }
}

/// The id of the session, fit to be put on a command line: letters, digits,
/// `-`, `_` and `.`, not starting with `-`. Every tool's ids are of that form
/// (most are UUIDs); anything else is refused rather than quoted.
pub(crate) fn session_id(entity: &Entity) -> Result<&str, ReadError> {
    if entity.kind != Kind::Session {
        return Err(ReadError::Unsupported(
            "Only a session can be resumed.".to_string(),
        ));
    }
    let id = entity
        .attrs
        .get("sessionId")
        .and_then(|id| id.as_str())
        .unwrap_or("");
    if is_plain_id(id) {
        Ok(id)
    } else {
        Err(ReadError::Unsupported(
            "This session has no id its tool can resume it by.".to_string(),
        ))
    }
}

fn is_plain_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && !id.starts_with(['-', '.'])
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// A session its tool has open now is not resumed a second time: two
/// programs writing one conversation would spoil it. The scan says which are
/// open; the screens offer the action only for the others, and this is the
/// check at the moment of resuming.
pub fn not_open(entity: &Entity) -> Result<(), ReadError> {
    let open = |key: &str| entity.attrs.get(key).and_then(|v| v.as_bool()) == Some(true);
    if open("openNow") || open("stillBeingWritten") {
        return Err(ReadError::Unsupported(
            "This session is open now, in another window. Switch to that window, or close it first."
                .to_string(),
        ));
    }
    Ok(())
}

/// A session its tool set aside cannot be resumed: the tool no longer finds it by its id.
pub(crate) fn not_set_aside(entity: &Entity) -> Result<(), ReadError> {
    if entity.status == Status::Orphaned {
        return Err(ReadError::Unsupported(
            "This session was set aside by its tool and cannot be resumed.".to_string(),
        ));
    }
    Ok(())
}

/// The folder the session ran in, when it is still there.
pub(crate) fn own_folder(host: &Host, entity: &Entity) -> Option<String> {
    entity
        .attrs
        .get("cwd")
        .and_then(|cwd| cwd.as_str())
        .and_then(|cwd| host.project_dir(cwd))
        .map(|dir| dir.to_string_lossy().into_owned())
}

/// The folder the session ran in, if it is still there. `required`: the tool
/// finds the session only from that folder (Claude Code keeps sessions per
/// folder); otherwise the home folder will do.
pub(crate) fn folder(host: &Host, entity: &Entity, required: bool) -> Result<String, ReadError> {
    let recorded = entity
        .attrs
        .get("cwd")
        .and_then(|cwd| cwd.as_str())
        .filter(|cwd| !cwd.trim().is_empty());
    let home = || host.home.to_string_lossy().into_owned();
    match recorded.map(|cwd| (cwd, host.project_dir(cwd))) {
        Some((_, Some(dir))) => Ok(dir.to_string_lossy().into_owned()),
        Some((cwd, None)) if required => Err(ReadError::Unsupported(format!(
            "The folder this session ran in is gone: {cwd}"
        ))),
        None if required => Err(ReadError::Unsupported(
            "This session does not say which folder it ran in.".to_string(),
        )),
        _ => Ok(home()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_plain_id_goes_on_a_command_line() {
        for id in [
            "6f1c2a9e-4b7d-4e21-9a3c-0d5e8f7a1b2c",
            "conv_one",
            "rollout.2026",
        ] {
            assert!(is_plain_id(id), "{id}");
        }
        for id in [
            "",
            "-rf",
            ".hidden",
            "a b",
            "a&b",
            "a\"b",
            "a;b",
            "a$b",
            "a%b",
            "a\nb",
            "é",
            &"x".repeat(129),
        ] {
            assert!(!is_plain_id(id), "{id:?}");
        }
    }

    #[test]
    fn the_command_is_shown_as_typed() {
        let resume = Resume {
            tool: "Codex".to_string(),
            program: "codex".to_string(),
            args: vec!["resume".to_string(), "abc".to_string()],
            cwd: "C:\\work".to_string(),
            candidates: Vec::new(),
        };
        assert_eq!(resume.display(), "codex resume abc");
    }
}
