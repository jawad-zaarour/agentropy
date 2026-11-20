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
    Change, Executor, McpServerInput, PlanError, RuleTarget, SafetyError, SecretFieldOp, Trash,
};
use agentropy_core::{
    CommandOutput, DuplicateKind, Entity, HookHandlerType, HookInput, Host, Inventory, Kind,
    McpTransport, Os, Page, Provider, Registry, ScanRequest, Scope, SkillExtraFile, scan_all,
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
                },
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
