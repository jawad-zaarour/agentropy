//! Opening a terminal window that runs a command, on each system.
//!
//! [`plan`] decides what to start and is a pure function, so every system's
//! launch is tested on any machine; [`open`] writes the script it needs and
//! starts the first terminal that can be started.
//!
//! - Windows: `cmd /c start` opens a new console running `cmd /k`, so the
//!   window stays open after the tool exits. Windows 11 hosts it in the
//!   user's default terminal (Windows Terminal or the classic console).
//!   `start` makes the console itself: a console started straight from this
//!   app would be handed the app's own input and output, which a desktop
//!   app does not have.
//! - macOS: a `.command` script opened with `open`, which hands it to the
//!   user's terminal (Terminal unless another was chosen). It needs no
//!   permission to control another app.
//! - Linux: the same script, run by the first terminal found: the one named
//!   in `$TERMINAL`, then `xdg-terminal-exec`, the system's default
//!   (`x-terminal-emulator`), then the common ones by name.
//!
//! The script goes to the folder, runs the tool, then leaves the user in
//! their shell there, as if they had typed the command themselves. It
//! deletes itself as it starts.

use std::path::{Path, PathBuf};

use serde::Serialize;
use ts_rs::TS;

use crate::host::{Host, Os};
use crate::resume::Resume;

/// What was opened, for telling the user.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Opened {
    /// The terminal ("Windows console", "Terminal", "konsole").
    pub terminal: String,
    /// The command it runs, as typed.
    pub command: String,
    /// The folder it runs in.
    pub cwd: String,
}

/// One way to start a terminal.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Launch {
    /// What is started, as the user would call it ("Windows console", "konsole").
    pub terminal: String,
    pub program: String,
    pub args: Vec<String>,
    /// Windows only: the arguments as one line, given as written, since `cmd`
    /// reads its command line by rules of its own.
    pub raw_args: Option<String>,
    pub cwd: String,
    /// Windows only: the program runs without a window. It is the `cmd` that
    /// only starts the console the user sees.
    pub hidden: bool,
}

/// Linux terminals by name, and the arguments that make each run a program:
/// the program and its arguments follow them.
const LINUX_TERMINALS: &[(&str, &[&str])] = &[
    ("xdg-terminal-exec", &[]),
    ("x-terminal-emulator", &["-e"]),
    ("gnome-terminal", &["--"]),
    ("ptyxis", &["--"]),
    ("kgx", &["-e"]),
    ("konsole", &["-e"]),
    ("xfce4-terminal", &["-x"]),
    ("mate-terminal", &["-x"]),
    ("tilix", &["-e"]),
    ("terminator", &["-x"]),
    ("kitty", &[]),
    ("alacritty", &["-e"]),
    ("wezterm", &["start", "--"]),
    ("foot", &[]),
    ("xterm", &["-e"]),
];

/// What to start, in order of preference. On macOS and Linux the command runs
/// from a script at `script`, written by [`script`] beforehand. `env` reads
/// the environment; `find` says whether a program is on this machine.
pub fn plan(
    os: Os,
    resume: &Resume,
    script: &Path,
    env: impl Fn(&str) -> Option<String>,
    find: impl Fn(&str) -> Option<String>,
) -> Result<Vec<Launch>, String> {
    let launch = |terminal: &str, program: String, args: Vec<String>| Launch {
        terminal: terminal.to_string(),
        program,
        args,
        raw_args: None,
        cwd: resume.cwd.clone(),
        hidden: false,
    };
    let script = script.to_string_lossy().into_owned();
    match os {
        Os::Windows => {
            let shell = env("ComSpec")
                .filter(|path| !path.is_empty())
                .or_else(|| env("SystemRoot").map(|root| format!("{root}\\System32\\cmd.exe")))
                .unwrap_or_else(|| "cmd.exe".to_string());
            if !windows_safe(&shell) {
                return Err(format!("This cannot be run safely: {shell}"));
            }
            // `start "<title>" "<cmd>" /s /k ""<program>" <args>"`: the console's
            // `cmd` takes off the outer quotes and runs the rest.
            let title: String = resume
                .tool
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == ' ')
                .collect();
            let raw = format!(
                "/d /c start \"{title} session\" \"{shell}\" /s /k \"{}\"",
                windows_line(resume)?
            );
            Ok(vec![Launch {
                raw_args: Some(raw),
                hidden: true,
                ..launch("Windows console", shell.clone(), Vec::new())
            }])
        }
        Os::MacOs => Ok(vec![launch(
            "Terminal",
            "/usr/bin/open".to_string(),
            vec![script],
        )]),
        Os::Linux => {
            let run = ["/bin/sh".to_string(), script];
            let mut launches = Vec::new();
            // The user's own choice first. Most terminals take `-e`.
            if let Some(chosen) = env("TERMINAL").filter(|name| !name.trim().is_empty()) {
                let name = Path::new(chosen.trim())
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let lead = LINUX_TERMINALS
                    .iter()
                    .find(|(known, _)| *known == name)
                    .map_or(&["-e"][..], |(_, lead)| *lead);
                if let Some(program) = find(chosen.trim()) {
                    launches.push(launch(&name, program, with(lead, &run)));
                }
            }
            for (name, lead) in LINUX_TERMINALS {
                if let Some(program) = find(name)
                    && !launches.iter().any(|known| known.program == program)
                {
                    launches.push(launch(name, program, with(lead, &run)));
                }
            }
            if launches.is_empty() {
                return Err(format!(
                    "No terminal was found. Set $TERMINAL, or run this in one: cd {} && {}",
                    shell_quote(&resume.cwd),
                    resume.display()
                ));
            }
            Ok(launches)
        }
    }
}

