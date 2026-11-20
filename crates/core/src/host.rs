//! The machine as providers see it: home folder, environment and file reads.
//!
//! Providers never call `std::env` or guess the home folder themselves. Going
//! through a [`Host`] is what lets tests run every provider against a fixture
//! folder, on any operating system, without the real tool installed.

use std::collections::HashMap;
use std::fmt;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use crate::paths::project_key;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Os {
    Windows,
    MacOs,
    Linux,
}

impl Os {
    pub fn current() -> Os {
        if cfg!(windows) {
            Os::Windows
        } else if cfg!(target_os = "macos") {
            Os::MacOs
        } else {
            Os::Linux
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum HostError {
    #[error("could not find the home folder (neither USERPROFILE nor HOME is set)")]
    NoHome,
}

#[derive(Debug, thiserror::Error)]
pub enum ReadError {
    #[error("this item is sensitive, so its content is not shown")]
    Sensitive,
    #[error("this file is on the deny list (credentials or tokens) and is never read")]
    Denied,
    #[error("{0}")]
    Unsupported(String),
    #[error("the file no longer exists")]
    NotFound,
    #[error("could not read the file: {0}")]
    Io(String),
}

/// File names that hold credentials or tokens. They are never opened.
const DENIED_NAMES: &[&str] = &[
    ".credentials.json",
    "oauth_creds.json",
    "auth.json",
    "mcp-oauth-tokens.json",
    "mcp_oauth_tokens.json",
    "a2a-oauth-tokens.json",
    "google_accounts.json",
    ".env",
];

/// File extensions that hold key material.
const DENIED_EXTENSIONS: &[&str] = &["key", "pem", "age", "p12", "pfx"];

/// What is known about a process id.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProcessState {
    /// Running, with this executable name.
    Running(String),
    NotRunning,
    /// The process list could not be read. Callers should assume the worst.
    Unknown,
}

/// What a command printed and how it ended.
#[derive(Clone, Debug)]
pub struct CommandOutput {
    pub success: bool,
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl CommandOutput {
    /// Everything the command printed, standard output first.
    pub fn text(&self) -> String {
        let mut text = self.stdout.trim().to_string();
        let errors = self.stderr.trim();
        if !errors.is_empty() {
            if !text.is_empty() {
                text.push('\n');
            }
            text.push_str(errors);
        }
        text
    }
}

type Runner = dyn Fn(&str, &[String], Option<&Path>) -> io::Result<CommandOutput> + Send + Sync;
type HttpFetcher = dyn Fn(&str) -> Result<String, String> + Send + Sync;

/// Allowed outbound HTTPS prefixes for catalog search and Markdown/hook fetching.
const ALLOWED_HTTPS_PREFIXES: &[&str] = &[
    "https://skills.sh/api/search",
    "https://www.aitmpl.com/api/v1/catalog/",
    "https://www.aitmpl.com/component-content/",
    "https://api.github.com/",
    "https://raw.githubusercontent.com/",
];

/// Default maximum HTTP response payload for individual catalog items (512 KB).
const MAX_HTTP_BYTES: u64 = 512 * 1024;

/// Shared pooled HTTPS client so TLS root certificates and keep-alive sockets
/// are initialised once rather than reallocated on every search.
static HTTP_AGENT: LazyLock<ureq::Agent> = LazyLock::new(|| {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(8)))
        .max_idle_connections(6)
        .build()
        .new_agent()
});

/// Fixtures only: stands in for real programs.
#[derive(Clone)]
struct CommandHandler(Arc<Runner>);

impl fmt::Debug for CommandHandler {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("CommandHandler")
    }
}

/// Fixtures only: stands in for HTTPS catalog fetches.
#[derive(Clone)]
struct HttpHandler(Arc<HttpFetcher>);

impl fmt::Debug for HttpHandler {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("HttpHandler")
    }
}

