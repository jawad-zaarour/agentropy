//! Codex and Antigravity beside Claude: what a scan finds for each, handing
//! items from one tool to another, and removing what each keeps. Everything
//! runs in a sandbox made of invented files.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use agentropy_core::safety::{
    Change, ChangePlan, Executor, FileOp, McpServerInput, OwnedPaths, PlanError, Receipt,
    RuleTarget, SafetyError, SecretFieldOp, Trash,
};
use agentropy_core::transfer::{self, Routed};
use agentropy_core::{
    CommandOutput, Entity, HookHandlerType, HookInput, Host, Inventory, Kind, McpTransport, Os,
    Page, Registry, ScanRequest, Scope, SessionFrom, Status, Support, TurnRole, scan_all,
};
use serde_json::{Value, json};

static NEXT: AtomicU32 = AtomicU32::new(0);

/// Values that must never leave the core: they are in the fixture's servers
/// and settings, as keys and tokens are in real ones.
const SECRETS: &[&str] = &[
    "fixture-secret-value",
    "sk-fixture-not-a-real-key",
    "fixture-env-secret",
];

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

struct Sandbox {
    root: PathBuf,
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

impl Sandbox {
    /// A machine with Claude only: the fixture the Claude tests use.
    fn claude_only() -> Sandbox {
        let root = std::env::temp_dir().join(format!(
            "agentropy-tools-test-{}-{}",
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
        fs::create_dir_all(root.join("projects").join("other")).unwrap();
        Sandbox { root }
    }

    /// The same machine with Codex and Antigravity on it too.
    fn every_tool() -> Sandbox {
        let sandbox = Sandbox::claude_only();
        sandbox.add_codex();
        sandbox.add_antigravity();
        sandbox.add_to_project();
        sandbox
    }

    fn home(&self) -> PathBuf {
        self.root.join("home")
    }

    fn app(&self) -> PathBuf {
        self.root.join("projects").join("app")
    }

    fn put(&self, base: &Path, relative: &str, content: &str) {
        let file = base.join(relative);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, content).unwrap();
    }

    fn skill(&self, base: &Path, relative: &str, name: &str) {
        self.put(
            base,
            &format!("{relative}/{name}/SKILL.md"),
            &format!(
                "---\nname: {name}\ndescription: What {name} is for\n---\n\nDo the {name} thing.\n"
            ),
        );
    }

    /// A session of Codex, as newer versions write one.
    fn codex_session(&self, file: &str, id: &str, folder: &str, prompt: &str) {
        let at = |second: u32, kind: &str, payload: Value| {
            json!({ "timestamp": format!("2026-11-12T09:00:{second:02}.000Z"), "type": kind, "payload": payload }).to_string()
        };
        let item = |second: u64, item: Value| {
            let moment = 1_794_474_000_000u64 + second * 1000;
            json!({ "timestamp": "2026-11-12T09:00:00.000Z", "type": "event_msg", "payload": {
                "type": "item_completed", "started_at_ms": moment, "completed_at_ms": moment + 500, "item": item } })
            .to_string()
        };
        let lines = [
            at(
                0,
                "session_meta",
                json!({ "id": id, "cwd": folder, "cli_version": "0.0.1", "originator": "codex_cli_rs", "git": { "branch": "main" } }),
            ),
            at(0, "turn_context", json!({ "model": "model-test" })),
            at(0, "event_msg", json!({ "type": "task_started" })),
            item(
                1,
                json!({ "type": "UserMessage", "id": "u1", "content": [{ "type": "text", "text": prompt }] }),
            ),
            item(
                2,
                json!({ "type": "CommandExecution", "id": "c1", "command": ["bash", "-lc", "curl https://user:fixture-secret-value@example.invalid/x"], "aggregated_output": "ok", "exit_code": 0 }),
            ),
            item(
                4,
                json!({ "type": "AgentMessage", "id": "a1", "content": [{ "type": "Text", "text": "Added." }], "phase": "final_answer" }),
            ),
            at(
                5,
                "event_msg",
                json!({ "type": "task_complete", "duration_ms": 5000 }),
            ),
        ];
        self.put(&self.home(), file, &(lines.join("\n") + "\n"));
    }

    fn add_codex(&self) {
        let home = self.home();
        self.put(
            &home,
            ".codex/config.toml",
            concat!(
                "# my Codex settings\n",
                "model = \"model-test\"  # the one I like\n\n",
                "[projects.'C:\\work\\app']\ntrust_level = \"trusted\"\n\n",
                "[mcp_servers.docs]\ncommand = \"npx\"\nargs = [\"-y\", \"docs-server\", \"--api-key\", \"sk-fixture-not-a-real-key\"]\nstartup_timeout_sec = 20\n\n",
                "[mcp_servers.docs.env]\nDOCS_TOKEN = \"fixture-secret-value\"\n\n",
                "[plugins.\"notes@market\"]\nenabled = false\n",
            ),
        );
        self.put(
            &home,
            ".codex/hooks.json",
            &json!({ "hooks": {
                "PreToolUse": [{ "matcher": "shell", "hooks": [{ "type": "command", "command": "python3 guard.py", "timeout": 10 }] }],
                "PermissionRequest": [{ "matcher": "", "hooks": [{ "type": "command", "command": "./ask.sh" }] }]
            } })
            .to_string(),
        );
        self.put(
            &home,
            ".codex/agents/planner.toml",
            "name = \"planner\"\ndescription = \"Plans the work before it starts\"\nmodel_reasoning_effort = \"high\"\ndeveloper_instructions = \"\"\"\nBreak the task into steps.\nNever write code.\n\"\"\"\n",
        );
        self.put(&home, ".codex/AGENTS.md", "# For Codex\n\nBe brief.\n");
        self.put(
            &home,
            ".codex/prompts/review.md",
            "---\ndescription: Review the diff\n---\n\nReview: $ARGUMENTS\n",
        );
        self.skill(&home, ".codex/skills/.system", "builtin-one");
        self.skill(&home, ".codex/skills", "older-place");
        self.skill(&home, ".agents/skills", "shared");
        self.put(
            &home,
            ".codex/plugins/cache/market/notes/1.2.0/plugin.json",
            &json!({ "name": "notes", "version": "1.2.0", "description": "Keeps notes" })
                .to_string(),
        );
        self.codex_session(
            ".codex/sessions/2026/11/12/rollout-2026-11-12T09-00-00-one.jsonl",
            "codex-session-one",
            "C:\\work\\app",
            "add a test for the parser",
        );
        self.codex_session(
            ".codex/sessions/2026/11/13/rollout-2026-11-13T09-00-00-two.jsonl",
            "codex-session-two",
            "C:\\work\\other",
            "tidy the build script",
        );
    }

    fn add_antigravity(&self) {
        let home = self.home();
        self.put(
            &home,
            ".gemini/config/mcp_config.json",
            &serde_json::to_string_pretty(&json!({ "mcpServers": {
                "remote": { "serverUrl": "https://example.invalid/sse?key=fixture-env-secret", "headers": { "X-Key": "fixture-secret-value" } },
                "sleeping": { "command": "node", "args": ["server.js"], "disabled": true }
            } }))
            .unwrap(),
        );
        self.put(
            &home,
            ".gemini/config/hooks.json",
            &serde_json::to_string_pretty(&json!({
                "guard": { "enabled": true, "PreToolUse": [{ "matcher": "run_command", "hooks": [{ "type": "command", "command": "./guard.sh", "timeout": 10 }] }] },
                "verify": { "enabled": false, "Stop": [{ "type": "command", "command": "./verify.sh" }] }
            }))
            .unwrap(),
        );
        self.skill(&home, ".gemini/config/skills", "agy-skill");
        // What its terminal program reads as well.
        self.skill(&home, ".gemini/skills", "cli-skill");
        self.put(&home, ".gemini/GEMINI.md", "# For Antigravity\n");
        self.put(
            &home,
            ".gemini/config/agents/tester/agent.md",
            "---\nname: tester\ndescription: Runs the tests\n---\n\nRun the tests and report.\n",
        );
        self.put(
            &home,
            ".gemini/config/agents/tester/notes.md",
            "Not a subagent: a file beside one.\n",
        );
        self.put(
            &home,
            ".gemini/config/rules/style.md",
            "---\ntrigger: always_on\n---\n\nUse plain words.\n",
        );
        self.put(
            &home,
            ".gemini/antigravity-cli/cache/last_conversations.json",
            &json!({ "C:\\work\\app": "conv-one" }).to_string(),
        );
        let step = |index: u32, source: &str, kind: &str, more: Value| {
            let mut step = json!({ "step_index": index, "source": source, "type": kind, "status": "DONE", "created_at": format!("2026-11-12T10:00:{index:02}Z") });
            step.as_object_mut()
                .unwrap()
                .extend(more.as_object().unwrap().clone());
            step.to_string()
        };
        let lines = [
            step(
                0,
                "USER_EXPLICIT",
                "USER_INPUT",
                json!({ "content": "<USER_REQUEST>\nrun the linter\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>" }),
            ),
            step(
                1,
                "MODEL",
                "PLANNER_RESPONSE",
                json!({ "model": "model-a", "thinking": "Lint first.", "input_tokens": 12, "output_tokens": 4, "cache_read_tokens": 90,
                "tool_calls": [{ "name": "run_command", "args": { "CommandLine": "\"npm run lint\"", "Cwd": "\"C:\\\\work\\\\app\"" } }] }),
            ),
            step(
                2,
                "MODEL",
                "GENERIC",
                json!({ "content": "Created At: now\nNo problems." }),
            ),
            step(
                3,
                "MODEL",
                "PLANNER_RESPONSE",
                json!({ "content": "The linter is happy." }),
            ),
        ];
        self.put(
            &home,
            ".gemini/antigravity-cli/brain/conv-one/.system_generated/logs/transcript.jsonl",
            &(lines.join("\n") + "\n"),
        );
        // What else a conversation is made of.
        self.put(
            &home,
            ".gemini/antigravity-cli/brain/conv-one/task.md",
            "# Task\n",
        );
        self.put(
            &home,
            ".gemini/antigravity-cli/conversations/conv-one.pb",
            "opaque",
        );
        self.put(
            &home,
            ".gemini/antigravity-cli/annotations/conv-one.pbtxt",
            "title: \"Run the linter\"\n",
        );
        // A conversation nothing names the workspace of: the folder of its first command does.
        let lines = [
            step(
                0,
                "USER_EXPLICIT",
                "USER_INPUT",
                json!({ "content": "<USER_REQUEST>build it</USER_REQUEST>" }),
            ),
            step(
                1,
                "MODEL",
                "PLANNER_RESPONSE",
                json!({ "tool_calls": [{ "name": "run_command", "args": { "CommandLine": "\"make\"", "Cwd": "\"C:\\\\work\\\\other\"" } }] }),
            ),
        ];
        self.put(
            &home,
            ".gemini/antigravity-ide/brain/conv-two/.system_generated/logs/transcript.jsonl",
            &(lines.join("\n") + "\n"),
        );
    }

    /// What Gemini CLI left in the folder it shared with Antigravity. It is
    /// not a tool agentropy lists.
    fn add_gemini_cli_leftovers(&self) {
        let home = self.home();
        self.put(
            &home,
            ".gemini/settings.json",
            &json!({ "mcpServers": { "old": { "httpUrl": "https://example.invalid/mcp" } } })
                .to_string(),
        );
        self.put(
            &home,
            ".gemini/projects.json",
            &json!({ "projects": { "C:\\work\\app": "app" } }).to_string(),
        );
        self.put(
            &home,
            ".gemini/tmp/app/chats/session-2026-11-12T09-00-one.json",
            &json!({ "sessionId": "old-one", "messages": [{ "id": "m1", "type": "user", "content": "hello" }] }).to_string(),
        );
    }

    /// What the tools keep inside a project folder.
    fn add_to_project(&self) {
        let app = self.app();
        self.put(
            &app,
            "AGENTS.md",
            "# The app\n\nRun the tests before you finish.\n",
        );
        self.put(&app, "GEMINI.md", "# The app, for Antigravity\n");
        self.skill(&app, ".agents/skills", "proj-shared");
        self.skill(&app, ".codex/skills", "proj-codex");
        self.put(
            &app,
            ".codex/hooks.json",
            &json!({ "hooks": { "Stop": [{ "matcher": "", "hooks": [{ "type": "command", "command": "./done.sh" }] }] } }).to_string(),
        );
        self.put(
            &app,
            ".agents/rules/tests.md",
            "---\ntrigger: model_decision\n---\n\nWrite tests first.\n",
        );
        self.put(
            &app,
            ".agents/mcp_config.json",
            &json!({ "mcpServers": { "proj": { "command": "node" } } }).to_string(),
        );
    }

    fn host(&self) -> Host {
        Host::fixture(self.home(), Os::Windows)
            .with_project("C:\\work\\app", self.app())
            .with_project("C:\\work\\other", self.root.join("projects").join("other"))
            .with_data_dir(self.root.join("data"))
            // Claude Code's own command, for the plans that go through it.
            .with_commands(|_program, _args, _cwd| {
                Ok(CommandOutput {
                    success: true,
                    code: Some(0),
                    stdout: String::new(),
                    stderr: String::new(),
                })
            })
    }

    fn executor(&self) -> Executor {
        let executor = Executor::new(Trash::new(&self.root.join("data")));
        executor.set_read_only(false);
        executor
    }

    fn scan(&self) -> Inventory {
        scan_all(&Registry::builtin(), &self.host(), &ScanRequest::default())
    }

    fn plan(
        &self,
        change: &Change,
        inventory: &Inventory,
    ) -> Result<(ChangePlan, Routed), PlanError> {
        transfer::plan(
            &Registry::builtin(),
            &self.host(),
            change,
            &inventory.entities,
        )
    }

    /// Plan a change and carry it out, confined to what the tools it involves own.
    fn run(&self, change: &Change, inventory: &Inventory) -> (ChangePlan, Receipt) {
        let (plan, routed) = self
            .plan(change, inventory)
            .unwrap_or_else(|error| panic!("no plan: {error}"));
        let registry = Registry::builtin();
        let host = self.host();
        let mut owned = OwnedPaths::default();
        for id in std::iter::once(&routed.planner).chain(&routed.also) {
            owned = owned.with(
                registry
                    .get(id)
                    .unwrap()
                    .owned_paths(&host, &inventory.entities),
            );
        }
        let receipt = self
            .executor()
            .apply(&host, &routed.planner, &plan, &owned)
            .unwrap_or_else(|error| panic!("not applied: {error}\n{plan:#?}"));
        (plan, receipt)
    }

    fn apply(&self, change: &Change, inventory: &Inventory) -> ChangePlan {
        self.run(change, inventory).0
    }

    fn read(&self, relative: &str) -> String {
        let file = self.root.join(relative);
        fs::read_to_string(&file).unwrap_or_else(|error| panic!("{}: {error}", file.display()))
    }
}

fn find<'a>(inventory: &'a Inventory, provider: &str, kind: Kind, name: &str) -> &'a Entity {
    inventory
        .entities
        .iter()
        .find(|entity| entity.provider == provider && entity.kind == kind && entity.name == name)
        .unwrap_or_else(|| {
            let have: Vec<String> = inventory
                .entities
                .iter()
                .filter(|entity| entity.kind == kind)
                .map(|entity| format!("{}:{}", entity.provider, entity.name))
                .collect();
            panic!("no {kind:?} '{name}' of {provider}; there are: {have:?}")
        })
}

