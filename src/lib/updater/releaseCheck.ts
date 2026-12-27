export type ClientPlatform = "windows" | "macos" | "other";

export function detectClientPlatform(runtimePlatform?: string | null): ClientPlatform {
  const rp = (runtimePlatform || "").trim().toLowerCase();
  if (rp.includes("darwin") || rp.includes("mac")) return "macos";
  if (rp === "win32" || rp === "windows" || rp.startsWith("win")) return "windows";

  if (typeof navigator !== "undefined") {
    const navStr = `${navigator.platform || ""} ${navigator.userAgent || ""}`.toLowerCase();
    if (navStr.includes("darwin") || navStr.includes("mac")) return "macos";
    if (navStr.includes("windows") || navStr.includes("win32") || navStr.includes("win64")) {
      return "windows";
    }
  }

  return "other";
}

export function hasReadyReleaseAsset(
  assets: ReadonlyArray<{ name?: string }> | null | undefined,
  platform: ClientPlatform
): boolean {
  if (!assets || assets.length === 0) return false;
  const names = assets
    .map((a) => (a.name || "").trim().toLowerCase())
    .filter((name) => name.length > 0 && !name.endsWith(".sig"));

  if (names.length === 0) return false;

  if (platform === "windows") {
    return names.some((name) => /(-setup\.exe|\.msi|windows.*\.zip)$/i.test(name));
  }
  if (platform === "macos") {
    return names.some((name) => /(\.dmg|\.app\.tar\.gz)$/i.test(name));
  }
  return names.some((name) =>
    /(\.exe|\.msi|\.dmg|\.app\.tar\.gz|\.appimage|\.deb|\.rpm|\.zip)$/i.test(name)
  );
}
