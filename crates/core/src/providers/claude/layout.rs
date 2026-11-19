//! Where Claude Code and the Claude desktop app keep their data.
//!
//! Every path the provider uses is decided here, so a vendor moving a folder
//! is a one-file change. Sources are listed in `docs/storage-layouts.md`.

use std::path::PathBuf;

use crate::fsutil::{children, name_of};
use crate::host::{Host, Os};

pub const PROVIDER: &str = "claude";
/// Surface id of the Claude Code CLI.
pub const CLI: &str = "claude-code";
/// Surface id of the Claude desktop app.
pub const DESKTOP: &str = "claude-desktop";

/// The package family name of the Windows (MSIX) desktop build. It is the same
/// on every machine.
const MSIX_FAMILY: &str = "Claude_pzs8sxrjxfjjc";

pub struct Layout {
    /// `~/.claude`, or `$CLAUDE_CONFIG_DIR`.
    pub config_dir: PathBuf,
    /// `~/.claude.json`, or `$CLAUDE_CONFIG_DIR/.claude.json`.
    pub state_file: PathBuf,
    /// True when `CLAUDE_CONFIG_DIR` moved the two paths above.
    pub relocated: bool,
    /// Administrator-managed settings. `None` in fixtures, so tests never read
    /// the real machine.
    pub managed_dir: Option<PathBuf>,
    /// Desktop app data folders that actually exist.
    pub desktop_dirs: Vec<PathBuf>,
    /// Other folders worth counting in disk usage: (surface, label, path).
    pub extra_disk_roots: Vec<(&'static str, &'static str, PathBuf)>,
    /// Where the `claude` command-line tool is usually installed. The PATH is
    /// searched as well.
    pub cli_candidates: Vec<PathBuf>,
}

impl Layout {
    pub fn resolve(host: &Host) -> Layout {
        let (config_dir, state_file, relocated) = match host.env("CLAUDE_CONFIG_DIR") {
            Some(dir) => (
                PathBuf::from(dir),
                PathBuf::from(dir).join(".claude.json"),
                true,
            ),
            None => (
                host.home.join(".claude"),
                host.home.join(".claude.json"),
                false,
            ),
        };

        let roaming = host
            .env("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| host.home.join("AppData").join("Roaming"));
        let local = host
            .env("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| host.home.join("AppData").join("Local"));

        // The documented location first, then the ones seen in the wild. The
        // MSIX build keeps its data under `Claude-Data\claude_<publisher id>`,
        // which no vendor document mentions.
        let mut desktop_candidates: Vec<PathBuf> = Vec::new();
        match host.os {
            Os::Windows => {
                desktop_candidates.push(roaming.join("Claude"));
                for child in children(&local.join("Claude-Data")) {
                    if name_of(&child).to_lowercase().starts_with("claude_") {
                        desktop_candidates.push(child);
                    }
                }
                desktop_candidates.push(
                    local
                        .join("Packages")
                        .join(MSIX_FAMILY)
                        .join("LocalCache")
                        .join("Roaming")
                        .join("Claude"),
                );
            }
            Os::MacOs => desktop_candidates.push(
                host.home
                    .join("Library")
                    .join("Application Support")
                    .join("Claude"),
            ),
            Os::Linux => {
                // Not documented by the vendor; this follows the Electron convention.
                let config_home = host
                    .env("XDG_CONFIG_HOME")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| host.home.join(".config"));
                desktop_candidates.push(config_home.join("Claude"));
            }
        }
        let desktop_dirs = desktop_candidates
            .into_iter()
            .filter(|dir| dir.join("claude_desktop_config.json").is_file())
            .collect();

        let managed_dir = if host.is_fixture() {
            None
        } else {
            Some(match host.os {
                Os::Windows => {
                    PathBuf::from(host.env("ProgramFiles").unwrap_or("C:\\Program Files"))
                        .join("ClaudeCode")
                }
                Os::MacOs => PathBuf::from("/Library/Application Support/ClaudeCode"),
                Os::Linux => PathBuf::from("/etc/claude-code"),
            })
        };

        let cli_cache = match host.os {
            Os::Windows => local.join("claude-cli-nodejs"),
            Os::MacOs => host
                .home
                .join("Library")
                .join("Caches")
                .join("claude-cli-nodejs"),
            Os::Linux => host.home.join(".cache").join("claude-cli-nodejs"),
        };
        let desktop_logs = match host.os {
            Os::Windows => local.join("Claude").join("logs"),
            Os::MacOs => host.home.join("Library").join("Logs").join("Claude"),
            Os::Linux => host.home.join(".config").join("Claude").join("logs"),
        };
        let extra_disk_roots = vec![
            (
                CLI,
                "cli versions (~/.local/share/claude)",
                host.home.join(".local").join("share").join("claude"),
            ),
            (CLI, "mcp logs and cache (claude-cli-nodejs)", cli_cache),
            (DESKTOP, "logs", desktop_logs),
        ];

        // The native installer puts the tool in ~/.local/bin on every system.
        let local_bin = host.home.join(".local").join("bin");
        let cli_candidates = match host.os {
            Os::Windows => vec![local_bin.join("claude.exe")],
            Os::MacOs | Os::Linux => vec![
                local_bin.join("claude"),
                PathBuf::from("/usr/local/bin/claude"),
                PathBuf::from("/opt/homebrew/bin/claude"),
            ],
        };

        Layout {
            config_dir,
            state_file,
            relocated,
            managed_dir,
            desktop_dirs,
            extra_disk_roots,
            cli_candidates,
        }
    }
}
