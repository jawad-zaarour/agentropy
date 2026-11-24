//! The desktop shell: a thin layer that exposes the core to the UI.
//!
//! There is no HTTP server and no file-system, shell or network plugin. The
//! UI can call exactly the commands registered below. It never passes a path
//! or an operation: it passes the id of an item from the last scan, or the id
//! of a plan the core computed and showed to the user.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use agentropy_core::catalog::{
    Reach, fetch_catalog_detail as core_fetch_catalog_detail,
    fetch_companion_preview as core_fetch_companion_preview,
    fetch_skill_companions as core_fetch_skill_companions, plugin_detail as core_plugin_detail,
    popular_catalog as core_popular_catalog, search_catalog_within as core_search_catalog,
    search_plugins as core_search_plugins,
};
use agentropy_core::providers::claude::{
    PROVIDER as CLAUDE_PROVIDER, analyze_duplicate_skills, diff_skills as core_diff_skills,
    get_hook_edit_draft as core_hook_draft, get_mcp_edit_draft as core_mcp_draft,
};
use agentropy_core::safety::{
    Change, ChangePlan, Executor, PendingPlan, Receipt, RestoreReport, Trash, TrashEntry,
};
use agentropy_core::{
    Body, CatalogCompanionFile, CatalogDetail, CatalogItem, CatalogKind, CatalogSearchResult,
    DuplicateSkillGroup, Entity, HookInput, Host, Inventory, McpEditDraft, Page, Registry,
    ScanRequest, SkillDiff, SkillExtraFile, scan_all,
};

const EDITING_OFF: &str = "Editing is off. Switch it on in the top bar first.";

/// A plan the user is looking at. Applying it takes it out of the list, so a
/// plan can run at most once.
struct Pending {
    plan_id: String,
    provider: String,
    plan: ChangePlan,
}

/// How many plans may wait at once. Older ones are dropped.
const MAX_PENDING: usize = 8;

struct Shared {
    host: Host,
    registry: Registry,
    executor: Executor,
    last_scan: Mutex<Option<Inventory>>,
    pending: Mutex<Vec<Pending>>,
    next_plan: AtomicU64,
}

/// A panic while holding a lock leaves the data usable.
fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

type State<'a> = tauri::State<'a, Arc<Shared>>;

/// Run blocking work off the UI thread.
async fn background<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("The operation stopped unexpectedly: {error}"))?
}

/// Scan every provider. Reads only.
#[tauri::command]
async fn scan(state: State<'_>) -> Result<Inventory, String> {
    let shared = state.inner().clone();
    background(move || {
        let mut inventory = scan_all(&shared.registry, &shared.host, &ScanRequest::default());
        inventory.read_only = shared.executor.is_read_only();
        *locked(&shared.last_scan) = Some(inventory.clone());
        Ok(inventory)
    })
    .await
}

/// A short text that changes when something on disk changed since the last
/// scan. Reads sizes and times only. Empty before the first scan.
#[tauri::command]
async fn disk_fingerprint(state: State<'_>) -> Result<String, String> {
    let shared = state.inner().clone();
    background(move || {
        let entities = locked(&shared.last_scan)
            .as_ref()
            .map(|inventory| inventory.entities.clone())
            .unwrap_or_default();
        Ok(shared
            .registry
            .iter()
            .map(|provider| provider.fingerprint(&shared.host, &entities))
            .collect::<Vec<_>>()
            .join("."))
    })
    .await
}

/// Load the content of one item found by the last scan.
#[tauri::command]
async fn read_entity(state: State<'_>, id: String) -> Result<Body, String> {
    let shared = state.inner().clone();
    background(move || {
        let entity = locked(&shared.last_scan)
            .as_ref()
            .and_then(|inventory| inventory.entities.iter().find(|e| e.id == id).cloned())
            .ok_or("This item is no longer in the inventory. Rescan and try again.")?;
        let provider = shared
            .registry
            .get(&entity.provider)
            .ok_or("The provider for this item is not available.")?;
        provider
            .read(&shared.host, &entity, Page::first())
            .map_err(|error| error.to_string())
    })
    .await
}

