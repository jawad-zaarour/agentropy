//! Detects duplicate and conflicting skills across projects and user scope.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use super::skills::resolve_skill_dir;
use crate::fsutil::{dir_content_hash, normalize_lf};
use crate::host::{Host, ReadError};
use crate::model::{
    DuplicateKind, DuplicateSkillGroup, DuplicateSkillMember, Entity, Kind, Scope, SkillDiff,
};

const PREVIEW_LIMIT: u64 = 64 * 1024;

/// Group skills across projects/user scope into:
/// - `Exact`: 2+ copies with identical directory content hash (at least one in a project)
/// - `NameConflict`: same skill name in 2+ locations whose contents differ
pub fn analyze_duplicate_skills(host: &Host, entities: &[Entity]) -> Vec<DuplicateSkillGroup> {
    let project_names: HashMap<&str, &str> = entities
        .iter()
        .filter(|e| e.kind == Kind::Project)
        .filter_map(|e| Some((e.project.as_deref()?, e.name.as_str())))
        .collect();

    // Collect local/editable skills (exclude plugin, managed, builtin, synced).
    let skills: Vec<&Entity> = entities
        .iter()
        .filter(|e| {
            e.kind == Kind::Skill
                // A skill copied to another tool is there on purpose.
                && e.provider == super::PROVIDER
                && matches!(e.scope, Scope::User | Scope::Project | Scope::ProjectLocal)
                && e.attrs.get("syncedFromAccount").and_then(|v| v.as_bool()) != Some(true)
        })
        .collect();

    struct SkillEntry<'a> {
        entity: &'a Entity,
        slug: String,
        hash: String,
        skill_dir: PathBuf,
    }

    let mut entries: Vec<SkillEntry> = Vec::new();
    for entity in skills {
        let Ok(skill_dir) = resolve_skill_dir(entity) else {
            continue;
        };
        let hash = entity
            .attrs
            .get("contentHash")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .or_else(|| dir_content_hash(&skill_dir));
        let Some(hash) = hash else {
            continue;
        };
        let slug = skill_dir
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| entity.name.clone());
        entries.push(SkillEntry {
            entity,
            slug,
            hash,
            skill_dir,
        });
    }

    // The Global copy leads its group: it is the one that is kept, and it
    // gives the group its name.
    entries.sort_by_key(|entry| entry.entity.scope != Scope::User);

    let mut by_hash: BTreeMap<String, Vec<&SkillEntry>> = BTreeMap::new();
    for entry in &entries {
        by_hash.entry(entry.hash.clone()).or_default().push(entry);
    }

    let mut groups: Vec<DuplicateSkillGroup> = Vec::new();
    let mut exact_entity_ids = std::collections::HashSet::new();

    for (hash, group) in &by_hash {
        if group.len() < 2 {
            continue;
        }
        // Only surface groups that have at least one project copy (otherwise nothing to deduplicate).
        let project_copies: Vec<&&SkillEntry> = group
            .iter()
            .filter(|e| e.entity.scope != Scope::User)
            .collect();
        if project_copies.is_empty() {
            continue;
        }
        let first = group[0];
        let global_member = group.iter().find(|e| e.entity.scope == Scope::User);
        let preview_text = host
            .read_text(Path::new(&first.entity.source.path), PREVIEW_LIMIT)
            .map(|(text, _)| text)
            .unwrap_or_default();

        let members: Vec<DuplicateSkillMember> = group
            .iter()
            .map(|entry| {
                exact_entity_ids.insert(entry.entity.id.clone());
                DuplicateSkillMember {
                    entity_id: entry.entity.id.clone(),
                    name: entry.entity.name.clone(),
                    scope: entry.entity.scope,
                    project: entry.entity.project.clone(),
                    project_name: entry
                        .entity
                        .project
                        .as_deref()
                        .and_then(|k| project_names.get(k).copied())
                        .map(str::to_string),
                    source_path: path_string_norm(&entry.skill_dir),
                    size_bytes: entry.entity.size_bytes,
                    content_hash: entry.hash.clone(),
                }
            })
            .collect();

        let wasted_bytes = if global_member.is_some() {
            project_copies.iter().map(|e| e.entity.size_bytes).sum()
        } else {
            project_copies
                .iter()
                .skip(1)
                .map(|e| e.entity.size_bytes)
                .sum()
        };

        groups.push(DuplicateSkillGroup {
            id: format!("exact:{hash}"),
            skill_name: first.entity.name.clone(),
            slug: first.slug.clone(),
            kind: DuplicateKind::Exact,
            has_global: global_member.is_some(),
            global_entity_id: global_member.map(|g| g.entity.id.clone()),
            global_matches: global_member.is_some(),
            wasted_bytes,
            members,
            preview_text,
        });
    }

    // Same-name conflicts: skills sharing a slug/name whose hashes differ.
    let mut by_slug: BTreeMap<String, Vec<&SkillEntry>> = BTreeMap::new();
    for entry in &entries {
        by_slug
            .entry(entry.slug.to_lowercase())
            .or_default()
            .push(entry);
    }

    for (slug_key, group) in &by_slug {
        let distinct_hashes: std::collections::HashSet<&str> =
            group.iter().map(|e| e.hash.as_str()).collect();
        if distinct_hashes.len() < 2 {
            continue;
        }
        let first = group[0];
        let global_member = group.iter().find(|e| e.entity.scope == Scope::User);
        let preview_text = host
            .read_text(Path::new(&first.entity.source.path), PREVIEW_LIMIT)
            .map(|(text, _)| text)
            .unwrap_or_default();

        let members: Vec<DuplicateSkillMember> = group
            .iter()
            .map(|entry| DuplicateSkillMember {
                entity_id: entry.entity.id.clone(),
                name: entry.entity.name.clone(),
                scope: entry.entity.scope,
                project: entry.entity.project.clone(),
                project_name: entry
                    .entity
                    .project
                    .as_deref()
                    .and_then(|k| project_names.get(k).copied())
                    .map(str::to_string),
                source_path: path_string_norm(&entry.skill_dir),
                size_bytes: entry.entity.size_bytes,
                content_hash: entry.hash.clone(),
            })
            .collect();

        groups.push(DuplicateSkillGroup {
            id: format!("conflict:{slug_key}"),
            skill_name: first.entity.name.clone(),
            slug: first.slug.clone(),
            kind: DuplicateKind::NameConflict,
            has_global: global_member.is_some(),
            global_entity_id: global_member.map(|g| g.entity.id.clone()),
            global_matches: false,
            wasted_bytes: 0,
            members,
            preview_text,
        });
    }

    groups.sort_by(|a, b| {
        let rank = |k: DuplicateKind| match k {
            DuplicateKind::Exact => 0,
            DuplicateKind::NameConflict => 1,
        };
        rank(a.kind)
            .cmp(&rank(b.kind))
            .then_with(|| b.members.len().cmp(&a.members.len()))
            .then_with(|| a.skill_name.cmp(&b.skill_name))
    });
    groups
}

