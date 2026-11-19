//! Runs the Claude provider against a fake home folder.
//!
//! The fixture reproduces the awkward cases found on real machines: one lossy
//! transcript folder shared by two projects, both Windows slash styles for the
//! same project, an unknown record type, a line cut off mid-write, a corrupt
//! line, and secrets in MCP configuration. The host is forced to Windows so
//! the same assertions hold on every CI operating system.

use std::path::PathBuf;

use agentropy_core::providers::claude::{CLI, ClaudeProvider, DESKTOP};
use agentropy_core::{
    Entity, Host, Inventory, Kind, Level, Os, Page, Provider, ReadError, Registry, Relation,
    ScanRequest, Scope, Status, scan_all,
};

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("claude")
        .join(name)
}

fn host() -> Host {
    let root = fixture("basic");
    Host::fixture(root.join("home"), Os::Windows)
        .with_project("C:\\work\\app", root.join("projects").join("app"))
}

fn scan() -> Inventory {
    scan_all(&Registry::builtin(), &host(), &ScanRequest::default())
}

fn of_kind(inventory: &Inventory, kind: Kind) -> Vec<&Entity> {
    inventory
        .entities
        .iter()
        .filter(|e| e.kind == kind)
        .collect()
}

fn find<'a>(inventory: &'a Inventory, kind: Kind, name: &str) -> &'a Entity {
    let matches: Vec<&Entity> = inventory
        .entities
        .iter()
        .filter(|e| e.kind == kind && e.name == name)
        .collect();
    assert_eq!(
        matches.len(),
        1,
        "expected exactly one {kind:?} named {name:?}, got {}",
        matches.len()
    );
    matches[0]
}

fn session<'a>(inventory: &'a Inventory, id_prefix: &str) -> &'a Entity {
    of_kind(inventory, Kind::Session)
        .into_iter()
        .find(|e| {
            e.attrs["sessionId"]
                .as_str()
                .is_some_and(|id| id.starts_with(id_prefix))
        })
        .unwrap_or_else(|| panic!("no session starting with {id_prefix}"))
}

#[test]
fn detects_both_surfaces() {
    let detection = ClaudeProvider.detect(&host());
    let installed: Vec<(&str, bool)> = detection
        .surfaces
        .iter()
        .map(|s| (s.surface.as_str(), s.installed))
        .collect();
    assert_eq!(installed, vec![(CLI, true), (DESKTOP, true)]);
}

#[test]
fn one_lossy_folder_yields_two_distinct_projects() {
    let inventory = scan();
    // Both transcripts live in `projects/C--work-b-c`, but they belong to
    // `C:\work\b-c` and `C:\work\b\c`. Only the `cwd` inside can tell them apart.
    assert_eq!(
        session(&inventory, "1111").project.as_deref(),
        Some("c:/work/b-c")
    );
    assert_eq!(
        session(&inventory, "2222").project.as_deref(),
        Some("c:/work/b/c")
    );
    assert_eq!(session(&inventory, "1111").attrs["folder"], "C--work-b-c");
    assert_eq!(session(&inventory, "2222").attrs["folder"], "C--work-b-c");
}

#[test]
fn projects_are_merged_across_sources_and_slash_styles() {
    let inventory = scan();
    let mut keys: Vec<&str> = of_kind(&inventory, Kind::Project)
        .iter()
        .filter_map(|e| e.project.as_deref())
        .collect();
    keys.sort();
    // `C:/work/app` and `C:\work\app` are one project. `hist-only` comes from
    // history.jsonl alone, `gone` from ~/.claude.json alone.
    assert_eq!(
        keys,
        vec![
            "c:/work/app",
            "c:/work/b-c",
            "c:/work/b/c",
            "c:/work/gone",
            "c:/work/hist-only"
        ]
    );

    let app = find(&inventory, Kind::Project, "app");
    assert_eq!(app.status, Status::Active);
    assert_eq!(app.source.path, "C:\\work\\app");
    assert_eq!(app.attrs["sessions"], 1);
    assert_eq!(
        app.attrs["knownFrom"],
        serde_json::json!(["state", "transcripts"])
    );

    let gone = find(&inventory, Kind::Project, "gone");
    assert_eq!(
        gone.status,
        Status::Orphaned,
        "a project whose folder is missing is flagged"
    );
}

