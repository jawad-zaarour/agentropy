//! Reading and changing the items that are files: skills, subagents,
//! commands and memory files. Every change is a plan; nothing here touches
//! the disk.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{Kit, Place, Shape, docs, find_entity, hooks, mcp};
use crate::frontmatter;
use crate::fsutil::{content_hash, dir_stats, is_portable_name, name_of, path_string, stem_of};
use crate::host::{Host, ReadError};
use crate::mask::mask_json;
use crate::model::{Body, Entity, Kind, Page, Scope, SkillExtraFile};
use crate::provider::Landing;
use crate::safety::{ChangePlan, FileOp, PlanError, RuleTarget, TRASH_DAYS};
use crate::transfer::{Portable, PortableAgent, PortableCommand, PortableMemory, PortableSkill};

/// The most of a file that is read to hand it to another tool.
const TEXT_BYTES: u64 = 1024 * 1024;

/// A name that can be a folder or a file on every system: lowercase letters,
/// digits and single hyphens.
pub(crate) fn valid_slug(raw: &str, what: &str) -> Result<String, PlanError> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(PlanError::Blocked(format!("{what} name cannot be empty.")));
    }
    if name.len() > 64 {
        return Err(PlanError::Blocked(format!(
            "{what} name must be 64 characters or fewer."
        )));
    }
    let plain = name
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if !plain || name.starts_with('-') || name.ends_with('-') || name.contains("--") {
        return Err(PlanError::Blocked(format!(
            "{what} slug '{name}' may only contain lowercase letters, digits, and single hyphens (e.g. 'code-review')."
        )));
    }
    Ok(name.to_string())
}

/// A name made into a slug where it can be: `Code Review` is `code-review`.
fn slug_of(name: &str) -> String {
    let mut slug = String::new();
    for letter in name.trim().chars() {
        if letter.is_ascii_alphanumeric() {
            slug.push(letter.to_ascii_lowercase());
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
    }
    slug.trim_end_matches('-').chars().take(64).collect()
}

/// Where a file that comes with a skill may be written, inside the skill's
/// folder. Anything that could leave the folder, replace `SKILL.md`, or land
/// somewhere else on Windows is refused.
pub(crate) fn companion_path(raw: &str) -> Result<PathBuf, PlanError> {
    let trimmed = raw.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed.len() > 180 {
        return Err(PlanError::Blocked(format!(
            "Invalid companion file path '{raw}'."
        )));
    }
    if trimmed.starts_with('/') || trimmed.contains(':') || trimmed.eq_ignore_ascii_case("skill.md")
    {
        return Err(PlanError::Blocked(format!(
            "Companion file path '{raw}' is not allowed."
        )));
    }
    let segments: Vec<&str> = trimmed.split('/').collect();
    if segments.len() > 6 {
        return Err(PlanError::Blocked(format!(
            "Companion file path '{raw}' is nested too deeply."
        )));
    }
    let mut relative = PathBuf::new();
    for segment in &segments {
        if segment.is_empty()
            || *segment == "."
            || *segment == ".."
            || segment.starts_with(".git")
            || segment.starts_with(".env")
            // `SKILL.md.` is `SKILL.md` on Windows: it would replace the
            // instructions that were shown for review.
            || !is_portable_name(segment)
        {
            return Err(PlanError::Blocked(format!(
                "Unsafe segment '{segment}' in companion file path '{raw}'."
            )));
        }
        relative.push(segment);
    }
    Ok(relative)
}

fn is_symlink(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink())
}

/// Whether an item's file may be changed or removed here.
pub(crate) fn editable(entity: &Entity) -> Result<(), String> {
    match entity.scope {
        Scope::Plugin => {
            return Err(
                "This comes with a plugin, so it is read-only. Copy it to change it.".to_string(),
            );
        }
        Scope::Managed | Scope::Builtin => {
            return Err("Managed and built-in items are read-only.".to_string());
        }
        Scope::User | Scope::Project | Scope::ProjectLocal => {}
    }
    let file = Path::new(&entity.source.path);
    let linked = entity.attrs.get("symlink").and_then(Value::as_bool) == Some(true)
        || is_symlink(file)
        || (entity.kind == Kind::Skill && file.parent().is_some_and(is_symlink));
    if linked {
        return Err("Symlinked items are read-only in agentropy.".to_string());
    }
    Ok(())
}

fn plan(summary: String) -> ChangePlan {
    ChangePlan {
        summary,
        steps: Vec::new(),
        ops: Vec::new(),
        warnings: Vec::new(),
        tool_preview: None,
        reversible: true,
        confirm_word: None,
    }
}

/// Write a file that is new, or replace one after keeping what it held.
fn put_file(
    plan: &mut ChangePlan,
    file: &Path,
    content: &str,
    overwrite: bool,
    what: &str,
) -> Result<(), PlanError> {
    let path = path_string(file);
    if file.exists() {
        if !overwrite {
            return Err(PlanError::Blocked(format!(
                "{what} already exists at {path}. Choose another name, or agree to replace it."
            )));
        }
        plan.ops.push(FileOp::Backup { path: path.clone() });
        plan.steps.push(format!(
            "Keep the current {path} in agentropy's trash for {TRASH_DAYS} days."
        ));
    } else if let Some(parent) = file.parent().filter(|parent| !parent.is_dir()) {
        plan.ops.push(FileOp::CreateDir {
            path: path_string(parent),
        });
    }
    plan.ops.push(FileOp::Write {
        path: path.clone(),
        before_hash: None,
        after: content.to_string(),
    });
    plan.steps.push(format!("Write {path}."));
    Ok(())
}

