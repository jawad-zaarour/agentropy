//! Plugins, end to end, against a throwaway copy of the fixture home: what
//! Claude Code offers, what one brings, installing and uninstalling.
//!
//! Claude Code's own command does the listing and the installing. Here a
//! stand-in plays it, answering the way the real one does (the answers below
//! were taken from Claude Code 2.1.330), so the tests can check what
//! agentropy adds around it: the search, the plan, and the refusals.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use agentropy_core::catalog::{Reach, plugin_detail, search_plugins};
use agentropy_core::providers::claude::ClaudeProvider;
use agentropy_core::safety::{Change, Executor, FileOp, PlanError, SafetyError, Trash};
use agentropy_core::{
    CatalogItem, CatalogKind, CatalogSource, CommandOutput, Entity, Host, Inventory, Kind, Os,
    Provider, Registry, ScanRequest, Scope, scan_all,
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

/// What `claude plugin list --json --available` prints.
const AVAILABLE: &str = r#"{
  "installed": [],
  "available": [
    {"pluginId": "superpowers@anthropic-plugin-directory", "name": "superpowers",
     "description": "Core skills library for Claude Code: TDD, debugging, collaboration patterns",
     "marketplaceName": "anthropic-plugin-directory", "version": "7.0.2", "installCount": 90000,
     "source": {"source": "url", "url": "https://github.com/obra/superpowers.git", "sha": "22f0b463e7a5e579904dd6211a520321035526f7"}},
    {"pluginId": "frontend-design@anthropic-plugin-directory", "name": "frontend-design",
     "description": "Frontend design skill for UI/UX implementation",
     "marketplaceName": "anthropic-plugin-directory", "version": "1.1.1", "installCount": 50000,
     "source": {"source": "git-subdir", "url": "https://github.com/anthropics/claude-plugins-official", "path": "plugins/frontend-design", "sha": "65adb96f26deb662f6a993f74347d0ccd1a61a52"}},
    {"pluginId": "code-review-anthropics@anthropic-plugin-directory", "name": "code-review-anthropics",
     "description": "Reviews a pull request with several agents and scores what they find",
     "marketplaceName": "anthropic-plugin-directory", "installCount": 30000,
     "source": {"source": "git-subdir", "url": "https://github.com/anthropics/claude-plugins-official", "path": "plugins/code-review", "sha": "65adb96f26deb662f6a993f74347d0ccd1a61a52"}},
    {"pluginId": "github@anthropic-plugin-directory", "name": "github",
     "description": "Official GitHub MCP server for repository management",
     "marketplaceName": "anthropic-plugin-directory",
     "source": {"source": "git-subdir", "url": "https://github.com/anthropics/claude-plugins-official", "path": "external_plugins/github", "sha": "a2e251d9b97b909bf728b3e84fc8d17e6aba0063"}},
    {"pluginId": "demo@mkt", "name": "demo", "description": "A demo plugin", "marketplaceName": "mkt",
     "source": "./plugins/demo"},
    {"pluginId": "kubernetes-operator@team-tools", "name": "kubernetes-operator",
     "description": "Writes and reviews Kubernetes operators", "marketplaceName": "team-tools",
     "source": {"source": "url", "url": "https://gitlab.example.com/team/k8s.git"}}
  ]
}"#;

#[derive(Clone, Copy, PartialEq)]
enum Cli {
    Works,
    /// An older Claude Code: it does not know `--available`.
    TooOld,
    /// The install is refused, the way an unknown plugin is.
    RefusesInstall,
}

/// One run of the stand-in: its arguments, and the folder it was started in.
type Call = (Vec<String>, Option<PathBuf>);

struct Sandbox {
    root: PathBuf,
    calls: Arc<Mutex<Vec<Call>>>,
}