#[test]
fn transcripts_are_parsed_tolerantly() {
    let inventory = scan();

    let live = session(&inventory, "2222");
    assert_eq!(live.attrs["unknownRecords"], 1);
    assert_eq!(
        live.attrs["stillBeingWritten"], true,
        "a cut-off last line is expected, not an error"
    );
    assert_eq!(live.attrs["unreadableLines"], 0);
    assert_eq!(live.attrs["assistantMessages"], 1);
    assert_eq!(live.attrs["startedFrom"], "claude-desktop");

    let damaged = session(&inventory, "3333");
    assert_eq!(
        damaged.name, "Fix the login bug",
        "a custom title beats the AI title"
    );
    assert_eq!(damaged.attrs["unreadableLines"], 1);
    assert_eq!(
        damaged.attrs["userMessages"], 1,
        "sidechain messages are not counted"
    );
    assert_eq!(damaged.attrs["subagents"], 1);
    assert!(damaged.attrs["sidecarBytes"].as_u64().unwrap() > 0);
    assert_eq!(damaged.status, Status::Active);

    let titled = session(&inventory, "1111");
    assert_eq!(titled.name, "Greeting");
    assert_eq!(titled.attrs["started"], "2026-11-01T10:00:00.000Z");
    assert_eq!(titled.attrs["lastActivity"], "2026-11-01T10:00:05.000Z");
    assert_eq!(titled.attrs["toolVersion"], "2.1.326");

    let messages: Vec<(&Level, &str)> = inventory
        .diagnostics
        .iter()
        .map(|d| (&d.level, d.message.as_str()))
        .collect();
    assert!(
        messages
            .iter()
            .any(|(level, text)| **level == Level::Info && text.contains("future-record")),
        "unknown record types are reported: {messages:?}"
    );
    assert!(
        messages
            .iter()
            .any(|(level, text)| **level == Level::Warn && text.contains("not valid JSON")),
        "corrupt lines are reported: {messages:?}"
    );
}

#[test]
fn sessions_record_what_they_used() {
    let inventory = scan();
    let uses = |from: &Entity| -> Vec<&str> {
        let mut names: Vec<&str> = inventory
            .edges
            .iter()
            .filter(|edge| edge.from == from.id && edge.rel == Relation::Uses)
            .map(|edge| {
                inventory
                    .entities
                    .iter()
                    .find(|e| e.id == edge.to)
                    .map(|e| e.name.as_str())
                    .unwrap()
            })
            .collect();
        names.sort();
        names
    };

    // Plain names resolve to the nearest definition: a user skill and a user
    // MCP server for a project that defines neither itself.
    let greeting = session(&inventory, "1111");
    assert_eq!(uses(greeting), vec!["alpha", "search"]);
    let alpha = find(&inventory, Kind::Skill, "alpha");
    assert_eq!(
        greeting.attrs["usedSkills"],
        serde_json::json!([{ "name": "alpha", "count": 1, "id": alpha.id }])
    );

    // A project skill, a plugin's MCP server, the plugin, and the user's own
    // subagent. The claude.ai connector has no local item, so it has no id.
    let fix = session(&inventory, "3333");
    assert_eq!(uses(fix), vec!["delta", "demo", "plugin-docs", "reviewer"]);
    let delta = find(&inventory, Kind::Skill, "delta");
    assert_eq!(delta.scope, Scope::Project);
    assert_eq!(fix.attrs["usedSkills"][0]["id"], delta.id);

    let servers = fix.attrs["usedMcpServers"].as_array().unwrap();
    assert_eq!(servers.len(), 2);
    let from_plugin = servers
        .iter()
        .find(|s| s["name"] == "plugin:demo:plugin-docs")
        .unwrap();
    assert_eq!(
        from_plugin["id"],
        find(&inventory, Kind::McpServer, "plugin-docs").id
    );
    let connector = servers
        .iter()
        .find(|s| s["name"] == "claude.ai Gmail")
        .unwrap();
    assert!(connector["id"].is_null());

    assert_eq!(
        fix.attrs["usedAgents"],
        serde_json::json!([{ "name": "reviewer", "count": 1, "id": find(&inventory, Kind::Agent, "reviewer").id }])
    );
    assert_eq!(
        fix.attrs["usedPlugins"][0]["id"],
        find(&inventory, Kind::Plugin, "demo").id
    );

    // A session with no such marks lists nothing.
    let quiet = session(&inventory, "2222");
    assert!(quiet.attrs.get("usedSkills").is_none());
    assert!(uses(quiet).is_empty());
}

