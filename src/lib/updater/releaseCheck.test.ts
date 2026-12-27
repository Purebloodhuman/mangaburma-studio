import { describe, expect, it } from "vitest";
import { detectClientPlatform, hasReadyReleaseAsset } from "./releaseCheck";

describe("releaseCheck updater readiness guard", () => {
  it("maps runtime platform strings accurately", () => {
    expect(detectClientPlatform("win32")).toBe("windows");
    expect(detectClientPlatform("windows")).toBe("windows");
    expect(detectClientPlatform("darwin")).toBe("macos");
    expect(detectClientPlatform("macOS")).toBe("macos");
  });

  it("returns false for empty, signature-only, or source-only asset lists", () => {
    expect(hasReadyReleaseAsset([], "windows")).toBe(false);
    expect(hasReadyReleaseAsset(undefined, "macos")).toBe(false);
    expect(
      hasReadyReleaseAsset([{ name: "MangaBurma.Studio_0.2.3_x64-setup.exe.sig" }], "windows")
    ).toBe(false);
    expect(hasReadyReleaseAsset([{ name: "Source code (zip)" }], "windows")).toBe(false);
    expect(hasReadyReleaseAsset([{ name: "Source code (tar.gz)" }], "macos")).toBe(false);
    expect(hasReadyReleaseAsset([{ name: "latest.json" }], "other")).toBe(false);
  });

  it("returns true on macOS and false on Windows when only macOS assets exist", () => {
    const macAssets = [
      { name: "MangaBurma.Studio_0.2.3_aarch64.dmg" },
      { name: "MangaBurma.Studio.app.tar.gz" },
      { name: "MangaBurma.Studio.app.tar.gz.sig" },
    ];
    expect(hasReadyReleaseAsset(macAssets, "macos")).toBe(true);
    expect(hasReadyReleaseAsset(macAssets, "windows")).toBe(false);
  });

  it("returns true on Windows and false on macOS when Windows installer or portable exists", () => {
    expect(
      hasReadyReleaseAsset([{ name: "MangaBurma.Studio_0.2.3_x64-setup.exe" }], "windows")
    ).toBe(true);
    expect(
      hasReadyReleaseAsset([{ name: "MangaBurma-Studio-v0.2.3-windows-x64-portable.zip" }], "windows")
    ).toBe(true);
    expect(
      hasReadyReleaseAsset([{ name: "MangaBurma.Studio_0.2.3_x64-setup.exe" }], "macos")
    ).toBe(false);
    expect(
      hasReadyReleaseAsset([{ name: "MangaBurma-Studio-v0.2.3-windows-x64-portable.zip" }], "macos")
    ).toBe(false);
  });
});
