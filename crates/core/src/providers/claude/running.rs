//! Which Claude Code sessions are open right now.
//!
//! Claude Code keeps one small file per running session in
//! `~/.claude/sessions/<pid>.json` and removes it when the session exits. The
//! purpose of the folder is documented; the file format is not, so this is a
//! heuristic and is reported as such (`official: false`).

use serde_json::Value;

use super::layout::{CLI, Layout};
use crate::fsutil::children;
use crate::host::{Host, ProcessState};
use crate::model::RunningInstance;
use crate::paths::project_key;

pub(super) fn live_sessions(host: &Host, layout: &Layout) -> Vec<RunningInstance> {
    let mut live = Vec::new();
    for file in children(&layout.config_dir.join("sessions")) {
        if !file.extension().is_some_and(|ext| ext == "json") {
            continue;
        }
        let Ok(Some(record)) = host.read_json(&file) else {
            continue;
        };
        let Some(pid) = record
            .get("pid")
            .and_then(Value::as_u64)
            .and_then(|pid| u32::try_from(pid).ok())
        else {
            continue;
        };
        // A file left behind by a crash names a process that is gone, or one
        // whose id was reused by an unrelated program. If the process list
        // cannot be read, the session counts as open: that is the safe side.
        match host.process(pid) {
            ProcessState::NotRunning => continue,
            ProcessState::Running(name) => {
                let name = name.to_lowercase();
                if !(name.contains("claude") || name.contains("node")) {
                    continue;
                }
            }
            ProcessState::Unknown => {}
        }
        let text = |key: &str| record.get(key).and_then(Value::as_str).map(str::to_string);
        live.push(RunningInstance {
            surface: CLI.to_string(),
            pid,
            project: text("cwd").map(|cwd| project_key(&cwd, host.os)),
            session_id: text("sessionId"),
            status: text("status"),
            official: false,
        });
    }
    live
}