impl Sandbox {
    fn new() -> Sandbox {
        let root = std::env::temp_dir().join(format!(
            "agentropy-plugin-test-{}-{}",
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

    fn host_with(&self, cli: Cli) -> Host {
        let calls = Arc::clone(&self.calls);
        Host::fixture(self.root.join("home"), Os::Windows)
            .with_project("C:\\work\\app", self.root.join("projects").join("app"))
            .with_data_dir(self.root.join("data"))
            .with_commands(move |program, args, cwd| {
                assert_eq!(program, "claude");
                calls
                    .lock()
                    .unwrap()
                    .push((args.to_vec(), cwd.map(Path::to_path_buf)));
                Ok(fake_claude(cli, args))
            })
    }

    fn host(&self) -> Host {
        self.host_with(Cli::Works)
    }

    fn scan(&self, host: &Host) -> Inventory {
        scan_all(&Registry::builtin(), host, &ScanRequest::default())
    }

    fn executor(&self) -> Executor {
        let executor = Executor::new(Trash::new(&self.root.join("data")));
        executor.set_read_only(false);
        executor
    }

    fn calls(&self) -> Vec<Call> {
        self.calls.lock().unwrap().clone()
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn said(success: bool, stdout: &str, stderr: &str) -> CommandOutput {
    CommandOutput {
        success,
        code: Some(if success { 0 } else { 1 }),
        stdout: stdout.to_string(),
        stderr: stderr.to_string(),
    }
}

fn fake_claude(cli: Cli, args: &[String]) -> CommandOutput {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["plugin", "list", "--json", "--available"] if cli == Cli::TooOld => {
            said(false, "", "error: unknown option '--available'")
        }
        ["plugin", "list", "--json", "--available"] => said(true, AVAILABLE, ""),
        ["plugin", "install", id, "--scope", _] if cli == Cli::RefusesInstall => said(
            false,
            "",
            &format!("✘ Failed to install plugin \"{id}\": Plugin not found in marketplace."),
        ),
        ["plugin", "install", id, "--scope", scope] => said(
            true,
            &format!("✔ Successfully installed plugin: {id} (scope: {scope})"),
            "",
        ),
        ["plugin", "uninstall", id, "--scope", scope, "--keep-data"] => said(
            true,
            &format!("✔ Successfully uninstalled plugin: {id} (scope: {scope})"),
            "",
        ),
        other => said(false, "", &format!("unexpected arguments: {other:?}")),
    }
}

fn names(items: &[CatalogItem]) -> Vec<&str> {
    items.iter().map(|item| item.name.as_str()).collect()
}

fn install(id: &str, scope: Scope, project: Option<String>) -> Change {
    Change::InstallPlugin {
        provider: "claude".into(),
        plugin_id: id.into(),
        scope,
        project,
    }
}

fn plugin<'a>(inventory: &'a Inventory, id: &str) -> &'a Entity {
    inventory
        .entities
        .iter()
        .find(|entity| entity.kind == Kind::Plugin && entity.attrs["pluginId"] == id)
        .unwrap_or_else(|| panic!("no plugin {id}"))
}

fn project_key_of(inventory: &Inventory, name: &str) -> String {
    inventory
        .entities
        .iter()
        .find(|entity| entity.kind == Kind::Project && entity.name == name)
        .and_then(|entity| entity.project.clone())
        .unwrap_or_else(|| panic!("no project {name}"))
}

/// The plugins a search offers are the ones Claude Code lists, ranked by the
/// same engine as every other search.
#[test]
fn plugins_are_listed_by_claude_code_and_searched_here() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let registry = Registry::builtin();
    let find = |query: &str| search_plugins(&registry, &host, query, Reach::Everything);

    // Nothing typed: the first of the list, the most installed in front.
    let popular = find("");
    assert!(popular.online_error.is_none());
    assert!(popular.complete);
    assert_eq!(
        names(&popular.items)[..3],
        ["superpowers", "frontend-design", "code-review-anthropics"]
    );
    let first = &popular.items[0];
    assert_eq!(first.kind, CatalogKind::Plugin);
    assert_eq!(first.source, CatalogSource::Marketplace);
    assert_eq!(first.provider, "claude");
    assert_eq!(
        first.id,
        "plugin:claude:superpowers@anthropic-plugin-directory"
    );
    assert_eq!(first.author, "anthropic-plugin-directory");
    assert_eq!(first.installs, Some(90000));

    // Typed, as far as it has been typed, with a slip, in any order.
    assert_eq!(names(&find("super").items), ["superpowers"]);
    assert_eq!(names(&find("fron des").items), ["frontend-design"]);
    assert_eq!(names(&find("design frontend").items), ["frontend-design"]);
    assert_eq!(names(&find("kubernets").items), ["kubernetes-operator"]);
    assert_eq!(names(&find("codereview").items), ["code-review-anthropics"]);
    // By its marketplace, and by what it says about itself.
    assert_eq!(names(&find("team-tools").items), ["kubernetes-operator"]);
    assert!(names(&find("github").items).starts_with(&["github"]));
    assert!(find("no-such-thing-zzz").items.is_empty());

    // Claude Code was asked for its list, and for nothing else.
    assert!(
        sandbox.calls().iter().all(|(args, cwd)| args
            == &["plugin", "list", "--json", "--available"]
            && cwd.is_none())
    );
}

#[test]
fn a_search_while_typing_asks_claude_code_for_nothing() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    // A fixture keeps nothing in memory, so nothing is at hand: the answer
    // says it is not the whole answer, and no command was run for it.
    let quick = search_plugins(&Registry::builtin(), &host, "super", Reach::AtHand);
    assert!(quick.items.is_empty());
    assert!(!quick.complete);
    assert!(quick.online_error.is_none());
    assert!(sandbox.calls().is_empty());
}

