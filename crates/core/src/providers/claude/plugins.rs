//! Plugins: what can be installed, what one brings, and installing it.
//!
//! Claude Code knows its plugins better than a second implementation ever
//! would: which marketplaces the user has, which an organisation allows,
//! which plugin a marketplace pins to which commit. So nothing of that is
//! rebuilt here. agentropy asks Claude Code:
//!
//! - `claude plugin list --json --available` for what can be installed
//!   (<https://code.claude.com/docs/en/plugins/cli-reference.md>, read
//!   2026-11-23);
//! - `claude plugin install <name>@<marketplace> --scope <scope>` to install;
//! - `claude plugin uninstall <name>@<marketplace> --scope <scope>` to remove.
//!
//! The files Claude Code keeps about plugins (`installed_plugins.json`, its
//! marketplace clones and caches) are never written by agentropy.
//!
//! One thing is added: a look at what a plugin brings **before** it is
//! installed. Claude Code's own list says what a plugin is called and where
//! it comes from. Whether it brings hooks or servers, which run on the
//! machine with the user's permissions, is read from the plugin's files at
//! the commit the marketplace names.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

use super::Own;
use super::layout::Layout;
use super::scan::truncate;
use crate::catalog::{NOT_AT_HAND, Reach, first_of_catalog, index_of, top_hits};
use crate::fsutil::path_string;
use crate::host::Host;
use crate::mask::{mask_args, mask_url};
use crate::model::{
    CatalogDetail, CatalogItem, CatalogKind, CatalogSource, Entity, Kind, PluginDetail, Scope,
};
use crate::paths::project_key;
use crate::safety::{ChangePlan, FileOp, PlanError};
use crate::search::Index;

/// How long Claude Code's answer is kept. The list changes when a marketplace
/// is updated, not while the user types.
const LIST_TTL: Duration = Duration::from_secs(15 * 60);
/// The most that is read of one of a plugin's files.
const FILE_MAX_BYTES: u64 = 256 * 1024;
/// How many hooks or servers of one plugin are spelled out.
const MOST_LISTED: usize = 12;

const ID_PREFIX: &str = "plugin:claude:";

/// The words Claude Code shows before a plugin is installed
/// (<https://code.claude.com/docs/en/plugins/security.md>).
const TRUST_WARNING: &str = "Plugins can run code on your computer, with access to your files and shell. Make sure you trust a plugin before installing it. Anthropic does not control what a plugin contains and cannot verify that it works as intended or that it will not change.";

/// Claude Code's list, with its words cut once for searching.
struct PluginList {
    items: Vec<CatalogItem>,
    index: Index,
}

impl PluginList {
    fn of(items: Vec<CatalogItem>) -> PluginList {
        PluginList {
            index: index_of(&items),
            items,
        }
    }
}

struct Listed {
    /// Whose list it is: the folder Claude Code keeps its data in.
    config_dir: PathBuf,
    at: Instant,
    list: Arc<PluginList>,
}

static LISTED: Mutex<Option<Listed>> = Mutex::new(None);

fn cli(host: &Host) -> Result<String, String> {
    host.find_program(&Layout::resolve(host).cli_candidates, "claude")
        .ok_or_else(|| {
            "Claude Code's command (claude) was not found on this machine. Plugins are listed and installed by Claude Code itself."
                .to_string()
        })
}

/// The plugins Claude Code can install, in the order it lists them.
fn available(host: &Host, reach: Reach) -> Result<Arc<PluginList>, String> {
    let config_dir = Layout::resolve(host).config_dir;
    if !host.is_fixture()
        && let Ok(listed) = LISTED.lock()
        && let Some(listed) = listed.as_ref()
        && listed.config_dir == config_dir
        && listed.at.elapsed() < LIST_TTL
    {
        return Ok(Arc::clone(&listed.list));
    }
    if reach == Reach::AtHand {
        return Err(NOT_AT_HAND.to_string());
    }

    let program = cli(host)?;
    let output = host
        .run_in(&program, &["plugin", "list", "--json", "--available"], None)
        .map_err(|error| {
            format!("Claude Code could not be started to list its plugins: {error}")
        })?;
    if !output.success {
        let said = output.text();
        let said = said.trim();
        return Err(if said.contains("unknown option") {
            "This version of Claude Code cannot list the plugins it offers. Update Claude Code and try again."
                .to_string()
        } else {
            format!(
                "Claude Code could not list its plugins: {}",
                truncate(said, 300)
            )
        });
    }
    let list = Arc::new(PluginList::of(parse_available(&output.stdout)?));

    if !host.is_fixture()
        && let Ok(mut listed) = LISTED.lock()
    {
        *listed = Some(Listed {
            config_dir,
            at: Instant::now(),
            list: Arc::clone(&list),
        });
    }
    Ok(list)
}