fn path_string_norm(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// Produce a readable line-by-line diff between two skill `SKILL.md` files.
pub fn diff_skills(
    host: &Host,
    entities: &[Entity],
    left: &Entity,
    right: &Entity,
) -> Result<SkillDiff, ReadError> {
    let (left_raw, _) = host.read_text(Path::new(&left.source.path), PREVIEW_LIMIT)?;
    let (right_raw, _) = host.read_text(Path::new(&right.source.path), PREVIEW_LIMIT)?;
    let left_norm = normalize_lf(&left_raw);
    let right_norm = normalize_lf(&right_raw);

    let project_label = |entity: &Entity| -> String {
        if entity.scope == Scope::User {
            return format!("{} (Global)", entity.name);
        }
        let proj = entity
            .project
            .as_deref()
            .and_then(|key| {
                entities
                    .iter()
                    .find(|e| e.kind == Kind::Project && e.project.as_deref() == Some(key))
                    .map(|p| p.name.as_str())
            })
            .unwrap_or("project");
        format!("{} ({proj})", entity.name)
    };

    let identical = left_norm == right_norm;
    let diff_lines = line_diff(&left_norm, &right_norm);

    Ok(SkillDiff {
        left_id: left.id.clone(),
        right_id: right.id.clone(),
        left_label: project_label(left),
        right_label: project_label(right),
        identical,
        diff_lines,
    })
}

/// Simple LCS-based line diff with `- ` / `+ ` / `  ` prefixes.
fn line_diff(left: &str, right: &str) -> Vec<String> {
    let a: Vec<&str> = left.lines().collect();
    let b: Vec<&str> = right.lines().collect();
    let (n, m) = (a.len(), b.len());
    // Guard against huge files; fallback to full before/after if very large.
    if n * m > 400_000 {
        let mut out = a.into_iter().map(|l| format!("- {l}")).collect::<Vec<_>>();
        out.extend(b.into_iter().map(|l| format!("+ {l}")));
        return out;
    }
    let mut dp = vec![vec![0usize; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i][j] = if a[i] == b[j] {
                dp[i + 1][j + 1] + 1
            } else {
                dp[i + 1][j].max(dp[i][j + 1])
            };
        }
    }
    let mut out = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if a[i] == b[j] {
            out.push(format!("  {}", a[i]));
            i += 1;
            j += 1;
        } else if dp[i + 1][j] >= dp[i][j + 1] {
            out.push(format!("- {}", a[i]));
            i += 1;
        } else {
            out.push(format!("+ {}", b[j]));
            j += 1;
        }
    }
    while i < n {
        out.push(format!("- {}", a[i]));
        i += 1;
    }
    while j < m {
        out.push(format!("+ {}", b[j]));
        j += 1;
    }
    out
}