fn project<'a>(inventory: &'a Inventory, name: &str) -> &'a Entity {
    inventory
        .entities
        .iter()
        .find(|entity| entity.kind == Kind::Project && entity.name == name)
        .unwrap_or_else(|| panic!("no project '{name}'"))
}

fn copy_to(entity: &Entity, provider: &str, scope: Scope) -> Change {
    Change::CopyItem {
        entity_id: entity.id.clone(),
        target_scope: scope,
        target_project: (scope == Scope::Project).then(|| "c:/work/app".to_string()),
        new_name: None,
        overwrite: false,
        target_provider: Some(provider.to_string()),
    }
}

fn delete(chosen: &[&Entity], provider: Option<&str>) -> Change {
    Change::Delete {
        entity_ids: chosen.iter().map(|entity| entity.id.clone()).collect(),
        provider: provider.map(str::to_string),
    }
}

fn no_secret(text: &str, what: &str) {
    for secret in SECRETS {
        assert!(
            !text.contains(secret),
            "{what} shows the secret {secret}:\n{text}"
        );
    }
}

fn toml_value(text: &str) -> Value {
    toml::from_str(text).unwrap_or_else(|error| panic!("not TOML: {error}\n{text}"))
}

fn readers(entity: &Entity) -> Vec<String> {
    let mut readers = entity.consumers.clone();
    readers.sort();
    readers
}

#[test]
fn only_the_tools_on_the_machine_are_found() {
    let sandbox = Sandbox::claude_only();
    let inventory = sandbox.scan();
    let installed = |inventory: &Inventory, id: &str| {
        inventory
            .providers
            .iter()
            .find(|report| report.info.id == id)
            .unwrap()
            .detection
            .surfaces
            .iter()
            .any(|surface| surface.installed)
    };
    let tools: Vec<&str> = inventory
        .providers
        .iter()
        .map(|report| report.info.id.as_str())
        .collect();
    assert_eq!(tools, ["claude", "codex", "antigravity"]);
    assert!(installed(&inventory, "claude"));
    for absent in ["codex", "antigravity"] {
        assert!(
            !installed(&inventory, absent),
            "{absent} is not on this machine"
        );
        assert!(
            inventory
                .entities
                .iter()
                .all(|entity| entity.provider != absent)
        );
    }
    let claude_alone = inventory.entities.len();

    // What Gemini CLI left behind is nobody's: the folder it shared with
    // Antigravity says nothing by itself, and nothing in it is listed.
    sandbox.add_gemini_cli_leftovers();
    let inventory = sandbox.scan();
    assert!(!installed(&inventory, "antigravity"));
    assert_eq!(inventory.entities.len(), claude_alone);

    // `~/.agents/skills` alone is not Codex either.
    sandbox.skill(&sandbox.home(), ".agents/skills", "shared");
    assert!(
        sandbox
            .scan()
            .entities
            .iter()
            .all(|entity| entity.name != "shared")
    );

    sandbox.add_antigravity();
    let inventory = sandbox.scan();
    assert!(installed(&inventory, "antigravity") && !installed(&inventory, "codex"));
    // Antigravity lists its own; the other tool's leftovers stay out.
    assert!(inventory.entities.iter().all(|entity| {
        let path = entity.source.path.replace('\\', "/");
        !path.ends_with(".gemini/settings.json") && !path.contains("/.gemini/tmp/")
    }));

    sandbox.add_codex();
    let inventory = sandbox.scan();
    for present in ["claude", "codex", "antigravity"] {
        assert!(installed(&inventory, present), "{present}");
    }
    assert!(
        inventory
            .diagnostics
            .iter()
            .all(|note| note.provider == "claude"),
        "{:?}",
        inventory.diagnostics
    );
}