#[test]
fn skipping_sessions_still_lists_them() {
    let inventory = scan_all(
        &Registry::builtin(),
        &host(),
        &ScanRequest {
            skip_sessions: true,
        },
    );
    assert_eq!(of_kind(&inventory, Kind::Session).len(), 3);
    assert!(session(&inventory, "3333").attrs.get("records").is_none());
}

#[test]
fn secrets_never_reach_the_inventory() {
    let inventory = scan();
    let everything = serde_json::to_string(&inventory).unwrap();
    for secret in [
        "fixture-secret-value",
        "sk-fixture-not-a-real-key",
        "fixture-env-secret",
        "desktop-secret-value",
        "fixture-access-token-never-read",
        "desktop-token-cache-never-read",
        "nobody@example.invalid",
        "a private prompt that must never be shown",
        "pw@",
        "token=abc",
    ] {
        assert!(
            !everything.contains(secret),
            "the inventory leaks {secret:?}"
        );
    }

    for entity in &inventory.entities {
        let path = entity.source.path.replace('\\', "/");
        assert!(
            !path.ends_with(".credentials.json"),
            "credential file listed: {path}"
        );
        assert!(
            !path.ends_with("Claude/config.json"),
            "desktop token cache listed: {path}"
        );
    }
}

#[test]
fn item_content_is_masked_or_refused() {
    let inventory = scan();
    let host = host();
    let provider = ClaudeProvider;

    // The MCP server fragment is shown with its secrets replaced.
    let search = find(&inventory, Kind::McpServer, "search");
    let body = provider.read(&host, search, Page::first()).unwrap();
    assert!(body.masked);
    assert_eq!(body.language, "json");
    assert!(body.text.contains("\"command\": \"npx\""));
    assert!(!body.text.contains("fixture-secret-value"));
    assert!(!body.text.contains("sk-fixture-not-a-real-key"));

    // Settings are re-serialised with the `env` block masked.
    let settings = inventory
        .entities
        .iter()
        .find(|e| e.kind == Kind::Setting && e.name == "settings.json" && e.scope == Scope::User)
        .unwrap();
    let body = provider.read(&host, settings, Page::first()).unwrap();
    assert!(body.text.contains("\"model\": \"opus\""));
    assert!(!body.text.contains("fixture-env-secret"));

    // ~/.claude.json holds account details: listed, never shown.
    let state = find(&inventory, Kind::Setting, ".claude.json");
    assert!(state.sensitive);
    assert!(matches!(
        provider.read(&host, state, Page::first()),
        Err(ReadError::Sensitive)
    ));

    // Markdown is shown as written.
    let skill = find(&inventory, Kind::Skill, "alpha");
    let body = provider.read(&host, skill, Page::first()).unwrap();
    assert!(body.text.contains("# Alpha"));
    assert!(!body.masked);

    // The session reader is not part of this milestone.
    let transcript = session(&inventory, "1111");
    assert!(matches!(
        provider.read(&host, transcript, Page::first()),
        Err(ReadError::Unsupported(_))
    ));
}

#[test]
fn mcp_servers_are_found_in_every_scope() {
    let inventory = scan();

    let search = find(&inventory, Kind::McpServer, "search");
    assert_eq!(search.scope, Scope::User);
    assert_eq!(search.attrs["transport"], "stdio");
    assert_eq!(
        search.attrs["envNames"],
        serde_json::json!(["SEARCH_TOKEN"])
    );
    assert_eq!(search.source.pointer.as_deref(), Some("/mcpServers/search"));

    let local = find(&inventory, Kind::McpServer, "local-db");
    assert_eq!(local.scope, Scope::ProjectLocal);
    assert_eq!(local.project.as_deref(), Some("c:/work/app"));
    assert_eq!(
        local.status,
        Status::Disabled,
        "listed in disabledMcpServers"
    );
    assert_eq!(local.attrs["url"], "https://db.example.invalid/mcp");
    assert_eq!(
        local.source.pointer.as_deref(),
        Some("/projects/C:~1work~1app/mcpServers/local-db")
    );

    let docs = find(&inventory, Kind::McpServer, "docs");
    assert_eq!(docs.scope, Scope::Project);

    let from_plugin = find(&inventory, Kind::McpServer, "plugin-docs");
    assert_eq!(from_plugin.scope, Scope::Plugin);

    let desktop = find(&inventory, Kind::McpServer, "files");
    assert_eq!(
        desktop.consumers,
        vec![DESKTOP.to_string()],
        "only the desktop app reads its own config"
    );
}