fn with(lead: &[&str], run: &[String]) -> Vec<String> {
    lead.iter()
        .map(|arg| arg.to_string())
        .chain(run.iter().cloned())
        .collect()
}

/// Whether a path can go on a `cmd` line. The line is read twice, by the
/// `cmd` that runs `start` and by the one in the console, and in the first
/// the program's path ends up outside quotes. `cmd` expands `%NAME%` even
/// between quotes and has no escape that works there. So a path that holds
/// any of `cmd`'s signs is refused: the program's bare name is used instead.
pub fn windows_safe(path: &str) -> bool {
    !path.is_empty() && !path.contains(['"', '%', '!', '&', '|', '<', '>', '^', '\n', '\r'])
}

/// The command for `cmd /s /k "…"`. The program is quoted; the arguments are
/// plain words ([`crate::resume`] lets nothing else through), so they need
/// no quoting.
fn windows_line(resume: &Resume) -> Result<String, String> {
    if !windows_safe(&resume.program) {
        return Err(format!(
            "This cannot be run in a Windows console safely: {}",
            resume.program
        ));
    }
    if let Some(bad) = resume.args.iter().find(|arg| {
        !arg.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
    }) {
        return Err(format!("This argument cannot be passed safely: {bad}"));
    }
    Ok(std::iter::once(format!("\"{}\"", resume.program))
        .chain(resume.args.iter().cloned())
        .collect::<Vec<_>>()
        .join(" "))
}

/// A word for `sh`, between single quotes: nothing inside them is special
/// but the quote itself, which is closed, escaped and reopened.
pub fn shell_quote(word: &str) -> String {
    format!("'{}'", word.replace('\'', "'\\''"))
}

/// The script that macOS and Linux terminals run.
pub fn script(resume: &Resume) -> String {
    let command = std::iter::once(&resume.program)
        .chain(&resume.args)
        .map(|word| shell_quote(word))
        .collect::<Vec<_>>()
        .join(" ");
    format!(
        "#!/bin/sh\n\
         # Written by agentropy to resume a {tool} session. It deletes itself.\n\
         rm -f -- \"$0\"\n\
         # Where tools are often installed, should the terminal not look there.\n\
         PATH=\"$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin\"\n\
         cd -- {cwd} || exit 1\n\
         {command}\n\
         # The folder stays open in the user's shell, as if they had typed the command.\n\
         exec \"${{SHELL:-/bin/sh}}\" -l\n",
        tool = resume.tool.replace(['\n', '\r'], " "),
        cwd = shell_quote(&resume.cwd),
    )
}

/// Open a terminal that resumes the session.
pub fn open(host: &Host, resume: &Resume) -> Result<Opened, String> {
    if host.is_fixture() {
        return Err("Fixtures cannot open a terminal.".to_string());
    }
    if !Path::new(&resume.cwd).is_dir() {
        return Err(format!("The folder is gone: {}", resume.cwd));
    }
    let typed = resume.display();
    let located = resume.clone().located(host);
    // A path `cmd` cannot take as it is: its name, looked up on the PATH, will do.
    let resume = if host.os == Os::Windows && !windows_safe(&located.program) {
        resume
    } else {
        &located
    };
    let script_path = script_path(host);
    let launches = plan(
        host.os,
        resume,
        &script_path,
        |key| host.env(key).map(str::to_string),
        |name| host.find_program(&[], name),
    )?;
    if host.os != Os::Windows {
        write_script(&script_path, &script(resume)).map_err(|error| {
            format!("Could not write the script that opens the terminal: {error}")
        })?;
    }
    let mut failures = Vec::new();
    for launch in &launches {
        match spawn(launch) {
            Ok(()) => {
                return Ok(Opened {
                    terminal: launch.terminal.clone(),
                    command: typed,
                    cwd: resume.cwd.clone(),
                });
            }
            Err(error) => failures.push(format!("{}: {error}", launch.terminal)),
        }
    }
    let _ = std::fs::remove_file(&script_path);
    Err(format!(
        "No terminal could be opened. {}",
        failures.join("; ")
    ))
}