/// One page of a session's conversation, read from a byte offset of its
/// transcript. The window passes the id of a session from the last scan and a
/// number: the core finds the file, shortens what it shows and masks secrets.
#[tauri::command]
async fn read_session(
    state: State<'_>,
    id: String,
    offset: u64,
) -> Result<agentropy_core::SessionPage, String> {
    let shared = state.inner().clone();
    background(move || {
        let entity = locked(&shared.last_scan)
            .as_ref()
            .and_then(|inventory| inventory.entities.iter().find(|e| e.id == id).cloned())
            .ok_or("This session is no longer in the inventory. Rescan and try again.")?;
        if entity.provider != CLAUDE_PROVIDER {
            return Err("Conversations of this tool cannot be read yet.".to_string());
        }
        agentropy_core::providers::claude::read_session(&shared.host, &entity, offset)
            .map_err(|error| error.to_string())
    })
    .await
}

/// The page of a session's conversation that ends at `before` bytes into its
/// transcript, or at its end when no number is given: the newest part first.
/// It holds whole answers, each from its prompt to its end.
#[tauri::command]
async fn read_session_before(
    state: State<'_>,
    id: String,
    before: Option<u64>,
) -> Result<agentropy_core::SessionPage, String> {
    let shared = state.inner().clone();
    background(move || {
        let entity = locked(&shared.last_scan)
            .as_ref()
            .and_then(|inventory| inventory.entities.iter().find(|e| e.id == id).cloned())
            .ok_or("This session is no longer in the inventory. Rescan and try again.")?;
        if entity.provider != CLAUDE_PROVIDER {
            return Err("Conversations of this tool cannot be read yet.".to_string());
        }
        agentropy_core::providers::claude::read_session_before(&shared.host, &entity, before)
            .map_err(|error| error.to_string())
    })
    .await
}

/// Switch editing on or off. The app starts with it off on every launch.
#[tauri::command]
fn set_editing(state: State<'_>, enabled: bool) -> bool {
    state.executor.set_read_only(!enabled);
    if !enabled {
        locked(&state.pending).clear();
    }
    enabled
}

fn last_scan_entities(shared: &Shared) -> Result<Vec<Entity>, String> {
    locked(&shared.last_scan)
        .as_ref()
        .map(|inventory| inventory.entities.clone())
        .ok_or_else(|| "Scan first.".to_string())
}

fn queue_plan(shared: &Shared, provider_id: &str, change: &Change) -> Result<PendingPlan, String> {
    if shared.executor.is_read_only() {
        return Err(EDITING_OFF.to_string());
    }
    let entities = last_scan_entities(shared)?;
    let provider = shared
        .registry
        .get(provider_id)
        .ok_or("The provider for this item is not available.")?;
    let plan = provider
        .plan(&shared.host, change, &entities)
        .map_err(|error| error.to_string())?;

    let plan_id = format!("plan-{}", shared.next_plan.fetch_add(1, Ordering::SeqCst));
    let mut waiting = locked(&shared.pending);
    waiting.push(Pending {
        plan_id: plan_id.clone(),
        provider: provider_id.to_string(),
        plan: plan.clone(),
    });
    if waiting.len() > MAX_PENDING {
        waiting.remove(0);
    }
    Ok(PendingPlan {
        plan_id,
        plan: plan.redacted(),
    })
}

fn provider_for_change<'a>(change: &'a Change, entities: &'a [Entity]) -> Result<&'a str, String> {
    // A plugin does not exist here yet: the change itself names the tool that installs it.
    if let Change::InstallPlugin { provider, .. } = change {
        return Ok(provider.as_str());
    }
    let target_id = match change {
        Change::EditMarkdown { entity_id, .. }
        | Change::UpdateHook { entity_id, .. }
        | Change::SetEnabled { entity_id, .. }
        | Change::CopyItem { entity_id, .. }
        | Change::PromoteSkill {
            source_entity_id: entity_id,
            ..
        } => Some(entity_id.as_str()),
        Change::UpsertMcp { input } => input.source_entity_id.as_deref(),
        Change::Delete { entity_ids } => entity_ids.first().map(String::as_str),
        Change::CreateSkill { .. }
        | Change::CreateAgent { .. }
        | Change::CreateRule { .. }
        | Change::CreateHook { .. }
        | Change::InstallPlugin { .. } => None,
    };
    if let Some(id) = target_id {
        let entity = entities
            .iter()
            .find(|entity| entity.id == id)
            .ok_or("This item is no longer in the inventory. Rescan and try again.")?;
        Ok(entity.provider.as_str())
    } else {
        Ok(CLAUDE_PROVIDER)
    }
}

