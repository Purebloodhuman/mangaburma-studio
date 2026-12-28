export type ReadingDirection = "rtl" | "ltr";
export type TranslationTone = "colloquial" | "formal" | "action";
export type LanguageCode = "en" | "my" | "ja" | "zh-Hans" | "zh-Hant";
export type PageStatus = "pending" | "processing" | "review" | "done" | "error";
export type RegionType = "bubble" | "narration" | "floating" | "manual";
export type AutoFitMode = "compact" | "balanced" | "large" | "max";
export type DetectionScope = "bubbles_only" | "bubbles_and_margins" | "all_including_sfx";
export type ReasoningEffort = "default" | "off" | "low" | "medium" | "high" | "xhigh" | "max";
export type VisionFallbackMode = "off" | "auto" | "always";
export type PageContextMode = "auto" | "always" | "off";
export type CompareMode = "translated" | "original" | "cleaned" | "split";
export type CanvasTool = "select" | "draw_box" | "clean_brush";
export type CleanupShape = "brush" | "rect";
export type CleanupMode = "white" | "sample" | "inpaint" | "restore";

export type ProviderId =
  | "gemini"
  | "openai"
  | "claude"
  | "openrouter"
  | "custom"
  | "cli_codex"
  | "cli_claude"
  | "cli_agy";

export interface BoundingBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextStyle {
  fontFamily: string;
  fontSize: number;
  autoFit: boolean;
  fitMode?: AutoFitMode;
  lineHeight: number;
  align: "left" | "center" | "right";
  color: string;
  strokeColor: string;
  strokeWidth: number;
  bold: boolean;
  italic: boolean;
  padding: number;
  rotation?: number;
  bgOverride: string | null;
}

export interface TextRegion {
  id: string;
  order: number;
  box: BoundingBox;
  cleanedBox?: BoundingBox | null;
  englishText: string;
  burmeseText: string;
  ocrConfidence: number;
  regionType: RegionType;
  style: TextStyle;
  maskFile: string | null;
  deleted: boolean;
  needsVisionFallback: boolean;
}

export interface PageRecord {
  id: string;
  index: number;
  filename: string;
  width: number;
  height: number;
  originalFile: string;
  cleanedFile: string | null;
  status: PageStatus;
  excluded?: boolean;
  error: string | null;
  regions: TextRegion[];
}

export interface GlossaryEntry {
  source: string;
  target: string;
  note: string;
}

export interface SeriesGlossary {
  id: string;
  name: string;
  keepNamesInEnglish: boolean;
  entries: GlossaryEntry[];
  updatedAt: string;
}