/// The plugins that match what was typed, best first. With nothing typed:
/// the first of the list, in Claude Code's own order.
///
/// The list is asked for once and kept, with its words already cut, so a
/// search while typing is a walk through memory.
pub(super) fn search(host: &Host, query: &str, reach: Reach) -> Result<Vec<CatalogItem>, String> {
    let list = available(host, reach)?;
    if query.trim().is_empty() {
        return Ok(first_of_catalog(&list.items));
    }
    Ok(top_hits(&list.items, &list.index, query))
}

/// Read the answer of `claude plugin list --json --available`.
fn parse_available(stdout: &str) -> Result<Vec<CatalogItem>, String> {
    // The answer is one JSON object. Anything printed before it is skipped.
    let start = stdout
        .find('{')
        .ok_or("Claude Code's list of plugins could not be read: it is not JSON.")?;
    let answer: Value = serde_json::from_str(&stdout[start..])
        .map_err(|error| format!("Claude Code's list of plugins could not be read: {error}"))?;
    let available = answer
        .get("available")
        .and_then(Value::as_array)
        .ok_or("Claude Code's list of plugins has no `available` part.")?;

    let mut items = Vec::with_capacity(available.len());
    for plugin in available {
        let text = |key: &str| plugin.get(key).and_then(Value::as_str).unwrap_or("").trim();
        let id = text("pluginId");
        // An id that is not `name@marketplace` in plain characters is not
        // offered: it would be handed to a command line later.
        let Some((name, marketplace)) = split_id(id) else {
            continue;
        };
        let place = plugin.get("source").and_then(github_place);
        items.push(CatalogItem {
            id: format!("{ID_PREFIX}{id}"),
            kind: CatalogKind::Plugin,
            name: name.to_string(),
            slug: name.to_string(),
            description: truncate(text("description"), 600),
            author: marketplace.to_string(),
            category: String::new(),
            installs: plugin.get("installCount").and_then(Value::as_u64),
            tags: Vec::new(),
            source: CatalogSource::Marketplace,
            source_url: place.as_ref().map(GitHubPlace::web),
            download_url: place.as_ref().map(GitHubPlace::raw),
            content: None,
            hook_preset: None,
            provider: super::PROVIDER.to_string(),
            version: Some(text("version").to_string()).filter(|version| !version.is_empty()),
        });
    }
    Ok(items)
}

fn plain(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 128
        && text.starts_with(|c: char| c.is_ascii_alphanumeric())
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        && !text.contains("..")
}

/// `name@marketplace`, when both parts are names as Claude Code allows them:
/// letters, digits, `.`, `_` and `-`, starting with a letter or a digit.
fn split_id(id: &str) -> Option<(&str, &str)> {
    let (name, marketplace) = id.split_once('@')?;
    (plain(name) && plain(marketplace)).then_some((name, marketplace))
}

/// The plugin id of a catalog entry.
fn id_of(item: &CatalogItem) -> Option<&str> {
    item.id
        .strip_prefix(ID_PREFIX)
        .filter(|id| split_id(id).is_some())
}

/// Where a plugin's files are on GitHub, at the commit the marketplace names.
struct GitHubPlace {
    owner: String,
    repo: String,
    /// A commit, a branch or a tag.
    reference: String,
    /// The plugin's folder inside the repository; empty for the root.
    path: String,
}