/// The text after a file's front matter.
fn body_of(text: &str) -> &str {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text.split_inclusive('\n');
    if lines.next().map(str::trim_end) != Some("---") {
        return text;
    }
    let mut offset = text.find('\n').map_or(text.len(), |at| at + 1);
    for line in lines {
        offset += line.len();
        if matches!(line.trim_end(), "---" | "...") {
            return text[offset..].trim_start_matches(['\r', '\n']);
        }
    }
    // Front matter that never closes: there is no body to speak of.
    ""
}

/// A value as a YAML scalar in double quotes, which holds any text.
fn yaml(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_default()
}

/// A subagent as a tool writes it: TOML for Codex, Markdown with front
/// matter for the others.
fn render_agent(
    extension: &str,
    name: &str,
    description: Option<&str>,
    instructions: &str,
) -> String {
    let instructions = instructions.trim();
    if extension == "toml" {
        let mut document = toml_edit::DocumentMut::new();
        document["name"] = toml_edit::value(name);
        document["description"] = toml_edit::value(description.unwrap_or(name));
        document["developer_instructions"] = toml_edit::value(format!("{instructions}\n"));
        document.to_string()
    } else {
        format!(
            "---\nname: {name}\ndescription: {}\n---\n\n{instructions}\n",
            yaml(description.unwrap_or(name))
        )
    }
}

struct ReadAgent {
    name: Option<String>,
    description: Option<String>,
    instructions: String,
    left_behind: Vec<String>,
}

/// The keys of a subagent file that say who it is; every other key is a
/// setting only its own tool understands.
const AGENT_OWN: &[&str] = &["name", "description", "developer_instructions"];

fn read_agent(file: &Path, text: &str) -> ReadAgent {
    if docs::is_toml(file) {
        let parsed = docs::parse(file, text).unwrap_or(Value::Null);
        let field = |key: &str| parsed.get(key).and_then(Value::as_str).map(str::to_string);
        ReadAgent {
            name: field("name"),
            description: field("description"),
            instructions: field("developer_instructions").unwrap_or_default(),
            left_behind: parsed
                .as_object()
                .map(|fields| {
                    fields
                        .keys()
                        .filter(|key| !AGENT_OWN.contains(&key.as_str()))
                        .cloned()
                        .collect()
                })
                .unwrap_or_default(),
        }
    } else {
        let front = frontmatter::parse(text);
        ReadAgent {
            name: front.get("name").map(str::to_string),
            description: front.get("description").map(str::to_string),
            instructions: body_of(text).to_string(),
            left_behind: front_keys(text)
                .into_iter()
                .filter(|key| !AGENT_OWN.contains(&key.as_str()))
                .collect(),
        }
    }
}

/// The top-level keys of a file's front matter, in the order written.
fn front_keys(text: &str) -> Vec<String> {
    let mut lines = text.strip_prefix('\u{feff}').unwrap_or(text).lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return Vec::new();
    }
    lines
        .take_while(|line| !matches!(line.trim_end(), "---" | "..."))
        .filter(|line| !line.starts_with([' ', '\t', '#']))
        .filter_map(|line| line.split_once(':').map(|(key, _)| key.trim().to_string()))
        .filter(|key| !key.is_empty() && !key.contains(' '))
        .collect()
}

/// A command as a tool writes it: the prompt, under its description. Every
/// tool that has commands writes them in Markdown, with `$ARGUMENTS` where
/// the user's own words go, so the prompt goes as it is.
fn render_command(description: Option<&str>, prompt: &str) -> String {
    let prompt = prompt.trim();
    match description {
        Some(description) => {
            format!("---\ndescription: {}\n---\n\n{prompt}\n", yaml(description))
        }
        None => format!("{prompt}\n"),
    }
}

fn read_command(text: &str) -> (Option<String>, String) {
    let front = frontmatter::parse(text);
    (
        front.get("description").map(str::to_string),
        body_of(text).to_string(),
    )
}

fn extension_of(place: &Place) -> &'static str {
    match place.shape {
        Shape::Files { extension, .. } => extension,
        _ => "md",
    }
}

fn shared_with(kit: &Kit, entity: &Entity) -> Option<String> {
    let own: Vec<&str> = kit
        .places
        .iter()
        .flat_map(|place| place.readers.iter().copied())
        .collect();
    let others: Vec<&str> = entity
        .consumers
        .iter()
        .map(String::as_str)
        .filter(|reader| !own.contains(reader))
        .collect();
    (!others.is_empty()).then(|| {
        format!(
            "Other tools read this too ({}): it changes for them as well.",
            others.join(", ")
        )
    })
}

