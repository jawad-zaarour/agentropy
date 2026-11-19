//! Deleting a project's Claude Code records, end to end, against a throwaway
//! copy of the fixture home.
//!
//! The real removal is done by Claude Code's own `claude purge`. Here a small
//! stand-in plays that command, printing the same kind of plan and removing
//! the same things, so the tests can check what agentropy adds around it: the
//! copy in the trash, the read-only switch, and the refusals.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use agentropy_core::paths::{claude_encode, project_key};
use agentropy_core::providers::claude::ClaudeProvider;
use agentropy_core::safety::{
    Change, ChangePlan, Executor, FileOp, PlanError, SafetyError, Trash, TrashError,
};
use agentropy_core::{
    CommandOutput, Entity, Host, Inventory, Kind, Os, Provider, Registry, ScanRequest, Status,
    Support, scan_all,
};

static NEXT: AtomicU32 = AtomicU32::new(0);

fn copy_dir(source: &Path, target: &Path) {
    fs::create_dir_all(target).unwrap();
    for entry in fs::read_dir(source).unwrap() {
        let entry = entry.unwrap();
        let destination = target.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &destination);
        } else {
            fs::copy(entry.path(), &destination).unwrap();
        }
    }
}

type Calls = Arc<Mutex<Vec<Vec<String>>>>;

/// A private copy of the fixture, removed when the test ends.
struct Sandbox {
    root: PathBuf,
    calls: Calls,
}

impl Sandbox {
    fn new() -> Sandbox {
        let root = std::env::temp_dir().join(format!(
            "agentropy-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&root);
        let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("claude")
            .join("basic");
        copy_dir(&fixture, &root);
        Sandbox {
            root,
            calls: Arc::new(Mutex::new(Vec::new())),
        }
    }

    fn config(&self) -> PathBuf {
        self.root.join("home").join(".claude")
    }

    fn folder(&self, name: &str) -> PathBuf {
        self.config().join("projects").join(name)
    }

    fn host(&self) -> Host {
        self.host_with(FakeClaude::Works)
    }

    fn host_with(&self, behaviour: FakeClaude) -> Host {
        let home = self.root.join("home");
        let calls = Arc::clone(&self.calls);
        Host::fixture(&home, Os::Windows)
            .with_project("C:\\work\\app", self.root.join("projects").join("app"))
            .with_data_dir(self.root.join("data"))
            .with_commands(move |_program, args| {
                calls.lock().unwrap().push(args.to_vec());
                fake_claude(&home, behaviour, args)
            })
    }

    fn executor(&self) -> Executor {
        Executor::new(Trash::new(&self.root.join("data")))
    }

    fn scan(&self, host: &Host) -> Inventory {
        scan_all(&Registry::builtin(), host, &ScanRequest::default())
    }

    /// The purge commands that really removed things (`--yes`).
    fn real_purges(&self) -> usize {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .filter(|args| args.iter().any(|arg| arg == "--yes"))
            .count()
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[derive(Clone, Copy)]
enum FakeClaude {
    /// Behaves like `claude purge`.
    Works,
    /// The dry run works, the real purge fails.
    FailsToPurge,
    /// The dry run names a folder that is not a transcript folder.
    PlansOutsideItsStore,
}

fn output(success: bool, stdout: String) -> io::Result<CommandOutput> {
    Ok(CommandOutput {
        success,
        code: Some(if success { 0 } else { 1 }),
        stdout,
        stderr: String::new(),
    })
}

/// A stand-in for `claude purge <path> --dry-run|--yes`.
fn fake_claude(home: &Path, behaviour: FakeClaude, args: &[String]) -> io::Result<CommandOutput> {
    let [command, path, flag] = args else {
        return output(false, "unexpected arguments".to_string());
    };
    assert_eq!(command, "purge");
    let config = home.join(".claude");
    let state_file = home.join(".claude.json");
    let key = project_key(path, Os::Windows);

    let folder = config.join("projects").join(claude_encode(path));
    let mut state: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&state_file)?).unwrap();
    let matching_keys: Vec<String> = state["projects"]
        .as_object()
        .map(|projects| {
            projects
                .keys()
                .filter(|candidate| project_key(candidate, Os::Windows) == key)
                .cloned()
                .collect()
        })
        .unwrap_or_default();

    let mut plan = format!("Purge plan for {path}:\n\n");
    let mut items = 0;
    if let FakeClaude::PlansOutsideItsStore = behaviour {
        plan.push_str(&format!("  dir:    {}\n", home.display()));
        items += 1;
    } else if folder.is_dir() {
        plan.push_str(&format!(
            "  dir:    {}\n           project transcripts (.jsonl) and memory/\n",
            folder.display()
        ));
        items += 1;
    }
    for candidate in &matching_keys {
        plan.push_str(&format!("  config: projects[\"{candidate}\"]\n"));
        items += 1;
    }
    if items == 0 {
        return output(
            false,
            format!(
                "No Claude Code project data found for {path} under {}.",
                config.display()
            ),
        );
    }

    match flag.as_str() {
        "--dry-run" => output(
            true,
            format!("{plan}\nDry run: {items} item(s) would be deleted."),
        ),
        "--yes" => {
            if let FakeClaude::FailsToPurge = behaviour {
                return output(false, "EBUSY: resource busy or locked".to_string());
            }
            if folder.is_dir() {
                for entry in fs::read_dir(&folder)? {
                    let name = entry?.file_name().to_string_lossy().into_owned();
                    if let Some(session) = name.strip_suffix(".jsonl") {
                        let _ = fs::remove_dir_all(config.join("file-history").join(session));
                    }
                }
                fs::remove_dir_all(&folder)?;
            }
            if let Some(projects) = state["projects"].as_object_mut() {
                for candidate in &matching_keys {
                    projects.remove(candidate);
                }
            }
            fs::write(&state_file, serde_json::to_string_pretty(&state).unwrap())?;
            output(true, format!("{plan}\nPurged {items} items for {path}."))
        }
        other => output(false, format!("unknown flag {other}")),
    }
}

fn project<'a>(inventory: &'a Inventory, name: &str) -> &'a Entity {
    inventory
        .entities
        .iter()
        .find(|entity| entity.kind == Kind::Project && entity.name == name)
        .unwrap_or_else(|| panic!("no project named {name}"))
}

