import React, { useRef, useState } from "react";
import {
  CheckCircle,
  FileArchive,
  FolderOpen,
  ListChecks,
  Play,
  SpinnerGap,
  StopCircle,
  Trash,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { engineApi } from "@/services/api";
import {
  isTauriRuntime,
  pickArchivesNative,
  pickFoldersNative,
  revealPath,
} from "@/services/tauri";
import { useStudioStore } from "@/stores/useStudioStore";
import type { BatchQueueItemStatus, ExportFormat } from "@/types";

const STATUS_META: Record<
  BatchQueueItemStatus,
  { label: string; badgeClass: string }
> = {
  queued: {
    label: "Queued",
    badgeClass: "border-[var(--color-border-strong)] bg-[var(--color-primary)] studio-muted",
  },
  translating: {
    label: "Translating",
    badgeClass:
      "border-[var(--color-brand)]/60 bg-[var(--color-brand-soft)] text-[var(--color-brand-text)]",
  },
  exporting: {
    label: "Exporting",
    badgeClass: "border-sky-500/50 bg-sky-500/15 text-sky-400",
  },
  done: {
    label: "Done",
    badgeClass: "border-emerald-500/50 bg-emerald-500/15 text-emerald-400",
  },
  error: {
    label: "Error",
    badgeClass: "border-red-500/50 bg-red-500/15 text-red-400",
  },
  cancelled: {
    label: "Cancelled",
    badgeClass: "border-zinc-500/50 bg-zinc-500/15 studio-muted",
  },
};

export const BatchQueuePanel: React.FC = () => {
  const batchQueue = useStudioStore((s) => s.batchQueue);
  const providers = useStudioStore((s) => s.providers);
  const prefs = useStudioStore((s) => s.prefs);
  const enqueueChapters = useStudioStore((s) => s.enqueueChapters);
  const removeFromBatchQueue = useStudioStore((s) => s.removeFromBatchQueue);
  const clearCompletedBatchQueue = useStudioStore((s) => s.clearCompletedBatchQueue);
  const setBatchQueueOptions = useStudioStore((s) => s.setBatchQueueOptions);
  const startBatchQueue = useStudioStore((s) => s.startBatchQueue);
  const cancelBatchQueue = useStudioStore((s) => s.cancelBatchQueue);
  const openProject = useStudioStore((s) => s.openProject);
  const refreshProjects = useStudioStore((s) => s.refreshProjects);
  const setSettingsOpen = useStudioStore((s) => s.setSettingsOpen);
  const showToast = useStudioStore((s) => s.showToast);

  const [importingBatch, setImportingBatch] = useState(false);
  const archiveInputRef = useRef<HTMLInputElement | null>(null);

  const activeProv = providers.find((p) => p.id === prefs.provider);
  const activeModel = prefs.modelsByProvider[prefs.provider] ?? activeProv?.defaultModel ?? "default";
  const workers = prefs.parallelPages ?? 1;

  const doneCount = batchQueue.items.filter((i) => i.status === "done").length;
  const runnableCount = batchQueue.items.filter(
    (i) => i.status === "queued" || i.status === "error" || i.status === "cancelled"
  ).length;

  const liveSummary = batchQueue.running
    ? `Processing queue: ${doneCount} of ${batchQueue.items.length} chapters done`
    : batchQueue.items.length === 0
    ? "Batch queue empty"
    : `${batchQueue.items.length} chapter${batchQueue.items.length === 1 ? "" : "s"} in queue (${doneCount} done)`;

  const importArchiveFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (!arr.length) return;
    setImportingBatch(true);
    const createdChapters: Array<{ id: string; name: string; pageCount: number }> = [];
    try {
      const keepNames = Boolean(useStudioStore.getState().prefs.keepNamesInEnglish);
      for (const file of arr) {
        const title = file.name.replace(/\.(zip|cbz)$/i, "") || "Manga Chapter";
        let created = await engineApi.createProject(title, "rtl");
        if (keepNames && !created.keepNamesInEnglish) {
          created = await engineApi.saveProject({ ...created, keepNamesInEnglish: true });
        }
        const updated = await engineApi.uploadPages(created.id, [file]);
        if (updated.pages.length > 0) {
          createdChapters.push({
            id: updated.id,
            name: updated.name,
            pageCount: updated.pages.length,
          });
        } else {
          await engineApi.deleteProject(created.id).catch(() => {});
        }
      }
      if (createdChapters.length > 0) {
        enqueueChapters(createdChapters);
        void refreshProjects();
        showToast(`Queued ${createdChapters.length} chapter archive(s).`, "success");
      } else {
        showToast("No supported manga pages found in the selected archive(s).", "error");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to queue archives", "error");
    } finally {
      setImportingBatch(false);
    }
  };

  const handleAddFolders = async () => {
    if (!isTauriRuntime()) return;
    const folders = await pickFoldersNative("Select One or More Manga Chapter Folders");
    if (!folders?.length) return;
    setImportingBatch(true);
    const createdChapters: Array<{ id: string; name: string; pageCount: number }> = [];
    try {
      const keepNames = Boolean(useStudioStore.getState().prefs.keepNamesInEnglish);
      for (const folder of folders) {
        const title = folder.split(/[\\/]/).pop() || "Manga Chapter";
        let created = await engineApi.createProject(title, "rtl");
        if (keepNames && !created.keepNamesInEnglish) {
          created = await engineApi.saveProject({ ...created, keepNamesInEnglish: true });
        }
        const updated = await engineApi.importLocalPaths(created.id, [folder]);
        if (updated.pages.length > 0) {
          createdChapters.push({
            id: updated.id,
            name: updated.name,
            pageCount: updated.pages.length,
          });
        } else {
          await engineApi.deleteProject(created.id).catch(() => {});
        }
      }
      if (createdChapters.length > 0) {
        enqueueChapters(createdChapters);
        void refreshProjects();
        showToast(`Queued ${createdChapters.length} chapter folder(s).`, "success");
      } else {
        showToast("No supported manga images found in the selected folder(s).", "error");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to queue chapter folders", "error");
    } finally {
      setImportingBatch(false);
    }
  };

  const handleAddArchives = async () => {
    if (isTauriRuntime()) {
      const paths = await pickArchivesNative("Select One or More Chapter Archives (ZIP / CBZ)");
      if (!paths?.length) return;
      setImportingBatch(true);
      const createdChapters: Array<{ id: string; name: string; pageCount: number }> = [];
      try {
        const keepNames = Boolean(useStudioStore.getState().prefs.keepNamesInEnglish);
        for (const p of paths) {
          const base = p.split(/[\\/]/).pop() || "Manga Chapter";
          const title = base.replace(/\.(zip|cbz)$/i, "");
          let created = await engineApi.createProject(title, "rtl");
          if (keepNames && !created.keepNamesInEnglish) {
            created = await engineApi.saveProject({ ...created, keepNamesInEnglish: true });
          }
          const updated = await engineApi.importLocalPaths(created.id, [p]);
          if (updated.pages.length > 0) {
            createdChapters.push({
              id: updated.id,
              name: updated.name,
              pageCount: updated.pages.length,
            });
          } else {
            await engineApi.deleteProject(created.id).catch(() => {});
          }
        }
        if (createdChapters.length > 0) {
          enqueueChapters(createdChapters);
          void refreshProjects();
          showToast(`Queued ${createdChapters.length} archive(s).`, "success");
        } else {
          showToast("No supported manga images found in selected archive(s).", "error");
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to queue archives", "error");
      } finally {
        setImportingBatch(false);
      }
      return;
    }
    archiveInputRef.current?.click();
  };

  return (
    <section
      id="batch-queue-panel"
      className="rounded-xl border studio-card p-4 space-y-3"
      aria-labelledby="batch-queue-heading"
    >
      <input
        ref={archiveInputRef}
        type="file"
        multiple
        accept=".zip,.cbz"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            void importArchiveFiles(e.target.files);
            e.target.value = "";
          }
        }}
      />

      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <ListChecks
              size={17}
              weight="duotone"
              className="text-[var(--color-brand)] shrink-0"
              aria-hidden="true"
            />
            <h3 id="batch-queue-heading" className="text-sm font-heading font-semibold truncate">
              Multi-Chapter Batch Queue
            </h3>
            <span
              role="status"
              aria-atomic="true"
              className="text-[11px] font-mono px-2 py-0.5 rounded border studio-surface studio-muted whitespace-nowrap"
            >
              {liveSummary}
            </span>
          </div>
          <p className="text-[11px] studio-muted mt-0.5">
            Queue multiple chapter folders or ZIP/CBZ archives to translate sequentially (and optionally auto-export each chapter).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {isTauriRuntime() && (
            <button
              type="button"
              disabled={importingBatch || batchQueue.running}
              onClick={() => void handleAddFolders()}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border studio-surface hover:border-[var(--color-border-strong)] text-xs cursor-pointer disabled:opacity-50 whitespace-nowrap transition-colors"
            >
              <FolderOpen size={14} aria-hidden="true" />
              <span>Add Folders</span>
            </button>
          )}
          <button
            type="button"
            disabled={importingBatch || batchQueue.running}
            onClick={() => void handleAddArchives()}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border studio-surface hover:border-[var(--color-border-strong)] text-xs cursor-pointer disabled:opacity-50 whitespace-nowrap transition-colors"
          >
            <FileArchive size={14} aria-hidden="true" />
            <span>Add ZIP/CBZ</span>
          </button>
          {doneCount > 0 && (
            <button
              type="button"
              onClick={clearCompletedBatchQueue}
              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border studio-surface hover:border-[var(--color-border-strong)] text-xs studio-muted hover:text-[var(--color-foreground)] cursor-pointer whitespace-nowrap transition-colors"
            >
              <Trash size={13} aria-hidden="true" />
              <span>Clear Done</span>
            </button>
          )}
          {batchQueue.running ? (
            <button
              type="button"
              onClick={() => void cancelBatchQueue()}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-red-500/50 bg-red-500/15 text-red-400 hover:bg-red-500/25 text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
            >
              <StopCircle size={15} weight="fill" aria-hidden="true" />
              <span>Stop Queue</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={runnableCount === 0 || importingBatch}
              onClick={() => void startBatchQueue()}
              className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg studio-cta text-xs font-semibold disabled:opacity-40 cursor-pointer whitespace-nowrap transition-opacity"
            >
              <Play size={14} weight="fill" aria-hidden="true" />
              <span>Start Queue ({runnableCount})</span>
            </button>
          )}
        </div>
      </div>

      {/* Options bar */}
      <div className="rounded-lg border studio-surface px-3 py-2 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-4">
          <label className="inline-flex items-center gap-2">
            <span className="studio-muted whitespace-nowrap">Skip Cover Pages</span>
            <select
              value={batchQueue.skipFirstPages}
              disabled={batchQueue.running}
              onChange={(e) => setBatchQueueOptions({ skipFirstPages: Number(e.target.value) })}
              className="h-7 px-2 rounded-md studio-input text-xs cursor-pointer disabled:opacity-50"
            >
              <option value={0}>0 (translate all)</option>
              <option value={1}>First 1 page</option>
              <option value={2}>First 2 pages</option>
            </select>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={batchQueue.autoExport}
              disabled={batchQueue.running}
              onChange={(e) => setBatchQueueOptions({ autoExport: e.target.checked })}
              className="accent-[var(--color-brand)] cursor-pointer"
            />
            <span className="whitespace-nowrap">Auto-export when chapter finishes</span>
          </label>

          {batchQueue.autoExport && (
            <select
              value={batchQueue.exportFormat}
              disabled={batchQueue.running}
              onChange={(e) =>
                setBatchQueueOptions({ exportFormat: e.target.value as ExportFormat })
              }
              aria-label="Batch auto-export format"
              className="h-7 px-2 rounded-md studio-input text-xs cursor-pointer disabled:opacity-50"
            >
              <option value="cbz">CBZ</option>
              <option value="pdf">PDF</option>
              <option value="epub">EPUB 3</option>
              <option value="images_zip">ZIP</option>
              <option value="images_folder">Image Folder</option>
              <option value="vertical_strip">Vertical Strip</option>
            </select>
          )}
        </div>

        <button
          type="button"
          onClick={() => setSettingsOpen(true, "providers")}
          className="text-[11px] studio-muted hover:text-[var(--color-foreground)] cursor-pointer transition-colors whitespace-nowrap"
          title="Change translator model or parallel workers in Settings"
        >
          Engine:{" "}
          <span className="text-[var(--color-foreground)] font-medium">
            {activeProv?.name || prefs.provider}
          </span>{" "}
          · <span className="font-mono">{activeModel || "default"}</span> ·{" "}
          <span className="font-mono">{workers}×</span>
        </button>
      </div>

      {/* Queue list */}
      {importingBatch && (
        <div className="flex items-center gap-2 text-xs studio-muted px-1">
          <SpinnerGap size={14} className="animate-spin text-[var(--color-brand)]" aria-hidden="true" />
          <span>Importing selected chapters into queue...</span>
        </div>
      )}

      {batchQueue.items.length > 0 && (
        <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
          {batchQueue.items.map((item, idx) => {
            const pct =
              item.status === "done"
                ? 100
                : item.totalPages > 0
                ? Math.min(100, Math.round((item.completedPages / item.totalPages) * 100))
                : 0;
            const meta = STATUS_META[item.status];
            const isActive = item.status === "translating" || item.status === "exporting";

            return (
              <div
                key={item.projectId}
                className="rounded-lg border studio-surface px-3 py-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[10px] font-mono studio-muted w-5 shrink-0">
                      #{idx + 1}
                    </span>
                    <span className="text-xs font-heading font-semibold truncate">
                      {item.name}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border whitespace-nowrap shrink-0 ${meta.badgeClass}`}
                    >
                      {isActive && (
                        <SpinnerGap size={10} className="animate-spin" aria-hidden="true" />
                      )}
                      {item.status === "done" && (
                        <CheckCircle size={10} weight="fill" aria-hidden="true" />
                      )}
                      {item.status === "error" && (
                        <WarningCircle size={10} weight="fill" aria-hidden="true" />
                      )}
                      <span>{meta.label}</span>
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[11px] font-mono studio-muted whitespace-nowrap">
                      {item.completedPages}/{item.totalPages}p
                    </span>
                    <button
                      type="button"
                      onClick={() => void openProject(item.projectId)}
                      className="text-[11px] px-2 py-0.5 rounded border studio-card hover:border-[var(--color-border-strong)] cursor-pointer whitespace-nowrap transition-colors"
                    >
                      Open
                    </button>
                    {item.exportPath && isTauriRuntime() && (
                      <button
                        type="button"
                        onClick={() => void revealPath(item.exportPath!)}
                        title={item.exportPath}
                        className="text-[11px] px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 cursor-pointer whitespace-nowrap transition-colors"
                      >
                        Reveal
                      </button>
                    )}
                    {!isActive && (
                      <button
                        type="button"
                        aria-label={`Remove ${item.name} from queue`}
                        onClick={() => removeFromBatchQueue(item.projectId)}
                        className="p-1 rounded studio-muted hover:text-red-400 cursor-pointer transition-colors"
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="h-1.5 w-full rounded-full bg-[var(--color-primary)] overflow-hidden">
                  <div
                    style={{ width: `${pct}%` }}
                    className={`h-full transition-all duration-300 motion-reduce:transition-none ${
                      item.status === "done"
                        ? "bg-emerald-500"
                        : item.status === "error"
                        ? "bg-red-500"
                        : "bg-[var(--color-brand)]"
                    }`}
                  />
                </div>

                <div className="text-[11px] studio-muted truncate" title={item.stageMessage}>
                  {item.stageMessage}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