#[test]
fn skills_are_found_in_every_scope() {
    let inventory = scan();
    let mut names: Vec<(&str, Scope)> = of_kind(&inventory, Kind::Skill)
        .iter()
        .map(|e| (e.name.as_str(), e.scope))
        .collect();
    names.sort();
    // `.trash/old` is not a live skill and must not appear.
    assert_eq!(
        names,
        vec![
            ("alpha", Scope::User),
            ("beta", Scope::User),
            ("delta", Scope::Project),
            ("epsilon", Scope::Plugin),
            ("gamma", Scope::Plugin),
        ]
    );

    let alpha = find(&inventory, Kind::Skill, "alpha");
    assert_eq!(
        alpha.description.as_deref(),
        Some("Does alpha things when asked.")
    );
    assert_eq!(alpha.attrs["files"], 2);
    assert_eq!(alpha.consumers, vec![CLI.to_string(), DESKTOP.to_string()]);

    let beta = find(&inventory, Kind::Skill, "beta");
    assert_eq!(beta.attrs["syncedFromAccount"], true);
    assert_eq!(
        beta.description.as_deref(),
        Some("Synced from the account, folded over two lines.")
    );

    let delta = find(&inventory, Kind::Skill, "delta");
    assert_eq!(delta.project.as_deref(), Some("c:/work/app"));
}

#[test]
fn plugins_and_what_they_provide() {
    let inventory = scan();

    let demo = find(&inventory, Kind::Plugin, "demo");
    assert_eq!(demo.status, Status::Active);
    assert_eq!(demo.description.as_deref(), Some("A demo plugin."));
    assert_eq!(demo.attrs["version"], "1.0.0");

    let ghost = find(&inventory, Kind::Plugin, "ghost");
    assert_eq!(
        ghost.status,
        Status::Broken,
        "recorded as installed, folder missing"
    );

    let provided: Vec<&str> = inventory
        .edges
        .iter()
        .filter(|edge| edge.from == demo.id && edge.rel == Relation::Provides)
        .map(|edge| {
            inventory
                .entities
                .iter()
                .find(|e| e.id == edge.to)
                .map(|e| e.name.as_str())
                .unwrap()
        })
        .collect();
    assert_eq!(provided, vec!["gamma", "SessionStart", "plugin-docs"]);
}

#[test]
fn plugins_synced_from_the_account_are_found() {
    let inventory = scan();

    // Synced plugins are not in installed_plugins.json; Claude Code's own
    // `claude plugin list` reports them as `<name>@synced`.
    let notes = find(&inventory, Kind::Plugin, "notes");
    assert_eq!(notes.attrs["pluginId"], "notes@synced");
    assert_eq!(notes.attrs["installScope"], "synced");
    assert_eq!(notes.attrs["version"], "3.1.0");
    assert_eq!(notes.status, Status::Active);
    assert_eq!(
        notes.description.as_deref(),
        Some("Synced from the account, not listed in installed_plugins.json.")
    );

    let epsilon = find(&inventory, Kind::Skill, "epsilon");
    assert_eq!(epsilon.scope, Scope::Plugin);
    assert_eq!(epsilon.attrs["plugin"], "notes@synced");
    assert!(inventory.edges.iter().any(|edge| edge.from == notes.id
        && edge.to == epsilon.id
        && edge.rel == Relation::Provides));

    let plugins: Vec<&str> = of_kind(&inventory, Kind::Plugin)
        .iter()
        .map(|e| e.name.as_str())
        .collect();
    assert_eq!(plugins, vec!["demo", "ghost", "notes"]);
}