/// Work out what deleting an item would do, without doing it.
#[tauri::command]
async fn plan_delete(state: State<'_>, id: String) -> Result<PendingPlan, String> {
    let shared = state.inner().clone();
    background(move || {
        let entities = last_scan_entities(&shared)?;
        let provider_id = entities
            .iter()
            .find(|entity| entity.id == id)
            .map(|entity| entity.provider.clone())
            .ok_or("This item is no longer in the inventory. Rescan and try again.")?;
        let change = Change::Delete {
            entity_ids: vec![id],
        };
        queue_plan(&shared, &provider_id, &change)
    })
    .await
}

/// Plan any create, edit, copy, promote, or delete change without modifying disk.
#[tauri::command]
async fn plan_change(state: State<'_>, change: Change) -> Result<PendingPlan, String> {
    let shared = state.inner().clone();
    background(move || {
        let entities = last_scan_entities(&shared)?;
        let provider_id = provider_for_change(&change, &entities)?.to_string();
        queue_plan(&shared, &provider_id, &change)
    })
    .await
}

/// Save an edited Markdown item directly, keeping a 30-day backup in Trash and
/// verifying `expected_hash` so concurrent external edits are never clobbered.
#[tauri::command]
async fn save_markdown(
    state: State<'_>,
    entity_id: String,
    new_text: String,
    expected_hash: String,
) -> Result<Receipt, String> {
    let shared = state.inner().clone();
    background(move || {
        if shared.executor.is_read_only() {
            return Err(EDITING_OFF.to_string());
        }
        let entities = last_scan_entities(&shared)?;
        let entity = entities
            .iter()
            .find(|e| e.id == entity_id)
            .ok_or("This item is no longer in the inventory. Rescan and try again.")?;
        let provider = shared
            .registry
            .get(&entity.provider)
            .ok_or("The provider for this item is not available.")?;
        let change = Change::EditMarkdown {
            entity_id,
            new_text,
            expected_hash,
        };
        let plan = provider
            .plan(&shared.host, &change, &entities)
            .map_err(|error| error.to_string())?;
        let owned = provider.owned_paths(&shared.host, &entities);
        shared
            .executor
            .apply(&shared.host, &entity.provider, &plan, &owned)
            .map_err(|error| error.to_string())
    })
    .await
}

/// Analyse duplicated and conflicting skills across all scanned projects.
#[tauri::command]
async fn find_duplicate_skills(state: State<'_>) -> Result<Vec<DuplicateSkillGroup>, String> {
    let shared = state.inner().clone();
    background(move || {
        let entities = last_scan_entities(&shared)?;
        Ok(analyze_duplicate_skills(&shared.host, &entities))
    })
    .await
}

/// Return a line-by-line diff between two skills.
#[tauri::command]
async fn diff_skills(
    state: State<'_>,
    left_id: String,
    right_id: String,
) -> Result<SkillDiff, String> {
    let shared = state.inner().clone();
    background(move || {
        let entities = last_scan_entities(&shared)?;
        let left = entities
            .iter()
            .find(|e| e.id == left_id)
            .ok_or("Left skill is no longer in the inventory.")?;
        let right = entities
            .iter()
            .find(|e| e.id == right_id)
            .ok_or("Right skill is no longer in the inventory.")?;
        core_diff_skills(&shared.host, &entities, left, right).map_err(|e| e.to_string())
    })
    .await
}