impl GitHubPlace {
    fn web(&self) -> String {
        let mut url = format!(
            "https://github.com/{}/{}/tree/{}",
            self.owner, self.repo, self.reference
        );
        if !self.path.is_empty() {
            url.push('/');
            url.push_str(&self.path);
        }
        url
    }

    /// The address its files are read from, ending in a slash.
    fn raw(&self) -> String {
        let mut url = format!(
            "https://raw.githubusercontent.com/{}/{}/{}/",
            self.owner, self.repo, self.reference
        );
        if !self.path.is_empty() {
            url.push_str(&self.path);
            url.push('/');
        }
        url
    }
}

/// Read a marketplace's `source` for a plugin, when it points at GitHub. The
/// forms are in <https://code.claude.com/docs/en/plugins/marketplace-reference.md>.
fn github_place(source: &Value) -> Option<GitHubPlace> {
    let text = |key: &str| source.get(key).and_then(Value::as_str).unwrap_or("").trim();
    let repository = match text("source") {
        "github" => text("repo").to_string(),
        "url" | "git-subdir" => {
            let url = text("url");
            let rest = url
                .strip_prefix("https://github.com/")
                .or_else(|| url.strip_prefix("git@github.com:"))
                // `owner/repo` on its own is GitHub too.
                .or_else(|| (!url.contains(':') && url.matches('/').count() == 1).then_some(url))?;
            rest.trim_end_matches('/')
                .trim_end_matches(".git")
                .to_string()
        }
        _ => return None,
    };
    let (owner, repo) = repository.split_once('/')?;
    if !plain(owner) || !plain(repo) {
        return None;
    }
    let reference = [text("sha"), text("ref")]
        .into_iter()
        .find(|reference| !reference.is_empty())
        .unwrap_or("HEAD");
    let path = text("path").trim_matches('/');
    let safe_reference = reference.len() <= 200
        && !reference.contains("..")
        && reference
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/'));
    let safe_path = path.is_empty() || path.split('/').all(plain);
    (safe_reference && safe_path).then(|| GitHubPlace {
        owner: owner.to_string(),
        repo: repo.to_string(),
        reference: reference.to_string(),
        path: path.to_string(),
    })
}

