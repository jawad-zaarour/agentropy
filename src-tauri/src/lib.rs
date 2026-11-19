//! The desktop shell: a thin layer that exposes the core to the UI.
//!
//! There is no HTTP server and no file-system, shell or network plugin. The
//! UI can call exactly the commands registered below. It never passes a path
//! or an operation: it passes the id of an item from the last scan, or the id
//! of a plan the core computed and showed to the user.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use agentropy_core::safety::{
    Change, ChangePlan, Executor, PendingPlan, Receipt, RestoreReport, Trash, TrashEntry,
};
use agentropy_core::{Body, Host, Inventory, Page, Registry, ScanRequest, scan_all};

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

/// Switch editing on or off. The app starts with it off on every launch.
#[tauri::command]
fn set_editing(state: State<'_>, enabled: bool) -> bool {
    state.executor.set_read_only(!enabled);
    if !enabled {
        locked(&state.pending).clear();
    }
    enabled
}

/// Work out what deleting an item would do, without doing it.
#[tauri::command]
async fn plan_delete(state: State<'_>, id: String) -> Result<PendingPlan, String> {
    let shared = state.inner().clone();
    background(move || {
        if shared.executor.is_read_only() {
            return Err(EDITING_OFF.to_string());
        }
        let entities = locked(&shared.last_scan)
            .as_ref()
            .map(|inventory| inventory.entities.clone())
            .ok_or("Scan first.")?;
        let entity = entities
            .iter()
            .find(|entity| entity.id == id)
            .ok_or("This item is no longer in the inventory. Rescan and try again.")?;
        let provider = shared
            .registry
            .get(&entity.provider)
            .ok_or("The provider for this item is not available.")?;
        let change = Change::Delete {
            entity_ids: vec![id.clone()],
        };
        let plan = provider
            .plan(&shared.host, &change, &entities)
            .map_err(|error| error.to_string())?;

        let plan_id = format!("plan-{}", shared.next_plan.fetch_add(1, Ordering::SeqCst));
        let mut waiting = locked(&shared.pending);
        waiting.push(Pending {
            plan_id: plan_id.clone(),
            provider: entity.provider.clone(),
            plan: plan.clone(),
        });
        if waiting.len() > MAX_PENDING {
            waiting.remove(0);
        }
        Ok(PendingPlan { plan_id, plan })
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

/// Put a trash entry back where it came from. Never overwrites. A kept
/// server definition is put back by the tool's own command.
#[tauri::command]
async fn restore_trash(state: State<'_>, id: String) -> Result<RestoreReport, String> {
    let shared = state.inner().clone();
    background(move || {
        if shared.executor.is_read_only() {
            return Err(EDITING_OFF.to_string());
        }
        shared
            .executor
            .restore(&shared.host, &id)
            .map_err(|error| error.to_string())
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
            read_entity,
            set_editing,
            plan_delete,
            apply_plan,
            list_trash,
            restore_trash,
            delete_trash
        ])
        .run(tauri::generate_context!())
        .expect("error while running agentropy");
}
