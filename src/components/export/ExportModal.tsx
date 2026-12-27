import React, { useEffect, useState } from "react";
import {
  BookBookmark,
  CheckCircle,
  DownloadSimple,
  FileArchive,
  FileImage,
  FilePdf,
  FolderOpen,
  Lightning,
  PaperPlaneTilt,
  Rows,
  X,
} from "@phosphor-icons/react";
import { renderPageToBlob } from "@/lib/renderer/pageRenderer";
import { engineApi } from "@/services/api";
import { isTauriRuntime, pickFolderNative, revealPath } from "@/services/tauri";
import { useStudioStore } from "@/stores/useStudioStore";
import type { ExportConfig, ExportFormat, ExportResult } from "@/types";

const FORMAT_OPTIONS: {
  id: ExportFormat;
  title: string;
  desc: string;
  icon: React.FC<{ size?: number; className?: string }>;
}[] = [
  {
    id: "cbz",
    title: "CBZ (Comic Archive)",
    desc: "Standard manga reader archive with ComicInfo.xml metadata",
    icon: FileArchive,
  },
  {
    id: "pdf",
    title: "PDF Document",
    desc: "Multi-page chapter matching each page's exact ratio (no margins)",
    icon: FilePdf,
  },
  {
    id: "epub",
    title: "EPUB 3 (Fixed-Layout)",
    desc: "Pre-paginated manga EPUB for Apple Books, Kobo, Kindle & Calibre",
    icon: BookBookmark,
  },
  {
    id: "images_zip",
    title: "ZIP of Images",
    desc: "Compressed ZIP containing numbered PNG / JPG / WebP pages",
    icon: FileArchive,
  },
  {
    id: "images_folder",
    title: "Image Folder",
    desc: "Export individual numbered PNG / JPG / WebP images into a folder",
    icon: FileImage,
  },
  {
    id: "vertical_strip",
    title: "Long Vertical Strip",
    desc: "Webtoon-style stitched vertical strip with width sync & auto-slicing",
    icon: Rows,
  },
];

const EXPORT_PREFS_KEY = "mangaburma_export_prefs_v1";

