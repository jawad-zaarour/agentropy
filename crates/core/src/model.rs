//! The tool-neutral data model shared by every provider and by the UI.
//!
//! TypeScript types are generated from these definitions by `cargo test`
//! (see `.cargo/config.toml`), so the UI cannot drift from the core.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// What an item is.
#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum Kind {
    Project,
    Session,
    Memory,
    Skill,
    Command,
    Agent,
    Hook,
    McpServer,
    Plugin,
    Setting,
}

impl Kind {
    pub const ALL: [Kind; 10] = [
        Kind::Project,
        Kind::Session,
        Kind::Memory,
        Kind::Skill,
        Kind::Command,
        Kind::Agent,
        Kind::Hook,
        Kind::McpServer,
        Kind::Plugin,
        Kind::Setting,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Project => "project",
            Kind::Session => "session",
            Kind::Memory => "memory",
            Kind::Skill => "skill",
            Kind::Command => "command",
            Kind::Agent => "agent",
            Kind::Hook => "hook",
            Kind::McpServer => "mcp-server",
            Kind::Plugin => "plugin",
            Kind::Setting => "setting",
        }
    }
}

/// Where an item is defined. Higher tiers usually override lower ones.
#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum Scope {
    /// Set by an administrator; read-only for us.
    Managed,
    /// The user's global configuration.
    User,
    /// Checked into a project.
    Project,
    /// Per-project but private to this machine.
    ProjectLocal,
    /// Shipped by an installed plugin or extension.
    Plugin,
    /// Bundled with the tool itself.
    Builtin,
}

#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum Status {
    Active,
    Disabled,
    /// Overridden by a same-named item in a higher scope.
    Shadowed,
    /// Points at something that does not exist.
    Broken,
    /// Left behind: its project folder or owner is gone.
    Orphaned,
}

#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum Relation {
    Contains,
    Provides,
    Uses,
    Imports,
    Overrides,
}

/// The file an item comes from, plus an optional JSON pointer inside it.
#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Source {
    pub path: String,
    pub pointer: Option<String>,
}

/// One discovered item: a skill, a session, an MCP server, and so on.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Entity {
    /// Derived from kind + source, not from the provider, so that a file read
    /// by several tools is reported once and lists all of them in `consumers`.
    pub id: String,
    /// The provider that reported it first.
    pub provider: String,
    pub kind: Kind,
    pub scope: Scope,
    pub name: String,
    pub description: Option<String>,
    pub source: Source,
    /// Normalised project path key (see [`crate::paths::project_key`]).
    pub project: Option<String>,
    /// Every tool surface that reads this item, e.g. `claude-code`.
    pub consumers: Vec<String>,
    pub status: Status,
    #[ts(type = "number")]
    pub size_bytes: u64,
    #[ts(type = "number | null")]
    pub modified_ms: Option<i64>,
    /// Sensitive items are listed but their content is never shown.
    pub sensitive: bool,
    /// Tool-specific extras, rendered generically by the UI.
    #[ts(type = "Record<string, unknown>")]
    pub attrs: serde_json::Value,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Edge {
    pub from: String,
    pub to: String,
    pub rel: Relation,
}

#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum Level {
    Info,
    Warn,
    Error,
}

/// Something the scan could not understand or wants the user to know.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Diagnostic {
    pub level: Level,
    pub provider: String,
    pub message: String,
    pub path: Option<String>,
}

/// Disk use of one top-level folder or file belonging to a tool surface.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DiskEntry {
    pub surface: String,
    pub label: String,
    pub path: String,
    #[ts(type = "number")]
    pub bytes: u64,
    #[ts(type = "number")]
    pub files: u64,
}

/// What one provider found.
#[derive(Default, Clone, Debug)]
pub struct Scan {
    pub entities: Vec<Entity>,
    pub edges: Vec<Edge>,
    pub diagnostics: Vec<Diagnostic>,
    pub disk: Vec<DiskEntry>,
}

#[derive(Default, Clone, Debug)]
pub struct ScanRequest {
    /// Skip transcript parsing (the slow part) and list everything else.
    pub skip_sessions: bool,
}