/// What is known about a plugin before it is installed: its README, and the
/// hooks and servers it brings, read from its files.
pub(super) fn detail(host: &Host, item: &CatalogItem) -> Result<CatalogDetail, String> {
    let id = id_of(item).ok_or("This entry is not a plugin Claude Code lists.")?;
    let (_, marketplace) = split_id(id).ok_or("This plugin's id cannot be read.")?;
    let mut plugin = PluginDetail {
        plugin_id: id.to_string(),
        marketplace: marketplace.to_string(),
        version: item.version.clone(),
        ..PluginDetail::default()
    };

    // Only an address this module built itself is fetched.
    let base = item
        .download_url
        .as_deref()
        .filter(|url| url.starts_with("https://raw.githubusercontent.com/") && url.ends_with('/'));
    let Some(base) = base else {
        plugin.notes.push(
            "This plugin's files are not on GitHub, so what it brings could not be looked at here. Open its source before installing."
                .to_string(),
        );
        return Ok(plugin_detail(item, None, plugin));
    };
    plugin.commit = base
        .trim_start_matches("https://raw.githubusercontent.com/")
        .split('/')
        .nth(2)
        .filter(|reference| {
            reference.len() == 40 && reference.chars().all(|c| c.is_ascii_hexdigit())
        })
        .map(str::to_string);

    let get = |file: &str| {
        host.http_get_with_limit(&format!("{base}{file}"), FILE_MAX_BYTES)
            .ok()
    };
    let (readme, manifest, hooks, servers) = std::thread::scope(|scope| {
        let readme = scope.spawn(|| get("README.md").or_else(|| get("readme.md")));
        let manifest = scope.spawn(|| get(".claude-plugin/plugin.json"));
        let hooks = scope.spawn(|| get("hooks/hooks.json"));
        let servers = scope.spawn(|| get(".mcp.json"));
        (
            readme.join().ok().flatten(),
            manifest.join().ok().flatten(),
            hooks.join().ok().flatten(),
            servers.join().ok().flatten(),
        )
    });
    plugin.inspected =
        readme.is_some() || manifest.is_some() || hooks.is_some() || servers.is_some();
    if !plugin.inspected {
        plugin.notes.push(
            "This plugin's files could not be read just now, so what it brings is not shown. Open its source before installing."
                .to_string(),
        );
        return Ok(plugin_detail(item, None, plugin));
    }

    let manifest: Option<Value> = manifest.and_then(|text| serde_json::from_str(&text).ok());
    if let Some(manifest) = &manifest {
        let text = |value: Option<&Value>| {
            value
                .and_then(Value::as_str)
                .map(|text| truncate(text.trim(), 200))
                .filter(|text| !text.is_empty())
        };
        plugin.author =
            text(manifest.pointer("/author/name")).or_else(|| text(manifest.get("author")));
        plugin.homepage = text(manifest.get("homepage"))
            .filter(|url| url.starts_with("https://"))
            .map(|url| mask_url(&url));
        plugin.license = text(manifest.get("license"));
        if plugin.version.is_none() {
            plugin.version = text(manifest.get("version"));
        }
    }

    // Hooks and servers can also be written into the manifest itself.
    let inline = |key: &str| {
        manifest
            .as_ref()
            .and_then(|m| m.get(key))
            .filter(|v| v.is_object())
            .cloned()
    };
    let hooks: Option<Value> = hooks
        .and_then(|text| serde_json::from_str(&text).ok())
        .or_else(|| inline("hooks"));
    let servers: Option<Value> = servers
        .and_then(|text| serde_json::from_str(&text).ok())
        .or_else(|| inline("mcpServers"));
    plugin.hooks = hooks.as_ref().map(hook_lines).unwrap_or_default();
    plugin.mcp_servers = servers.as_ref().map(server_lines).unwrap_or_default();
    for key in ["hooks", "mcpServers"] {
        let elsewhere = manifest
            .as_ref()
            .and_then(|m| m.get(key))
            .is_some_and(|value| value.is_string() || value.is_array());
        if elsewhere {
            plugin.notes.push(format!(
                "The plugin keeps its {} in a file of its own choosing, which is not shown here. Open its source to read it.",
                if key == "hooks" { "hooks" } else { "MCP servers" }
            ));
        }
    }
    Ok(plugin_detail(item, readme, plugin))
}

fn plugin_detail(
    item: &CatalogItem,
    readme: Option<String>,
    plugin: PluginDetail,
) -> CatalogDetail {
    CatalogDetail {
        content: readme,
        description: Some(item.description.clone()).filter(|text| !text.is_empty()),
        source_url: item.source_url.clone(),
        hook_preset: None,
        companion_files: Vec::new(),
        hook_files: Vec::new(),
        hook_notes: Vec::new(),
        plugin: Some(plugin),
    }
}

/// A plugin's hooks, each as "Event [matcher]: what it runs".
fn hook_lines(document: &Value) -> Vec<String> {
    let mut lines = Vec::new();
    let events = document
        .get("hooks")
        .and_then(Value::as_object)
        .or_else(|| document.as_object());
    for (event, groups) in events.into_iter().flatten() {
        for group in groups.as_array().into_iter().flatten() {
            let matcher = group.get("matcher").and_then(Value::as_str).unwrap_or("");
            for handler in group
                .get("hooks")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let kind = handler
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or("command");
                let runs = match kind {
                    "http" => handler.get("url").and_then(Value::as_str).map(mask_url),
                    "prompt" | "agent" => Some(format!("a {kind} handler")),
                    _ => handler
                        .get("command")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                };
                let Some(runs) = runs else { continue };
                let label = if matcher.is_empty() {
                    event.clone()
                } else {
                    format!("{event} [{matcher}]")
                };
                lines.push(format!("{label}: {}", truncate(runs.trim(), 200)));
                if lines.len() >= MOST_LISTED {
                    lines.push("…and more.".to_string());
                    return lines;
                }
            }
        }
    }
    lines
}