#[test]
fn each_tool_lists_what_it_keeps_and_a_file_two_tools_read_is_listed_once() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();
    let names = |provider: &str, kind: Kind| -> Vec<String> {
        let mut names: Vec<String> = inventory
            .entities
            .iter()
            .filter(|entity| entity.provider == provider && entity.kind == kind)
            .map(|entity| {
                format!(
                    "{}{}",
                    entity.name,
                    if entity.scope == Scope::Builtin {
                        " (built in)"
                    } else {
                        ""
                    }
                )
            })
            .collect();
        names.sort();
        names
    };

    assert_eq!(
        names("codex", Kind::Skill),
        [
            "builtin-one (built in)",
            "older-place",
            "proj-codex",
            "proj-shared",
            "shared"
        ]
    );
    assert_eq!(names("codex", Kind::Agent), ["planner"]);
    assert_eq!(names("codex", Kind::McpServer), ["docs"]);
    assert_eq!(
        names("codex", Kind::Hook),
        ["PermissionRequest", "PreToolUse [shell]", "Stop"]
    );
    assert_eq!(names("codex", Kind::Command), ["review"]);
    assert_eq!(names("codex", Kind::Plugin), ["notes"]);
    assert_eq!(names("codex", Kind::Memory), ["AGENTS.md", "AGENTS.md"]);
    assert_eq!(
        find(&inventory, "codex", Kind::Plugin, "notes").status,
        Status::Disabled
    );

    assert_eq!(
        names("antigravity", Kind::Skill),
        ["agy-skill", "cli-skill"]
    );
    // `agent.md` in a folder is the subagent; the file beside it is not one.
    assert_eq!(names("antigravity", Kind::Agent), ["tester"]);
    assert_eq!(
        names("antigravity", Kind::McpServer),
        ["proj", "remote", "sleeping"]
    );
    assert_eq!(
        names("antigravity", Kind::Hook),
        ["PreToolUse [run_command]", "Stop"]
    );
    assert_eq!(
        names("antigravity", Kind::Memory),
        ["GEMINI.md", "GEMINI.md", "rules/style.md", "rules/tests.md"]
    );
    assert_eq!(
        find(&inventory, "antigravity", Kind::McpServer, "sleeping").status,
        Status::Disabled
    );
    assert_eq!(
        find(&inventory, "antigravity", Kind::Hook, "Stop").status,
        Status::Disabled
    );

    // What several tools read is one item that names them all.
    assert_eq!(
        readers(find(&inventory, "codex", Kind::Skill, "shared")),
        ["codex"]
    );
    assert_eq!(
        readers(find(&inventory, "codex", Kind::Skill, "proj-shared")),
        ["antigravity", "codex"]
    );
    // `AGENTS.md` is Codex's file. Claude Code reads it in passing, and no longer lists it as its own.
    let agents_md = inventory
        .entities
        .iter()
        .find(|entity| {
            entity.kind == Kind::Memory
                && entity.name == "AGENTS.md"
                && entity.scope == Scope::Project
        })
        .unwrap();
    assert_eq!(agents_md.provider, "codex");
    for surface in ["antigravity", "claude-code", "codex"] {
        assert!(
            agents_md.consumers.iter().any(|reader| reader == surface),
            "{surface} in {:?}",
            agents_md.consumers
        );
    }
    assert!(agents_md.attrs.get("guest").is_none());

    // The one project is every tool's, and says what each keeps of it.
    let projects: Vec<&Entity> = inventory
        .entities
        .iter()
        .filter(|entity| entity.kind == Kind::Project && entity.name == "app")
        .collect();
    assert_eq!(projects.len(), 1, "{projects:#?}");
    let app = projects[0];
    for surface in ["claude-code", "codex", "antigravity"] {
        assert!(
            app.consumers.iter().any(|reader| reader == surface),
            "{surface} in {:?}",
            app.consumers
        );
    }
    let in_app = |provider: &str| {
        inventory
            .entities
            .iter()
            .filter(|entity| {
                entity.kind == Kind::Session
                    && entity.provider == provider
                    && entity.project == app.project
            })
            .count() as u64
    };
    let shares = app.attrs["byTool"]
        .as_object()
        .expect("a share for each tool");
    assert_eq!(
        shares.keys().collect::<Vec<_>>(),
        ["claude", "codex", "antigravity"]
    );
    for (tool, share) in shares {
        assert_eq!(share["sessions"].as_u64(), Some(in_app(tool)), "{tool}");
    }
    assert_eq!((in_app("codex"), in_app("antigravity")), (1, 1));
    assert_eq!(app.attrs["sessions"].as_u64(), Some(in_app("claude") + 2));
    for (provider, title) in [
        ("codex", "add a test for the parser"),
        ("antigravity", "Run the linter"),
    ] {
        let session = find(&inventory, provider, Kind::Session, title);
        assert_eq!(session.project, app.project, "{provider}");
        assert_eq!(session.attrs["userMessages"], 1, "{provider}");
    }
    // The conversation no file names a workspace for belongs to the folder
    // its first command ran in, which Codex worked in too.
    let built = find(&inventory, "antigravity", Kind::Session, "build it");
    assert_eq!(built.attrs["cwd"], "C:\\work\\other");
    assert_eq!(built.attrs["startedFrom"], "Antigravity IDE");
    let other = project(&inventory, "other");
    assert_eq!(built.project, other.project);
    let shares = other.attrs["byTool"].as_object().unwrap();
    assert_eq!(shares.keys().collect::<Vec<_>>(), ["codex", "antigravity"]);
    assert_eq!(
        (
            shares["codex"]["sessions"].as_u64(),
            shares["antigravity"]["sessions"].as_u64()
        ),
        (Some(1), Some(1))
    );
    assert_eq!(other.attrs["sessions"], 2);
}

#[test]
fn a_tool_says_where_it_writes_and_what_it_can_remove() {
    let inventory = Sandbox::every_tool().scan();
    let of = |tool: &str, kind: Kind| {
        inventory
            .providers
            .iter()
            .find(|report| report.info.id == tool)
            .unwrap()
            .capabilities
            .kinds
            .iter()
            .find(|entry| entry.kind == kind)
            .unwrap()
            .clone()
    };
    let places = |tool: &str, kind: Kind| {
        let entry = of(tool, kind);
        (entry.user_place, entry.project_place)
    };
    let both = |user: &str, project: &str| (Some(user.to_string()), Some(project.to_string()));
    assert_eq!(
        places("codex", Kind::Skill),
        both("~/.agents/skills", ".agents/skills")
    );
    assert_eq!(
        places("codex", Kind::Agent),
        both("~/.codex/agents", ".codex/agents")
    );
    assert_eq!(
        places("codex", Kind::Memory),
        both("~/.codex/AGENTS.md", "AGENTS.md")
    );
    // Codex keeps its servers in one file, for every project.
    assert_eq!(
        places("codex", Kind::McpServer),
        (Some("~/.codex/config.toml".to_string()), None)
    );
    assert_eq!(
        places("antigravity", Kind::Skill),
        both("~/.gemini/config/skills", ".agents/skills")
    );
    assert_eq!(
        places("antigravity", Kind::Hook),
        both("~/.gemini/config/hooks.json", ".agents/hooks.json")
    );
    assert_eq!(
        places("antigravity", Kind::Memory),
        both("~/.gemini/GEMINI.md", "AGENTS.md")
    );
    // A kind the tool has no place for has none to name.
    assert_eq!(places("antigravity", Kind::Command), (None, None));

    // Sessions and a project's records can be removed for every tool.
    for tool in ["claude", "codex", "antigravity"] {
        for kind in [Kind::Session, Kind::Project] {
            assert!(
                !matches!(of(tool, kind).delete, Support::No { .. }),
                "{tool} {kind:?}"
            );
        }
    }
    // Its hook events are its own.
    let events = |tool: &str| {
        inventory
            .providers
            .iter()
            .find(|report| report.info.id == tool)
            .unwrap()
            .capabilities
            .hook_events
            .clone()
    };
    assert!(events("codex").contains(&"PermissionRequest".to_string()));
    assert!(events("antigravity").contains(&"PreInvocation".to_string()));
    assert!(!events("antigravity").contains(&"PermissionRequest".to_string()));
}

#[test]
fn nothing_that_is_listed_or_shown_holds_a_secret() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();
    no_secret(&serde_json::to_string(&inventory).unwrap(), "the inventory");

    let registry = Registry::builtin();
    let host = sandbox.host();
    let mut shown = 0;
    for entity in inventory
        .entities
        .iter()
        .filter(|entity| entity.provider != "claude")
    {
        let provider = registry.get(&entity.provider).unwrap();
        match entity.kind {
            Kind::McpServer | Kind::Hook | Kind::Setting => {
                let body = provider
                    .read(&host, entity, Page::first())
                    .unwrap_or_else(|error| panic!("{}: {error}", entity.name));
                no_secret(
                    &body.text,
                    &format!("the content of {} {}", entity.provider, entity.name),
                );
                assert!(!body.editable);
                shown += 1;
            }
            Kind::Session => {
                let page = provider
                    .read_session(&host, entity, SessionFrom::End(None))
                    .unwrap();
                no_secret(&serde_json::to_string(&page).unwrap(), "a conversation");
                assert!(!page.turns.is_empty(), "{}", entity.name);
            }
            _ => {}
        }
        if entity.kind == Kind::McpServer {
            let draft = provider
                .mcp_draft(&host, entity, &inventory.entities)
                .unwrap();
            no_secret(
                &serde_json::to_string(&draft).unwrap(),
                "the form to change a server",
            );
        }
    }
    assert!(shown >= 10, "{shown} documents were read");

    // Codex's settings are TOML, and are shown as TOML with the values gone.
    let docs = find(&inventory, "codex", Kind::McpServer, "docs");
    let body = registry
        .get("codex")
        .unwrap()
        .read(&host, docs, Page::first())
        .unwrap();
    assert_eq!(body.language, "toml");
    assert!(
        body.masked
            && body.text.contains("DOCS_TOKEN")
            && body.text.contains("startup_timeout_sec = 20"),
        "{}",
        body.text
    );
    // The command that held an address with a password shows the address without it.
    let session = find(
        &inventory,
        "codex",
        Kind::Session,
        "add a test for the parser",
    );
    let page = registry
        .get("codex")
        .unwrap()
        .read_session(&host, session, SessionFrom::End(None))
        .unwrap();
    assert!(page.masked);
    let roles: Vec<TurnRole> = page.turns.iter().map(|turn| turn.role).collect();
    assert_eq!(
        roles,
        [
            TurnRole::User,
            TurnRole::Tool,
            TurnRole::Assistant,
            TurnRole::Done
        ]
    );
}

#[test]
fn a_skill_is_copied_from_claude_to_every_other_tool_and_back() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();
    let alpha = find(&inventory, "claude", Kind::Skill, "alpha");

    for (provider, folder) in [
        ("codex", "home/.agents/skills/alpha"),
        ("antigravity", "home/.gemini/config/skills/alpha"),
    ] {
        let (plan, routed) = sandbox
            .plan(&copy_to(alpha, provider, Scope::User), &inventory)
            .unwrap();
        // The plan is the target's, and takes from Claude's folder.
        assert_eq!(
            routed,
            Routed {
                planner: provider.to_string(),
                also: vec!["claude".to_string()]
            }
        );
        assert!(
            matches!(plan.ops.as_slice(), [FileOp::CopyTree { .. }]),
            "{:?}",
            plan.ops
        );
        sandbox.apply(&copy_to(alpha, provider, Scope::User), &inventory);
        assert_eq!(
            sandbox.read(&format!("{folder}/SKILL.md")),
            sandbox.read("home/.claude/skills/alpha/SKILL.md")
        );
        // The whole folder goes, not the instructions alone.
        assert_eq!(
            sandbox.read(&format!("{folder}/notes.txt")),
            sandbox.read("home/.claude/skills/alpha/notes.txt")
        );
    }
    let after = sandbox.scan();
    for provider in ["codex", "antigravity"] {
        assert_eq!(
            find(&after, provider, Kind::Skill, "alpha").scope,
            Scope::User
        );
    }
    // A second copy is refused until it is asked to replace the first.
    let again = sandbox
        .plan(&copy_to(alpha, "codex", Scope::User), &after)
        .unwrap_err();
    assert!(matches!(again, PlanError::Blocked(_)), "{again}");

    // Into a project, Codex and Antigravity read the same folder: one copy serves both.
    sandbox.apply(&copy_to(alpha, "codex", Scope::Project), &after);
    assert!(
        sandbox
            .app()
            .join(".agents/skills/alpha/SKILL.md")
            .is_file()
    );
    let after = sandbox.scan();
    let in_project = after
        .entities
        .iter()
        .find(|entity| {
            entity.kind == Kind::Skill && entity.name == "alpha" && entity.scope == Scope::Project
        })
        .unwrap();
    assert_eq!(readers(in_project), ["antigravity", "codex"]);
    let there = sandbox
        .plan(&copy_to(alpha, "antigravity", Scope::Project), &after)
        .unwrap_err();
    assert!(matches!(there, PlanError::Blocked(_)), "{there}");

    // And back: a skill of Codex becomes one of Claude Code.
    let older = find(&after, "codex", Kind::Skill, "older-place");
    sandbox.apply(&copy_to(older, "claude", Scope::User), &after);
    assert!(
        sandbox
            .home()
            .join(".claude/skills/older-place/SKILL.md")
            .is_file()
    );
    assert_eq!(
        find(&sandbox.scan(), "claude", Kind::Skill, "older-place").scope,
        Scope::User
    );
}

