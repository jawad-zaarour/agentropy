//! Live end-to-end verification of Web + GitHub catalog search, preview download,
//! and sandboxed installation for Skills, Subagents, and Hooks.
//!
//! Run manually with:
//!   cargo run -p agentropy-core --example catalog_live_test

use std::time::Instant;

use agentropy_core::catalog::{fetch_catalog_detail, fetch_skill_companions, search_catalog};
use agentropy_core::providers::claude::ClaudeProvider;
use agentropy_core::safety::{Change, Executor, Trash};
use agentropy_core::{CatalogKind, Host, Os, Provider, ScanRequest, Scope};

fn main() {
    let real_host = Host::system().expect("system host");

    // 1. Blank query -> 0 items, 0 ms
    let t0 = Instant::now();
    let blank = search_catalog(&real_host, CatalogKind::Skill, "", true);
    assert!(blank.items.is_empty(), "blank query must return 0 items");
    println!(
        "[PASS] Blank query returned {} items in {:?}",
        blank.items.len(),
        t0.elapsed()
    );

    // 2. Search "java" skills (Web Registry only — checkbox unchecked)
    let t1 = Instant::now();
    let java_web = search_catalog(&real_host, CatalogKind::Skill, "java", false);
    println!(
        "[PASS] Web search for 'java' skills returned {} items in {:?} (err={:?})",
        java_web.items.len(),
        t1.elapsed(),
        java_web.online_error
    );
    assert!(
        !java_web.items.is_empty(),
        "expected real Java skills from web registries"
    );
    for item in java_web.items.iter().take(6) {
        assert!(
            !item.slug.starts_with("javascript"),
            "javascript must never pollute 'java' search: {}",
            item.slug
        );
        assert_ne!(item.author, "agentropy curated");
        println!(
            "   -> [{}] {} (by {}, installs={:?})",
            if item.source == agentropy_core::CatalogSource::Github {
                "GITHUB"
            } else {
                "WEB"
            },
            item.slug,
            item.author,
            item.installs
        );
    }

    // 3. Search "java" skills WITH GitHub Repository Search checked
    let t2 = Instant::now();
    let java_gh = search_catalog(&real_host, CatalogKind::Skill, "java", true);
    let gh_count = java_gh
        .items
        .iter()
        .filter(|i| i.source == agentropy_core::CatalogSource::Github)
        .count();
    println!(
        "[PASS] Web + GitHub search for 'java' skills returned {} total ({} from live GitHub repos) in {:?}",
        java_gh.items.len(),
        gh_count,
        t2.elapsed()
    );

    // 4. Preview & install top Java skill (`java-springboot`) INCLUDING its `references/` folder!
    let top_skill = &java_web.items[0];
    let t3 = Instant::now();
    let skill_detail = fetch_catalog_detail(&real_host, top_skill).expect("fetch top java skill");
    let skill_md = skill_detail.content.expect("skill markdown content");
    println!(
        "[PASS] Downloaded SKILL.md for '{}' ({} bytes, {} companion files) in {:?}, source={:?}",
        top_skill.slug,
        skill_md.len(),
        skill_detail.companion_files.len(),
        t3.elapsed(),
        skill_detail.source_url
    );
    let extra_files = fetch_skill_companions(&real_host, &skill_detail.companion_files)
        .expect("fetch companions");
    println!(
        "[PASS] Downloaded {} companion file(s): {:?}",
        extra_files.len(),
        extra_files
            .iter()
            .map(|f| &f.relative_path)
            .collect::<Vec<_>>()
    );

    // 5. Search "java" subagents & fetch detail
    let t4 = Instant::now();
    let java_agents = search_catalog(&real_host, CatalogKind::Agent, "java", false);
    println!(
        "[PASS] Web search for 'java' subagents returned {} items in {:?}",
        java_agents.items.len(),
        t4.elapsed()
    );
    assert!(!java_agents.items.is_empty(), "expected java subagents");
    let top_agent = &java_agents.items[0];
    let agent_detail = fetch_catalog_detail(&real_host, top_agent).expect("fetch top java agent");
    let agent_md = agent_detail.content.expect("agent markdown");
    println!(
        "   -> Top agent: '{}' by {} ({} bytes)",
        top_agent.slug,
        top_agent.author,
        agent_md.len()
    );

    // 6. Search "build" hooks & parse remote hook JSON
    let t5 = Instant::now();
    let build_hooks = search_catalog(&real_host, CatalogKind::Hook, "build", false);
    println!(
        "[PASS] Web search for 'build' hooks returned {} items in {:?}",
        build_hooks.items.len(),
        t5.elapsed()
    );
    assert!(!build_hooks.items.is_empty(), "expected build hooks");
    let top_hook = &build_hooks.items[0];
    let hook_detail = fetch_catalog_detail(&real_host, top_hook).expect("fetch hook JSON");
    let hook_preset = hook_detail.hook_preset.expect("parsed hook preset");
    println!(
        "   -> Top hook: '{}' -> event={} matcher='{}'",
        top_hook.slug, hook_preset.event, hook_preset.matcher
    );

    // 7. Full user install flow into a disposable temp directory (never touches real ~/.claude)
    let sandbox = std::env::temp_dir().join(format!("agentropy-live-test-{}", std::process::id()));
    let home = sandbox.join("home");
    let data = sandbox.join("data");
    std::fs::create_dir_all(home.join(".claude")).unwrap();

    let sandbox_host = Host::fixture(&home, Os::current()).with_data_dir(&data);
    let provider = ClaudeProvider;
    let exec = Executor::new(Trash::new(&data));
    exec.set_read_only(false);

    let initial = provider.scan(&sandbox_host, &ScanRequest::default());
    let owned = provider.owned_paths(&sandbox_host, &initial.entities);

    for change in [
        Change::CreateSkill {
            scope: Scope::User,
            project: None,
            slug: top_skill.slug.clone(),
            content: skill_md,
            extra_files,
            overwrite: true,
            provider: None,
        },
        Change::CreateAgent {
            scope: Scope::User,
            project: None,
            slug: top_agent.slug.clone(),
            content: agent_md,
            overwrite: true,
            provider: None,
        },
        Change::CreateHook {
            input: hook_preset,
            files: Vec::new(),
        },
    ] {
        let plan = provider
            .plan(&sandbox_host, &change, &initial.entities)
            .expect("plan install");
        exec.apply(&sandbox_host, "claude", &plan, &owned)
            .expect("apply install");
    }

    let after = provider.scan(&sandbox_host, &ScanRequest::default());
    assert!(
        after
            .entities
            .iter()
            .any(|e| e.kind == agentropy_core::Kind::Skill && e.name == top_skill.slug),
        "installed skill must appear in scan"
    );
    assert!(
        after
            .entities
            .iter()
            .any(|e| e.kind == agentropy_core::Kind::Agent),
        "installed subagent must appear in scan"
    );
    assert!(
        after
            .entities
            .iter()
            .any(|e| e.kind == agentropy_core::Kind::Hook),
        "installed hook must appear in scan"
    );

    let _ = std::fs::remove_dir_all(&sandbox);
    println!(
        "[PASS] Installed skill '{}', agent '{}', and hook '{}' into sandbox and verified full rescan!",
        top_skill.slug, top_agent.slug, top_hook.slug
    );
}
