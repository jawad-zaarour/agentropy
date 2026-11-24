//! Deleting things, end to end, against a throwaway copy of the fixture home:
//! a project's Claude Code records, a session, a skill, a memory file, an MCP
//! server.
//!
//! Where the real removal is done by Claude Code's own command (`claude
//! purge`, `claude mcp remove`), a small stand-in plays that command, printing
//! the same kind of output and changing the same things, so the tests can
//! check what agentropy adds around it: the copy in the trash, the read-only
//! switch, and the refusals.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use agentropy_core::paths::{claude_encode, project_key};
use agentropy_core::providers::claude::ClaudeProvider;
use agentropy_core::safety::{
    Change, ChangePlan, Executor, FileOp, PlanError, SafetyError, ToolCommand, Trash, TrashError,
    VALUE_ARG,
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
        let projects = self.root.join("projects");
        let calls = Arc::clone(&self.calls);
        Host::fixture(&home, Os::Windows)
            .with_project("C:\\work\\app", self.root.join("projects").join("app"))
            .with_data_dir(self.root.join("data"))
            .with_commands(move |_program, args, cwd| {
                calls.lock().unwrap().push(args.to_vec());
                if args.first().map(String::as_str) == Some("mcp") {
                    return fake_claude_mcp(&home, &projects, args, cwd);
                }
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
    let entities = scan_all(&Registry::builtin(), host, &ScanRequest::default()).entities;
    executor.apply(
        host,
        "claude",
        plan,
        &ClaudeProvider.owned_paths(host, &entities),
    )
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
        provider: None,
    };
    ClaudeProvider.plan(host, &change, &inventory.entities)
}

/// Codex worked in a folder Claude Code knows: its session is listed for the
/// project too, in Codex's own store.
fn add_a_codex_session(sandbox: &Sandbox, folder: &str) -> PathBuf {
    let rollout = sandbox
        .root
        .join("home")
        .join(".codex")
        .join("sessions")
        .join("2026")
        .join("11")
        .join("12")
        .join("rollout-2026-11-12T09-00-00-one.jsonl");
    fs::create_dir_all(rollout.parent().unwrap()).unwrap();
    let lines = [
        serde_json::json!({ "timestamp": "2026-11-12T09:00:00.000Z", "type": "session_meta", "payload": { "id": "codex-one", "cwd": folder } }),
        serde_json::json!({ "timestamp": "2026-11-12T09:00:01.000Z", "type": "event_msg", "payload": { "type": "task_started" } }),
    ];
    fs::write(&rollout, lines.map(|line| format!("{line}\n")).concat()).unwrap();
    rollout
}

/// A project is one item for every tool that works in it, and its size is the
/// sum of theirs. A plan of Claude Code's counts what Claude Code keeps.
#[test]
fn a_plan_for_several_projects_counts_only_what_claude_code_keeps_of_them() {
    let kept_line = |sandbox: &Sandbox| {
        let host = sandbox.host();
        let inventory = sandbox.scan(&host);
        let change = Change::Delete {
            entity_ids: vec![
                project(&inventory, "gone").id.clone(),
                project(&inventory, "app").id.clone(),
            ],
            provider: None,
        };
        let plan = ClaudeProvider
            .plan(&host, &change, &inventory.entities)
            .unwrap();
        plan.steps
            .iter()
            .find(|step| step.starts_with("What is removed"))
            .cloned()
            .unwrap_or_else(|| panic!("no size in {:?}", plan.steps))
    };
    let claude_alone = kept_line(&Sandbox::new());

    // Claude Code has only an entry for `gone`; Codex has a session there.
    let shared = Sandbox::new();
    add_a_codex_session(&shared, "C:\\work\\gone");
    let host = shared.host();
    let gone_size = project(&shared.scan(&host), "gone").size_bytes;
    assert!(gone_size > 0, "the project counts the other tool's session");
    assert_eq!(kept_line(&shared), claude_alone);
}

#[test]
fn what_another_tool_keeps_of_a_project_is_not_claude_codes_to_remove() {
    let sandbox = Sandbox::new();
    let rollout = add_a_codex_session(&sandbox, "C:\\work\\app");
    let host = sandbox.host();
    let inventory = sandbox.scan(&host);
    let app = project(&inventory, "app");
    assert!(
        inventory.entities.iter().any(|entity| {
            entity.kind == Kind::Session
                && entity.provider == "codex"
                && entity.project == app.project
        }),
        "the other tool's session is listed for the project"
    );

    // Claude Code's records are planned as they are on a machine with Claude
    // Code alone: the other tool's session is neither kept nor removed.
    let plan = plan_delete(&host, &inventory, &app.id).unwrap();
    assert!(
        plan.steps[0].contains("Keep a copy of 1 session(s)"),
        "{:?}",
        plan.steps
    );
    let [FileOp::Backup { path: kept_folder }, FileOp::RunTool { .. }] = plan.ops.as_slice() else {
        panic!("unexpected operations: {:?}", plan.ops);
    };
    assert_eq!(Path::new(kept_folder), sandbox.folder("C--work-app"));

    let executor = sandbox.executor();
    executor.set_read_only(false);
    apply(&executor, &host, &plan).unwrap();
    assert!(rollout.is_file(), "Codex's session is where it was");
    let after = sandbox.scan(&host);
    assert!(
        after
            .entities
            .iter()
            .any(|entity| entity.kind == Kind::Session && entity.provider == "codex")
    );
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
        FileOp::RunTool { program, args, cwd },
    ] = plan.ops.as_slice()
    else {
        panic!("unexpected operations: {:?}", plan.ops);
    };
    assert_eq!(Path::new(kept_folder), folder);
    assert_eq!(Path::new(kept_history), history);
    assert_eq!(program, "claude");
    assert_eq!(*cwd, None);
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

    // A kind with no delete yet says so.
    let setting = inventory
        .entities
        .iter()
        .find(|e| e.kind == Kind::Setting)
        .unwrap();
    assert!(
        matches!(
            plan_delete(&host, &inventory, &setting.id),
            Err(PlanError::Unsupported(_))
        ),
        "a settings file must not be deletable yet"
    );

    // Several ids that are no longer in the inventory: nothing can be removed.
    let two = Change::Delete {
        entity_ids: vec!["a".into(), "b".into()],
        provider: None,
    };
    assert!(matches!(
        ClaudeProvider.plan(&host, &two, &inventory.entities),
        Err(PlanError::Blocked(_))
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
fn deletion_is_offered_only_for_the_kinds_that_have_a_plan() {
    for capability in ClaudeProvider.capabilities().kinds {
        match capability.kind {
            Kind::Project | Kind::Session => assert_eq!(capability.delete, Support::Yes),
            // Offered, but not for every item of the kind.
            Kind::Skill
            | Kind::Memory
            | Kind::Agent
            | Kind::Command
            | Kind::Hook
            | Kind::McpServer
            // Uninstalled by Claude Code's own command: what it says it can do matches the plan it has.
            | Kind::Plugin => {
                assert!(matches!(capability.delete, Support::Experimental { .. }))
            }
            _ => assert!(matches!(capability.delete, Support::No { .. })),
        }
    }
}

/// A command is a file of your own, like a subagent: it can be copied here, so
/// it can be removed here.
#[test]
fn a_command_goes_to_the_trash_and_comes_back() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let inventory = sandbox.scan(&host);
    let command = inventory
        .entities
        .iter()
        .find(|entity| entity.kind == Kind::Command && entity.name == "git:commit")
        .expect("the fixture's command");
    let file = sandbox
        .config()
        .join("commands")
        .join("git")
        .join("commit.md");
    assert!(file.is_file());

    let plan = plan_delete(&host, &inventory, &command.id).unwrap();
    assert_eq!(plan.summary, "Delete command git:commit");
    assert!(plan.reversible);
    let [FileOp::Trash { path }] = plan.ops.as_slice() else {
        panic!("unexpected operations: {:?}", plan.ops);
    };
    assert_eq!(Path::new(path), file);

    let executor = sandbox.executor();
    executor.set_read_only(false);
    apply(&executor, &host, &plan).unwrap();
    assert!(!file.exists());
    assert!(
        !sandbox
            .scan(&host)
            .entities
            .iter()
            .any(|entity| entity.kind == Kind::Command && entity.name == "git:commit")
    );
    // Gone already: nothing to plan a second time.
    assert!(matches!(
        plan_delete(&host, &inventory, &command.id),
        Err(PlanError::NothingToDo(_))
    ));

    let trash = executor.trash().list();
    executor.trash().restore(&trash[0].id).unwrap();
    assert!(file.is_file());
}

#[test]
fn direct_file_edits_without_hash_or_backup_are_refused() {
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
        Err(SafetyError::AlreadyExists(_))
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
    assert!(plan.steps[0].contains("Move the conversation and its files (4 file(s)"));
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
    assert_eq!(receipt.kept_files, 4);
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
    // A project's own files are never touched: only its `.claude` folder and
    // its two memory files belong to the tool.
    let project_file = sandbox.root.join("projects").join("app").join("README.md");
    fs::write(&project_file, "the project's own file").unwrap();
    let project_mcp = sandbox.root.join("projects").join("app").join(".mcp.json");
    let state_file = sandbox.root.join("home").join(".claude.json");
    let climbing = sandbox
        .config()
        .join("projects")
        .join("..")
        .join("..")
        .join(".claude.json");

    for outside in [&project_file, &project_mcp, &state_file, &climbing] {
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
    // A value may be kept only from the tool's own settings files.
    let settings = sandbox.config().join("settings.json");
    for outside in [&project_file, &settings, &climbing] {
        let plan = ChangePlan {
            summary: "read outside".into(),
            steps: vec![],
            ops: vec![FileOp::KeepValue {
                path: outside.to_string_lossy().into_owned(),
                pointer: "/mcpServers".into(),
                name: "anything".into(),
                undo: None,
            }],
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
            "{} must not be read",
            outside.display()
        );
    }
    assert!(project_file.is_file());
    assert!(project_mcp.is_file());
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

/// Windows will not delete a file that another program holds open, and
/// removing a folder is not all-or-nothing: the files before the held one are
/// already gone when it stops. A delete that ends this way must lose nothing.
#[cfg(windows)]
#[test]
fn a_delete_stopped_by_a_file_held_open_loses_nothing() {
    use std::os::windows::fs::OpenOptionsExt;
    const SHARE_READ: u32 = 1;

    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    executor.set_read_only(false);
    let skill = sandbox.config().join("skills").join("alpha");
    fs::write(skill.join("a-first.txt"), "first").unwrap();
    fs::write(skill.join("z-last.txt"), "last").unwrap();
    let files = ["SKILL.md", "a-first.txt", "notes.txt", "z-last.txt"];
    let before: Vec<Vec<u8>> = files
        .iter()
        .map(|name| fs::read(skill.join(name)).unwrap())
        .collect();

    let plan = ChangePlan {
        summary: "delete a skill in use".into(),
        steps: vec![],
        ops: vec![FileOp::Trash {
            path: skill.to_string_lossy().into_owned(),
        }],
        warnings: vec![],
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    };
    // Another program has one of the skill's files open and does not share it for deletion.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(SHARE_READ)
        .open(skill.join("notes.txt"))
        .unwrap();
    let outcome = apply(&executor, &host, &plan);
    drop(held);

    assert!(matches!(outcome, Err(SafetyError::Move(_))), "{outcome:?}");
    for (name, content) in files.iter().zip(&before) {
        assert_eq!(
            &fs::read(skill.join(name)).unwrap(),
            content,
            "{name} is still in place, unchanged"
        );
    }
    assert!(
        executor.trash().list().is_empty(),
        "nothing is listed in the trash for a delete that did not happen"
    );
    assert!(
        fs::read_dir(executor.trash().dir())
            .map(|entries| entries.count() == 0)
            .unwrap_or(true),
        "no copy is left behind in the trash folder"
    );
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

// ---- skills, memory files and MCP servers ------------------------------------

fn read_json(path: &Path) -> serde_json::Value {
    serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
}

/// A stand-in for `claude mcp remove <name> -s <scope>` and
/// `claude mcp add-json -s <scope> <name> <json>`. Like the real commands,
/// `local` and `project` act on the project of the folder they are run in,
/// and say so when started anywhere else.
fn fake_claude_mcp(
    home: &Path,
    projects: &Path,
    args: &[String],
    cwd: Option<&Path>,
) -> io::Result<CommandOutput> {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let (adding, name, scope, definition) = match args.as_slice() {
        ["mcp", "remove", name, "-s", scope] => (false, *name, *scope, None),
        ["mcp", "add-json", "-s", scope, name, json] => (true, *name, *scope, Some(*json)),
        _ => return output(false, "unexpected arguments".to_string()),
    };
    let app = projects.join("app");
    let in_app = cwd == Some(app.as_path());
    let (file, pointer) = match scope {
        "user" => (home.join(".claude.json"), "/mcpServers"),
        "local" if in_app => (
            home.join(".claude.json"),
            "/projects/C:~1work~1app/mcpServers",
        ),
        "project" if in_app => (app.join(".mcp.json"), "/mcpServers"),
        _ => {
            return output(
                false,
                format!("No MCP server named \"{name}\" in {scope} scope"),
            );
        }
    };
    let mut document = read_json(&file);
    let servers = document
        .pointer_mut(pointer)
        .and_then(|value| value.as_object_mut())
        .expect("the fixture has this map");
    if adding {
        if servers.contains_key(name) {
            return output(
                false,
                format!("MCP server {name} already exists in {scope} config"),
            );
        }
        let value = serde_json::from_str(definition.unwrap()).expect("add-json is given JSON");
        servers.insert(name.to_string(), value);
    } else if servers.remove(name).is_none() {
        return output(
            false,
            format!("No MCP server named \"{name}\" in {scope} scope"),
        );
    }
    fs::write(&file, serde_json::to_string_pretty(&document).unwrap())?;
    output(
        true,
        if adding {
            format!("Added MCP server {name} to {scope} config")
        } else {
            format!("Removed MCP server {name} from {scope} config")
        },
    )
}

fn item<'a>(inventory: &'a Inventory, kind: Kind, name: &str) -> &'a Entity {
    inventory
        .entities
        .iter()
        .find(|entity| entity.kind == kind && entity.name == name)
        .unwrap_or_else(|| panic!("no {kind:?} named {name}"))
}

fn has_item(inventory: &Inventory, kind: Kind, name: &str) -> bool {
    inventory
        .entities
        .iter()
        .any(|entity| entity.kind == kind && entity.name == name)
}

fn refusal(result: Result<ChangePlan, PlanError>) -> String {
    match result {
        Err(PlanError::Unsupported(reason)) => reason,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[test]
fn deleting_a_skill_moves_its_folder_to_the_trash_and_back() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let folder = sandbox.config().join("skills").join("alpha");
    let inventory = sandbox.scan(&host);
    let plan = plan_delete(
        &host,
        &inventory,
        &item(&inventory, Kind::Skill, "alpha").id,
    )
    .unwrap();

    assert_eq!(plan.summary, "Delete skill alpha");
    assert!(plan.reversible);
    assert_eq!(plan.tool_preview, None);
    assert!(plan.steps[0].contains("Move the skill (2 file(s)"));
    // One fixture session used it.
    assert!(
        plan.warnings
            .iter()
            .any(|w| w.contains("1 session(s) on this machine used this skill")),
        "{:?}",
        plan.warnings
    );
    // It is in Claude Code's own folder, so there is no project warning.
    assert!(!plan.warnings.iter().any(|w| w.contains("project folder")));
    let [FileOp::Trash { path }] = plan.ops.as_slice() else {
        panic!("a skill delete moves one folder, got {:?}", plan.ops);
    };
    assert_eq!(Path::new(path), folder);
    assert!(folder.is_dir(), "planning changes nothing");

    let executor = sandbox.executor();
    executor.set_read_only(false);
    let receipt = apply(&executor, &host, &plan).unwrap();
    assert_eq!(receipt.kept_files, 2);
    assert!(!folder.exists());
    assert!(!has_item(&sandbox.scan(&host), Kind::Skill, "alpha"));
    // The other skills are untouched.
    assert!(sandbox.config().join("skills").join("synced").is_dir());

    let trash = executor.trash().list();
    let report = executor.restore(&host, &trash[0].id).unwrap();
    assert_eq!(report.restored.len(), 1);
    assert!(folder.join("SKILL.md").is_file());
    assert!(folder.join("notes.txt").is_file());
    assert!(has_item(&sandbox.scan(&host), Kind::Skill, "alpha"));
    assert!(executor.trash().list().is_empty());
}

#[test]
fn a_project_skill_is_moved_out_of_the_project_with_a_warning() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let app = sandbox.root.join("projects").join("app");
    let folder = app.join(".claude").join("skills").join("delta");
    let inventory = sandbox.scan(&host);
    let plan = plan_delete(
        &host,
        &inventory,
        &item(&inventory, Kind::Skill, "delta").id,
    )
    .unwrap();

    assert!(
        plan.warnings
            .iter()
            .any(|w| w.contains("in your project folder") && w.contains("version control")),
        "{:?}",
        plan.warnings
    );
    let executor = sandbox.executor();
    executor.set_read_only(false);
    apply(&executor, &host, &plan).unwrap();
    assert!(!folder.exists());
    // Nothing else in the project moved.
    assert!(app.join("CLAUDE.md").is_file());
    assert!(
        app.join(".claude")
            .join("agents")
            .join("helper.md")
            .is_file()
    );
    assert!(app.join(".mcp.json").is_file());

    let trash = executor.trash().list();
    executor.restore(&host, &trash[0].id).unwrap();
    assert!(folder.join("SKILL.md").is_file());
}

#[test]
fn skills_that_are_not_yours_to_remove_are_refused_with_the_reason() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let inventory = sandbox.scan(&host);

    let from_plugin = refusal(plan_delete(
        &host,
        &inventory,
        &item(&inventory, Kind::Skill, "gamma").id,
    ));
    assert!(
        from_plugin.contains("comes with the plugin demo@mkt"),
        "{from_plugin}"
    );

    let synced = refusal(plan_delete(
        &host,
        &inventory,
        &item(&inventory, Kind::Skill, "beta").id,
    ));
    assert!(
        synced.contains("synced from your claude.ai account"),
        "{synced}"
    );

    // A skill whose file went away since the scan.
    fs::remove_dir_all(sandbox.config().join("skills").join("alpha")).unwrap();
    assert!(matches!(
        plan_delete(
            &host,
            &inventory,
            &item(&inventory, Kind::Skill, "alpha").id
        ),
        Err(PlanError::NothingToDo(_))
    ));
}

#[test]
fn deleting_a_memory_file_moves_it_to_the_trash_and_back() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let app = sandbox.root.join("projects").join("app");
    fs::write(app.join("AGENTS.md"), "# Shared with other tools\n").unwrap();
    let inventory = sandbox.scan(&host);
    let memory = |name: &str, in_project: bool| {
        inventory
            .entities
            .iter()
            .find(|e| e.kind == Kind::Memory && e.name == name && e.project.is_some() == in_project)
            .unwrap_or_else(|| panic!("no memory file {name}"))
    };
    let warns = |plan: &ChangePlan, text: &str| plan.warnings.iter().any(|w| w.contains(text));

    // Your own CLAUDE.md.
    let personal = sandbox.config().join("CLAUDE.md");
    let plan = plan_delete(&host, &inventory, &memory("CLAUDE.md", false).id).unwrap();
    assert_eq!(plan.summary, "Delete memory file CLAUDE.md");
    assert!(warns(&plan, "personal CLAUDE.md"));
    assert!(warns(&plan, "already open keep the instructions"));
    assert!(matches!(plan.ops.as_slice(), [FileOp::Trash { path }] if Path::new(path) == personal));

    // A rule.
    let plan = plan_delete(&host, &inventory, &memory("rules/style.md", false).id).unwrap();
    assert!(!warns(&plan, "project folder"));

    // The index of a project's auto memory.
    let plan = plan_delete(&host, &inventory, &memory("MEMORY.md", true).id).unwrap();
    assert!(warns(&plan, "index of this project's auto memory"));
    assert!(!warns(&plan, "project folder"));

    // A project's CLAUDE.md lives in the project itself.
    let project_file = app.join("CLAUDE.md");
    let plan = plan_delete(&host, &inventory, &memory("CLAUDE.md", true).id).unwrap();
    assert!(warns(&plan, "in your project folder"));
    let before = fs::read_to_string(&project_file).unwrap();

    let executor = sandbox.executor();
    executor.set_read_only(false);
    apply(&executor, &host, &plan).unwrap();
    assert!(!project_file.exists());
    assert!(app.join("AGENTS.md").is_file());
    let trash = executor.trash().list();
    assert_eq!(trash[0].summary, "Delete memory file CLAUDE.md");
    executor.restore(&host, &trash[0].id).unwrap();
    assert_eq!(fs::read_to_string(&project_file).unwrap(), before);

    // AGENTS.md is read by other tools too.
    let shared = refusal(plan_delete(
        &host,
        &inventory,
        &memory("AGENTS.md", true).id,
    ));
    assert!(shared.contains("shared with other tools"), "{shared}");
}

#[test]
fn removing_an_mcp_server_keeps_its_definition_and_can_put_it_back() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let state_file = sandbox.root.join("home").join(".claude.json");
    let original = read_json(&state_file)["mcpServers"]["search"].clone();
    let inventory = sandbox.scan(&host);
    let plan = plan_delete(
        &host,
        &inventory,
        &item(&inventory, Kind::McpServer, "search").id,
    )
    .unwrap();

    assert_eq!(plan.summary, "Remove MCP server search");
    assert!(plan.reversible);
    assert!(plan.steps[0].contains("includes its secrets"));
    assert!(plan.steps[1].contains("claude mcp remove search -s user"));
    assert!(
        plan.warnings
            .iter()
            .any(|w| w.contains("1 session(s) on this machine used this server"))
    );
    // The plan goes to the UI: it must not carry the definition's secrets.
    let shown = serde_json::to_string(&plan).unwrap();
    for secret in ["fixture-secret-value", "sk-fixture"] {
        assert!(!shown.contains(secret), "the plan leaks {secret}");
    }
    let [
        FileOp::KeepValue {
            path,
            pointer,
            name,
            undo,
        },
        FileOp::RunTool { program, args, cwd },
    ] = plan.ops.as_slice()
    else {
        panic!("unexpected operations: {:?}", plan.ops);
    };
    assert_eq!(Path::new(path), state_file);
    assert_eq!(pointer, "/mcpServers/search");
    assert_eq!(name, "MCP server search");
    assert_eq!(
        *undo,
        Some(ToolCommand {
            program: "claude".into(),
            args: ["mcp", "add-json", "-s", "user", "search", VALUE_ARG]
                .map(String::from)
                .to_vec(),
            cwd: None,
        })
    );
    assert_eq!(program, "claude");
    assert_eq!(args, &["mcp", "remove", "search", "-s", "user"]);
    assert_eq!(*cwd, None);
    assert!(
        sandbox.calls.lock().unwrap().is_empty(),
        "planning runs nothing"
    );

    let executor = sandbox.executor();
    executor.set_read_only(false);
    let receipt = apply(&executor, &host, &plan).unwrap();
    assert!(receipt.tool_output.contains("Removed MCP server search"));
    assert!(read_json(&state_file)["mcpServers"].get("search").is_none());
    assert!(!has_item(&sandbox.scan(&host), Kind::McpServer, "search"));

    // The trash holds the whole definition, secrets included, and how to undo.
    let trash = executor.trash().list();
    assert_eq!(trash.len(), 1);
    assert!(trash[0].completed);
    let kept = &trash[0].items[0];
    assert!(kept.original.starts_with("MCP server search (in "));
    assert!(kept.undo.is_some());
    let stored = executor.trash().dir().join(&trash[0].id).join(&kept.stored);
    assert_eq!(read_json(&stored), original);

    // The plain file restore cannot put a value back; the executor can.
    let skipped = executor.trash().restore(&trash[0].id).unwrap();
    assert_eq!(skipped.restored.len(), 0);
    assert_eq!(executor.trash().list().len(), 1);

    let report = executor.restore(&host, &trash[0].id).unwrap();
    assert_eq!(report.restored.len(), 1);
    assert!(report.skipped.is_empty());
    assert_eq!(read_json(&state_file)["mcpServers"]["search"], original);
    assert!(executor.trash().list().is_empty());
    assert!(has_item(&sandbox.scan(&host), Kind::McpServer, "search"));
}

