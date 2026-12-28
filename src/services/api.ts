import type {
  AutoFitMode,
  BoundingBox,
  EngineHealth,
  EngineInfo,
  ExportConfig,
  ExportResult,
  GlossaryEntry,
  LanguageCode,
  LocalCliStatus,
  ModelStatus,
  PageRecord,
  ProjectData,
  ProjectSummary,
  ProviderMeta,
  SeriesGlossary,
  TextRegion,
  TranslatorConfig,
} from "@/types";

class EngineClient {
  private baseUrl = "http://127.0.0.1:8765";
  private token = "";

  configure(info: EngineInfo) {
    this.baseUrl = info.baseUrl.replace(/\/+$/, "");
    this.token = info.token || "";
  }

  getBaseUrl() {
    return this.baseUrl;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = { ...(extra || {}) };
    if (this.token) {
      h["X-Local-Token"] = this.token;
    }
    return h;
  }

  fileUrl(projectId: string, relPath: string, cacheBust?: number, maxDim?: number): string {
    const params = new URLSearchParams();
    if (this.token) params.set("token", this.token);
    if (cacheBust) params.set("v", String(cacheBust));
    if (maxDim && maxDim > 0) params.set("max_dim", String(maxDim));
    const qs = params.toString();
    return `${this.baseUrl}/api/projects/${encodeURIComponent(projectId)}/files/${relPath}${qs ? `?${qs}` : ""}`;
  }