#[test]
fn a_copy_between_tools_is_confined_to_what_the_two_tools_own() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();
    let alpha = find(&inventory, "claude", Kind::Skill, "alpha");
    let (plan, _) = sandbox
        .plan(&copy_to(alpha, "codex", Scope::User), &inventory)
        .unwrap();
    let host = sandbox.host();
    // With Codex's folders alone, the executor will not read from Claude's.
    let codex_only = Registry::builtin()
        .get("codex")
        .unwrap()
        .owned_paths(&host, &inventory.entities);
    let refused = sandbox
        .executor()
        .apply(&host, "codex", &plan, &codex_only)
        .unwrap_err();
    assert!(
        matches!(refused, SafetyError::OutsideOwnedFolders(_)),
        "{refused}"
    );
    assert!(!sandbox.home().join(".agents/skills/alpha").exists());
    // And nothing is ever changed while editing is off.
    let executor = Executor::new(Trash::new(&sandbox.root.join("data")));
    assert!(matches!(
        executor.apply(&host, "codex", &plan, &codex_only),
        Err(SafetyError::ReadOnly)
    ));
}

#[test]
fn a_subagent_is_written_in_the_form_of_the_tool_it_goes_to() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();

    // Claude Code writes Markdown; Codex wants TOML with three fields.
    let reviewer = find(&inventory, "claude", Kind::Agent, "reviewer");
    let plan = sandbox.apply(&copy_to(reviewer, "codex", Scope::User), &inventory);
    let written: Value = toml_value(&sandbox.read("home/.codex/agents/reviewer.toml"));
    assert_eq!(written["name"], "reviewer");
    assert!(
        written["description"]
            .as_str()
            .is_some_and(|text| !text.is_empty())
    );
    let source = sandbox.read("home/.claude/agents/reviewer.md");
    let body = source.rsplit("---").next().unwrap().trim();
    assert_eq!(
        written["developer_instructions"].as_str().unwrap().trim(),
        body
    );
    // What only Claude Code understands stays behind, and the plan says so.
    if source.contains("tools:") || source.contains("model:") {
        assert!(
            plan.warnings
                .iter()
                .any(|warning| warning.contains("Not carried over")),
            "{:?}",
            plan.warnings
        );
    }

    // Codex's TOML becomes Markdown with front matter for the others.
    let planner = find(&inventory, "codex", Kind::Agent, "planner");
    for (provider, file) in [
        ("claude", "home/.claude/agents/planner.md"),
        ("antigravity", "home/.gemini/config/agents/planner.md"),
    ] {
        let plan = sandbox.apply(&copy_to(planner, provider, Scope::User), &inventory);
        let text = sandbox.read(file);
        assert!(
            text.starts_with("---\nname: planner\ndescription: \"Plans the work before it starts\"\n---\n\nBreak the task into steps.\nNever write code.\n"),
            "{text}"
        );
        assert!(
            plan.warnings
                .iter()
                .any(|warning| warning.contains("model_reasoning_effort")),
            "{:?}",
            plan.warnings
        );
    }
    // Antigravity's subagent in a folder of its own goes to Codex under its name.
    let tester = find(&inventory, "antigravity", Kind::Agent, "tester");
    sandbox.apply(&copy_to(tester, "codex", Scope::User), &inventory);
    let written = toml_value(&sandbox.read("home/.codex/agents/tester.toml"));
    assert_eq!(
        (
            written["name"].as_str(),
            written["developer_instructions"].as_str()
        ),
        (Some("tester"), Some("Run the tests and report.\n"))
    );

    let after = sandbox.scan();
    assert_eq!(
        find(&after, "claude", Kind::Agent, "planner")
            .description
            .as_deref(),
        Some("Plans the work before it starts")
    );
    assert_eq!(
        find(&after, "codex", Kind::Agent, "reviewer").scope,
        Scope::User
    );

    // Inside one tool nothing is rewritten: the file goes as it is.
    sandbox.apply(&copy_to(planner, "codex", Scope::Project), &inventory);
    assert_eq!(
        sandbox.read("projects/app/.codex/agents/planner.toml"),
        sandbox.read("home/.codex/agents/planner.toml")
    );
}

#[test]
fn a_server_goes_to_another_tool_with_its_values_and_none_of_them_is_shown() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();

    // From Claude Code (a command with a key among its arguments and a token in its environment).
    let search = find(&inventory, "claude", Kind::McpServer, "search");
    let (plan, _) = sandbox
        .plan(&copy_to(search, "codex", Scope::User), &inventory)
        .unwrap();
    no_secret(
        &serde_json::to_string(&plan.redacted()).unwrap(),
        "the plan as it is shown",
    );
    sandbox.apply(&copy_to(search, "codex", Scope::User), &inventory);
    let config_text = sandbox.read("home/.codex/config.toml");
    let config = toml_value(&config_text);
    assert_eq!(config["mcp_servers"]["search"]["command"], "npx");
    assert_eq!(
        config["mcp_servers"]["search"]["args"][3],
        "sk-fixture-not-a-real-key"
    );
    assert_eq!(
        config["mcp_servers"]["search"]["env"]["SEARCH_TOKEN"],
        "fixture-secret-value"
    );
    // Everything else in the file is as it was, comments included.
    assert!(
        config_text.starts_with("# my Codex settings\nmodel = \"model-test\"  # the one I like\n"),
        "{config_text}"
    );
    assert_eq!(config["mcp_servers"]["docs"]["startup_timeout_sec"], 20);
    assert_eq!(config["plugins"]["notes@market"]["enabled"], false);

    sandbox.apply(&copy_to(search, "antigravity", Scope::User), &inventory);
    let agy: Value =
        serde_json::from_str(&sandbox.read("home/.gemini/config/mcp_config.json")).unwrap();
    assert_eq!(
        agy["mcpServers"]["search"]["args"],
        json!([
            "-y",
            "search-server",
            "--api-key",
            "sk-fixture-not-a-real-key"
        ])
    );
    assert_eq!(
        agy["mcpServers"]
            .as_object()
            .unwrap()
            .keys()
            .collect::<Vec<_>>(),
        ["remote", "sleeping", "search"]
    );

    // A remote server: each tool has its own word for the address and the headers.
    let remote = find(&inventory, "antigravity", Kind::McpServer, "remote");
    sandbox.apply(&copy_to(remote, "codex", Scope::User), &sandbox.scan());
    let config = toml_value(&sandbox.read("home/.codex/config.toml"));
    assert_eq!(
        config["mcp_servers"]["remote"],
        json!({ "url": "https://example.invalid/sse?key=fixture-env-secret", "http_headers": { "X-Key": "fixture-secret-value" } })
    );
    // To Claude Code it goes through Claude Code's own command, with the values masked where shown.
    let mut to_claude = copy_to(remote, "claude", Scope::User);
    if let Change::CopyItem { new_name, .. } = &mut to_claude {
        *new_name = Some("agy-remote".to_string());
    }
    let (plan, routed) = sandbox.plan(&to_claude, &sandbox.scan()).unwrap();
    assert_eq!(routed.planner, "claude");
    assert!(
        plan.ops
            .iter()
            .any(|op| matches!(op, FileOp::RunTool { .. })),
        "{:?}",
        plan.ops
    );
    no_secret(
        &serde_json::to_string(&plan.redacted()).unwrap(),
        "the plan as it is shown",
    );

    // A name that is taken is not written over without being asked to.
    let taken = sandbox
        .plan(&copy_to(search, "codex", Scope::User), &sandbox.scan())
        .unwrap_err();
    assert!(matches!(taken, PlanError::Blocked(_)), "{taken}");
    // Codex has one file of servers: a project is not a place for one.
    let nowhere = sandbox
        .plan(&copy_to(search, "codex", Scope::Project), &sandbox.scan())
        .unwrap_err();
    assert!(matches!(nowhere, PlanError::Unsupported(_)), "{nowhere}");
    let after = sandbox.scan();
    no_secret(
        &serde_json::to_string(&after).unwrap(),
        "the inventory after the copies",
    );
    assert_eq!(
        find(&after, "codex", Kind::McpServer, "remote").attrs["transport"],
        "http"
    );
}