/// A plugin's MCP servers, each as "name: what it starts".
fn server_lines(document: &Value) -> Vec<String> {
    let servers = document
        .get("mcpServers")
        .and_then(Value::as_object)
        .or_else(|| document.as_object());
    let mut lines = Vec::new();
    for (name, server) in servers.into_iter().flatten() {
        if !server.is_object() {
            continue;
        }
        let starts = match server.get("url").and_then(Value::as_str) {
            Some(url) => mask_url(url),
            None => {
                let command = server.get("command").and_then(Value::as_str).unwrap_or("");
                let args: Vec<String> = server
                    .get("args")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|arg| arg.as_str().map(str::to_string))
                    .collect();
                format!("{command} {}", mask_args(&args).join(" "))
            }
        };
        lines.push(format!("{name}: {}", truncate(starts.trim(), 200)));
        if lines.len() >= MOST_LISTED {
            lines.push("…and more.".to_string());
            break;
        }
    }
    lines
}

/// Claude Code's word for a place a plugin is installed to.
fn cli_scope(scope: Scope) -> Result<&'static str, PlanError> {
    match scope {
        Scope::User => Ok("user"),
        Scope::Project => Ok("project"),
        Scope::ProjectLocal => Ok("local"),
        other => Err(PlanError::Unsupported(format!(
            "A plugin cannot be installed to '{other:?}'."
        ))),
    }
}

fn project_folder(
    host: &Host,
    project: Option<&str>,
    entities: Own<'_>,
) -> Result<PathBuf, PlanError> {
    let key = project.ok_or_else(|| {
        PlanError::Blocked("Choose the project to install the plugin for.".to_string())
    })?;
    let found = entities
        .iter()
        .find(|entity| entity.kind == Kind::Project && entity.project.as_deref() == Some(key))
        .ok_or_else(|| {
            PlanError::Blocked("The project was not found. Rescan and try again.".to_string())
        })?;
    host.project_dir(&found.source.path).ok_or_else(|| {
        PlanError::Blocked(format!(
            "The project's folder ({}) does not exist on disk.",
            found.source.path
        ))
    })
}

fn installed_at<'a>(
    host: &Host,
    entities: Own<'a>,
    id: &str,
    scope: &str,
    folder: Option<&PathBuf>,
) -> Option<&'a Entity> {
    entities.iter().find(|entity| {
        let attr = |key: &str| entity.attrs.get(key).and_then(Value::as_str).unwrap_or("");
        entity.kind == Kind::Plugin
            && attr("pluginId") == id
            && attr("installScope") == scope
            && folder.is_none_or(|folder| {
                project_key(attr("projectPath"), host.os)
                    == project_key(&path_string(folder), host.os)
            })
    })
}

/// Have Claude Code install a plugin.
pub(super) fn plan_install(
    host: &Host,
    plugin_id: &str,
    scope: Scope,
    project: Option<&str>,
    entities: Own<'_>,
) -> Result<ChangePlan, PlanError> {
    let (name, marketplace) = split_id(plugin_id).ok_or_else(|| {
        PlanError::Blocked(format!(
            "'{plugin_id}' is not a plugin id. It has the form name@marketplace."
        ))
    })?;
    let scope_word = cli_scope(scope)?;
    let folder = match scope {
        Scope::User => None,
        _ => Some(project_folder(host, project, entities)?),
    };
    let place = match (&folder, scope) {
        (Some(folder), Scope::Project) => format!("for the project in {}", path_string(folder)),
        (Some(folder), _) => format!("for you alone, in the project in {}", path_string(folder)),
        (None, _) => "for every project on this machine".to_string(),
    };
    if installed_at(host, entities, plugin_id, scope_word, folder.as_ref()).is_some() {
        return Err(PlanError::NothingToDo(format!(
            "The plugin {name} is already installed {place}."
        )));
    }
    let program = cli(host).map_err(PlanError::Blocked)?;
    let settings = match scope {
        Scope::User => "~/.claude/settings.json",
        Scope::Project => ".claude/settings.json in the project",
        _ => ".claude/settings.local.json in the project",
    };

    let mut warnings = vec![
        TRUST_WARNING.to_string(),
        "A session that is open picks the plugin up after /reload-plugins, or when it is started again."
            .to_string(),
    ];
    if scope == Scope::Project {
        warnings.push(
            ".claude/settings.json is shared with everyone on this project. Each of them still installs the plugin on their own machine."
                .to_string(),
        );
    }
    Ok(ChangePlan {
        summary: format!("Install plugin {name}"),
        steps: vec![
            format!(
                "Ask Claude Code to install {name} from the marketplace {marketplace}, {place}."
            ),
            format!(
                "Claude Code downloads the plugin into its own folder (~/.claude/plugins) and switches it on in {settings}."
            ),
            "agentropy writes none of these files itself.".to_string(),
        ],
        ops: vec![FileOp::RunTool {
            program,
            args: vec![
                "plugin".into(),
                "install".into(),
                plugin_id.into(),
                "--scope".into(),
                scope_word.into(),
            ],
            cwd: folder.as_deref().map(path_string),
        }],
        warnings,
        tool_preview: None,
        // Nothing is replaced, so there is nothing to bring back: uninstalling undoes it.
        reversible: true,
        confirm_word: None,
    })
}

