//! The provider interface: one tool is one self-contained module.

use crate::catalog::{NO_PLUGINS, Reach};
use crate::host::{Host, ReadError};
use crate::model::{
    Body, Capabilities, CatalogDetail, CatalogItem, Detection, Entity, HookInput, McpEditDraft,
    Page, ProviderInfo, RunningInstance, Scan, ScanRequest, Scope, SessionFrom, SessionPage,
    Template, WatchPath,
};
use crate::providers::claude::ClaudeProvider;
use crate::providers::{antigravity, codex};
use crate::resume::Resume;
use crate::safety::{Change, ChangePlan, OwnedPaths, PlanError};
use crate::transfer::Portable;

/// Where something handed over from another tool is to go.
#[derive(Clone, Copy, Debug)]
pub struct Landing<'a> {
    pub scope: Scope,
    pub project: Option<&'a str>,
    /// The name to give it. `None`: the name it has.
    pub new_name: Option<&'a str>,
    pub overwrite: bool,
}

/// One tool (for example "Claude": the Claude Code CLI and the Claude
/// desktop app).
///
/// Providers never change anything themselves. To change something they
/// return a [`ChangePlan`]; the core's executor is the only one that acts.
pub trait Provider: Send + Sync {
    /// Id, display name and the surfaces this provider covers.
    fn info(&self) -> ProviderInfo;

    /// Which surfaces are installed, and where their data lives.
    fn detect(&self, host: &Host) -> Detection;

    /// Per item kind: can it be read, created, edited, deleted?
    fn capabilities(&self) -> Capabilities;

    /// Everything this provider can find, the inside of the project folders
    /// it names included. Must return partial results rather than fail:
    /// problems go into `Scan::diagnostics`.
    fn scan(&self, host: &Host, request: &ScanRequest) -> Scan;

    /// What this provider's own places hold inside the project folders that
    /// other tools named and this one did not. `projects` are the folders as
    /// they were recorded. A project one tool has worked in often holds what
    /// another tool reads: a skill copied to Codex shows up there even if
    /// Codex never ran in it. The folders are the other tools' to report:
    /// only what is in them is listed here.
    fn scan_projects(&self, _host: &Host, _projects: &[String]) -> Scan {
        Scan::default()
    }

    /// Heavy content on demand: a file's text.
    fn read(&self, host: &Host, entity: &Entity, page: Page) -> Result<Body, ReadError>;

    /// One page of a session's conversation, shortened and masked for reading.
    fn read_session(
        &self,
        _host: &Host,
        _entity: &Entity,
        _from: SessionFrom,
    ) -> Result<SessionPage, ReadError> {
        Err(ReadError::Unsupported(
            "Conversations of this tool cannot be read yet.".to_string(),
        ))
    }

    /// The command that resumes a session in its own tool, and the folder to
    /// run it in. Nothing is run: [`crate::terminal`] opens a terminal for it.
    fn resume(&self, _host: &Host, _entity: &Entity) -> Result<Resume, ReadError> {
        Err(ReadError::Unsupported(
            "Sessions of this tool cannot be resumed from here.".to_string(),
        ))
    }

    /// What the form for changing an MCP server starts from: names, never values.
    fn mcp_draft(
        &self,
        _host: &Host,
        _entity: &Entity,
        _entities: &[Entity],
    ) -> Result<McpEditDraft, ReadError> {
        Err(ReadError::Unsupported(
            "MCP servers of this tool cannot be changed here yet.".to_string(),
        ))
    }

    /// What the form for changing a hook starts from.
    fn hook_draft(
        &self,
        _host: &Host,
        _entity: &Entity,
        _entities: &[Entity],
    ) -> Result<HookInput, ReadError> {
        Err(ReadError::Unsupported(
            "Hooks of this tool cannot be changed here yet.".to_string(),
        ))
    }

    /// Turn a requested change into a list of operations. A dry run by
    /// design: it may ask the tool what it *would* do, but changes nothing.
    /// `entities` is the current inventory, so ids in `change` can be resolved.
    fn plan(
        &self,
        host: &Host,
        change: &Change,
        entities: &[Entity],
    ) -> Result<ChangePlan, PlanError>;

    /// One of this tool's items in a form another tool can take: what it
    /// says, without how this tool happens to write it down.
    fn export(
        &self,
        _host: &Host,
        _entity: &Entity,
        _entities: &[Entity],
    ) -> Result<Portable, PlanError> {
        Err(PlanError::Unsupported(
            "This kind of item cannot be copied to another tool yet.".to_string(),
        ))
    }

    /// The plan that writes something handed over from another tool into
    /// this tool's own place and form.
    fn import(
        &self,
        _host: &Host,
        _item: &Portable,
        _landing: Landing<'_>,
        _entities: &[Entity],
    ) -> Result<ChangePlan, PlanError> {
        Err(PlanError::Unsupported(
            "This tool cannot take this kind of item from another tool yet.".to_string(),
        ))
    }

    /// What belongs to the tool: its data folders, and the tool's own files
    /// inside the projects found by the scan. The executor refuses to copy,
    /// move or read anything else, whatever a plan says.
    fn owned_paths(&self, host: &Host, entities: &[Entity]) -> OwnedPaths;

    /// Paths to watch, and the item kinds each one invalidates.
    fn watch(&self, host: &Host) -> Vec<WatchPath>;

    /// A short text that changes when something a scan reads was changed on
    /// disk, and stays the same otherwise. Cheap enough to ask for every few
    /// seconds: it looks at sizes and times, not at content. `entities` is
    /// the last inventory, which names the project folders to look into.
    fn fingerprint(&self, _host: &Host, _entities: &[Entity]) -> String {
        String::new()
    }

    /// Live sessions, if the tool exposes any signal.
    fn running(&self, _host: &Host) -> Vec<RunningInstance> {
        Vec::new()
    }

    /// Scaffolds such as "new skill" or "new agent".
    fn templates(&self) -> Vec<Template> {
        Vec::new()
    }

    /// The plugins this tool can install that match what was typed, best
    /// first. With nothing typed: the first of its list, in the tool's own
    /// order. `reach` says whether the tool may be asked, or only what is
    /// already in memory may be searched (while the user types).
    ///
    /// Each tool lists its plugins its own way; the catalog only shows and
    /// ranks what it is given. A tool without plugins leaves this as it is.
    fn plugin_search(
        &self,
        _host: &Host,
        _query: &str,
        _reach: Reach,
    ) -> Result<Vec<CatalogItem>, String> {
        Err(NO_PLUGINS.to_string())
    }

    /// What is known about one plugin of the catalog before it is installed.
    fn plugin_detail(&self, _host: &Host, _item: &CatalogItem) -> Result<CatalogDetail, String> {
        Err(NO_PLUGINS.to_string())
    }
}

/// The set of providers agentropy knows about.
pub struct Registry {
    providers: Vec<Box<dyn Provider>>,
}

impl Registry {
    /// Every provider built into this version. The order is the order tools
    /// are shown in, and decides who lists a file that several tools read.
    pub fn builtin() -> Registry {
        Registry {
            providers: vec![
                Box::new(ClaudeProvider),
                codex::provider(),
                antigravity::provider(),
            ],
        }
    }

    pub fn with(providers: Vec<Box<dyn Provider>>) -> Registry {
        Registry { providers }
    }

    pub fn iter(&self) -> impl Iterator<Item = &dyn Provider> {
        self.providers.iter().map(|p| p.as_ref())
    }

    pub fn get(&self, id: &str) -> Option<&dyn Provider> {
        self.iter().find(|p| p.info().id == id)
    }
}