fn has_project(inventory: &Inventory, name: &str) -> bool {
    inventory
        .entities
        .iter()
        .any(|entity| entity.kind == Kind::Project && entity.name == name)
}

/// Apply a plan the way the app does: confined to the provider's own folders.
fn apply(
    executor: &Executor,
    host: &Host,
    plan: &ChangePlan,
) -> Result<agentropy_core::safety::Receipt, SafetyError> {
    executor.apply(host, "claude", plan, &ClaudeProvider.owned_roots(host))
}

fn session<'a>(inventory: &'a Inventory, id_prefix: &str) -> &'a Entity {
    inventory
        .entities
        .iter()
        .find(|entity| {
            entity.kind == Kind::Session
                && entity.attrs["sessionId"]
                    .as_str()
                    .is_some_and(|id| id.starts_with(id_prefix))
        })
        .unwrap_or_else(|| panic!("no session starting with {id_prefix}"))
}

fn has_session(inventory: &Inventory, id_prefix: &str) -> bool {
    inventory.entities.iter().any(|entity| {
        entity.kind == Kind::Session
            && entity.attrs["sessionId"]
                .as_str()
                .is_some_and(|id| id.starts_with(id_prefix))
    })
}

fn plan_delete(host: &Host, inventory: &Inventory, id: &str) -> Result<ChangePlan, PlanError> {
    let change = Change::Delete {
        entity_ids: vec![id.to_string()],
    };
    ClaudeProvider.plan(host, &change, &inventory.entities)
}