#[test]
fn project_and_local_servers_are_removed_from_inside_the_project_folder() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let app = sandbox.root.join("projects").join("app");
    let state_file = sandbox.root.join("home").join(".claude.json");
    let executor = sandbox.executor();
    executor.set_read_only(false);

    // Local scope: defined in ~/.claude.json under the project's entry.
    let inventory = sandbox.scan(&host);
    let plan = plan_delete(
        &host,
        &inventory,
        &item(&inventory, Kind::McpServer, "local-db").id,
    )
    .unwrap();
    let [_, FileOp::RunTool { args, cwd, .. }] = plan.ops.as_slice() else {
        panic!("unexpected operations: {:?}", plan.ops);
    };
    assert_eq!(args, &["mcp", "remove", "local-db", "-s", "local"]);
    assert_eq!(cwd.as_deref().map(Path::new), Some(app.as_path()));
    assert!(plan.steps[1].contains("run in"));
    assert!(!serde_json::to_string(&plan).unwrap().contains("user:pw"));
    apply(&executor, &host, &plan).unwrap();
    assert!(
        read_json(&state_file)["projects"]["C:/work/app"]["mcpServers"]
            .get("local-db")
            .is_none()
    );

    // Project scope: defined in the project's .mcp.json.
    let inventory = sandbox.scan(&host);
    let plan = plan_delete(
        &host,
        &inventory,
        &item(&inventory, Kind::McpServer, "docs").id,
    )
    .unwrap();
    assert!(
        plan.warnings
            .iter()
            .any(|w| w.contains("shared with everyone"))
    );
    assert!(
        plan.steps
            .iter()
            .any(|step| step.contains("in your project folder"))
    );
    let [
        FileOp::KeepValue { path, .. },
        FileOp::RunTool { args, cwd, .. },
    ] = plan.ops.as_slice()
    else {
        panic!("unexpected operations: {:?}", plan.ops);
    };
    assert_eq!(Path::new(path), app.join(".mcp.json"));
    assert_eq!(args, &["mcp", "remove", "docs", "-s", "project"]);
    assert_eq!(cwd.as_deref().map(Path::new), Some(app.as_path()));
    apply(&executor, &host, &plan).unwrap();
    assert!(
        read_json(&app.join(".mcp.json"))["mcpServers"]
            .get("docs")
            .is_none()
    );
    // The file itself stays: Claude Code changed it, agentropy did not move it.
    assert!(app.join(".mcp.json").is_file());

    // Both come back, each from inside the project folder.
    for entry in executor.trash().list() {
        let report = executor.restore(&host, &entry.id).unwrap();
        assert!(report.skipped.is_empty(), "{:?}", report.skipped);
    }
    assert_eq!(
        read_json(&state_file)["projects"]["C:/work/app"]["mcpServers"]["local-db"]["type"],
        "http"
    );
    assert_eq!(
        read_json(&app.join(".mcp.json"))["mcpServers"]["docs"]["command"],
        "uvx"
    );
    assert!(executor.trash().list().is_empty());
}