#[derive(Clone, Debug)]
pub struct Host {
    pub os: Os,
    pub home: PathBuf,
    env: HashMap<String, String>,
    /// Where agentropy keeps its own files (the trash).
    data_dir: PathBuf,
    /// Fixtures only: where a project path found in tool data really lives.
    project_map: HashMap<String, PathBuf>,
    /// Fixtures only: processes that count as running, by id.
    processes: HashMap<u32, String>,
    /// Fixtures only: what stands in for real programs.
    commands: Option<CommandHandler>,
    /// Fixtures only: what stands in for HTTPS catalog fetches.
    http: Option<HttpHandler>,
    /// Fixtures only: the clock.
    fixture_now_ms: i64,
    fixture: bool,
}

impl Host {
    /// The real machine.
    pub fn system() -> Result<Host, HostError> {
        let env: HashMap<String, String> = std::env::vars_os()
            .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
            .collect();
        let home = env
            .get("USERPROFILE")
            .or_else(|| env.get("HOME"))
            .map(PathBuf::from)
            .ok_or(HostError::NoHome)?;
        let os = Os::current();
        let data_dir = match env.get("AGENTROPY_DATA_DIR").filter(|v| !v.is_empty()) {
            Some(dir) => PathBuf::from(dir),
            None => match os {
                Os::Windows => env
                    .get("LOCALAPPDATA")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| home.join("AppData").join("Local"))
                    .join("agentropy"),
                Os::MacOs => home
                    .join("Library")
                    .join("Application Support")
                    .join("agentropy"),
                Os::Linux => env
                    .get("XDG_DATA_HOME")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| home.join(".local").join("share"))
                    .join("agentropy"),
            },
        };
        Ok(Host {
            os,
            home,
            env,
            data_dir,
            project_map: HashMap::new(),
            processes: HashMap::new(),
            commands: None,
            http: None,
            fixture_now_ms: 0,
            fixture: false,
        })
    }

    /// A fake machine rooted at `home`. Nothing outside it is ever touched.
    pub fn fixture(home: impl Into<PathBuf>, os: Os) -> Host {
        let home = home.into();
        Host {
            os,
            data_dir: home.join(".agentropy-data"),
            home,
            env: HashMap::new(),
            project_map: HashMap::new(),
            processes: HashMap::new(),
            commands: None,
            http: None,
            fixture_now_ms: i64::MAX / 4,
            fixture: true,
        }
    }

    /// Fixtures only: where agentropy's own files go.
    pub fn with_data_dir(mut self, dir: impl Into<PathBuf>) -> Host {
        self.data_dir = dir.into();
        self
    }

    /// Fixtures only: pretend a process with this id and name is running.
    pub fn with_process(mut self, pid: u32, name: &str) -> Host {
        self.processes.insert(pid, name.to_string());
        self
    }

    /// Fixtures only: answer `run` calls with this function instead of real
    /// programs. It is given the program, its arguments and the folder to run in.
    pub fn with_commands(
        mut self,
        handler: impl Fn(&str, &[String], Option<&Path>) -> io::Result<CommandOutput>
        + Send
        + Sync
        + 'static,
    ) -> Host {
        self.commands = Some(CommandHandler(Arc::new(handler)));
        self
    }

    /// Fixtures only: answer `http_get` calls without touching the network.
    pub fn with_http(
        mut self,
        handler: impl Fn(&str) -> Result<String, String> + Send + Sync + 'static,
    ) -> Host {
        self.http = Some(HttpHandler(Arc::new(handler)));
        self
    }

    pub fn with_env(mut self, key: &str, value: &str) -> Host {
        self.env.insert(key.to_string(), value.to_string());
        self
    }

    /// Fixtures only: map a project path as written in tool data to a real folder.
    pub fn with_project(mut self, raw_path: &str, real: impl Into<PathBuf>) -> Host {
        self.project_map
            .insert(project_key(raw_path, self.os), real.into());
        self
    }

    pub fn is_fixture(&self) -> bool {
        self.fixture
    }

    /// Where agentropy keeps its own files.
    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    /// The current time in milliseconds since 1970. Fixtures have a clock
    /// that tests set, and that otherwise stands far in the future, so files
    /// just copied into a fixture do not look freshly written.
    pub fn now_ms(&self) -> i64 {
        if self.fixture {
            return self.fixture_now_ms;
        }
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()
            .and_then(|elapsed| i64::try_from(elapsed.as_millis()).ok())
            .unwrap_or(0)
    }

    /// Fixtures only: set the clock.
    pub fn with_now(mut self, now_ms: i64) -> Host {
        self.fixture_now_ms = now_ms;
        self
    }

    /// Whether a process with this id is running, and under what name.
    pub fn process(&self, pid: u32) -> ProcessState {
        if self.fixture {
            return match self.processes.get(&pid) {
                Some(name) => ProcessState::Running(name.clone()),
                None => ProcessState::NotRunning,
            };
        }
        use sysinfo::{Pid, ProcessesToUpdate, System};
        let Ok(mut system) = System::new() else {
            return ProcessState::Unknown;
        };
        let pid = Pid::from_u32(pid);
        system.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
        match system.process(pid) {
            Some(process) => ProcessState::Running(process.name().to_string_lossy().into_owned()),
            None => ProcessState::NotRunning,
        }
    }

    /// The first existing candidate, or else `name` found on the PATH.
    pub fn find_program(&self, candidates: &[PathBuf], name: &str) -> Option<String> {
        if self.fixture {
            return self.commands.as_ref().map(|_| name.to_string());
        }
        if let Some(found) = candidates.iter().find(|path| path.is_file()) {
            return Some(found.to_string_lossy().into_owned());
        }
        let extensions: &[&str] = match self.os {
            Os::Windows => &[".exe", ".cmd", ".bat"],
            Os::MacOs | Os::Linux => &[""],
        };
        let separator = if self.os == Os::Windows { ';' } else { ':' };
        let path = self.env("PATH").or_else(|| self.env("Path"))?;
        path.split(separator)
            .filter(|dir| !dir.is_empty())
            .flat_map(|dir| {
                extensions
                    .iter()
                    .map(move |extension| Path::new(dir).join(format!("{name}{extension}")))
            })
            .find(|candidate| candidate.is_file())
            .map(|found| found.to_string_lossy().into_owned())
    }

    /// Run a program and wait for it. It gets no input and, on Windows, no
    /// console window.
    pub fn run(&self, program: &str, args: &[&str]) -> io::Result<CommandOutput> {
        self.run_in(program, args, None)
    }

    /// Run a program in a given folder. Some tool commands act on "the
    /// project you are in", which is the folder they are started from.
    pub fn run_in(
        &self,
        program: &str,
        args: &[&str],
        cwd: Option<&Path>,
    ) -> io::Result<CommandOutput> {
        if let Some(handler) = &self.commands {
            let owned: Vec<String> = args.iter().map(|arg| arg.to_string()).collect();
            return (handler.0)(program, &owned, cwd);
        }
        if self.fixture {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                "fixtures cannot run real programs",
            ));
        }
        let mut command = Command::new(program);
        command.args(args).stdin(Stdio::null());
        if let Some(cwd) = cwd {
            command.current_dir(cwd);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let output = command.output()?;
        Ok(CommandOutput {
            success: output.status.success(),
            code: output.status.code(),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        })
    }

    pub fn env(&self, key: &str) -> Option<&str> {
        self.env
            .get(key)
            .map(String::as_str)
            .filter(|v| !v.is_empty())
    }

    /// The existing folder for a project path found in tool data, if any.
    pub fn project_dir(&self, raw_path: &str) -> Option<PathBuf> {
        let candidate = if self.fixture {
            self.project_map
                .get(&project_key(raw_path, self.os))?
                .clone()
        } else {
            PathBuf::from(raw_path)
        };
        candidate.is_dir().then_some(candidate)
    }

    /// True for files that hold credentials or tokens.
    pub fn is_denied(&self, path: &Path) -> bool {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if DENIED_NAMES.contains(&name.as_str()) {
            return true;
        }
        let extension = path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if DENIED_EXTENSIONS.contains(&extension.as_str()) {
            return true;
        }
        // Claude Code IDE lock files carry a per-session auth token.
        let in_ide_dir = path
            .parent()
            .and_then(Path::file_name)
            .is_some_and(|dir| dir.eq_ignore_ascii_case("ide"));
        in_ide_dir && extension == "lock"
    }

    /// Read a text file, up to `max_bytes`. Returns the text and whether it was cut.
    pub fn read_text(&self, path: &Path, max_bytes: u64) -> Result<(String, bool), ReadError> {
        if self.is_denied(path) {
            return Err(ReadError::Denied);
        }
        let file = fs::File::open(path).map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => ReadError::NotFound,
            _ => ReadError::Io(e.to_string()),
        })?;
        let total = file.metadata().map(|m| m.len()).unwrap_or(0);
        let mut bytes = Vec::new();
        file.take(max_bytes)
            .read_to_end(&mut bytes)
            .map_err(|e| ReadError::Io(e.to_string()))?;
        let text = String::from_utf8_lossy(&bytes);
        let text = text.strip_prefix('\u{feff}').unwrap_or(&text).to_string();
        Ok((text, total > max_bytes))
    }

    /// Read and parse a JSON file. `Ok(None)` means the file does not exist.
    pub fn read_json(&self, path: &Path) -> Result<Option<serde_json::Value>, ReadError> {
        match self.read_text(path, 64 * 1024 * 1024) {
            Ok((text, _)) => serde_json::from_str(&text)
                .map(Some)
                .map_err(|e| ReadError::Io(format!("not valid JSON: {e}"))),
            Err(ReadError::NotFound) => Ok(None),
            Err(other) => Err(other),
        }
    }

    /// Perform an allowlisted HTTPS GET for catalog discovery and item preview.
    /// Enforces an 8-second timeout, 512 KB default body limit, and zero credential forwarding.
    pub fn http_get(&self, url: &str) -> Result<String, String> {
        self.http_get_with_limit(url, MAX_HTTP_BYTES)
    }

    /// Perform an allowlisted HTTPS GET with an explicit byte limit (capped at 3 MB).
    pub fn http_get_with_limit(&self, url: &str, max_bytes: u64) -> Result<String, String> {
        let cap = max_bytes.min(3 * 1024 * 1024);
        if !ALLOWED_HTTPS_PREFIXES
            .iter()
            .any(|prefix| url.starts_with(prefix))
        {
            return Err(format!(
                "Blocked outbound request: URL is not in the public catalog allowlist ({url})."
            ));
        }
        if let Some(handler) = &self.http {
            return (handler.0)(url);
        }
        if self.fixture {
            return Err("Fixture host refuses real network requests.".to_string());
        }

        let accept = if url.starts_with("https://api.github.com/") {
            "application/vnd.github+json"
        } else if url.starts_with("https://raw.githubusercontent.com/") {
            "text/plain, application/json, */*"
        } else {
            "application/json"
        };

        let response = HTTP_AGENT
            .get(url)
            .header("User-Agent", "agentropy/0.2")
            .header("Accept", accept)
            .call()
            .map_err(|e| format!("Network request failed: {e}"))?;

        let mut reader = response.into_body().into_reader().take(cap + 1);
        let mut bytes = Vec::with_capacity(8192);
        reader
            .read_to_end(&mut bytes)
            .map_err(|e| format!("Failed reading response body: {e}"))?;
        if bytes.len() as u64 > cap {
            return Err(format!("Response exceeded size limit ({cap} bytes)."));
        }
        String::from_utf8(bytes).map_err(|e| format!("Response was not valid UTF-8: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_files_are_denied() {
        let host = Host::fixture("/nowhere", Os::Linux);
        for denied in [
            "/h/.claude/.credentials.json",
            "/h/.gemini/oauth_creds.json",
            "/h/.codex/auth.json",
            "/h/.claude/ide/41234.lock",
            "/h/.claude/sessions/100.abc.key",
            "/h/project/.env",
        ] {
            assert!(
                host.is_denied(Path::new(denied)),
                "{denied} should be denied"
            );
        }
        for allowed in [
            "/h/.claude/settings.json",
            "/h/.claude/daemon.lock",
            "/h/x/SKILL.md",
        ] {
            assert!(
                !host.is_denied(Path::new(allowed)),
                "{allowed} should be readable"
            );
        }
    }

    #[test]
    fn reading_a_denied_file_fails_before_touching_disk() {
        let host = Host::fixture("/nowhere", Os::Linux);
        let result = host.read_text(Path::new("/nowhere/.credentials.json"), 10);
        assert!(matches!(result, Err(ReadError::Denied)));
    }
}
