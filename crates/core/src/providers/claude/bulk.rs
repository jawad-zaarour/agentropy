//! One plan for several deletions.
//!
//! Tidying up means removing many things at once: sixty old sessions, the
//! records of five projects whose folders are gone. Each item is planned
//! exactly as it would be on its own, with the same refusals, and the plans
//! are joined: one thing to read, one confirmation, one trash entry that
//! puts everything back.
//!
//! An item that cannot be removed (a session that is open, a skill that comes
//! with a plugin) does not stop the others. It is left out, and the plan says
//! so with the reason. Two kinds of plan are never joined:
//!
//! - one that rewrites a settings file (a hook): two such plans for the same
//!   file would each start from the file as it is now, and the second would
//!   undo the first;
//! - one that asks for a typed confirmation: that question belongs to one
//!   item and is asked for it alone.

use std::collections::BTreeMap;
use std::path::Path;

use super::Own;
use super::layout::PROVIDER;
use super::plan_delete_one;
use crate::fsutil::dir_stats;
use crate::host::Host;
use crate::model::{Entity, Kind};
use crate::paths::project_key;
use crate::safety::{ChangePlan, FileOp, PlanError, TRASH_DAYS};

/// More than this is planned in several goes: the plan is read by a person.
const MAX_ITEMS: usize = 500;

fn one(kind: Kind) -> &'static str {
    match kind {
        Kind::Project => "project",
        Kind::Session => "session",
        Kind::Memory => "memory file",
        Kind::Skill => "skill",
        Kind::Command => "command",
        Kind::Agent => "subagent",
        Kind::Hook => "hook",
        Kind::McpServer => "MCP server",
        Kind::Plugin => "plugin",
        Kind::Setting => "settings file",
    }
}

fn many(kind: Kind) -> &'static str {
    match kind {
        Kind::Memory => "memory files",
        Kind::Setting => "settings files",
        Kind::Project => "projects",
        Kind::Session => "sessions",
        Kind::Skill => "skills",
        Kind::Command => "commands",
        Kind::Agent => "subagents",
        Kind::Hook => "hooks",
        Kind::McpServer => "MCP servers",
        Kind::Plugin => "plugins",
    }
}

fn megabytes(bytes: u64) -> String {
    const KB: u64 = 1024;
    if bytes < KB {
        format!("{bytes} B")
    } else if bytes < KB * KB {
        format!("{:.0} KB", bytes as f64 / KB as f64)
    } else if bytes < KB * KB * KB {
        format!("{:.1} MB", bytes as f64 / (KB * KB) as f64)
    } else {
        format!("{:.2} GB", bytes as f64 / (KB * KB * KB) as f64)
    }
}

/// Why a plan cannot be joined with others, if it cannot.
fn stands_alone(entity: &Entity, plan: &ChangePlan) -> Option<String> {
    if plan.confirm_word.is_some() {
        return Some("it asks for a typed confirmation, so it is removed on its own".to_string());
    }
    let rewrites = plan.ops.iter().any(|op| {
        matches!(
            op,
            FileOp::Write { .. } | FileOp::CreateDir { .. } | FileOp::CopyTree { .. }
        )
    });
    if rewrites {
        return Some(format!(
            "removing a {} rewrites a settings file, so it is removed on its own",
            one(entity.kind)
        ));
    }
    None
}

/// What Claude Code keeps of an item, in bytes. A project is one item for
/// every tool that works in it, and its size is the sum of theirs: here only
/// Claude Code's part counts, the part this plan removes.
fn own_bytes(entity: &Entity) -> u64 {
    match entity.attrs.get("byTool") {
        Some(shares) if entity.kind == Kind::Project => {
            shares[PROVIDER]["transcriptBytes"].as_u64().unwrap_or(0)
        }
        _ => entity.size_bytes,
    }
}

/// The file or folder an operation moves or copies into the trash.
fn kept_path(op: &FileOp) -> Option<&str> {
    match op {
        FileOp::Trash { path } | FileOp::Backup { path } => Some(path),
        _ => None,
    }
}