#[test]
fn servers_that_claude_code_cannot_remove_are_refused_with_the_reason() {
    let sandbox = Sandbox::new();
    // A server set up only for a project whose folder is gone.
    let state_file = sandbox.root.join("home").join(".claude.json");
    let mut state = read_json(&state_file);
    state["projects"]["C:/work/gone"]["mcpServers"] =
        serde_json::json!({ "orphan": { "command": "node" } });
    fs::write(&state_file, serde_json::to_string_pretty(&state).unwrap()).unwrap();

    let host = sandbox.host();
    let inventory = sandbox.scan(&host);
    let refuse = |name: &str| {
        refusal(plan_delete(
            &host,
            &inventory,
            &item(&inventory, Kind::McpServer, name).id,
        ))
    };
    assert!(refuse("plugin-docs").contains("comes with the plugin demo@mkt"));
    assert!(refuse("files").contains("belongs to the Claude desktop app"));
    assert!(refuse("orphan").contains("folder no longer exists"));
    assert!(sandbox.calls.lock().unwrap().is_empty());

    // Without the command-line tool there is no way to remove a server.
    let no_tool = Host::fixture(sandbox.root.join("home"), Os::Windows);
    let inventory = sandbox.scan(&no_tool);
    let reason = refusal(plan_delete(
        &no_tool,
        &inventory,
        &item(&inventory, Kind::McpServer, "search").id,
    ));
    assert!(reason.contains("was not found"), "{reason}");
}