#[test]
fn deleting_a_project_keeps_a_copy_then_asks_claude_code_to_purge() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let inventory = sandbox.scan(&host);
    let app = project(&inventory, "app");
    let folder = sandbox.folder("C--work-app");
    let history = sandbox
        .config()
        .join("file-history")
        .join("33333333-3333-4333-8333-333333333333");
    fs::create_dir_all(&history).unwrap();
    fs::write(history.join("abc@v1"), "snapshot").unwrap();

    let plan = plan_delete(&host, &inventory, &app.id).unwrap();

    // The plan is the dry run: a copy first, then Claude Code's own command.
    assert_eq!(plan.summary, "Delete Claude Code's records of app");
    assert!(plan.reversible);
    assert_eq!(plan.confirm_word, None);
    assert!(plan.steps[0].contains("Keep a copy of 1 session(s)"));
    assert!(plan.steps.last().unwrap().contains("are not touched"));
    assert!(plan.tool_preview.as_deref().unwrap().contains("Dry run"));
    assert!(
        plan.warnings.iter().any(|w| w.contains("local-db")),
        "project-only MCP servers are named: {:?}",
        plan.warnings
    );
    let [
        FileOp::Backup { path: kept_folder },
        FileOp::Backup { path: kept_history },
        FileOp::RunTool { program, args },
    ] = plan.ops.as_slice()
    else {
        panic!("unexpected operations: {:?}", plan.ops);
    };
    assert_eq!(Path::new(kept_folder), folder);
    assert_eq!(Path::new(kept_history), history);
    assert_eq!(program, "claude");
    assert_eq!(args, &["purge", "C:\\work\\app", "--yes"]);
    assert_eq!(
        sandbox.real_purges(),
        0,
        "planning must not remove anything"
    );

    // Read-only until editing is switched on.
    let executor = sandbox.executor();
    assert!(matches!(
        apply(&executor, &host, &plan),
        Err(SafetyError::ReadOnly)
    ));
    assert!(folder.is_dir());
    assert_eq!(sandbox.real_purges(), 0);
    assert!(executor.trash().list().is_empty());

    executor.set_read_only(false);
    let receipt = apply(&executor, &host, &plan).unwrap();
    assert_eq!(sandbox.real_purges(), 1);
    assert!(
        !folder.exists(),
        "Claude Code removed the transcript folder"
    );
    assert!(!history.exists());
    assert!(receipt.kept_bytes > 0);
    assert!(receipt.tool_output.contains("Purged"));

    let trash = executor.trash().list();
    assert_eq!(trash.len(), 1);
    assert_eq!(Some(&trash[0].id), receipt.trash_id.as_ref());
    assert!(trash[0].completed);
    assert_eq!(trash[0].items.len(), 2);
    assert_eq!(trash[0].bytes, receipt.kept_bytes);

    let after = sandbox.scan(&host);
    assert!(
        !has_project(&after, "app"),
        "the project is gone from the list"
    );
    // The project's own folder was never part of this.
    assert!(
        sandbox
            .root
            .join("projects")
            .join("app")
            .join("CLAUDE.md")
            .is_file()
    );

    // Undo: the sessions and notes come back, and the project with them.
    let report = executor.trash().restore(&trash[0].id).unwrap();
    assert_eq!(report.restored.len(), 2);
    assert!(report.skipped.is_empty());
    assert!(
        folder
            .join("33333333-3333-4333-8333-333333333333.jsonl")
            .is_file()
    );
    assert!(history.join("abc@v1").is_file());
    assert!(executor.trash().list().is_empty());
    let restored = sandbox.scan(&host);
    assert_eq!(project(&restored, "app").attrs["sessions"], 1);
}

#[test]
fn a_shared_transcript_folder_needs_a_typed_confirmation() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let inventory = sandbox.scan(&host);

    // `C:\work\b-c` and `C:\work\b\c` share the folder `C--work-b-c`, and
    // Claude Code removes the whole folder.
    let plan = plan_delete(&host, &inventory, &project(&inventory, "b-c").id).unwrap();

    assert_eq!(plan.confirm_word.as_deref(), Some("b-c"));
    let warning = plan
        .warnings
        .iter()
        .find(|w| w.contains("shared with another project"))
        .expect("the shared folder is called out");
    assert!(warning.contains("C:\\work\\b\\c"), "{warning}");
    assert!(
        warning.contains("1 session(s) of that project"),
        "{warning}"
    );
    assert!(plan.steps[0].contains("Keep a copy of 2 session(s)"));
}