/// Return UI-safe editable fields (with secrets masked) for an MCP server.
#[tauri::command]
async fn get_mcp_edit_draft(state: State<'_>, id: String) -> Result<McpEditDraft, String> {
    let shared = state.inner().clone();
    background(move || {
        let entities = last_scan_entities(&shared)?;
        let entity = entities
            .iter()
            .find(|e| e.id == id)
            .ok_or("This MCP server is no longer in the inventory.")?;
        core_mcp_draft(&shared.host, entity).map_err(|e| e.to_string())
    })
    .await
}

/// What the edit form of a hook starts from. The command or prompt is whole;
/// an address has its secrets masked.
#[tauri::command]
async fn get_hook_edit_draft(state: State<'_>, id: String) -> Result<HookInput, String> {
    let shared = state.inner().clone();
    background(move || {
        let entities = last_scan_entities(&shared)?;
        let entity = entities
            .iter()
            .find(|e| e.id == id)
            .ok_or("This hook is no longer in the inventory. Rescan and try again.")?;
        core_hook_draft(entity).map_err(|e| e.to_string())
    })
    .await
}

/// Search the catalog for skills, subagents, hooks and plugins.
///
/// Skills, subagents and hooks come from open web registries (`skills.sh`,
/// `aitmpl.com`) and, on request, live GitHub repositories. Plugins come from
/// the tool itself. With `at_hand`, nothing is fetched: only what is already
/// in memory is searched, which is what keeps up with typing.
#[tauri::command]
async fn search_catalog(
    state: State<'_>,
    kind: CatalogKind,
    query: String,
    include_github: bool,
    at_hand: Option<bool>,
) -> Result<CatalogSearchResult, String> {
    let shared = state.inner().clone();
    let reach = if at_hand.unwrap_or(false) {
        Reach::AtHand
    } else {
        Reach::Everything
    };
    background(move || {
        Ok(if kind == CatalogKind::Plugin {
            core_search_plugins(&shared.registry, &shared.host, &query, reach)
        } else {
            core_search_catalog(&shared.host, kind, &query, include_github, reach)
        })
    })
    .await
}

/// What the catalog lists before anything has been typed: the most-installed
/// skills, subagents or hooks of the open registry index, or the first
/// plugins of the tool's own list.
#[tauri::command]
async fn popular_catalog(
    state: State<'_>,
    kind: CatalogKind,
) -> Result<CatalogSearchResult, String> {
    let shared = state.inner().clone();
    background(move || {
        Ok(if kind == CatalogKind::Plugin {
            core_search_plugins(&shared.registry, &shared.host, "", Reach::Everything)
        } else {
            core_popular_catalog(&shared.host, kind)
        })
    })
    .await
}

/// Fetch raw Markdown, a parsed hook, or what is known about a plugin, for a
/// selected catalog item, so the user can inspect it before installing.
#[tauri::command]
async fn fetch_catalog_detail(
    state: State<'_>,
    item: CatalogItem,
) -> Result<CatalogDetail, String> {
    let shared = state.inner().clone();
    background(move || {
        if item.kind == CatalogKind::Plugin {
            core_plugin_detail(&shared.registry, &shared.host, &item)
        } else {
            core_fetch_catalog_detail(&shared.host, &item)
        }
    })
    .await
}

/// Download a single companion file inside a skill folder (`references/*.md`, etc.) for preview.
#[tauri::command]
async fn fetch_companion_preview(state: State<'_>, download_url: String) -> Result<String, String> {
    let shared = state.inner().clone();
    background(move || core_fetch_companion_preview(&shared.host, &download_url)).await
}

/// Download all companion files inside a skill folder right before building the install plan.
#[tauri::command]
async fn fetch_skill_companions(
    state: State<'_>,
    files: Vec<CatalogCompanionFile>,
) -> Result<Vec<SkillExtraFile>, String> {
    let shared = state.inner().clone();
    background(move || core_fetch_skill_companions(&shared.host, &files)).await
}

