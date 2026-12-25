import type { EngineInfo } from "@/types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const FALLBACK_DEV_ENGINE: EngineInfo = {
  baseUrl: "http://127.0.0.1:8765",
  token: "",
  dataDir: ".local_data",
  platform: "web",
  ready: true,
};

export async function getEngineInfo(): Promise<EngineInfo> {
  if (!isTauriRuntime()) {
    return FALLBACK_DEV_ENGINE;
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<EngineInfo>("get_engine_info");
}

export async function saveApiKey(provider: string, apiKey: string): Promise<void> {
  if (!isTauriRuntime()) {
    if (!apiKey.trim()) {
      localStorage.removeItem(`mb_key_${provider}`);
    } else {
      localStorage.setItem(`mb_key_${provider}`, apiKey.trim());
    }
    return;
  }
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("save_api_key", { provider, apiKey });
}

export async function getApiKey(provider: string): Promise<string> {
  if (!isTauriRuntime()) {
    return localStorage.getItem(`mb_key_${provider}`) || "";
  }
  const { invoke } = await import("@tauri-apps/api/core");
  const key = await invoke<string | null>("get_api_key", { provider });
  return key || "";
}

export async function deleteApiKey(provider: string): Promise<void> {
  if (!isTauriRuntime()) {
    localStorage.removeItem(`mb_key_${provider}`);
    return;
  }
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("delete_api_key", { provider });
}

export async function listSavedKeyProviders(): Promise<string[]> {
  if (!isTauriRuntime()) {
    return ["gemini", "openai", "claude", "openrouter", "custom"].filter(
      (p) => Boolean(localStorage.getItem(`mb_key_${p}`))
    );
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string[]>("list_saved_key_providers");
}

export async function revealPath(path: string): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("reveal_path", { path });
}

export async function pickMangaFilesNative(): Promise<string[] | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: true,
    title: "Select Manga Images or Archives (ZIP / CBZ)",
    filters: [
      {
        name: "Manga Pages & Archives",
        extensions: ["png", "jpg", "jpeg", "webp", "bmp", "zip", "cbz"],
      },
    ],
  });
  if (!selected) return null;
  return Array.isArray(selected) ? selected : [selected];
}

export async function pickFolderNative(title = "Select Folder"): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    directory: true,
    multiple: false,
    title,
  });
  if (!selected || Array.isArray(selected)) return null;
  return selected;
}
