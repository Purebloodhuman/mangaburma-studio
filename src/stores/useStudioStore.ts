import { create } from "zustand";
import { openUrl } from "@tauri-apps/plugin-opener";
import { getLanguageMeta } from "@/lib/languages";
import { exportProjectHeadless, loadSavedExportPrefs } from "@/lib/export/exportProject";
import { detectClientPlatform, hasReadyReleaseAsset } from "@/lib/updater/releaseCheck";
import { engineApi } from "@/services/api";
import {
  checkNativeUpdate,
  getApiKey,
  getEngineInfo,
  isTauriRuntime,
  listSavedKeyProviders,
  relaunchApp,
  stopEngineForUpdate,
} from "@/services/tauri";
import type {
  AppUpdateProgress,
  AutoFitMode,
  BatchQueueState,
  BoundingBox,
  CanvasTool,
  CompareMode,
  DetectionScope,
  EngineHealth,
  ExportFormat,
  GlossaryEntry,
  LanguageCode,
  LocalCliStatus,
  ModelStatus,
  ProjectData,
  ProjectSummary,
  ProviderId,
  ProviderMeta,
  ReasoningEffort,
  SeriesGlossary,
  TextRegion,
  TextStyle,
  TranslationTone,
  TranslatorConfig,
} from "@/types";
import { DEFAULT_TEXT_STYLE } from "@/types";

const SETTINGS_STORAGE_KEY = "mango_translator_settings_v1";
const LEGACY_SETTINGS_STORAGE_KEY = "mangaburma_translator_settings_v1";
const THEME_STORAGE_KEY = "mango_theme_v1";
const LEGACY_THEME_STORAGE_KEY = "mangaburma_theme_v1";
const BATCH_PREFS_KEY = "mango_batch_prefs_v1";
const LEGACY_BATCH_PREFS_KEY = "mangaburma_batch_prefs_v1";
export const APP_VERSION = "0.3.1";
const GITHUB_LATEST_RELEASE_URL =
  "https://api.github.com/repos/Purebloodhuman/mango-studio/releases/latest";

function readStorageWithLegacy(key: string, legacyKey: string): string | null {
  try {
    const val = localStorage.getItem(key);
    if (val !== null) return val;
    const legacy = localStorage.getItem(legacyKey);
    if (legacy !== null) {
      localStorage.setItem(key, legacy);
      return legacy;
    }
    return null;
  } catch {
    return null;
  }
}

interface SavedBatchPrefs {
  skipFirstPages: number;
  autoExport: boolean;
  exportFormat: ExportFormat;
}

const DEFAULT_BATCH_PREFS: SavedBatchPrefs = {
  skipFirstPages: 1,
  autoExport: false,
  exportFormat: "cbz",
};

