mod discovery;
mod store;

use discovery::{DiscoveryResult, Endpoint};
use serde::Serialize;
use store::{PinnedFileRecord, Store, UploadOutboxItem};
use tauri::{Manager, State};

type CmdResult<T> = Result<T, String>;

fn err<E: ToString>(e: E) -> String {
    e.to_string()
}

#[derive(Serialize)]
struct RuntimeInfo {
    os: &'static str,
    mobile: bool,
}

#[tauri::command]
fn runtime_info() -> RuntimeInfo {
    RuntimeInfo {
        os: std::env::consts::OS,
        mobile: cfg!(any(target_os = "android", target_os = "ios")),
    }
}

#[tauri::command]
async fn discover_backend(
    endpoints: Vec<Endpoint>,
    expected_instance_id: Option<String>,
    timeout_ms: Option<u64>,
) -> CmdResult<DiscoveryResult> {
    discovery::discover(endpoints, expected_instance_id, timeout_ms.unwrap_or(1800)).await
}

#[tauri::command]
fn store_kv_get(store: State<Store>, key: String) -> CmdResult<Option<String>> {
    store.kv_get(&key).map_err(err)
}

#[tauri::command]
fn store_kv_set(store: State<Store>, key: String, value: String) -> CmdResult<()> {
    store.kv_set(&key, &value).map_err(err)
}

#[tauri::command]
fn store_pin_file(store: State<Store>, record: PinnedFileRecord) -> CmdResult<()> {
    store.pin_file(&record).map_err(err)
}

#[tauri::command]
fn store_list_pinned(store: State<Store>) -> CmdResult<Vec<PinnedFileRecord>> {
    store.list_pinned().map_err(err)
}

#[tauri::command]
fn store_unpin_file(store: State<Store>, asset_id: String) -> CmdResult<usize> {
    store.unpin_file(&asset_id).map_err(err)
}

#[tauri::command]
fn store_outbox_push(store: State<Store>, item: UploadOutboxItem) -> CmdResult<()> {
    store.outbox_push(&item).map_err(err)
}

#[tauri::command]
fn store_outbox_list(store: State<Store>) -> CmdResult<Vec<UploadOutboxItem>> {
    store.outbox_list().map_err(err)
}

#[tauri::command]
fn store_outbox_remove(store: State<Store>, id: String) -> CmdResult<usize> {
    store.outbox_remove(&id).map_err(err)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            app.manage(Store::open(dir.join("lemon_hub.db"))?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            runtime_info,
            discover_backend,
            store_kv_get,
            store_kv_set,
            store_pin_file,
            store_list_pinned,
            store_unpin_file,
            store_outbox_push,
            store_outbox_list,
            store_outbox_remove,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Lemon Hub mobile");
}