interface SavedExportPrefs {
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

const DEFAULT_EXPORT_PREFS: SavedExportPrefs = {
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

function loadSavedExportPrefs(): SavedExportPrefs {
  try {
    const raw = localStorage.getItem(EXPORT_PREFS_KEY);
    if (!raw) return DEFAULT_EXPORT_PREFS;
    return { ...DEFAULT_EXPORT_PREFS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_EXPORT_PREFS;
  }
}

export const ExportModal: React.FC = () => {
  const {
    exportOpen,
    project,
    activePageId,
    health,
    imageCacheBust,
    setExportOpen,
    showToast,
  } = useStudioStore();

  const initial = loadSavedExportPrefs();
  const [format, setFormat] = useState<ExportFormat>(initial.format);
  const [imageFormat, setImageFormat] = useState<"png" | "jpg" | "webp">(initial.imageFormat);
  const [quality, setQuality] = useState(initial.quality);
  const [maxWidth, setMaxWidth] = useState<number>(initial.maxWidth); // 0 = original native resolution
  const [activePreset, setActivePreset] = useState<string | null>(initial.activePreset);
  const [outputDir, setOutputDir] = useState<string>(initial.outputDir);
  const [outputFilename, setOutputFilename] = useState<string>("");
  const [includeComicInfo, setIncludeComicInfo] = useState(initial.includeComicInfo);
  const [stripWidthMode, setStripWidthMode] = useState<"widest" | "narrowest" | "custom">(
    initial.stripWidthMode
  );
  const [stripCustomWidth, setStripCustomWidth] = useState(initial.stripCustomWidth);
  const [stripGapPx, setStripGapPx] = useState(initial.stripGapPx);
  const [stripAutoSliceHeight, setStripAutoSliceHeight] = useState(initial.stripAutoSliceHeight);

  const [exporting, setExporting] = useState(false);
  const [progressText, setProgressText] = useState("");
  const [result, setResult] = useState<ExportResult | null>(null);

  useEffect(() => {
    try {
      const payload: SavedExportPrefs = {
        format,
        imageFormat,
        quality,
        maxWidth,
        activePreset,
        outputDir,
        includeComicInfo,
        stripWidthMode,
        stripCustomWidth,
        stripGapPx,
        stripAutoSliceHeight,
      };
      localStorage.setItem(EXPORT_PREFS_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
  }, [
    format,
    imageFormat,
    quality,
    maxWidth,
    activePreset,
    outputDir,
    includeComicInfo,
    stripWidthMode,
    stripCustomWidth,
    stripGapPx,
    stripAutoSliceHeight,
  ]);

  const applyPreset = (
    id: string,
    cfg: {
      format: ExportFormat;
      imageFormat: "png" | "jpg" | "webp";
      quality: number;
      maxWidth: number;
      includeComicInfo?: boolean;
      stripAutoSliceHeight?: number;
    }
  ) => {
    setActivePreset(id);
    setFormat(cfg.format);
    setImageFormat(cfg.imageFormat);
    setQuality(cfg.quality);
    setMaxWidth(cfg.maxWidth);
    if (cfg.includeComicInfo !== undefined) setIncludeComicInfo(cfg.includeComicInfo);
    if (cfg.stripAutoSliceHeight !== undefined) setStripAutoSliceHeight(cfg.stripAutoSliceHeight);
  };

  useEffect(() => {
    if (!exportOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !exporting) setExportOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [exportOpen, exporting, setExportOpen]);

  if (!exportOpen || !project) return null;

  const activePage = project.pages.find((p) => p.id === activePageId) || project.pages[0] || null;

  const handleChooseDir = async () => {
    const picked = await pickFolderNative("Choose Export Output Folder");
    if (picked) setOutputDir(picked);
  };

  const handleDownloadCurrentPage = async () => {
    if (!activePage) return;
    setExporting(true);
    setProgressText(`Rendering ${activePage.filename}...`);
    try {
      const srcRel = activePage.cleanedFile || activePage.originalFile;
      const mime =
        imageFormat === "jpg"
          ? "image/jpeg"
          : imageFormat === "webp"
          ? "image/webp"
          : "image/png";
      // Only use the fast pre-scaled WebP preview for lossy formats (JPG/WebP) within the
      // backend's 4096px cap; lossless PNG and tall webtoons (>4096px) always use the native file.
      const scaledMaxDim =
        maxWidth > 0
          ? Math.max(
              maxWidth,
              Math.round((activePage.height / Math.max(1, activePage.width)) * maxWidth)
            )
          : undefined;
      const reqMaxDim =
        imageFormat !== "png" && scaledMaxDim && scaledMaxDim <= 4096 ? scaledMaxDim : undefined;
      const blob = await renderPageToBlob(
        engineApi.fileUrl(project.id, srcRel, imageCacheBust, reqMaxDim),
        activePage.width,
        activePage.height,
        activePage.regions,
        mime,
        quality / 100,
        maxWidth > 0 ? maxWidth : null
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const baseName = activePage.filename.replace(/\.[^.]+$/, "");
      a.download = `${baseName}_MM.${imageFormat}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`Downloaded ${a.download}`, "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to render page", "error");
    } finally {
      setExporting(false);
      setProgressText("");
    }
  };

  const handleRunExport = async () => {
    if (!project.pages.length) return;
    setExporting(true);
    setResult(null);

    try {
      const totalPages = project.pages.length;
      const rendered: { filename: string; blob: Blob }[] = new Array(totalPages);
      // Stitch/re-encode formats (vertical_strip) upload lossless PNG so Python encodes lossy JPG/WebP only once
      const uploadFormat = format === "vertical_strip" ? "png" : format === "pdf" && imageFormat === "webp" ? "jpg" : imageFormat;
      const renderMime: "image/png" | "image/jpeg" | "image/webp" =
        uploadFormat === "jpg"
          ? "image/jpeg"
          : uploadFormat === "webp"
          ? "image/webp"
          : "image/png";
      const renderExt = uploadFormat === "jpg" ? "jpg" : uploadFormat === "webp" ? "webp" : "png";
      const renderQuality = uploadFormat === "png" ? 1.0 : Math.min(0.98, Math.max(0.6, quality / 100));
      const targetMaxW = maxWidth > 0 ? maxWidth : null;

      // Parallel page compositing (3 concurrent canvases) cuts export time ~3x while staying RAM-safe on 4K scans
      const CONCURRENCY = Math.min(3, totalPages);
      let nextIdx = 0;
      let doneCount = 0;
      setProgressText(`Rendering ${totalPages} Burmese page(s) in parallel...`);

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
            engineApi.fileUrl(project.id, srcRel, imageCacheBust, reqMaxDim),
            page.width,
            page.height,
            page.regions,
            renderMime,
            renderQuality,
            targetMaxW
          );
          rendered[i] = {
            filename: `${String(i + 1).padStart(3, "0")}.${renderExt}`,
            blob,
          };
          doneCount += 1;
          setProgressText(`Rendered ${doneCount} of ${totalPages} page(s)...`);
        }
      };

      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

      setProgressText(`Packaging ${format.toUpperCase()} export...`);
      const cfg: ExportConfig = {
        format,
        imageFormat,
        quality,
        outputDir: outputDir.trim() || null,
        outputFilename: outputFilename.trim() || null,
        maxWidth: targetMaxW,
        includeComicInfo,
        title: project.name,
        readingDirection: project.readingDirection,
        stripWidthMode,
        stripCustomWidth,
        stripGapPx,
        stripGapColor: "#FFFFFF",
        stripAutoSliceHeight,
      };

      const res = await engineApi.exportProject(project.id, cfg, rendered);
      setResult(res);
      showToast(`Exported ${res.pageCount} page(s) successfully!`, "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Export failed", "error");
    } finally {
      setExporting(false);
      setProgressText("");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => !exporting && setExportOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[90vh] rounded-2xl border studio-card shadow-2xl flex flex-col overflow-hidden studio-enter"
      >
        <div className="h-13 shrink-0 px-5 border-b border-[var(--color-border)] studio-panel flex items-center justify-between">
          <div>
            <h2 id="export-modal-title" className="text-sm font-heading font-bold">
              Export Translated Manga
            </h2>
            <p className="text-[11px] studio-muted">
              {project.name} • {project.pages.length} page{project.pages.length === 1 ? "" : "s"}
            </p>
          </div>
          <button
            type="button"
            disabled={exporting}
            onClick={() => setExportOpen(false)}
            aria-label="Close export modal"
            className="p-1.5 rounded-md studio-muted hover:text-[var(--color-foreground)] hover:bg-[var(--color-secondary)] cursor-pointer transition-colors"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs [scroll-padding-bottom:24px]">
          {/* 1-Click Quick Export Presets */}
          <div>
            <div className="flex items-center gap-1.5 text-[11px] font-heading font-bold studio-muted uppercase tracking-wider mb-2">
              <Lightning size={12} className="text-[var(--color-brand)]" aria-hidden="true" />
              <span>1-Click Presets</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {(
                [
                  {
                    id: "telegram",
                    title: "Telegram / Social",
                    sub: "1600px WebP ZIP (~8-12 MB)",
                    icon: PaperPlaneTilt,
                    cfg: {
                      format: "images_zip" as ExportFormat,
                      imageFormat: "webp" as const,
                      quality: 86,
                      maxWidth: 1600,
                    },
                  },
                  {
                    id: "reader_cbz",
                    title: "Reader CBZ",
                    sub: "1800px JPG + ComicInfo",
                    icon: BookBookmark,
                    cfg: {
                      format: "cbz" as ExportFormat,
                      imageFormat: "jpg" as const,
                      quality: 88,
                      maxWidth: 1800,
                      includeComicInfo: true,
                    },
                  },
                  {
                    id: "archive_4k",
                    title: "Full 4K Archive",
                    sub: "Lossless Native PNG ZIP",
                    icon: FileArchive,
                    cfg: {
                      format: "images_zip" as ExportFormat,
                      imageFormat: "png" as const,
                      quality: 95,
                      maxWidth: 0,
                    },
                  },
                  {
                    id: "webtoon",
                    title: "Webtoon Strip",
                    sub: "1200px JPG Auto-Sliced",
                    icon: Rows,
                    cfg: {
                      format: "vertical_strip" as ExportFormat,
                      imageFormat: "jpg" as const,
                      quality: 88,
                      maxWidth: 1200,
                      stripAutoSliceHeight: 6000,
                    },
                  },
                ]
              ).map((preset) => {
                const Icon = preset.icon;
                const isSelected = activePreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => applyPreset(preset.id, preset.cfg)}
                    className={`p-2.5 rounded-xl border text-left cursor-pointer transition-colors ${
                      isSelected
                        ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)]"
                        : "studio-surface hover:border-[var(--color-border-strong)]"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-heading font-semibold text-[11px]">
                      <Icon
                        size={14}
                        className={isSelected ? "text-[var(--color-brand)]" : "studio-muted"}
                        aria-hidden="true"
                      />
                      <span className="truncate">{preset.title}</span>
                    </div>
                    <div className="text-[10px] studio-muted mt-0.5 leading-snug">{preset.sub}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Format Grid */}
          <div>
            <label className="text-[11px] font-heading font-bold studio-muted uppercase tracking-wider block mb-2">
              Export Format
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {FORMAT_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = format === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setActivePreset(null);
                      setFormat(opt.id);
                    }}
                    className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
                      active
                        ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)]"
                        : "studio-surface hover:border-[var(--color-border-strong)]"
                    }`}
                  >
                    <div className="flex items-center gap-2 font-heading font-semibold">
                      <Icon
                        size={16}
                        className={active ? "text-[var(--color-brand)]" : "studio-muted"}
                      />
                      <span>{opt.title}</span>
                    </div>
                    <p className="text-[11px] studio-muted mt-1 leading-relaxed">{opt.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Format Settings */}
          <div className="rounded-xl border studio-surface p-4 space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="studio-muted block">Output Filename (optional)</span>
                <input
                  type="text"
                  value={outputFilename}
                  onChange={(e) => setOutputFilename(e.target.value)}
                  placeholder={`${project.name}_MM`}
                  className="w-full h-8 px-2.5 rounded-lg studio-input"
                />
              </label>

              <label className="space-y-1">
                <span className="studio-muted block">Image Encoding</span>
                <div className="flex items-center gap-2">
                  <select
                    value={imageFormat}
                    onChange={(e) => {
                      setActivePreset(null);
                      setImageFormat(e.target.value as "png" | "jpg" | "webp");
                    }}
                    className="h-8 px-2.5 rounded-lg studio-input cursor-pointer"
                  >
                    <option value="png">PNG (Lossless)</option>
                    <option value="jpg">JPG (Smaller)</option>
                    <option value="webp">WebP (Compact)</option>
                  </select>
                  {imageFormat !== "png" && (
                    <div className="flex items-center gap-1.5 flex-1">
                      <input
                        type="range"
                        min={60}
                        max={100}
                        value={quality}
                        onChange={(e) => {
                          setActivePreset(null);
                          setQuality(Number(e.target.value));
                        }}
                        className="flex-1 accent-amber-500"
                      />
                      <span className="font-mono text-[11px] w-8">{quality}%</span>
                    </div>
                  )}
                </div>
              </label>
            </div>

            {/* Output Resolution / Max Width */}
            <label className="space-y-1 block">
              <span className="studio-muted block">Resolution / Max Page Width</span>
              <select
                value={maxWidth}
                onChange={(e) => {
                  setActivePreset(null);
                  setMaxWidth(Number(e.target.value));
                }}
                className="w-full h-8 px-2.5 rounded-lg studio-input cursor-pointer"
              >
                <option value={0}>Original Native Resolution (Full 4K — largest file)</option>
                <option value={2000}>2000px wide (HD Tablet / Desktop)</option>
                <option value={1800}>1800px wide (Manga Reader CBZ)</option>
                <option value={1600}>1600px wide (Telegram / Facebook — crisp & fast ~8-12 MB)</option>
                <option value={1200}>1200px wide (Compact Mobile / Webtoon)</option>
              </select>
            </label>

            {/* Output Directory */}
            <div className="space-y-1">
              <span className="studio-muted block">Destination Folder</span>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={outputDir}
                  onChange={(e) => setOutputDir(e.target.value)}
                  placeholder={health?.exportsDir || "Default exports folder"}
                  className="flex-1 h-8 px-2.5 rounded-lg studio-input font-mono text-[11px]"
                />
                {isTauriRuntime() && (
                  <button
                    type="button"
                    onClick={() => void handleChooseDir()}
                    className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border studio-card hover:border-[var(--color-border-strong)] cursor-pointer whitespace-nowrap"
                  >
                    <FolderOpen size={14} aria-hidden="true" />
                    <span>Browse</span>
                  </button>
                )}
              </div>
            </div>

            {format === "cbz" && (
              <label className="inline-flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={includeComicInfo}
                  onChange={(e) => setIncludeComicInfo(e.target.checked)}
                  className="accent-amber-500"
                />
                <span>
                  Include <code>ComicInfo.xml</code> (Language: Burmese `my`, Reading Direction:{" "}
                  {project.readingDirection.toUpperCase()})
                </span>
              </label>
            )}

            {format === "vertical_strip" && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-[var(--color-border)]">
                <label className="space-y-1">
                  <span className="studio-muted block">Width Normalization</span>
                  <select
                    value={stripWidthMode}
                    onChange={(e) =>
                      setStripWidthMode(e.target.value as "widest" | "narrowest" | "custom")
                    }
                    className="w-full h-8 px-2 rounded-lg studio-input cursor-pointer"
                  >
                    <option value="widest">Match Widest Page</option>
                    <option value="narrowest">Match Narrowest Page</option>
                    <option value="custom">Custom Width (px)</option>
                  </select>
                  {stripWidthMode === "custom" && (
                    <input
                      type="number"
                      min={320}
                      max={4000}
                      value={stripCustomWidth}
                      onChange={(e) => setStripCustomWidth(Number(e.target.value))}
                      className="w-full h-7 mt-1 px-2 rounded studio-input"
                    />
                  )}
                </label>

                <label className="space-y-1">
                  <span className="studio-muted block">Page Gap (px)</span>
                  <input
                    type="number"
                    min={0}
                    max={120}
                    value={stripGapPx}
                    onChange={(e) => setStripGapPx(Number(e.target.value))}
                    className="w-full h-8 px-2 rounded-lg studio-input"
                  />
                </label>

                <label className="space-y-1">
                  <span className="studio-muted block">Auto-Slice Height (px)</span>
                  <select
                    value={stripAutoSliceHeight}
                    onChange={(e) => setStripAutoSliceHeight(Number(e.target.value))}
                    className="w-full h-8 px-2 rounded-lg studio-input cursor-pointer"
                  >
                    <option value={0}>Auto (Single strip up to format limit)</option>
                    <option value={1280}>1280px slices (Webtoon Canvas)</option>
                    <option value={4000}>4000px slices</option>
                    <option value={6000}>6000px slices (Balanced Webtoon)</option>
                    <option value={8000}>8000px slices</option>
                  </select>
                </label>
              </div>
            )}
          </div>

          {/* Export Result Banner */}
          {result && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <CheckCircle
                  size={18}
                  weight="fill"
                  className="text-emerald-500 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <div className="font-heading font-semibold text-emerald-500">
                    Export Complete ({result.pageCount} pages •{" "}
                    {(result.totalBytes / 1048576).toFixed(2)} MB)
                  </div>
                  <div className="text-[11px] font-mono studio-muted truncate mt-0.5">
                    {result.outputPath}
                  </div>
                </div>
              </div>

              {isTauriRuntime() && (
                <button
                  type="button"
                  onClick={() => void revealPath(result.outputPath)}
                  className="shrink-0 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-500 font-semibold cursor-pointer whitespace-nowrap"
                >
                  Open Folder
                </button>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="h-14 shrink-0 px-5 border-t border-[var(--color-border)] studio-panel flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={exporting || !activePage}
            onClick={() => void handleDownloadCurrentPage()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border studio-surface hover:border-[var(--color-border-strong)] text-xs disabled:opacity-40 cursor-pointer whitespace-nowrap"
          >
            <DownloadSimple size={14} aria-hidden="true" />
            <span>Download Current Page Only</span>
          </button>

          <div className="flex items-center gap-3">
            {progressText && (
              <span className="text-xs text-[var(--color-brand-text)]">{progressText}</span>
            )}
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleRunExport()}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-lg studio-cta text-xs font-semibold disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <DownloadSimple size={15} weight="bold" aria-hidden="true" />
              <span>
                {exporting ? "Exporting..." : `Export ${format.replace("_", " ").toUpperCase()}`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