#[test]
fn hooks_commands_agents_and_memory() {
    let inventory = scan();

    let mut hooks: Vec<(&str, Scope)> = of_kind(&inventory, Kind::Hook)
        .iter()
        .map(|e| (e.name.as_str(), e.scope))
        .collect();
    hooks.sort();
    assert_eq!(
        hooks,
        vec![
            ("PreToolUse [Bash]", Scope::User),
            ("SessionStart", Scope::Plugin),
            ("Stop", Scope::Project)
        ]
    );
    let pre = find(&inventory, Kind::Hook, "PreToolUse [Bash]");
    assert_eq!(pre.attrs["action"], "echo checking");
    assert_eq!(
        pre.source.pointer.as_deref(),
        Some("/hooks/PreToolUse/0/hooks/0")
    );

    assert_eq!(
        find(&inventory, Kind::Command, "git:commit").scope,
        Scope::User
    );

    let reviewer = find(&inventory, Kind::Agent, "reviewer");
    assert_eq!(reviewer.attrs["model"], "sonnet");
    assert_eq!(
        find(&inventory, Kind::Agent, "helper").scope,
        Scope::Project
    );

    let mut memory: Vec<(&str, Scope)> = of_kind(&inventory, Kind::Memory)
        .iter()
        .map(|e| (e.name.as_str(), e.scope))
        .collect();
    memory.sort();
    assert_eq!(
        memory,
        vec![
            ("CLAUDE.md", Scope::User),
            ("CLAUDE.md", Scope::Project),
            ("MEMORY.md", Scope::Project),
            ("rules/style.md", Scope::User),
        ]
    );
}

#[test]
fn every_project_item_hangs_off_its_project() {
    let inventory = scan();
    let app = find(&inventory, Kind::Project, "app");
    let contained = inventory
        .edges
        .iter()
        .filter(|edge| edge.from == app.id && edge.rel == Relation::Contains)
        .count();
    let expected = inventory
        .entities
        .iter()
        .filter(|e| e.kind != Kind::Project && e.project.as_deref() == Some("c:/work/app"))
        .count();
    assert!(
        expected >= 7,
        "the fixture project should hold several items, found {expected}"
    );
    assert_eq!(contained, expected);
}

#[test]
fn counts_and_disk_usage_are_reported() {
    let inventory = scan();
    assert!(inventory.read_only);
    for count in &inventory.counts {
        let actual = inventory
            .entities
            .iter()
            .filter(|e| e.kind == count.kind)
            .count() as u64;
        assert_eq!(count.count, actual, "{:?}", count.kind);
    }
    let labels: Vec<&str> = inventory.disk.iter().map(|d| d.label.as_str()).collect();
    for expected in ["projects", "plugins", "skills", ".claude.json"] {
        assert!(
            labels.contains(&expected),
            "disk usage lacks {expected}: {labels:?}"
        );
    }
    assert!(
        inventory
            .disk
            .windows(2)
            .all(|pair| pair[0].bytes >= pair[1].bytes),
        "largest first"
    );
}

#[test]
fn an_empty_home_gives_an_empty_inventory() {
    let host = Host::fixture(fixture("empty").join("home"), Os::Linux);
    let inventory = scan_all(&Registry::builtin(), &host, &ScanRequest::default());
    assert!(inventory.entities.is_empty());
    assert!(inventory.diagnostics.is_empty());
    assert!(
        inventory.providers[0]
            .detection
            .surfaces
            .iter()
            .all(|s| !s.installed)
    );
}

#[test]
fn scanning_and_reading_never_run_a_program() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    // Only planning a change may ask the tool anything. A scan, and loading an
    // item's content, must work from files alone.
    let calls = Arc::new(AtomicUsize::new(0));
    let counter = Arc::clone(&calls);
    let host = host().with_commands(move |_, _, _| {
        counter.fetch_add(1, Ordering::SeqCst);
        Err(std::io::Error::other("no program should run during a scan"))
    });
    let inventory = scan_all(&Registry::builtin(), &host, &ScanRequest::default());
    for entity in &inventory.entities {
        let _ = ClaudeProvider.read(&host, entity, Page::first());
    }
    let _ = ClaudeProvider.detect(&host);
    let _ = ClaudeProvider.watch(&host);
    assert!(inventory.entities.len() > 20);
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}