#[test]
fn a_claude_code_that_cannot_list_plugins_says_why() {
    let sandbox = Sandbox::new();
    let registry = Registry::builtin();

    let old = search_plugins(
        &registry,
        &sandbox.host_with(Cli::TooOld),
        "",
        Reach::Everything,
    );
    assert!(old.items.is_empty());
    assert!(old.online_error.unwrap().contains("Update Claude Code"));

    // No command-line tool at all.
    let bare = Host::fixture(sandbox.root.join("home"), Os::Windows);
    let none = search_plugins(&registry, &bare, "super", Reach::Everything);
    assert!(none.items.is_empty());
    assert!(none.online_error.unwrap().contains("was not found"));
}

/// Before a plugin is installed, its files are looked at for what runs on
/// the machine: hooks and servers.
#[test]
fn what_a_plugin_brings_is_read_from_its_files() {
    let sandbox = Sandbox::new();
    const BASE: &str = "https://raw.githubusercontent.com/anthropics/claude-plugins-official/65adb96f26deb662f6a993f74347d0ccd1a61a52/plugins/frontend-design/";
    let host = sandbox.host().with_http(|url| match url.strip_prefix(BASE) {
        Some("README.md") => Ok("# Frontend design\n\nA skill for interfaces.\n".to_string()),
        Some(".claude-plugin/plugin.json") => Ok(r#"{"name": "frontend-design", "version": "1.1.1",
            "author": {"name": "Anthropic"}, "homepage": "https://example.com/docs?token=abc", "license": "MIT"}"#
            .to_string()),
        Some("hooks/hooks.json") => Ok(r#"{"hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [
            {"type": "command", "command": "${CLAUDE_PLUGIN_ROOT}/hooks/check.sh"}]}]}}"#
            .to_string()),
        Some(".mcp.json") => Ok(r#"{"mcpServers": {"figma": {"command": "npx", "args": ["-y", "figma-mcp", "--token", "secret-token-123456"]}}}"#.to_string()),
        _ => Err(format!("404: {url}")),
    });
    let registry = Registry::builtin();
    let found = search_plugins(&registry, &host, "frontend-design", Reach::Everything);
    let item = &found.items[0];
    assert_eq!(
        item.source_url.as_deref(),
        Some(
            "https://github.com/anthropics/claude-plugins-official/tree/65adb96f26deb662f6a993f74347d0ccd1a61a52/plugins/frontend-design"
        )
    );

    let detail = plugin_detail(&registry, &host, item).unwrap();
    assert!(detail.content.unwrap().contains("# Frontend design"));
    let plugin = detail.plugin.unwrap();
    assert_eq!(
        plugin.plugin_id,
        "frontend-design@anthropic-plugin-directory"
    );
    assert_eq!(plugin.marketplace, "anthropic-plugin-directory");
    assert_eq!(plugin.version.as_deref(), Some("1.1.1"));
    assert_eq!(
        plugin.commit.as_deref(),
        Some("65adb96f26deb662f6a993f74347d0ccd1a61a52")
    );
    assert_eq!(plugin.author.as_deref(), Some("Anthropic"));
    assert_eq!(plugin.license.as_deref(), Some("MIT"));
    assert!(plugin.inspected);
    assert_eq!(
        plugin.hooks,
        ["PreToolUse [Bash]: ${CLAUDE_PLUGIN_ROOT}/hooks/check.sh"]
    );
    assert_eq!(plugin.mcp_servers.len(), 1);
    assert!(plugin.mcp_servers[0].starts_with("figma: npx -y figma-mcp"));
    // What looks like a secret is not shown, here as anywhere else.
    assert!(!plugin.mcp_servers[0].contains("secret-token-123456"));
    assert!(!plugin.homepage.unwrap().contains("abc"));

    // A plugin whose files are not on GitHub: nothing is fetched, and it says so.
    let elsewhere = search_plugins(&registry, &host, "kubernetes", Reach::Everything);
    let detail = plugin_detail(&registry, &host, &elsewhere.items[0]).unwrap();
    let plugin = detail.plugin.unwrap();
    assert!(!plugin.inspected);
    assert!(plugin.hooks.is_empty() && plugin.mcp_servers.is_empty());
    assert!(
        plugin.notes[0].contains("could not be looked at"),
        "{:?}",
        plugin.notes
    );
    assert_eq!(detail.content, None);

    // A plugin on GitHub that cannot be reached right now is not called harmless.
    let offline = sandbox
        .host()
        .with_http(|url| Err(format!("offline: {url}")));
    let detail = plugin_detail(&registry, &offline, item).unwrap();
    let plugin = detail.plugin.unwrap();
    assert!(!plugin.inspected);
    assert!(
        plugin.notes[0].contains("could not be read"),
        "{:?}",
        plugin.notes
    );

    // An entry from another tool is not handed to this one.
    let mut foreign = item.clone();
    foreign.provider = "another-tool".into();
    assert!(
        plugin_detail(&registry, &host, &foreign)
            .unwrap_err()
            .contains("another-tool")
    );
}