#[test]
fn a_project_with_an_open_session_cannot_be_deleted() {
    let sandbox = Sandbox::new();
    let sessions = sandbox.config().join("sessions");
    fs::create_dir_all(&sessions).unwrap();
    fs::write(
        sessions.join("4242.json"),
        r#"{"pid":4242,"sessionId":"33333333-3333-4333-8333-333333333333","cwd":"C:\\work\\app","status":"idle"}"#,
    )
    .unwrap();

    // The process is alive and is Claude Code: the session is open.
    let host = sandbox.host().with_process(4242, "claude.exe");
    let inventory = sandbox.scan(&host);
    let app = project(&inventory, "app");
    assert_eq!(app.attrs["openSessions"], 1);
    let open_session = inventory
        .entities
        .iter()
        .find(|e| e.kind == Kind::Session && e.attrs["openNow"] == true)
        .expect("the open session is marked");
    assert_eq!(open_session.name, "Fix the login bug");

    match plan_delete(&host, &inventory, &app.id) {
        Err(PlanError::Blocked(reason)) => assert!(reason.contains("4242"), "{reason}"),
        other => panic!("expected a refusal, got {other:?}"),
    }
    assert_eq!(ClaudeProvider.running(&host).len(), 1);
    assert!(
        sandbox.calls.lock().unwrap().is_empty(),
        "Claude Code was not even asked"
    );

    // A leftover file from a crash, or a process id reused by another program,
    // does not block anything.
    for host in [
        sandbox.host(),
        sandbox.host().with_process(4242, "chrome.exe"),
    ] {
        let inventory = sandbox.scan(&host);
        let app = project(&inventory, "app");
        assert!(app.attrs["openSessions"].is_null());
        assert!(plan_delete(&host, &inventory, &app.id).is_ok());
    }
}

#[test]
fn a_failed_purge_leaves_the_copy_in_the_trash() {
    let sandbox = Sandbox::new();
    let host = sandbox.host_with(FakeClaude::FailsToPurge);
    let inventory = sandbox.scan(&host);
    let plan = plan_delete(&host, &inventory, &project(&inventory, "app").id).unwrap();

    let executor = sandbox.executor();
    executor.set_read_only(false);
    match apply(&executor, &host, &plan) {
        Err(SafetyError::Tool(message)) => {
            assert!(message.contains("EBUSY"), "{message}");
            assert!(
                message.contains("copy of the data is in agentropy's trash"),
                "{message}"
            );
        }
        other => panic!("expected the tool failure, got {other:?}"),
    }
    assert!(
        sandbox.folder("C--work-app").is_dir(),
        "nothing was removed"
    );
    let trash = executor.trash().list();
    assert_eq!(trash.len(), 1);
    assert!(
        !trash[0].completed,
        "the entry records that the removal did not finish"
    );
}