// ---- creating ---------------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
pub(crate) fn create_skill(
    kit: &Kit,
    host: &Host,
    entities: &[Entity],
    scope: Scope,
    project: Option<&str>,
    slug: &str,
    content: &str,
    extra_files: &[SkillExtraFile],
    overwrite: bool,
) -> Result<ChangePlan, PlanError> {
    let slug = valid_slug(slug, "Skill")?;
    let (_, root) = kit.landing(host, Kind::Skill, scope, project, entities)?;
    let dir = root.join(&slug);
    let mut extras: Vec<(PathBuf, &str)> = Vec::with_capacity(extra_files.len());
    for extra in extra_files {
        let full = dir.join(companion_path(&extra.relative_path)?);
        if host.is_denied(&full) {
            return Err(PlanError::Blocked(format!(
                "Refusing to install credential-like companion file '{}'.",
                extra.relative_path
            )));
        }
        extras.push((full, &extra.content));
    }
    let exists = dir.exists();
    if exists && !overwrite {
        return Err(PlanError::Blocked(format!(
            "Skill '{slug}' already exists at {}. Choose another name, or agree to replace it.",
            path_string(&dir)
        )));
    }

    let mut plan = plan(format!(
        "{} skill {slug} for {}",
        if exists { "Replace" } else { "Create" },
        kit.name
    ));
    let folder = path_string(&dir);
    if exists {
        // The folder as it is goes to the trash: files of the old skill that
        // the new one does not have would otherwise stay behind.
        plan.ops.push(FileOp::Trash {
            path: folder.clone(),
        });
        plan.steps.push(format!(
            "Move the current {folder} to agentropy's trash for {TRASH_DAYS} days."
        ));
    }
    plan.ops.push(FileOp::CreateDir {
        path: folder.clone(),
    });
    plan.ops.push(FileOp::Write {
        path: path_string(&dir.join("SKILL.md")),
        before_hash: None,
        after: content.to_string(),
    });
    plan.steps
        .push(format!("Write the skill's instructions to {folder}."));
    for (file, text) in &extras {
        plan.ops.push(FileOp::Write {
            path: path_string(file),
            before_hash: None,
            after: (*text).to_string(),
        });
    }
    if !extras.is_empty() {
        plan.steps.push(format!(
            "Write {} file(s) that come with it into the same folder.",
            extras.len()
        ));
    }
    plan.warnings.push(format!(
        "{} finds a new skill when its next session starts.",
        kit.name
    ));
    Ok(plan)
}

