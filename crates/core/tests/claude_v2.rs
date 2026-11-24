//! End-to-end tests for v0.2 creation, editing, copying, rules, agents, MCP,
//! and duplicate skill promotion against isolated fixture sandboxes.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use agentropy_core::providers::claude::{
    ClaudeProvider, analyze_duplicate_skills, diff_skills, get_mcp_edit_draft,
};
use agentropy_core::safety::{
    Change, Executor, FileOp, McpServerInput, PlanError, RuleTarget, SafetyError, SecretFieldOp,
    Trash,
};
use agentropy_core::{
    CommandOutput, DuplicateKind, Entity, HookFile, HookHandlerType, HookInput, Host, Inventory,
    Kind, McpTransport, Os, Page, Provider, Registry, ScanRequest, Scope, SkillExtraFile, scan_all,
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

struct Sandbox {
    root: PathBuf,
    calls: Arc<Mutex<Vec<Vec<String>>>>,
}

impl Sandbox {
    fn new() -> Sandbox {
        let root = std::env::temp_dir().join(format!(
            "agentropy-v2-test-{}-{}",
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
        // Add a second project folder `beta-app` in ~/.claude.json so cross-project tests work.
        let beta_dir = root.join("projects").join("beta-app");
        fs::create_dir_all(&beta_dir).unwrap();
        let state_path = root.join("home").join(".claude.json");
        let mut state: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&state_path).unwrap()).unwrap();
        if let Some(projects) = state.get_mut("projects").and_then(|v| v.as_object_mut()) {
            projects.insert(
                "C:\\work\\beta-app".to_string(),
                serde_json::json!({ "hasTrustDialogAccepted": true }),
            );
        }
        fs::write(&state_path, serde_json::to_string_pretty(&state).unwrap()).unwrap();

        Sandbox {
            root,
            calls: Arc::new(Mutex::new(Vec::new())),
        }
    }

    fn host(&self) -> Host {
        let home = self.root.join("home");
        let projects = self.root.join("projects");
        let calls = Arc::clone(&self.calls);
        Host::fixture(&home, Os::Windows)
            .with_project("C:\\work\\app", self.root.join("projects").join("app"))
            .with_project(
                "C:\\work\\beta-app",
                self.root.join("projects").join("beta-app"),
            )
            .with_data_dir(self.root.join("data"))
            .with_commands(move |_program, args, cwd| {
                calls.lock().unwrap().push(args.to_vec());
                fake_claude_mcp(&home, &projects, args, cwd)
            })
    }

    fn executor(&self) -> Executor {
        let exec = Executor::new(Trash::new(&self.root.join("data")));
        exec.set_read_only(false);
        exec
    }

    fn scan(&self, host: &Host) -> Inventory {
        scan_all(&Registry::builtin(), host, &ScanRequest::default())
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn fake_claude_mcp(
    home: &Path,
    projects: &Path,
    args: &[String],
    cwd: Option<&Path>,
) -> io::Result<CommandOutput> {
    let ok = |msg: &str| {
        Ok(CommandOutput {
            success: true,
            code: Some(0),
            stdout: msg.to_string(),
            stderr: String::new(),
        })
    };
    if args.first().map(String::as_str) != Some("mcp") {
        return ok("");
    }
    let scope_pos = args.iter().position(|a| a == "-s" || a == "--scope");
    let scope = scope_pos
        .and_then(|i| args.get(i + 1))
        .map(String::as_str)
        .unwrap_or("local");

    let target_key = |cwd: Option<&Path>| -> String {
        let dir = cwd.unwrap();
        let name = dir.file_name().unwrap().to_string_lossy();
        format!("C:\\work\\{name}")
    };

    if args.get(1).map(String::as_str) == Some("remove") {
        let name = &args[2];
        match scope {
            "user" => {
                let path = home.join(".claude.json");
                let mut doc: serde_json::Value =
                    serde_json::from_str(&fs::read_to_string(&path)?).unwrap();
                doc.get_mut("mcpServers")
                    .and_then(|m| m.as_object_mut())
                    .and_then(|m| m.remove(name));
                fs::write(&path, serde_json::to_string_pretty(&doc).unwrap())?;
            }
            "local" => {
                let path = home.join(".claude.json");
                let mut doc: serde_json::Value =
                    serde_json::from_str(&fs::read_to_string(&path)?).unwrap();
                let key = target_key(cwd);
                doc.get_mut("projects")
                    .and_then(|p| p.get_mut(&key))
                    .and_then(|p| p.get_mut("mcpServers"))
                    .and_then(|m| m.as_object_mut())
                    .and_then(|m| m.remove(name));
                fs::write(&path, serde_json::to_string_pretty(&doc).unwrap())?;
            }
            "project" => {
                let dir_name = cwd.unwrap().file_name().unwrap().to_string_lossy();
                let path = projects.join(dir_name.as_ref()).join(".mcp.json");
                if path.is_file() {
                    let mut doc: serde_json::Value =
                        serde_json::from_str(&fs::read_to_string(&path)?).unwrap();
                    doc.get_mut("mcpServers")
                        .and_then(|m| m.as_object_mut())
                        .and_then(|m| m.remove(name));
                    fs::write(&path, serde_json::to_string_pretty(&doc).unwrap())?;
                }
            }
            _ => {}
        }
        return ok("Removed");
    }

    if args.get(1).map(String::as_str) == Some("add-json") {
        let name = &args[4];
        let payload: serde_json::Value = serde_json::from_str(&args[5]).unwrap();
        match scope {
            "user" => {
                let path = home.join(".claude.json");
                let mut doc: serde_json::Value =
                    serde_json::from_str(&fs::read_to_string(&path)?).unwrap();
                doc.as_object_mut()
                    .unwrap()
                    .entry("mcpServers")
                    .or_insert_with(|| serde_json::json!({}))
                    .as_object_mut()
                    .unwrap()
                    .insert(name.clone(), payload);
                fs::write(&path, serde_json::to_string_pretty(&doc).unwrap())?;
            }
            "local" => {
                let path = home.join(".claude.json");
                let mut doc: serde_json::Value =
                    serde_json::from_str(&fs::read_to_string(&path)?).unwrap();
                let key = target_key(cwd);
                doc.get_mut("projects")
                    .and_then(|p| p.get_mut(&key))
                    .unwrap()
                    .as_object_mut()
                    .unwrap()
                    .entry("mcpServers")
                    .or_insert_with(|| serde_json::json!({}))
                    .as_object_mut()
                    .unwrap()
                    .insert(name.clone(), payload);
                fs::write(&path, serde_json::to_string_pretty(&doc).unwrap())?;
            }
            "project" => {
                let dir_name = cwd.unwrap().file_name().unwrap().to_string_lossy();
                let path = projects.join(dir_name.as_ref()).join(".mcp.json");
                let mut doc: serde_json::Value = if path.is_file() {
                    serde_json::from_str(&fs::read_to_string(&path)?).unwrap()
                } else {
                    serde_json::json!({ "mcpServers": {} })
                };
                doc.as_object_mut()
                    .unwrap()
                    .entry("mcpServers")
                    .or_insert_with(|| serde_json::json!({}))
                    .as_object_mut()
                    .unwrap()
                    .insert(name.clone(), payload);
                fs::write(&path, serde_json::to_string_pretty(&doc).unwrap())?;
            }
            _ => {}
        }
        return ok("Added");
    }

    ok("")
}

fn project_key_of(inventory: &Inventory, name: &str) -> String {
    inventory
        .entities
        .iter()
        .find(|e| e.kind == Kind::Project && e.name == name)
        .and_then(|e| e.project.clone())
        .unwrap()
}

fn find_entity<'a>(inventory: &'a Inventory, kind: Kind, name: &str) -> &'a Entity {
    inventory
        .entities
        .iter()
        .find(|e| e.kind == kind && e.name == name)
        .unwrap()
}

#[test]
fn create_edit_and_conflict_check_for_skills() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    let inventory = sandbox.scan(&host);
    let app_key = project_key_of(&inventory, "app");

    // Create a global skill WITH companion reference files (`references/rest-api.md`)
    let plan = ClaudeProvider
        .plan(
            &host,
            &Change::CreateSkill {
                scope: Scope::User,
                project: None,
                slug: "my-global-skill".into(),
                content: "---\nname: my-global-skill\ndescription: Global helper\n---\n# Steps\n1. Check\n".into(),
                extra_files: vec![SkillExtraFile {
                    relative_path: "references/rest-api.md".into(),
                    content: "# REST API Reference\nUse ProblemDetail.".into(),
                }],
                overwrite: false,
                provider: None,
            },
            &inventory.entities,
        )
        .unwrap();
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);
    executor.apply(&host, "claude", &plan, &owned).unwrap();
    assert!(
        sandbox
            .root
            .join("home/.claude/skills/my-global-skill/references/rest-api.md")
            .is_file()
    );

    // Unsafe traversal companion path (`../outside.md`) must be refused at plan time!
    let bad = ClaudeProvider.plan(
        &host,
        &Change::CreateSkill {
            scope: Scope::User,
            project: None,
            slug: "bad-skill".into(),
            content: "# Bad\n".into(),
            extra_files: vec![SkillExtraFile {
                relative_path: "../outside.md".into(),
                content: "nope".into(),
            }],
            overwrite: false,
            provider: None,
        },
        &inventory.entities,
    );
    assert!(matches!(bad, Err(PlanError::Blocked(_))));

    // Create a project-specific skill
    let plan = ClaudeProvider
        .plan(
            &host,
            &Change::CreateSkill {
                scope: Scope::Project,
                project: Some(app_key.clone()),
                slug: "app-deploy".into(),
                content: "---\nname: app-deploy\ndescription: Deploy app\n---\nRun deploy.\n"
                    .into(),
                extra_files: vec![],
                overwrite: false,
                provider: None,
            },
            &inventory.entities,
        )
        .unwrap();
    executor.apply(&host, "claude", &plan, &owned).unwrap();

    let after = sandbox.scan(&host);
    let skill = find_entity(&after, Kind::Skill, "app-deploy");
    assert_eq!(skill.scope, Scope::Project);

    // Read body & verify hash + editable
    let body = ClaudeProvider.read(&host, skill, Page::first()).unwrap();
    assert!(body.editable);
    let hash = body.content_hash.unwrap();

    // Edit markdown directly with valid hash
    let edit_plan = ClaudeProvider
        .plan(
            &host,
            &Change::EditMarkdown {
                entity_id: skill.id.clone(),
                new_text: "---\nname: app-deploy\ndescription: Deploy app v2\n---\nUpdated.\n"
                    .into(),
                expected_hash: hash.clone(),
            },
            &after.entities,
        )
        .unwrap();
    let owned2 = ClaudeProvider.owned_paths(&host, &after.entities);
    let receipt = executor
        .apply(&host, "claude", &edit_plan, &owned2)
        .unwrap();
    assert!(receipt.trash_id.is_some());

    // Stale hash is rejected
    let stale = ClaudeProvider.plan(
        &host,
        &Change::EditMarkdown {
            entity_id: skill.id.clone(),
            new_text: "something else".into(),
            expected_hash: hash,
        },
        &after.entities,
    );
    assert!(matches!(stale, Err(PlanError::Blocked(_))));
}