/// True when `inner` is `outer` or lies inside it. Both are path keys.
fn within(inner: &str, outer: &str) -> bool {
    inner
        .strip_prefix(outer)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

pub(super) fn plan_delete_many(
    host: &Host,
    ids: &[String],
    entities: Own<'_>,
) -> Result<ChangePlan, PlanError> {
    let mut unique: Vec<&String> = Vec::new();
    for id in ids {
        if !unique.contains(&id) {
            unique.push(id);
        }
    }
    if unique.len() > MAX_ITEMS {
        return Err(PlanError::Blocked(format!(
            "{} items are selected. Remove at most {MAX_ITEMS} at a time, so that the plan can still be read.",
            unique.len()
        )));
    }

    let mut ops: Vec<FileOp> = Vec::new();
    let mut steps: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut left_out: Vec<String> = Vec::new();
    let mut previews: Vec<String> = Vec::new();
    let mut taken: BTreeMap<Kind, usize> = BTreeMap::new();
    // The keys of the files and folders that go into the trash so far.
    let mut kept: Vec<String> = Vec::new();
    // The size of items that are not a file of their own (a server in a settings file).
    let mut loose_bytes = 0u64;
    let mut reversible = true;

    for id in unique {
        let Some(entity) = entities.iter().find(|entity| entity.id == *id) else {
            left_out.push(
                "An item is no longer in the inventory. Rescan to see what is left.".to_string(),
            );
            continue;
        };
        let label = format!("The {} {}", one(entity.kind), entity.name);
        let plan = match plan_delete_one(host, entity, entities) {
            Ok(plan) => plan,
            Err(error) => {
                left_out.push(format!("{label} is left out: {error}"));
                continue;
            }
        };
        if let Some(reason) = stands_alone(entity, &plan) {
            left_out.push(format!("{label} is left out: {reason}."));
            continue;
        }
        if !plan.ops.iter().any(|op| kept_path(op).is_some()) {
            loose_bytes += own_bytes(entity);
        }
        for op in plan.ops {
            // Two items can overlap: a session's files lie in the folder that
            // is kept for its project. What goes with a folder is not moved
            // or copied a second time: the trash would hold it twice, and
            // putting it back would find its own copy in the way.
            //
            // A folder is copied rather than moved only by the plan that
            // removes a project's records, and that plan has Claude Code
            // remove the folder afterwards. So what lies inside it goes too.
            if let Some(key) = kept_path(&op).map(|path| project_key(path, host.os)) {
                if kept.iter().any(|seen| within(&key, seen)) {
                    continue;
                }
                // The other way round: what was planned before lies inside this.
                ops.retain(|earlier| {
                    kept_path(earlier).is_none_or(|path| !within(&project_key(path, host.os), &key))
                });
                kept.retain(|seen| !within(seen, &key));
                kept.push(key);
            }
            ops.push(op);
        }
        steps.push(plan.summary);
        for warning in plan.warnings {
            if !warnings.contains(&warning) {
                warnings.push(warning);
            }
        }
        if let Some(preview) = plan.tool_preview {
            previews.push(format!("{}:\n{preview}", entity.name));
        }
        reversible &= plan.reversible;
        *taken.entry(entity.kind).or_default() += 1;
    }
    // Measured once per file or folder that is kept, so an item that lies
    // inside another selected item is not counted twice.
    let bytes = loose_bytes
        + ops
            .iter()
            .filter_map(kept_path)
            .map(|path| dir_stats(Path::new(path)).bytes)
            .sum::<u64>();

    let count: usize = taken.values().sum();
    if count == 0 {
        let reasons = if left_out.is_empty() {
            "Nothing is selected.".to_string()
        } else {
            left_out.join(" ")
        };
        return Err(PlanError::Blocked(format!(
            "None of the selected items can be removed. {reasons}"
        )));
    }

    let what = match taken.iter().next() {
        Some((kind, _)) if taken.len() == 1 && count == 1 => format!("1 {}", one(*kind)),
        Some((kind, _)) if taken.len() == 1 => format!("{count} {}", many(*kind)),
        _ => format!("{count} items"),
    };
    steps.push(format!(
        "What is removed ({}) is kept in one entry of agentropy's trash for {TRASH_DAYS} days, and can be put back from there.",
        megabytes(bytes)
    ));
    if !left_out.is_empty() {
        warnings.insert(
            0,
            format!(
                "{} of the selected items stay where they are. The reasons follow.",
                left_out.len()
            ),
        );
        warnings.extend(left_out);
    }

    Ok(ChangePlan {
        summary: format!("Delete {what}"),
        steps,
        ops,
        warnings,
        tool_preview: if previews.is_empty() {
            None
        } else {
            Some(previews.join("\n\n"))
        },
        reversible,
        confirm_word: None,
    })
}
