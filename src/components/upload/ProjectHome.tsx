import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  ArrowSquareOut,
  ArrowsLeftRight,
  BookOpenText,
  Check,
  Cpu,
  DownloadSimple,
  FileArchive,
  FolderOpen,
  GearSix,
  Images,
  ListPlus,
  MagnifyingGlass,
  Moon,
  Sparkle,
  SpinnerGap,
  Sun,
  TerminalWindow,
  Trash,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import { BatchQueuePanel } from "@/components/upload/BatchQueuePanel";
import { SUPPORTED_LANGUAGES, getLanguageMeta } from "@/lib/languages";
import { engineApi } from "@/services/api";
import { isTauriRuntime, pickFolderNative, pickMangaFilesNative } from "@/services/tauri";
import { APP_VERSION, useStudioStore } from "@/stores/useStudioStore";
import type { LanguageCode } from "@/types";

const WORKFLOW_STEPS = [
  { num: "01", title: "Upload", desc: "Images, folders, ZIP or CBZ" },
  { num: "02", title: "OCR & Clean", desc: "Local ONNX + auto Vision OCR" },
  { num: "03", title: "Translate Any Pair", desc: "EN · MY · JA · ZH-S · ZH-T" },
  { num: "04", title: "Typeset & Export", desc: "PNG, ZIP, CBZ, PDF, EPUB, Strip" },
] as const;