/// Whether an operation is supported for an item kind.
#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "support", rename_all = "kebab-case")]
#[ts(export)]
pub enum Support {
    Yes,
    No { reason: String },
    Experimental { note: String },
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KindCapability {
    pub kind: Kind,
    pub read: Support,
    pub create: Support,
    pub edit: Support,
    pub delete: Support,
    /// Where a new item of this kind is written for every project, as a
    /// path to show: `~/.codex/agents`. Left out when the interface has its
    /// own words for it, or when there is no such place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub user_place: Option<String>,
    /// The same inside a project, from the project's folder: `.codex/agents`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project_place: Option<String>,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Capabilities {
    pub kinds: Vec<KindCapability>,
    /// The moments a hook of this tool can run at, by the tool's own names.
    /// Empty when hooks cannot be added for it here.
    #[serde(default)]
    pub hook_events: Vec<String>,
    /// What a hook of this tool can be: a command, and for some tools more.
    #[serde(default)]
    pub hook_handlers: Vec<HookHandlerType>,
}

/// A separately installed front end of a tool family, e.g. the Claude Code CLI
/// and the Claude desktop app.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SurfaceInfo {
    pub id: String,
    pub name: String,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProviderInfo {
    pub id: String,
    pub name: String,
    pub surfaces: Vec<SurfaceInfo>,
    pub docs_url: String,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SurfaceDetection {
    pub surface: String,
    pub installed: bool,
    pub version: Option<String>,
    pub roots: Vec<String>,
    pub notes: Vec<String>,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Detection {
    pub surfaces: Vec<SurfaceDetection>,
}

/// Content of one item, loaded on demand.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Body {
    pub text: String,
    /// `markdown`, `json` or `text`.
    pub language: String,
    pub truncated: bool,
    /// True when secret-looking values were replaced before display.
    pub masked: bool,
    /// Optimistic concurrency hash for editable text files.
    pub content_hash: Option<String>,
    /// True when the item can be edited directly in the editor.
    pub editable: bool,
    /// Explanation shown when editing is disabled.
    pub readonly_reason: Option<String>,
}

/// Which end of a conversation a page is read from. The numbers are places
/// a page gave before (`offset`, `next_offset`): each tool counts them its
/// own way, in bytes or in entries.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionFrom {
    /// Forward, from this place on.
    Start(u64),
    /// The page that ends at this place, or at the end of the conversation.
    End(Option<u64>),
}

/// A window into long content such as a transcript.
#[derive(Clone, Copy, Debug)]
pub struct Page {
    pub offset: u64,
    pub limit: u64,
}

impl Page {
    pub fn first() -> Page {
        Page {
            offset: 0,
            limit: 512 * 1024,
        }
    }
}

/// Who or what one entry of a conversation comes from.
#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum TurnRole {
    /// Something the user typed. The assistant's work on it follows.
    User,
    /// Something the tool sent to the assistant in the user's place, such as
    /// the word that a background task finished. The assistant works on it as
    /// it does on a prompt, but nobody typed it.
    Notice,
    /// Text the assistant wrote.
    Assistant,
    /// A tool the assistant called, with the beginning of what came back.
    Tool,
    /// Not part of the conversation proper: a note the tool injected, the
    /// summary a compaction left, a mark that the assistant was thinking, a
    /// record that was too large to show.
    Note,
    /// The assistant finished its work on a prompt. `duration_ms` is how long
    /// the tool itself says that took.
    Done,
}

/// The tokens one response of the model used, as the transcript records them.
#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TurnTokens {
    /// Sent to the model and not read from its cache.
    pub input: u32,
    /// Written by the model, thinking included.
    pub output: u32,
    /// Sent to the model and read from its cache.
    pub cache_read: u32,
    /// Sent to the model and added to its cache.
    pub cache_write: u32,
}