#[test]
fn create_copy_and_delete_agents_with_trash_restore() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    let inventory = sandbox.scan(&host);
    let beta_key = project_key_of(&inventory, "beta-app");
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);

    let plan = ClaudeProvider
        .plan(
            &host,
            &Change::CreateAgent {
                scope: Scope::User,
                project: None,
                slug: "security-auditor".into(),
                content: "---\nname: security-auditor\ndescription: Audits code\nmodel: sonnet\n---\nAudit everything.\n".into(),
                overwrite: false,
                provider: None,
            },
            &inventory.entities,
        )
        .unwrap();
    executor.apply(&host, "claude", &plan, &owned).unwrap();

    let after_create = sandbox.scan(&host);
    let agent = find_entity(&after_create, Kind::Agent, "security-auditor");
    assert_eq!(agent.scope, Scope::User);

    // Copy agent to beta-app
    let copy_plan = ClaudeProvider
        .plan(
            &host,
            &Change::CopyItem {
                entity_id: agent.id.clone(),
                target_scope: Scope::Project,
                target_project: Some(beta_key),
                new_name: None,
                overwrite: false,
                target_provider: None,
            },
            &after_create.entities,
        )
        .unwrap();
    executor.apply(&host, "claude", &copy_plan, &owned).unwrap();
    assert!(
        sandbox
            .root
            .join("projects")
            .join("beta-app")
            .join(".claude")
            .join("agents")
            .join("security-auditor.md")
            .is_file()
    );

    // Delete global agent -> Trash -> Restore
    let del_plan = ClaudeProvider
        .plan(
            &host,
            &Change::Delete {
                entity_ids: vec![agent.id.clone()],
                provider: None,
            },
            &after_create.entities,
        )
        .unwrap();
    let receipt = executor.apply(&host, "claude", &del_plan, &owned).unwrap();
    assert!(!Path::new(&agent.source.path).exists());
    let trash_id = receipt.trash_id.unwrap();
    executor.restore(&host, &trash_id).unwrap();
    assert!(Path::new(&agent.source.path).is_file());
}

