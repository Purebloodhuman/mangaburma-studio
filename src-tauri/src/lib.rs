mod keychain;
mod sidecar;

use sidecar::{EngineInfo, SidecarManager};
use std::path::PathBuf;
use std::process::Command;
use tauri::{Manager, RunEvent};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

fn resolve_data_dir(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_local_data_dir()
        .unwrap_or_else(|_| default_data_dir())
}

#[tauri::command]
async fn get_engine_info(app: tauri::AppHandle) -> Result<EngineInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<SidecarManager>();
        if let Some(info) = state.get_info() {
            return Ok(info);
        }
        let data_dir = resolve_data_dir(&app);
        state.start(data_dir)
    })
    .await
    .map_err(|e| format!("Sidecar task failed: {e}"))?
}

#[tauri::command]
async fn stop_engine_for_update(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<SidecarManager>();
        state.stop_for_update();
    })
    .await
    .map_err(|e| format!("Sidecar stop task failed: {e}"))
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err(format!("Path does not exist: {path}"));
    }
    #[cfg(target_os = "windows")]
    {
        let normalized = path.replace('/', "\\");
        if target.is_file() {
            Command::new("explorer")
                .raw_arg(format!("/select,\"{}\"", normalized.replace('"', "")))
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {e}"))?;
        } else {
            Command::new("explorer")
                .arg(&normalized)
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {e}"))?;
        }
    }
    #[cfg(target_os = "macos")]
    {
        if target.is_file() {
            Command::new("open")
                .args(["-R", "--", &path])
                .spawn()
                .map_err(|e| format!("Failed to open Finder: {e}"))?;
        } else {
            Command::new("open")
                .args(["--", &path])
                .spawn()
                .map_err(|e| format!("Failed to open Finder: {e}"))?;
        }
    }
    #[cfg(target_os = "linux")]
    {
        let open_target = if target.is_file() {
            target.parent().unwrap_or(&target).to_string_lossy().to_string()
        } else {
            path
        };
        Command::new("xdg-open")
            .arg(open_target)
            .spawn()
            .map_err(|e| format!("Failed to open file manager: {e}"))?;
    }
    Ok(())
}

fn default_data_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("MangaBurmaStudio")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let sidecar = SidecarManager::new();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(sidecar)
        .setup(|app| {
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let data_dir = resolve_data_dir(&handle);
                let manager = handle.state::<SidecarManager>();
                if let Err(err) = manager.start(data_dir) {
                    eprintln!("[MangaBurma] Warning: failed to auto-start ML engine: {err}");
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_engine_info,
            stop_engine_for_update,
            reveal_path,
            keychain::save_api_key,
            keychain::get_api_key,
            keychain::delete_api_key,
            keychain::list_saved_key_providers,
        ])
        .build(tauri::generate_context!())
        .expect("error while building MangaBurma Studio");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            let manager = app_handle.state::<SidecarManager>();
            manager.stop();
        }
    });
}