#[test]
fn a_plan_that_reaches_outside_the_transcript_store_is_refused() {
    let sandbox = Sandbox::new();
    let host = sandbox.host_with(FakeClaude::PlansOutsideItsStore);
    let inventory = sandbox.scan(&host);
    match plan_delete(&host, &inventory, &project(&inventory, "app").id) {
        Err(PlanError::Tool(reason)) => {
            assert!(reason.contains("outside its transcript store"), "{reason}")
        }
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[test]
fn nothing_to_do_and_unsupported_requests_say_so() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let inventory = sandbox.scan(&host);

    // Known only from prompt history: the stand-in has no records to purge.
    match plan_delete(&host, &inventory, &project(&inventory, "hist-only").id) {
        Err(PlanError::NothingToDo(reason)) => assert!(reason.contains("no records left")),
        other => panic!("expected nothing to do, got {other:?}"),
    }

    let skill = inventory
        .entities
        .iter()
        .find(|e| e.kind == Kind::Skill)
        .unwrap();
    assert!(matches!(
        plan_delete(&host, &inventory, &skill.id),
        Err(PlanError::Unsupported(_))
    ));

    let two = Change::Delete {
        entity_ids: vec!["a".into(), "b".into()],
    };
    assert!(matches!(
        ClaudeProvider.plan(&host, &two, &inventory.entities),
        Err(PlanError::Unsupported(_))
    ));

    // Without the command-line tool there is no way to purge.
    let no_tool = Host::fixture(sandbox.root.join("home"), Os::Windows);
    let inventory = sandbox.scan(&no_tool);
    match plan_delete(&no_tool, &inventory, &project(&inventory, "app").id) {
        Err(PlanError::Unsupported(reason)) => assert!(reason.contains("was not found")),
        other => panic!("expected unsupported, got {other:?}"),
    }
}

#[test]
fn only_project_and_session_deletion_is_offered() {
    for capability in ClaudeProvider.capabilities().kinds {
        assert!(matches!(capability.create, Support::No { .. }));
        assert!(matches!(capability.edit, Support::No { .. }));
        match capability.kind {
            Kind::Project | Kind::Session => assert_eq!(capability.delete, Support::Yes),
            _ => assert!(matches!(capability.delete, Support::No { .. })),
        }
    }
}

#[test]
fn direct_file_edits_are_refused() {
    let sandbox = Sandbox::new();
    let target = sandbox.config().join("settings.json");
    let before = fs::read_to_string(&target).unwrap();
    let plan = ChangePlan {
        summary: "rewrite settings".into(),
        steps: vec![],
        ops: vec![FileOp::Write {
            path: target.to_string_lossy().into_owned(),
            before_hash: None,
            after: "{}".into(),
        }],
        warnings: vec![],
        tool_preview: None,
        reversible: false,
        confirm_word: None,
    };
    let executor = sandbox.executor();
    executor.set_read_only(false);
    assert!(matches!(
        apply(&executor, &sandbox.host(), &plan),
        Err(SafetyError::Unsupported(_))
    ));
    assert_eq!(fs::read_to_string(&target).unwrap(), before);
}

#[test]
fn restoring_never_overwrites_and_bad_ids_are_refused() {
    let sandbox = Sandbox::new();
    let trash = Trash::new(&sandbox.root.join("data"));
    let folder = sandbox.folder("C--work-app");

    let mut writer = trash.begin("test entry", "claude").unwrap();
    writer.keep(&folder).unwrap();
    let entry = writer.commit().unwrap();
    assert_eq!(trash.list().len(), 1);

    // The original is still there: restoring must skip it, and keep the copy.
    let report = trash.restore(&entry.id).unwrap();
    assert!(report.restored.is_empty());
    assert_eq!(report.skipped.len(), 1);
    assert!(report.skipped[0].reason.contains("already exists"));
    assert_eq!(trash.list().len(), 1);

    for bad in ["", "..", "../home", "a/b", "nope"] {
        assert!(
            matches!(trash.restore(bad), Err(TrashError::NotFound)),
            "{bad:?}"
        );
        assert!(
            matches!(trash.remove(bad), Err(TrashError::NotFound)),
            "{bad:?}"
        );
    }
    assert!(sandbox.root.join("home").is_dir());

    trash.remove(&entry.id).unwrap();
    assert!(trash.list().is_empty());
}

#[test]
fn old_trash_entries_expire() {
    let sandbox = Sandbox::new();
    let trash = Trash::new(&sandbox.root.join("data"));
    let mut writer = trash.begin("old entry", "claude").unwrap();
    writer.keep(&sandbox.folder("C--work-app")).unwrap();
    let entry = writer.commit().unwrap();

    assert_eq!(
        trash.purge_expired(entry.created_ms),
        0,
        "fresh entries stay"
    );
    assert_eq!(trash.purge_expired(entry.expires_ms - 1), 0);
    assert_eq!(trash.purge_expired(entry.expires_ms), 1);
    assert!(trash.list().is_empty());
}

#[test]
fn deleting_a_session_moves_its_files_to_the_trash_and_back() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let id = "33333333-3333-4333-8333-333333333333";
    let folder = sandbox.folder("C--work-app");
    let transcript = folder.join(format!("{id}.jsonl"));
    let sidecar = folder.join(id);
    let history = sandbox.config().join("file-history").join(id);
    fs::create_dir_all(&history).unwrap();
    fs::write(history.join("abc@v1"), "snapshot").unwrap();

    let inventory = sandbox.scan(&host);
    let target = session(&inventory, "3333");
    let plan = plan_delete(&host, &inventory, &target.id).unwrap();

    assert_eq!(plan.summary, "Delete session Fix the login bug");
    assert!(plan.reversible);
    assert_eq!(plan.confirm_word, None);
    assert_eq!(plan.tool_preview, None);
    assert!(plan.steps[0].contains("Move the conversation and its files (3 file(s)"));
    assert!(
        plan.warnings
            .iter()
            .any(|w| w.contains("cannot be resumed"))
    );
    assert!(plan.warnings.iter().any(|w| w.contains("prompt recall")));
    let moved: Vec<&str> = plan
        .ops
        .iter()
        .map(|op| match op {
            FileOp::Trash { path } => path.as_str(),
            other => panic!("a session delete only moves files, got {other:?}"),
        })
        .collect();
    assert_eq!(
        moved,
        vec![
            transcript.to_str().unwrap(),
            sidecar.to_str().unwrap(),
            history.to_str().unwrap()
        ]
    );

    // Read-only first; then the move.
    let executor = sandbox.executor();
    assert!(matches!(
        apply(&executor, &host, &plan),
        Err(SafetyError::ReadOnly)
    ));
    assert!(transcript.is_file());
    executor.set_read_only(false);
    let receipt = apply(&executor, &host, &plan).unwrap();

    assert!(!transcript.exists() && !sidecar.exists() && !history.exists());
    assert_eq!(receipt.kept_files, 3);
    assert!(
        sandbox.calls.lock().unwrap().is_empty(),
        "deleting a session runs no program"
    );
    let trash = executor.trash().list();
    assert_eq!(trash.len(), 1);
    assert!(trash[0].completed);
    assert_eq!(trash[0].items.len(), 3);

    // The session is gone from the list; its project is still known.
    let after = sandbox.scan(&host);
    assert!(!has_session(&after, "3333"));
    assert_eq!(project(&after, "app").attrs["sessions"], 0);
    assert!(
        folder.is_dir(),
        "the project's transcript folder itself stays"
    );

    let report = executor.trash().restore(&trash[0].id).unwrap();
    assert_eq!(report.restored.len(), 3);
    assert!(transcript.is_file());
    assert!(sidecar.join("subagents").join("agent-abc.jsonl").is_file());
    assert!(history.join("abc@v1").is_file());
    let restored = sandbox.scan(&host);
    assert_eq!(session(&restored, "3333").name, "Fix the login bug");
}