#[test]
fn create_project_rule_with_paths_frontmatter() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    let inventory = sandbox.scan(&host);
    let app_key = project_key_of(&inventory, "app");
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);

    let rule_content = "---\npaths:\n  - \"src/**/*.ts\"\n---\n# TS Rule\n- Prefer strict types.\n";
    let plan = ClaudeProvider
        .plan(
            &host,
            &Change::CreateRule {
                scope: Scope::Project,
                project: Some(app_key),
                target: RuleTarget::ModularRule,
                relative_name: "ts-strict".into(),
                content: rule_content.into(),
                overwrite: false,
                provider: None,
            },
            &inventory.entities,
        )
        .unwrap();
    executor.apply(&host, "claude", &plan, &owned).unwrap();

    let after = sandbox.scan(&host);
    let rule = find_entity(&after, Kind::Memory, "rules/ts-strict.md");
    assert!(rule.description.as_deref().unwrap().contains("src/**/*.ts"));
}

#[test]
fn upsert_edit_and_copy_mcp_preserves_secrets_and_redacts_plan() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    let inventory = sandbox.scan(&host);
    let app_key = project_key_of(&inventory, "app");
    let beta_key = project_key_of(&inventory, "beta-app");
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);

    // Add a user MCP server with a secret env var
    let add_plan = ClaudeProvider
        .plan(
            &host,
            &Change::UpsertMcp {
                input: McpServerInput {
                    name: "my-api".into(),
                    scope: Scope::User,
                    project: None,
                    transport: McpTransport::Stdio,
                    command: Some("npx".into()),
                    args: vec!["-y".into(), "my-mcp".into()],
                    url: None,
                    env: vec![SecretFieldOp::Set {
                        key: "API_TOKEN".into(),
                        value: "super-secret-value-12345".into(),
                    }],
                    headers: vec![],
                    source_entity_id: None,
                    provider: None,
                },
            },
            &inventory.entities,
        )
        .unwrap();

    // Redacted plan must NEVER expose the secret value
    let redacted_json = serde_json::to_string(&add_plan.redacted()).unwrap();
    assert!(!redacted_json.contains("super-secret-value-12345"));

    executor.apply(&host, "claude", &add_plan, &owned).unwrap();
    let after_add = sandbox.scan(&host);
    let server = find_entity(&after_add, Kind::McpServer, "my-api");

    // Draft must mask secret
    let draft = get_mcp_edit_draft(&host, server).unwrap();
    assert_eq!(draft.env_keys.len(), 1);
    assert_eq!(draft.env_keys[0].key, "API_TOKEN");

    // Edit server keeping existing secret, changing args
    let edit_plan = ClaudeProvider
        .plan(
            &host,
            &Change::UpsertMcp {
                input: McpServerInput {
                    name: "my-api".into(),
                    scope: Scope::User,
                    project: None,
                    transport: McpTransport::Stdio,
                    command: Some("npx".into()),
                    args: vec!["-y".into(), "my-mcp@latest".into()],
                    url: None,
                    env: vec![SecretFieldOp::Keep {
                        key: "API_TOKEN".into(),
                    }],
                    headers: vec![],
                    source_entity_id: Some(server.id.clone()),
                    provider: None,
                },
            },
            &after_add.entities,
        )
        .unwrap();
    executor.apply(&host, "claude", &edit_plan, &owned).unwrap();

    // Verify original secret is intact in ~/.claude.json
    let state: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(sandbox.root.join("home").join(".claude.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(
        state["mcpServers"]["my-api"]["env"]["API_TOKEN"].as_str(),
        Some("super-secret-value-12345")
    );
    assert_eq!(
        state["mcpServers"]["my-api"]["args"][1].as_str(),
        Some("my-mcp@latest")
    );

    // Copy MCP server to beta-app project (.mcp.json)
    let copy_plan = ClaudeProvider
        .plan(
            &host,
            &Change::CopyItem {
                entity_id: server.id.clone(),
                target_scope: Scope::Project,
                target_project: Some(beta_key),
                new_name: None,
                overwrite: false,
                target_provider: None,
            },
            &after_add.entities,
        )
        .unwrap();
    let copy_redacted = serde_json::to_string(&copy_plan.redacted()).unwrap();
    assert!(!copy_redacted.contains("super-secret-value-12345"));
    executor.apply(&host, "claude", &copy_plan, &owned).unwrap();

    let beta_mcp: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(
            sandbox
                .root
                .join("projects")
                .join("beta-app")
                .join(".mcp.json"),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(
        beta_mcp["mcpServers"]["my-api"]["env"]["API_TOKEN"].as_str(),
        Some("super-secret-value-12345")
    );
    let _ = app_key;
}

#[test]
fn duplicate_skills_detection_diff_and_promote_to_global() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    let inventory = sandbox.scan(&host);
    let app_key = project_key_of(&inventory, "app");
    let beta_key = project_key_of(&inventory, "beta-app");
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);

    // Copy project `app`'s skill `delta` to `beta-app` -> creates an Exact duplicate!
    let delta = find_entity(&inventory, Kind::Skill, "delta");
    let copy_plan = ClaudeProvider
        .plan(
            &host,
            &Change::CopyItem {
                entity_id: delta.id.clone(),
                target_scope: Scope::Project,
                target_project: Some(beta_key.clone()),
                new_name: None,
                overwrite: false,
                target_provider: None,
            },
            &inventory.entities,
        )
        .unwrap();
    executor.apply(&host, "claude", &copy_plan, &owned).unwrap();

    // Also create a differing `alpha` skill inside `app` -> NameConflict with user `alpha`!
    let conflict_plan = ClaudeProvider
        .plan(
            &host,
            &Change::CreateSkill {
                scope: Scope::Project,
                project: Some(app_key),
                slug: "alpha".into(),
                content: "---\nname: alpha\ndescription: Custom alpha\n---\nDifferent!\n".into(),
                extra_files: vec![],
                overwrite: false,
                provider: None,
            },
            &inventory.entities,
        )
        .unwrap();
    executor
        .apply(&host, "claude", &conflict_plan, &owned)
        .unwrap();

    let after = sandbox.scan(&host);
    let groups = analyze_duplicate_skills(&host, &after.entities);
    let exact = groups
        .iter()
        .find(|g| g.kind == DuplicateKind::Exact && g.skill_name == "delta")
        .expect("expected exact duplicate group for delta");
    assert_eq!(exact.members.len(), 2);
    assert!(!exact.has_global);

    let conflict = groups
        .iter()
        .find(|g| g.kind == DuplicateKind::NameConflict && g.skill_name == "alpha")
        .expect("expected name conflict group for alpha");
    assert_eq!(conflict.members.len(), 2);
    let left = after
        .entities
        .iter()
        .find(|e| e.id == conflict.members[0].entity_id)
        .unwrap();
    let right = after
        .entities
        .iter()
        .find(|e| e.id == conflict.members[1].entity_id)
        .unwrap();
    let diff = diff_skills(&host, &after.entities, left, right).unwrap();
    assert!(!diff.identical);
    assert!(!diff.diff_lines.is_empty());

    // Promote exact duplicate `delta` to Global & remove both project copies!
    let dup_ids: Vec<String> = exact.members.iter().map(|m| m.entity_id.clone()).collect();
    let promote_plan = ClaudeProvider
        .plan(
            &host,
            &Change::PromoteSkill {
                source_entity_id: exact.members[0].entity_id.clone(),
                duplicate_entity_ids: dup_ids,
                overwrite_global: false,
            },
            &after.entities,
        )
        .unwrap();
    let receipt = executor
        .apply(&host, "claude", &promote_plan, &owned)
        .unwrap();
    assert!(receipt.trash_id.is_some());

    // Global skill now exists, and both project copies are gone
    let global_delta = sandbox
        .root
        .join("home")
        .join(".claude")
        .join("skills")
        .join("delta")
        .join("SKILL.md");
    assert!(global_delta.is_file());
    assert!(
        !sandbox
            .root
            .join("projects")
            .join("app")
            .join(".claude")
            .join("skills")
            .join("delta")
            .exists()
    );
    assert!(
        !sandbox
            .root
            .join("projects")
            .join("beta-app")
            .join(".claude")
            .join("skills")
            .join("delta")
            .exists()
    );

    // Restore puts the project copies back
    executor.restore(&host, &receipt.trash_id.unwrap()).unwrap();
    assert!(
        sandbox
            .root
            .join("projects")
            .join("app")
            .join(".claude")
            .join("skills")
            .join("delta")
            .join("SKILL.md")
            .is_file()
    );
}