#[test]
fn a_failed_removal_keeps_the_copy_and_a_restore_never_overwrites() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let state_file = sandbox.root.join("home").join(".claude.json");
    let executor = sandbox.executor();
    executor.set_read_only(false);
    let inventory = sandbox.scan(&host);
    let id = item(&inventory, Kind::McpServer, "search").id.clone();

    // First removal works; a server with the same name is then added again.
    let plan = plan_delete(&host, &inventory, &id).unwrap();
    apply(&executor, &host, &plan).unwrap();
    let mut state = read_json(&state_file);
    state["mcpServers"]["search"] = serde_json::json!({ "command": "a-different-one" });
    fs::write(&state_file, serde_json::to_string_pretty(&state).unwrap()).unwrap();

    let entry = executor.trash().list().remove(0);
    let report = executor.restore(&host, &entry.id).unwrap();
    assert!(report.restored.is_empty());
    assert!(
        report.skipped[0].reason.contains("already exists"),
        "{:?}",
        report.skipped
    );
    assert!(report.skipped[0].reason.contains("the copy is kept at"));
    assert_eq!(
        read_json(&state_file)["mcpServers"]["search"]["command"],
        "a-different-one"
    );
    assert_eq!(
        executor.trash().list().len(),
        1,
        "the copy stays in the trash"
    );

    // A plan made before the server vanished: Claude Code says no, nothing is lost.
    let stale = plan_delete(&host, &sandbox.scan(&host), &id).unwrap();
    let mut state = read_json(&state_file);
    state["mcpServers"]
        .as_object_mut()
        .unwrap()
        .remove("search");
    fs::write(&state_file, serde_json::to_string_pretty(&state).unwrap()).unwrap();
    match apply(&executor, &host, &stale) {
        Err(SafetyError::Value(reason)) => assert!(reason.contains("no longer in"), "{reason}"),
        other => panic!("expected the missing definition to stop the plan, got {other:?}"),
    }
    assert_eq!(
        executor.trash().list().len(),
        1,
        "no half-made entry is left"
    );

    // Read-only refuses a restore as well.
    executor.set_read_only(true);
    assert!(matches!(
        executor.restore(&host, &entry.id),
        Err(SafetyError::ReadOnly)
    ));
}