/// A new subagent. `content` is what the form writes: Markdown with a name
/// and a description in its front matter. It is written in the tool's own form.
#[allow(clippy::too_many_arguments)]
pub(crate) fn create_agent(
    kit: &Kit,
    host: &Host,
    entities: &[Entity],
    scope: Scope,
    project: Option<&str>,
    slug: &str,
    content: &str,
    overwrite: bool,
) -> Result<ChangePlan, PlanError> {
    let slug = valid_slug(slug, "Subagent")?;
    let (place, root) = kit.landing(host, Kind::Agent, scope, project, entities)?;
    let extension = extension_of(place);
    let read = read_agent(Path::new("agent.md"), content);
    if read.instructions.trim().is_empty() {
        return Err(PlanError::Blocked(
            "A subagent needs its instructions.".to_string(),
        ));
    }
    let text = render_agent(
        extension,
        read.name.as_deref().unwrap_or(&slug),
        read.description.as_deref(),
        &read.instructions,
    );
    let mut plan = plan(format!("Create subagent {slug} for {}", kit.name));
    put_file(
        &mut plan,
        &root.join(format!("{slug}.{extension}")),
        &text,
        overwrite,
        &format!("Subagent '{slug}'"),
    )?;
    Ok(plan)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn create_rule(
    kit: &Kit,
    host: &Host,
    entities: &[Entity],
    scope: Scope,
    project: Option<&str>,
    target: RuleTarget,
    relative_name: &str,
    content: &str,
    overwrite: bool,
) -> Result<ChangePlan, PlanError> {
    match target {
        // The tool's main memory file for the scope.
        RuleTarget::ClaudeMd => {
            let (place, file) = kit.landing(host, Kind::Memory, scope, project, entities)?;
            if !matches!(place.shape, Shape::File) {
                return Err(PlanError::Unsupported(format!(
                    "{} has no single memory file there.",
                    kit.name
                )));
            }
            let mut plan = plan(format!("Write {} for {}", name_of(&file), kit.name));
            put_file(&mut plan, &file, content, overwrite, &name_of(&file))?;
            Ok(plan)
        }
        RuleTarget::ModularRule => {
            let folder = kit
                .places
                .iter()
                .find(|place| {
                    place.kind == Kind::Memory
                        && place.scope == scope
                        && matches!(place.shape, Shape::Files { .. })
                })
                .ok_or_else(|| {
                    PlanError::Unsupported(format!(
                        "{} has no folder of rules there. Write its memory file instead.",
                        kit.name
                    ))
                })?;
            let dir = if matches!(folder.at, super::At::InProject(_)) {
                Some(super::project_dir(host, project, entities)?)
            } else {
                None
            };
            let root = folder
                .path(dir.as_deref())
                .ok_or_else(|| PlanError::Blocked("Choose a project first.".to_string()))?;
            let stem = relative_name.trim().trim_end_matches(".md");
            let plain = !stem.is_empty()
                && stem.len() <= 64
                && stem
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'));
            if !plain {
                return Err(PlanError::Blocked(format!(
                    "A rule's file name may hold letters, digits, '-' and '_'. {} keeps its rules in one folder, without folders inside it.",
                    kit.name
                )));
            }
            let mut plan = plan(format!("Create rule {stem} for {}", kit.name));
            put_file(
                &mut plan,
                &root.join(format!("{stem}.md")),
                content,
                overwrite,
                &format!("Rule '{stem}'"),
            )?;
            if let Some(note) = kit.rule_note
                && frontmatter::parse(content).get("trigger").is_none()
            {
                plan.warnings.push(note.to_string());
            }
            Ok(plan)
        }
        RuleTarget::ClaudeLocalMd => Err(PlanError::Unsupported(format!(
            "{} has no memory file that is yours alone inside a project.",
            kit.name
        ))),
    }
}

// ---- changing and removing --------------------------------------------------------------------

pub(crate) fn edit_text(
    kit: &Kit,
    entity: &Entity,
    new_text: &str,
    expected_hash: &str,
) -> Result<ChangePlan, PlanError> {
    if !matches!(
        entity.kind,
        Kind::Skill | Kind::Agent | Kind::Memory | Kind::Command
    ) {
        return Err(PlanError::Unsupported(
            "Only items that are text files (skills, subagents, commands, memory) can be edited here.".to_string(),
        ));
    }
    editable(entity).map_err(PlanError::Unsupported)?;
    let file = PathBuf::from(&entity.source.path);
    let current = fs::read_to_string(&file).map_err(|_| {
        PlanError::NothingToDo(
            "This file no longer exists on disk. Rescan and try again.".to_string(),
        )
    })?;
    if content_hash(&current) != expected_hash {
        return Err(PlanError::Blocked(
            "This file changed on disk since you opened it. Reload the item and try again."
                .to_string(),
        ));
    }
    if current == new_text {
        return Err(PlanError::NothingToDo("No changes to save.".to_string()));
    }
    if docs::is_toml(&file)
        && let Err(error) = docs::parse(&file, new_text)
    {
        return Err(PlanError::Blocked(format!(
            "This is not valid TOML, so it is not saved: {error}"
        )));
    }
    let path = path_string(&file);
    let mut plan = plan(format!("Edit {} {}", entity.kind.as_str(), entity.name));
    plan.steps = vec![
        format!("Keep a backup of the previous file in trash for {TRASH_DAYS} days."),
        format!("Write updated content to {path}."),
    ];
    plan.ops = vec![
        FileOp::Backup { path: path.clone() },
        FileOp::Write {
            path,
            before_hash: Some(expected_hash.to_string()),
            after: new_text.to_string(),
        },
    ];
    plan.warnings.extend(shared_with(kit, entity));
    Ok(plan)
}

/// What removing one file item moves to the trash.
fn trash_of(entity: &Entity) -> Result<PathBuf, PlanError> {
    editable(entity).map_err(PlanError::Unsupported)?;
    let file = PathBuf::from(&entity.source.path);
    let target = match entity.kind {
        Kind::Skill => file
            .parent()
            .map(Path::to_path_buf)
            .ok_or_else(|| PlanError::Unsupported("This skill has no folder.".to_string()))?,
        Kind::Agent | Kind::Command | Kind::Memory => file,
        _ => {
            return Err(PlanError::Unsupported(
                "This kind of item cannot be deleted in this version yet.".to_string(),
            ));
        }
    };
    if !target.exists() {
        return Err(PlanError::NothingToDo(
            "This item is no longer on disk. Rescan and try again.".to_string(),
        ));
    }
    Ok(target)
}

pub(crate) fn delete(
    kit: &Kit,
    host: &Host,
    entity: &Entity,
    entities: &[Entity],
) -> Result<ChangePlan, PlanError> {
    match entity.kind {
        Kind::McpServer => return mcp::plan_remove(kit, host, entity, entities),
        Kind::Hook => return hooks::plan_delete(kit, host, entity, entities),
        Kind::Session => return delete_session(kit, host, entity),
        Kind::Project => return delete_project(kit, host, entity, entities),
        Kind::Plugin | Kind::Setting => {
            return Err(PlanError::Unsupported(format!(
                "This cannot be removed for {} here. Remove it in {} itself.",
                kit.name, kit.name
            )));
        }
        Kind::Skill | Kind::Agent | Kind::Command | Kind::Memory => {}
    }
    let target = trash_of(entity)?;
    let path = path_string(&target);
    let mut plan = plan(format!("Delete {} {}", entity.kind.as_str(), entity.name));
    let size = if target.is_dir() {
        let stats = dir_stats(&target);
        format!("{} file(s)", stats.files)
    } else {
        "1 file".to_string()
    };
    plan.steps.push(format!(
        "Move {path} ({size}) to agentropy's trash for {TRASH_DAYS} days."
    ));
    plan.ops.push(FileOp::Trash { path });
    plan.warnings.extend(shared_with(kit, entity));
    Ok(plan)
}

/// A session written to this recently may be open in its tool.
const FRESH_MS: i64 = 2 * 60 * 1000;

/// What a session is made of on disk, ready to go to the trash. Refused for
/// one that may be open.
fn session_parts(kit: &Kit, host: &Host, session: &Entity) -> Result<Vec<PathBuf>, PlanError> {
    let files = kit.session_files.ok_or_else(|| {
        PlanError::Unsupported(format!(
            "Sessions of {} are removed in {} itself.",
            kit.name, kit.name
        ))
    })?;
    let transcript = Path::new(&session.source.path);
    if !transcript.exists() {
        return Err(PlanError::NothingToDo(
            "This session is already gone from disk. Rescan to refresh the list.".to_string(),
        ));
    }
    if let Some(modified) = crate::fsutil::modified_ms(transcript)
        && (0..FRESH_MS).contains(&(host.now_ms() - modified))
    {
        return Err(PlanError::Blocked(format!(
            "The session '{}' was written to less than two minutes ago, so it may still be open in {}. Close it there and try again shortly.",
            session.name, kit.name
        )));
    }
    Ok(files(session)
        .into_iter()
        .filter(|part| part.exists())
        .collect())
}

/// What the plan says about the tool's own list of sessions, which is left alone.
fn index_note(kit: &Kit) -> String {
    format!(
        "{} keeps a list of its sessions, which agentropy does not change. It may still show what was removed until it looks again, and opening it there will not work. Restoring from the trash brings it back.",
        kit.name
    )
}

fn trash_parts(plan: &mut ChangePlan, parts: &[PathBuf]) -> (u64, u64) {
    let (mut bytes, mut files) = (0u64, 0u64);
    for part in parts {
        if part.is_dir() {
            let stats = dir_stats(part);
            bytes += stats.bytes;
            files += stats.files;
        } else {
            bytes += crate::fsutil::file_size(part);
            files += 1;
        }
        plan.ops.push(FileOp::Trash {
            path: path_string(part),
        });
    }
    (bytes, files)
}

/// A session the tool has open now is left alone: it would write its files
/// again as soon as they were gone. Asked now, not taken from the scan.
fn refuse_open(kit: &Kit, session: &Entity) -> Result<(), PlanError> {
    if kit.session_open.is_some_and(|open| open(session)) {
        return Err(PlanError::Blocked(format!(
            "{} has the session \"{}\" open now. Close it there first.",
            kit.name, session.name
        )));
    }
    Ok(())
}

/// Move a session's own files to the trash.
fn delete_session(kit: &Kit, host: &Host, session: &Entity) -> Result<ChangePlan, PlanError> {
    refuse_open(kit, session)?;
    let parts = session_parts(kit, host, session)?;
    let mut plan = plan(format!("Delete session {}", session.name));
    let (bytes, files) = trash_parts(&mut plan, &parts);
    plan.steps.push(format!(
        "Move this session of {} ({files} file(s), {bytes} bytes) to agentropy's trash for {TRASH_DAYS} days: {}.",
        kit.name,
        parts.iter().map(|part| path_string(part)).collect::<Vec<_>>().join(", ")
    ));
    plan.warnings.push(index_note(kit));
    Ok(plan)
}

/// What this tool keeps about a project: its sessions there, and any extra
/// workspace records it tracks. The project's folder, and what other tools
/// keep about it, are not touched.
fn delete_project(
    kit: &Kit,
    host: &Host,
    project: &Entity,
    entities: &[Entity],
) -> Result<ChangePlan, PlanError> {
    let sessions: Vec<&Entity> = entities
        .iter()
        .filter(|entity| {
            entity.kind == Kind::Session
                && entity.provider == kit.provider
                && entity.project.is_some()
                && entity.project == project.project
        })
        .collect();
    let extra_ops = match kit.project_records {
        Some(collect) => collect(host, project)?,
        None => Vec::new(),
    };
    if sessions.is_empty() && extra_ops.is_empty() {
        return Err(PlanError::NothingToDo(format!(
            "{} keeps no {} of this project.",
            kit.name,
            if kit.project_records.is_some() {
                "records"
            } else {
                "sessions"
            }
        )));
    }
    for session in &sessions {
        refuse_open(kit, session)?;
    }
    let mut plan = plan(format!("Delete {}'s records of {}", kit.name, project.name));
    let mut parts = Vec::new();
    for session in &sessions {
        parts.extend(session_parts(kit, host, session)?);
    }
    let (bytes, files) = trash_parts(&mut plan, &parts);
    let extra_files = extra_ops
        .iter()
        .filter(|op| matches!(op, FileOp::Trash { .. } | FileOp::Write { .. }))
        .count();
    plan.ops.extend(extra_ops);
    if !sessions.is_empty() && extra_files > 0 {
        plan.steps.push(format!(
            "Move the {} session(s) {} keeps of this project ({files} file(s), {bytes} bytes) and its workspace records ({extra_files} file(s)) to agentropy's trash for {TRASH_DAYS} days.",
            sessions.len(),
            kit.name
        ));
    } else if !sessions.is_empty() {
        plan.steps.push(format!(
            "Move the {} session(s) {} keeps of this project ({files} file(s), {bytes} bytes) to agentropy's trash for {TRASH_DAYS} days.",
            sessions.len(),
            kit.name
        ));
    } else {
        plan.steps.push(format!(
            "Remove the workspace records {} keeps of this project ({extra_files} file(s)); backups are kept in agentropy's trash for {TRASH_DAYS} days.",
            kit.name
        ));
    }
    // The same words as every other tool's plan for a project, so that a plan
    // for several tools says it once.
    plan.steps.push(format!(
        "Your project folder ({}) and the files in it are not touched.",
        project.source.path
    ));
    plan.warnings.push(index_note(kit));
    Ok(plan)
}

/// Several items in one plan. Entries of a settings file are left out: two
/// changes to one file cannot both start from what it holds now.
pub(crate) fn delete_many(
    kit: &Kit,
    host: &Host,
    ids: &[String],
    entities: &[Entity],
) -> Result<ChangePlan, PlanError> {
    let mut whole = plan(format!("Delete {} items", ids.len()));
    for id in ids {
        let entity = find_entity(entities, id)?;
        if matches!(entity.kind, Kind::McpServer | Kind::Hook) {
            return Err(PlanError::Unsupported(
                "MCP servers and hooks are entries of a settings file: remove them one at a time."
                    .to_string(),
            ));
        }
        if entity.kind == Kind::Project && kit.project_records.is_some() {
            return Err(PlanError::Unsupported(
                "Projects with workspace records share an index file: remove them one at a time."
                    .to_string(),
            ));
        }
        let part = delete(kit, host, entity, entities)?;
        whole.steps.extend(part.steps);
        whole.ops.extend(part.ops);
        for warning in part.warnings {
            if !whole.warnings.contains(&warning) {
                whole.warnings.push(warning);
            }
        }
    }
    Ok(whole)
}

// ---- handing over -----------------------------------------------------------------------------

fn text_of(host: &Host, entity: &Entity) -> Result<String, PlanError> {
    let (text, cut) = host
        .read_text(Path::new(&entity.source.path), TEXT_BYTES)
        .map_err(|error| {
            PlanError::Blocked(format!("{} could not be read: {error}", entity.source.path))
        })?;
    if cut {
        return Err(PlanError::Unsupported(
            "This file is too large to copy to another tool.".to_string(),
        ));
    }
    Ok(text)
}

pub(crate) fn export(
    kit: &Kit,
    host: &Host,
    entity: &Entity,
    entities: &[Entity],
) -> Result<Portable, PlanError> {
    if entity.sensitive {
        return Err(PlanError::Unsupported(
            "This item is sensitive and is not copied.".to_string(),
        ));
    }
    match entity.kind {
        Kind::McpServer => Ok(Portable::Mcp(mcp::export(kit, host, entity, entities)?)),
        Kind::Hook => Ok(Portable::Hook(hooks::export(kit, host, entity, entities)?)),
        _ => export_file(kit.provider, host, entity),
    }
}

/// An item that is a file, in the form any tool can take. `origin` is the
/// provider it comes from.
pub(crate) fn export_file(
    origin: &str,
    host: &Host,
    entity: &Entity,
) -> Result<Portable, PlanError> {
    if entity.sensitive {
        return Err(PlanError::Unsupported(
            "This item is sensitive and is not copied.".to_string(),
        ));
    }
    let file = Path::new(&entity.source.path);
    Ok(match entity.kind {
        Kind::Skill => {
            let dir = match entity.attrs.get("folder").and_then(Value::as_str) {
                Some(folder) => Path::new(folder),
                None => file.parent().ok_or_else(|| {
                    PlanError::Unsupported("This skill has no folder.".to_string())
                })?,
            };
            if is_symlink(dir) || is_symlink(file) {
                return Err(PlanError::Unsupported(
                    "A symlinked skill cannot be copied here.".to_string(),
                ));
            }
            Portable::Skill(PortableSkill {
                name: name_of(dir),
                dir: dir.to_path_buf(),
            })
        }
        Kind::Agent => {
            let text = text_of(host, entity)?;
            let read = read_agent(file, &text);
            Portable::Agent(PortableAgent {
                name: read.name.unwrap_or_else(|| entity.name.clone()),
                description: read.description,
                instructions: read.instructions,
                left_behind: read.left_behind,
                origin: origin.to_string(),
                file_text: text,
            })
        }
        Kind::Command => {
            let text = text_of(host, entity)?;
            let (description, prompt) = read_command(&text);
            Portable::Command(PortableCommand {
                name: stem_of(file),
                description,
                prompt,
                origin: origin.to_string(),
                file_text: text,
            })
        }
        Kind::Memory => Portable::Memory(PortableMemory {
            name: name_of(file),
            text: text_of(host, entity)?,
        }),
        Kind::McpServer
        | Kind::Hook
        | Kind::Project
        | Kind::Session
        | Kind::Plugin
        | Kind::Setting => {
            return Err(PlanError::Unsupported(
                "This kind of item cannot be copied.".to_string(),
            ));
        }
    })
}

/// Write something handed over (from another tool, or from another place of
/// this one) in this tool's own place and form.
pub(crate) fn import(
    kit: &Kit,
    host: &Host,
    item: &Portable,
    landing: Landing<'_>,
    entities: &[Entity],
) -> Result<ChangePlan, PlanError> {
    let slug = |what: &str| -> Result<String, PlanError> {
        match landing.new_name {
            Some(name) => valid_slug(name, what),
            None => valid_slug(&slug_of(item.name()), what),
        }
    };
    match item {
        Portable::Skill(skill) => {
            let slug = slug("Skill")?;
            let (_, root) =
                kit.landing(host, Kind::Skill, landing.scope, landing.project, entities)?;
            let to = root.join(&slug);
            if to == skill.dir {
                return Err(PlanError::NothingToDo(
                    "That is where this skill already is.".to_string(),
                ));
            }
            let exists = to.exists();
            if exists && !landing.overwrite {
                return Err(PlanError::Blocked(format!(
                    "Skill '{slug}' already exists at {}. Choose another name, or agree to replace it.",
                    path_string(&to)
                )));
            }
            let mut plan = plan(format!("Copy skill {} to {}", skill.name, kit.name));
            if exists {
                plan.ops.push(FileOp::Trash {
                    path: path_string(&to),
                });
                plan.steps.push(format!(
                    "Move the current {} to agentropy's trash for {TRASH_DAYS} days.",
                    path_string(&to)
                ));
            }
            plan.ops.push(FileOp::CopyTree {
                from: path_string(&skill.dir),
                to: path_string(&to),
            });
            plan.steps.push(format!(
                "Copy the skill's folder ({} file(s)) from {} to {}.",
                dir_stats(&skill.dir).files,
                path_string(&skill.dir),
                path_string(&to)
            ));
            plan.warnings.push(format!(
                "{} finds a new skill when its next session starts.",
                kit.name
            ));
            Ok(plan)
        }
        Portable::Agent(agent) => {
            let slug = slug("Subagent")?;
            let (place, root) =
                kit.landing(host, Kind::Agent, landing.scope, landing.project, entities)?;
            let extension = extension_of(place);
            // Inside one tool, under the same name, the file goes as it is.
            let same_form = agent.origin == kit.provider && landing.new_name.is_none();
            let text = if same_form {
                agent.file_text.clone()
            } else {
                let name = landing.new_name.unwrap_or(&agent.name);
                render_agent(
                    extension,
                    name,
                    agent.description.as_deref(),
                    &agent.instructions,
                )
            };
            let mut plan = plan(format!("Copy subagent {} to {}", agent.name, kit.name));
            put_file(
                &mut plan,
                &root.join(format!("{slug}.{extension}")),
                &text,
                landing.overwrite,
                &format!("Subagent '{slug}'"),
            )?;
            if !same_form && !agent.left_behind.is_empty() {
                plan.warnings.push(format!(
                    "Not carried over, because only the tool it comes from understands them: {}. Its name, description and instructions are.",
                    agent.left_behind.join(", ")
                ));
            }
            Ok(plan)
        }
        Portable::Command(command) => {
            let (place, root) = kit.landing(host, Kind::Command, landing.scope, landing.project, entities).map_err(|_| {
                PlanError::Unsupported(format!(
                    "{} has no custom commands. A skill does the same job there: write this one as a skill.",
                    kit.name
                ))
            })?;
            let slug = slug("Command")?;
            let extension = extension_of(place);
            let text = if command.origin == kit.provider && landing.new_name.is_none() {
                command.file_text.clone()
            } else {
                render_command(command.description.as_deref(), &command.prompt)
            };
            let mut plan = plan(format!("Copy command {} to {}", command.name, kit.name));
            put_file(
                &mut plan,
                &root.join(format!("{slug}.{extension}")),
                &text,
                landing.overwrite,
                &format!("Command '{slug}'"),
            )?;
            Ok(plan)
        }
        Portable::Memory(memory) => {
            let (place, file) =
                kit.landing(host, Kind::Memory, landing.scope, landing.project, entities)?;
            if !matches!(place.shape, Shape::File) {
                return Err(PlanError::Unsupported(format!(
                    "{} has no single memory file there.",
                    kit.name
                )));
            }
            let mut plan = plan(format!(
                "Copy {} to {} as {}",
                memory.name,
                kit.name,
                name_of(&file)
            ));
            put_file(
                &mut plan,
                &file,
                &memory.text,
                landing.overwrite,
                &name_of(&file),
            )?;
            plan.warnings.push(format!(
                "The text is copied as it is. Where it speaks of another tool by name, {} reads that too.",
                kit.name
            ));
            Ok(plan)
        }
        Portable::Mcp(server) => {
            let mut input = mcp::input_from(server, landing, kit.provider);
            // Replacing a server of that name is a change to the one that is there.
            if landing.overwrite {
                input.source_entity_id = entities
                    .iter()
                    .find(|entity| {
                        entity.kind == Kind::McpServer
                            && entity.provider == kit.provider
                            && entity.name == input.name
                            && entity.scope == landing.scope
                            && entity.project.as_deref() == landing.project
                    })
                    .map(|entity| entity.id.clone());
            }
            mcp::plan_upsert(kit, host, &input, entities)
        }
        Portable::Hook(hook) => {
            let (flavor, _) = kit.hooks_file(host, landing.scope, landing.project, entities)?;
            let input = hooks::input_from(hook, landing, flavor.moments, kit.provider, kit.name)?;
            let mut plan = hooks::plan_create(kit, host, &input, entities)?;
            plan.warnings.insert(0, hooks::HANDED_OVER.to_string());
            Ok(plan)
        }
    }
}

// ---- reading ----------------------------------------------------------------------------------

/// An item's content, to show. A settings document is never shown raw: it is
/// narrowed to the entry that is the item, with secrets masked.
pub(crate) fn read(host: &Host, entity: &Entity, page: Page) -> Result<Body, ReadError> {
    if entity.sensitive {
        return Err(ReadError::Sensitive);
    }
    let file = Path::new(&entity.source.path);
    match entity.kind {
        Kind::Session => Err(ReadError::Unsupported(
            "A conversation is read a page at a time, with the session reader, not as one text."
                .to_string(),
        )),
        Kind::Project | Kind::Plugin => Err(ReadError::Unsupported(
            "This item is a folder. Select one of the items inside it to see its content."
                .to_string(),
        )),
        Kind::Skill | Kind::Agent | Kind::Command | Kind::Memory => {
            let (text, truncated) = host.read_text(file, page.limit)?;
            let reason = if truncated {
                Some("File exceeds editor size limit.".to_string())
            } else {
                editable(entity).err()
            };
            Ok(Body {
                content_hash: (!truncated).then(|| content_hash(&text)),
                language: if docs::is_toml(file) {
                    "toml"
                } else {
                    "markdown"
                }
                .to_string(),
                text,
                truncated,
                masked: false,
                editable: reason.is_none(),
                readonly_reason: reason,
            })
        }
        Kind::Setting | Kind::Hook | Kind::McpServer => {
            let document = docs::load(host, file)?.ok_or(ReadError::NotFound)?;
            let mut fragment = match &entity.source.pointer {
                Some(pointer) => document
                    .pointer(pointer)
                    .cloned()
                    .ok_or(ReadError::NotFound)?,
                None => document,
            };
            let masked = mask_json(&mut fragment);
            let (text, language) = docs::show(file, &fragment);
            Ok(Body {
                text,
                language: language.to_string(),
                truncated: false,
                masked,
                content_hash: None,
                editable: false,
                readonly_reason: None,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_subagent_is_written_in_each_tools_form_and_reads_back_the_same() {
        let instructions =
            "Review code like an owner.\n\nNever edit files. Say \"no\" when unsure: it's fine.";
        for extension in ["toml", "md"] {
            let text = render_agent(
                extension,
                "reviewer",
                Some("Reviews: correctness, \"security\" # and tests"),
                instructions,
            );
            let read = read_agent(Path::new(&format!("reviewer.{extension}")), &text);
            assert_eq!(read.name.as_deref(), Some("reviewer"), "{text}");
            assert_eq!(
                read.description.as_deref(),
                Some("Reviews: correctness, \"security\" # and tests"),
                "{text}"
            );
            assert_eq!(read.instructions.trim(), instructions, "{text}");
            assert!(read.left_behind.is_empty(), "{:?}", read.left_behind);
        }
        // What only one tool understands is named, so the plan can say it stays behind.
        let claude = "---\nname: reviewer\ndescription: Reviews code\ntools: Read, Grep\nmodel: sonnet\n---\n\nReview.\n";
        let read = read_agent(Path::new("reviewer.md"), claude);
        assert_eq!(read.left_behind, ["tools", "model"]);
        assert_eq!(read.instructions, "Review.\n");
        let codex = "name = \"reviewer\"\ndescription = \"Reviews\"\nmodel_reasoning_effort = \"high\"\ndeveloper_instructions = \"\"\"\nReview.\n\"\"\"\n";
        let read = read_agent(Path::new("reviewer.toml"), codex);
        assert_eq!(read.left_behind, ["model_reasoning_effort"]);
        assert_eq!(read.instructions, "Review.\n");
    }

    #[test]
    fn a_command_is_read_and_written_as_it_is() {
        let claude =
            "---\ndescription: Commit with a message\n---\n\nWrite a commit for: $ARGUMENTS\n";
        let (description, prompt) = read_command(claude);
        assert_eq!(description.as_deref(), Some("Commit with a message"));
        assert_eq!(prompt, "Write a commit for: $ARGUMENTS\n");
        assert_eq!(
            render_command(description.as_deref(), &prompt),
            "---\ndescription: \"Commit with a message\"\n---\n\nWrite a commit for: $ARGUMENTS\n"
        );
        // A command without a description is its prompt and nothing else.
        assert_eq!(render_command(None, "  Just do it.  "), "Just do it.\n");
    }

    #[test]
    fn the_text_after_front_matter_is_found_or_there_is_none() {
        assert_eq!(body_of("---\nname: a\n---\n\nBody\nmore\n"), "Body\nmore\n");
        assert_eq!(
            body_of("\u{feff}---\r\nname: a\r\n---\r\n\r\nBody\r\n"),
            "Body\r\n"
        );
        assert_eq!(body_of("No front matter\n---\n"), "No front matter\n---\n");
        assert_eq!(body_of("---\nname: a\n"), "");
        assert_eq!(body_of(""), "");
        assert_eq!(
            front_keys("---\nname: a\n  nested: x\n# note\ndescription: b\n---\nbody: c\n"),
            ["name", "description"]
        );
    }

    #[test]
    fn names_and_paths_that_could_do_harm_are_refused() {
        for bad in [
            "",
            "A",
            "a b",
            "-a",
            "a-",
            "a--b",
            "../x",
            "a/b",
            &"x".repeat(65),
        ] {
            assert!(valid_slug(bad, "Skill").is_err(), "{bad:?}");
        }
        assert_eq!(
            valid_slug(" code-review-2 ", "Skill").unwrap(),
            "code-review-2"
        );
        assert_eq!(slug_of("Code Review: v2!"), "code-review-v2");
        assert_eq!(slug_of("  __x__  "), "x");

        for bad in [
            "",
            "/etc/passwd",
            "C:\\x",
            "../x",
            "a/../b",
            "SKILL.md",
            "skill.MD",
            ".git/config",
            ".env",
            "a/SKILL.md.",
            "NUL",
            "a/b/c/d/e/f/g",
        ] {
            assert!(companion_path(bad).is_err(), "{bad:?}");
        }
        assert_eq!(
            companion_path("references\\api.md").unwrap(),
            PathBuf::from("references").join("api.md")
        );
    }
}