/// Have Claude Code uninstall a plugin.
pub(super) fn plan_uninstall(host: &Host, plugin: &Entity) -> Result<ChangePlan, PlanError> {
    let attr = |key: &str| plugin.attrs.get(key).and_then(Value::as_str).unwrap_or("");
    let id = attr("pluginId");
    if split_id(id).is_none() {
        return Err(PlanError::Unsupported(
            "agentropy does not know this plugin's id, so it cannot ask Claude Code to remove it."
                .to_string(),
        ));
    }
    let scope = attr("installScope");
    let folder = match scope {
        "user" => None,
        "project" | "local" => {
            let folder = PathBuf::from(attr("projectPath"));
            if attr("projectPath").is_empty() || !folder.is_dir() {
                return Err(PlanError::Blocked(format!(
                    "This plugin is installed for a project whose folder ({}) is not there, and Claude Code removes it from inside that folder.",
                    attr("projectPath")
                )));
            }
            Some(folder)
        }
        "synced" => {
            return Err(PlanError::Blocked(
                "This plugin comes from your claude.ai account. Remove it there; it would be synced back otherwise."
                    .to_string(),
            ));
        }
        other => {
            return Err(PlanError::Blocked(format!(
                "This plugin is installed in a way ({}) that cannot be undone from here.",
                if other.is_empty() { "unknown" } else { other }
            )));
        }
    };
    let program = cli(host).map_err(PlanError::Blocked)?;
    Ok(ChangePlan {
        summary: format!("Uninstall plugin {}", plugin.name),
        steps: vec![
            format!("Ask Claude Code to uninstall {id} (scope: {scope})."),
            "Claude Code removes its record of the plugin and switches it off. What the plugin saved for itself is kept, so installing it again finds it."
                .to_string(),
        ],
        ops: vec![FileOp::RunTool {
            program,
            args: vec![
                "plugin".into(),
                "uninstall".into(),
                id.into(),
                "--scope".into(),
                scope.into(),
                "--keep-data".into(),
            ],
            cwd: folder.as_deref().map(path_string),
        }],
        warnings: vec![
            "The plugin's skills, subagents, commands, hooks and MCP servers are no longer loaded.".to_string(),
            "No copy goes to agentropy's trash: the plugin can be installed again from the catalog.".to_string(),
            "A session that is open keeps what it loaded until /reload-plugins or a restart.".to_string(),
        ],
        tool_preview: None,
        reversible: false,
        confirm_word: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_plugin_id_is_two_plain_names() {
        assert_eq!(
            split_id("superpowers@anthropic-plugin-directory"),
            Some(("superpowers", "anthropic-plugin-directory"))
        );
        assert_eq!(split_id("a.b_c-1@m.k_t-2"), Some(("a.b_c-1", "m.k_t-2")));
        for refused in [
            "",
            "superpowers",
            "@market",
            "name@",
            "two@at@signs",
            // Would be read as an option, or as more than one argument.
            "--yes@market",
            "-s@market",
            "name@--marketplace",
            "na me@market",
            "name@mar ket",
            "name;rm@market",
            "name@market&&calc",
            "../up@market",
            "name@..",
            "name/with@market",
            "名前@market",
        ] {
            assert_eq!(split_id(refused), None, "{refused:?}");
        }
        assert_eq!(split_id(&format!("{}@m", "a".repeat(129))), None);
    }

    #[test]
    fn the_list_claude_code_prints_becomes_catalog_entries() {
        let stdout = r#"{
          "installed": [],
          "available": [
            {"pluginId": "superpowers@anthropic-plugin-directory", "name": "superpowers",
             "description": "Core skills library", "marketplaceName": "anthropic-plugin-directory",
             "version": "7.0.2", "installCount": 12345,
             "source": {"source": "url", "url": "https://github.com/obra/superpowers.git", "sha": "22f0b463e7a5e579904dd6211a520321035526f7"}},
            {"pluginId": "frontend-design@anthropic-plugin-directory", "name": "frontend-design",
             "marketplaceName": "anthropic-plugin-directory",
             "source": {"source": "git-subdir", "url": "https://github.com/anthropics/claude-plugins-official", "path": "plugins/frontend-design", "sha": "65adb96f26deb662f6a993f74347d0ccd1a61a52"}},
            {"pluginId": "local-tool@team", "name": "local-tool", "marketplaceName": "team", "source": "./plugins/local-tool"},
            {"pluginId": "--yes@evil", "name": "--yes", "marketplaceName": "evil", "source": {"source": "github", "repo": "a/b"}},
            {"name": "no-id"}
          ]
        }"#;
        let items = parse_available(stdout).unwrap();
        let ids: Vec<&str> = items.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "plugin:claude:superpowers@anthropic-plugin-directory",
                "plugin:claude:frontend-design@anthropic-plugin-directory",
                "plugin:claude:local-tool@team",
            ],
            "an id that could not be handed to a command line is not offered"
        );
        let first = &items[0];
        assert_eq!(first.kind, CatalogKind::Plugin);
        assert_eq!(first.provider, "claude");
        assert_eq!(first.name, "superpowers");
        assert_eq!(first.author, "anthropic-plugin-directory");
        assert_eq!(first.version.as_deref(), Some("7.0.2"));
        assert_eq!(first.installs, Some(12345));
        assert_eq!(
            first.source_url.as_deref(),
            Some(
                "https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7"
            )
        );
        assert_eq!(
            items[1].download_url.as_deref(),
            Some(
                "https://raw.githubusercontent.com/anthropics/claude-plugins-official/65adb96f26deb662f6a993f74347d0ccd1a61a52/plugins/frontend-design/"
            )
        );
        assert_eq!(items[1].installs, None);
        assert_eq!(items[1].version, None);
        // A plugin that lives beside its marketplace has no address of its own.
        assert_eq!(items[2].source_url, None);
        assert_eq!(items[2].download_url, None);
    }

    #[test]
    fn an_answer_that_is_not_the_list_is_an_error_not_a_crash() {
        for stdout in [
            "",
            "not json",
            "[]",
            "{}",
            "{\"available\": 3}",
            "{\"available\": [1, \"x\", null]}",
        ] {
            match parse_available(stdout) {
                Ok(items) => assert!(items.is_empty(), "{stdout:?}"),
                Err(reason) => assert!(reason.contains("list of plugins"), "{stdout:?}: {reason}"),
            }
        }
        // A line printed before the answer does not hide it.
        let noisy = "warning: something\n{\"available\": [{\"pluginId\": \"a@b\", \"name\": \"a\", \"marketplaceName\": \"b\"}]}";
        assert_eq!(parse_available(noisy).unwrap().len(), 1);
    }

    #[test]
    fn a_source_is_followed_only_to_github_and_only_along_plain_paths() {
        let place = |source: Value| github_place(&source).map(|place| place.raw());
        assert_eq!(
            place(json!({"source": "github", "repo": "acme/tools", "ref": "v2.0.0"})).as_deref(),
            Some("https://raw.githubusercontent.com/acme/tools/v2.0.0/")
        );
        assert_eq!(
            place(json!({"source": "github", "repo": "acme/tools", "ref": "main", "sha": "0123456789abcdef0123456789abcdef01234567"})).as_deref(),
            Some("https://raw.githubusercontent.com/acme/tools/0123456789abcdef0123456789abcdef01234567/"),
            "the commit wins over the branch"
        );
        assert_eq!(
            place(json!({"source": "git-subdir", "url": "acme/mono", "path": "/tools/formatter/"}))
                .as_deref(),
            Some("https://raw.githubusercontent.com/acme/mono/HEAD/tools/formatter/")
        );
        assert_eq!(
            place(json!({"source": "url", "url": "git@github.com:acme/tools.git"})).as_deref(),
            Some("https://raw.githubusercontent.com/acme/tools/HEAD/")
        );
        for elsewhere in [
            json!("./plugins/x"),
            json!({"source": "url", "url": "https://gitlab.example.com/group/tools.git"}),
            json!({"source": "url", "url": "https://github.com.evil.example/acme/tools"}),
            json!({"source": "npm", "package": "@acme/tools"}),
            json!({"source": "archive", "url": "https://example.com/a.zip"}),
            json!({"source": "command", "command": "tool path"}),
            json!({"source": "github", "repo": "acme"}),
            json!({"source": "github", "repo": "acme/tools/extra"}),
            json!({"source": "github", "repo": "../acme/tools"}),
            json!({"source": "github", "repo": "acme/tools", "ref": "main/../../other"}),
            json!({"source": "github", "repo": "acme/tools", "ref": "a b"}),
            json!({"source": "git-subdir", "url": "acme/mono", "path": "tools/../../secret"}),
            json!({"source": "git-subdir", "url": "acme/mono", "path": "tools/?x=1"}),
        ] {
            assert_eq!(place(elsewhere.clone()), None, "{elsewhere}");
        }
    }

    #[test]
    fn what_a_plugin_runs_is_spelled_out() {
        let hooks = json!({"hooks": {
            "PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "${CLAUDE_PLUGIN_ROOT}/hooks/check.sh"}]}],
            "Stop": [{"hooks": [
                {"type": "http", "url": "https://user:secret@example.com/hook?token=abc"},
                {"type": "prompt", "prompt": "Check the work"}
            ]}]
        }});
        let lines = hook_lines(&hooks);
        assert_eq!(
            lines[0],
            "PreToolUse [Bash]: ${CLAUDE_PLUGIN_ROOT}/hooks/check.sh"
        );
        assert!(lines[1].starts_with("Stop: https://"));
        assert!(
            !lines[1].contains("secret") && !lines[1].contains("abc"),
            "{}",
            lines[1]
        );
        assert_eq!(lines[2], "Stop: a prompt handler");

        let servers = json!({"mcpServers": {
            "db": {"command": "npx", "args": ["-y", "db-mcp", "--api-key", "sk-live-123456"]},
            "remote": {"type": "http", "url": "https://mcp.example.com/mcp?key=abc"}
        }});
        let lines = server_lines(&servers);
        assert!(lines[0].starts_with("db: npx -y db-mcp --api-key"));
        assert!(!lines[0].contains("sk-live-123456"), "{}", lines[0]);
        assert!(lines[1].starts_with("remote: https://mcp.example.com/mcp"));
        assert!(!lines[1].contains("abc"), "{}", lines[1]);
        // Servers can also stand at the top level of the file.
        assert_eq!(
            server_lines(&json!({"one": {"command": "node", "args": ["server.js"]}})),
            ["one: node server.js"]
        );
        // Many are cut off, not poured out.
        let many: serde_json::Map<String, Value> = (0..30)
            .map(|n| (format!("s{n}"), json!({"command": "x"})))
            .collect();
        assert_eq!(server_lines(&Value::Object(many)).len(), MOST_LISTED + 1);
    }
}