/// agentropy can stop in the middle of a change: the window is closed, the
/// machine loses power, the disk fills up. What had already been moved to the
/// trash must still be listed afterwards, or nobody could put it back.
#[test]
fn a_change_that_never_finishes_still_leaves_what_it_moved_in_the_trash() {
    let sandbox = Sandbox::new();
    let executor = sandbox.executor();
    let trash = executor.trash();
    let skill = sandbox.config().join("skills").join("alpha");
    let text = fs::read(skill.join("SKILL.md")).unwrap();

    // The change gets as far as moving the skill, and never commits.
    let mut writer = trash.begin("an interrupted delete", "claude").unwrap();
    writer.take(&skill).unwrap();
    drop(writer);
    assert!(!skill.exists());

    let entries = trash.list();
    assert_eq!(entries.len(), 1, "the moved skill is listed");
    assert!(!entries[0].completed);
    assert_eq!(entries[0].items.len(), 1);
    // A day later the sweep of unfinished copies leaves it alone.
    assert_eq!(
        trash.purge_expired(entries[0].created_ms + 2 * 24 * 60 * 60 * 1000),
        0
    );

    let report = trash.restore(&entries[0].id).unwrap();
    assert_eq!(report.restored.len(), 1);
    assert_eq!(fs::read(skill.join("SKILL.md")).unwrap(), text);
    assert!(trash.list().is_empty());

    // A copy that is given up leaves no entry behind.
    let mut writer = trash.begin("a backup that is given up", "claude").unwrap();
    writer.keep(&skill).unwrap();
    writer.abort();
    assert!(trash.list().is_empty());
    assert!(skill.join("SKILL.md").is_file());
}

