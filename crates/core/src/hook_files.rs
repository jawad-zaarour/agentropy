//! The files a hook needs beside its entry in a settings file.
//!
//! A hook of the `command` kind often runs a script: `python3
//! .claude/hooks/guard.py`. The entry and the script belong together. A hook
//! installed without its script does nothing: Claude Code reports an error
//! that does not block, and the action it was meant to check goes ahead.
//!
//! This module answers two questions from text alone, without touching the
//! disk or the network:
//!
//! - which files does a command name ([`named_in`]);
//! - where may such a file be put ([`place_of`]).
//!
//! The place comes from the path the hook itself uses, never from where the
//! hook was found, so the same rules hold for every catalog. A file goes
//! either into the project (`.claude/hooks/guard.py`) or into the home folder
//! (`~/.claude/scripts/…`), and in both only under the folders that are meant
//! for it. A hook is not a way to write a settings file, a skill or a memory
//! file.

use crate::fsutil::is_portable_name;

/// The folders, below a project or the home folder, that take a hook's files.
pub const HOOK_FILE_FOLDERS: &[&str] = &[".claude/hooks/", ".claude/scripts/"];

/// What a hook's command can run without anything in front of it.
const SCRIPT_EXTENSIONS: &[&str] = &[
    "py", "sh", "bash", "zsh", "js", "mjs", "cjs", "ts", "rb", "pl", "php", "ps1",
];

const MAX_LENGTH: usize = 200;
const MAX_DEPTH: usize = 8;

/// What a path in a hook is counted from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HookFileBase {
    /// The project the hook is installed into.
    Project,
    /// The user's home folder.
    Home,
}

/// Where a hook expects one of its files.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HookFilePlace {
    pub base: HookFileBase,
    /// Below the base, with forward slashes: `.claude/hooks/guard.py`.
    pub relative: String,
}

impl HookFilePlace {
    /// The place as a hook writes it: `.claude/hooks/guard.py` in a project,
    /// `~/.claude/scripts/guard.sh` in the home folder.
    pub fn shown(&self) -> String {
        match self.base {
            HookFileBase::Project => self.relative.clone(),
            HookFileBase::Home => format!("~/{}", self.relative),
        }
    }

    /// The last part: the file's own name.
    pub fn file_name(&self) -> &str {
        self.relative.rsplit('/').next().unwrap_or("")
    }

    /// True when the file is something a command runs, by its name. A hook can
    /// also name a file it only writes to, such as a log.
    pub fn is_script(&self) -> bool {
        match self.file_name().rsplit_once('.') {
            Some((_, extension)) => SCRIPT_EXTENSIONS
                .iter()
                .any(|known| extension.eq_ignore_ascii_case(known)),
            None => true,
        }
    }
}

const HOME_PREFIXES: &[&str] = &["~/", "$HOME/", "${HOME}/"];
const PROJECT_PREFIXES: &[&str] = &[
    "$CLAUDE_PROJECT_DIR/",
    "${CLAUDE_PROJECT_DIR}/",
    "$env:CLAUDE_PROJECT_DIR/",
];

/// Where a hook's file goes, from the path as the hook writes it.
///
/// The error says, in words that can be shown, why the path is refused.
pub fn place_of(raw: &str) -> Result<HookFilePlace, String> {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| *c != '"' && *c != '\'')
        .collect::<String>()
        .replace('\\', "/");
    if cleaned.is_empty() || cleaned.len() > MAX_LENGTH {
        return Err("it is empty or too long".to_string());
    }

    let (base, rest) = if let Some(rest) = strip_any(&cleaned, HOME_PREFIXES) {
        (HookFileBase::Home, rest)
    } else if let Some(rest) = strip_any(&cleaned, PROJECT_PREFIXES) {
        (HookFileBase::Project, rest)
    } else {
        (HookFileBase::Project, cleaned.as_str())
    };
    let mut rest = rest;
    while let Some(shorter) = rest.strip_prefix("./") {
        rest = shorter;
    }
    if rest.starts_with('/')
        || rest.starts_with('~')
        || rest.contains(':')
        || rest.contains('$')
        || rest.contains('%')
    {
        return Err("it is not a path inside the project or the home folder".to_string());
    }
    if !HOOK_FILE_FOLDERS
        .iter()
        .any(|folder| rest.starts_with(folder))
    {
        return Err("a hook's files go under .claude/hooks or .claude/scripts".to_string());
    }

    let segments: Vec<&str> = rest.split('/').collect();
    if segments.len() > MAX_DEPTH {
        return Err("it is nested too deeply".to_string());
    }
    for (index, segment) in segments.iter().enumerate() {
        // The first segment is `.claude` itself.
        let hidden = index > 0 && (segment.starts_with(".git") || segment.starts_with(".env"));
        if segment.is_empty()
            || *segment == "."
            || *segment == ".."
            || hidden
            || segment.chars().any(char::is_control)
            || !is_portable_name(segment)
        {
            return Err(format!("the part '{segment}' is not a usable name"));
        }
    }
    Ok(HookFilePlace {
        base,
        relative: rest.to_string(),
    })
}