function loadBatchPrefs(): SavedBatchPrefs {
  try {
    const raw = readStorageWithLegacy(BATCH_PREFS_KEY, LEGACY_BATCH_PREFS_KEY);
    if (!raw) return DEFAULT_BATCH_PREFS;
    return { ...DEFAULT_BATCH_PREFS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_BATCH_PREFS;
  }
}

function persistBatchPrefs(prefs: SavedBatchPrefs) {
  try {
    localStorage.setItem(BATCH_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

const LAYOUT_STORAGE_KEY = "mango_layout_v1";
const LEGACY_LAYOUT_STORAGE_KEY = "mangaburma_layout_v1";

interface SavedLayoutPrefs {
  leftSidebarCollapsed: boolean;
  rightSidebarCollapsed: boolean;
  rightSidebarWidth: number;
}

const DEFAULT_LAYOUT_PREFS: SavedLayoutPrefs = {
  leftSidebarCollapsed: false,
  rightSidebarCollapsed: false,
  rightSidebarWidth: 348,
};

function clampInspectorWidth(w: number): number {
  return Math.max(280, Math.min(520, Math.round(w)));
}

function loadLayoutPrefs(): SavedLayoutPrefs {
  try {
    const raw = readStorageWithLegacy(LAYOUT_STORAGE_KEY, LEGACY_LAYOUT_STORAGE_KEY);
    if (!raw) return DEFAULT_LAYOUT_PREFS;
    const parsed = JSON.parse(raw) as Partial<SavedLayoutPrefs>;
    return {
      leftSidebarCollapsed: Boolean(parsed.leftSidebarCollapsed),
      rightSidebarCollapsed: Boolean(parsed.rightSidebarCollapsed),
      rightSidebarWidth:
        typeof parsed.rightSidebarWidth === "number" && Number.isFinite(parsed.rightSidebarWidth)
          ? clampInspectorWidth(parsed.rightSidebarWidth)
          : DEFAULT_LAYOUT_PREFS.rightSidebarWidth,
    };
  } catch {
    return DEFAULT_LAYOUT_PREFS;
  }
}

function persistLayoutPrefs(prefs: SavedLayoutPrefs) {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

const initialLayout = loadLayoutPrefs();

const INITIAL_UPDATE_PROGRESS: AppUpdateProgress = {
  phase: "idle",
  percent: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  error: null,
};

let pendingNativeUpdate: Awaited<ReturnType<typeof checkNativeUpdate>> = null;

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

function loadTheme(): "dark" | "light" {
  try {
    return readStorageWithLegacy(THEME_STORAGE_KEY, LEGACY_THEME_STORAGE_KEY) === "light"
      ? "light"
      : "dark";
  } catch {
    return "dark";
  }
}

interface SavedProviderPrefs {
  provider: ProviderId;
  modelsByProvider: Partial<Record<ProviderId, string>>;
  effortByProvider: Partial<Record<ProviderId, ReasoningEffort>>;
  baseUrlsByProvider: Partial<Record<ProviderId, string>>;
  cliPathsByProvider: Partial<Record<ProviderId, string>>;
  visionFallback: TranslatorConfig["visionFallback"];
  visionProvider: ProviderId | null;
  visionModel: string;
  batchPages: number;
  parallelPages: number;
  pageContextMode: "auto" | "always" | "off";
  forceCpu: boolean;
  detectionScope: DetectionScope;
  keepNamesInEnglish: boolean;
  defaultFitMode: AutoFitMode;
  defaultSourceLanguage: LanguageCode;
  defaultTargetLanguage: LanguageCode;
  maxRetries: number;
  requestDelaySec: number;
}

const DEFAULT_PREFS: SavedProviderPrefs = {
  provider: "gemini",
  modelsByProvider: {
    gemini: "gemini-2.5-flash",
    openai: "gpt-4.1-mini",
    claude: "claude-sonnet-4-5",
    openrouter: "google/gemini-2.5-flash",
    custom: "llama3.1",
    cli_codex: "",
    cli_claude: "sonnet",
    cli_agy: "",
  },
  effortByProvider: {
    gemini: "medium",
    openai: "medium",
    claude: "medium",
    openrouter: "medium",
    custom: "default",
    cli_codex: "medium",
    cli_claude: "medium",
    cli_agy: "medium",
  },
  baseUrlsByProvider: {
    custom: "http://127.0.0.1:11434/v1",
  },
  cliPathsByProvider: {},
  visionFallback: "auto",
  visionProvider: null,
  visionModel: "",
  batchPages: 1,
  parallelPages: 1,
  pageContextMode: "auto",
  forceCpu: false,
  detectionScope: "bubbles_and_margins",
  keepNamesInEnglish: false,
  defaultFitMode: "balanced",
  defaultSourceLanguage: "en",
  defaultTargetLanguage: "my",
  maxRetries: 4,
  requestDelaySec: 0,
};

function loadPrefs(): SavedProviderPrefs {
  try {
    const raw = readStorageWithLegacy(SETTINGS_STORAGE_KEY, LEGACY_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      modelsByProvider: { ...DEFAULT_PREFS.modelsByProvider, ...(parsed.modelsByProvider || {}) },
      effortByProvider: { ...DEFAULT_PREFS.effortByProvider, ...(parsed.effortByProvider || {}) },
      baseUrlsByProvider: {
        ...DEFAULT_PREFS.baseUrlsByProvider,
        ...(parsed.baseUrlsByProvider || {}),
      },
      cliPathsByProvider: {
        ...DEFAULT_PREFS.cliPathsByProvider,
        ...(parsed.cliPathsByProvider || {}),
      },
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function persistPrefs(prefs: SavedProviderPrefs) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
const inFlightSaves = new Map<string, Promise<ProjectData | null>>();
let activeJobEventSource: EventSource | null = null;
const seriesSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
let lastUndoCoalesceKey: string | null = null;
let lastUndoCoalesceAt = 0;
const UNDO_COALESCE_MS = 750;

function trackSaveProject(proj: ProjectData): Promise<ProjectData | null> {
  const p = engineApi
    .saveProject(proj)
    .catch(() => null)
    .finally(() => {
      if (inFlightSaves.get(proj.id) === p) {
        inFlightSaves.delete(proj.id);
      }
    });
  inFlightSaves.set(proj.id, p);
  return p;
}

export interface StudioToast {
  id: string;
  type: "info" | "success" | "error";
  text: string;
  durationMs: number;
}

interface JobProgressState {
  active: boolean;
  jobId: string | null;
  message: string;
  stage: string;
  completed: number;
  total: number;
  error: string | null;
}

interface StudioState {
  // Bootstrap & engine
  engineReady: boolean;
  engineError: string | null;
  health: EngineHealth | null;
  providers: ProviderMeta[];
  localClis: Record<string, LocalCliStatus>;
  models: ModelStatus[];
  savedKeyProviders: string[];
  discoveredModels: Partial<Record<ProviderId, string[]>>;
  seriesGlossaries: SeriesGlossary[];

  // Projects & active document
  recentProjects: ProjectSummary[];
  project: ProjectData | null;
  activePageId: string | null;
  selectedRegionId: string | null;
  selectionSource: "canvas" | "inspector" | "other";
  selectionSeq: number;
  imageCacheBust: number;

  // Undo / Redo
  past: ProjectData[];
  future: ProjectData[];

  // Workspace UI state
  theme: "dark" | "light";
  compareMode: CompareMode;
  splitRatio: number;
  canvasTool: CanvasTool;
  rightTab: "translations" | "style" | "glossary";
  leftSidebarCollapsed: boolean;
  rightSidebarCollapsed: boolean;
  rightSidebarWidth: number;
  settingsOpen: boolean;
  settingsTab: "providers" | "pipeline" | "models" | "general";
  exportOpen: boolean;
  shortcutsOpen: boolean;
  updateInfo: { version: string; url: string; notes?: string; nativeReady: boolean } | null;
  updateProgress: AppUpdateProgress;
  batchQueue: BatchQueueState;
  toasts: StudioToast[];

  // Translator preferences
  prefs: SavedProviderPrefs;

  // Active job
  job: JobProgressState;

  // Actions
  bootstrap: () => Promise<void>;
  refreshModels: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  refreshSavedKeys: () => Promise<void>;
  createAndOpenProject: (name: string, direction?: "rtl" | "ltr") => Promise<ProjectData>;
  openProject: (projectId: string) => Promise<void>;
  closeProject: () => void;
  deleteProject: (projectId: string) => Promise<void>;
  setActivePage: (pageId: string) => void;
  selectRegion: (
    regionId: string | null,
    source?: "canvas" | "inspector" | "other"
  ) => void;
  toggleTheme: () => void;
  setCompareMode: (mode: CompareMode) => void;
  setSplitRatio: (ratio: number) => void;
  setCanvasTool: (tool: CanvasTool) => void;
  setRightTab: (tab: "translations" | "style" | "glossary") => void;
  toggleLeftSidebar: () => void;
  toggleRightSidebar: () => void;
  toggleZenCanvas: () => void;
  setRightSidebarWidth: (width: number) => void;
  setSettingsOpen: (open: boolean, tab?: "providers" | "pipeline" | "models" | "general") => void;
  setExportOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  checkForUpdates: () => Promise<"available" | "up_to_date" | "error">;
  installAppUpdate: () => Promise<void>;
  enqueueChapters: (chapters: Array<{ id: string; name: string; pageCount: number }>) => void;
  removeFromBatchQueue: (projectId: string) => void;
  clearCompletedBatchQueue: () => void;
  clearBatchQueue: () => void;
  moveBatchQueueItem: (projectId: string, delta: -1 | 1) => void;
  retryFailedBatchQueue: () => Promise<void>;
  setBatchQueueOptions: (
    patch: Partial<Pick<BatchQueueState, "skipFirstPages" | "autoExport" | "exportFormat">>
  ) => void;
  startBatchQueue: () => Promise<void>;
  cancelBatchQueue: () => Promise<void>;
  showToast: (text: string, type?: "info" | "success" | "error") => void;
  dismissToast: (id: string) => void;

  // Project mutations (with undo + debounced autosave)
  flushPendingSave: () => Promise<void>;
  applyProjectMutation: (mutator: (draft: ProjectData) => void, recordUndo?: boolean) => void;
  setProjectFromServer: (
    project: ProjectData,
    bumpCache?: boolean,
    clearHistory?: boolean
  ) => void;
  undo: () => void;
  redo: () => void;
  updateRegion: (pageId: string, regionId: string, patch: Partial<TextRegion>, recordUndo?: boolean) => void;
  commitRegionBoxDrag: (
    pageId: string,
    regionId: string,
    origBox: BoundingBox,
    finalBox: BoundingBox
  ) => void;
  updateRegionStyle: (pageId: string, regionId: string, patch: Partial<TextStyle>) => void;
  applyStyleToPage: (pageId: string, patch: Partial<TextStyle>) => void;
  applyStyleToChapter: (patch: Partial<TextStyle>) => void;
  addManualRegion: (pageId: string, box: BoundingBox) => TextRegion | null;
  splitRegion: (pageId: string, regionId: string, axis?: "vertical" | "horizontal") => void;
  mergeRegions: (pageId: string, primaryId: string, secondaryId: string) => void;
  deleteRegionWithRestore: (pageId: string, regionId: string) => Promise<void>;
  togglePageExcluded: (pageId: string) => void;
  setReadingDirection: (dir: "rtl" | "ltr") => void;
  setTone: (tone: TranslationTone) => void;
  setKeepNamesInEnglish: (enabled: boolean) => void;
  setDefaultFitMode: (mode: AutoFitMode) => void;
  setDefaultLanguages: (source: LanguageCode, target: LanguageCode) => void;
  setProjectLanguages: (source: LanguageCode, target: LanguageCode) => void;
  swapProjectLanguages: () => void;
  setSeriesGlossaryId: (seriesId: string | null) => void;
  setGlossary: (glossary: GlossaryEntry[]) => void;
  refreshSeriesGlossaries: () => Promise<void>;
  createSeriesGlossary: (
    name: string,
    entries?: GlossaryEntry[],
    keepNamesInEnglish?: boolean
  ) => Promise<SeriesGlossary>;
  saveSeriesGlossary: (series: SeriesGlossary) => Promise<SeriesGlossary>;
  deleteSeriesGlossary: (seriesId: string) => Promise<void>;
  replaceTextInProject: (
    find: string,
    replaceWith: string,
    opts: { field: "burmese" | "english"; scope: "page" | "chapter"; caseSensitive: boolean }
  ) => { count: number; pageCount: number };

  // Prefs & translation execution
  updatePrefs: (patch: Partial<SavedProviderPrefs>) => void;
  setProvider: (provider: ProviderId) => void;
  setModelForProvider: (provider: ProviderId, model: string) => void;
  setEffortForProvider: (provider: ProviderId, effort: ReasoningEffort) => void;
  setBaseUrlForProvider: (provider: ProviderId, baseUrl: string) => void;
  setCliPathForProvider: (provider: ProviderId, cliPath: string) => void;
  setDiscoveredModels: (provider: ProviderId, models: string[]) => void;
  buildActiveTranslatorConfig: () => Promise<TranslatorConfig>;
  startTranslation: (pageIds: string[], retranslateOnly?: boolean) => Promise<void>;
  cancelTranslation: () => Promise<void>;
}

function cloneProject(p: ProjectData): ProjectData {
  return JSON.parse(JSON.stringify(p)) as ProjectData;
}

export const useStudioStore = create<StudioState>((set, get) => ({
  engineReady: false,
  engineError: null,
  health: null,
  providers: [],
  localClis: {},
  models: [],
  savedKeyProviders: [],
  discoveredModels: {},
  seriesGlossaries: [],

  recentProjects: [],
  project: null,
  activePageId: null,
  selectedRegionId: null,
  selectionSource: "other",
  selectionSeq: 0,
  imageCacheBust: 1,

  past: [],
  future: [],

  theme: loadTheme(),
  compareMode: "translated",
  splitRatio: 0.5,
  canvasTool: "select",
  rightTab: "translations",
  leftSidebarCollapsed: initialLayout.leftSidebarCollapsed,
  rightSidebarCollapsed: initialLayout.rightSidebarCollapsed,
  rightSidebarWidth: initialLayout.rightSidebarWidth,
  settingsOpen: false,
  settingsTab: "providers",
  exportOpen: false,
  shortcutsOpen: false,
  updateInfo: null,
  updateProgress: INITIAL_UPDATE_PROGRESS,
  batchQueue: {
    items: [],
    running: false,
    cancelRequested: false,
    activeJobId: null,
    ...loadBatchPrefs(),
  },
  toasts: [],

  prefs: loadPrefs(),

  job: {
    active: false,
    jobId: null,
    message: "",
    stage: "",
    completed: 0,
    total: 0,
    error: null,
  },

  bootstrap: async () => {
    try {
      const info = await getEngineInfo();
      engineApi.configure(info);

      // Retry health briefly in case Python sidecar is still finishing import
      let health: EngineHealth | null = null;
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 15; attempt++) {
        try {
          health = await engineApi.health();
          break;
        } catch (err) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 400));
        }
      }
      if (!health) {
        throw lastErr || new Error("Could not connect to local Python ML engine.");
      }

      const [provRes, projRes, savedKeys, seriesRes] = await Promise.all([
        engineApi.getProviders(),
        engineApi.listProjects(),
        listSavedKeyProviders(),
        engineApi.listSeriesGlossaries().catch(() => ({ series: [] as SeriesGlossary[] })),
      ]);

      set({
        engineReady: true,
        engineError: null,
        health,
        providers: provRes.providers,
        localClis: provRes.localClis,
        models: health.models,
        recentProjects: projRes.projects,
        savedKeyProviders: savedKeys,
        seriesGlossaries: seriesRes.series,
      });
    } catch (err) {
      set({
        engineReady: false,
        engineError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  refreshModels: async () => {
    try {
      const { models } = await engineApi.getModels();
      set({ models });
    } catch {
      // ignore transient errors during polling
    }
  },

  refreshProjects: async () => {
    const { projects } = await engineApi.listProjects();
    set({ recentProjects: projects });
  },

  refreshSavedKeys: async () => {
    const savedKeyProviders = await listSavedKeyProviders();
    set({ savedKeyProviders });
  },

  createAndOpenProject: async (name, direction = "rtl") => {
    const keepNames = Boolean(get().prefs.keepNamesInEnglish);
    const defaultFitMode = get().prefs.defaultFitMode ?? "balanced";
    const sourceLang = get().prefs.defaultSourceLanguage ?? "en";
    const targetLang = get().prefs.defaultTargetLanguage ?? "my";
    let project = await engineApi.createProject(
      name,
      direction,
      defaultFitMode,
      sourceLang,
      targetLang
    );
    if (keepNames && !project.keepNamesInEnglish) {
      project = await engineApi.saveProject({ ...project, keepNamesInEnglish: true });
    }
    set({
      project,
      activePageId: project.pages[0]?.id || null,
      selectedRegionId: null,
      past: [],
      future: [],
    });
    void get().refreshProjects();
    return project;
  },

  openProject: async (projectId) => {
    await get().flushPendingSave();
    const project = await engineApi.getProject(projectId);
    set({
      project,
      activePageId: project.pages[0]?.id || null,
      selectedRegionId: null,
      past: [],
      future: [],
      imageCacheBust: Date.now(),
    });
  },

  closeProject: () => {
    const prev = get().project;
    const hadPending = Boolean(saveTimer && prev);
    if (saveTimer && prev) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    set({
      project: null,
      activePageId: null,
      selectedRegionId: null,
      past: [],
      future: [],
    });
    if (hadPending && prev) {
      void trackSaveProject(prev).finally(() => {
        void get().refreshProjects();
      });
    } else {
      void get().refreshProjects();
    }
  },

  deleteProject: async (projectId) => {
    if (get().project?.id === projectId && saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (inFlightSaves.has(projectId)) {
      await inFlightSaves.get(projectId);
    }
    await engineApi.deleteProject(projectId);
    if (get().project?.id === projectId) {
      set({ project: null, activePageId: null, selectedRegionId: null, past: [], future: [] });
    }
    await get().refreshProjects();
  },

  setActivePage: (pageId) =>
    set({ activePageId: pageId, selectedRegionId: null, selectionSource: "other" }),
  selectRegion: (regionId, source = "other") =>
    set((s) => ({
      selectedRegionId: regionId,
      selectionSource: source,
      selectionSeq: s.selectionSeq + 1,
    })),
  toggleTheme: () => {
    const next = get().theme === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
    set({ theme: next });
  },
  setCompareMode: (compareMode) => set({ compareMode }),
  setSplitRatio: (splitRatio) => set({ splitRatio: Math.max(0.05, Math.min(0.95, splitRatio)) }),
  setCanvasTool: (canvasTool) => set({ canvasTool }),
  setRightTab: (rightTab) => set({ rightTab }),
  toggleLeftSidebar: () =>
    set((s) => {
      const next = !s.leftSidebarCollapsed;
      persistLayoutPrefs({
        leftSidebarCollapsed: next,
        rightSidebarCollapsed: s.rightSidebarCollapsed,
        rightSidebarWidth: s.rightSidebarWidth,
      });
      return { leftSidebarCollapsed: next };
    }),
  toggleRightSidebar: () =>
    set((s) => {
      const next = !s.rightSidebarCollapsed;
      persistLayoutPrefs({
        leftSidebarCollapsed: s.leftSidebarCollapsed,
        rightSidebarCollapsed: next,
        rightSidebarWidth: s.rightSidebarWidth,
      });
      return { rightSidebarCollapsed: next };
    }),
  toggleZenCanvas: () =>
    set((s) => {
      const shouldCollapse = !(s.leftSidebarCollapsed && s.rightSidebarCollapsed);
      persistLayoutPrefs({
        leftSidebarCollapsed: shouldCollapse,
        rightSidebarCollapsed: shouldCollapse,
        rightSidebarWidth: s.rightSidebarWidth,
      });
      return {
        leftSidebarCollapsed: shouldCollapse,
        rightSidebarCollapsed: shouldCollapse,
      };
    }),
  setRightSidebarWidth: (width) =>
    set((s) => {
      const clamped = clampInspectorWidth(width);
      persistLayoutPrefs({
        leftSidebarCollapsed: s.leftSidebarCollapsed,
        rightSidebarCollapsed: s.rightSidebarCollapsed,
        rightSidebarWidth: clamped,
      });
      return { rightSidebarWidth: clamped };
    }),
  setSettingsOpen: (settingsOpen, tab) =>
    set((s) => ({ settingsOpen, settingsTab: tab || s.settingsTab })),
  setExportOpen: (exportOpen) => set({ exportOpen }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),

  checkForUpdates: async () => {
    // 1. Prefer signed Tauri native updater when running inside desktop app
    if (isTauriRuntime()) {
      try {
        const native = await checkNativeUpdate();
        if (native) {
          pendingNativeUpdate = native;
          set({
            updateInfo: {
              version: native.version.replace(/^v/i, ""),
              url: "https://github.com/Purebloodhuman/mango-studio/releases/latest",
              notes: native.body || undefined,
              nativeReady: true,
            },
            updateProgress: INITIAL_UPDATE_PROGRESS,
          });
          return "available";
        }
        pendingNativeUpdate = null;
      } catch {
        // Fallback to GitHub Releases JSON API below (e.g. before latest.json exists)
        pendingNativeUpdate = null;
      }
    }

    try {
      const resp = await fetch(GITHUB_LATEST_RELEASE_URL, {
        headers: { Accept: "application/vnd.github+json" },
      });
      if (!resp.ok) return "error";
      const data = (await resp.json()) as {
        tag_name?: string;
        html_url?: string;
        draft?: boolean;
        prerelease?: boolean;
        assets?: Array<{ name?: string }>;
      };
      const latestTag = (data.tag_name || "").trim();
      const releaseUrl = (data.html_url || "").trim();
      const platform = detectClientPlatform(get().health?.runtime.platform);
      if (
        !data.draft &&
        !data.prerelease &&
        latestTag &&
        releaseUrl &&
        compareSemver(latestTag, APP_VERSION) > 0 &&
        hasReadyReleaseAsset(data.assets, platform)
      ) {
        set({
          updateInfo: {
            version: latestTag.replace(/^v/i, ""),
            url: releaseUrl,
            nativeReady: false,
          },
          updateProgress: INITIAL_UPDATE_PROGRESS,
        });
        return "available";
      }
      set({ updateInfo: null, updateProgress: INITIAL_UPDATE_PROGRESS });
      return "up_to_date";
    } catch {
      // Offline or rate-limited
      return "error";
    }
  },

  installAppUpdate: async () => {
    const cur = get().updateProgress;
    if (cur.phase === "downloading" || cur.phase === "installing") return;

    const info = get().updateInfo;
    if (pendingNativeUpdate && isTauriRuntime()) {
      let downloaded = 0;
      let total = 0;
      let stoppedEngine = false;
      set({
        updateProgress: {
          phase: "downloading",
          percent: 0,
          downloadedBytes: 0,
          totalBytes: 0,
          error: null,
        },
      });
      try {
        await pendingNativeUpdate.download((event) => {
          if (event.event === "Started") {
            total = Number(event.data.contentLength || 0);
            downloaded = 0;
            set({
              updateProgress: {
                phase: "downloading",
                percent: 0,
                downloadedBytes: 0,
                totalBytes: total,
                error: null,
              },
            });
          } else if (event.event === "Progress") {
            downloaded += Number(event.data.chunkLength || 0);
            const pct = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
            set({
              updateProgress: {
                phase: "downloading",
                percent: pct,
                downloadedBytes: downloaded,
                totalBytes: total,
                error: null,
              },
            });
          } else if (event.event === "Finished") {
            set({
              updateProgress: {
                phase: "installing",
                percent: 100,
                downloadedBytes: total || downloaded,
                totalBytes: total || downloaded,
                error: null,
              },
            });
          }
        });
        set({
          updateProgress: {
            phase: "installing",
            percent: 100,
            downloadedBytes: total || downloaded,
            totalBytes: total || downloaded,
            error: null,
          },
        });
        await get().flushPendingSave().catch(() => {});
        await stopEngineForUpdate().catch(() => {});
        stoppedEngine = true;
        await pendingNativeUpdate.install();
        set({
          updateProgress: {
            phase: "ready",
            percent: 100,
            downloadedBytes: total || downloaded,
            totalBytes: total || downloaded,
            error: null,
          },
        });
        get().showToast("Update installed! Restarting Mango Studio...", "success");
        await relaunchApp();
      } catch (err) {
        if (stoppedEngine) {
          void getEngineInfo()
            .then((info) => engineApi.configure(info))
            .catch(() => {});
        }
        const msg = err instanceof Error ? err.message : String(err);
        set({
          updateProgress: {
            phase: "error",
            percent: 0,
            downloadedBytes: 0,
            totalBytes: 0,
            error: msg,
          },
        });
        get().showToast(`Auto-update failed: ${msg}`, "error");
      }
      return;
    }

    if (info?.url) {
      if (isTauriRuntime()) {
        void openUrl(info.url).catch(() => window.open(info.url, "_blank"));
      } else {
        window.open(info.url, "_blank", "noopener,noreferrer");
      }
    }
  },

  enqueueChapters: (chapters) => {
    if (!chapters.length) return;
    set((s) => {
      const existing = new Set(s.batchQueue.items.map((it) => it.projectId));
      const added = chapters
        .filter((ch) => !existing.has(ch.id))
        .map((ch) => ({
          projectId: ch.id,
          name: ch.name,
          pageCount: ch.pageCount,
          status: "queued" as const,
          completedPages: 0,
          totalPages: ch.pageCount,
          stageMessage: "Waiting in queue...",
          exportPath: null,
          error: null,
        }));
      if (!added.length) return s;
      return {
        batchQueue: {
          ...s.batchQueue,
          items: [...s.batchQueue.items, ...added],
        },
      };
    });
  },

  removeFromBatchQueue: (projectId) => {
    set((s) => {
      const target = s.batchQueue.items.find((it) => it.projectId === projectId);
      if (target && (target.status === "translating" || target.status === "exporting")) {
        return s;
      }
      return {
        batchQueue: {
          ...s.batchQueue,
          items: s.batchQueue.items.filter((it) => it.projectId !== projectId),
        },
      };
    });
  },

  clearCompletedBatchQueue: () => {
    set((s) => ({
      batchQueue: {
        ...s.batchQueue,
        items: s.batchQueue.items.filter((it) => it.status !== "done"),
      },
    }));
  },

  clearBatchQueue: () => {
    if (get().batchQueue.running) return;
    set((s) => ({
      batchQueue: {
        ...s.batchQueue,
        items: [],
      },
    }));
  },

  moveBatchQueueItem: (projectId, delta) => {
    set((s) => {
      const items = s.batchQueue.items.slice();
      const idx = items.findIndex((it) => it.projectId === projectId);
      const targetIdx = idx + delta;
      if (idx === -1 || targetIdx < 0 || targetIdx >= items.length) return s;
      const cur = items[idx];
      const other = items[targetIdx];
      const isBusy = (st: string) => st === "translating" || st === "exporting";
      if (isBusy(cur.status) || isBusy(other.status)) return s;
      items[idx] = other;
      items[targetIdx] = cur;
      return {
        batchQueue: {
          ...s.batchQueue,
          items,
        },
      };
    });
  },

  retryFailedBatchQueue: async () => {
    if (get().batchQueue.running) return;
    set((s) => ({
      batchQueue: {
        ...s.batchQueue,
        items: s.batchQueue.items.map((it) =>
          it.status === "error" || it.status === "cancelled"
            ? {
                ...it,
                status: "queued" as const,
                error: null,
                completedPages: 0,
                stageMessage: "Queued for retry...",
              }
            : it
        ),
      },
    }));
    await get().startBatchQueue();
  },

  setBatchQueueOptions: (patch) => {
    set((s) => {
      const next = { ...s.batchQueue, ...patch };
      persistBatchPrefs({
        skipFirstPages: next.skipFirstPages,
        autoExport: next.autoExport,
        exportFormat: next.exportFormat,
      });
      return { batchQueue: next };
    });
  },

  startBatchQueue: async () => {
    const state = get();
    if (state.batchQueue.running) return;
    if (state.job.active) {
      state.showToast("Wait for the current page translation to finish first.", "info");
      return;
    }
    const runnable = state.batchQueue.items.filter(
      (it) => it.status === "queued" || it.status === "error" || it.status === "cancelled"
    );
    if (!runnable.length) {
      state.showToast("Add at least one chapter to the Batch Queue first.", "info");
      return;
    }

    const translator = await state.buildActiveTranslatorConfig();
    const meta = state.providers.find((p) => p.id === translator.provider);
    if (meta?.requiresApiKey && !translator.apiKey) {
      state.showToast(`Add your ${meta.name} API key in Settings first.`, "error");
      set({ settingsOpen: true, settingsTab: "providers" });
      return;
    }

    const patchItem = (
      projectId: string,
      patch: Partial<BatchQueueState["items"][number]>
    ) => {
      set((s) => ({
        batchQueue: {
          ...s.batchQueue,
          items: s.batchQueue.items.map((it) =>
            it.projectId === projectId ? { ...it, ...patch } : it
          ),
        },
      }));
    };

    set((s) => ({
      batchQueue: {
        ...s.batchQueue,
        running: true,
        cancelRequested: false,
        activeJobId: null,
      },
    }));

    let completedChapters = 0;
    let failedChapters = 0;

    try {
      const idsToRun = runnable.map((it) => it.projectId);
      for (const projId of idsToRun) {
        if (get().batchQueue.cancelRequested) {
          patchItem(projId, { status: "cancelled", stageMessage: "Cancelled." });
          break;
        }

        patchItem(projId, {
          status: "translating",
          completedPages: 0,
          error: null,
          stageMessage: "Loading chapter...",
        });

        try {
          let proj = await engineApi.getProject(projId);
          if (!proj.pages.length) {
            patchItem(projId, {
              status: "error",
              error: "Chapter has no pages.",
              stageMessage: "No pages found.",
            });
            failedChapters += 1;
            continue;
          }

          const skipCount = get().batchQueue.skipFirstPages;
          const anyExcluded = proj.pages.some((p) => p.excluded);
          if (skipCount > 0 && !anyExcluded) {
            const actualSkip = Math.min(skipCount, Math.max(0, proj.pages.length - 1));
            if (actualSkip > 0) {
              proj = {
                ...proj,
                pages: proj.pages.map((p, idx) =>
                  idx < actualSkip ? { ...p, excluded: true } : p
                ),
              };
              await engineApi.saveProject(proj);
            }
          }

          const targetPageIds = proj.pages.filter((p) => !p.excluded).map((p) => p.id);
          if (!targetPageIds.length) {
            patchItem(projId, {
              status: "error",
              error: "All pages are skipped.",
              stageMessage: "All pages are skipped.",
            });
            failedChapters += 1;
            continue;
          }

          patchItem(projId, {
            totalPages: targetPageIds.length,
            stageMessage: `Starting ${targetPageIds.length} page(s)...`,
          });

          const chapterTranslator = {
            ...translator,
            keepNamesInEnglish: Boolean(
              proj.keepNamesInEnglish ?? get().prefs.keepNamesInEnglish
            ),
          };
          const { jobId } = await engineApi.startTranslateJob(
            proj.id,
            targetPageIds,
            chapterTranslator,
            false
          );
          set((s) => ({
            batchQueue: { ...s.batchQueue, activeJobId: jobId },
          }));

          const jobOutcome = await new Promise<{
            status: "complete" | "cancelled" | "error";
            message: string;
          }>((resolve) => {
            const es = engineApi.subscribeJobEvents(
              jobId,
              async (ev) => {
                const type = String(ev.type || "");
                if (type === "stage") {
                  patchItem(proj.id, { stageMessage: String(ev.message || "") });
                } else if (type === "page_done") {
                  const done = Number(ev.completed || 0);
                  const tot = Number(ev.total || targetPageIds.length);
                  patchItem(proj.id, {
                    completedPages: done,
                    totalPages: tot,
                    stageMessage: ev.filename
                      ? `Finished ${String(ev.filename)} (${done}/${tot})`
                      : `Translated ${done}/${tot} page(s)`,
                  });
                  if (get().project?.id === proj.id) {
                    const refreshed = await engineApi.getProject(proj.id).catch(() => null);
                    if (refreshed && get().project?.id === proj.id) {
                      get().setProjectFromServer(refreshed, true);
                    }
                  }
                } else if (type === "page_error") {
                  const done = Number(ev.completed || 0);
                  const tot = Number(ev.total || targetPageIds.length);
                  patchItem(proj.id, {
                    completedPages: done,
                    totalPages: tot,
                    stageMessage: String(ev.message || "Page error; continuing..."),
                  });
                } else if (type === "complete") {
                  es.close();
                  resolve({
                    status: "complete",
                    message: String(ev.message || "Translated"),
                  });
                } else if (type === "cancelled") {
                  es.close();
                  resolve({ status: "cancelled", message: "Cancelled." });
                } else if (type === "error") {
                  es.close();
                  resolve({
                    status: "error",
                    message: String(ev.message || "Translation failed"),
                  });
                }
              },
              () => {
                es.close();
                resolve({ status: "error", message: "Lost connection to local engine." });
              }
            );
            activeJobEventSource = es;
          });

          activeJobEventSource = null;
          set((s) => ({
            batchQueue: { ...s.batchQueue, activeJobId: null },
          }));

          if (jobOutcome.status === "cancelled" || get().batchQueue.cancelRequested) {
            patchItem(proj.id, { status: "cancelled", stageMessage: "Cancelled." });
            void get().refreshProjects();
            break;
          }
          if (jobOutcome.status === "error") {
            patchItem(proj.id, {
              status: "error",
              error: jobOutcome.message,
              stageMessage: jobOutcome.message,
            });
            failedChapters += 1;
            void get().refreshProjects();
            continue;
          }

          if (get().project?.id === proj.id) {
            const refreshed = await engineApi.getProject(proj.id).catch(() => null);
            if (refreshed && get().project?.id === proj.id) {
              get().setProjectFromServer(refreshed, true);
            }
          }

          let exportPath: string | null = null;
          if (get().batchQueue.autoExport) {
            patchItem(proj.id, {
              status: "exporting",
              stageMessage: "Rendering & packaging export...",
            });
            const freshProj = await engineApi.getProject(proj.id);
            const savedExport = loadSavedExportPrefs();
            const exportRes = await exportProjectHeadless(freshProj, {
              format: get().batchQueue.exportFormat,
              imageFormat: savedExport.imageFormat,
              quality: savedExport.quality,
              maxWidth: savedExport.maxWidth,
              outputDir: savedExport.outputDir,
              includeComicInfo: savedExport.includeComicInfo,
              stripWidthMode: savedExport.stripWidthMode,
              stripCustomWidth: savedExport.stripCustomWidth,
              stripGapPx: savedExport.stripGapPx,
              stripAutoSliceHeight: savedExport.stripAutoSliceHeight,
              imageCacheBust: Date.now(),
              onProgress: (msg) => patchItem(proj.id, { stageMessage: msg }),
            });
            exportPath = exportRes.outputPath;
          }

          patchItem(proj.id, {
            status: "done",
            completedPages: targetPageIds.length,
            totalPages: targetPageIds.length,
            exportPath,
            stageMessage: exportPath ? "Translated & exported!" : "Ready for review!",
          });
          completedChapters += 1;
          void get().refreshProjects();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          patchItem(projId, {
            status: "error",
            error: msg,
            stageMessage: msg,
          });
          failedChapters += 1;
        }
      }
    } finally {
      const wasCancelled = get().batchQueue.cancelRequested;
      set((s) => ({
        batchQueue: {
          ...s.batchQueue,
          running: false,
          cancelRequested: false,
          activeJobId: null,
        },
      }));
      void get().refreshProjects();
      if (wasCancelled) {
        get().showToast(
          `Batch queue stopped (${completedChapters} completed).`,
          "info"
        );
      } else if (failedChapters > 0) {
        get().showToast(
          `Batch queue finished: ${completedChapters} done, ${failedChapters} failed.`,
          "error"
        );
      } else if (completedChapters > 0) {
        get().showToast(
          `Batch queue complete! ${completedChapters} chapter(s) finished.`,
          "success"
        );
      }
    }
  },

  cancelBatchQueue: async () => {
    const activeJobId = get().batchQueue.activeJobId;
    set((s) => ({
      batchQueue: { ...s.batchQueue, cancelRequested: true },
    }));
    if (activeJobId) {
      await engineApi.cancelJob(activeJobId).catch(() => {});
    }
  },

  showToast: (text, type = "info") => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const durationMs = type === "error" ? 6000 : 3800;
    set((s) => {
      const filtered = s.toasts.filter((t) => !(t.text === text && t.type === type));
      return { toasts: [...filtered, { id, type, text, durationMs }].slice(-3) };
    });
  },

  dismissToast: (id) => {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  flushPendingSave: async () => {
    if (!saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    const latest = get().project;
    if (latest) {
      await engineApi.saveProject(latest).catch(() => {});
    }
  },

  setProjectFromServer: (project, bumpCache = false, clearHistory = false) => {
    if (clearHistory) {
      lastUndoCoalesceKey = null;
    }
    set((s) => {
      const stillHasPage = project.pages.some((p) => p.id === s.activePageId);
      const nextActivePageId = stillHasPage ? s.activePageId : project.pages[0]?.id || null;
      const activePg = project.pages.find((p) => p.id === nextActivePageId);
      const stillHasRegion =
        Boolean(s.selectedRegionId) &&
        Boolean(activePg?.regions.some((r) => r.id === s.selectedRegionId && !r.deleted));
      return {
        project,
        activePageId: nextActivePageId,
        selectedRegionId: stillHasRegion ? s.selectedRegionId : null,
        imageCacheBust: bumpCache ? Date.now() : s.imageCacheBust,
        ...(clearHistory ? { past: [], future: [] } : {}),
      };
    });
  },

  applyProjectMutation: (mutator, recordUndo = true) => {
    const current = get().project;
    if (!current) return;
    const prevSnapshot = recordUndo ? cloneProject(current) : null;
    const next = cloneProject(current);
    mutator(next);

    set((s) => ({
      project: next,
      past: prevSnapshot ? [...s.past.slice(-39), prevSnapshot] : s.past,
      future: prevSnapshot ? [] : s.future,
    }));

    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const latest = get().project;
      if (latest) {
        void engineApi.saveProject(latest).catch(() => {});
      }
    }, 450);
  },

  undo: () => {
    const { past, project, future } = get();
    if (!past.length || !project) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    lastUndoCoalesceKey = null;
    const prev = past[past.length - 1];
    set({
      project: prev,
      past: past.slice(0, -1),
      future: [cloneProject(project), ...future.slice(0, 39)],
    });
    void engineApi.saveProject(prev).catch(() => {});
  },

  redo: () => {
    const { future, project, past } = get();
    if (!future.length || !project) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    lastUndoCoalesceKey = null;
    const next = future[0];
    set({
      project: next,
      future: future.slice(1),
      past: [...past.slice(-39), cloneProject(project)],
    });
    void engineApi.saveProject(next).catch(() => {});
  },

  updateRegion: (pageId, regionId, patch, recordUndo = true) => {
    const current = get().project;
    if (!current) return;
    const pageIdx = current.pages.findIndex((p) => p.id === pageId);
    if (pageIdx === -1) return;
    const page = current.pages[pageIdx];
    const regIdx = page.regions.findIndex((r) => r.id === regionId);
    if (regIdx === -1) return;

    // Shallow structural sharing: keep all untouched pages & regions by reference so React.memo skips them!
    // Coalesce rapid slider drags / arrow nudges on the same region within 450ms into 1 undo step
    // so dragging a slider doesn't clone 25 full copies of the chapter into RAM.
    const now = Date.now();
    const coalesceKey = `${pageId}:${regionId}:${Object.keys(patch).sort().join(",")}`;
    const shouldSnapshot =
      recordUndo &&
      !(lastUndoCoalesceKey === coalesceKey && now - lastUndoCoalesceAt < UNDO_COALESCE_MS);
    if (recordUndo) {
      lastUndoCoalesceKey = coalesceKey;
      lastUndoCoalesceAt = now;
    }

    const prevSnapshot = shouldSnapshot ? cloneProject(current) : null;
    const nextRegion = { ...page.regions[regIdx], ...patch };
    const nextRegions = page.regions.slice();
    nextRegions[regIdx] = nextRegion;
    const nextPage = { ...page, regions: nextRegions };
    const nextPages = current.pages.slice();
    nextPages[pageIdx] = nextPage;
    const nextProject: ProjectData = { ...current, pages: nextPages };

    set((s) => ({
      project: nextProject,
      past: prevSnapshot ? [...s.past.slice(-39), prevSnapshot] : s.past,
      future: recordUndo ? [] : s.future,
    }));

    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const latest = get().project;
      if (latest) {
        void engineApi.saveProject(latest).catch(() => {});
      }
    }, 550);
  },

  commitRegionBoxDrag: (pageId, regionId, origBox, finalBox) => {
    const current = get().project;
    if (!current) return;
    const pageIdx = current.pages.findIndex((p) => p.id === pageId);
    if (pageIdx === -1) return;
    const page = current.pages[pageIdx];
    const regIdx = page.regions.findIndex((r) => r.id === regionId);
    if (regIdx === -1) return;

    const moved =
      Math.abs(finalBox.x - origBox.x) > 0.01 ||
      Math.abs(finalBox.y - origBox.y) > 0.01 ||
      Math.abs(finalBox.w - origBox.w) > 0.01 ||
      Math.abs(finalBox.h - origBox.h) > 0.01;
    if (!moved) {
      // If an earlier rAF frame moved the box before the user dragged back to origBox,
      // snap the store back to origBox without pushing a no-op undo snapshot or saving.
      const curBox = page.regions[regIdx].box;
      const drifted =
        Math.abs(curBox.x - origBox.x) > 0.01 ||
        Math.abs(curBox.y - origBox.y) > 0.01 ||
        Math.abs(curBox.w - origBox.w) > 0.01 ||
        Math.abs(curBox.h - origBox.h) > 0.01;
      if (drifted) {
        const nextRegion = { ...page.regions[regIdx], box: { ...origBox } };
        const nextRegions = page.regions.slice();
        nextRegions[regIdx] = nextRegion;
        const nextPage = { ...page, regions: nextRegions };
        const nextPages = current.pages.slice();
        nextPages[pageIdx] = nextPage;
        set({ project: { ...current, pages: nextPages } });
      }
      return;
    }

    // Snapshot the PRE-drag box into `past` so Ctrl+Z returns the box to origBox
    const prevSnapshot = cloneProject(current);
    prevSnapshot.pages[pageIdx].regions[regIdx].box = { ...origBox };

    const nextRegion = { ...page.regions[regIdx], box: { ...finalBox } };
    const nextRegions = page.regions.slice();
    nextRegions[regIdx] = nextRegion;
    const nextPage = { ...page, regions: nextRegions };
    const nextPages = current.pages.slice();
    nextPages[pageIdx] = nextPage;
    const nextProject: ProjectData = { ...current, pages: nextPages };

    lastUndoCoalesceKey = null;
    set((s) => ({
      project: nextProject,
      past: [...s.past.slice(-39), prevSnapshot],
      future: [],
    }));

    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const latest = get().project;
      if (latest) {
        void engineApi.saveProject(latest).catch(() => {});
      }
    }, 550);
  },

  updateRegionStyle: (pageId, regionId, patch) => {
    const current = get().project;
    if (!current) return;
    const page = current.pages.find((p) => p.id === pageId);
    const reg = page?.regions.find((r) => r.id === regionId);
    if (!reg) return;
    get().updateRegion(pageId, regionId, { style: { ...reg.style, ...patch } }, true);
  },

  applyStyleToPage: (pageId, patch) => {
    get().applyProjectMutation((draft) => {
      const page = draft.pages.find((p) => p.id === pageId);
      if (!page) return;
      for (const reg of page.regions) {
        if (!reg.deleted) {
          reg.style = { ...reg.style, ...patch };
        }
      }
    }, true);
  },

  applyStyleToChapter: (patch) => {
    get().applyProjectMutation((draft) => {
      draft.defaultStyle = { ...draft.defaultStyle, ...patch };
      for (const page of draft.pages) {
        for (const reg of page.regions) {
          if (!reg.deleted) {
            reg.style = { ...reg.style, ...patch };
          }
        }
      }
    }, true);
  },

  addManualRegion: (pageId, box) => {
    const current = get().project;
    if (!current) return null;
    const page = current.pages.find((p) => p.id === pageId);
    if (!page) return null;

    const newRegion: TextRegion = {
      id: `${pageId}_m${Date.now().toString(36)}`,
      order: page.regions.filter((r) => !r.deleted).length + 1,
      box,
      englishText: "",
      burmeseText: "",
      ocrConfidence: 1.0,
      regionType: "manual",
      style: { ...DEFAULT_TEXT_STYLE, ...current.defaultStyle },
      maskFile: null,
      deleted: false,
      needsVisionFallback: false,
    };

    get().applyProjectMutation((draft) => {
      const p = draft.pages.find((pg) => pg.id === pageId);
      if (p) {
        p.regions.push(newRegion);
      }
    }, true);
    set({ selectedRegionId: newRegion.id, canvasTool: "select" });
    return newRegion;
  },

  splitRegion: (pageId, regionId, axis) => {
    const current = get().project;
    if (!current) return;
    const page = current.pages.find((p) => p.id === pageId);
    const orig = page?.regions.find((r) => r.id === regionId && !r.deleted);
    if (!page || !orig) return;

    const chosenAxis = axis || (orig.box.w >= orig.box.h * 0.9 ? "vertical" : "horizontal");
    const gap = 4;
    let firstBox: BoundingBox;
    let secondBox: BoundingBox;

    if (chosenAxis === "vertical") {
      const halfW = Math.max(24, Math.floor((orig.box.w - gap) / 2));
      // For RTL manga, right column is read #1 and left column is read #2
      if (current.readingDirection === "rtl") {
        firstBox = { x: orig.box.x + orig.box.w - halfW, y: orig.box.y, w: halfW, h: orig.box.h };
        secondBox = { x: orig.box.x, y: orig.box.y, w: halfW, h: orig.box.h };
      } else {
        firstBox = { x: orig.box.x, y: orig.box.y, w: halfW, h: orig.box.h };
        secondBox = { x: orig.box.x + orig.box.w - halfW, y: orig.box.y, w: halfW, h: orig.box.h };
      }
    } else {
      const halfH = Math.max(20, Math.floor((orig.box.h - gap) / 2));
      firstBox = { x: orig.box.x, y: orig.box.y, w: orig.box.w, h: halfH };
      secondBox = { x: orig.box.x, y: orig.box.y + orig.box.h - halfH, w: orig.box.w, h: halfH };
    }

    const splitText = (txt: string): [string, string] => {
      const trimmed = txt.trim();
      if (!trimmed) return ["", ""];
      const lines = trimmed.split(/\r?\n/).filter(Boolean);
      if (lines.length >= 2) {
        const mid = Math.ceil(lines.length / 2);
        return [lines.slice(0, mid).join("\n"), lines.slice(mid).join("\n")];
      }
      const mid = Math.floor(trimmed.length / 2);
      const breakIdx = trimmed.indexOf(" ", mid);
      if (breakIdx > 0 && breakIdx < trimmed.length - 2) {
        return [trimmed.slice(0, breakIdx).trim(), trimmed.slice(breakIdx + 1).trim()];
      }
      return [trimmed, ""];
    };

    const [eng1, eng2] = splitText(orig.englishText);
    const [bur1, bur2] = splitText(orig.burmeseText);
    const newId = `${pageId}_s${Date.now().toString(36)}`;

    get().applyProjectMutation((draft) => {
      const p = draft.pages.find((pg) => pg.id === pageId);
      if (!p) return;
      const idx = p.regions.findIndex((r) => r.id === regionId);
      if (idx === -1) return;
      const target = p.regions[idx];
      const wasCleaned = Boolean(target.cleanedBox);
      target.box = firstBox;
      target.cleanedBox = wasCleaned ? { ...firstBox } : null;
      target.maskFile = null;
      target.englishText = eng1;
      target.burmeseText = bur1;

      const sibling: TextRegion = {
        ...JSON.parse(JSON.stringify(target)),
        id: newId,
        box: secondBox,
        cleanedBox: wasCleaned ? { ...secondBox } : null,
        maskFile: null,
        englishText: eng2,
        burmeseText: bur2,
      };
      p.regions.splice(idx + 1, 0, sibling);
      p.regions.forEach((r, i) => {
        r.order = i + 1;
      });
    }, true);

    set({ selectedRegionId: regionId });
    get().showToast("Split box into 2 regions (Ctrl+Z to undo).", "info");
  },

  mergeRegions: (pageId, primaryId, secondaryId) => {
    if (primaryId === secondaryId) return;
    const current = get().project;
    if (!current) return;
    const page = current.pages.find((p) => p.id === pageId);
    const r1 = page?.regions.find((r) => r.id === primaryId && !r.deleted);
    const r2 = page?.regions.find((r) => r.id === secondaryId && !r.deleted);
    if (!page || !r1 || !r2) return;

    const minX = Math.min(r1.box.x, r2.box.x);
    const minY = Math.min(r1.box.y, r2.box.y);
    const maxX = Math.max(r1.box.x + r1.box.w, r2.box.x + r2.box.w);
    const maxY = Math.max(r1.box.y + r1.box.h, r2.box.y + r2.box.h);
    const unionBox: BoundingBox = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };

    const joinText = (a: string, b: string, sep: string) =>
      [a.trim(), b.trim()].filter(Boolean).join(sep);

    get().applyProjectMutation((draft) => {
      const p = draft.pages.find((pg) => pg.id === pageId);
      if (!p) return;
      const first = p.regions.find((r) => r.id === primaryId);
      const second = p.regions.find((r) => r.id === secondaryId);
      if (!first || !second) return;
      first.box = unionBox;
      const cleanedBoxes = [first.cleanedBox, second.cleanedBox].filter(
        (b): b is BoundingBox => Boolean(b)
      );
      if (cleanedBoxes.length > 0) {
        const cMinX = Math.min(...cleanedBoxes.map((b) => b.x));
        const cMinY = Math.min(...cleanedBoxes.map((b) => b.y));
        const cMaxX = Math.max(...cleanedBoxes.map((b) => b.x + b.w));
        const cMaxY = Math.max(...cleanedBoxes.map((b) => b.y + b.h));
        first.cleanedBox = { x: cMinX, y: cMinY, w: cMaxX - cMinX, h: cMaxY - cMinY };
      } else {
        first.cleanedBox = null;
      }
      first.maskFile = null;
      first.englishText = joinText(first.englishText, second.englishText, " ");
      first.burmeseText = joinText(first.burmeseText, second.burmeseText, " ");
      second.deleted = true;
    }, true);

    set({ selectedRegionId: primaryId });
    get().showToast("Merged 2 boxes into one (Ctrl+Z to undo).", "success");
  },

  deleteRegionWithRestore: async (pageId, regionId) => {
    const proj = get().project;
    if (!proj) return;
    const page = proj.pages.find((p) => p.id === pageId);
    const reg = page?.regions.find((r) => r.id === regionId);
    if (!reg) return;

    // If the page has a cleaned layer, flush pending edits first so backend doesn't overwrite them
    if (page?.cleanedFile) {
      try {
        await get().flushPendingSave();
        const latestBeforeDelete = get().project;
        if (!latestBeforeDelete || latestBeforeDelete.id !== proj.id) return;
        const prevSnapshot = cloneProject(latestBeforeDelete);
        const updated = await engineApi.restoreRegion(proj.id, pageId, regionId);
        if (get().project?.id !== proj.id) return;
        lastUndoCoalesceKey = null;
        set((s) => ({
          project: updated,
          selectedRegionId: null,
          imageCacheBust: Date.now(),
          past: [...s.past.slice(-39), prevSnapshot],
          future: [],
        }));
        get().showToast("Removed text box and restored original artwork.", "info");
        return;
      } catch {
        // Fallback to local soft-delete
      }
    }

    get().applyProjectMutation((draft) => {
      const p = draft.pages.find((pg) => pg.id === pageId);
      const r = p?.regions.find((item) => item.id === regionId);
      if (r) r.deleted = true;
    }, true);
    set({ selectedRegionId: null });
  },

  togglePageExcluded: (pageId) => {
    const current = get().project;
    if (!current) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const idx = current.pages.findIndex((p) => p.id === pageId);
    if (idx === -1) return;
    const target = current.pages[idx];
    const nextPages = current.pages.slice();
    nextPages[idx] = { ...target, excluded: !target.excluded };
    const nextProject = { ...current, pages: nextPages };
    set({ project: nextProject });
    void engineApi.saveProject(nextProject).catch(() => {});
  },

  setReadingDirection: (readingDirection) => {
    get().applyProjectMutation((draft) => {
      draft.readingDirection = readingDirection;
    }, false);
  },

  setTone: (tone) => {
    get().applyProjectMutation((draft) => {
      draft.tone = tone;
    }, false);
  },

  setKeepNamesInEnglish: (keepNamesInEnglish) => {
    const nextPrefs = { ...get().prefs, keepNamesInEnglish };
    persistPrefs(nextPrefs);
    set({ prefs: nextPrefs });
    if (get().project) {
      get().applyProjectMutation((draft) => {
        draft.keepNamesInEnglish = keepNamesInEnglish;
      }, false);
    }
  },

  setDefaultFitMode: (defaultFitMode) => {
    get().updatePrefs({ defaultFitMode });
    if (get().project) {
      get().applyProjectMutation((draft) => {
        draft.defaultStyle = { ...draft.defaultStyle, fitMode: defaultFitMode };
      }, false);
    }
  },

  setDefaultLanguages: (defaultSourceLanguage, defaultTargetLanguage) => {
    get().updatePrefs({ defaultSourceLanguage, defaultTargetLanguage });
  },

  setProjectLanguages: (sourceLanguage, targetLanguage) => {
    get().updatePrefs({
      defaultSourceLanguage: sourceLanguage,
      defaultTargetLanguage: targetLanguage,
    });
    if (!get().project) return;
    get().applyProjectMutation((draft) => {
      const prevTgt = getLanguageMeta(draft.targetLanguage ?? "my", "my");
      const nextTgt = getLanguageMeta(targetLanguage, "my");
      draft.sourceLanguage = sourceLanguage;
      draft.targetLanguage = targetLanguage;
      if (draft.defaultStyle.fontFamily === prevTgt.defaultFont) {
        draft.defaultStyle = {
          ...draft.defaultStyle,
          fontFamily: nextTgt.defaultFont,
          lineHeight: nextTgt.defaultLineHeight,
        };
      }
      // Also update empty/default-font regions when switching target language before translating
      if (prevTgt.code !== nextTgt.code) {
        for (const pg of draft.pages) {
          for (const reg of pg.regions) {
            if (
              !reg.deleted &&
              !reg.burmeseText.trim() &&
              reg.style.fontFamily === prevTgt.defaultFont
            ) {
              reg.style = {
                ...reg.style,
                fontFamily: nextTgt.defaultFont,
                lineHeight: nextTgt.defaultLineHeight,
              };
            }
          }
        }
      }
    }, false);
  },

  swapProjectLanguages: () => {
    const proj = get().project;
    if (!proj) return;
    const src = proj.sourceLanguage ?? "en";
    const tgt = proj.targetLanguage ?? "my";
    get().setProjectLanguages(tgt, src);
  },

  setSeriesGlossaryId: (seriesGlossaryId) => {
    get().applyProjectMutation((draft) => {
      draft.seriesGlossaryId = seriesGlossaryId;
    }, false);
  },

  setGlossary: (glossary) => {
    get().applyProjectMutation((draft) => {
      draft.glossary = glossary;
    }, true);
  },

  refreshSeriesGlossaries: async () => {
    try {
      const { series } = await engineApi.listSeriesGlossaries();
      set({ seriesGlossaries: series });
    } catch {
      // ignore transient errors
    }
  },

  createSeriesGlossary: async (name, entries = [], keepNamesInEnglish = false) => {
    const created = await engineApi.createSeriesGlossary({
      name,
      entries,
      keepNamesInEnglish,
    });
    set((s) => ({ seriesGlossaries: [created, ...s.seriesGlossaries] }));
    return created;
  },

  saveSeriesGlossary: async (series) => {
    // Update store optimistically for zero-lag typing and debounce backend PUT
    set((s) => ({
      seriesGlossaries: s.seriesGlossaries.map((item) => (item.id === series.id ? series : item)),
    }));
    const prev = seriesSaveTimers.get(series.id);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      seriesSaveTimers.delete(series.id);
      void engineApi.updateSeriesGlossary(series).catch(() => {});
    }, 250);
    seriesSaveTimers.set(series.id, t);
    return series;
  },

  deleteSeriesGlossary: async (seriesId) => {
    const pending = seriesSaveTimers.get(seriesId);
    if (pending) {
      clearTimeout(pending);
      seriesSaveTimers.delete(seriesId);
    }
    await engineApi.deleteSeriesGlossary(seriesId);
    set((s) => ({
      seriesGlossaries: s.seriesGlossaries.filter((item) => item.id !== seriesId),
    }));
    if (get().project?.seriesGlossaryId === seriesId) {
      get().setSeriesGlossaryId(null);
    }
  },

  replaceTextInProject: (find, replaceWith, opts) => {
    const needle = find;
    if (!needle) return { count: 0, pageCount: 0 };
    const current = get().project;
    const activePageId = get().activePageId;
    if (!current) return { count: 0, pageCount: 0 };

    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, opts.caseSensitive ? "g" : "gi");

    let count = 0;
    const touchedPages = new Set<string>();

    // First dry-check if anything matches so we don't pollute Undo stack on 0 matches
    for (const pg of current.pages) {
      if (opts.scope === "page" && pg.id !== activePageId) continue;
      for (const r of pg.regions) {
        if (r.deleted) continue;
        const val = opts.field === "burmese" ? r.burmeseText : r.englishText;
        const m = val.match(regex);
        if (m && m.length > 0) {
          count += m.length;
          touchedPages.add(pg.id);
        }
      }
    }
    if (count === 0) return { count: 0, pageCount: 0 };

    get().applyProjectMutation((draft) => {
      for (const pg of draft.pages) {
        if (opts.scope === "page" && pg.id !== activePageId) continue;
        for (const r of pg.regions) {
          if (r.deleted) continue;
          if (opts.field === "burmese") {
            r.burmeseText = r.burmeseText.replace(regex, () => replaceWith);
          } else {
            r.englishText = r.englishText.replace(regex, () => replaceWith);
          }
        }
      }
    }, true);

    return { count, pageCount: touchedPages.size };
  },

  updatePrefs: (patch) => {
    const next = { ...get().prefs, ...patch };
    persistPrefs(next);
    set({ prefs: next });
  },

  setProvider: (provider) => {
    const next = { ...get().prefs, provider };
    persistPrefs(next);
    set({ prefs: next });
  },

  setModelForProvider: (provider, model) => {
    const cur = get().prefs;
    const next: SavedProviderPrefs = {
      ...cur,
      modelsByProvider: { ...cur.modelsByProvider, [provider]: model },
    };
    persistPrefs(next);
    set({ prefs: next });
  },

  setEffortForProvider: (provider, effort) => {
    const cur = get().prefs;
    const next: SavedProviderPrefs = {
      ...cur,
      effortByProvider: { ...cur.effortByProvider, [provider]: effort },
    };
    persistPrefs(next);
    set({ prefs: next });
  },

  setBaseUrlForProvider: (provider, baseUrl) => {
    const cur = get().prefs;
    const next: SavedProviderPrefs = {
      ...cur,
      baseUrlsByProvider: { ...cur.baseUrlsByProvider, [provider]: baseUrl },
    };
    persistPrefs(next);
    set({ prefs: next });
  },

  setCliPathForProvider: (provider, cliPath) => {
    const cur = get().prefs;
    const next: SavedProviderPrefs = {
      ...cur,
      cliPathsByProvider: { ...cur.cliPathsByProvider, [provider]: cliPath },
    };
    persistPrefs(next);
    set({ prefs: next });
  },

  setDiscoveredModels: (provider, models) => {
    set((s) => ({
      discoveredModels: { ...s.discoveredModels, [provider]: models },
    }));
  },

  buildActiveTranslatorConfig: async () => {
    const { prefs } = get();
    const provider = prefs.provider;
    const apiKey = provider.startsWith("cli_") ? "" : await getApiKey(provider);
    const visionApiKey =
      prefs.visionProvider && !prefs.visionProvider.startsWith("cli_")
        ? await getApiKey(prefs.visionProvider)
        : apiKey;
    return {
      provider,
      apiKey,
      baseUrl: prefs.baseUrlsByProvider[provider] || "",
      model: prefs.modelsByProvider[provider] || "",
      reasoningEffort: prefs.effortByProvider[provider] || "medium",
      cliPath: prefs.cliPathsByProvider[provider] || "",
      visionFallback: prefs.visionFallback,
      visionProvider: prefs.visionProvider,
      visionModel: prefs.visionModel,
      visionApiKey,
      batchPages: prefs.batchPages,
      parallelPages: prefs.parallelPages ?? 1,
      pageContextMode: prefs.pageContextMode || "auto",
      forceCpu: prefs.forceCpu,
      detectionScope: prefs.detectionScope || "bubbles_and_margins",
      keepNamesInEnglish: Boolean(get().project?.keepNamesInEnglish ?? prefs.keepNamesInEnglish),
      maxRetries: prefs.maxRetries ?? 4,
      requestDelaySec: prefs.requestDelaySec ?? 0,
    };
  },

  startTranslation: async (pageIds, retranslateOnly = false) => {
    if (get().batchQueue.running) {
      get().showToast("Batch Queue is running. Stop it before starting a single-page job.", "info");
      return;
    }
    if (get().job.active) return;
    const project = get().project;
    if (!project || !pageIds.length) return;

    set({
      job: {
        active: true,
        jobId: null,
        message: "Preparing translation...",
        stage: "init",
        completed: 0,
        total: pageIds.length,
        error: null,
      },
    });

    try {
      // Flush any unsaved local edits before starting backend pipeline
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      await engineApi.saveProject(project);
      const translator = await get().buildActiveTranslatorConfig();

      if (get().project?.id !== project.id) {
        set({
          job: {
            active: false,
            jobId: null,
            message: "",
            stage: "",
            completed: 0,
            total: 0,
            error: null,
          },
        });
        return;
      }

      const meta = get().providers.find((p) => p.id === translator.provider);
      if (meta?.requiresApiKey && !translator.apiKey) {
        set({
          job: {
            active: false,
            jobId: null,
            message: "",
            stage: "",
            completed: 0,
            total: 0,
            error: null,
          },
          settingsOpen: true,
          settingsTab: "providers",
        });
        get().showToast(`Add your ${meta.name} API key in Settings first.`, "error");
        return;
      }

      set((s) => ({
        job: { ...s.job, message: "Starting translation pipeline..." },
      }));

      const { jobId } = await engineApi.startTranslateJob(
        project.id,
        pageIds,
        translator,
        retranslateOnly
      );
      set((s) => ({ job: { ...s.job, jobId } }));

      if (activeJobEventSource) {
        activeJobEventSource.close();
        activeJobEventSource = null;
      }

      const es = engineApi.subscribeJobEvents(
        jobId,
        async (ev) => {
          const type = String(ev.type || "");
          if (type === "stage") {
            set((s) => ({
              job: {
                ...s.job,
                stage: String(ev.stage || ""),
                message: String(ev.message || ""),
              },
            }));
          } else if (type === "page_done") {
            if (get().project?.id === project.id) {
              const refreshed = await engineApi.getProject(project.id).catch(() => null);
              if (refreshed && get().project?.id === project.id) {
                get().setProjectFromServer(refreshed, true);
              }
            }
            set((s) => ({
              job: {
                ...s.job,
                completed: Number(ev.completed || s.job.completed + 1),
                total: Number(ev.total || s.job.total),
                message: ev.filename
                  ? `Finished ${String(ev.filename)} (${Number(ev.completed || s.job.completed + 1)}/${Number(ev.total || s.job.total)})`
                  : s.job.message,
              },
            }));
          } else if (type === "page_error") {
            if (get().project?.id === project.id) {
              const refreshed = await engineApi.getProject(project.id).catch(() => null);
              if (refreshed && get().project?.id === project.id) {
                get().setProjectFromServer(refreshed, true);
              }
            }
            set((s) => ({
              job: {
                ...s.job,
                completed: Number(ev.completed || s.job.completed + 1),
                total: Number(ev.total || s.job.total),
                message: String(ev.message || "Page failed; continuing..."),
              },
            }));
            get().showToast(String(ev.message || "A page failed to translate."), "error");
          } else if (type === "complete") {
            es.close();
            if (activeJobEventSource === es) activeJobEventSource = null;
            if (get().project?.id === project.id) {
              const refreshed = await engineApi.getProject(project.id).catch(() => null);
              if (refreshed && get().project?.id === project.id) {
                get().setProjectFromServer(refreshed, true);
              }
            }
            set({
              job: {
                active: false,
                jobId: null,
                message: String(ev.message || "Translation complete."),
                stage: "done",
                completed: pageIds.length,
                total: pageIds.length,
                error: null,
              },
            });
            get().showToast(String(ev.message || "Translation complete!"), "success");
          } else if (type === "cancelled") {
            es.close();
            if (activeJobEventSource === es) activeJobEventSource = null;
            if (get().project?.id === project.id) {
              const refreshed = await engineApi.getProject(project.id).catch(() => null);
              if (refreshed && get().project?.id === project.id) {
                get().setProjectFromServer(refreshed, true);
              }
            }
            set((s) => ({
              job: { ...s.job, active: false, jobId: null, message: "Cancelled." },
            }));
            get().showToast("Translation cancelled.", "info");
          } else if (type === "error") {
            es.close();
            if (activeJobEventSource === es) activeJobEventSource = null;
            const errText = String(ev.message || "Translation failed.");
            set((s) => ({
              job: { ...s.job, active: false, jobId: null, error: errText, message: errText },
            }));
            get().showToast(errText, "error");
            if (get().project?.id === project.id) {
              const refreshed = await engineApi.getProject(project.id).catch(() => null);
              if (refreshed && get().project?.id === project.id) {
                get().setProjectFromServer(refreshed, true);
              }
            }
          }
        },
        () => {
          es.close();
          if (activeJobEventSource === es) activeJobEventSource = null;
          if (get().job.jobId === jobId && get().job.active) {
            set((s) => ({
              job: {
                ...s.job,
                active: false,
                jobId: null,
                error: "Connection to engine lost.",
                message: "Connection to engine lost.",
              },
            }));
            get().showToast("Connection to engine lost.", "error");
          }
        }
      );
      activeJobEventSource = es;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({
        job: {
          active: false,
          jobId: null,
          message: msg,
          stage: "error",
          completed: 0,
          total: pageIds.length,
          error: msg,
        },
      });
      get().showToast(msg, "error");
    }
  },

  cancelTranslation: async () => {
    const jobId = get().job.jobId;
    if (jobId) {
      await engineApi.cancelJob(jobId).catch(() => {});
    }
  },
}));