/// A plan is made from what was on disk when it was planned. If a folder
/// appears at the destination of a copy before the plan is applied, the copy
/// must not be poured into it.
#[test]
fn a_copy_never_lands_on_a_folder_that_appeared_after_the_plan() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    executor.set_read_only(false);
    let source = sandbox.config().join("skills").join("alpha");
    let target = sandbox.config().join("skills").join("alpha-copy");

    let plan = ChangePlan {
        summary: "copy a skill".into(),
        steps: vec![],
        ops: vec![FileOp::CopyTree {
            from: source.to_string_lossy().into_owned(),
            to: target.to_string_lossy().into_owned(),
        }],
        warnings: vec![],
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    };
    // Someone creates a skill of that name in the meantime.
    fs::create_dir_all(&target).unwrap();
    fs::write(target.join("SKILL.md"), "written by someone else").unwrap();

    let outcome = apply(&executor, &host, &plan);
    assert!(
        matches!(outcome, Err(SafetyError::AlreadyExists(_))),
        "{outcome:?}"
    );
    assert_eq!(
        fs::read_to_string(target.join("SKILL.md")).unwrap(),
        "written by someone else"
    );
    assert_eq!(fs::read_dir(&target).unwrap().count(), 1);

    // With the destination free, the same plan goes through.
    fs::remove_dir_all(&target).unwrap();
    apply(&executor, &host, &plan).unwrap();
    assert!(target.join("SKILL.md").is_file());
}