/// Installing is Claude Code's own command, in the place the user chose.
#[test]
fn installing_a_plugin_is_left_to_claude_code() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let inventory = sandbox.scan(&host);
    let app = project_key_of(&inventory, "app");
    let app_folder = sandbox.root.join("projects").join("app");
    let plan = |change: &Change| ClaudeProvider.plan(&host, change, &inventory.entities);

    let global = plan(&install(
        "superpowers@anthropic-plugin-directory",
        Scope::User,
        None,
    ))
    .unwrap();
    assert_eq!(global.summary, "Install plugin superpowers");
    let [FileOp::RunTool { program, args, cwd }] = global.ops.as_slice() else {
        panic!("one command and nothing else: {:?}", global.ops);
    };
    assert_eq!(program, "claude");
    assert_eq!(
        args,
        &[
            "plugin",
            "install",
            "superpowers@anthropic-plugin-directory",
            "--scope",
            "user"
        ]
    );
    assert_eq!(*cwd, None);
    // No `--yes`: a command a marketplace declares is never accepted on the user's behalf.
    assert!(!args.iter().any(|arg| arg == "-y" || arg == "--yes"));
    assert!(global.warnings[0].contains("Plugins can run code on your computer"));
    assert!(
        global
            .steps
            .iter()
            .any(|step| step.contains("for every project"))
    );

    for (scope, word) in [(Scope::Project, "project"), (Scope::ProjectLocal, "local")] {
        let plan = plan(&install(
            "github@anthropic-plugin-directory",
            scope,
            Some(app.clone()),
        ))
        .unwrap();
        let [FileOp::RunTool { args, cwd, .. }] = plan.ops.as_slice() else {
            panic!("{:?}", plan.ops);
        };
        assert_eq!(args[3..], ["--scope", word]);
        // Claude Code installs "for the project you are in": it is started in that folder.
        assert_eq!(cwd.as_deref().map(Path::new), Some(app_folder.as_path()));
    }

    // Planning runs nothing.
    assert!(sandbox.calls().is_empty());

    let executor = sandbox.executor();
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);
    let receipt = executor.apply(&host, "claude", &global, &owned).unwrap();
    assert!(
        receipt
            .tool_output
            .contains("Successfully installed plugin")
    );
    assert_eq!(receipt.trash_id, None);
    assert_eq!(sandbox.calls().len(), 1);

    // A refusal by Claude Code is passed on in its own words.
    let refusing = sandbox.host_with(Cli::RefusesInstall);
    let outcome = executor.apply(&refusing, "claude", &global, &owned);
    match outcome {
        Err(SafetyError::Tool(reason)) => {
            assert!(reason.contains("not found in marketplace"), "{reason}")
        }
        other => panic!("expected the tool's refusal, got {other:?}"),
    }
}