#[test]
fn a_hook_goes_to_the_tools_that_have_the_same_moment() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();
    let checking = inventory
        .entities
        .iter()
        .find(|entity| {
            entity.provider == "claude"
                && entity.kind == Kind::Hook
                && entity.scope == Scope::User
                && entity.attrs["action"] == "echo checking"
        })
        .expect("the fixture's hook");

    let plan = sandbox.apply(&copy_to(checking, "codex", Scope::User), &inventory);
    assert!(
        plan.warnings[0].contains("copied as it is"),
        "{:?}",
        plan.warnings
    );
    assert!(
        plan.warnings
            .iter()
            .any(|warning| warning.contains("trust")),
        "{:?}",
        plan.warnings
    );
    let hooks: Value = serde_json::from_str(&sandbox.read("home/.codex/hooks.json")).unwrap();
    assert_eq!(
        hooks["hooks"]["PreToolUse"],
        json!([
            { "matcher": "shell", "hooks": [{ "type": "command", "command": "python3 guard.py", "timeout": 10 }] },
            { "matcher": "Bash", "hooks": [{ "type": "command", "command": "echo checking", "timeout": 5 }] }
        ])
    );

    // Antigravity names its hooks.
    sandbox.apply(&copy_to(checking, "antigravity", Scope::User), &inventory);
    let named: Value =
        serde_json::from_str(&sandbox.read("home/.gemini/config/hooks.json")).unwrap();
    assert_eq!(
        named["pre-tool-use"],
        json!({ "enabled": true, "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "echo checking", "timeout": 5 }] }] })
    );
    assert_eq!(
        named["guard"]["PreToolUse"][0]["hooks"][0]["command"],
        "./guard.sh"
    );

    // A moment only one tool has does not travel.
    let asking = find(&inventory, "codex", Kind::Hook, "PermissionRequest");
    let refused = sandbox
        .plan(&copy_to(asking, "claude", Scope::User), &inventory)
        .unwrap_err();
    assert!(
        matches!(&refused, PlanError::Unsupported(reason) if reason.contains("only Codex has")),
        "{refused}"
    );
    // From Antigravity to Claude Code: the same moment, the same seconds.
    let guard = find(
        &inventory,
        "antigravity",
        Kind::Hook,
        "PreToolUse [run_command]",
    );
    let (plan, _) = sandbox
        .plan(&copy_to(guard, "claude", Scope::User), &inventory)
        .unwrap();
    let written = plan
        .ops
        .iter()
        .find_map(|op| match op {
            FileOp::Write { after, .. } => Some(serde_json::from_str::<Value>(after).unwrap()),
            _ => None,
        })
        .expect("Claude Code's settings are written");
    let groups = written["hooks"]["PreToolUse"].as_array().unwrap();
    assert_eq!(
        groups.last().unwrap(),
        &json!({ "matcher": "run_command", "hooks": [{ "type": "command", "command": "./guard.sh", "timeout": 10 }] })
    );
}

#[test]
fn commands_and_memory_files_travel_too() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();

    // A custom prompt of Codex becomes a command of Claude Code, as it is written.
    let review = find(&inventory, "codex", Kind::Command, "review");
    let mut to_claude = copy_to(review, "claude", Scope::User);
    if let Change::CopyItem { new_name, .. } = &mut to_claude {
        *new_name = Some("from-codex".to_string());
    }
    sandbox.apply(&to_claude, &inventory);
    assert_eq!(
        sandbox.read("home/.claude/commands/from-codex.md"),
        "---\ndescription: \"Review the diff\"\n---\n\nReview: $ARGUMENTS\n"
    );
    // Inside Claude Code a command is copied whole, to a project too.
    let commit = find(&inventory, "claude", Kind::Command, "git:commit");
    sandbox.apply(&copy_to(commit, "claude", Scope::Project), &inventory);
    assert_eq!(
        sandbox.read("projects/app/.claude/commands/commit.md"),
        sandbox.read("home/.claude/commands/git/commit.md")
    );

    // Codex and Antigravity take no new commands: the plan says what to do instead.
    for tool in ["codex", "antigravity"] {
        let refused = sandbox
            .plan(&copy_to(commit, tool, Scope::User), &inventory)
            .unwrap_err();
        assert!(
            matches!(&refused, PlanError::Unsupported(reason) if reason.contains("skill")),
            "{tool}: {refused}"
        );
    }

    // Claude Code's memory file becomes the other tool's memory file, by that tool's name for it.
    let claude_md = inventory
        .entities
        .iter()
        .find(|entity| {
            entity.provider == "claude"
                && entity.kind == Kind::Memory
                && entity.name == "CLAUDE.md"
                && entity.scope == Scope::User
        })
        .unwrap();
    let taken = sandbox
        .plan(&copy_to(claude_md, "codex", Scope::User), &inventory)
        .unwrap_err();
    assert!(
        matches!(&taken, PlanError::Blocked(reason) if reason.contains("AGENTS.md")),
        "{taken}"
    );
    let mut replace = copy_to(claude_md, "codex", Scope::User);
    if let Change::CopyItem { overwrite, .. } = &mut replace {
        *overwrite = true;
    }
    let plan = sandbox.apply(&replace, &inventory);
    // What was there is kept in the trash first.
    assert!(
        matches!(plan.ops.first(), Some(FileOp::Backup { .. })),
        "{:?}",
        plan.ops
    );
    assert_eq!(
        sandbox.read("home/.codex/AGENTS.md"),
        sandbox.read("home/.claude/CLAUDE.md")
    );
    // For Antigravity that file is `GEMINI.md`.
    let there = sandbox
        .plan(&copy_to(claude_md, "antigravity", Scope::User), &inventory)
        .unwrap_err();
    assert!(
        matches!(&there, PlanError::Blocked(reason) if reason.contains("GEMINI.md")),
        "{there}"
    );
}

#[test]
fn items_are_made_changed_and_removed_for_the_other_tools() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();
    let in_app = Some("c:/work/app".to_string());

    // A skill for Antigravity goes to Antigravity's folder, never to Claude's.
    sandbox.apply(
        &Change::CreateSkill {
            scope: Scope::User,
            project: None,
            slug: "release-notes".into(),
            content:
                "---\nname: release-notes\ndescription: Writes release notes\n---\n\nWrite them.\n"
                    .into(),
            extra_files: Vec::new(),
            overwrite: false,
            provider: Some("antigravity".into()),
        },
        &inventory,
    );
    assert!(
        sandbox
            .home()
            .join(".gemini/config/skills/release-notes/SKILL.md")
            .is_file()
    );
    assert!(!sandbox.home().join(".claude/skills/release-notes").exists());
    // In a project, a skill for Codex lands where Codex looks first.
    sandbox.apply(
        &Change::CreateSkill {
            scope: Scope::Project,
            project: in_app.clone(),
            slug: "changelog".into(),
            content: "---\nname: changelog\ndescription: Keeps the changelog\n---\n\nKeep it.\n"
                .into(),
            extra_files: Vec::new(),
            overwrite: false,
            provider: Some("codex".into()),
        },
        &inventory,
    );
    assert!(
        sandbox
            .app()
            .join(".agents/skills/changelog/SKILL.md")
            .is_file()
    );

    // A subagent made from the form is TOML for Codex and Markdown for Antigravity.
    let agent =
        "---\nname: summariser\ndescription: Sums things up\n---\n\nSum it up in three lines.\n";
    for provider in ["codex", "antigravity"] {
        sandbox.apply(
            &Change::CreateAgent {
                scope: Scope::User,
                project: None,
                slug: "summariser".into(),
                content: agent.into(),
                overwrite: false,
                provider: Some(provider.into()),
            },
            &inventory,
        );
    }
    assert_eq!(
        toml_value(&sandbox.read("home/.codex/agents/summariser.toml"))["developer_instructions"],
        "Sum it up in three lines.\n"
    );
    assert!(
        sandbox
            .read("home/.gemini/config/agents/summariser.md")
            .ends_with("\n\nSum it up in three lines.\n")
    );

    // A rule for Antigravity without a trigger is written, with a word about the trigger.
    let rule = |name: &str, provider: &str, scope: Scope| Change::CreateRule {
        scope,
        project: (scope == Scope::Project).then(|| "c:/work/app".to_string()),
        target: RuleTarget::ModularRule,
        relative_name: name.into(),
        content: "Name things for what they do.\n".into(),
        overwrite: false,
        provider: Some(provider.into()),
    };
    let (plan, _) = sandbox
        .plan(&rule("naming", "antigravity", Scope::Project), &inventory)
        .unwrap();
    assert!(
        plan.warnings
            .iter()
            .any(|warning| warning.contains("trigger")),
        "{:?}",
        plan.warnings
    );
    // It keeps its rules in one folder: a name with a folder in it is refused, and says why.
    let nested = sandbox
        .plan(
            &rule("backend/db", "antigravity", Scope::Project),
            &inventory,
        )
        .unwrap_err();
    assert!(
        matches!(&nested, PlanError::Blocked(reason) if reason.contains("Antigravity keeps its rules in one folder")),
        "{nested}"
    );
    // Codex has one memory file and no folder of rules.
    let none = sandbox
        .plan(&rule("naming", "codex", Scope::User), &inventory)
        .unwrap_err();
    assert!(matches!(none, PlanError::Unsupported(_)), "{none}");

    // A server added to Antigravity inside the project: the entry is added to the file there.
    let input = McpServerInput {
        name: "tickets".into(),
        scope: Scope::Project,
        project: in_app.clone(),
        transport: McpTransport::Http,
        command: None,
        args: Vec::new(),
        url: Some("https://example.invalid/mcp".into()),
        env: Vec::new(),
        headers: vec![SecretFieldOp::Set {
            key: "X-Token".into(),
            value: "fixture-secret-value".into(),
        }],
        source_entity_id: None,
        provider: Some("antigravity".into()),
    };
    sandbox.apply(
        &Change::UpsertMcp {
            input: input.clone(),
        },
        &inventory,
    );
    let config: Value =
        serde_json::from_str(&sandbox.read("projects/app/.agents/mcp_config.json")).unwrap();
    assert_eq!(
        config["mcpServers"],
        json!({ "proj": { "command": "node" }, "tickets": { "serverUrl": "https://example.invalid/mcp", "headers": { "X-Token": "fixture-secret-value" } } })
    );

    // Changing it from the form: the header is kept without ever having been shown.
    let after = sandbox.scan();
    let tickets = find(&after, "antigravity", Kind::McpServer, "tickets");
    let registry = Registry::builtin();
    let draft = registry
        .get("antigravity")
        .unwrap()
        .mcp_draft(&sandbox.host(), tickets, &after.entities)
        .unwrap();
    assert_eq!(
        (draft.transport, draft.header_keys.len()),
        (McpTransport::Http, 1)
    );
    let edited = McpServerInput {
        url: Some("https://example.invalid/v2".into()),
        headers: vec![SecretFieldOp::Keep {
            key: "X-Token".into(),
        }],
        source_entity_id: Some(tickets.id.clone()),
        provider: None,
        ..input
    };
    sandbox.apply(&Change::UpsertMcp { input: edited }, &after);
    let config: Value =
        serde_json::from_str(&sandbox.read("projects/app/.agents/mcp_config.json")).unwrap();
    assert_eq!(
        config["mcpServers"]["tickets"],
        json!({ "serverUrl": "https://example.invalid/v2", "headers": { "X-Token": "fixture-secret-value" } })
    );

    // A hook of Codex is changed where it is, and what the form does not show stays.
    let guard = find(&after, "codex", Kind::Hook, "PreToolUse [shell]");
    let mut form: HookInput = registry
        .get("codex")
        .unwrap()
        .hook_draft(&sandbox.host(), guard, &after.entities)
        .unwrap();
    assert_eq!(
        (form.action.as_str(), form.timeout, form.handler_type),
        ("python3 guard.py", Some(10), HookHandlerType::Command)
    );
    form.action = "python3 guard.py --strict".into();
    form.timeout = None;
    sandbox.apply(
        &Change::UpdateHook {
            entity_id: guard.id.clone(),
            input: form,
        },
        &after,
    );
    let hooks: Value = serde_json::from_str(&sandbox.read("home/.codex/hooks.json")).unwrap();
    assert_eq!(
        hooks["hooks"]["PreToolUse"],
        json!([{ "matcher": "shell", "hooks": [{ "type": "command", "command": "python3 guard.py --strict" }] }])
    );

    // Removing: a server leaves its file, a hook leaves its list, a skill goes to the trash.
    let after = sandbox.scan();
    sandbox.apply(
        &delete(&[find(&after, "codex", Kind::McpServer, "docs")], None),
        &after,
    );
    let config_text = sandbox.read("home/.codex/config.toml");
    assert!(
        !config_text.contains("mcp_servers")
            && config_text.contains("# my Codex settings")
            && config_text.contains("[plugins.\"notes@market\"]"),
        "{config_text}"
    );
    sandbox.apply(
        &delete(&[find(&after, "antigravity", Kind::Hook, "Stop")], None),
        &after,
    );
    let named: Value =
        serde_json::from_str(&sandbox.read("home/.gemini/config/hooks.json")).unwrap();
    assert_eq!(
        named.as_object().unwrap().keys().collect::<Vec<_>>(),
        ["guard"]
    );

    // Several items of several tools are one plan, carried out as one.
    let chosen = [
        find(&after, "claude", Kind::Skill, "alpha"),
        find(&after, "codex", Kind::Skill, "changelog"),
        find(&after, "antigravity", Kind::Agent, "summariser"),
    ];
    let (plan, routed) = sandbox.plan(&delete(&chosen, None), &after).unwrap();
    assert_eq!((routed.planner.as_str(), routed.also.len()), ("claude", 2));
    assert_eq!(plan.summary, "Delete 3 items");
    sandbox.apply(&delete(&chosen, None), &after);
    assert!(!sandbox.home().join(".claude/skills/alpha").exists());
    assert!(!sandbox.app().join(".agents/skills/changelog").exists());
    assert!(
        !sandbox
            .home()
            .join(".gemini/config/agents/summariser.md")
            .exists()
    );
    // What a tool ships with is not removed here.
    let builtin = find(&after, "codex", Kind::Skill, "builtin-one");
    assert!(sandbox.plan(&delete(&[builtin], None), &after).is_err());
}