/// A new name each time, in the app's own folder: the script deletes itself.
fn script_path(host: &Host) -> PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|time| time.as_nanos())
        .unwrap_or_default();
    let extension = if host.os == Os::MacOs {
        "command"
    } else {
        "sh"
    };
    host.data_dir()
        .join("terminal")
        .join(format!("resume-{}-{stamp}.{extension}", std::process::id()))
}

fn write_script(path: &Path, text: &str) -> std::io::Result<()> {
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    std::fs::write(path, text)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

fn spawn(launch: &Launch) -> std::io::Result<()> {
    let mut command = std::process::Command::new(&launch.program);
    command
        .args(&launch.args)
        .current_dir(&launch.cwd)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if let Some(raw) = &launch.raw_args {
            command.raw_arg(raw);
        }
        if launch.hidden {
            command.creation_flags(CREATE_NO_WINDOW);
        }
    }
    // The terminal lives on by itself; it is not waited for.
    command.spawn().map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resume(program: &str, cwd: &str) -> Resume {
        Resume {
            tool: "Claude Code".to_string(),
            program: program.to_string(),
            args: vec!["--resume".to_string(), "6f1c2a9e-4b7d".to_string()],
            cwd: cwd.to_string(),
            candidates: Vec::new(),
        }
    }

    fn none(_: &str) -> Option<String> {
        None
    }

    #[test]
    fn windows_opens_a_console_that_stays_open_in_the_folder() {
        let resume = resume(
            "C:\\Users\\Ann Lee\\.local\\bin\\claude.exe",
            "C:\\work\\my app",
        );
        let env =
            |key: &str| (key == "ComSpec").then(|| "C:\\Windows\\system32\\cmd.exe".to_string());
        let launches = plan(Os::Windows, &resume, Path::new("unused"), env, none).unwrap();
        assert_eq!(
            launches,
            vec![Launch {
                terminal: "Windows console".to_string(),
                program: "C:\\Windows\\system32\\cmd.exe".to_string(),
                args: Vec::new(),
                raw_args: Some(
                    "/d /c start \"Claude Code session\" \"C:\\Windows\\system32\\cmd.exe\" /s /k \"\"C:\\Users\\Ann Lee\\.local\\bin\\claude.exe\" --resume 6f1c2a9e-4b7d\""
                        .to_string()
                ),
                cwd: "C:\\work\\my app".to_string(),
                hidden: true,
            }]
        );
    }

    #[test]
    fn windows_finds_cmd_without_comspec() {
        let env = |key: &str| (key == "SystemRoot").then(|| "D:\\Windows".to_string());
        let launches = plan(
            Os::Windows,
            &resume("claude", "C:\\w"),
            Path::new("x"),
            env,
            none,
        )
        .unwrap();
        assert_eq!(launches[0].program, "D:\\Windows\\System32\\cmd.exe");
        let launches = plan(
            Os::Windows,
            &resume("claude", "C:\\w"),
            Path::new("x"),
            none,
            none,
        )
        .unwrap();
        assert_eq!(launches[0].program, "cmd.exe");
        assert_eq!(
            launches[0].raw_args.as_deref(),
            Some(
                "/d /c start \"Claude Code session\" \"cmd.exe\" /s /k \"\"claude\" --resume 6f1c2a9e-4b7d\""
            )
        );
    }

    #[test]
    fn windows_refuses_what_cmd_would_expand_or_split() {
        for program in [
            "C:\\100%PATH%\\claude.exe",
            "C:\\a\"b\\claude.exe",
            "C:\\a\nb\\c.exe",
            // Outside quotes in the `cmd` that runs `start`: it would end the command there.
            "C:\\Tom & Ann\\claude.exe",
            "C:\\a|b\\claude.exe",
            "C:\\a^b\\claude.exe",
            "",
        ] {
            let error = plan(
                Os::Windows,
                &resume(program, "C:\\w"),
                Path::new("x"),
                none,
                none,
            );
            assert!(error.is_err(), "{program:?}");
            assert!(!windows_safe(program), "{program:?}");
        }
        let mut bad = resume("claude", "C:\\w");
        bad.args.push("a&calc".to_string());
        assert!(plan(Os::Windows, &bad, Path::new("x"), none, none).is_err());
        // Spaces and brackets are only characters.
        assert!(windows_safe("C:\\Program Files (x86)\\Tools\\claude.exe"));
        // The folder never goes on the line: a folder of any name is fine.
        let odd_folder = resume("claude", "C:\\100% & done");
        assert!(plan(Os::Windows, &odd_folder, Path::new("x"), none, none).is_ok());
    }

    #[test]
    fn macos_hands_a_command_file_to_the_users_terminal() {
        let launches = plan(
            Os::MacOs,
            &resume("/opt/homebrew/bin/claude", "/Users/ann/app"),
            Path::new("/Users/ann/Library/Application Support/agentropy/terminal/r.command"),
            none,
            none,
        )
        .unwrap();
        assert_eq!(launches.len(), 1);
        assert_eq!(launches[0].program, "/usr/bin/open");
        assert_eq!(
            launches[0].args,
            vec!["/Users/ann/Library/Application Support/agentropy/terminal/r.command"]
        );
        assert_eq!(launches[0].cwd, "/Users/ann/app");
        assert_eq!(launches[0].raw_args, None);
    }

    #[test]
    fn linux_tries_the_users_terminal_then_the_default_then_known_ones() {
        let found = [
            "/usr/bin/x-terminal-emulator",
            "/usr/bin/konsole",
            "/usr/bin/kitty",
            "/usr/bin/wezterm",
        ];
        let find = |name: &str| {
            let name = Path::new(name)
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned();
            found
                .iter()
                .find(|path| path.ends_with(&format!("/{name}")))
                .map(|path| path.to_string())
        };
        let env = |key: &str| (key == "TERMINAL").then(|| "kitty".to_string());
        let launches = plan(
            Os::Linux,
            &resume("claude", "/home/ann/app"),
            Path::new("/tmp/r.sh"),
            env,
            find,
        )
        .unwrap();
        let shown: Vec<(String, Vec<String>)> = launches
            .iter()
            .map(|launch| (launch.program.clone(), launch.args.clone()))
            .collect();
        let args = |lead: &[&str]| {
            lead.iter()
                .chain(&["/bin/sh", "/tmp/r.sh"])
                .map(|arg| arg.to_string())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            shown,
            vec![
                ("/usr/bin/kitty".to_string(), args(&[])),
                ("/usr/bin/x-terminal-emulator".to_string(), args(&["-e"])),
                ("/usr/bin/konsole".to_string(), args(&["-e"])),
                ("/usr/bin/wezterm".to_string(), args(&["start", "--"])),
            ]
        );
        assert!(launches.iter().all(|launch| launch.cwd == "/home/ann/app"));
    }

    #[test]
    fn linux_takes_an_unknown_terminal_from_terminal_with_e() {
        let find = |name: &str| (name == "/opt/myterm/bin/myterm").then(|| name.to_string());
        let env = |key: &str| (key == "TERMINAL").then(|| "/opt/myterm/bin/myterm".to_string());
        let launches = plan(
            Os::Linux,
            &resume("claude", "/w"),
            Path::new("/tmp/r.sh"),
            env,
            find,
        )
        .unwrap();
        assert_eq!(launches.len(), 1);
        assert_eq!(launches[0].terminal, "myterm");
        assert_eq!(launches[0].args, vec!["-e", "/bin/sh", "/tmp/r.sh"]);
    }

    #[test]
    fn linux_without_a_terminal_says_what_to_type() {
        let error = plan(
            Os::Linux,
            &resume("claude", "/home/ann/it's"),
            Path::new("/tmp/r.sh"),
            none,
            none,
        )
        .unwrap_err();
        assert!(
            error.contains("cd '/home/ann/it'\\''s' && claude --resume 6f1c2a9e-4b7d"),
            "{error}"
        );
    }

    #[test]
    fn the_script_goes_to_the_folder_runs_the_tool_and_stays_in_a_shell() {
        let text = script(&resume(
            "/home/ann/.local/bin/claude",
            "/home/ann/it's here",
        ));
        let lines: Vec<&str> = text
            .lines()
            .filter(|line| !line.starts_with('#') || line.starts_with("#!"))
            .collect();
        assert_eq!(
            lines,
            vec![
                "#!/bin/sh",
                "rm -f -- \"$0\"",
                "PATH=\"$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin\"",
                "cd -- '/home/ann/it'\\''s here' || exit 1",
                "'/home/ann/.local/bin/claude' '--resume' '6f1c2a9e-4b7d'",
                "exec \"${SHELL:-/bin/sh}\" -l",
            ]
        );
    }

    #[test]
    fn nothing_in_a_quoted_word_is_special_to_sh() {
        assert_eq!(shell_quote("plain"), "'plain'");
        assert_eq!(
            shell_quote("$(rm -rf ~) `x` \"y\" ; &"),
            "'$(rm -rf ~) `x` \"y\" ; &'"
        );
        assert_eq!(shell_quote("a'b"), "'a'\\''b'");
    }
}
