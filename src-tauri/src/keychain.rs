use keyring::Entry;
use std::path::{Path, PathBuf};
use tauri::Manager;

const SERVICE_NAME: &str = "mango-studio";
const LEGACY_SERVICE_NAME: &str = "mangaburma-studio";
const KNOWN_PROVIDERS: &[&str] = &["gemini", "openai", "claude", "openrouter", "custom"];
const MANIFEST_FILE: &str = "saved_key_providers.json";

fn manifest_path(dir: &Path) -> PathBuf {
    dir.join(MANIFEST_FILE)
}

fn read_manifest(dir: &Path) -> Vec<String> {
    std::fs::read_to_string(manifest_path(dir))
        .ok()
        .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
        .unwrap_or_default()
}

fn write_manifest(dir: &Path, providers: &[String]) {
    let _ = std::fs::create_dir_all(dir);
    if let Ok(json) = serde_json::to_string(providers) {
        let _ = std::fs::write(manifest_path(dir), json);
    }
}

fn update_manifest(dir: &Path, provider: &str, present: bool) {
    let mut list = read_manifest(dir);
    if present {
        if !list.iter().any(|p| p == provider) {
            list.push(provider.to_string());
        }
    } else {
        list.retain(|p| p != provider);
    }
    write_manifest(dir, &list);
}

fn save_api_key_sync(provider: &str, api_key: &str) -> Result<bool, String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        delete_api_key_sync(provider)?;
        return Ok(false);
    }
    let entry = Entry::new(SERVICE_NAME, provider).map_err(|e| format!("Keychain error: {e}"))?;
    entry
        .set_password(trimmed)
        .map_err(|e| format!("Failed to save API key: {e}"))?;
    Ok(true)
}

fn get_api_key_sync(provider: &str) -> Result<Option<String>, String> {
    let entry = Entry::new(SERVICE_NAME, provider).map_err(|e| format!("Keychain error: {e}"))?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => {
            // One-time seamless fallback & migration from legacy MangaBurma Studio keychain entry
            if let Ok(legacy) = Entry::new(LEGACY_SERVICE_NAME, provider) {
                if let Ok(secret) = legacy.get_password() {
                    let _ = entry.set_password(&secret);
                    return Ok(Some(secret));
                }
            }
            Ok(None)
        }
        Err(e) => Err(format!("Failed to read API key: {e}")),
    }
}

fn delete_api_key_sync(provider: &str) -> Result<(), String> {
    let entry = Entry::new(SERVICE_NAME, provider).map_err(|e| format!("Keychain error: {e}"))?;
    if let Ok(legacy) = Entry::new(LEGACY_SERVICE_NAME, provider) {
        let _ = legacy.delete_credential();
    }
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete API key: {e}")),
    }
}

#[tauri::command]
pub async fn save_api_key(
    app: tauri::AppHandle,
    provider: String,
    api_key: String,
) -> Result<(), String> {
    let data_dir = app.path().app_local_data_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        let present = save_api_key_sync(&provider, &api_key)?;
        if let Some(dir) = data_dir {
            update_manifest(&dir, &provider, present);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Keychain task failed: {e}"))?
}

#[tauri::command]
pub async fn get_api_key(provider: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || get_api_key_sync(&provider))
        .await
        .map_err(|e| format!("Keychain task failed: {e}"))?
}

#[tauri::command]
pub async fn delete_api_key(app: tauri::AppHandle, provider: String) -> Result<(), String> {
    let data_dir = app.path().app_local_data_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        delete_api_key_sync(&provider)?;
        if let Some(dir) = data_dir {
            update_manifest(&dir, &provider, false);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Keychain task failed: {e}"))?
}

#[tauri::command]
pub async fn list_saved_key_providers(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let data_dir = app.path().app_local_data_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        // On unsigned ad-hoc macOS builds, reading every Keychain entry at boot triggers
        // up to 5 blocking authorization dialogs; read the non-secret presence manifest instead.
        #[cfg(target_os = "macos")]
        {
            return Ok(data_dir
                .map(|dir| {
                    read_manifest(&dir)
                        .into_iter()
                        .filter(|p| KNOWN_PROVIDERS.contains(&p.as_str()))
                        .collect()
                })
                .unwrap_or_default());
        }
        #[cfg(not(target_os = "macos"))]
        {
            let mut saved = Vec::new();
            for provider in KNOWN_PROVIDERS {
                if matches!(get_api_key_sync(provider), Ok(Some(_))) {
                    saved.push((*provider).to_string());
                }
            }
            if let Some(dir) = data_dir {
                write_manifest(&dir, &saved);
            }
            Ok(saved)
        }
    })
    .await
    .map_err(|e| format!("Keychain task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keychain_roundtrip() {
        let test_provider = "__mango_unit_test__";
        let secret = "mb-test-secret-12345";
        save_api_key_sync(test_provider, secret).expect("save_api_key_sync failed");
        let loaded = get_api_key_sync(test_provider).expect("get_api_key_sync failed");
        assert_eq!(loaded.as_deref(), Some(secret));
        delete_api_key_sync(test_provider).expect("delete_api_key_sync failed");
        let after = get_api_key_sync(test_provider).expect("get_api_key_sync after delete failed");
        assert_eq!(after, None);
    }
}
