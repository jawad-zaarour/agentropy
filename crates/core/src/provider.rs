//! The provider interface: one tool family is one self-contained module.

use crate::catalog::Reach;
use crate::host::{Host, ReadError};
use crate::model::{
    Body, Capabilities, CatalogDetail, CatalogItem, Detection, Entity, Page, ProviderInfo,
    RunningInstance, Scan, ScanRequest, Template, WatchPath,
};
use crate::providers::claude::ClaudeProvider;
use crate::safety::{Change, ChangePlan, OwnedPaths, PlanError};

/// One tool family (for example "Claude": the Claude Code CLI and the Claude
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

    /// Everything this provider can find. Must return partial results rather
    /// than fail: problems go into `Scan::diagnostics`.
    fn scan(&self, host: &Host, request: &ScanRequest) -> Scan;

    /// Heavy content on demand: a file's text, one page of a transcript.
    fn read(&self, host: &Host, entity: &Entity, page: Page) -> Result<Body, ReadError>;

    /// Turn a requested change into a list of operations. A dry run by
    /// design: it may ask the tool what it *would* do, but changes nothing.
    /// `entities` is the current inventory, so ids in `change` can be resolved.
    fn plan(
        &self,
        host: &Host,
        change: &Change,
        entities: &[Entity],
    ) -> Result<ChangePlan, PlanError>;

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
        Err("This tool has no plugins to offer.".to_string())
    }

    /// What is known about one plugin of the catalog before it is installed.
    fn plugin_detail(&self, _host: &Host, _item: &CatalogItem) -> Result<CatalogDetail, String> {
        Err("This tool has no plugins to offer.".to_string())
    }
}

/// The set of providers agentropy knows about.
pub struct Registry {
    providers: Vec<Box<dyn Provider>>,
}

impl Registry {
    /// Every provider built into this version.
    pub fn builtin() -> Registry {
        Registry {
            providers: vec![Box::new(ClaudeProvider)],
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