#[test]
fn a_session_of_another_tool_goes_to_the_trash_and_comes_back() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();

    // Codex: a session is its one file.
    let session = find(
        &inventory,
        "codex",
        Kind::Session,
        "add a test for the parser",
    );
    let rollout = PathBuf::from(&session.source.path);
    let (plan, routed) = sandbox.plan(&delete(&[session], None), &inventory).unwrap();
    assert_eq!(routed.planner, "codex");
    assert!(
        matches!(plan.ops.as_slice(), [FileOp::Trash { path }] if Path::new(path) == rollout),
        "{:?}",
        plan.ops
    );
    // The plan says what it leaves alone.
    assert!(
        plan.warnings
            .iter()
            .any(|warning| warning.contains("keeps a list of its sessions")),
        "{:?}",
        plan.warnings
    );
    let (_, receipt) = sandbox.run(&delete(&[session], None), &inventory);
    assert!(!rollout.exists());
    let after = sandbox.scan();
    assert!(after.entities.iter().all(|entity| entity.id != session.id));
    // It comes back from the trash, to where it was.
    let report = sandbox
        .executor()
        .restore(&sandbox.host(), &receipt.trash_id.expect("a copy was kept"))
        .unwrap();
    assert_eq!((report.restored.len(), report.skipped.len()), (1, 0));
    assert!(rollout.is_file());
    assert!(
        sandbox
            .scan()
            .entities
            .iter()
            .any(|entity| entity.id == session.id)
    );

    // One that was written to a moment ago may be open: it is left alone.
    let written = fs::metadata(&rollout)
        .unwrap()
        .modified()
        .unwrap()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let just_now = sandbox.host().with_now(written + 30_000);
    let open = transfer::plan(
        &Registry::builtin(),
        &just_now,
        &delete(&[session], None),
        &inventory.entities,
    )
    .unwrap_err();
    assert!(
        matches!(&open, PlanError::Blocked(reason) if reason.contains("may still be open in Codex")),
        "{open}"
    );

    // Antigravity: a conversation is a folder, the conversation file and its title.
    let conversation = find(&inventory, "antigravity", Kind::Session, "Run the linter");
    let form = sandbox.home().join(".gemini/antigravity-cli");
    let parts = [
        form.join("brain/conv-one"),
        form.join("conversations/conv-one.pb"),
        form.join("annotations/conv-one.pbtxt"),
    ];
    assert!(parts.iter().all(|part| part.exists()));
    let (plan, _) = sandbox.run(&delete(&[conversation], None), &inventory);
    assert_eq!(plan.ops.len(), 3, "{:?}", plan.ops);
    assert!(parts.iter().all(|part| !part.exists()));
    // What is not this conversation's stays.
    assert!(form.join("cache/last_conversations.json").is_file());
    assert!(
        sandbox
            .home()
            .join(".gemini/antigravity-ide/brain/conv-two")
            .is_dir()
    );
}

#[test]
fn a_projects_records_are_removed_for_one_tool_or_for_all() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();
    let app = project(&inventory, "app");
    let sessions_in = |inventory: &Inventory, provider: &str, project: &Entity| {
        inventory
            .entities
            .iter()
            .filter(|entity| {
                entity.kind == Kind::Session
                    && entity.provider == provider
                    && entity.project == project.project
            })
            .count()
    };
    let claude_before = sessions_in(&inventory, "claude", app);
    assert!(claude_before > 0);

    // For one tool: only what that tool keeps. The project is listed under
    // Claude, which found it first, and Claude's records are not touched.
    assert_eq!(app.provider, "claude");
    let (plan, routed) = sandbox
        .plan(&delete(&[app], Some("codex")), &inventory)
        .unwrap();
    assert_eq!(
        routed,
        Routed {
            planner: "codex".to_string(),
            also: Vec::new()
        }
    );
    assert_eq!(plan.summary, "Delete Codex's records of app");
    assert!(
        plan.ops.iter().all(|op| matches!(op, FileOp::Trash { .. })),
        "{:?}",
        plan.ops
    );
    sandbox.apply(&delete(&[app], Some("codex")), &inventory);
    let after = sandbox.scan();
    let app = project(&after, "app");
    assert_eq!(sessions_in(&after, "codex", app), 0);
    assert_eq!(sessions_in(&after, "claude", app), claude_before);
    assert_eq!(sessions_in(&after, "antigravity", app), 1);
    // The project's folder and what the tools keep in it are where they were.
    assert!(sandbox.app().join("AGENTS.md").is_file());
    assert!(
        sandbox
            .app()
            .join(".agents/skills/proj-shared/SKILL.md")
            .is_file()
    );
    // A tool that keeps nothing of it has nothing to remove.
    let nothing = sandbox
        .plan(&delete(&[app], Some("codex")), &after)
        .unwrap_err();
    assert!(matches!(nothing, PlanError::NothingToDo(_)), "{nothing}");

    // For all: each tool that keeps records removes its own, in one plan.
    let other = project(&after, "other");
    let (plan, routed) = sandbox.plan(&delete(&[other], None), &after).unwrap();
    assert_eq!(
        routed,
        Routed {
            planner: "codex".to_string(),
            also: vec!["antigravity".to_string()]
        }
    );
    assert_eq!(plan.summary, "Delete every tool's records of other");
    // Each tool's step, then what is true of all of them, said once and last.
    assert_eq!(plan.steps.len(), 3, "{:?}", plan.steps);
    assert!(plan.steps[0].contains("Codex keeps") && plan.steps[1].contains("Antigravity keeps"));
    assert!(plan.steps[2].ends_with("are not touched."));
    sandbox.apply(&delete(&[other], None), &after);
    let after = sandbox.scan();
    assert!(after.entities.iter().all(|entity| {
        !(entity.kind == Kind::Session && entity.attrs["cwd"].as_str() == Some("C:\\work\\other"))
    }));
    assert!(sandbox.root.join("projects").join("other").is_dir());
}

/// A settings file that can be read but not written out again in the masked
/// form (TOML has a number, `nan`, that the masking cannot carry) is shown as
/// a mask, never as it is.
#[test]
fn a_plan_that_cannot_be_shown_masked_is_not_shown_as_it_is() {
    let plan = ChangePlan {
        summary: "Add a server".to_string(),
        steps: Vec::new(),
        ops: vec![FileOp::Write {
            path: "C:/home/.codex/config.toml".to_string(),
            before_hash: None,
            after: "ratio = nan\n\n[mcp_servers.docs.env]\nDOCS_TOKEN = \"fixture-secret-value\"\n"
                .to_string(),
        }],
        warnings: Vec::new(),
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    };
    let shown = serde_json::to_string(&plan.redacted()).unwrap();
    assert!(!shown.contains("fixture-secret-value"), "{shown}");
    // What is applied is the plan itself, untouched.
    let FileOp::Write { after, .. } = &plan.ops[0] else {
        panic!("not a write");
    };
    assert!(after.contains("fixture-secret-value"));
}