  thumbUrl(projectId: string, pageId: string, width = 280): string {
    const params = new URLSearchParams();
    if (this.token) params.set("token", this.token);
    if (width !== 280) params.set("width", String(width));
    const qs = params.toString();
    return `${this.baseUrl}/api/projects/${encodeURIComponent(projectId)}/thumbs/${encodeURIComponent(pageId)}${qs ? `?${qs}` : ""}`;
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const resp = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: this.headers(init?.headers as Record<string, string> | undefined),
    });
    if (!resp.ok) {
      let detail = `HTTP ${resp.status}`;
      try {
        const body = await resp.json();
        detail = body.detail || body.message || detail;
      } catch {
        detail = (await resp.text()) || detail;
      }
      throw new Error(detail);
    }
    return resp.json() as Promise<T>;
  }

  health() {
    return this.request<EngineHealth>("/api/health");
  }

  getProviders() {
    return this.request<{ providers: ProviderMeta[]; localClis: Record<string, LocalCliStatus> }>(
      "/api/providers"
    );
  }

  listSeriesGlossaries() {
    return this.request<{ series: SeriesGlossary[] }>("/api/glossaries");
  }

  createSeriesGlossary(payload: {
    name: string;
    keepNamesInEnglish?: boolean;
    entries?: GlossaryEntry[];
  }) {
    return this.request<SeriesGlossary>("/api/glossaries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }

  updateSeriesGlossary(series: SeriesGlossary) {
    return this.request<SeriesGlossary>(`/api/glossaries/${series.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(series),
    });
  }

  deleteSeriesGlossary(seriesId: string) {
    return this.request<{ deleted: boolean }>(`/api/glossaries/${seriesId}`, {
      method: "DELETE",
    });
  }

  testProvider(translator: TranslatorConfig) {
    return this.request<{ ok: boolean; message: string; binary?: string }>("/api/providers/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ translator }),
    });
  }

  discoverModels(translator: TranslatorConfig) {
    return this.request<{ ok: boolean; models: string[]; error?: string }>("/api/providers/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ translator }),
    });
  }

  getModels() {
    return this.request<{ models: ModelStatus[] }>("/api/models");
  }

  downloadModel(modelId: string) {
    return this.request<{ id: string; status: string }>(`/api/models/${modelId}/download`, {
      method: "POST",
    });
  }

  cancelModelDownload(modelId: string) {
    return this.request<{ cancelled: boolean }>(`/api/models/${modelId}/cancel`, {
      method: "POST",
    });
  }

  deleteModel(modelId: string) {
    return this.request<{ deleted: boolean }>(`/api/models/${modelId}`, {
      method: "DELETE",
    });
  }

  listProjects() {
    return this.request<{ projects: ProjectSummary[] }>("/api/projects");
  }

  createProject(
    name: string,
    readingDirection: "rtl" | "ltr" = "rtl",
    defaultFitMode: AutoFitMode = "balanced",
    sourceLanguage: LanguageCode = "en",
    targetLanguage: LanguageCode = "my"
  ) {
    return this.request<ProjectData>("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        readingDirection,
        defaultFitMode,
        sourceLanguage,
        targetLanguage,
      }),
    });
  }

  getProject(projectId: string) {
    return this.request<ProjectData>(`/api/projects/${projectId}`);
  }

  saveProject(project: ProjectData) {
    return this.request<ProjectData>(`/api/projects/${project.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(project),
    });
  }

  deleteProject(projectId: string) {
    return this.request<{ deleted: boolean }>(`/api/projects/${projectId}`, {
      method: "DELETE",
    });
  }

  uploadPages(projectId: string, files: File[]) {
    const fd = new FormData();
    for (const f of files) {
      fd.append("files", f, f.name);
    }
    return this.request<ProjectData>(`/api/projects/${projectId}/pages/upload`, {
      method: "POST",
      body: fd,
    });
  }

  importLocalPaths(projectId: string, paths: string[]) {
    return this.request<ProjectData>(`/api/projects/${projectId}/pages/import-paths`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paths }),
    });
  }

  deletePage(projectId: string, pageId: string) {
    return this.request<ProjectData>(`/api/projects/${projectId}/pages/${pageId}`, {
      method: "DELETE",
    });
  }

  reorderPages(projectId: string, pageIds: string[]) {
    return this.request<ProjectData>(`/api/projects/${projectId}/pages/reorder`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pageIds }),
    });
  }

  restoreRegion(projectId: string, pageId: string, regionId: string) {
    return this.request<ProjectData>(
      `/api/projects/${projectId}/pages/${pageId}/restore-region/${regionId}`,
      { method: "POST" }
    );
  }

  cleanManualRegion(
    projectId: string,
    pageId: string,
    box: BoundingBox,
    mode: "auto" | "fill" | "lama" = "auto",
    regionId?: string,
    restorePrevious = true
  ) {
    return this.request<{
      page: PageRecord;
      canUndoClean: boolean;
      undoDepth: number;
      canRedoClean: boolean;
      redoDepth: number;
    }>(`/api/projects/${projectId}/pages/${pageId}/clean-region`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ box, mode, regionId, restorePrevious }),
    });
  }

  restoreRegionArt(projectId: string, pageId: string, regionId: string) {
    return this.request<{
      page: PageRecord;
      canUndoClean: boolean;
      undoDepth: number;
      canRedoClean: boolean;
      redoDepth: number;
    }>(`/api/projects/${projectId}/pages/${pageId}/restore-region-art/${regionId}`, {
      method: "POST",
    });
  }

  manualCleanup(
    projectId: string,
    pageId: string,
    payload: {
      shape: "brush" | "rect";
      mode: "white" | "sample" | "inpaint" | "restore";
      points?: Array<{ x: number; y: number }>;
      radius?: number;
      box?: BoundingBox;
    }
  ) {
    return this.request<{
      page: PageRecord;
      canUndoClean: boolean;
      undoDepth: number;
      canRedoClean: boolean;
      redoDepth: number;
    }>(`/api/projects/${projectId}/pages/${pageId}/manual-cleanup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }

  undoManualCleanup(projectId: string, pageId: string) {
    return this.request<{
      page: PageRecord;
      canUndoClean: boolean;
      undoDepth: number;
      canRedoClean: boolean;
      redoDepth: number;
    }>(`/api/projects/${projectId}/pages/${pageId}/undo-cleanup`, {
      method: "POST",
    });
  }

  redoManualCleanup(projectId: string, pageId: string) {
    return this.request<{
      page: PageRecord;
      canUndoClean: boolean;
      undoDepth: number;
      canRedoClean: boolean;
      redoDepth: number;
    }>(`/api/projects/${projectId}/pages/${pageId}/redo-cleanup`, {
      method: "POST",
    });
  }

  getCleanupHistory(projectId: string, pageId: string) {
    return this.request<{
      canUndoClean: boolean;
      undoDepth: number;
      canRedoClean: boolean;
      redoDepth: number;
    }>(`/api/projects/${projectId}/pages/${pageId}/cleanup-history`);
  }

  retranslateRegion(
    projectId: string,
    pageId: string,
    regionId: string,
    translator: TranslatorConfig,
    englishText?: string,
    useVisionOcr = false
  ) {
    return this.request<TextRegion>(
      `/api/projects/${projectId}/pages/${pageId}/regions/${regionId}/retranslate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ translator, englishText, useVisionOcr }),
      }
    );
  }

  startTranslateJob(
    projectId: string,
    pageIds: string[],
    translator: TranslatorConfig,
    retranslateOnly = false
  ) {
    return this.request<{ jobId: string }>(`/api/projects/${projectId}/translate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pageIds, translator, retranslateOnly }),
    });
  }

  subscribeJobEvents(
    jobId: string,
    onEvent: (ev: Record<string, unknown>) => void,
    onError?: (err: Event) => void
  ): EventSource {
    const params = new URLSearchParams();
    if (this.token) params.set("token", this.token);
    const qs = params.toString();
    const es = new EventSource(`${this.baseUrl}/api/jobs/${jobId}/events${qs ? `?${qs}` : ""}`);
    es.onmessage = (msg) => {
      try {
        onEvent(JSON.parse(msg.data));
      } catch {
        // ignore malformed heartbeat
      }
    };
    if (onError) es.onerror = onError;
    return es;
  }

  cancelJob(jobId: string) {
    return this.request<{ cancelled: boolean }>(`/api/jobs/${jobId}/cancel`, {
      method: "POST",
    });
  }

  exportProject(projectId: string, config: ExportConfig, renderedPages: { filename: string; blob: Blob }[]) {
    const fd = new FormData();
    fd.append("config_json", JSON.stringify(config));
    for (const p of renderedPages) {
      fd.append("pages", p.blob, p.filename);
    }
    return this.request<ExportResult>(`/api/projects/${projectId}/export`, {
      method: "POST",
      body: fd,
    });
  }
}

export const engineApi = new EngineClient();
