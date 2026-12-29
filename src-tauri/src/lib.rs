mod keychain;
mod sidecar;

use sidecar::{EngineInfo, SidecarManager};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Once;
use tauri::{Manager, RunEvent};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

const MIGRATION_MARKER: &str = ".migrated_from_mangaburma";
const LEGACY_DATA_DIRS: &[&str] = &["com.mangaburma.studio", "MangaBurmaStudio"];
static MIGRATE_ONCE: Once = Once::new();

fn copy_dir_recursive_missing(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if src_path.is_dir() {
            copy_dir_recursive_missing(&src_path, &dst_path)?;
        } else if !dst_path.exists() {
            let _ = std::fs::copy(&src_path, &dst_path);
        }
    }
    Ok(())
}

fn migrate_legacy_data_dir_if_needed(target_dir: &Path) {
    let marker = target_dir.join(MIGRATION_MARKER);
    if marker.exists() {
        return;
    }
    let _ = std::fs::create_dir_all(target_dir);

    let target_projects = target_dir.join("projects");
    let target_has_projects = target_projects
        .read_dir()
        .map(|mut it| it.any(|e| e.ok().map(|x| x.path().is_dir()).unwrap_or(false)))
        .unwrap_or(false);

    if !target_has_projects {
        if let Some(parent) = target_dir.parent() {
            for legacy_name in LEGACY_DATA_DIRS {
                let legacy_dir = parent.join(legacy_name);
                if legacy_dir == target_dir || !legacy_dir.is_dir() {
                    continue;
                }
                for sub in ["projects", "models", "exports"] {
                    let src_sub = legacy_dir.join(sub);
                    if src_sub.is_dir() {
                        let _ = copy_dir_recursive_missing(&src_sub, &target_dir.join(sub));
                    }
                }
                for file in ["series_glossaries.json", "saved_key_providers.json"] {
                    let src_file = legacy_dir.join(file);
                    let dst_file = target_dir.join(file);
                    if src_file.is_file() && !dst_file.exists() {
                        let _ = std::fs::copy(&src_file, &dst_file);
                    }
                }
                break;
            }
        }
    }

    let _ = std::fs::write(marker, "migrated");
}

fn resolve_data_dir(app: &tauri::AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| default_data_dir());
    MIGRATE_ONCE.call_once(|| migrate_legacy_data_dir_if_needed(&dir));
    dir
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
        .join("MangoStudio")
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
                    eprintln!("[Mango] Warning: failed to auto-start ML engine: {err}");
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
        .expect("error while building Mango Studio");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            let manager = app_handle.state::<SidecarManager>();
            manager.stop();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_data_dir_migrates_once() {
        let base = std::env::temp_dir().join(format!(
            "mango_migrate_test_{}",
            rand::random::<u64>()
        ));
        let legacy = base.join("com.mangaburma.studio");
        let target = base.join("com.mango.studio");

        let legacy_proj = legacy.join("projects").join("ch1");
        std::fs::create_dir_all(&legacy_proj).unwrap();
        std::fs::write(legacy_proj.join("project.json"), r#"{"id":"ch1"}"#).unwrap();
        std::fs::write(legacy.join("series_glossaries.json"), "[]").unwrap();

        migrate_legacy_data_dir_if_needed(&target);

        assert!(target.join("projects").join("ch1").join("project.json").is_file());
        assert!(target.join("series_glossaries.json").is_file());
        assert!(target.join(MIGRATION_MARKER).is_file());

        // Remove migrated file and re-run: marker prevents re-migration
        std::fs::remove_file(target.join("series_glossaries.json")).unwrap();
        migrate_legacy_data_dir_if_needed(&target);
        assert!(!target.join("series_glossaries.json").exists());

        let _ = std::fs::remove_dir_all(&base);
    }
}