/// Safely open an allowlisted `https://` source URL in the user's default system browser
/// without invoking a command shell.
#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    const ALLOWED_BROWSER_PREFIXES: &[&str] = &[
        "https://github.com/",
        "https://www.aitmpl.com/",
        "https://skills.sh/",
        "https://code.claude.com/",
    ];
    let trimmed = url.trim().to_string();
    if trimmed.is_empty()
        || trimmed.len() > 2048
        || !ALLOWED_BROWSER_PREFIXES
            .iter()
            .any(|prefix| trimmed.starts_with(prefix))
        || trimmed.chars().any(|c| {
            c.is_ascii_whitespace()
                || c.is_control()
                || matches!(c, '"' | '\'' | '`' | '<' | '>' | '|' | '^' | '\\')
        })
    {
        return Err(
            "Refused to open URL: only safe HTTPS catalog source links are permitted.".into(),
        );
    }

    background(move || {
        #[cfg(target_os = "windows")]
        let status = std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &trimmed])
            .spawn();

        #[cfg(target_os = "macos")]
        let status = std::process::Command::new("open").arg(&trimmed).spawn();

        #[cfg(all(unix, not(target_os = "macos")))]
        let status = std::process::Command::new("xdg-open").arg(&trimmed).spawn();

        status
            .map(|_| ())
            .map_err(|e| format!("Could not launch system browser: {e}"))
    })
    .await
}

fn open_path_in_file_manager(target: &std::path::Path) -> Result<(), String> {
    if target.is_file() {
        #[cfg(target_os = "windows")]
        let status = {
            let win_path = target.to_string_lossy().replace('/', "\\");
            std::process::Command::new("explorer.exe")
                .arg(format!("/select,{win_path}"))
                .spawn()
        };

        #[cfg(target_os = "macos")]
        let status = std::process::Command::new("open")
            .arg("-R")
            .arg(target)
            .spawn();

        #[cfg(all(unix, not(target_os = "macos")))]
        let status = std::process::Command::new("xdg-open")
            .arg(target.parent().unwrap_or(target))
            .spawn();

        return status
            .map(|_| ())
            .map_err(|e| format!("Could not open file manager: {e}"));
    }

    let dir = if target.is_dir() {
        Some(target)
    } else {
        target.parent().filter(|p| p.is_dir())
    };
    let Some(folder) = dir else {
        return Err("This file or folder does not exist on disk anymore.".into());
    };

    #[cfg(target_os = "windows")]
    let status = {
        let win_path = folder.to_string_lossy().replace('/', "\\");
        std::process::Command::new("explorer.exe")
            .arg(&win_path)
            .spawn()
    };

    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg(folder).spawn();

    #[cfg(all(unix, not(target_os = "macos")))]
    let status = std::process::Command::new("xdg-open").arg(folder).spawn();

    status
        .map(|_| ())
        .map_err(|e| format!("Could not open file manager: {e}"))
}

/// Reveal a scanned item's file or folder in the OS file manager (Windows Explorer,
/// macOS Finder, or Linux file manager). Only accepts an entity ID from `last_scan`.
#[tauri::command]
async fn reveal_in_explorer(state: State<'_>, id: String) -> Result<(), String> {
    let shared = state.inner().clone();
    background(move || {
        let source_path = locked(&shared.last_scan)
            .as_ref()
            .and_then(|inv| inv.entities.iter().find(|e| e.id == id))
            .map(|e| e.source.path.clone())
            .ok_or("This item is no longer in the inventory. Rescan and try again.")?;
        open_path_in_file_manager(std::path::Path::new(&source_path))
    })
    .await
}

/// Open a scanned disk-usage folder in the OS file manager. Only accepts a path
/// recorded in `last_scan.disk`.
#[tauri::command]
async fn open_disk_folder(state: State<'_>, path: String) -> Result<(), String> {
    let shared = state.inner().clone();
    background(move || {
        let allowed = locked(&shared.last_scan)
            .as_ref()
            .map(|inv| inv.disk.iter().any(|d| d.path == path))
            .unwrap_or(false);
        if !allowed {
            return Err("This folder is not in the current scan.".into());
        }
        open_path_in_file_manager(std::path::Path::new(&path))
    })
    .await
}

