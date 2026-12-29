import { renderPageToBlob } from "@/lib/renderer/pageRenderer";
import { engineApi } from "@/services/api";
import type { ExportConfig, ExportFormat, ExportResult, ProjectData } from "@/types";

export const EXPORT_PREFS_KEY = "mango_export_prefs_v1";
const LEGACY_EXPORT_PREFS_KEY = "mangaburma_export_prefs_v1";

export interface SavedExportPrefs {
  format: ExportFormat;
  imageFormat: "png" | "jpg" | "webp";
  quality: number;
  maxWidth: number;
  activePreset: string | null;
  outputDir: string;
  includeComicInfo: boolean;
  stripWidthMode: "widest" | "narrowest" | "custom";
  stripCustomWidth: number;
  stripGapPx: number;
  stripAutoSliceHeight: number;
}

export const DEFAULT_EXPORT_PREFS: SavedExportPrefs = {
  format: "cbz",
  imageFormat: "png",
  quality: 92,
  maxWidth: 0,
  activePreset: null,
  outputDir: "",
  includeComicInfo: true,
  stripWidthMode: "widest",
  stripCustomWidth: 1000,
  stripGapPx: 0,
  stripAutoSliceHeight: 0,
};

export function loadSavedExportPrefs(): SavedExportPrefs {
  try {
    let raw = localStorage.getItem(EXPORT_PREFS_KEY);
    if (!raw) {
      raw = localStorage.getItem(LEGACY_EXPORT_PREFS_KEY);
      if (raw) localStorage.setItem(EXPORT_PREFS_KEY, raw);
    }
    if (!raw) return DEFAULT_EXPORT_PREFS;
    return { ...DEFAULT_EXPORT_PREFS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_EXPORT_PREFS;
  }
}

export interface HeadlessExportOptions {
  format: ExportFormat;
  imageFormat: "png" | "jpg" | "webp";
  quality: number;
  maxWidth: number;
  outputDir?: string;
  outputFilename?: string;
  includeComicInfo: boolean;
  stripWidthMode: "widest" | "narrowest" | "custom";
  stripCustomWidth: number;
  stripGapPx: number;
  stripAutoSliceHeight: number;
  imageCacheBust?: number;
  onProgress?: (text: string) => void;
}

export async function exportProjectHeadless(
  project: ProjectData,
  opts: HeadlessExportOptions
): Promise<ExportResult> {
  if (!project.pages.length) {
    throw new Error(`Chapter "${project.name}" has no pages to export.`);
  }

  const totalPages = project.pages.length;
  const rendered: { filename: string; blob: Blob }[] = new Array(totalPages);
  // Stitch/re-encode formats (vertical_strip) upload lossless PNG so Python encodes lossy JPG/WebP only once
  const uploadFormat =
    opts.format === "vertical_strip"
      ? "png"
      : opts.format === "pdf" && opts.imageFormat === "webp"
      ? "jpg"
      : opts.imageFormat;
  const renderMime: "image/png" | "image/jpeg" | "image/webp" =
    uploadFormat === "jpg"
      ? "image/jpeg"
      : uploadFormat === "webp"
      ? "image/webp"
      : "image/png";
  const renderExt = uploadFormat === "jpg" ? "jpg" : uploadFormat === "webp" ? "webp" : "png";
  const renderQuality =
    uploadFormat === "png" ? 1.0 : Math.min(0.98, Math.max(0.6, opts.quality / 100));
  const targetMaxW = opts.maxWidth > 0 ? opts.maxWidth : null;
  const cacheBust = opts.imageCacheBust ?? Date.now();

  const CONCURRENCY = Math.min(3, totalPages);
  let nextIdx = 0;
  let doneCount = 0;
  const targetLang = project.targetLanguage ?? "my";
  opts.onProgress?.(`Rendering ${totalPages} page(s) in parallel...`);

  const worker = async () => {
    while (true) {
      const i = nextIdx++;
      if (i >= totalPages) break;
      const page = project.pages[i];
      const srcRel = page.cleanedFile || page.originalFile;
      const scaledMaxDim =
        targetMaxW && targetMaxW > 0
          ? Math.max(
              targetMaxW,
              Math.round((page.height / Math.max(1, page.width)) * targetMaxW)
            )
          : undefined;
      const reqMaxDim =
        renderExt !== "png" && scaledMaxDim && scaledMaxDim <= 4096 ? scaledMaxDim : undefined;
      const blob = await renderPageToBlob(
        engineApi.fileUrl(project.id, srcRel, cacheBust, reqMaxDim),
        page.width,
        page.height,
        page.regions,
        renderMime,
        renderQuality,
        targetMaxW,
        targetLang
      );
      rendered[i] = {
        filename: `${String(i + 1).padStart(3, "0")}.${renderExt}`,
        blob,
      };
      doneCount += 1;
      opts.onProgress?.(`Rendered ${doneCount} of ${totalPages} page(s)...`);
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  opts.onProgress?.(`Packaging ${opts.format.toUpperCase()} export...`);
  const cfg: ExportConfig = {
    format: opts.format,
    imageFormat: opts.imageFormat,
    quality: opts.quality,
    outputDir: (opts.outputDir || "").trim() || null,
    outputFilename: (opts.outputFilename || "").trim() || null,
    maxWidth: targetMaxW,
    includeComicInfo: opts.includeComicInfo,
    title: project.name,
    readingDirection: project.readingDirection,
    targetLanguage: targetLang,
    stripWidthMode: opts.stripWidthMode,
    stripCustomWidth: opts.stripCustomWidth,
    stripGapPx: opts.stripGapPx,
    stripGapColor: "#FFFFFF",
    stripAutoSliceHeight: opts.stripAutoSliceHeight,
  };

  return engineApi.exportProject(project.id, cfg, rendered);
}