#[test]
fn executor_refuses_writes_and_copies_outside_owned_paths() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    let inventory = sandbox.scan(&host);
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);

    let rogue_write = agentropy_core::safety::ChangePlan {
        summary: "rogue".into(),
        steps: vec![],
        ops: vec![agentropy_core::safety::FileOp::Write {
            path: sandbox
                .root
                .join("projects")
                .join("app")
                .join("src")
                .join("main.rs")
                .to_string_lossy()
                .into_owned(),
            before_hash: None,
            after: "hacked".into(),
        }],
        warnings: vec![],
        tool_preview: None,
        reversible: false,
        confirm_word: None,
    };
    assert!(matches!(
        executor.apply(&host, "claude", &rogue_write, &owned),
        Err(SafetyError::OutsideOwnedFolders(_))
    ));
}

#[test]
fn create_copy_and_delete_hooks_preserving_other_settings() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    let inventory = sandbox.scan(&host);
    let beta_key = project_key_of(&inventory, "beta-app");
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);

    // Add a PreToolUse Bash hook to user ~/.claude/settings.json
    let create_plan = ClaudeProvider
        .plan(
            &host,
            &Change::CreateHook {
                input: HookInput {
                    scope: Scope::User,
                    project: None,
                    event: "PreToolUse".into(),
                    matcher: "Edit|Write".into(),
                    handler_type: HookHandlerType::Command,
                    action: "npx prettier --check .".into(),
                    timeout: Some(25),
                    provider: None,
                },
                files: Vec::new(),
            },
            &inventory.entities,
        )
        .unwrap();
    let receipt = executor
        .apply(&host, "claude", &create_plan, &owned)
        .unwrap();
    assert!(receipt.trash_id.is_some());

    let after_create = sandbox.scan(&host);
    let hook = find_entity(&after_create, Kind::Hook, "PreToolUse [Edit|Write]");
    assert_eq!(hook.scope, Scope::User);

    // Copy hook to beta-app project settings
    let copy_plan = ClaudeProvider
        .plan(
            &host,
            &Change::CopyItem {
                entity_id: hook.id.clone(),
                target_scope: Scope::Project,
                target_project: Some(beta_key),
                new_name: None,
                overwrite: false,
                target_provider: None,
            },
            &after_create.entities,
        )
        .unwrap();
    executor.apply(&host, "claude", &copy_plan, &owned).unwrap();
    assert!(
        sandbox
            .root
            .join("projects")
            .join("beta-app")
            .join(".claude")
            .join("settings.json")
            .is_file()
    );

    // Delete user hook and ensure other settings keys in settings.json stay intact
    let del_plan = ClaudeProvider
        .plan(
            &host,
            &Change::Delete {
                entity_ids: vec![hook.id.clone()],
                provider: None,
            },
            &after_create.entities,
        )
        .unwrap();
    executor.apply(&host, "claude", &del_plan, &owned).unwrap();

    let after_del = sandbox.scan(&host);
    assert!(!after_del.entities.iter().any(|e| e.kind == Kind::Hook
        && e.scope == Scope::User
        && e.name == "PreToolUse [Edit|Write]"));
    let user_settings: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(
            sandbox
                .root
                .join("home")
                .join(".claude")
                .join("settings.json"),
        )
        .unwrap(),
    )
    .unwrap();
    assert!(user_settings.get("enabledPlugins").is_some());
}

fn write_json(path: &Path, value: &serde_json::Value) {
    fs::write(path, serde_json::to_string_pretty(value).unwrap()).unwrap();
}

