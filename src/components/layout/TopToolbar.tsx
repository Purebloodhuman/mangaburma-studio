import React, { useRef } from "react";
import {
  ArrowCounterClockwise,
  ArrowClockwise,
  ArrowLeft,
  ArrowSquareOut,
  ArrowsLeftRight,
  Export,
  Gauge,
  GearSix,
  Keyboard,
  Lightning,
  Moon,
  Plus,
  SpinnerGap,
  StopCircle,
  Sun,
  Translate,
} from "@phosphor-icons/react";
import { SUPPORTED_LANGUAGES } from "@/lib/languages";
import { engineApi } from "@/services/api";
import { isTauriRuntime, pickMangaFilesNative } from "@/services/tauri";
import { useStudioStore } from "@/stores/useStudioStore";
import { REASONING_LABELS, type LanguageCode, type ProviderId, type ReasoningEffort } from "@/types";

export const TopToolbar: React.FC = () => {
  const theme = useStudioStore((s) => s.theme);
  const projectId = useStudioStore((s) => s.project?.id ?? null);
  const projectName = useStudioStore((s) => s.project?.name ?? "");
  const pageCount = useStudioStore((s) => s.project?.pages.length ?? 0);
  const translatableCount = useStudioStore(
    (s) => s.project?.pages.reduce((acc, p) => (p.excluded ? acc : acc + 1), 0) ?? 0
  );
  const readingDirection = useStudioStore((s) => s.project?.readingDirection ?? "rtl");
  const sourceLanguage = useStudioStore((s) => s.project?.sourceLanguage ?? "en");
  const targetLanguage = useStudioStore((s) => s.project?.targetLanguage ?? "my");
  const activePageId = useStudioStore((s) => s.activePageId);
  const providers = useStudioStore((s) => s.providers);
  const localClis = useStudioStore((s) => s.localClis);
  const discoveredModels = useStudioStore((s) => s.discoveredModels);
  const prefs = useStudioStore((s) => s.prefs);
  const job = useStudioStore((s) => s.job);
  const canUndo = useStudioStore((s) => s.past.length > 0);
  const canRedo = useStudioStore((s) => s.future.length > 0);

  const toggleTheme = useStudioStore((s) => s.toggleTheme);
  const closeProject = useStudioStore((s) => s.closeProject);
  const setProjectFromServer = useStudioStore((s) => s.setProjectFromServer);
  const setReadingDirection = useStudioStore((s) => s.setReadingDirection);
  const setProjectLanguages = useStudioStore((s) => s.setProjectLanguages);
  const swapProjectLanguages = useStudioStore((s) => s.swapProjectLanguages);
  const setProvider = useStudioStore((s) => s.setProvider);
  const setModelForProvider = useStudioStore((s) => s.setModelForProvider);
  const setEffortForProvider = useStudioStore((s) => s.setEffortForProvider);
  const startTranslation = useStudioStore((s) => s.startTranslation);
  const cancelTranslation = useStudioStore((s) => s.cancelTranslation);
  const undo = useStudioStore((s) => s.undo);
  const redo = useStudioStore((s) => s.redo);
  const setSettingsOpen = useStudioStore((s) => s.setSettingsOpen);
  const setExportOpen = useStudioStore((s) => s.setExportOpen);
  const setShortcutsOpen = useStudioStore((s) => s.setShortcutsOpen);
  const updateInfo = useStudioStore((s) => s.updateInfo);
  const updateProgress = useStudioStore((s) => s.updateProgress);
  const installAppUpdate = useStudioStore((s) => s.installAppUpdate);
  const batchQueue = useStudioStore((s) => s.batchQueue);
  const cancelBatchQueue = useStudioStore((s) => s.cancelBatchQueue);
  const showToast = useStudioStore((s) => s.showToast);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!projectId) return null;

  const activeProviderMeta = providers.find((p) => p.id === prefs.provider);
  const currentModel =
    prefs.modelsByProvider[prefs.provider] ?? activeProviderMeta?.defaultModel ?? "";
  const currentEffort = prefs.effortByProvider[prefs.provider] ?? "medium";
  const modelOptions = Array.from(
    new Set([
      ...(discoveredModels[prefs.provider] || []),
      ...(activeProviderMeta?.presetModels || []),
      ...(currentModel ? [currentModel] : []),
    ])
  ).filter(Boolean);

  const allowedEfforts: ReasoningEffort[] = activeProviderMeta?.reasoningLevels || [
    "default",
    "low",
    "medium",
    "high",
  ];

  const handleAddPages = async () => {
    if (isTauriRuntime()) {
      const paths = await pickMangaFilesNative();
      if (!paths?.length) return;
      try {
        await useStudioStore.getState().flushPendingSave();
        const updated = await engineApi.importLocalPaths(projectId, paths);
        if (useStudioStore.getState().project?.id === projectId) {
          setProjectFromServer(updated, true);
        }
        showToast(`Added pages. Total: ${updated.pages.length}.`, "success");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to add pages", "error");
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleBrowserUpload = async (files: FileList | null) => {
    if (!files?.length) return;
    try {
      await useStudioStore.getState().flushPendingSave();
      const updated = await engineApi.uploadPages(projectId, Array.from(files));
      if (useStudioStore.getState().project?.id === projectId) {
        setProjectFromServer(updated, true);
      }
      showToast(`Added ${files.length} file(s).`, "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to upload pages", "error");
    }
  };

  return (
    <header className="h-13 shrink-0 border-b studio-panel px-3 flex items-center justify-between gap-2 select-none">
      {/* Left: Back + Chapter Title + Add Pages + Direction + Undo/Redo */}
      <div className="flex items-center gap-1.5 min-w-0">
        <button
          type="button"
          onClick={closeProject}
          title="Back to chapters"
          aria-label="Back to chapters"
          className="p-1.5 rounded-md studio-muted hover:text-[var(--color-foreground)] hover:bg-[var(--color-secondary)] cursor-pointer transition-colors shrink-0"
        >
          <ArrowLeft size={16} aria-hidden="true" />
        </button>

        <div className="min-w-0 max-w-[110px] xl:max-w-[165px]">
          <div className="text-xs font-heading font-bold truncate">{projectName}</div>
          <div className="text-[10px] studio-muted whitespace-nowrap">
            {pageCount} page{pageCount === 1 ? "" : "s"}
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".png,.jpg,.jpeg,.webp,.bmp,.zip,.cbz"
          className="hidden"
          onChange={(e) => {
            void handleBrowserUpload(e.target.files);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          onClick={() => void handleAddPages()}
          title="Add pages to chapter"
          aria-label="Add pages"
          className="inline-flex items-center gap-1 h-8 px-2 xl:px-2.5 rounded-md border studio-surface hover:border-[var(--color-border-strong)] text-xs cursor-pointer transition-colors whitespace-nowrap shrink-0"
        >
          <Plus size={13} className="shrink-0" aria-hidden="true" />
          <span className="hidden xl:inline">Pages</span>
        </button>

        <button
          type="button"
          onClick={() => setReadingDirection(readingDirection === "rtl" ? "ltr" : "rtl")}
          title="Toggle reading order (Right-to-Left manga vs Left-to-Right comic)"
          className="h-8 px-2 rounded-md border studio-surface hover:border-[var(--color-border-strong)] text-[11px] font-mono font-semibold cursor-pointer transition-colors whitespace-nowrap shrink-0"
        >
          {readingDirection === "rtl" ? "RTL ←" : "LTR →"}
        </button>

        <div
          role="group"
          aria-label="Translation language pair"
          className="inline-flex items-center gap-0.5 h-8 px-1 rounded-md border border-[var(--color-border)] bg-[var(--color-background)] shrink-0"
        >
          <select
            aria-label="Source language"
            value={sourceLanguage}
            onChange={(e) => setProjectLanguages(e.target.value as LanguageCode, targetLanguage)}
            className="h-6 px-1 rounded bg-transparent text-[11px] font-mono font-semibold cursor-pointer text-[var(--color-foreground)] focus:outline-none"
          >
            {SUPPORTED_LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.shortLabel}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={swapProjectLanguages}
            title="Swap source and target languages"
            aria-label="Swap source and target languages"
            className="p-0.5 rounded studio-muted hover:text-[var(--color-brand-text)] hover:bg-[var(--color-secondary)] cursor-pointer transition-colors shrink-0"
          >
            <ArrowsLeftRight size={12} aria-hidden="true" />
          </button>
          <select
            aria-label="Target language"
            value={targetLanguage}
            onChange={(e) => setProjectLanguages(sourceLanguage, e.target.value as LanguageCode)}
            className="h-6 px-1 rounded bg-transparent text-[11px] font-mono font-semibold cursor-pointer text-[var(--color-brand-text)] focus:outline-none"
          >
            {SUPPORTED_LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.shortLabel}
              </option>
            ))}
          </select>
        </div>

        <div className="h-5 w-px bg-[var(--color-border)] mx-0.5 shrink-0" />

        <button
          type="button"
          disabled={!canUndo}
          onClick={undo}
          title="Undo text/box edit (Ctrl+Z — Clean Up tool [B] has its own brush undo)"
          aria-label="Undo text or box edit"
          className="p-1.5 rounded-md studio-muted hover:text-[var(--color-foreground)] hover:bg-[var(--color-secondary)] disabled:opacity-30 cursor-pointer disabled:cursor-default transition-colors shrink-0"
        >
          <ArrowCounterClockwise size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          disabled={!canRedo}
          onClick={redo}
          title="Redo text/box edit (Ctrl+Y)"
          aria-label="Redo text or box edit"
          className="p-1.5 rounded-md studio-muted hover:text-[var(--color-foreground)] hover:bg-[var(--color-secondary)] disabled:opacity-30 cursor-pointer disabled:cursor-default transition-colors shrink-0"
        >
          <ArrowClockwise size={15} aria-hidden="true" />
        </button>
      </div>

      {/* Center: Quick Provider + Model + Reasoning Speed Switcher + Translate */}
      <div className="flex items-center gap-1.5 min-w-0">
        <div className="flex items-center gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] p-1 min-w-0">
          <select
            aria-label="Translation provider"
            value={prefs.provider}
            onChange={(e) => setProvider(e.target.value as ProviderId)}
            className="h-7 px-2 rounded studio-input text-xs cursor-pointer w-[104px] lg:w-[128px] xl:w-[148px] min-w-0"
          >
            <optgroup label="Cloud APIs (BYOK)">
              {providers
                .filter((p) => p.kind === "cloud")
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </optgroup>
            <optgroup label="Local CLI Agents">
              {providers
                .filter((p) => p.kind === "cli")
                .map((p) => {
                  const detected = localClis[p.id]?.installed;
                  return (
                    <option key={p.id} value={p.id}>
                      {p.name} {detected ? "• Ready" : "• Not found"}
                    </option>
                  );
                })}
            </optgroup>
          </select>

          <div className="relative flex items-center">
            <input
              list="toolbar-model-options"
              aria-label="Model name"
              value={currentModel}
              onChange={(e) => setModelForProvider(prefs.provider, e.target.value)}
              placeholder={activeProviderMeta?.defaultModel || "CLI default model"}
              className="h-7 px-2 rounded studio-input text-xs w-[88px] lg:w-[118px] xl:w-[152px] min-w-0"
            />
            <datalist id="toolbar-model-options">
              {modelOptions.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </div>

          <div className="flex items-center gap-1 pl-1 shrink-0">
            <Gauge size={13} className="text-[var(--color-brand)] shrink-0" aria-hidden="true" />
            <select
              aria-label="Reasoning speed and effort"
              value={currentEffort}
              onChange={(e) =>
                setEffortForProvider(prefs.provider, e.target.value as ReasoningEffort)
              }
              title="Reasoning Speed / Effort"
              className="h-7 px-1.5 rounded studio-input text-xs cursor-pointer max-w-[82px] xl:max-w-none"
            >
              {allowedEfforts.map((lvl) => (
                <option key={lvl} value={lvl}>
                  {REASONING_LABELS[lvl].label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {job.active ? (
          <button
            type="button"
            onClick={() => void cancelTranslation()}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] hover:opacity-90 text-xs font-semibold cursor-pointer transition-opacity whitespace-nowrap shrink-0"
          >
            <StopCircle size={15} weight="fill" aria-hidden="true" />
            <span>
              Cancel ({job.completed}/{job.total})
            </span>
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={!activePageId}
              onClick={() => activePageId && void startTranslation([activePageId])}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 xl:px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold disabled:opacity-40 cursor-pointer transition-colors whitespace-nowrap shrink-0"
            >
              <Translate size={15} weight="bold" aria-hidden="true" />
              <span>Translate</span>
            </button>
            <button
              type="button"
              disabled={translatableCount === 0}
              onClick={() => {
                const pages = useStudioStore.getState().project?.pages || [];
                const targetIds = pages.filter((p) => !p.excluded).map((p) => p.id);
                void startTranslation(targetIds);
              }}
              title={
                translatableCount < pageCount
                  ? `Translate ${translatableCount} page(s) (${pageCount - translatableCount} cover/excluded skipped)`
                  : "Translate every page in this chapter"
              }
              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-[var(--color-brand)]/45 bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] hover:opacity-90 text-xs font-semibold disabled:opacity-40 cursor-pointer transition-opacity whitespace-nowrap shrink-0"
            >
              <Lightning size={13} weight="fill" aria-hidden="true" />
              <span>All ({translatableCount})</span>
            </button>
          </>
        )}
      </div>

      {/* Right: Queue Status + Update + Shortcuts + Theme + Settings + Export */}
      <div className="flex items-center gap-1.5 shrink-0">
        {batchQueue.running && (
          <div className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-[var(--color-brand)]/60 bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] text-[11px] font-semibold whitespace-nowrap">
            <SpinnerGap size={12} className="animate-spin" aria-hidden="true" />
            <span>
              Queue {batchQueue.items.filter((i) => i.status === "done").length}/
              {batchQueue.items.length}
            </span>
            <button
              type="button"
              onClick={() => void cancelBatchQueue()}
              aria-label="Stop batch queue"
              title="Stop Batch Queue"
              className="hover:text-[var(--color-danger-text)] cursor-pointer ml-0.5"
            >
              <StopCircle size={13} weight="fill" aria-hidden="true" />
            </button>
          </div>
        )}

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
            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border border-[var(--color-brand)]/60 bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] hover:opacity-90 text-[11px] font-semibold cursor-pointer disabled:opacity-70 transition-opacity whitespace-nowrap"
          >
            {(updateProgress.phase === "downloading" ||
              updateProgress.phase === "installing") && (
              <SpinnerGap size={12} className="animate-spin" aria-hidden="true" />
            )}
            <span>
              {updateProgress.phase === "downloading"
                ? `${updateProgress.percent}%`
                : updateProgress.phase === "installing"
                ? "Installing..."
                : updateInfo.nativeReady
                ? `Install v${updateInfo.version}`
                : `v${updateInfo.version}`}
            </span>
            {!updateInfo.nativeReady && updateProgress.phase === "idle" && (
              <ArrowSquareOut size={12} aria-hidden="true" />
            )}
          </button>
        )}

        <button
          type="button"
          onClick={() => setShortcutsOpen(true)}
          aria-label="Keyboard shortcuts"
          title="Keyboard Shortcuts (?)"
          className="h-8 w-8 rounded-md border studio-surface hover:border-[var(--color-border-strong)] inline-flex items-center justify-center cursor-pointer transition-colors"
        >
          <Keyboard size={15} aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
          title={`Switch to ${theme === "dark" ? "Light Paper" : "Dark Inkroom"} theme`}
          className="h-8 w-8 rounded-md border studio-surface hover:border-[var(--color-border-strong)] inline-flex items-center justify-center cursor-pointer transition-colors"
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
          title="Settings & ONNX Model Manager"
          aria-label="Settings"
          className="h-8 px-2.5 rounded-md border studio-surface hover:border-[var(--color-border-strong)] text-xs inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
        >
          <GearSix size={15} className="shrink-0" aria-hidden="true" />
          <span className="hidden xl:inline">Settings</span>
        </button>

        <button
          type="button"
          disabled={pageCount === 0}
          onClick={() => setExportOpen(true)}
          className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg studio-cta text-xs font-semibold disabled:opacity-40 cursor-pointer whitespace-nowrap"
        >
          <Export size={15} weight="bold" aria-hidden="true" />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
};