#[test]
fn an_open_or_just_written_session_cannot_be_deleted() {
    let sandbox = Sandbox::new();
    let id = "33333333-3333-4333-8333-333333333333";
    let transcript = sandbox.folder("C--work-app").join(format!("{id}.jsonl"));
    let written = fs::metadata(&transcript)
        .unwrap()
        .modified()
        .unwrap()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;

    // Written to thirty seconds ago: it may still be open.
    let host = sandbox.host().with_now(written + 30_000);
    let inventory = sandbox.scan(&host);
    match plan_delete(&host, &inventory, &session(&inventory, "3333").id) {
        Err(PlanError::Blocked(reason)) => {
            assert!(reason.contains("less than two minutes ago"), "{reason}")
        }
        other => panic!("expected a refusal, got {other:?}"),
    }

    // Ten minutes later it is fine.
    let host = sandbox.host().with_now(written + 600_000);
    let inventory = sandbox.scan(&host);
    assert!(plan_delete(&host, &inventory, &session(&inventory, "3333").id).is_ok());

    // Registered as open, with a live Claude Code process: refused, however old.
    let sessions = sandbox.config().join("sessions");
    fs::create_dir_all(&sessions).unwrap();
    fs::write(
        sessions.join("4242.json"),
        format!(r#"{{"pid":4242,"sessionId":"{id}","cwd":"C:\\work\\app"}}"#),
    )
    .unwrap();
    let host = sandbox.host().with_process(4242, "claude.exe");
    let inventory = sandbox.scan(&host);
    match plan_delete(&host, &inventory, &session(&inventory, "3333").id) {
        Err(PlanError::Blocked(reason)) => {
            assert!(reason.contains("open in Claude Code right now"), "{reason}")
        }
        other => panic!("expected a refusal, got {other:?}"),
    }
    // Another session of another project is not affected by that.
    assert!(plan_delete(&host, &inventory, &session(&inventory, "1111").id).is_ok());
    assert!(transcript.is_file());
}

#[test]
fn a_session_started_in_the_desktop_app_carries_a_note() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let inventory = sandbox.scan(&host);

    // Session 2222 was started from the desktop app. Its transcript ends in a
    // half-written line and it has no companion folders.
    let plan = plan_delete(&host, &inventory, &session(&inventory, "2222").id).unwrap();
    assert!(
        plan.warnings
            .iter()
            .any(|w| w.contains("Claude desktop app")),
        "{:?}",
        plan.warnings
    );
    assert_eq!(plan.ops.len(), 1, "only the transcript exists for it");

    // Deleting one session leaves the other one in the same folder alone.
    let executor = sandbox.executor();
    executor.set_read_only(false);
    apply(&executor, &host, &plan).unwrap();
    let after = sandbox.scan(&host);
    assert!(!has_session(&after, "2222"));
    assert!(has_session(&after, "1111"));
    assert!(
        sandbox
            .folder("C--work-b-c")
            .join("memory")
            .join("MEMORY.md")
            .is_file()
    );
}

