//! The desktop shell: a thin layer that exposes the core to the UI.
//!
//! There is no HTTP server and no file-system, shell or network plugin. The
//! UI can call exactly the commands registered below, and it never passes a
//! path: it passes the id of an item from the last scan.

use std::sync::{Arc, Mutex, MutexGuard};

use agentropy_core::{Body, Host, Inventory, Page, Registry, ScanRequest, scan_all};

struct Shared {
    host: Host,
    registry: Registry,
    last_scan: Mutex<Option<Inventory>>,
}

impl Shared {
    fn last_scan(&self) -> MutexGuard<'_, Option<Inventory>> {
        // A panic while holding the lock leaves the data usable.
        self.last_scan
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Scan every provider. Runs off the UI thread: transcripts can be large.
#[tauri::command]
async fn scan(state: tauri::State<'_, Arc<Shared>>) -> Result<Inventory, String> {
    let shared = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let inventory = scan_all(&shared.registry, &shared.host, &ScanRequest::default());
        *shared.last_scan() = Some(inventory.clone());
        inventory
    })
    .await
    .map_err(|error| format!("The scan stopped unexpectedly: {error}"))
}

/// Load the content of one item found by the last scan.
#[tauri::command]
async fn read_entity(state: tauri::State<'_, Arc<Shared>>, id: String) -> Result<Body, String> {
    let shared = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let entity = shared
            .last_scan()
            .as_ref()
            .and_then(|inventory| {
                inventory
                    .entities
                    .iter()
                    .find(|entity| entity.id == id)
                    .cloned()
            })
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
    .map_err(|error| format!("Reading the item stopped unexpectedly: {error}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let host = Host::system().expect("agentropy needs a home folder (USERPROFILE or HOME)");
    let shared = Arc::new(Shared {
        host,
        registry: Registry::builtin(),
        last_scan: Mutex::new(None),
    });

    tauri::Builder::default()
        .manage(shared)
        .invoke_handler(tauri::generate_handler![scan, read_entity])
        .run(tauri::generate_context!())
        .expect("error while running agentropy");
}
