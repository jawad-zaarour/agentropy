//! Prints a summary of what agentropy finds on this machine: counts, sizes and
//! plugin ids only, never file contents. Handy for checking a provider without the UI:
//!
//! ```text
//! cargo run -p agentropy-core --example scan_summary
//! ```

use agentropy_core::{Host, Kind, Registry, ScanRequest, Scope, Status, scan_all};

fn main() {
    let host = match Host::system() {
        Ok(host) => host,
        Err(error) => {
            eprintln!("error: {error}");
            std::process::exit(1);
        }
    };
    // `scan_summary 3` scans three times and prints how long each took: the
    // first reads everything, the later ones show what a rescan costs.
    let repeats: usize = std::env::args()
        .nth(1)
        .and_then(|count| count.parse().ok())
        .unwrap_or(1)
        .max(1);
    let registry = Registry::builtin();
    let mut inventory = scan_all(&registry, &host, &ScanRequest::default());
    for round in 2..=repeats {
        println!("scan {}: {} ms", round - 1, inventory.duration_ms);
        inventory = scan_all(&registry, &host, &ScanRequest::default());
    }

    println!("agentropy scan summary ({} ms)", inventory.duration_ms);
    println!();
    for report in &inventory.providers {
        for surface in &report.detection.surfaces {
            let state = if surface.installed {
                "found"
            } else {
                "not found"
            };
            println!(
                "  {:<16} {state}  ({} root(s))",
                surface.surface,
                surface.roots.len()
            );
        }
    }

    println!();
    println!(
        "  {:<12} {:>6}  {:>6} {:>6} {:>6} {:>7}",
        "KIND", "TOTAL", "USER", "PROJ", "PLUGIN", "PROBLEM"
    );
    for count in &inventory.counts {
        let of_kind: Vec<_> = inventory
            .entities
            .iter()
            .filter(|e| e.kind == count.kind)
            .collect();
        let in_scope = |scope: Scope| of_kind.iter().filter(|e| e.scope == scope).count();
        let problems = of_kind
            .iter()
            .filter(|e| matches!(e.status, Status::Broken | Status::Orphaned))
            .count();
        println!(
            "  {:<12} {:>6}  {:>6} {:>6} {:>6} {:>7}",
            count.kind.as_str(),
            count.count,
            in_scope(Scope::User),
            in_scope(Scope::Project) + in_scope(Scope::ProjectLocal),
            in_scope(Scope::Plugin),
            problems,
        );
    }

    let user_skills = inventory
        .entities
        .iter()
        .filter(|e| e.kind == Kind::Skill && e.scope == Scope::User)
        .filter(|e| e.attrs.get("syncedFromAccount").is_none())
        .count();
    println!();
    println!("  personal skills (not synced, not from plugins): {user_skills}");
    println!("  relations: {}", inventory.edges.len());

    // What sessions used, as the map shows it: how many uses point at a local
    // item, and how many name something with no file on this machine.
    println!();
    println!("  USED BY SESSIONS     LINKED  NOT LOCAL");
    for (list, label) in [
        ("usedSkills", "skills"),
        ("usedMcpServers", "mcp servers"),
        ("usedAgents", "subagents"),
        ("usedPlugins", "plugins"),
    ] {
        let uses = inventory
            .entities
            .iter()
            .filter(|e| e.kind == Kind::Session)
            .filter_map(|e| e.attrs.get(list).and_then(|value| value.as_array()))
            .flatten();
        let (linked, loose): (Vec<_>, Vec<_>) = uses.partition(|entry| entry["id"].is_string());
        println!("  {label:<18} {:>8} {:>10}", linked.len(), loose.len());
    }
    let sessions_with_use = inventory
        .entities
        .iter()
        .filter(|e| e.kind == Kind::Session)
        .filter(|e| {
            ["usedSkills", "usedMcpServers", "usedAgents", "usedPlugins"]
                .iter()
                .any(|list| e.attrs.get(*list).is_some())
        })
        .count();
    println!("  sessions with any recorded use: {sessions_with_use}");

    // Plugin ids are listed so the result can be compared with the tool's own
    // `claude plugin list`.
    println!();
    println!("  PLUGINS");
    for plugin in inventory.entities.iter().filter(|e| e.kind == Kind::Plugin) {
        let id = plugin.attrs["pluginId"].as_str().unwrap_or(&plugin.name);
        println!("  {id:<44} {:?}", plugin.status);
    }

    println!();
    println!("  DISK (top 12)");
    for entry in inventory.disk.iter().take(12) {
        println!(
            "  {:<16} {:>10.1} MB  {:>7} files  {}",
            entry.surface,
            entry.bytes as f64 / 1_048_576.0,
            entry.files,
            entry.label
        );
    }
    for surface in ["claude-code", "claude-desktop"] {
        let total: u64 = inventory
            .disk
            .iter()
            .filter(|d| d.surface == surface)
            .map(|d| d.bytes)
            .sum();
        println!(
            "  {surface:<16} {:>10.1} MB  total",
            total as f64 / 1_048_576.0
        );
    }

    println!();
    println!("  DIAGNOSTICS ({})", inventory.diagnostics.len());
    for diagnostic in &inventory.diagnostics {
        println!("  [{:?}] {}", diagnostic.level, diagnostic.message);
    }
}