export interface ProjectData {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  readingDirection: ReadingDirection;
  tone: TranslationTone;
  sourceLanguage?: LanguageCode;
  targetLanguage?: LanguageCode;
  keepNamesInEnglish?: boolean;
  seriesGlossaryId?: string | null;
  glossary: GlossaryEntry[];
  defaultStyle: TextStyle;
  pages: PageRecord[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  pageCount: number;
  translatedCount: number;
  coverPageId: string | null;
  coverFile: string | null;
  sourceLanguage?: LanguageCode;
  targetLanguage?: LanguageCode;
}

export interface TranslatorConfig {
  provider: ProviderId;
  apiKey: string;
  baseUrl: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  cliPath: string;
  visionFallback: VisionFallbackMode;
  visionProvider: ProviderId | null;
  visionModel: string;
  visionApiKey: string;
  batchPages: number;
  parallelPages?: number;
  pageContextMode?: PageContextMode;
  forceCpu: boolean;
  detectionScope: DetectionScope;
  sourceLanguage?: LanguageCode;
  targetLanguage?: LanguageCode;
  keepNamesInEnglish: boolean;
  maxRetries: number;
  requestDelaySec: number;
}

export interface ProviderMeta {
  id: ProviderId;
  name: string;
  kind: "cloud" | "cli";
  cliCommand?: string;
  requiresApiKey: boolean;
  supportsVision: boolean;
  supportsReasoning: boolean;
  reasoningLevels: ReasoningEffort[];
  defaultModel: string;
  presetModels: string[];
}

export interface LocalCliStatus {
  command: string;
  installed: boolean;
  path: string;
}

export interface ModelStatus {
  id: string;
  name: string;
  description: string;
  sizeMb: number;
  installed: boolean;
  builtin: boolean;
  fileBytes: number;
  path: string;
  downloadStatus: "idle" | "downloading" | "verifying" | "done" | "error" | "cancelled";
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
}

export interface RuntimeInfo {
  onnxruntimeVersion: string;
  platform: string;
  availableProviders: string[];
  selectedProviders: string[];
  activeProvider: string;
  activeLabel: string;
}

export interface EngineHealth {
  ok: boolean;
  dataDir: string;
  exportsDir: string;
  runtime: RuntimeInfo;
  models: ModelStatus[];
  localClis: Record<string, LocalCliStatus>;
}

export interface EngineInfo {
  baseUrl: string;
  token: string;
  dataDir: string;
  platform: string;
  ready: boolean;
}

export type ExportFormat =
  | "images_folder"
  | "images_zip"
  | "cbz"
  | "pdf"
  | "epub"
  | "vertical_strip";

export interface ExportConfig {
  format: ExportFormat;
  imageFormat: "png" | "jpg" | "webp";
  quality: number;
  outputDir: string | null;
  outputFilename: string | null;
  maxWidth: number | null;
  includeComicInfo: boolean;
  title: string | null;
  readingDirection: ReadingDirection;
  targetLanguage?: LanguageCode;
  stripWidthMode: "widest" | "narrowest" | "custom";
  stripCustomWidth: number;
  stripGapPx: number;
  stripGapColor: string;
  stripAutoSliceHeight: number;
}

export interface ExportResult {
  format: ExportFormat;
  outputPath: string;
  files: string[];
  pageCount: number;
  sliceCount?: number;
  totalBytes: number;
}

export const MYANMAR_FONTS = [
  { id: "Noto Sans Myanmar", label: "Noto Sans Myanmar (Clean Manga Default)" },
  { id: "Padauk", label: "Padauk (SIL Compact Bubble)" },
  { id: "Noto Serif Myanmar", label: "Noto Serif Myanmar (Narration / Classic)" },
  { id: "Pyidaungsu", label: "Pyidaungsu (System Standard)" },
] as const;

export const REASONING_LABELS: Record<ReasoningEffort, { label: string; hint: string }> = {
  default: { label: "Default", hint: "Provider default" },
  off: { label: "Fastest", hint: "No thinking / lowest latency" },
  low: { label: "Fast (Low)", hint: "Quick chapter batching" },
  medium: { label: "Balanced", hint: "Recommended for manga" },
  high: { label: "Deep (High)", hint: "Nuanced dialogue & idioms" },
  xhigh: { label: "XHigh", hint: "Extra deep reasoning" },
  max: { label: "Max", hint: "Maximum reasoning depth" },
};

export const AUTO_FIT_MODES: ReadonlyArray<{
  id: AutoFitMode;
  label: string;
  hint: string;
}> = [
  {
    id: "compact",
    label: "Compact",
    hint: "Extra margin with tighter uniform page sizing",
  },
  {
    id: "balanced",
    label: "Default",
    hint: "Balanced manga look, consistent across neighboring bubbles",
  },
  {
    id: "large",
    label: "Large",
    hint: "Noticeably bigger per box for easier reading",
  },
  {
    id: "max",
    label: "Max Fill",
    hint: "Largest font size that fits each box independently",
  },
];

export const DEFAULT_TEXT_STYLE: TextStyle = {
  fontFamily: "Noto Sans Myanmar",
  fontSize: 18,
  autoFit: true,
  fitMode: "balanced",
  lineHeight: 1.5,
  align: "center",
  color: "#111111",
  strokeColor: "#FFFFFF",
  strokeWidth: 0,
  bold: false,
  italic: false,
  padding: 8,
  rotation: 0,
  bgOverride: null,
};

export type BatchQueueItemStatus =
  | "queued"
  | "translating"
  | "exporting"
  | "done"
  | "error"
  | "cancelled";

export interface BatchQueueItem {
  projectId: string;
  name: string;
  pageCount: number;
  status: BatchQueueItemStatus;
  completedPages: number;
  totalPages: number;
  stageMessage: string;
  exportPath?: string | null;
  error?: string | null;
}

export interface BatchQueueState {
  items: BatchQueueItem[];
  running: boolean;
  cancelRequested: boolean;
  activeJobId: string | null;
  skipFirstPages: number;
  autoExport: boolean;
  exportFormat: ExportFormat;
}

export interface AppUpdateProgress {
  phase: "idle" | "downloading" | "installing" | "ready" | "error";
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
}