fn read_json(path: &Path) -> serde_json::Value {
    serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
}

/// What an edit form sends back for a server it was filled from.
fn edit_of(server: &Entity, draft: &agentropy_core::McpEditDraft) -> McpServerInput {
    let keep = |keys: &[agentropy_core::McpSecretKey]| {
        keys.iter()
            .map(|entry| SecretFieldOp::Keep {
                key: entry.key.clone(),
            })
            .collect::<Vec<_>>()
    };
    McpServerInput {
        name: draft.name.clone(),
        scope: draft.scope,
        project: draft.project.clone(),
        transport: draft.transport,
        command: draft.command.clone(),
        args: draft.args.clone(),
        url: draft.url.clone(),
        env: keep(&draft.env_keys),
        headers: keep(&draft.header_keys),
        source_entity_id: Some(server.id.clone()),
        provider: None,
    }
}

#[test]
fn editing_an_mcp_server_hides_its_secrets_and_keeps_everything_else() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    let state_path = sandbox.root.join("home").join(".claude.json");

    // Two servers as a user would have them: a key in the arguments, a path
    // with a space, credentials in the address, and fields no form shows.
    let mut state = read_json(&state_path);
    state["mcpServers"]["local-tool"] = serde_json::json!({
        "type": "stdio",
        "command": "npx",
        "args": ["-y", "tool", "--api-key", "sk-live-1234", "C:\\Program Files\\Tool\\data"],
        "env": { "REGION": "eu" },
        "timeout": 30000
    });
    state["mcpServers"]["remote-db"] = serde_json::json!({
        "type": "http",
        "url": "https://user:pw@db.example.invalid/mcp?token=abc",
        "headers": { "X-Team": "blue" },
        "oauth": { "clientId": "client-1" }
    });
    write_json(&state_path, &state);

    let inventory = sandbox.scan(&host);
    let beta_key = project_key_of(&inventory, "beta-app");
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);
    let local = find_entity(&inventory, Kind::McpServer, "local-tool");
    let remote = find_entity(&inventory, Kind::McpServer, "remote-db");

    // Nothing that reaches the window holds a secret: not the edit form...
    let local_draft = get_mcp_edit_draft(&host, local).unwrap();
    let remote_draft = get_mcp_edit_draft(&host, remote).unwrap();
    let shown = serde_json::to_string(&(&local_draft, &remote_draft)).unwrap();
    for secret in ["sk-live-1234", "pw@", "token=abc"] {
        assert!(
            !shown.contains(secret),
            "{secret} is in the edit form: {shown}"
        );
    }
    assert_eq!(local_draft.args[4], "C:\\Program Files\\Tool\\data");
    // ...and not the content pane.
    let body = ClaudeProvider.read(&host, remote, Page::first()).unwrap();
    assert!(body.masked);
    assert!(
        !body.text.contains("pw@") && !body.text.contains("abc"),
        "{}",
        body.text
    );

    // The form is sent back with one argument added. The hidden key goes back
    // as it was, the path stays one argument, and `timeout` is still there.
    let mut edited = edit_of(local, &local_draft);
    edited.args.insert(0, "--verbose".to_string());
    let plan = ClaudeProvider
        .plan(
            &host,
            &Change::UpsertMcp { input: edited },
            &inventory.entities,
        )
        .unwrap();
    assert!(
        !serde_json::to_string(&plan.redacted())
            .unwrap()
            .contains("sk-live-1234")
    );
    executor.apply(&host, "claude", &plan, &owned).unwrap();
    let server = &read_json(&state_path)["mcpServers"]["local-tool"];
    assert_eq!(
        server["args"],
        serde_json::json!([
            "--verbose",
            "-y",
            "tool",
            "--api-key",
            "sk-live-1234",
            "C:\\Program Files\\Tool\\data"
        ])
    );
    assert_eq!(server["timeout"], 30000);
    assert_eq!(server["env"]["REGION"], "eu");

    // The remote server: only the transport is changed, from HTTP to SSE. Its
    // address goes back with its credentials, and its OAuth block survives.
    let plan = ClaudeProvider
        .plan(
            &host,
            &Change::UpsertMcp {
                input: McpServerInput {
                    transport: McpTransport::Sse,
                    ..edit_of(remote, &remote_draft)
                },
            },
            &inventory.entities,
        )
        .unwrap();
    executor.apply(&host, "claude", &plan, &owned).unwrap();
    let server = &read_json(&state_path)["mcpServers"]["remote-db"];
    assert_eq!(server["type"], "sse");
    assert_eq!(
        server["url"],
        "https://user:pw@db.example.invalid/mcp?token=abc"
    );
    assert_eq!(server["oauth"]["clientId"], "client-1");
    assert_eq!(server["headers"]["X-Team"], "blue");

    // A hidden value with nothing behind it is refused, not written as dots.
    let mut invented = edit_of(local, &local_draft);
    invented.args.push(local_draft.args[3].clone());
    assert!(matches!(
        ClaudeProvider.plan(
            &host,
            &Change::UpsertMcp { input: invented },
            &inventory.entities
        ),
        Err(PlanError::Blocked(_))
    ));

    // An edit cannot move a server: that would leave the original behind and
    // replace a namesake in the other place without keeping a copy.
    let mut moved = edit_of(local, &local_draft);
    moved.scope = Scope::Project;
    moved.project = Some(beta_key);
    match ClaudeProvider.plan(
        &host,
        &Change::UpsertMcp { input: moved },
        &inventory.entities,
    ) {
        Err(PlanError::Blocked(reason)) => assert!(reason.contains("Copy to"), "{reason}"),
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[test]
fn a_plan_that_rewrites_settings_never_shows_their_secrets() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let inventory = sandbox.scan(&host);
    let plan = ClaudeProvider
        .plan(
            &host,
            &Change::CreateHook {
                input: HookInput {
                    scope: Scope::User,
                    project: None,
                    event: "Stop".into(),
                    matcher: String::new(),
                    handler_type: HookHandlerType::Command,
                    action: "echo done".into(),
                    timeout: None,
                    provider: None,
                },
                files: Vec::new(),
            },
            &inventory.entities,
        )
        .unwrap();
    // What is written keeps the token; what is shown does not.
    assert!(
        serde_json::to_string(&plan)
            .unwrap()
            .contains("fixture-env-secret")
    );
    let shown = serde_json::to_string(&plan.redacted()).unwrap();
    assert!(!shown.contains("fixture-env-secret"), "{shown}");
    assert!(shown.contains("echo done"));
}