/// One entry of a conversation, shortened for reading.
#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SessionTurn {
    pub role: TurnRole,
    /// For a tool: its name. For a note or a notice: what kind it is.
    pub label: Option<String>,
    /// What was said. For a tool: a short summary of what it was given.
    pub text: String,
    /// How many characters of `text` were left out to keep the page short.
    pub omitted: u32,
    /// For a tool: the beginning of what it returned.
    pub result: Option<String>,
    /// How many characters of `result` were left out.
    pub result_omitted: u32,
    /// For a tool: it reported an error. For text of the assistant: it is an
    /// error the model's service answered with.
    pub failed: bool,
    /// When the record was written, as the transcript gives it. For a tool:
    /// when it was called. For text and thoughts: when they were complete.
    pub timestamp: Option<String>,
    /// For a tool: when what it returned was written down.
    pub ended: Option<String>,
    /// For the end of the work on a prompt: how long the tool says it took.
    /// For a thought: how long the model says it thought.
    #[ts(type = "number | null")]
    pub duration_ms: Option<u64>,
    /// On the last entry of one response of the model: what that response used.
    pub tokens: Option<TurnTokens>,
}

/// One page of a conversation: a run of whole lines of its transcript.
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SessionPage {
    pub turns: Vec<SessionTurn>,
    /// Where this page starts in the transcript. Reading from the end, the
    /// page before this one ends here; zero means there is none.
    #[ts(type = "number")]
    pub offset: u64,
    /// Where the page after this one starts. `None` at the end of the transcript.
    #[ts(type = "number | null")]
    pub next_offset: Option<u64>,
    /// The size of the transcript when the page was read.
    #[ts(type = "number")]
    pub total_bytes: u64,
    /// True when something that looked like a secret was replaced.
    pub masked: bool,
    /// Lines that are not valid JSON, and were passed over.
    pub skipped_lines: u32,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WatchPath {
    pub path: String,
    pub recursive: bool,
    pub kinds: Vec<Kind>,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RunningInstance {
    pub surface: String,
    #[ts(type = "number")]
    pub pid: u32,
    pub project: Option<String>,
    pub session_id: Option<String>,
    pub status: Option<String>,
    /// False when the signal is a heuristic (pid file, lock file, process scan).
    pub official: bool,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Template {
    pub id: String,
    pub kind: Kind,
    pub name: String,
    pub description: String,
}

#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum DuplicateKind {
    /// Byte-for-byte identical skill folders across multiple locations.
    Exact,
    /// Same skill name in multiple locations with differing content.
    NameConflict,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DuplicateSkillMember {
    pub entity_id: String,
    pub name: String,
    pub scope: Scope,
    pub project: Option<String>,
    pub project_name: Option<String>,
    pub source_path: String,
    #[ts(type = "number")]
    pub size_bytes: u64,
    pub content_hash: String,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DuplicateSkillGroup {
    pub id: String,
    pub skill_name: String,
    pub slug: String,
    pub kind: DuplicateKind,
    pub has_global: bool,
    pub global_entity_id: Option<String>,
    pub global_matches: bool,
    #[ts(type = "number")]
    pub wasted_bytes: u64,
    pub members: Vec<DuplicateSkillMember>,
    pub preview_text: String,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SkillDiff {
    pub left_id: String,
    pub right_id: String,
    pub left_label: String,
    pub right_label: String,
    pub identical: bool,
    pub diff_lines: Vec<String>,
}

#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum McpTransport {
    Stdio,
    Http,
    Sse,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct McpSecretKey {
    pub key: String,
    pub masked_preview: String,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct McpEditDraft {
    pub entity_id: String,
    pub name: String,
    pub scope: Scope,
    pub project: Option<String>,
    pub transport: McpTransport,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub url: Option<String>,
    pub env_keys: Vec<McpSecretKey>,
    pub header_keys: Vec<McpSecretKey>,
}

#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum HookHandlerType {
    Command,
    Http,
    Prompt,
    Agent,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HookInput {
    /// The tool the hook is for. Left out: Claude, or the tool of the hook being changed.
    #[serde(default)]
    #[ts(optional)]
    pub provider: Option<String>,
    pub scope: Scope,
    pub project: Option<String>,
    pub event: String,
    pub matcher: String,
    pub handler_type: HookHandlerType,
    pub action: String,
    #[ts(type = "number | null")]
    pub timeout: Option<u32>,
}

#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum CatalogKind {
    Skill,
    Agent,
    Hook,
    /// A plugin: several skills, subagents, hooks and servers installed as one.
    Plugin,
}

#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum CatalogSource {
    WebRegistry,
    Github,
    /// A plugin marketplace, as the tool itself lists it.
    Marketplace,
}

/// The tool family a catalog entry is for, when nothing says otherwise.
pub(crate) fn default_catalog_provider() -> String {
    "claude".to_string()
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogItem {
    pub id: String,
    pub kind: CatalogKind,
    pub name: String,
    pub slug: String,
    pub description: String,
    pub author: String,
    pub category: String,
    #[ts(type = "number | null")]
    pub installs: Option<u64>,
    pub tags: Vec<String>,
    pub source: CatalogSource,
    pub source_url: Option<String>,
    pub download_url: Option<String>,
    pub content: Option<String>,
    pub hook_preset: Option<HookInput>,
    /// The tool family the entry is for (`claude`). An entry is installed by
    /// that tool's provider, so another tool's catalog can sit beside this one.
    #[serde(default = "default_catalog_provider")]
    pub provider: String,
    /// The version on offer, when the source names one.
    #[serde(default)]
    pub version: Option<String>,
}

/// What is known about a plugin before it is installed.
#[derive(Serialize, Deserialize, TS, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PluginDetail {
    /// `name@marketplace`: what the tool installs it as.
    pub plugin_id: String,
    pub marketplace: String,
    pub version: Option<String>,
    /// The commit the marketplace pins the plugin to, when it pins one.
    pub commit: Option<String>,
    pub author: Option<String>,
    pub homepage: Option<String>,
    pub license: Option<String>,
    /// The hooks it brings, each as "event: what it runs".
    pub hooks: Vec<String>,
    /// The MCP servers it brings, each as "name: what it starts".
    pub mcp_servers: Vec<String>,
    /// True when the plugin's files could be looked at. False means the two
    /// lists above are empty because nothing is known, not because it brings none.
    pub inspected: bool,
    /// What the user should know before installing.
    pub notes: Vec<String>,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SkillExtraFile {
    /// Validated relative POSIX path inside the skill folder (e.g. `references/rest-api.md`).
    pub relative_path: String,
    pub content: String,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogCompanionFile {
    pub relative_path: String,
    pub download_url: String,
    #[ts(type = "number | null")]
    pub size_bytes: Option<u64>,
}

/// A file a catalog hook needs beside its entry in a settings file: the
/// script its command runs.
#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogHookFile {
    /// Where the hook expects the file, as its command writes it:
    /// `.claude/hooks/guard.py` in the project, `~/.claude/scripts/guard.sh`
    /// in the home folder.
    pub relative_path: String,
    pub download_url: String,
    #[ts(type = "number | null")]
    pub size_bytes: Option<u64>,
    /// Whether it is marked as a program that can be run (macOS and Linux).
    pub executable: bool,
}

/// A file that is written together with a hook, with its content.
#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HookFile {
    /// Where the hook expects it: `.claude/hooks/guard.py`, or
    /// `~/.claude/scripts/guard.sh` for the home folder.
    pub path: String,
    pub content: String,
    #[serde(default)]
    pub executable: bool,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogDetail {
    pub content: Option<String>,
    pub description: Option<String>,
    pub source_url: Option<String>,
    pub hook_preset: Option<HookInput>,
    pub companion_files: Vec<CatalogCompanionFile>,
    /// The files a hook's command runs, to be installed with it.
    #[serde(default)]
    pub hook_files: Vec<CatalogHookFile>,
    /// What the user should know about a hook's files before installing: one
    /// that the command names and the catalog does not provide, say.
    #[serde(default)]
    pub hook_notes: Vec<String>,
    /// For a plugin: what is known about it before it is installed.
    #[serde(default)]
    pub plugin: Option<PluginDetail>,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogSearchResult {
    pub items: Vec<CatalogItem>,
    pub online_error: Option<String>,
    /// True when every source for the question was asked. A search that only
    /// looks at what is already in memory (while the user types) says false
    /// when a source that has to be fetched was left out.
    #[serde(default = "yes")]
    pub complete: bool,
}

fn yes() -> bool {
    true
}
