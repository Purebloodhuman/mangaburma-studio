mod keychain;
mod sidecar;

use sidecar::{EngineInfo, SidecarManager};
use std::path::PathBuf;
use std::process::Command;
use tauri::{Manager, RunEvent, State};

fn resolve_data_dir(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_local_data_dir()
        .unwrap_or_else(|_| default_data_dir())
}

#[tauri::command]
fn get_engine_info(
    app: tauri::AppHandle,
    state: State<'_, SidecarManager>,
) -> Result<EngineInfo, String> {
    if let Some(info) = state.get_info() {
        return Ok(info);
    }
    let data_dir = resolve_data_dir(&app);
    state.start(data_dir)
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err(format!("Path does not exist: {path}"));
    }
    #[cfg(target_os = "windows")]
    {
        if target.is_file() {
            Command::new("explorer")
                .args(["/select,", &path])
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {e}"))?;
        } else {
            Command::new("explorer")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {e}"))?;
        }
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-R", &path])
            .spawn()
            .map_err(|e| format!("Failed to open Finder: {e}"))?;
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
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .manage(sidecar)
        .setup(|app| {
            let data_dir = resolve_data_dir(app.handle());
            let manager = app.state::<SidecarManager>();
            if let Err(err) = manager.start(data_dir) {
                eprintln!("[MangaBurma] Warning: failed to auto-start ML engine: {err}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_engine_info,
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