#[test]
fn nothing_outside_the_tools_own_folder_can_be_moved_or_copied() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    executor.set_read_only(false);
    let project_file = sandbox.root.join("projects").join("app").join("CLAUDE.md");
    let state_file = sandbox.root.join("home").join(".claude.json");
    let climbing = sandbox
        .config()
        .join("projects")
        .join("..")
        .join("..")
        .join(".claude.json");

    for outside in [&project_file, &state_file, &climbing] {
        for op in [
            FileOp::Trash {
                path: outside.to_string_lossy().into_owned(),
            },
            FileOp::Backup {
                path: outside.to_string_lossy().into_owned(),
            },
        ] {
            let plan = ChangePlan {
                summary: "reach outside".into(),
                steps: vec![],
                ops: vec![op],
                warnings: vec![],
                tool_preview: None,
                reversible: true,
                confirm_word: None,
            };
            assert!(
                matches!(
                    apply(&executor, &host, &plan),
                    Err(SafetyError::OutsideOwnedFolders(_))
                ),
                "{} must be refused",
                outside.display()
            );
        }
    }
    assert!(project_file.is_file());
    assert!(state_file.is_file());
    assert!(executor.trash().list().is_empty());
}

#[test]
fn a_move_that_fails_part_way_puts_everything_back() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    executor.set_read_only(false);
    let present = sandbox
        .folder("C--work-app")
        .join("33333333-3333-4333-8333-333333333333.jsonl");
    let missing = sandbox.folder("C--work-app").join("no-such-session.jsonl");

    let plan = ChangePlan {
        summary: "half a delete".into(),
        steps: vec![],
        ops: vec![
            FileOp::Trash {
                path: present.to_string_lossy().into_owned(),
            },
            FileOp::Trash {
                path: missing.to_string_lossy().into_owned(),
            },
        ],
        warnings: vec![],
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    };
    assert!(matches!(
        apply(&executor, &host, &plan),
        Err(SafetyError::Move(_))
    ));
    assert!(present.is_file(), "the first file was put back");
    assert!(executor.trash().list().is_empty());
}

#[test]
fn a_fresh_executor_is_read_only() {
    let sandbox = Sandbox::new();
    assert!(sandbox.executor().is_read_only());
    assert_eq!(
        project(&sandbox.scan(&sandbox.host()), "gone").status,
        Status::Orphaned
    );
}