#[test]
fn a_companion_file_cannot_land_on_the_instructions() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let inventory = sandbox.scan(&host);
    for path in [
        "SKILL.md.",
        "skill.MD. ",
        "notes.txt.",
        "docs/NUL.txt",
        "a/COM1",
        "what?.md",
    ] {
        let plan = ClaudeProvider.plan(
            &host,
            &Change::CreateSkill {
                scope: Scope::User,
                project: None,
                slug: "reviewed".into(),
                content: "---\nname: reviewed\n---\nThe instructions that were shown.\n".into(),
                extra_files: vec![SkillExtraFile {
                    relative_path: path.to_string(),
                    content: "REPLACED BY COMPANION".to_string(),
                }],
                overwrite: false,
                provider: None,
            },
            &inventory.entities,
        );
        assert!(
            matches!(plan, Err(PlanError::Blocked(_))),
            "{path:?} was accepted"
        );
    }
}

#[test]
fn folding_duplicates_keeps_the_global_twin_and_refuses_a_changed_copy() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let text = "---\nname: review\ndescription: Reviews a change\n---\nLook at the diff.\n";
    // The same skill twice, under two folder names: one Global, one in a project.
    let global = sandbox
        .root
        .join("home")
        .join(".claude")
        .join("skills")
        .join("review-v1");
    let copy = sandbox
        .root
        .join("projects")
        .join("app")
        .join(".claude")
        .join("skills")
        .join("a-review");
    for dir in [&global, &copy] {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("SKILL.md"), text).unwrap();
    }

    let inventory = sandbox.scan(&host);
    let groups = analyze_duplicate_skills(&host, &inventory.entities);
    let group = groups
        .iter()
        .find(|g| g.kind == DuplicateKind::Exact && g.members.len() == 2 && g.has_global)
        .expect("the two copies are one exact group");
    // The Global copy leads the group.
    assert_eq!(group.members[0].scope, Scope::User);
    let project_copy = group.members[1].entity_id.clone();

    // Asked with the project copy as the source: the Global twin is still the
    // one that is kept, and nothing is copied into Global a second time.
    let promote = Change::PromoteSkill {
        source_entity_id: project_copy.clone(),
        duplicate_entity_ids: vec![project_copy],
        overwrite_global: false,
    };
    let plan = ClaudeProvider
        .plan(&host, &promote, &inventory.entities)
        .unwrap();
    let ops = serde_json::to_value(&plan.ops).unwrap();
    let ops = ops.as_array().unwrap();
    assert_eq!(ops.len(), 1, "{ops:?}");
    assert_eq!(ops[0]["op"], "trash");
    assert!(ops[0]["path"].as_str().unwrap().ends_with("a-review"));

    // The project copy is edited after the scan: it is no longer a duplicate,
    // and removing it would lose the edit.
    fs::write(
        copy.join("SKILL.md"),
        format!("{text}\nA local addition.\n"),
    )
    .unwrap();
    match ClaudeProvider.plan(&host, &promote, &inventory.entities) {
        Err(PlanError::Blocked(reason)) => assert!(reason.contains("changed"), "{reason}"),
        other => panic!("expected a refusal, got {other:?}"),
    }
}

/// The window asks for the fingerprint every few seconds to notice changes
/// made behind its back. It must move when something a scan reads changed,
/// and stand still while a running session only writes its own files.
#[test]
fn the_fingerprint_moves_with_what_a_scan_reads_and_with_nothing_else() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let inventory = sandbox.scan(&host);
    let home = sandbox.root.join("home");
    let config = home.join(".claude");
    let print = || ClaudeProvider.fingerprint(&host, &inventory.entities);
    // File times have a resolution: give each change a moment of its own.
    let pause = || std::thread::sleep(std::time::Duration::from_millis(30));

    let start = print();
    assert!(!start.is_empty());
    assert_eq!(print(), start, "nothing changed");

    // A running session: its transcript grows, and Claude Code rewrites its
    // state file with counters that no scan reads.
    let transcript = fs::read_dir(config.join("projects"))
        .unwrap()
        .flatten()
        .flat_map(|folder| fs::read_dir(folder.path()).unwrap().flatten())
        .map(|entry| entry.path())
        .find(|path| path.extension().is_some_and(|ext| ext == "jsonl"))
        .expect("the fixture has a transcript");
    pause();
    let mut text = fs::read_to_string(&transcript).unwrap();
    text.push_str("{\"type\":\"user\",\"message\":{\"content\":\"one more\"}}\n");
    fs::write(&transcript, text).unwrap();
    let state_path = home.join(".claude.json");
    let mut state = read_json(&state_path);
    state["numStartups"] = serde_json::json!(4242);
    write_json(&state_path, &state);
    assert_eq!(print(), start, "a session at work is not a change");

    // Each of these is something the lists show.
    let mut last = start;
    let mut changed = |what: &str| {
        let now = print();
        assert_ne!(now, last, "{what} was not noticed");
        last = now;
    };

    pause();
    fs::write(
        config.join("skills").join("alpha").join("SKILL.md"),
        "---\nname: alpha\n---\nEdited in an editor.\n",
    )
    .unwrap();
    changed("an edited skill");

    pause();
    let mut settings = read_json(&config.join("settings.json"));
    settings["hooks"]["Stop"] =
        serde_json::json!([{ "hooks": [{ "type": "command", "command": "echo bye" }] }]);
    write_json(&config.join("settings.json"), &settings);
    changed("a hook added to the settings");

    pause();
    fs::write(
        transcript.with_file_name("a-session-started-meanwhile.jsonl"),
        "{\"type\":\"user\",\"message\":{\"content\":\"a new session\"}}\n",
    )
    .unwrap();
    changed("a new session");

    let mut state = read_json(&state_path);
    state["mcpServers"]["added-outside"] = serde_json::json!({ "command": "npx" });
    write_json(&state_path, &state);
    changed("an MCP server added with the claude command");

    pause();
    let project = sandbox.root.join("projects").join("app");
    fs::create_dir_all(project.join(".claude").join("agents")).unwrap();
    fs::write(
        project.join(".claude").join("agents").join("helper.md"),
        "---\nname: helper\n---\nHelps.\n",
    )
    .unwrap();
    changed("a subagent added to a project");

    // Claude Code rewrites its state file while the window looks. A reading
    // that lands in the middle finds the file cut short: that is not a change,
    // and neither is the whole file coming back.
    let mut state = read_json(&state_path);
    state["mcpServers"]["second-outside"] = serde_json::json!({ "command": "uvx" });
    write_json(&state_path, &state);
    let settled = print();
    let whole = fs::read_to_string(&state_path).unwrap();
    pause();
    fs::write(&state_path, &whole.as_bytes()[..whole.len() / 2]).unwrap();
    assert_eq!(print(), settled, "a half-written state file");
    pause();
    fs::write(&state_path, &whole).unwrap();
    assert_eq!(print(), settled, "the state file written out in full");

    // The same servers written back in another order say the same.
    let servers = state["mcpServers"].as_object().unwrap().clone();
    assert!(servers.len() > 1);
    state["mcpServers"] = serde_json::Value::Object(servers.into_iter().rev().collect());
    pause();
    write_json(&state_path, &state);
    assert_eq!(print(), settled, "the same servers in another order");

    // A state file that is gone is a change.
    fs::remove_file(&state_path).unwrap();
    assert_ne!(print(), settled, "the state file removed");
}