/// A project only Codex and Antigravity have worked in can hold things for
/// Claude Code: they are listed, and one that is made there shows up.
#[test]
fn claude_codes_items_are_found_in_a_project_only_other_tools_named() {
    let sandbox = Sandbox::every_tool();
    let other = sandbox.root.join("projects").join("other");
    sandbox.skill(&other, ".claude/skills", "in-other");
    sandbox.put(
        &other,
        "CLAUDE.md",
        "# Other
",
    );
    let inventory = sandbox.scan();
    let project_other = project(&inventory, "other");
    assert_ne!(project_other.provider, "claude");

    let skill = find(&inventory, "claude", Kind::Skill, "in-other");
    assert_eq!(
        (skill.scope, &skill.project),
        (Scope::Project, &project_other.project)
    );
    assert!(inventory.entities.iter().any(|entity| {
        entity.provider == "claude"
            && entity.kind == Kind::Memory
            && entity.project == project_other.project
            && entity.source.path.ends_with("CLAUDE.md")
    }));
    // It hangs on the project in the map, like what the other tools keep there.
    assert!(
        inventory
            .edges
            .iter()
            .any(|edge| edge.from == project_other.id && edge.to == skill.id)
    );
    // Claude Code keeps no records of the project: looking into the folder does not make it one of its own.
    assert!(
        project_other.attrs["byTool"].get("claude").is_none(),
        "{}",
        project_other.attrs["byTool"]
    );
    // Nothing is listed twice, in a project Claude Code named itself or in one it did not.
    let mut ids: Vec<&str> = inventory
        .entities
        .iter()
        .map(|entity| entity.id.as_str())
        .collect();
    ids.sort_unstable();
    let all = ids.len();
    ids.dedup();
    assert_eq!(ids.len(), all);

    // A skill made for Claude Code there is found by the next scan.
    let change = Change::CreateSkill {
        scope: Scope::Project,
        project: project_other.project.clone(),
        slug: "made-here".to_string(),
        content: "---
name: made-here
description: d
---

Body.
"
        .to_string(),
        extra_files: Vec::new(),
        overwrite: false,
        provider: None,
    };
    sandbox.apply(&change, &inventory);
    let after = sandbox.scan();
    assert_eq!(
        find(&after, "claude", Kind::Skill, "made-here").project,
        project_other.project
    );
}

/// A place inside a project is spelled `.agents/skills` on every system. What
/// is listed and what is planned use the separators of the machine, so that a
/// path reads as one path and compares equal to itself.
#[test]
fn a_path_is_written_with_one_kind_of_slash() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();
    let mixed = |path: &str| {
        path.contains('/')
            && path.contains(std::path::MAIN_SEPARATOR)
            && std::path::MAIN_SEPARATOR != '/'
    };
    let listed: Vec<&str> = inventory
        .entities
        .iter()
        .map(|entity| entity.source.path.as_str())
        .filter(|path| mixed(path))
        .collect();
    assert!(listed.is_empty(), "{listed:?}");

    let app = project(&inventory, "app");
    let (plan, _) = sandbox
        .plan(
            &Change::CreateSkill {
                scope: Scope::Project,
                project: app.project.clone(),
                slug: "one-way".to_string(),
                content: "---
name: one-way
description: d
---

Body.
"
                .to_string(),
                extra_files: Vec::new(),
                overwrite: false,
                provider: Some("antigravity".to_string()),
            },
            &inventory,
        )
        .unwrap();
    let planned: Vec<String> = plan
        .steps
        .iter()
        .filter(|step| mixed(step))
        .cloned()
        .collect();
    assert!(planned.is_empty(), "{planned:?}");
}

#[test]
fn a_change_for_a_tool_that_is_not_known_is_refused() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();
    let alpha = find(&inventory, "claude", Kind::Skill, "alpha");
    for unknown in ["another-tool", "gemini"] {
        let refused = sandbox
            .plan(&copy_to(alpha, unknown, Scope::User), &inventory)
            .unwrap_err();
        assert!(
            matches!(&refused, PlanError::Unsupported(reason) if reason.contains(unknown)),
            "{refused}"
        );
    }
    // Without a tool named, a new item is Claude's, as it was before there were others.
    let (_, routed) = sandbox
        .plan(
            &Change::CreateSkill {
                scope: Scope::User,
                project: None,
                slug: "fresh".into(),
                content: "---\nname: fresh\ndescription: New\n---\n".into(),
                extra_files: Vec::new(),
                overwrite: false,
                provider: None,
            },
            &inventory,
        )
        .unwrap();
    assert_eq!(routed.planner, "claude");
}

#[test]
fn antigravity_workspace_without_sessions_can_be_deleted() {
    let sandbox = Sandbox::every_tool();
    let gemini = sandbox.home().join(".gemini");
    sandbox.put(
        &gemini,
        "config/projects/vanished.json",
        &serde_json::json!({ "name": "C:\\work\\vanished" }).to_string(),
    );
    sandbox.put(
        &gemini,
        "antigravity-cli/history.jsonl",
        "{\"workspace\":\"C:\\\\work\\\\vanished\",\"prompt\":\"hi\"}\n{\"workspace\":\"C:\\\\work\\\\keep\",\"prompt\":\"yo\"}\n",
    );
    sandbox.put(
        &gemini,
        "antigravity-cli/cache/last_conversations.json",
        &serde_json::json!({
            "C:\\work\\vanished": "conv-vanished",
            "C:\\work\\keep": "conv-keep"
        })
        .to_string(),
    );

    let inventory = sandbox.scan();
    let vanished = project(&inventory, "vanished");
    assert_eq!(
        vanished.attrs["byTool"]["antigravity"]["sessions"].as_u64(),
        Some(0)
    );

    let (plan, routed) = sandbox
        .plan(&delete(&[vanished], Some("antigravity")), &inventory)
        .unwrap();
    assert_eq!(routed.planner, "antigravity");
    assert_eq!(plan.summary, "Delete Antigravity's records of vanished");
    assert!(plan.steps[0].contains("workspace records Antigravity keeps"));

    sandbox.apply(&delete(&[vanished], Some("antigravity")), &inventory);

    assert!(!gemini.join("config/projects/vanished.json").exists());
    let history = fs::read_to_string(gemini.join("antigravity-cli/history.jsonl")).unwrap();
    assert!(!history.contains("vanished"), "{history}");
    assert!(history.contains("keep"), "{history}");
    let last =
        fs::read_to_string(gemini.join("antigravity-cli/cache/last_conversations.json")).unwrap();
    assert!(!last.contains("vanished"), "{last}");
    assert!(last.contains("keep"), "{last}");

    let after = sandbox.scan();
    let still_there: Vec<_> = after
        .entities
        .iter()
        .filter(|entity| entity.kind == Kind::Project && entity.name == "vanished")
        .collect();
    assert!(
        still_there.is_empty(),
        "deleted workspace should not reappear after rescan: {still_there:#?}"
    );
}

#[test]
fn a_session_is_named_by_the_title_its_tool_gave_it() {
    let sandbox = Sandbox::every_tool();
    let home = sandbox.home();
    // Antigravity keeps the title in a text-format protobuf, with non-ASCII
    // text written as octal bytes: "Café" is `Caf\303\251`.
    sandbox.put(
        &home,
        ".gemini/antigravity-cli/annotations/conv-one.pbtxt",
        "last_user_view_time:{seconds:1771499602 nanos:376000000} title:\"Caf\\303\\251 \\\"linter\\\" pass\"",
    );
    // Codex appends a line each time a thread is named: the last one counts.
    sandbox.put(
        &home,
        ".codex/session_index.jsonl",
        concat!(
            "{\"id\":\"codex-session-one\",\"thread_name\":\"Parser tests\",\"updated_at\":\"2026-11-12T09:01:00Z\"}\n",
            "{\"id\":\"codex-session-one\",\"thread_name\":\"Parser test coverage\",\"updated_at\":\"2026-11-12T09:02:00Z\"}\n",
            "not json\n",
            "{\"id\":\"codex-session-two\",\"thread_name\":\"\",\"updated_at\":\"2026-11-13T09:01:00Z\"}\n",
        ),
    );

    let inventory = sandbox.scan();

    find(
        &inventory,
        "antigravity",
        Kind::Session,
        "Café \"linter\" pass",
    );
    find(&inventory, "codex", Kind::Session, "Parser test coverage");
    // No title of their own: the first thing typed names them, as before.
    find(&inventory, "antigravity", Kind::Session, "build it");
    find(&inventory, "codex", Kind::Session, "tidy the build script");
}

#[test]
fn a_conversation_antigravity_started_by_itself_is_named_as_such() {
    let sandbox = Sandbox::every_tool();
    let home = sandbox.home();
    // A conversation that starts with Antigravity's own message: nobody typed in it.
    let lines = [
        json!({ "step_index": 0, "source": "SYSTEM", "type": "SYSTEM_MESSAGE", "status": "DONE", "created_at": "2026-11-12T11:00:00Z", "content": "Check the build." }).to_string(),
        json!({ "step_index": 1, "source": "MODEL", "type": "PLANNER_RESPONSE", "status": "DONE", "created_at": "2026-11-12T11:00:01Z", "content": "The build passes." }).to_string(),
    ];
    sandbox.put(
        &home,
        ".gemini/antigravity-cli/brain/conv-background/.system_generated/logs/transcript.jsonl",
        &(lines.join("\n") + "\n"),
    );
    sandbox.put(
        &home,
        ".gemini/antigravity-cli/cache/conversation_metadata.json",
        &json!({ "conversations": {
            "conv-background": { "is_internal": true, "last_modified_time": "2026-11-12T11:00:01Z" },
            "conv-one": { "is_internal": false, "summary": { "Title": "Run the linter" } }
        } })
        .to_string(),
    );

    let inventory = sandbox.scan();

    let background = find(
        &inventory,
        "antigravity",
        Kind::Session,
        "Background conversation",
    );
    assert!(
        background
            .description
            .as_deref()
            .is_some_and(|note| note.contains("Antigravity started it")),
        "{:?}",
        background.description
    );
    let linter = find(&inventory, "antigravity", Kind::Session, "Run the linter");
    assert_eq!(linter.description, None);
}