#[test]
fn a_plugin_install_that_cannot_be_right_is_refused_before_anything_runs() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let inventory = sandbox.scan(&host);
    let app = project_key_of(&inventory, "app");
    let plan = |change: &Change| ClaudeProvider.plan(&host, change, &inventory.entities);

    // An id is two plain names: nothing that a command line could read as an option.
    for id in [
        "superpowers",
        "--yes@mkt",
        "name@--scope",
        "a b@mkt",
        "a@b@c",
        "x;calc@mkt",
        "",
    ] {
        match plan(&install(id, Scope::User, None)) {
            Err(PlanError::Blocked(reason)) => {
                assert!(reason.contains("name@marketplace"), "{id}: {reason}")
            }
            other => panic!("{id:?} should be refused, got {other:?}"),
        }
    }
    // A project install needs its project, and the project its folder.
    assert!(matches!(
        plan(&install(
            "superpowers@anthropic-plugin-directory",
            Scope::Project,
            None
        )),
        Err(PlanError::Blocked(_))
    ));
    assert!(matches!(
        plan(&install(
            "superpowers@anthropic-plugin-directory",
            Scope::Project,
            Some("no-such-project".into())
        )),
        Err(PlanError::Blocked(_))
    ));
    // What is installed there already is not installed again.
    match plan(&install("demo@mkt", Scope::User, None)) {
        Err(PlanError::NothingToDo(reason)) => {
            assert!(reason.contains("already installed"), "{reason}")
        }
        other => panic!("expected nothing to do, got {other:?}"),
    }
    // The same plugin for a project is another install.
    assert!(plan(&install("demo@mkt", Scope::Project, Some(app))).is_ok());
    // A plugin goes to Global or to a project, not into another plugin.
    assert!(matches!(
        plan(&install(
            "superpowers@anthropic-plugin-directory",
            Scope::Plugin,
            None
        )),
        Err(PlanError::Unsupported(_))
    ));
    // Without Claude Code's command there is nothing to ask.
    let bare = Host::fixture(sandbox.root.join("home"), Os::Windows);
    match ClaudeProvider.plan(
        &bare,
        &install("superpowers@anthropic-plugin-directory", Scope::User, None),
        &inventory.entities,
    ) {
        Err(PlanError::Blocked(reason)) => assert!(reason.contains("was not found"), "{reason}"),
        other => panic!("expected a refusal, got {other:?}"),
    }
    assert!(sandbox.calls().is_empty());
}

/// Deleting a plugin is uninstalling it, again by Claude Code's own command.
#[test]
fn uninstalling_a_plugin_is_left_to_claude_code() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let inventory = sandbox.scan(&host);
    let demo = plugin(&inventory, "demo@mkt");
    assert_eq!(demo.attrs["installScope"], "user");

    let change = Change::Delete {
        entity_ids: vec![demo.id.clone()],
        provider: None,
    };
    let plan = ClaudeProvider
        .plan(&host, &change, &inventory.entities)
        .unwrap();
    assert_eq!(plan.summary, "Uninstall plugin demo");
    assert!(
        !plan.reversible,
        "nothing goes to the trash, and the plan says so"
    );
    let [FileOp::RunTool { args, cwd, .. }] = plan.ops.as_slice() else {
        panic!("{:?}", plan.ops);
    };
    assert_eq!(
        args,
        &[
            "plugin",
            "uninstall",
            "demo@mkt",
            "--scope",
            "user",
            "--keep-data"
        ]
    );
    assert_eq!(*cwd, None);

    let executor = sandbox.executor();
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);
    let receipt = executor.apply(&host, "claude", &plan, &owned).unwrap();
    assert!(
        receipt
            .tool_output
            .contains("Successfully uninstalled plugin")
    );

    // A plugin synced from the account would come straight back.
    let synced = inventory
        .entities
        .iter()
        .find(|entity| entity.kind == Kind::Plugin && entity.attrs["installScope"] == "synced")
        .expect("the fixture has a synced plugin");
    let refused = ClaudeProvider.plan(
        &host,
        &Change::Delete {
            entity_ids: vec![synced.id.clone()],
            provider: None,
        },
        &inventory.entities,
    );
    match refused {
        Err(PlanError::Blocked(reason)) => {
            assert!(reason.contains("claude.ai account"), "{reason}")
        }
        other => panic!("expected a refusal, got {other:?}"),
    }
}