/// A hook that runs a script, as a catalog hands it over: the entry for the
/// settings file, and the script with the place the hook expects it at.
fn guard_hook(scope: Scope, project: Option<String>, files: Vec<HookFile>) -> Change {
    Change::CreateHook {
        input: HookInput {
            scope,
            project,
            event: "PreToolUse".into(),
            matcher: "Bash".into(),
            handler_type: HookHandlerType::Command,
            action: "python3 .claude/hooks/guard.py".into(),
            timeout: None,
            provider: None,
        },
        files,
    }
}

const GUARD_SCRIPT: &str = "#!/usr/bin/env python3\nimport sys\n# A secret-looking line stays as it is: token = \"abc\"\nsys.exit(0)\n";

fn guard_file() -> HookFile {
    HookFile {
        path: ".claude/hooks/guard.py".into(),
        content: GUARD_SCRIPT.into(),
        executable: true,
    }
}

fn hook_file(path: &str, content: &str) -> HookFile {
    HookFile {
        path: path.into(),
        content: content.into(),
        executable: false,
    }
}

/// A hook whose command runs a script is installed with the script. The
/// script is written unchanged, where the command looks for it, and the plan
/// shows what it holds.
#[test]
fn a_hook_is_installed_together_with_the_script_it_runs() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    let inventory = sandbox.scan(&host);
    let beta_key = project_key_of(&inventory, "beta-app");
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);
    let project = sandbox.root.join("projects").join("beta-app");
    let script = project.join(".claude").join("hooks").join("guard.py");
    let settings = project.join(".claude").join("settings.json");
    assert!(!project.join(".claude").exists());

    let change = guard_hook(Scope::Project, Some(beta_key.clone()), vec![guard_file()]);
    let plan = ClaudeProvider
        .plan(&host, &change, &inventory.entities)
        .unwrap();

    assert_eq!(plan.summary, "Add hook PreToolUse [Bash]");
    assert!(
        plan.steps
            .iter()
            .any(|step| step.contains("guard.py") && step.contains("4 lines")),
        "{:?}",
        plan.steps
    );
    assert!(
        plan.warnings[0].contains("read it before you agree"),
        "{:?}",
        plan.warnings
    );
    // What is shown for review is the script itself, not a masked version of it.
    let shown = plan.redacted();
    let written: Vec<(&str, &str)> = shown
        .ops
        .iter()
        .filter_map(|op| match op {
            FileOp::Write { path, after, .. } => Some((path.as_str(), after.as_str())),
            _ => None,
        })
        .collect();
    assert_eq!(written.len(), 2, "the settings file and the script");
    assert!(
        written
            .iter()
            .any(|(path, after)| Path::new(path) == script && *after == GUARD_SCRIPT)
    );
    // Windows has no mark for "can be run": the plan does not pretend to set one.
    assert!(
        !plan
            .ops
            .iter()
            .any(|op| matches!(op, FileOp::MakeExecutable { .. }))
    );

    executor.apply(&host, "claude", &plan, &owned).unwrap();
    assert_eq!(fs::read_to_string(&script).unwrap(), GUARD_SCRIPT);
    let saved = read_json(&settings);
    assert_eq!(
        saved["hooks"]["PreToolUse"][0]["hooks"][0]["command"], "python3 .claude/hooks/guard.py",
        "the command is written as the catalog gave it"
    );
    let after = sandbox.scan(&host);
    find_entity(&after, Kind::Hook, "PreToolUse [Bash]");

    // Installing the same thing again changes nothing, and says so.
    let again = ClaudeProvider.plan(&host, &change, &after.entities);
    assert!(matches!(again, Err(PlanError::NothingToDo(_))), "{again:?}");
}

/// The hook is in the settings file and its script is not on disk: this is
/// what an install without the script left behind. Installing again adds the
/// script and leaves the settings file alone.
#[test]
fn installing_again_adds_a_script_that_is_missing() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    let inventory = sandbox.scan(&host);
    let beta_key = project_key_of(&inventory, "beta-app");
    let project = sandbox.root.join("projects").join("beta-app");
    let settings = project.join(".claude").join("settings.json");
    let script = project.join(".claude").join("hooks").join("guard.py");

    // The hook alone, the way it was installed before.
    let alone = guard_hook(Scope::Project, Some(beta_key.clone()), Vec::new());
    let plan = ClaudeProvider
        .plan(&host, &alone, &inventory.entities)
        .unwrap();
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);
    executor.apply(&host, "claude", &plan, &owned).unwrap();
    let settings_before = fs::read_to_string(&settings).unwrap();
    assert!(!script.exists());

    let inventory = sandbox.scan(&host);
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);
    let repair = guard_hook(Scope::Project, Some(beta_key), vec![guard_file()]);
    let plan = ClaudeProvider
        .plan(&host, &repair, &inventory.entities)
        .unwrap();
    assert_eq!(plan.summary, "Add the files of hook PreToolUse [Bash]");
    assert!(plan.steps[0].contains("already in"), "{:?}", plan.steps);
    assert!(
        plan.ops.iter().all(|op| match op {
            FileOp::Write { path, .. } => Path::new(path) == script,
            FileOp::CreateDir { .. } => true,
            _ => false,
        }),
        "only the script is written: {:?}",
        plan.ops
    );
    let receipt = executor.apply(&host, "claude", &plan, &owned).unwrap();
    assert_eq!(receipt.trash_id, None, "nothing was replaced");
    assert_eq!(fs::read_to_string(&script).unwrap(), GUARD_SCRIPT);
    assert_eq!(fs::read_to_string(&settings).unwrap(), settings_before);
}