/// Tidying up: several items in one plan, with one trash entry that puts all
/// of them back. What cannot be removed is left out with its reason, and does
/// not stop the rest.
#[test]
fn several_items_are_deleted_with_one_plan_and_one_trash_entry() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    executor.set_read_only(false);
    let inventory = sandbox.scan(&host);

    let own_skill = item(&inventory, Kind::Skill, "alpha");
    let old_session = session(&inventory, "3333");
    let plugin_skill = item(&inventory, Kind::Skill, "gamma");
    let hook = item(&inventory, Kind::Hook, "PreToolUse [Bash]");
    let change = Change::Delete {
        entity_ids: vec![
            own_skill.id.clone(),
            old_session.id.clone(),
            plugin_skill.id.clone(),
            hook.id.clone(),
            // Selected twice: counted once.
            own_skill.id.clone(),
        ],
        provider: None,
    };
    let plan = ClaudeProvider
        .plan(&host, &change, &inventory.entities)
        .unwrap();

    assert_eq!(plan.summary, "Delete 2 items");
    assert!(plan.reversible);
    assert_eq!(plan.confirm_word, None);
    // Each removed item has its line, then the one about the trash.
    assert_eq!(plan.steps.len(), 3, "{:?}", plan.steps);
    assert!(plan.steps[0].contains("alpha"));
    assert!(plan.steps[2].contains("one entry"));
    // The two that stay are named, each with its own reason.
    let left_out: Vec<&String> = plan
        .warnings
        .iter()
        .filter(|warning| warning.contains("is left out"))
        .collect();
    assert_eq!(left_out.len(), 2, "{:?}", plan.warnings);
    assert!(
        left_out
            .iter()
            .any(|w| w.contains("gamma") && w.contains("plugin demo@mkt"))
    );
    assert!(
        left_out
            .iter()
            .any(|w| w.contains("hook") && w.contains("on its own"))
    );
    // Only moves to the trash: nothing is rewritten and no command runs.
    assert!(plan.ops.iter().all(|op| matches!(op, FileOp::Trash { .. })));

    let receipt = apply(&executor, &host, &plan).unwrap();
    assert!(receipt.kept_files > 0);
    let after = sandbox.scan(&host);
    assert!(!has_item(&after, Kind::Skill, "alpha"));
    assert!(!has_session(&after, "3333"));
    assert!(has_item(&after, Kind::Skill, "gamma"));
    assert!(has_item(&after, Kind::Hook, "PreToolUse [Bash]"));

    // One entry holds everything, and one restore brings everything back.
    let entries = executor.trash().list();
    assert_eq!(entries.len(), 1);
    let report = executor.restore(&host, &entries[0].id).unwrap();
    assert!(report.skipped.is_empty(), "{:?}", report.skipped);
    let restored = sandbox.scan(&host);
    assert!(has_item(&restored, Kind::Skill, "alpha"));
    assert!(has_session(&restored, "3333"));

    // When nothing in the selection can be removed, there is no plan at all.
    let refused = ClaudeProvider.plan(
        &host,
        &Change::Delete {
            entity_ids: vec![plugin_skill.id.clone(), hook.id.clone()],
            provider: None,
        },
        &restored.entities,
    );
    match refused {
        Err(PlanError::Blocked(reason)) => {
            assert!(reason.contains("None of the selected"), "{reason}")
        }
        other => panic!("expected a refusal, got {other:?}"),
    }
    assert!(matches!(
        ClaudeProvider.plan(
            &host,
            &Change::Delete {
                entity_ids: vec![],
                provider: None
            },
            &restored.entities
        ),
        Err(PlanError::NothingToDo(_))
    ));
}

/// A project and one of its sessions, selected together: the session's files
/// lie in the folder that is kept for the project. They go into the trash
/// once, whichever was selected first, so one restore puts everything back
/// and finds nothing of its own in the way.
#[test]
fn an_item_inside_another_selected_item_is_kept_once() {
    for session_first in [false, true] {
        let sandbox = Sandbox::new();
        let host = sandbox.host();
        let executor = sandbox.executor();
        executor.set_read_only(false);
        let inventory = sandbox.scan(&host);
        let app = project(&inventory, "app");
        let inside = session(&inventory, "3333");
        let folder = sandbox.folder("C--work-app");
        let transcript = PathBuf::from(&inside.source.path);
        assert!(transcript.starts_with(&folder));

        let mut entity_ids = vec![app.id.clone(), inside.id.clone()];
        if session_first {
            entity_ids.reverse();
        }
        let plan = ClaudeProvider
            .plan(
                &host,
                &Change::Delete {
                    entity_ids,
                    provider: None,
                },
                &inventory.entities,
            )
            .unwrap();

        assert_eq!(plan.summary, "Delete 2 items");
        let kept: Vec<&Path> = plan
            .ops
            .iter()
            .filter_map(|op| match op {
                FileOp::Trash { path } | FileOp::Backup { path } => Some(Path::new(path)),
                _ => None,
            })
            .collect();
        assert_eq!(
            kept.iter().filter(|path| **path == folder).count(),
            1,
            "the project's folder is kept: {kept:?}"
        );
        for (index, path) in kept.iter().enumerate() {
            for (other_index, other) in kept.iter().enumerate() {
                assert!(
                    index == other_index || !path.starts_with(other),
                    "{path:?} is kept twice: it lies inside {other:?}"
                );
            }
        }
        // The size in the plan is the folder's: the session, which lies in
        // it, is not counted a second time.
        fn tree_bytes(path: &Path) -> u64 {
            let meta = fs::metadata(path).unwrap();
            if meta.is_file() {
                return meta.len();
            }
            fs::read_dir(path)
                .unwrap()
                .flatten()
                .map(|entry| tree_bytes(&entry.path()))
                .sum()
        }
        let folder_bytes = tree_bytes(&folder);
        assert!(folder_bytes < 1024, "the fixture's folder is small");
        let trash_step = plan.steps.last().unwrap();
        assert!(trash_step.contains("one entry"), "{trash_step}");
        assert!(
            trash_step.contains(&format!("({folder_bytes} B)")),
            "{trash_step}"
        );

        apply(&executor, &host, &plan).unwrap();
        assert!(!folder.exists());
        let entries = executor.trash().list();
        assert_eq!(entries.len(), 1);
        let report = executor.trash().restore(&entries[0].id).unwrap();
        assert!(report.skipped.is_empty(), "{:?}", report.skipped);
        assert!(transcript.is_file());
        assert!(executor.trash().list().is_empty());
    }
}

