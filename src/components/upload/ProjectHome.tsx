import React, { useRef, useState } from "react";
import {
  ArrowRight,
  ArrowSquareOut,
  BookOpenText,
  Check,
  Cpu,
  DownloadSimple,
  FileArchive,
  FolderOpen,
  GearSix,
  Images,
  ListPlus,
  Moon,
  Sparkle,
  SpinnerGap,
  Sun,
  TerminalWindow,
  Trash,
  UploadSimple,
} from "@phosphor-icons/react";
import { BatchQueuePanel } from "@/components/upload/BatchQueuePanel";
import { engineApi } from "@/services/api";
import { isTauriRuntime, pickFolderNative, pickMangaFilesNative } from "@/services/tauri";
import { APP_VERSION, useStudioStore } from "@/stores/useStudioStore";

const WORKFLOW_STEPS = [
  { num: "01", title: "Upload", desc: "Images, folders, ZIP or CBZ" },
  { num: "02", title: "Translate", desc: "Local ONNX + Cloud / CLI LLM" },
  { num: "03", title: "Review & Edit", desc: "WYSIWYG Burmese typesetting" },
  { num: "04", title: "Export", desc: "PNG, ZIP, CBZ, PDF, EPUB, Strip" },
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
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
      let created = await engineApi.createProject(title, direction);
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
                MangaBurma Studio
              </h1>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border studio-surface studio-muted">
                v{APP_VERSION}
              </span>
            </div>
            <p className="text-[11px] studio-muted mt-1 truncate">
              English → Burmese Manga Translator & Typesetter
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
              className="hidden md:inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md border studio-surface whitespace-nowrap"
              title="Local ONNX Runtime acceleration backend"
            >
              <Cpu size={14} className="text-emerald-500 shrink-0" aria-hidden="true" />
              <span className="truncate max-w-[160px]">{health.runtime.activeLabel}</span>
            </span>
          )}

          {detectedCliNames.length > 0 && (
            <button
              type="button"
              onClick={() => setSettingsOpen(true, "providers")}
              className="hidden sm:inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md border studio-surface hover:border-[var(--color-border-strong)] cursor-pointer transition-colors whitespace-nowrap"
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
      <main className="flex-1 overflow-y-auto studio-canvas-bg px-6 py-7">
        <div className="max-w-5xl mx-auto space-y-6 studio-enter">
          {/* Workflow Strip */}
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

          {/* Quick Start Upload Card */}
          <section className="rounded-2xl border studio-card p-6 shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
              <div className="min-w-0">
                <h2 className="text-lg font-heading font-bold tracking-tight flex items-center gap-2">
                  <Sparkle
                    size={18}
                    className="text-[var(--color-brand)] shrink-0"
                    weight="duotone"
                    aria-hidden="true"
                  />
                  <span>Start a New Manga Chapter</span>
                </h2>
                <p className="text-xs studio-muted mt-1">
                  Drop English manga pages, chapter folders, or ZIP/CBZ archives — locally auto-saved with zero login.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Chapter name (optional)"
                  aria-label="New chapter name"
                  className="h-9 px-3 rounded-lg studio-input text-xs w-52"
                />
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
                if (e.dataTransfer.files?.length) {
                  void handleCreateAndImportFiles(e.dataTransfer.files);
                }
              }}
              className={`rounded-xl border-2 border-dashed p-9 text-center transition-colors ${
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

              <div className="w-12 h-12 rounded-xl border studio-card mx-auto mb-3 flex items-center justify-center text-[var(--color-brand)] shadow-sm">
                <UploadSimple size={24} weight="duotone" aria-hidden="true" />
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
                    document
                      .getElementById("batch-queue-panel")
                      ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                  }}
                  className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md border studio-surface hover:border-[var(--color-border-strong)] cursor-pointer transition-colors whitespace-nowrap"
                >
                  <ListPlus size={14} className="text-[var(--color-brand)]" aria-hidden="true" />
                  <span>Queue Untranslated</span>
                </button>
              )}
            </div>

            {recentProjects.length === 0 ? (
              <div className="rounded-xl border studio-card p-8 text-center text-xs studio-muted">
                No saved chapters yet. Drop manga images above to begin translating English → Burmese.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {recentProjects.map((proj) => {
                  const pct = proj.pageCount
                    ? Math.round((proj.translatedCount / proj.pageCount) * 100)
                    : 0;
                  return (
                    <div
                      key={proj.id}
                      className="group rounded-xl border studio-card overflow-hidden hover:border-[var(--color-border-strong)] transition-colors flex flex-col"
                    >
                      <button
                        type="button"
                        onClick={() => void openProject(proj.id)}
                        className="aspect-[16/10] w-full bg-[var(--color-primary)] relative overflow-hidden cursor-pointer text-left"
                      >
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
                          onClick={() => void openProject(proj.id)}
                          className="min-w-0 text-left cursor-pointer flex-1"
                        >
                          <div className="text-sm font-heading font-semibold truncate">
                            {proj.name}
                          </div>
                          <div className="text-[11px] studio-muted mt-0.5">
                            Updated {new Date(proj.updatedAt).toLocaleDateString()}
                          </div>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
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
                            onClick={() => void deleteProject(proj.id)}
                            aria-label={`Delete project ${proj.name}`}
                            className="p-1.5 rounded-md studio-muted hover:text-red-500 hover:bg-red-500/10 cursor-pointer transition-colors shrink-0"
                          >
                            <Trash size={15} aria-hidden="true" />
                          </button>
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