export const ProjectHome: React.FC = () => {
  const {
    theme,
    health,
    localClis,
    models,
    recentProjects,
    updateInfo,
    updateProgress,
    batchQueue,
    toggleTheme,
    openProject,
    deleteProject,
    enqueueChapters,
    removeFromBatchQueue,
    installAppUpdate,
    setSettingsOpen,
    showToast,
  } = useStudioStore();

  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState("");
  const [direction, setDirection] = useState<"rtl" | "ltr">("rtl");
  const defaultSourceLang = useStudioStore((s) => s.prefs.defaultSourceLanguage ?? "en");
  const defaultTargetLang = useStudioStore((s) => s.prefs.defaultTargetLanguage ?? "my");
  const setDefaultLanguages = useStudioStore((s) => s.setDefaultLanguages);
  const [sourceLang, setSourceLang] = useState<LanguageCode>(defaultSourceLang);
  const [targetLang, setTargetLang] = useState<LanguageCode>(defaultTargetLang);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [chapterFilter, setChapterFilter] = useState<"all" | "untranslated">("all");
  const [openingProjectId, setOpeningProjectId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const guideVisible = recentProjects.length === 0 || showGuide;
  const filteredProjects = recentProjects.filter((p) => {
    if (chapterFilter === "untranslated" && p.translatedCount >= p.pageCount) return false;
    if (searchQuery.trim()) {
      return p.name.toLowerCase().includes(searchQuery.trim().toLowerCase());
    }
    return true;
  });

  const handleOpenProject = async (id: string, name: string) => {
    if (openingProjectId) return;
    setOpeningProjectId(id);
    try {
      await openProject(id);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : `Failed to open "${name}"`,
        "error"
      );
    } finally {
      setOpeningProjectId(null);
    }
  };

  useEffect(() => {
    if (!confirmDeleteId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConfirmDeleteId(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmDeleteId]);

  const handleConfirmDeleteProject = async (id: string, name: string) => {
    setDeletingProjectId(id);
    try {
      await deleteProject(id);
      setConfirmDeleteId(null);
      showToast(`Deleted "${name}".`, "info");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to delete chapter", "error");
    } finally {
      setDeletingProjectId(null);
    }
  };

  const installedNeuralCount = models.filter((m) => !m.builtin && m.installed).length;
  const totalNeuralCount = models.filter((m) => !m.builtin).length;
  const detectedCliNames = Object.values(localClis)
    .filter((c) => c.installed)
    .map((c) => c.command);

  const createProjectWithImport = async (
    title: string,
    importer: (projectId: string) => Promise<import("@/types").ProjectData>,
    successMsg: (count: number, name: string) => string
  ) => {
    setBusy(true);
    let createdId: string | null = null;
    try {
      const defaultFitMode = useStudioStore.getState().prefs.defaultFitMode ?? "balanced";
      let created = await engineApi.createProject(
        title,
        direction,
        defaultFitMode,
        sourceLang,
        targetLang
      );
      createdId = created.id;
      if (useStudioStore.getState().prefs.keepNamesInEnglish && !created.keepNamesInEnglish) {
        created = await engineApi.saveProject({ ...created, keepNamesInEnglish: true });
      }
      const updated = await importer(created.id);
      if (!updated.pages.length) {
        await engineApi.deleteProject(created.id).catch(() => {});
        showToast("No supported manga images were found to import.", "error");
        return;
      }
      useStudioStore.setState({
        project: updated,
        activePageId: updated.pages[0]?.id || null,
        selectedRegionId: null,
        past: [],
        future: [],
        imageCacheBust: Date.now(),
      });
      void useStudioStore.getState().refreshProjects();
      showToast(successMsg(updated.pages.length, updated.name), "success");
    } catch (err) {
      if (createdId) {
        await engineApi.deleteProject(createdId).catch(() => {});
      }
      showToast(err instanceof Error ? err.message : "Failed to import manga pages", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAndImportFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (!arr.length) return;
    const inferredName =
      newName.trim() ||
      arr[0].name.replace(/\.(png|jpe?g|webp|bmp|zip|cbz)$/i, "") ||
      "New Manga Chapter";
    await createProjectWithImport(
      inferredName,
      (id) => engineApi.uploadPages(id, arr),
      (count, name) => `Imported ${count} page(s) into "${name}".`
    );
  };

  const handlePickNativeFiles = async () => {
    if (!isTauriRuntime()) {
      fileInputRef.current?.click();
      return;
    }
    const paths = await pickMangaFilesNative();
    if (!paths || !paths.length) return;
    const base = paths[0].split(/[\\/]/).pop() || "Manga Chapter";
    const title = newName.trim() || base.replace(/\.(png|jpe?g|webp|bmp|zip|cbz)$/i, "");
    await createProjectWithImport(
      title,
      (id) => engineApi.importLocalPaths(id, paths),
      (count) => `Imported ${count} page(s).`
    );
  };

  const handlePickNativeFolder = async () => {
    if (!isTauriRuntime()) {
      fileInputRef.current?.click();
      return;
    }
    const folder = await pickFolderNative("Select Manga Chapter Folder");
    if (!folder) return;
    const title = newName.trim() || folder.split(/[\\/]/).pop() || "Manga Chapter";
    await createProjectWithImport(
      title,
      (id) => engineApi.importLocalPaths(id, [folder]),
      (count) => `Imported ${count} page(s) from folder.`
    );
  };

  return (
    <div className="h-full w-full flex flex-col studio-bg overflow-hidden">
      {/* Top Studio Header */}
      <header className="h-14 shrink-0 border-b studio-panel px-5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 shrink-0 rounded-lg bg-[var(--color-brand-soft)] border border-[var(--color-brand)]/40 flex items-center justify-center text-[var(--color-brand)]">
            <BookOpenText size={18} weight="duotone" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-heading font-bold tracking-tight leading-none truncate">
                Mango Studio
              </h1>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border studio-surface studio-muted">
                v{APP_VERSION}
              </span>
            </div>
            <p className="text-[11px] studio-muted mt-1 truncate">
              Multi-Language Manga Translator & Typesetter
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {updateInfo && (
            <button
              type="button"
              disabled={
                updateProgress.phase === "downloading" ||
                updateProgress.phase === "installing"
              }
              onClick={() => void installAppUpdate()}
              title={
                updateInfo.nativeReady
                  ? `1-click download, install & restart to v${updateInfo.version}`
                  : `New version v${updateInfo.version} available on GitHub Releases`
              }
              className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md border border-[var(--color-brand)]/60 bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] hover:opacity-90 font-semibold cursor-pointer disabled:opacity-70 transition-opacity whitespace-nowrap"
            >
              {(updateProgress.phase === "downloading" ||
                updateProgress.phase === "installing") && (
                <SpinnerGap size={13} className="animate-spin" aria-hidden="true" />
              )}
              <span>
                {updateProgress.phase === "downloading"
                  ? `Updating ${updateProgress.percent}%`
                  : updateProgress.phase === "installing"
                  ? "Installing..."
                  : updateInfo.nativeReady
                  ? `Install v${updateInfo.version}`
                  : `Update v${updateInfo.version}`}
              </span>
              {!updateInfo.nativeReady &&
                updateProgress.phase === "idle" && (
                  <ArrowSquareOut size={13} aria-hidden="true" />
                )}
            </button>
          )}
          {health && (
            <span
              className="hidden xl:inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md border studio-surface whitespace-nowrap"
              title="Local ONNX Runtime acceleration backend"
            >
              <Cpu size={14} className="text-[var(--color-success-text)] shrink-0" aria-hidden="true" />
              <span className="truncate max-w-[160px]">{health.runtime.activeLabel}</span>
            </span>
          )}

          {detectedCliNames.length > 0 && (
            <button
              type="button"
              onClick={() => setSettingsOpen(true, "providers")}
              className="hidden xl:inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md border studio-surface hover:border-[var(--color-border-strong)] cursor-pointer transition-colors whitespace-nowrap"
            >
              <TerminalWindow
                size={14}
                className="text-[var(--color-brand)] shrink-0"
                aria-hidden="true"
              />
              <span>CLI: {detectedCliNames.join(", ")}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setSettingsOpen(true, "models")}
            className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-md border studio-surface hover:border-[var(--color-border-strong)] cursor-pointer transition-colors whitespace-nowrap"
          >
            <DownloadSimple size={14} className="text-sky-500 shrink-0" aria-hidden="true" />
            <span>
              Models ({installedNeuralCount}/{totalNeuralCount})
            </span>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} studio theme`}
            title={`Switch to ${theme === "dark" ? "Light Paper" : "Dark Inkroom"} theme`}
            className="p-2 rounded-md border studio-surface hover:border-[var(--color-border-strong)] cursor-pointer transition-colors shrink-0"
          >
            {theme === "dark" ? (
              <Sun size={15} aria-hidden="true" />
            ) : (
              <Moon size={15} aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true, "providers")}
            className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md border studio-surface hover:border-[var(--color-border-strong)] font-medium cursor-pointer transition-colors whitespace-nowrap"
          >
            <GearSix size={14} className="shrink-0" aria-hidden="true" />
            <span>Settings</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto studio-canvas-bg px-5 py-5">
        <div className="max-w-5xl mx-auto space-y-4 studio-enter">
          {/* Workflow Strip (auto-collapses once chapters exist so Recent Chapters appear above the fold) */}
          {guideVisible && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
              {WORKFLOW_STEPS.map((step, i) => (
                <div
                  key={step.num}
                  className="rounded-xl border studio-card px-3.5 py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-[var(--color-brand-soft)] text-[var(--color-brand-text)]">
                        {step.num}
                      </span>
                      <span className="text-xs font-heading font-semibold truncate">
                        {step.title}
                      </span>
                    </div>
                    <p className="text-[11px] studio-muted mt-1 truncate">{step.desc}</p>
                  </div>
                  {i < WORKFLOW_STEPS.length - 1 && (
                    <ArrowRight
                      size={13}
                      className="studio-muted shrink-0 hidden md:block"
                      aria-hidden="true"
                    />
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Quick Start Upload Card */}
          <section className="rounded-2xl border studio-card p-5 shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h2 className="text-lg font-heading font-bold tracking-tight flex items-center gap-2">
                    <Sparkle
                      size={18}
                      className="text-[var(--color-brand)] shrink-0"
                      weight="duotone"
                      aria-hidden="true"
                    />
                    <span>Start a New Manga Chapter</span>
                  </h2>
                  {recentProjects.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowGuide((v) => !v)}
                      className="text-[11px] px-2 py-0.5 rounded-md border studio-surface studio-muted hover:text-[var(--color-foreground)] cursor-pointer transition-colors whitespace-nowrap"
                    >
                      {showGuide ? "Hide guide" : "How it works"}
                    </button>
                  )}
                </div>
                <p className="text-xs studio-muted mt-1">
                  Drop manga pages, chapter folders, or ZIP/CBZ archives — translate both ways across EN, MY, JA &amp; Chinese with zero login.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Chapter name (optional)"
                  aria-label="New chapter name"
                  className="h-9 px-3 rounded-lg studio-input text-xs w-44"
                />
                <div
                  role="group"
                  aria-label="Translation language pair"
                  className="inline-flex items-center gap-1 h-9 px-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-primary)] text-xs"
                >
                  <select
                    aria-label="Source language"
                    value={sourceLang}
                    onChange={(e) => {
                      const next = e.target.value as LanguageCode;
                      setSourceLang(next);
                      setDefaultLanguages(next, targetLang);
                    }}
                    className="h-7 px-1 rounded bg-transparent text-xs font-medium cursor-pointer text-[var(--color-foreground)] focus:outline-none"
                  >
                    {SUPPORTED_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.shortLabel}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      setSourceLang(targetLang);
                      setTargetLang(sourceLang);
                      setDefaultLanguages(targetLang, sourceLang);
                    }}
                    title="Swap source and target languages"
                    aria-label="Swap source and target languages"
                    className="p-1 rounded studio-muted hover:text-[var(--color-brand-text)] hover:bg-[var(--color-secondary)] cursor-pointer transition-colors"
                  >
                    <ArrowsLeftRight size={13} aria-hidden="true" />
                  </button>
                  <select
                    aria-label="Target language"
                    value={targetLang}
                    onChange={(e) => {
                      const next = e.target.value as LanguageCode;
                      setTargetLang(next);
                      setDefaultLanguages(sourceLang, next);
                    }}
                    className="h-7 px-1 rounded bg-transparent text-xs font-semibold cursor-pointer text-[var(--color-brand-text)] focus:outline-none"
                  >
                    {SUPPORTED_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.shortLabel}
                      </option>
                    ))}
                  </select>
                </div>
                <div
                  role="group"
                  aria-label="Reading direction"
                  className="inline-flex rounded-lg border border-[var(--color-border)] bg-[var(--color-primary)] p-0.5 text-xs"
                >
                  <button
                    type="button"
                    aria-pressed={direction === "rtl"}
                    onClick={() => setDirection("rtl")}
                    className={`px-2.5 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap ${
                      direction === "rtl"
                        ? "bg-[var(--color-secondary)] text-[var(--color-brand-text)] font-semibold"
                        : "studio-muted hover:text-[var(--color-foreground)]"
                    }`}
                  >
                    Manga (RTL)
                  </button>
                  <button
                    type="button"
                    aria-pressed={direction === "ltr"}
                    onClick={() => setDirection("ltr")}
                    className={`px-2.5 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap ${
                      direction === "ltr"
                        ? "bg-[var(--color-secondary)] text-[var(--color-brand-text)] font-semibold"
                        : "studio-muted hover:text-[var(--color-foreground)]"
                    }`}
                  >
                    Comic (LTR)
                  </button>
                </div>
              </div>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                if (busy) return;
                if (e.dataTransfer.files?.length) {
                  void handleCreateAndImportFiles(e.dataTransfer.files);
                }
              }}
              className={`group/drop rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
                dragging
                  ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)]"
                  : "border-[var(--color-border)] bg-[var(--color-primary)]/60 hover:border-[var(--color-border-strong)]"
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".png,.jpg,.jpeg,.webp,.bmp,.zip,.cbz"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void handleCreateAndImportFiles(e.target.files);
                    e.target.value = "";
                  }
                }}
              />

              <div className="relative mx-auto mb-4 w-16 h-16 flex items-center justify-center">
                {/* Subtle stacked manga-page silhouettes behind the emblem */}
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-1 rounded-xl border border-[var(--color-border-strong)]/60 bg-[var(--color-card)] -rotate-6 transition-transform duration-200 motion-reduce:transition-none ${
                    dragging
                      ? "-rotate-12 -translate-x-1.5 border-[var(--color-brand)]/50"
                      : "group-hover/drop:-rotate-9 group-hover/drop:-translate-x-0.5"
                  }`}
                />
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-1 rounded-xl border border-[var(--color-border-strong)]/60 bg-[var(--color-card)] rotate-6 transition-transform duration-200 motion-reduce:transition-none ${
                    dragging
                      ? "rotate-12 translate-x-1.5 border-[var(--color-brand)]/50"
                      : "group-hover/drop:rotate-9 group-hover/drop:translate-x-0.5"
                  }`}
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePickNativeFiles}
                  aria-label="Select manga images, ZIP, or CBZ archives"
                  title="Click to select manga images or ZIP / CBZ archive"
                  className={`relative z-10 w-14 h-14 rounded-2xl border flex items-center justify-center cursor-pointer disabled:cursor-default transition-all duration-200 motion-reduce:transition-none ${
                    dragging
                      ? "border-[var(--color-brand)] bg-[var(--color-brand)] text-[var(--color-on-brand)] scale-105 shadow-[0_10px_28px_-6px_rgba(245,158,11,0.55)]"
                      : "border-[var(--color-brand)]/45 bg-[var(--color-brand-soft)] text-[var(--color-brand)] shadow-[0_8px_22px_-8px_rgba(245,158,11,0.35)] group-hover/drop:border-[var(--color-brand)] group-hover/drop:-translate-y-0.5"
                  }`}
                >
                  {busy ? (
                    <SpinnerGap size={26} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <UploadSimple
                      size={26}
                      weight="bold"
                      className={`transition-transform duration-200 motion-reduce:transition-none ${
                        dragging ? "-translate-y-0.5 scale-105" : "group-hover/drop:-translate-y-0.5"
                      }`}
                      aria-hidden="true"
                    />
                  )}
                </button>
              </div>

              <p className="text-sm font-heading font-semibold">
                {busy
                  ? "Importing manga pages..."
                  : "Drop manga images or ZIP / CBZ archive here"}
              </p>

              <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5">
                {["PNG", "JPG", "WebP", "ZIP", "CBZ"].map((ext) => (
                  <span
                    key={ext}
                    className="px-2 py-0.5 rounded text-[10px] font-mono border border-[var(--color-border)] bg-[var(--color-card)] studio-muted whitespace-nowrap"
                  >
                    {ext}
                  </span>
                ))}
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePickNativeFiles}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg studio-cta text-xs font-semibold disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <Images size={15} weight="bold" aria-hidden="true" />
                  <span>Select Images / ZIP / CBZ</span>
                </button>
                {isTauriRuntime() && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handlePickNativeFolder}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border studio-surface hover:border-[var(--color-border-strong)] text-xs font-medium disabled:opacity-50 cursor-pointer transition-colors whitespace-nowrap"
                  >
                    <FolderOpen size={15} aria-hidden="true" />
                    <span>Import Folder</span>
                  </button>
                )}
              </div>
            </div>

            {installedNeuralCount < totalNeuralCount && (
              <div className="mt-4 rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs leading-relaxed">
                  <strong className="font-semibold">Ready out of the box:</strong> Built-in RapidOCR & fast bubble cleaning work immediately. Download the neural ONNX models (Comic Text Detector + LaMa) for textured bubbles and screentones.
                </p>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true, "models")}
                  className="shrink-0 text-xs px-3 py-1.5 rounded-md bg-sky-500/20 hover:bg-sky-500/30 font-semibold cursor-pointer transition-colors whitespace-nowrap"
                >
                  Open Model Manager
                </button>
              </div>
            )}
          </section>

          {/* Multi-Chapter Batch Queue */}
          <BatchQueuePanel />

          {/* Recent Projects */}
          <section>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="text-sm font-heading font-semibold flex items-center gap-2">
                <FileArchive size={16} className="studio-muted" aria-hidden="true" />
                <span>Recent Local Chapters ({recentProjects.length})</span>
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                {recentProjects.length > 4 && (
                  <>
                    <div className="relative flex items-center">
                      <MagnifyingGlass
                        size={13}
                        className="absolute left-2 studio-muted pointer-events-none"
                        aria-hidden="true"
                      />
                      <input
                        type="text"
                        aria-label="Search chapters"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search chapters..."
                        className="h-7 pl-7 pr-6 rounded-md studio-input text-xs w-44"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery("")}
                          aria-label="Clear search"
                          className="absolute right-1.5 studio-muted hover:text-[var(--color-foreground)] cursor-pointer"
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    <div className="inline-flex rounded-md border border-[var(--color-border)] bg-[var(--color-primary)] p-0.5 text-[11px]">
                      {(
                        [
                          ["all", "All"],
                          ["untranslated", "Untranslated"],
                        ] as const
                      ).map(([fId, label]) => (
                        <button
                          key={fId}
                          type="button"
                          aria-pressed={chapterFilter === fId}
                          onClick={() => setChapterFilter(fId)}
                          className={`px-2 py-0.5 rounded cursor-pointer transition-colors whitespace-nowrap ${
                            chapterFilter === fId
                              ? "bg-[var(--color-secondary)] text-[var(--color-brand-text)] font-semibold"
                              : "studio-muted hover:text-[var(--color-foreground)]"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </>
                )}
                {recentProjects.some((p) => p.translatedCount < p.pageCount) && (
                  <button
                    type="button"
                    onClick={() => {
                      const pending = recentProjects
                        .filter((p) => p.translatedCount < p.pageCount)
                        .map((p) => ({
                          id: p.id,
                          name: p.name,
                          pageCount: p.pageCount,
                        }));
                      enqueueChapters(pending);
                      showToast(`Queued ${pending.length} untranslated chapter(s).`, "info");
                      const prefersReduced =
                        typeof window !== "undefined" &&
                        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
                      document
                        .getElementById("batch-queue-panel")
                        ?.scrollIntoView({
                          behavior: prefersReduced ? "auto" : "smooth",
                          block: "nearest",
                        });
                    }}
                    className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md border studio-surface hover:border-[var(--color-border-strong)] cursor-pointer transition-colors whitespace-nowrap"
                  >
                    <ListPlus size={14} className="text-[var(--color-brand)]" aria-hidden="true" />
                    <span>Queue Untranslated</span>
                  </button>
                )}
              </div>
            </div>

            {recentProjects.length === 0 ? (
              <div className="rounded-xl border studio-card p-8 text-center text-xs studio-muted">
                No saved chapters yet. Drop manga images above to begin translating English → Burmese.
              </div>
            ) : filteredProjects.length === 0 ? (
              <div className="rounded-xl border studio-card p-6 text-center text-xs studio-muted space-y-2">
                <p>No chapters match your current search or filter.</p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setChapterFilter("all");
                  }}
                  className="text-[var(--color-brand-text)] underline cursor-pointer"
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredProjects.map((proj) => {
                  const pct = proj.pageCount
                    ? Math.round((proj.translatedCount / proj.pageCount) * 100)
                    : 0;
                  const isOpening = openingProjectId === proj.id;
                  return (
                    <div
                      key={proj.id}
                      className="group rounded-xl border studio-card overflow-hidden hover:border-[var(--color-border-strong)] transition-colors flex flex-col"
                    >
                      <button
                        type="button"
                        disabled={Boolean(openingProjectId)}
                        onClick={() => void handleOpenProject(proj.id, proj.name)}
                        className="aspect-[16/10] w-full bg-[var(--color-primary)] relative overflow-hidden cursor-pointer disabled:cursor-wait text-left"
                      >
                        {isOpening && (
                          <div className="absolute inset-0 z-10 bg-[var(--color-scrim)] flex items-center justify-center">
                            <SpinnerGap
                              size={24}
                              className="animate-spin text-white"
                              aria-hidden="true"
                            />
                          </div>
                        )}
                        {proj.coverPageId || proj.coverFile ? (
                          <img
                            src={
                              proj.coverPageId
                                ? engineApi.thumbUrl(proj.id, proj.coverPageId, 420)
                                : engineApi.fileUrl(proj.id, proj.coverFile!, undefined, 420)
                            }
                            onError={(e) => {
                              const el = e.currentTarget;
                              if (proj.coverFile && !el.dataset.fallbackUsed) {
                                el.dataset.fallbackUsed = "1";
                                el.src = engineApi.fileUrl(proj.id, proj.coverFile);
                              }
                            }}
                            alt={proj.name}
                            decoding="async"
                            loading="lazy"
                            className="w-full h-full object-cover object-top opacity-90 group-hover:opacity-100 transition-opacity"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center studio-muted">
                            <Images size={28} aria-hidden="true" />
                          </div>
                        )}
                        <span className="absolute bottom-2 right-2 text-[11px] px-2 py-0.5 rounded bg-black/80 text-white border border-white/15 whitespace-nowrap">
                          {proj.translatedCount}/{proj.pageCount} translated
                        </span>
                      </button>

                      <div className="h-1 w-full bg-[var(--color-secondary)]">
                        <div
                          style={{ width: `${pct}%` }}
                          className="h-full bg-[var(--color-brand)] transition-all"
                        />
                      </div>

                      <div className="p-3.5 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          disabled={Boolean(openingProjectId)}
                          onClick={() => void handleOpenProject(proj.id, proj.name)}
                          className="min-w-0 text-left cursor-pointer disabled:cursor-wait flex-1"
                        >
                          <div className="text-sm font-heading font-semibold truncate">
                            {proj.name}
                          </div>
                          <div className="text-[11px] studio-muted mt-0.5 flex items-center gap-1.5">
                            <span>Updated {new Date(proj.updatedAt).toLocaleDateString()}</span>
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-primary)] border border-[var(--color-border)] text-[var(--color-foreground)] whitespace-nowrap">
                              {getLanguageMeta(proj.sourceLanguage ?? "en", "en").shortLabel} →{" "}
                              {getLanguageMeta(proj.targetLanguage ?? "my", "my").shortLabel}
                            </span>
                          </div>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          {confirmDeleteId === proj.id ? (
                            <>
                              <button
                                type="button"
                                disabled={deletingProjectId === proj.id}
                                onClick={() => void handleConfirmDeleteProject(proj.id, proj.name)}
                                className="px-2 py-1 rounded-md border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] text-[11px] font-semibold cursor-pointer disabled:opacity-50 hover:opacity-90 transition-opacity whitespace-nowrap"
                              >
                                {deletingProjectId === proj.id ? "Deleting..." : "Confirm Delete"}
                              </button>
                              <button
                                type="button"
                                disabled={deletingProjectId === proj.id}
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1 rounded-md border studio-surface studio-muted hover:text-[var(--color-foreground)] text-[11px] cursor-pointer disabled:opacity-50 transition-colors whitespace-nowrap"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              {(() => {
                                const queuedItem = batchQueue.items.find(
                                  (it) => it.projectId === proj.id
                                );
                                const isActive =
                                  queuedItem?.status === "translating" ||
                                  queuedItem?.status === "exporting";
                                return (
                                  <button
                                    type="button"
                                    disabled={isActive}
                                    onClick={() => {
                                      if (queuedItem) {
                                        removeFromBatchQueue(proj.id);
                                      } else {
                                        enqueueChapters([
                                          {
                                            id: proj.id,
                                            name: proj.name,
                                            pageCount: proj.pageCount,
                                          },
                                        ]);
                                      }
                                    }}
                                    title={
                                      queuedItem
                                        ? "Remove from Multi-Chapter Batch Queue"
                                        : "Add chapter to Multi-Chapter Batch Queue"
                                    }
                                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium cursor-pointer disabled:opacity-50 transition-colors whitespace-nowrap ${
                                      queuedItem
                                        ? "border-[var(--color-brand)]/50 bg-[var(--color-brand-soft)] text-[var(--color-brand-text)]"
                                        : "studio-surface studio-muted hover:text-[var(--color-foreground)] hover:border-[var(--color-border-strong)]"
                                    }`}
                                  >
                                    {queuedItem ? (
                                      <>
                                        <Check size={12} weight="bold" aria-hidden="true" />
                                        <span>Queued</span>
                                      </>
                                    ) : (
                                      <>
                                        <ListPlus size={12} aria-hidden="true" />
                                        <span>Queue</span>
                                      </>
                                    )}
                                  </button>
                                );
                              })()}

                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(proj.id)}
                                aria-label={`Delete project ${proj.name}`}
                                title="Delete chapter"
                                className="p-1.5 rounded-md studio-muted hover:text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] cursor-pointer transition-colors shrink-0"
                              >
                                <Trash size={15} aria-hidden="true" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
};