fn strip_any<'a>(text: &'a str, prefixes: &[&str]) -> Option<&'a str> {
    prefixes.iter().find_map(|prefix| text.strip_prefix(prefix))
}

/// A character that can be part of a path as a command writes it, including
/// the variable in front of it (`${CLAUDE_PROJECT_DIR}/…`, `$env:HOME\…`).
fn in_front(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '$' | '~' | '{' | '}' | ':' | '/' | '-')
}

fn behind(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '/' | '-' | '+' | '@')
}

/// The files of its own that a command names: every path under a `.claude`
/// folder of the project or the home folder that [`place_of`] accepts. A path
/// the command builds at run time, or one on another machine's disk, is not
/// among them.
pub fn named_in(command: &str) -> Vec<HookFilePlace> {
    // Quotes go first: `"$CLAUDE_PROJECT_DIR"/.claude/hooks/x.sh` is one path.
    let text: Vec<char> = command
        .chars()
        .filter(|c| *c != '"' && *c != '\'')
        .map(|c| if c == '\\' { '/' } else { c })
        .collect();
    let needle: Vec<char> = ".claude/".chars().collect();
    let mut found: Vec<HookFilePlace> = Vec::new();
    let mut at = 0;
    while at + needle.len() <= text.len() {
        if text[at..at + needle.len()] != needle[..] {
            at += 1;
            continue;
        }
        let mut start = at;
        while start > 0 && in_front(text[start - 1]) {
            start -= 1;
        }
        let mut end = at + needle.len();
        while end < text.len() && behind(text[end]) {
            end += 1;
        }
        let word: String = text[start..end].iter().collect();
        // A sentence can end right behind a path.
        let word = word.trim_end_matches('.');
        if !word.ends_with('/')
            && let Ok(place) = place_of(word)
            && !found.contains(&place)
        {
            found.push(place);
        }
        at = end.max(at + 1);
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(relative: &str) -> HookFilePlace {
        HookFilePlace {
            base: HookFileBase::Project,
            relative: relative.to_string(),
        }
    }

    fn home(relative: &str) -> HookFilePlace {
        HookFilePlace {
            base: HookFileBase::Home,
            relative: relative.to_string(),
        }
    }

    #[test]
    fn a_place_is_read_from_the_path_as_the_hook_writes_it() {
        assert_eq!(
            place_of(".claude/hooks/guard.py"),
            Ok(project(".claude/hooks/guard.py"))
        );
        assert_eq!(
            place_of("./.claude/hooks/guard.py"),
            Ok(project(".claude/hooks/guard.py"))
        );
        assert_eq!(
            place_of("\"$CLAUDE_PROJECT_DIR\"/.claude/hooks/guard.sh"),
            Ok(project(".claude/hooks/guard.sh"))
        );
        assert_eq!(
            place_of("${CLAUDE_PROJECT_DIR}/.claude/hooks/guard.sh"),
            Ok(project(".claude/hooks/guard.sh"))
        );
        assert_eq!(
            place_of("$env:CLAUDE_PROJECT_DIR\\.claude\\hooks\\guard.ps1"),
            Ok(project(".claude/hooks/guard.ps1"))
        );
        assert_eq!(
            place_of("~/.claude/scripts/game/start.sh"),
            Ok(home(".claude/scripts/game/start.sh"))
        );
        assert_eq!(
            place_of("$HOME/.claude/scripts/game/index.html"),
            Ok(home(".claude/scripts/game/index.html"))
        );
        assert_eq!(
            home(".claude/scripts/a.sh").shown(),
            "~/.claude/scripts/a.sh"
        );
        assert_eq!(project(".claude/hooks/a.sh").shown(), ".claude/hooks/a.sh");
    }

    #[test]
    fn a_hook_cannot_put_a_file_anywhere_else() {
        for refused in [
            "",
            // Not a hook's file: these are read by Claude Code as something else.
            ".claude/settings.json",
            ".claude/settings.local.json",
            ".claude/skills/x/SKILL.md",
            ".claude/agents/x.md",
            ".claude/CLAUDE.md",
            "~/.claude/CLAUDE.md",
            "~/.claude.json",
            "CLAUDE.md",
            "src/main.rs",
            // Out of the folder it names.
            ".claude/hooks/../settings.json",
            ".claude/hooks/../../.bashrc",
            "~/.claude/hooks/../../.ssh/authorized_keys",
            // Another machine's disk, another variable, another user's home.
            "/home/someone/.claude/hooks/x.sh",
            "C:/Users/someone/.claude/hooks/x.sh",
            "$OTHER/.claude/hooks/x.sh",
            "${CLAUDE_PLUGIN_ROOT}/hooks/x.sh",
            "~someone/.claude/hooks/x.sh",
            "%USERPROFILE%/.claude/hooks/x.sh",
            // Names that are trouble.
            ".claude/hooks/",
            ".claude/hooks//x.sh",
            ".claude/hooks/.env",
            ".claude/hooks/.git/config",
            ".claude/hooks/CON",
            ".claude/hooks/guard.py.",
            ".claude/hooks/a/b/c/d/e/f/g/h.sh",
        ] {
            assert!(place_of(refused).is_err(), "{refused:?} must be refused");
        }
    }

    #[test]
    fn the_files_a_command_names_are_found_in_every_way_of_writing_them() {
        // Each of these is a command from the catalog.
        assert_eq!(
            named_in("python3 .claude/hooks/dangerous-command-blocker.py"),
            [project(".claude/hooks/dangerous-command-blocker.py")]
        );
        assert_eq!(
            named_in("python3 \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/conventional-commits.py"),
            [project(".claude/hooks/conventional-commits.py")]
        );
        assert_eq!(
            named_in("bash $CLAUDE_PROJECT_DIR/.claude/hooks/langsmith-tracing.sh"),
            [project(".claude/hooks/langsmith-tracing.sh")]
        );
        assert_eq!(
            named_in(
                "bash \"$HOME/.claude/scripts/plan-mode-game/start.sh\" && bash \"$HOME/.claude/scripts/plan-mode-game/announce.sh\" start"
            ),
            [
                home(".claude/scripts/plan-mode-game/start.sh"),
                home(".claude/scripts/plan-mode-game/announce.sh"),
            ]
        );
        // The same file twice is one file.
        assert_eq!(
            named_in("test -x .claude/hooks/a.sh && .claude/hooks/a.sh"),
            [project(".claude/hooks/a.sh")]
        );
        // PowerShell writes it with backslashes.
        assert_eq!(
            named_in("& \"$env:CLAUDE_PROJECT_DIR\\.claude\\hooks\\check.ps1\""),
            [project(".claude/hooks/check.ps1")]
        );
    }

    #[test]
    fn what_is_not_a_file_of_the_hook_is_left_alone() {
        for command in [
            // No file at all.
            "if [[ \"$CLAUDE_TOOL_NAME\" == \"Edit\" ]]; then npx prettier --write \"$CLAUDE_TOOL_FILE_PATH\"; fi",
            "jq -r .tool_input.command",
            // A log the hook writes: not under a folder for a hook's files.
            "echo \"$(date): done\" >> ~/.claude/command-log.txt",
            "echo edit >> $CLAUDE_PROJECT_DIR/.claude/edit-log.txt",
            // A folder, not a file.
            "mkdir -p .claude/hooks/",
            // A plugin's own file, an absolute path, a path built at run time.
            "${CLAUDE_PLUGIN_ROOT}/hooks/format.sh",
            "/Users/someone/.claude/hooks/x.sh",
            "$(dirname \"$0\")/.claude/hooks/x.sh",
            "$SOMEWHERE/.claude/hooks/x.sh",
        ] {
            assert_eq!(named_in(command), [], "{command}");
        }
    }

    #[test]
    fn a_script_is_told_from_a_file_that_is_only_written() {
        assert!(project(".claude/hooks/guard.py").is_script());
        assert!(project(".claude/hooks/guard.PS1").is_script());
        assert!(project(".claude/hooks/guard").is_script());
        assert!(!project(".claude/hooks/state.json").is_script());
        assert!(!project(".claude/hooks/run.log").is_script());
        assert_eq!(project(".claude/hooks/guard.py").file_name(), "guard.py");
    }
}