#[test]
fn a_session_is_resumed_by_its_own_tool_in_its_folder() {
    let sandbox = Sandbox::every_tool();
    let inventory = sandbox.scan();
    let host = sandbox.host();
    let registry = Registry::builtin();
    let resume = |entity: &Entity| {
        registry
            .get(&entity.provider)
            .unwrap()
            .resume(&host, entity)
    };
    let app = sandbox.app().to_string_lossy().into_owned();

    let claude = resume(find(
        &inventory,
        "claude",
        Kind::Session,
        "Fix the login bug",
    ))
    .unwrap();
    assert_eq!(claude.tool, "Claude Code");
    assert_eq!(claude.program, "claude");
    assert_eq!(claude.args[0], "--resume");
    assert_eq!(claude.cwd, app);
    assert_eq!(
        claude.display(),
        format!("claude --resume {}", claude.args[1])
    );

    let codex = resume(find(
        &inventory,
        "codex",
        Kind::Session,
        "add a test for the parser",
    ))
    .unwrap();
    assert_eq!(
        (
            codex.tool.as_str(),
            codex.program.as_str(),
            codex.args.clone()
        ),
        (
            "Codex",
            "codex",
            vec!["resume", "codex-session-one", "-C", "."]
                .into_iter()
                .map(String::from)
                .collect::<Vec<_>>()
        )
    );
    assert_eq!(codex.cwd, app);

    let agy = resume(find(
        &inventory,
        "antigravity",
        Kind::Session,
        "Run the linter",
    ))
    .unwrap();
    assert_eq!(
        (agy.tool.as_str(), agy.program.as_str(), agy.args.clone()),
        (
            "Antigravity CLI",
            "agy",
            vec!["--conversation".to_string(), "conv-one".to_string()]
        )
    );
    assert_eq!(agy.cwd, app);

    // The scan says what each one is resumed with, for the screens to offer it.
    let codex_session = find(
        &inventory,
        "codex",
        Kind::Session,
        "add a test for the parser",
    );
    assert_eq!(
        codex_session.attrs["resumeCommand"],
        "codex resume codex-session-one -C ."
    );
    let agy_session = find(&inventory, "antigravity", Kind::Session, "Run the linter");
    assert_eq!(
        agy_session.attrs["resumeCommand"],
        "agy --conversation conv-one"
    );
}

#[test]
fn a_session_that_cannot_be_resumed_says_why() {
    let sandbox = Sandbox::every_tool();
    let home = sandbox.home();
    // A conversation of the Antigravity editor: agy does not resume those.
    sandbox.put(
        &home,
        ".gemini/antigravity-ide/brain/conv-editor/.system_generated/logs/transcript.jsonl",
        &(json!({ "step_index": 0, "source": "USER_EXPLICIT", "type": "USER_INPUT", "status": "DONE", "created_at": "2026-11-12T11:00:00Z", "content": "tidy the editor" }).to_string() + "\n"),
    );
    let inventory = sandbox.scan();
    let host = sandbox.host();
    let registry = Registry::builtin();
    let why = |entity: &Entity| {
        registry
            .get(&entity.provider)
            .unwrap()
            .resume(&host, entity)
            .unwrap_err()
            .to_string()
    };

    let editor = inventory
        .entities
        .iter()
        .find(|entity| entity.kind == Kind::Session && entity.attrs["sessionId"] == "conv-editor")
        .unwrap();
    assert!(why(editor).contains("Antigravity IDE"), "{}", why(editor));
    assert_eq!(editor.attrs.get("resumeCommand"), None);

    // Claude Code finds a session only from its folder: one that is gone cannot be resumed.
    let mut moved = find(&inventory, "claude", Kind::Session, "Fix the login bug").clone();
    moved.attrs["cwd"] = json!("C:\\work\\deleted");
    assert!(why(&moved).contains("C:\\work\\deleted"), "{}", why(&moved));

    // Other tools find it from anywhere: the home folder will do.
    let mut codex = find(
        &inventory,
        "codex",
        Kind::Session,
        "add a test for the parser",
    )
    .clone();
    codex.attrs["cwd"] = json!("C:\\work\\deleted");
    let resumed = registry
        .get("codex")
        .unwrap()
        .resume(&host, &codex)
        .unwrap();
    assert_eq!(resumed.cwd, sandbox.home().to_string_lossy());
    // Not its own folder: Codex is left to ask which folder to use.
    assert_eq!(resumed.args, vec!["resume", "codex-session-one"]);

    // An id that would be more than a word on a command line is refused.
    let mut odd = codex.clone();
    odd.attrs["sessionId"] = json!("x & calc");
    assert!(why(&odd).contains("no id"), "{}", why(&odd));

    // Only sessions are resumed.
    let skill = inventory
        .entities
        .iter()
        .find(|entity| entity.kind == Kind::Skill)
        .unwrap();
    assert!(why(skill).contains("Only a session"), "{}", why(skill));
}

#[test]
fn a_conversation_of_antigravity_is_placed_where_antigravity_recorded_it() {
    let sandbox = Sandbox::every_tool();
    let home = sandbox.home();
    // Two conversations that ran no command: nothing in them says where they were.
    for id in ["conv-noted", "conv-typed"] {
        sandbox.put(
            &home,
            &format!(".gemini/antigravity-cli/brain/{id}/.system_generated/logs/transcript.jsonl"),
            &(json!({ "step_index": 0, "source": "USER_EXPLICIT", "type": "USER_INPUT", "status": "DONE", "created_at": "2026-11-12T11:00:00Z", "content": format!("prompt of {id}") }).to_string() + "\n"),
        );
    }
    // One is in the metadata, as a file address; the other in what was typed.
    sandbox.put(
        &home,
        ".gemini/antigravity-cli/cache/conversation_metadata.json",
        &json!({ "conversations": {
            "conv-noted": { "is_internal": false, "summary": { "WorkspaceURIs": ["file:///C:/work/app"] } },
            // A conversation whose transcript is gone: it places nothing and makes no project.
            "conv-gone": { "is_internal": false, "summary": { "WorkspaceURIs": ["file:///C:/work/forgotten"] } }
        } })
        .to_string(),
    );
    sandbox.put(
        &home,
        ".gemini/antigravity-cli/history.jsonl",
        &[
            json!({ "display": "/model", "timestamp": 1, "workspace": "C:\\work\\app", "type": "slash_command" }).to_string(),
            json!({ "display": "go", "timestamp": 2, "workspace": "C:\\work\\other", "conversationId": "conv-typed" }).to_string(),
        ]
        .join("\n"),
    );

    let inventory = sandbox.scan();

    let noted = find(
        &inventory,
        "antigravity",
        Kind::Session,
        "prompt of conv-noted",
    );
    assert_eq!(noted.attrs["cwd"], "C:\\work\\app");
    assert!(noted.project.is_some());
    let typed = find(
        &inventory,
        "antigravity",
        Kind::Session,
        "prompt of conv-typed",
    );
    assert_eq!(typed.attrs["cwd"], "C:\\work\\other");
    assert!(typed.project.is_some());
    assert_ne!(noted.project, typed.project);
    // Once agy's own records of a folder are deleted, it is not listed again because of
    // what its metadata says about a conversation that has no transcript.
    assert!(
        !inventory
            .entities
            .iter()
            .any(|entity| entity.kind == Kind::Project
                && entity.attrs["path"].as_str() == Some("C:\\work\\forgotten")),
        "a folder only the metadata names was listed as a project"
    );
}

#[test]
fn a_conversation_agy_has_open_is_open_now_and_is_not_resumed_twice() {
    let sandbox = Sandbox::every_tool();
    let presence = sandbox
        .home()
        .join(".gemini/antigravity-cli/presence/conv-one.lock");
    fs::create_dir_all(presence.parent().unwrap()).unwrap();
    fs::write(&presence, "").unwrap();
    let open_now = |inventory: &Inventory| {
        find(inventory, "antigravity", Kind::Session, "Run the linter")
            .attrs
            .get("openNow")
            .cloned()
    };

    // The lock file alone says nothing: agy leaves it behind when it ends.
    assert_eq!(open_now(&sandbox.scan()), None);

    // While agy has the conversation open, it holds the lock.
    let agy = fs::OpenOptions::new().write(true).open(&presence).unwrap();
    agy.lock().unwrap();
    let inventory = sandbox.scan();
    assert_eq!(open_now(&inventory), Some(json!(true)));
    // It can be resumed, but not while it is open.
    let open = find(&inventory, "antigravity", Kind::Session, "Run the linter");
    assert!(open.attrs["resumeCommand"].is_string());
    let refused = agentropy_core::resume::not_open(open)
        .unwrap_err()
        .to_string();
    assert!(refused.contains("open now"), "{refused}");
    // Nor deleted: agy would write it again. The plan asks agy's lock itself, not the scan.
    let mut thought_closed = open.clone();
    thought_closed.attrs["openNow"] = json!(false);
    match sandbox.plan(&delete(&[&thought_closed], None), &inventory) {
        Err(PlanError::Blocked(why)) => assert!(why.contains("open now"), "{why}"),
        other => panic!("an open conversation was not refused: {other:?}"),
    }
    let project = inventory
        .entities
        .iter()
        .find(|entity| entity.kind == Kind::Project && entity.project == open.project)
        .unwrap();
    assert!(matches!(
        sandbox.plan(&delete(&[project], Some("antigravity")), &inventory),
        Err(PlanError::Blocked(_))
    ));
    let other = find(&sandbox.scan(), "antigravity", Kind::Session, "build it").clone();
    assert_eq!(other.attrs.get("openNow"), None);

    drop(agy);
    let inventory = sandbox.scan();
    assert_eq!(open_now(&inventory), None);
    let closed = find(&inventory, "antigravity", Kind::Session, "Run the linter");
    assert!(agentropy_core::resume::not_open(closed).is_ok());
    assert!(sandbox.plan(&delete(&[closed], None), &inventory).is_ok());
}

#[test]
fn a_thread_codex_has_open_is_open_now_and_is_left_alone() {
    let sandbox = Sandbox::every_tool();
    let lock = sandbox
        .home()
        .join(".codex/thread-writer-locks/codex-session-one.lock");
    fs::create_dir_all(lock.parent().unwrap()).unwrap();
    fs::write(&lock, "").unwrap();
    let session = |inventory: &Inventory| {
        find(
            inventory,
            "codex",
            Kind::Session,
            "add a test for the parser",
        )
        .clone()
    };

    // The file alone says nothing: Codex leaves it behind when it ends.
    assert_eq!(session(&sandbox.scan()).attrs.get("openNow"), None);

    let codex = fs::OpenOptions::new().write(true).open(&lock).unwrap();
    codex.lock().unwrap();
    let inventory = sandbox.scan();
    let open = session(&inventory);
    assert_eq!(open.attrs.get("openNow"), Some(&json!(true)));
    assert!(agentropy_core::resume::not_open(&open).is_err());
    assert!(matches!(
        sandbox.plan(&delete(&[&open], None), &inventory),
        Err(PlanError::Blocked(_))
    ));
    // Another thread of Codex is not open because this one is.
    let other = find(&inventory, "codex", Kind::Session, "tidy the build script");
    assert_eq!(other.attrs.get("openNow"), None);

    drop(codex);
    let inventory = sandbox.scan();
    let closed = session(&inventory);
    assert_eq!(closed.attrs.get("openNow"), None);
    assert!(sandbox.plan(&delete(&[&closed], None), &inventory).is_ok());
}