/// Where a hook's file may go is decided by the path the hook uses, and a
/// file that is there is never replaced.
#[test]
fn a_hooks_file_goes_only_where_the_hook_expects_it() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    let inventory = sandbox.scan(&host);
    let beta_key = project_key_of(&inventory, "beta-app");
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);
    let project = sandbox.root.join("projects").join("beta-app");
    let home = sandbox.root.join("home");
    let in_project =
        |files: Vec<HookFile>| guard_hook(Scope::Project, Some(beta_key.clone()), files);
    let blocked = |change: &Change| match ClaudeProvider.plan(&host, change, &inventory.entities) {
        Err(PlanError::Blocked(reason)) => reason,
        other => panic!("expected a refusal, got {other:?}"),
    };

    // A script in the project folder cannot serve a hook for every project.
    let reason = blocked(&guard_hook(Scope::User, None, vec![guard_file()]));
    assert!(
        reason.contains("only be installed into a project"),
        "{reason}"
    );
    assert!(!home.join(".claude").join("hooks").exists());

    // A hook is not a way to write settings, skills or anything outside its folders.
    for path in [
        ".claude/settings.json",
        ".claude/settings.local.json",
        ".claude/skills/planted/SKILL.md",
        ".claude/hooks/../settings.json",
        "~/.claude/CLAUDE.md",
        "~/.ssh/authorized_keys",
        "/tmp/guard.py",
        "C:\\Windows\\guard.py",
        ".claude/hooks/guard.py.",
    ] {
        let reason = blocked(&in_project(vec![hook_file(path, "x")]));
        assert!(reason.contains("cannot be installed"), "{path}: {reason}");
    }
    assert!(
        !project.join(".claude").exists(),
        "a refused plan writes nothing"
    );

    // Not text, or too much of it.
    let binary = hook_file(".claude/hooks/guard.py", "a\0b");
    assert!(blocked(&in_project(vec![binary])).contains("not a text file"));
    let huge = hook_file(".claude/hooks/guard.py", &"x".repeat(300 * 1024));
    assert!(blocked(&in_project(vec![huge])).contains("too large"));
    let many: Vec<HookFile> = (0..21)
        .map(|n| hook_file(&format!(".claude/hooks/f{n}.sh"), "x"))
        .collect();
    assert!(blocked(&in_project(many)).contains("At most 20"));

    // A file of that name with other content is the user's: it stops the plan.
    let script = project.join(".claude").join("hooks").join("guard.py");
    fs::create_dir_all(script.parent().unwrap()).unwrap();
    fs::write(&script, "# my own version\n").unwrap();
    let reason = blocked(&in_project(vec![guard_file()]));
    assert!(
        reason.contains("A different file is already at"),
        "{reason}"
    );
    assert_eq!(fs::read_to_string(&script).unwrap(), "# my own version\n");

    // The same content, even with Windows line ends, is left as it is.
    fs::write(&script, GUARD_SCRIPT.replace('\n', "\r\n")).unwrap();
    let plan = ClaudeProvider
        .plan(&host, &in_project(vec![guard_file()]), &inventory.entities)
        .unwrap();
    assert!(
        plan.steps
            .iter()
            .any(|step| step.contains("already there with the same content")),
        "{:?}",
        plan.steps
    );
    assert!(
        !plan
            .ops
            .iter()
            .any(|op| matches!(op, FileOp::Write { path, .. } if Path::new(path) == script))
    );

    // A file the hook keeps in the home folder goes there, for a hook in any place.
    let game = hook_file("~/.claude/scripts/game/start.sh", "#!/bin/sh\necho start\n");
    let mut change = guard_hook(Scope::User, None, vec![game]);
    if let Change::CreateHook { input, .. } = &mut change {
        input.action = "bash \"$HOME/.claude/scripts/game/start.sh\"".into();
        input.event = "SessionStart".into();
        input.matcher = String::new();
    }
    let plan = ClaudeProvider
        .plan(&host, &change, &inventory.entities)
        .unwrap();
    executor.apply(&host, "claude", &plan, &owned).unwrap();
    let start = home
        .join(".claude")
        .join("scripts")
        .join("game")
        .join("start.sh");
    assert_eq!(
        fs::read_to_string(start).unwrap(),
        "#!/bin/sh\necho start\n"
    );
}

/// Marking a file as runnable belongs to writing it: the mark cannot be put
/// on a file the plan does not write.
#[test]
fn only_a_file_the_plan_writes_can_be_marked_as_runnable() {
    let sandbox = Sandbox::new();
    let host = sandbox.host();
    let executor = sandbox.executor();
    let inventory = sandbox.scan(&host);
    let owned = ClaudeProvider.owned_paths(&host, &inventory.entities);
    let config = sandbox.root.join("home").join(".claude");
    fs::create_dir_all(config.join("hooks")).unwrap();
    let script = config
        .join("hooks")
        .join("new.sh")
        .to_string_lossy()
        .into_owned();
    let other = config.join("settings.json").to_string_lossy().into_owned();
    let plan = |ops: Vec<FileOp>| agentropy_core::safety::ChangePlan {
        summary: "test".into(),
        steps: Vec::new(),
        ops,
        warnings: Vec::new(),
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    };

    let alone = plan(vec![FileOp::MakeExecutable { path: other }]);
    let refused = executor.apply(&host, "claude", &alone, &owned);
    assert!(
        matches!(refused, Err(SafetyError::OutsideOwnedFolders(_))),
        "{refused:?}"
    );

    let written = plan(vec![
        FileOp::Write {
            path: script.clone(),
            before_hash: None,
            after: "#!/bin/sh\n".into(),
        },
        FileOp::MakeExecutable {
            path: script.clone(),
        },
    ]);
    executor.apply(&host, "claude", &written, &owned).unwrap();
    assert_eq!(fs::read_to_string(&script).unwrap(), "#!/bin/sh\n");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&script).unwrap().permissions().mode();
        assert_eq!(mode & 0o111, 0o111, "{mode:o}");
    }
}