/// A plugin installed for one project is uninstalled from inside that project.
#[test]
fn a_project_plugin_is_uninstalled_from_its_project() {
    let sandbox = Sandbox::new();
    let app_folder = sandbox.root.join("projects").join("app");
    let record = sandbox
        .root
        .join("home")
        .join(".claude")
        .join("plugins")
        .join("installed_plugins.json");
    let mut installed: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&record).unwrap()).unwrap();
    installed["plugins"]["team-kit@team-tools"] = serde_json::json!([
        {"scope": "project", "projectPath": app_folder.to_string_lossy(), "installPath": "/nowhere", "version": "2.0.0"},
        {"scope": "local", "projectPath": sandbox.root.join("gone").to_string_lossy(), "installPath": "/nowhere", "version": "2.0.0"}
    ]);
    fs::write(&record, serde_json::to_string_pretty(&installed).unwrap()).unwrap();

    let host = sandbox.host();
    let inventory = sandbox.scan(&host);
    let installs: Vec<&Entity> = inventory
        .entities
        .iter()
        .filter(|entity| {
            entity.kind == Kind::Plugin && entity.attrs["pluginId"] == "team-kit@team-tools"
        })
        .collect();
    assert_eq!(installs.len(), 2, "one item per place it is installed in");
    let for_project = installs
        .iter()
        .find(|entity| entity.attrs["installScope"] == "project")
        .unwrap();
    assert_eq!(
        Path::new(for_project.attrs["projectPath"].as_str().unwrap()),
        app_folder
    );

    let plan = ClaudeProvider
        .plan(
            &host,
            &Change::Delete {
                entity_ids: vec![for_project.id.clone()],
                provider: None,
            },
            &inventory.entities,
        )
        .unwrap();
    let [FileOp::RunTool { args, cwd, .. }] = plan.ops.as_slice() else {
        panic!("{:?}", plan.ops);
    };
    assert_eq!(args[2..5], ["team-kit@team-tools", "--scope", "project"]);
    assert_eq!(cwd.as_deref().map(Path::new), Some(app_folder.as_path()));

    // Installed for a project whose folder is gone: Claude Code could not be started there.
    let orphan = installs
        .iter()
        .find(|entity| entity.attrs["installScope"] == "local")
        .unwrap();
    let refused = ClaudeProvider.plan(
        &host,
        &Change::Delete {
            entity_ids: vec![orphan.id.clone()],
            provider: None,
        },
        &inventory.entities,
    );
    match refused {
        Err(PlanError::Blocked(reason)) => assert!(reason.contains("is not there"), "{reason}"),
        other => panic!("expected a refusal, got {other:?}"),
    }

    // Installing it for that same project again is nothing to do; for you alone there, it is.
    let app = project_key_of(&inventory, "app");
    assert!(matches!(
        ClaudeProvider.plan(
            &host,
            &install("team-kit@team-tools", Scope::Project, Some(app.clone())),
            &inventory.entities
        ),
        Err(PlanError::NothingToDo(_))
    ));
    assert!(
        ClaudeProvider
            .plan(
                &host,
                &install("team-kit@team-tools", Scope::ProjectLocal, Some(app)),
                &inventory.entities
            )
            .is_ok()
    );
}

/// A failed read of the command's answer is an error message, never a panic.
#[test]
fn an_unreadable_answer_from_claude_code_is_reported() {
    let sandbox = Sandbox::new();
    let garbled = Host::fixture(sandbox.root.join("home"), Os::Windows)
        .with_commands(|_, _, _| Ok(said(true, "this is not the list", "")));
    let result = search_plugins(&Registry::builtin(), &garbled, "", Reach::Everything);
    assert!(result.items.is_empty());
    assert!(result.online_error.unwrap().contains("could not be read"));

    let failing = Host::fixture(sandbox.root.join("home"), Os::Windows).with_commands(|_, _, _| {
        Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "access denied",
        ))
    });
    let result = search_plugins(&Registry::builtin(), &failing, "", Reach::Everything);
    assert!(
        result
            .online_error
            .unwrap()
            .contains("could not be started")
    );
}