/// A plugin is switched off by Claude Code's own setting, and stays installed.
#[test]
fn a_plugin_is_switched_off_and_on_without_being_removed() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    executor.set_read_only(false);
    let settings = sandbox.config().join("settings.json");
    let inventory = sandbox.scan(&host);
    let plugin = item(&inventory, Kind::Plugin, "demo");
    assert_eq!(plugin.status, Status::Active);

    // Already on: nothing to do.
    let switch = |enabled: bool, inventory: &Inventory| {
        ClaudeProvider.plan(
            &host,
            &Change::SetEnabled {
                entity_id: item(inventory, Kind::Plugin, "demo").id.clone(),
                enabled,
            },
            &inventory.entities,
        )
    };
    assert!(matches!(
        switch(true, &inventory),
        Err(PlanError::NothingToDo(_))
    ));

    let plan = switch(false, &inventory).unwrap();
    assert_eq!(plan.summary, "Switch plugin demo off");
    // What is shown never holds the token that sits in the same file.
    assert!(
        !serde_json::to_string(&plan.redacted())
            .unwrap()
            .contains("fixture-env-secret")
    );
    let receipt = apply(&executor, &host, &plan).unwrap();
    assert!(
        receipt.trash_id.is_some(),
        "the settings file was backed up"
    );

    let written = read_json(&settings);
    assert_eq!(written["enabledPlugins"]["demo@mkt"], false);
    assert_eq!(written["enabledPlugins"]["ghost@mkt"], true);
    // The rest of the file is as it was, in the order it was.
    assert_eq!(written["env"]["ANTHROPIC_AUTH_TOKEN"], "fixture-env-secret");
    let keys: Vec<&String> = written.as_object().unwrap().keys().collect();
    assert_eq!(keys, ["model", "env", "enabledPlugins", "hooks"]);

    // The plugin and what it provides are still there, marked as off.
    let after = sandbox.scan(&host);
    assert_eq!(item(&after, Kind::Plugin, "demo").status, Status::Disabled);
    assert_eq!(item(&after, Kind::Skill, "gamma").status, Status::Disabled);

    // And back on.
    let plan = switch(true, &after).unwrap();
    apply(&executor, &host, &plan).unwrap();
    assert_eq!(read_json(&settings)["enabledPlugins"]["demo@mkt"], true);
    assert_eq!(
        item(&sandbox.scan(&host), Kind::Plugin, "demo").status,
        Status::Active
    );

    // Only plugins have this switch here.
    assert!(matches!(
        ClaudeProvider.plan(
            &host,
            &Change::SetEnabled {
                entity_id: item(&inventory, Kind::Skill, "alpha").id.clone(),
                enabled: false,
            },
            &inventory.entities,
        ),
        Err(PlanError::Unsupported(_))
    ));
}

/// A save keeps the previous version in the trash, but the new file is in its
/// place, so a plain restore leaves it there. Undoing the save means putting
/// the old version back and keeping the new one: nothing is lost either way.
#[test]
fn a_save_is_undone_by_putting_the_kept_copy_back_over_it() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    executor.set_read_only(false);
    let skill = sandbox
        .config()
        .join("skills")
        .join("alpha")
        .join("SKILL.md");
    let before = fs::read_to_string(&skill).unwrap();

    let inventory = sandbox.scan(&host);
    let entity = item(&inventory, Kind::Skill, "alpha");
    let body = ClaudeProvider
        .read(&host, entity, agentropy_core::Page::first())
        .unwrap();
    let plan = ClaudeProvider
        .plan(
            &host,
            &Change::EditMarkdown {
                entity_id: entity.id.clone(),
                new_text: "---\nname: alpha\n---\nA new version.\n".to_string(),
                expected_hash: body.content_hash.unwrap(),
            },
            &inventory.entities,
        )
        .unwrap();
    let receipt = apply(&executor, &host, &plan).unwrap();
    let saved = receipt.trash_id.expect("the previous version was kept");
    assert!(
        fs::read_to_string(&skill)
            .unwrap()
            .contains("A new version.")
    );

    // A plain restore never overwrites: the kept copy stays in the trash.
    let report = executor.restore(&host, &saved).unwrap();
    assert!(report.restored.is_empty());
    assert_eq!(report.skipped.len(), 1);
    assert_eq!(report.replaced_trash_id, None);
    assert!(
        fs::read_to_string(&skill)
            .unwrap()
            .contains("A new version.")
    );

    // Undo: the old version is back, and the new one is in the trash instead.
    let report = executor.restore_replacing(&host, &saved).unwrap();
    assert_eq!(report.restored.len(), 1, "{:?}", report.skipped);
    assert!(report.skipped.is_empty());
    assert_eq!(fs::read_to_string(&skill).unwrap(), before);
    let replaced = report
        .replaced_trash_id
        .expect("what was replaced was kept");
    let entries = executor.trash().list();
    assert_eq!(
        entries.len(),
        1,
        "the restored entry is gone, the new one is listed"
    );
    assert_eq!(entries[0].id, replaced);
    assert!(entries[0].completed);
    assert!(entries[0].summary.starts_with("Replaced when putting back"));

    // And the undo can be undone the same way.
    let report = executor.restore_replacing(&host, &replaced).unwrap();
    assert_eq!(report.restored.len(), 1);
    assert!(
        fs::read_to_string(&skill)
            .unwrap()
            .contains("A new version.")
    );

    // With nothing in the way it behaves like a plain restore, and keeps nothing aside.
    let again = executor.trash().list();
    fs::remove_file(&skill).unwrap();
    let report = executor.restore_replacing(&host, &again[0].id).unwrap();
    assert_eq!(report.restored.len(), 1);
    assert_eq!(report.replaced_trash_id, None);
    assert_eq!(fs::read_to_string(&skill).unwrap(), before);
    assert!(executor.trash().list().is_empty());
}
