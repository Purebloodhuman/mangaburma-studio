use keyring::Entry;

const SERVICE_NAME: &str = "mangaburma-studio";
const KNOWN_PROVIDERS: &[&str] = &["gemini", "openai", "claude", "openrouter", "custom"];

#[tauri::command]
pub fn save_api_key(provider: String, api_key: String) -> Result<(), String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return delete_api_key(provider);
    }
    let entry = Entry::new(SERVICE_NAME, &provider).map_err(|e| format!("Keychain error: {e}"))?;
    entry
        .set_password(trimmed)
        .map_err(|e| format!("Failed to save API key: {e}"))
}

#[tauri::command]
pub fn get_api_key(provider: String) -> Result<Option<String>, String> {
    let entry = Entry::new(SERVICE_NAME, &provider).map_err(|e| format!("Keychain error: {e}"))?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Failed to read API key: {e}")),
    }
}

#[tauri::command]
pub fn delete_api_key(provider: String) -> Result<(), String> {
    let entry = Entry::new(SERVICE_NAME, &provider).map_err(|e| format!("Keychain error: {e}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete API key: {e}")),
    }
}

#[tauri::command]
pub fn list_saved_key_providers() -> Result<Vec<String>, String> {
    let mut saved = Vec::new();
    for provider in KNOWN_PROVIDERS {
        if let Ok(entry) = Entry::new(SERVICE_NAME, provider) {
            if entry.get_password().is_ok() {
                saved.push((*provider).to_string());
            }
        }
    }
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keychain_roundtrip() {
        let test_provider = "__mangaburma_unit_test__".to_string();
        let secret = "mb-test-secret-12345".to_string();
        save_api_key(test_provider.clone(), secret.clone()).expect("save_api_key failed");
        let loaded = get_api_key(test_provider.clone()).expect("get_api_key failed");
        assert_eq!(loaded.as_deref(), Some(secret.as_str()));
        delete_api_key(test_provider.clone()).expect("delete_api_key failed");
        let after = get_api_key(test_provider).expect("get_api_key after delete failed");
        assert_eq!(after, None);
    }
}