/// Carry out the plan the user was shown.
#[tauri::command]
async fn apply_plan(
    state: State<'_>,
    plan_id: String,
    confirmation: Option<String>,
) -> Result<Receipt, String> {
    let shared = state.inner().clone();
    background(move || {
        let pending = {
            let mut waiting = locked(&shared.pending);
            let position = waiting
                .iter()
                .position(|pending| pending.plan_id == plan_id)
                .ok_or("This plan is out of date. Start the action again.")?;
            // A wrong confirmation word leaves the plan waiting for another try.
            if let Some(word) = &waiting[position].plan.confirm_word
                && confirmation.as_deref() != Some(word.as_str())
            {
                return Err(format!(
                    "Type {word} exactly to confirm. Nothing was changed."
                ));
            }
            waiting.remove(position)
        };
        let provider = shared
            .registry
            .get(&pending.provider)
            .ok_or("The provider for this item is not available.")?;
        // The executor confines the change to what belongs to the tool.
        let entities = locked(&shared.last_scan)
            .as_ref()
            .map(|inventory| inventory.entities.clone())
            .unwrap_or_default();
        let owned = provider.owned_paths(&shared.host, &entities);
        shared
            .executor
            .apply(&shared.host, &pending.provider, &pending.plan, &owned)
            .map_err(|error| error.to_string())
    })
    .await
}

/// What is in agentropy's trash. Expired entries are removed first.
#[tauri::command]
async fn list_trash(state: State<'_>) -> Result<Vec<TrashEntry>, String> {
    let shared = state.inner().clone();
    background(move || {
        shared.executor.trash().sweep();
        Ok(shared.executor.trash().list())
    })
    .await
}

/// Put a trash entry back where it came from. A kept server definition is
/// put back by the tool's own command. Nothing is ever overwritten: by
/// default an item whose place is taken stays in the trash; with `replace`,
/// what is in its place is moved to the trash first, which is how a save or
/// a replacement is undone.
#[tauri::command]
async fn restore_trash(
    state: State<'_>,
    id: String,
    replace: Option<bool>,
) -> Result<RestoreReport, String> {
    let shared = state.inner().clone();
    background(move || {
        if shared.executor.is_read_only() {
            return Err(EDITING_OFF.to_string());
        }
        let restored = if replace == Some(true) {
            shared.executor.restore_replacing(&shared.host, &id)
        } else {
            shared.executor.restore(&shared.host, &id)
        };
        restored.map_err(|error| error.to_string())
    })
    .await
}

/// Remove a trash entry for good.
#[tauri::command]
async fn delete_trash(state: State<'_>, id: String) -> Result<(), String> {
    let shared = state.inner().clone();
    background(move || {
        if shared.executor.is_read_only() {
            return Err(EDITING_OFF.to_string());
        }
        shared
            .executor
            .trash()
            .remove(&id)
            .map_err(|error| error.to_string())
    })
    .await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let host = Host::system().expect("agentropy needs a home folder (USERPROFILE or HOME)");
    let executor = Executor::new(Trash::new(host.data_dir()));
    let shared = Arc::new(Shared {
        host,
        registry: Registry::builtin(),
        executor,
        last_scan: Mutex::new(None),
        pending: Mutex::new(Vec::new()),
        next_plan: AtomicU64::new(1),
    });

    tauri::Builder::default()
        .manage(shared)
        .invoke_handler(tauri::generate_handler![
            scan,
            disk_fingerprint,
            read_entity,
            read_session,
            read_session_before,
            set_editing,
            plan_delete,
            plan_change,
            save_markdown,
            find_duplicate_skills,
            diff_skills,
            get_mcp_edit_draft,
            get_hook_edit_draft,
            search_catalog,
            popular_catalog,
            fetch_catalog_detail,
            fetch_companion_preview,
            fetch_skill_companions,
            open_external_url,
            reveal_in_explorer,
            open_disk_folder,
            apply_plan,
            list_trash,
            restore_trash,
            delete_trash
        ])
        .run(tauri::generate_context!())
        .expect("error while running agentropy");
}
