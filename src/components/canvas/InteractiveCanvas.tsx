import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowsMerge,
  ArrowsOutSimple,
  Broom,
  Cursor,
  Eraser,
  Eye,
  EyeSlash,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  PaintBrush,
  PlusSquare,
  Scissors,
  Selection,
  SplitHorizontal,
  Trash,
} from "@phosphor-icons/react";
import {
  computePageDialogueFontSize,
  drawTextRegion,
  ensureFontsLoaded,
  layoutRegionText,
} from "@/lib/renderer/pageRenderer";
import { engineApi } from "@/services/api";
import { useStudioStore } from "@/stores/useStudioStore";
import type {
  BoundingBox,
  CleanupMode,
  CleanupShape,
  CompareMode,
  DetectionScope,
} from "@/types";

const PREVIEW_MAX_DIM = 1600;
const MAX_DECODED_IMAGE_CACHE = 16;
const decodedImageCache = new Map<string, HTMLImageElement>();
const inflightImages = new Map<string, Promise<HTMLImageElement>>();

function loadDecodedImageCached(url: string): Promise<HTMLImageElement> {
  const cached = decodedImageCache.get(url);
  if (cached) {
    // Refresh LRU recency
    decodedImageCache.delete(url);
    decodedImageCache.set(url, cached);
    return Promise.resolve(cached);
  }
  const existing = inflightImages.get(url);
  if (existing) return existing;

  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      const done = () => {
        if (decodedImageCache.size >= MAX_DECODED_IMAGE_CACHE) {
          const oldest = decodedImageCache.keys().next().value;
          if (oldest) decodedImageCache.delete(oldest);
        }
        decodedImageCache.set(url, img);
        inflightImages.delete(url);
        resolve(img);
      };
      if (typeof img.decode === "function") {
        img.decode().then(done).catch(done);
      } else {
        done();
      }
    };
    img.onerror = (err) => {
      inflightImages.delete(url);
      reject(err);
    };
    img.src = url;
  });

  inflightImages.set(url, promise);
  return promise;
}

type DragAction =
  | { kind: "pan"; startX: number; startY: number; origPanX: number; origPanY: number }
  | { kind: "move"; regionId: string; startX: number; startY: number; origBox: BoundingBox }
  | {
      kind: "resize";
      regionId: string;
      handle: "nw" | "ne" | "sw" | "se";
      startX: number;
      startY: number;
      origBox: BoundingBox;
    }
  | { kind: "draw"; startImgX: number; startImgY: number; currentBox: BoundingBox }
  | { kind: "brush"; mode: CleanupMode; points: Array<{ x: number; y: number }> }
  | { kind: "clean_rect"; mode: CleanupMode; startImgX: number; startImgY: number; currentBox: BoundingBox };

export const InteractiveCanvas: React.FC = () => {
  const projectId = useStudioStore((s) => s.project?.id ?? null);
  const activePageId = useStudioStore((s) => s.activePageId);
  const page = useStudioStore((s) =>
    s.project?.pages.find((p) => p.id === s.activePageId) ?? null
  );
  const selectedRegionId = useStudioStore((s) => s.selectedRegionId);
  const selectionSource = useStudioStore((s) => s.selectionSource);
  const selectionSeq = useStudioStore((s) => s.selectionSeq);
  const imageCacheBust = useStudioStore((s) => s.imageCacheBust);
  const compareMode = useStudioStore((s) => s.compareMode);
  const splitRatio = useStudioStore((s) => s.splitRatio);
  const canvasTool = useStudioStore((s) => s.canvasTool);
  const detectionScope = useStudioStore((s) => s.prefs.detectionScope || "bubbles_and_margins");
  const updatePrefs = useStudioStore((s) => s.updatePrefs);
  const jobActive = useStudioStore((s) => s.job.active);
  const jobMessage = useStudioStore((s) => s.job.message);
  const jobCompleted = useStudioStore((s) => s.job.completed);
  const jobTotal = useStudioStore((s) => s.job.total);

  const selectRegion = useStudioStore((s) => s.selectRegion);
  const setCompareMode = useStudioStore((s) => s.setCompareMode);
  const setSplitRatio = useStudioStore((s) => s.setSplitRatio);
  const setCanvasTool = useStudioStore((s) => s.setCanvasTool);
  const updateRegion = useStudioStore((s) => s.updateRegion);
  const commitRegionBoxDrag = useStudioStore((s) => s.commitRegionBoxDrag);
  const addManualRegion = useStudioStore((s) => s.addManualRegion);
  const deleteRegionWithRestore = useStudioStore((s) => s.deleteRegionWithRestore);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const textCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const origImgRef = useRef<HTMLImageElement | null>(null);
  const cleanImgRef = useRef<HTMLImageElement | null>(null);
  const loadedPageIdRef = useRef<string | null>(null);

  const [zoom, setZoom] = useState(0.7);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isFocusing, setIsFocusing] = useState(false);
  const [focusPulseId, setFocusPulseId] = useState<string | null>(null);
  const focusTimerRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const zoomRef = useRef(0.7);
  const panRef = useRef({ x: 0, y: 0 });
  const viewportRafRef = useRef<number>(0);
  const pendingViewportRef = useRef<{ zoom?: number; pan?: { x: number; y: number } } | null>(null);
  const boxDragRafRef = useRef<number>(0);
  const pendingBoxDragRef = useRef<{ pageId: string; regionId: string; box: BoundingBox } | null>(
    null
  );
  const hasCustomZoomRef = useRef(false);
  const lastProjectIdRef = useRef<string | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const [altDown, setAltDown] = useState(false);
  const [peekOriginal, setPeekOriginal] = useState(false);
  const [hideBoxes, setHideBoxes] = useState(false);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [zoomInput, setZoomInput] = useState("100");
  const zoomMenuRef = useRef<HTMLDivElement | null>(null);
  const zoomInputRef = useRef<HTMLInputElement | null>(null);
  const [imgVersion, setImgVersion] = useState(0);
  const [drag, setDrag] = useState<DragAction | null>(null);
  const [cleaningBox, setCleaningBox] = useState(false);
  const handleCleanSelectedRef = useRef<() => Promise<void>>(async () => {});

  // Manual Cleanup Brush & Rect state
  const [cleanupShape, setCleanupShape] = useState<CleanupShape>("brush");
  const [cleanupMode, setCleanupMode] = useState<CleanupMode>("white");
  const [brushDiameter, setBrushDiameter] = useState(44);
  const [cleanUndoDepth, setCleanUndoDepth] = useState(0);
  const [cleanRedoDepth, setCleanRedoDepth] = useState(0);
  const [applyingCleanup, setApplyingCleanup] = useState(false);
  const applyingCleanupRef = useRef(false);
  applyingCleanupRef.current = applyingCleanup;
  const [pendingPreview, setPendingPreview] = useState<
    | { kind: "brush"; mode: CleanupMode; points: Array<{ x: number; y: number }>; diameter: number }
    | { kind: "rect"; mode: CleanupMode; box: BoundingBox }
    | null
  >(null);
  const [brushCursor, setBrushCursor] = useState<{ x: number; y: number } | null>(null);

  const visibleRegions = useMemo(
    () => (page?.regions || []).filter((r) => !r.deleted),
    [page?.regions]
  );
  const selectedRegion = useMemo(
    () => visibleRegions.find((r) => r.id === selectedRegionId) || null,
    [visibleRegions, selectedRegionId]
  );
  const selectedIdx = selectedRegion
    ? visibleRegions.findIndex((r) => r.id === selectedRegion.id)
    : -1;
  const nearestNeighbor = useMemo(() => {
    if (!selectedRegion || visibleRegions.length < 2) return null;
    const scx = selectedRegion.box.x + selectedRegion.box.w / 2;
    const scy = selectedRegion.box.y + selectedRegion.box.h / 2;
    let best: { id: string; num: number; dist: number } | null = null;
    for (let i = 0; i < visibleRegions.length; i++) {
      const r = visibleRegions[i];
      if (r.id === selectedRegion.id) continue;
      const cx = r.box.x + r.box.w / 2;
      const cy = r.box.y + r.box.h / 2;
      const d = Math.hypot(cx - scx, cy - scy);
      if (!best || d < best.dist) {
        best = { id: r.id, num: i + 1, dist: d };
      }
    }
    return best;
  }, [selectedRegion, visibleRegions]);
  const boxMovedFromCleaned = useMemo(() => {
    if (!selectedRegion?.cleanedBox) return false;
    const a = selectedRegion.box;
    const b = selectedRegion.cleanedBox;
    return (
      Math.abs(a.x - b.x) > 3 ||
      Math.abs(a.y - b.y) > 3 ||
      Math.abs(a.w - b.w) > 3 ||
      Math.abs(a.h - b.h) > 3
    );
  }, [selectedRegion]);

  // Scale canvas backing buffers to <=2048px (10x less GPU RAM on 4K scans while Export stays native 4K!)
  const previewScale = useMemo(() => {
    if (!page) return 1;
    const longest = Math.max(page.width, page.height);
    return longest > PREVIEW_MAX_DIM ? PREVIEW_MAX_DIM / longest : 1;
  }, [page?.width, page?.height]);

  const bufferW = page ? Math.max(1, Math.round(page.width * previewScale)) : 1;
  const bufferH = page ? Math.max(1, Math.round(page.height * previewScale)) : 1;

  const commitViewportImmediate = useCallback(
    (nextZoom?: number, nextPan?: { x: number; y: number }) => {
      if (viewportRafRef.current) {
        cancelAnimationFrame(viewportRafRef.current);
        viewportRafRef.current = 0;
      }
      pendingViewportRef.current = null;
      if (nextZoom !== undefined) {
        zoomRef.current = nextZoom;
        setZoom(nextZoom);
      }
      if (nextPan !== undefined) {
        panRef.current = nextPan;
        setPan(nextPan);
      }
    },
    []
  );

  const scheduleViewportUpdate = useCallback(
    (nextZoom?: number, nextPan?: { x: number; y: number }) => {
      if (nextZoom !== undefined) zoomRef.current = nextZoom;
      if (nextPan !== undefined) panRef.current = nextPan;
      pendingViewportRef.current = {
        zoom: nextZoom ?? pendingViewportRef.current?.zoom,
        pan: nextPan ?? pendingViewportRef.current?.pan,
      };
      if (viewportRafRef.current) return;
      viewportRafRef.current = requestAnimationFrame(() => {
        viewportRafRef.current = 0;
        const pending = pendingViewportRef.current;
        pendingViewportRef.current = null;
        if (!pending) return;
        if (pending.zoom !== undefined) setZoom(pending.zoom);
        if (pending.pan !== undefined) setPan(pending.pan);
      });
    },
    []
  );

  useEffect(() => {
    return () => {
      if (viewportRafRef.current) cancelAnimationFrame(viewportRafRef.current);
      if (boxDragRafRef.current) cancelAnimationFrame(boxDragRafRef.current);
    };
  }, []);

  const applyZoom = useCallback(
    (nextZoomRaw: number, anchorClientX?: number, anchorClientY?: number) => {
      const oldZoom = zoomRef.current;
      const nextZoom = Math.max(0.1, Math.min(4.0, nextZoomRaw));
      if (Math.abs(nextZoom - oldZoom) < 0.0001) return;
      hasCustomZoomRef.current = true;
      setIsFocusing(false);

      let nextPan: { x: number; y: number } | undefined;
      if (
        anchorClientX !== undefined &&
        anchorClientY !== undefined &&
        containerRef.current
      ) {
        const rect = containerRef.current.getBoundingClientRect();
        const dx = anchorClientX - (rect.left + rect.width / 2);
        const dy = anchorClientY - (rect.top + rect.height / 2);
        const ratio = nextZoom / oldZoom;
        const curPan = panRef.current;
        nextPan = {
          x: dx - (dx - curPan.x) * ratio,
          y: dy - (dy - curPan.y) * ratio,
        };
      }
      scheduleViewportUpdate(nextZoom, nextPan);
    },
    [scheduleViewportUpdate]
  );

  const fitToScreen = useCallback(() => {
    const pg = useStudioStore
      .getState()
      .project?.pages.find((p) => p.id === useStudioStore.getState().activePageId);
    if (!pg || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const pad = 48;
    const zx = (rect.width - pad) / Math.max(1, pg.width);
    const zy = (rect.height - pad) / Math.max(1, pg.height);
    const fitted = Math.max(0.1, Math.min(1.5, Math.min(zx, zy)));
    hasCustomZoomRef.current = false;
    setIsFocusing(false);
    commitViewportImmediate(fitted, { x: 0, y: 0 });
  }, [commitViewportImmediate]);

  const fitToWidth = useCallback(() => {
    const pg = useStudioStore
      .getState()
      .project?.pages.find((p) => p.id === useStudioStore.getState().activePageId);
    if (!pg || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const pad = 48;
    const fitted = Math.max(0.1, Math.min(4.0, (rect.width - pad) / Math.max(1, pg.width)));
    hasCustomZoomRef.current = true;
    setIsFocusing(false);
    const scaledH = pg.height * fitted;
    const topY = scaledH > rect.height ? Math.round((scaledH - rect.height) / 2) - 24 : 0;
    commitViewportImmediate(fitted, { x: 0, y: topY });
  }, [commitViewportImmediate]);

  const focusBurmeseInputById = useCallback((regionId: string) => {
    const st = useStudioStore.getState();
    st.selectRegion(regionId, "canvas");
    st.setRightTab("translations");
    requestAnimationFrame(() => {
      const safeId =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(regionId)
          : regionId.replace(/"/g, '\\"');
      const cardEl = document.querySelector(`[data-region-id="${safeId}"]`) as HTMLElement | null;
      cardEl?.scrollIntoView({ behavior: "smooth", block: "center" });
      const inputEl = document.querySelector(
        `[data-burmese-input="${safeId}"]`
      ) as HTMLTextAreaElement | null;
      if (inputEl) {
        inputEl.focus({ preventScroll: true });
        const len = inputEl.value.length;
        inputEl.setSelectionRange(len, len);
      }
    });
  }, []);

  const openZoomMenu = () => {
    setZoomInput(String(Math.round(zoomRef.current * 100)));
    setZoomMenuOpen((prev) => {
      const next = !prev;
      if (next) {
        requestAnimationFrame(() => {
          zoomInputRef.current?.focus();
          zoomInputRef.current?.select();
        });
      }
      return next;
    });
  };

  const commitZoomInput = () => {
    const parsed = parseFloat(zoomInput.replace(/[^0-9.]/g, ""));
    if (Number.isFinite(parsed) && parsed > 0) {
      const clamped = Math.max(10, Math.min(400, Math.round(parsed)));
      applyZoom(clamped / 100);
    }
    setZoomMenuOpen(false);
  };

  useEffect(() => {
    if (!zoomMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (zoomMenuRef.current && !zoomMenuRef.current.contains(e.target as Node)) {
        setZoomMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [zoomMenuOpen]);

  useEffect(() => {
    let cancelled = false;
    const st = useStudioStore.getState();
    const curProjId = st.project?.id ?? null;
    if (lastProjectIdRef.current !== curProjId) {
      lastProjectIdRef.current = curProjId;
      hasCustomZoomRef.current = false;
      // Release previous chapter's decoded preview bitmaps so RAM stays lean across chapters
      decodedImageCache.clear();
    }

    const pg = st.project?.pages.find((p) => p.id === st.activePageId);
    if (!hasCustomZoomRef.current) {
      fitToScreen();
    } else if (pg && containerRef.current) {
      // Preserve the user's zoom level across pages, starting neatly at the top of the new page
      const rect = containerRef.current.getBoundingClientRect();
      const scaledH = pg.height * zoomRef.current;
      const topY = scaledH > rect.height ? Math.round((scaledH - rect.height) / 2) - 24 : 0;
      commitViewportImmediate(undefined, { x: 0, y: topY });
    }

    setCleanUndoDepth(0);
    setCleanRedoDepth(0);
    setPendingPreview(null);
    // Scale default brush diameter sensibly for 4K vs standard web manga scans
    if (pg) {
      setBrushDiameter(Math.round(Math.max(16, Math.min(84, pg.width * 0.014))));
      if (st.project) {
        void engineApi
          .getCleanupHistory(st.project.id, pg.id)
          .then((h) => {
            if (!cancelled) {
              setCleanUndoDepth(h.undoDepth);
              setCleanRedoDepth(h.redoDepth);
            }
          })
          .catch(() => {});
      }
    }
    return () => {
      cancelled = true;
    };
  }, [activePageId, projectId, fitToScreen, commitViewportImmediate]);

  // Two-way sync: clicking a bubble card (#16) in the right panel smoothly pans & focuses
  // that exact bubble into view on the manga canvas.
  useEffect(() => {
    if (selectionSource !== "inspector" || !selectedRegionId || !page || !containerRef.current) {
      return;
    }
    const target = page.regions.find((r) => r.id === selectedRegionId && !r.deleted);
    if (!target) return;

    const rect = containerRef.current.getBoundingClientRect();
    const fitWidthZoom = (rect.width - 56) / Math.max(1, page.width);
    // Keep user's current zoom if already zoomed in; gently zoom up to readable panel width if zoomed way out
    const comfortableMinZoom = Math.max(0.14, Math.min(0.85, fitWidthZoom * 1.12));
    const nextZoom = Math.max(zoomRef.current, comfortableMinZoom);

    const cx = target.box.x + target.box.w / 2;
    const cy = target.box.y + target.box.h / 2;
    const scaledW = page.width * nextZoom;
    const scaledH = page.height * nextZoom;

    let nextPanX = (page.width / 2 - cx) * nextZoom;
    let nextPanY = (page.height / 2 - cy) * nextZoom;

    if (scaledW <= rect.width) {
      nextPanX = 0;
    } else {
      const maxX = (scaledW - rect.width) / 2 + 48;
      nextPanX = Math.max(-maxX, Math.min(maxX, nextPanX));
    }
    if (scaledH <= rect.height) {
      nextPanY = 0;
    } else {
      const maxY = (scaledH - rect.height) / 2 + 48;
      nextPanY = Math.max(-maxY, Math.min(maxY, nextPanY));
    }

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    if (focusTimerRef.current) window.clearTimeout(focusTimerRef.current);
    if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);

    if (!prefersReduced) {
      setIsFocusing(true);
      focusTimerRef.current = window.setTimeout(() => setIsFocusing(false), 240);
    }
    if (nextZoom !== zoomRef.current) {
      hasCustomZoomRef.current = true;
    }
    commitViewportImmediate(nextZoom, { x: nextPanX, y: nextPanY });
    setFocusPulseId(target.id);
    pulseTimerRef.current = window.setTimeout(() => setFocusPulseId(null), 700);
  }, [selectedRegionId, selectionSeq, selectionSource, page?.id, commitViewportImmediate]);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current) window.clearTimeout(focusTimerRef.current);
      if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);
    };
  }, []);

  const handleUndoCleanup = useCallback(async () => {
    if (applyingCleanupRef.current) return;
    const st = useStudioStore.getState();
    const proj = st.project;
    const pid = st.activePageId;
    if (!proj || !pid) return;
    applyingCleanupRef.current = true;
    setApplyingCleanup(true);
    try {
      await st.flushPendingSave();
      const res = await engineApi.undoManualCleanup(proj.id, pid);
      const latestSt = useStudioStore.getState();
      const latestProj = latestSt.project;
      if (!latestProj || latestProj.id !== proj.id) return;
      if (latestSt.activePageId === pid) {
        setCleanUndoDepth(res.undoDepth);
        setCleanRedoDepth(res.redoDepth);
      }
      const nextPages = latestProj.pages.map((p) => (p.id === pid ? res.page : p));
      latestSt.setProjectFromServer({ ...latestProj, pages: nextPages }, true);
    } catch (err) {
      useStudioStore
        .getState()
        .showToast(err instanceof Error ? err.message : "Nothing to undo.", "error");
    } finally {
      applyingCleanupRef.current = false;
      setApplyingCleanup(false);
    }
  }, []);

  const handleRedoCleanup = useCallback(async () => {
    if (applyingCleanupRef.current) return;
    const st = useStudioStore.getState();
    const proj = st.project;
    const pid = st.activePageId;
    if (!proj || !pid) return;
    applyingCleanupRef.current = true;
    setApplyingCleanup(true);
    try {
      await st.flushPendingSave();
      const res = await engineApi.redoManualCleanup(proj.id, pid);
      const latestSt = useStudioStore.getState();
      const latestProj = latestSt.project;
      if (!latestProj || latestProj.id !== proj.id) return;
      if (latestSt.activePageId === pid) {
        setCleanUndoDepth(res.undoDepth);
        setCleanRedoDepth(res.redoDepth);
      }
      const nextPages = latestProj.pages.map((p) => (p.id === pid ? res.page : p));
      latestSt.setProjectFromServer({ ...latestProj, pages: nextPages }, true);
    } catch (err) {
      useStudioStore
        .getState()
        .showToast(err instanceof Error ? err.message : "Nothing to redo.", "error");
    } finally {
      applyingCleanupRef.current = false;
      setApplyingCleanup(false);
    }
  }, []);

  // Keyboard shortcuts (all letter keys use physical e.code so they work on both ENG & Myanmar keyboards):
  // Esc (blur/deselect/select tool), Enter (focus Burmese textarea), Ctrl+Enter (mark reviewed & next page),
  // H (toggle box outlines), R (re-clean selected box), 1/2/3/4 (view modes), F (fit to screen),
  // Ctrl+[/] (bubble font size -/+ 2px), PageUp/PageDown & Alt+Left/Right & Left/Right (page flip),
  // Zoom (+/-/Ctrl+0), Hold O/0 (peek original), Space (pan), B/V/A (tools), [/] (brush size), Ctrl+Z/Y, Del, Arrows nudge
  useEffect(() => {
    const stepPage = (delta: -1 | 1) => {
      const st = useStudioStore.getState();
      if (st.settingsOpen || st.exportOpen) return;
      const pages = st.project?.pages;
      if (!pages || pages.length < 2) return;
      const idx = pages.findIndex((p) => p.id === st.activePageId);
      if (idx === -1) return;
      const nextIdx = Math.max(0, Math.min(pages.length - 1, idx + delta));
      if (nextIdx !== idx) {
        st.setActivePage(pages[nextIdx].id);
      }
    };

    const bumpSelectedFontSize = (delta: number) => {
      const st = useStudioStore.getState();
      if (st.settingsOpen || st.exportOpen) return;
      const pg = st.project?.pages.find((p) => p.id === st.activePageId);
      const reg = pg?.regions.find((r) => r.id === st.selectedRegionId && !r.deleted);
      if (!pg || !reg) return;

      let baseSize = reg.style.fontSize || 18;
      if (reg.style.autoFit) {
        const ctx = textCanvasRef.current?.getContext("2d");
        const text = (reg.burmeseText || "").trim();
        if (ctx && text) {
          const vis = pg.regions.filter((r) => !r.deleted);
          const pageBase = computePageDialogueFontSize(ctx, vis, pg.width);
          const rotDeg = reg.style.rotation || 0;
          const normMod = Math.abs(((rotDeg % 180) + 180) % 180);
          const isQuarterTurn = normMod > 45 && normMod < 135;
          const drawBox = isQuarterTurn
            ? {
                x: reg.box.x + reg.box.w / 2 - reg.box.h / 2,
                y: reg.box.y + reg.box.h / 2 - reg.box.w / 2,
                w: reg.box.h,
                h: reg.box.w,
              }
            : reg.box;
          baseSize = layoutRegionText(
            ctx,
            text,
            drawBox,
            reg.style,
            reg.regionType,
            pg.width,
            pageBase
          ).fontSize;
        }
      }
      const nextSize = Math.max(10, Math.min(240, Math.round(baseSize + delta)));
      st.updateRegionStyle(pg.id, reg.id, { autoFit: false, fontSize: nextSize });
    };

    const markReviewedAndAdvance = () => {
      const st = useStudioStore.getState();
      if (st.settingsOpen || st.exportOpen || !st.project || !st.activePageId) return;
      const pages = st.project.pages;
      const curIdx = pages.findIndex((p) => p.id === st.activePageId);
      if (curIdx === -1) return;
      const curPageId = st.activePageId;

      st.applyProjectMutation((draft) => {
        const target = draft.pages.find((p) => p.id === curPageId);
        if (target) target.status = "done";
      }, false);

      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl && (activeEl.tagName === "TEXTAREA" || activeEl.tagName === "INPUT")) {
        activeEl.blur();
      }

      if (curIdx + 1 < pages.length) {
        st.setActivePage(pages[curIdx + 1].id);
        st.showToast(`Page ${curIdx + 1} reviewed → Page ${curIdx + 2}`, "success");
      } else {
        st.showToast(`Page ${curIdx + 1} marked reviewed (last page)`, "success");
      }
    };

    const focusSelectedBurmeseInput = () => {
      const st = useStudioStore.getState();
      if (st.settingsOpen || st.exportOpen || !st.selectedRegionId) return false;
      const regionId = st.selectedRegionId;
      st.setRightTab("translations");
      requestAnimationFrame(() => {
        const safeId =
          typeof CSS !== "undefined" && typeof CSS.escape === "function"
            ? CSS.escape(regionId)
            : regionId.replace(/"/g, '\\"');
        const cardEl = document.querySelector(`[data-region-id="${safeId}"]`) as HTMLElement | null;
        cardEl?.scrollIntoView({ behavior: "smooth", block: "center" });
        const inputEl = document.querySelector(
          `[data-burmese-input="${safeId}"]`
        ) as HTMLTextAreaElement | null;
        if (inputEl) {
          inputEl.focus({ preventScroll: true });
          const len = inputEl.value.length;
          inputEl.setSelectionRange(len, len);
        }
      });
      return true;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const st = useStudioStore.getState();
      if (st.settingsOpen || st.exportOpen || st.shortcutsOpen) return;

      // Global Ctrl/Cmd shortcuts (work even inside Burmese textareas!)
      if (e.ctrlKey || e.metaKey) {
        if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
          e.preventDefault();
          applyZoom(zoomRef.current * 1.15);
          return;
        }
        if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") {
          e.preventDefault();
          applyZoom(zoomRef.current * 0.85);
          return;
        }
        if (e.key === "0" || e.code === "Digit0" || e.code === "Numpad0") {
          e.preventDefault();
          fitToScreen();
          return;
        }
        if (e.key === "Enter" && !e.altKey) {
          e.preventDefault();
          markReviewedAndAdvance();
          return;
        }
        if ((e.code === "BracketRight" || e.key === "]") && !e.altKey) {
          if (st.selectedRegionId) {
            e.preventDefault();
            bumpSelectedFontSize(2);
            return;
          }
        }
        if ((e.code === "BracketLeft" || e.key === "[") && !e.altKey) {
          if (st.selectedRegionId) {
            e.preventDefault();
            bumpSelectedFontSize(-2);
            return;
          }
        }
      }

      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

      // Escape: exit input/textarea, OR deselect active bubble & return to Select tool
      if (e.key === "Escape") {
        if (isTyping && targetEl) {
          e.preventDefault();
          targetEl.blur();
          return;
        }
        if (st.selectedRegionId || st.canvasTool !== "select") {
          e.preventDefault();
          st.selectRegion(null);
          if (st.canvasTool !== "select") {
            st.setCanvasTool("select");
          }
          return;
        }
      }

      // Alt+Left / Alt+Right switches pages even while a box is selected or typing
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === "ArrowRight") {
          e.preventDefault();
          stepPage(1);
          return;
        }
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          stepPage(-1);
          return;
        }
      }

      // PageDown / PageUp switches pages cleanly
      if (e.key === "PageDown" && !e.altKey) {
        e.preventDefault();
        stepPage(1);
        return;
      }
      if (e.key === "PageUp" && !e.altKey) {
        e.preventDefault();
        stepPage(-1);
        return;
      }

      if (isTyping) return;

      // Enter focuses the selected bubble's Burmese textarea (unless a button/link has focus)
      if (
        e.key === "Enter" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        tag !== "BUTTON" &&
        tag !== "A" &&
        st.selectedRegionId
      ) {
        e.preventDefault();
        focusSelectedBurmeseInput();
        return;
      }

      if ((e.key === "+" || e.key === "=" || e.code === "NumpadAdd") && !e.altKey) {
        e.preventDefault();
        applyZoom(zoomRef.current * 1.15);
      } else if ((e.key === "-" || e.code === "NumpadSubtract") && !e.altKey) {
        e.preventDefault();
        applyZoom(zoomRef.current * 0.85);
      } else if (
        (e.code === "KeyO" || e.code === "Digit0" || e.code === "Numpad0" || e.key === "o" || e.key === "O" || e.key === "0") &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        e.preventDefault();
        if (!e.repeat) setPeekOriginal(true);
      } else if ((e.code === "Digit1" || e.code === "Numpad1") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        st.setCompareMode("translated");
      } else if ((e.code === "Digit2" || e.code === "Numpad2") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        st.setCompareMode("original");
      } else if ((e.code === "Digit3" || e.code === "Numpad3") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        st.setCompareMode("cleaned");
      } else if ((e.code === "Digit4" || e.code === "Numpad4") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        st.setCompareMode("split");
      } else if (e.code === "KeyH" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setHideBoxes((v) => !v);
      } else if (e.code === "KeyF" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        fitToScreen();
      } else if (e.code === "KeyR" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (st.selectedRegionId) {
          e.preventDefault();
          void handleCleanSelectedRef.current();
        }
      } else if (e.key === "Alt") {
        setAltDown(true);
      } else if (e.code === "Space") {
        e.preventDefault();
        setSpaceDown(true);
      } else if ((e.code === "KeyB" || e.key === "b" || e.key === "B") && !e.ctrlKey && !e.metaKey) {
        st.setCanvasTool("clean_brush");
      } else if ((e.code === "KeyV" || e.key === "v" || e.key === "V") && !e.ctrlKey && !e.metaKey) {
        st.setCanvasTool("select");
      } else if ((e.code === "KeyA" || e.key === "a" || e.key === "A") && !e.ctrlKey && !e.metaKey) {
        st.setCanvasTool("draw_box");
      } else if (
        (e.code === "BracketLeft" || e.key === "[") &&
        !e.ctrlKey &&
        !e.metaKey &&
        st.canvasTool === "clean_brush"
      ) {
        e.preventDefault();
        setBrushDiameter((d) => Math.max(4, Math.round(d * 0.8) === d ? d - 2 : Math.round(d * 0.8)));
      } else if (
        (e.code === "BracketRight" || e.key === "]") &&
        !e.ctrlKey &&
        !e.metaKey &&
        st.canvasTool === "clean_brush"
      ) {
        e.preventDefault();
        setBrushDiameter((d) => Math.min(240, Math.round(d * 1.25) === d ? d + 2 : Math.round(d * 1.25)));
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (st.selectedRegionId && st.activePageId && st.canvasTool === "select") {
          e.preventDefault();
          void st.deleteRegionWithRestore(st.activePageId, st.selectedRegionId);
        }
      } else if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        const pg = st.project?.pages.find((p) => p.id === st.activePageId);
        const reg = pg?.regions.find((r) => r.id === st.selectedRegionId && !r.deleted);
        if (!pg || !reg) {
          // When no bubble box is selected, Left/Right arrows flip to Previous/Next page
          if (e.key === "ArrowRight") {
            e.preventDefault();
            stepPage(1);
          } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            stepPage(-1);
          }
          return;
        }
        e.preventDefault();
        const step = e.shiftKey ? 12 : 2;
        const b = { ...reg.box };
        if (e.key === "ArrowLeft") b.x = Math.max(0, b.x - step);
        if (e.key === "ArrowRight") b.x = Math.min(pg.width - b.w, b.x + step);
        if (e.key === "ArrowUp") b.y = Math.max(0, b.y - step);
        if (e.key === "ArrowDown") b.y = Math.min(pg.height - b.h, b.y + step);
        st.updateRegion(pg.id, reg.id, { box: b }, true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Alt") setAltDown(false);
      if (e.code === "Space") setSpaceDown(false);
      if (
        e.code === "KeyO" ||
        e.code === "Digit0" ||
        e.code === "Numpad0" ||
        e.key === "o" ||
        e.key === "O" ||
        e.key === "0"
      ) {
        setPeekOriginal(false);
      }
    };
    const onWindowBlur = () => {
      setAltDown(false);
      setSpaceDown(false);
      setPeekOriginal(false);
    };
    // Capture-phase Undo/Redo in Clean Up mode so it consumes Ctrl+Z/Ctrl+Y before App.tsx
    // and never triggers both brush undo AND an unrelated project text/box undo at the same time.
    const onCleanupUndoRedoCapture = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const st = useStudioStore.getState();
      if (st.settingsOpen || st.exportOpen || st.shortcutsOpen) return;
      if (st.canvasTool !== "clean_brush") return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      const isZ = k === "z" || (e.code === "KeyZ" && !/^[a-z]$/i.test(e.key));
      const isY = k === "y" || (e.code === "KeyY" && !/^[a-z]$/i.test(e.key));
      const wantsUndo = isZ && !e.shiftKey;
      const wantsRedo = isY || (isZ && e.shiftKey);
      if (!wantsUndo && !wantsRedo) return;
      if (e.repeat || applyingCleanupRef.current) {
        if ((wantsUndo && cleanUndoDepth > 0) || (wantsRedo && cleanRedoDepth > 0)) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
        return;
      }
      if (wantsUndo && cleanUndoDepth > 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
        void handleUndoCleanup();
      } else if (wantsRedo && cleanRedoDepth > 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
        void handleRedoCleanup();
      }
    };
    window.addEventListener("keydown", onCleanupUndoRedoCapture, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("keydown", onCleanupUndoRedoCapture, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [cleanUndoDepth, cleanRedoDepth, handleUndoCleanup, handleRedoCleanup, applyZoom, fitToScreen]);

  // Load active page immediately from RAM decoded cache (or fetch primary layer first!)
  // and silently preload neighboring pages (N+1, N+2, N-1) so clicking pages feels instant.
  useEffect(() => {
    if (!projectId || !page) return;
    let cancelled = false;

    const origUrl = engineApi.fileUrl(projectId, page.originalFile, undefined, PREVIEW_MAX_DIM);
    const cleanUrl = page.cleanedFile
      ? engineApi.fileUrl(projectId, page.cleanedFile, imageCacheBust, PREVIEW_MAX_DIM)
      : null;

    // Immediate synchronous hit if already pre-decoded in RAM!
    // When refreshing the SAME page after a brush cleanup (imageCacheBust changed),
    // keep displaying the previous cleaned bitmap until the new one finishes decoding (zero flicker!).
    const isSamePage = loadedPageIdRef.current === page.id;
    loadedPageIdRef.current = page.id;
    const cachedOrig = decodedImageCache.get(origUrl) || null;
    const cachedClean = cleanUrl ? decodedImageCache.get(cleanUrl) || null : null;
    if (!isSamePage || cachedOrig) {
      origImgRef.current = cachedOrig;
    }
    if (!isSamePage || cachedClean || !cleanUrl) {
      cleanImgRef.current = cachedClean;
    }
    if (cachedOrig || cachedClean) {
      setImgVersion((v) => v + 1);
      if (!cleanUrl || Boolean(cachedClean)) {
        setPendingPreview(null);
      }
    }

    const needsOrigFirst = !cleanUrl || compareMode === "original" || compareMode === "split" || peekOriginal;

    if (cleanUrl && !cachedClean) {
      void loadDecodedImageCached(cleanUrl)
        .then((img) => {
          if (!cancelled) {
            cleanImgRef.current = img;
            setImgVersion((v) => v + 1);
            setPendingPreview(null);
          }
        })
        .catch(() => {
          if (!cancelled) setPendingPreview(null);
        });
    }

    if (!cachedOrig) {
      const loadOrig = () => {
        if (cancelled) return;
        void loadDecodedImageCached(origUrl)
          .then((img) => {
            if (!cancelled) {
              origImgRef.current = img;
              setImgVersion((v) => v + 1);
            }
          })
          .catch(() => {});
      };
      if (needsOrigFirst) {
        loadOrig();
      } else {
        // Defer secondary original layer slightly so primary cleaned page wins the first paint
        const t = setTimeout(loadOrig, 120);
        return () => {
          cancelled = true;
          clearTimeout(t);
        };
      }
    }

    return () => {
      cancelled = true;
    };
  }, [projectId, page?.id, page?.originalFile, page?.cleanedFile, imageCacheBust, compareMode, peekOriginal]);

  // Background neighbor preloader: pre-decode pages N+1, N-1, N+2 during idle time
  useEffect(() => {
    if (!projectId || !page) return;
    const timer = setTimeout(() => {
      const pages = useStudioStore.getState().project?.pages || [];
      const curIdx = pages.findIndex((p) => p.id === page.id);
      if (curIdx === -1) return;
      const neighbors = [pages[curIdx + 1], pages[curIdx - 1], pages[curIdx + 2]].filter(Boolean);
      for (const nb of neighbors) {
        const primaryUrl = nb.cleanedFile
          ? engineApi.fileUrl(projectId, nb.cleanedFile, imageCacheBust, PREVIEW_MAX_DIM)
          : engineApi.fileUrl(projectId, nb.originalFile, undefined, PREVIEW_MAX_DIM);
        void loadDecodedImageCached(primaryUrl).catch(() => {});
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [projectId, page?.id, imageCacheBust]);

  // LAYER 1 (Static Base Canvas): Redraws ONLY when image, compare mode, or split changes
  useEffect(() => {
    const canvas = baseCanvasRef.current;
    if (!page || !canvas) return;
    if (canvas.width !== bufferW || canvas.height !== bufferH) {
      canvas.width = bufferW;
      canvas.height = bufferH;
    }
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const origImg = origImgRef.current;
    const cleanImg = cleanImgRef.current || origImg;
    const primaryImg = cleanImg || origImg;
    if (!primaryImg) {
      ctx.fillStyle = "#18181b";
      ctx.fillRect(0, 0, bufferW, bufferH);
      return;
    }

    const effectiveMode: CompareMode = peekOriginal ? "original" : compareMode;
    if (effectiveMode === "original") {
      ctx.drawImage(origImg || primaryImg, 0, 0, bufferW, bufferH);
      return;
    }
    if (effectiveMode === "cleaned" || effectiveMode === "translated") {
      ctx.drawImage(cleanImg || primaryImg, 0, 0, bufferW, bufferH);
      return;
    }
    if (effectiveMode === "split") {
      const splitX = Math.round(bufferW * splitRatio);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, bufferH);
      ctx.clip();
      ctx.drawImage(origImg || primaryImg, 0, 0, bufferW, bufferH);
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.rect(splitX, 0, bufferW - splitX, bufferH);
      ctx.clip();
      ctx.drawImage(cleanImg || primaryImg, 0, 0, bufferW, bufferH);
      ctx.restore();
    }
  }, [page?.id, bufferW, bufferH, compareMode, splitRatio, peekOriginal, imgVersion]);

  // LAYER 2 (Lightweight Burmese Text Overlay Canvas): Coalesced via rAF, never touches base image!
  useEffect(() => {
    const canvas = textCanvasRef.current;
    if (!page || !canvas) return;
    if (canvas.width !== bufferW || canvas.height !== bufferH) {
      canvas.width = bufferW;
      canvas.height = bufferH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const effectiveMode: CompareMode = peekOriginal ? "original" : compareMode;
    if (effectiveMode === "original" || effectiveMode === "cleaned") {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, bufferW, bufferH);
      return;
    }

    let cancelled = false;
    let rafId = 0;

    void ensureFontsLoaded().then(() => {
      if (cancelled) return;
      rafId = requestAnimationFrame(() => {
        if (cancelled) return;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, bufferW, bufferH);
        ctx.save();

        if (effectiveMode === "split") {
          const splitX = Math.round(bufferW * splitRatio);
          ctx.beginPath();
          ctx.rect(splitX, 0, bufferW - splitX, bufferH);
          ctx.clip();
        }

        ctx.scale(previewScale, previewScale);
        const pageBaseFontSize = computePageDialogueFontSize(ctx, visibleRegions, page.width);
        for (const reg of visibleRegions) {
          drawTextRegion(ctx, reg, page.width, pageBaseFontSize);
        }
        ctx.restore();
      });
    });

    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [page?.id, bufferW, bufferH, previewScale, visibleRegions, compareMode, splitRatio, peekOriginal]);

  const clientToImageCoords = (clientX: number, clientY: number) => {
    const canvas = baseCanvasRef.current;
    if (!canvas || !page) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / Math.max(1, rect.width)) * page.width,
      y: ((clientY - rect.top) / Math.max(1, rect.height)) * page.height,
    };
  };

  // Native non-passive wheel + laptop touchpad two-finger pinch-to-zoom + touch pinch handler.
  // Mounted at window capture phase for ctrl+wheel so WebView2 never hijacks touchpad pinch
  // to zoom the whole app UI, while zooming the manga canvas smoothly around the cursor.
  useEffect(() => {
    const onWindowWheel = (e: WheelEvent) => {
      const el = containerRef.current;
      const insideCanvas =
        el !== null && (e.target instanceof Node ? el.contains(e.target) : false);

      if (e.ctrlKey || e.metaKey) {
        // Windows precision touchpad two-finger pinch & Ctrl+Scroll both emit wheel+ctrlKey
        e.preventDefault();
        if (!el) return;
        setIsFocusing(false);
        let dy = e.deltaY;
        if (e.deltaMode === 1) dy *= 16;
        else if (e.deltaMode === 2) dy *= 100;
        const clamped = Math.max(-80, Math.min(80, dy));
        // Precision touchpad pinches emit smaller fractional deltaY ticks than mouse wheels;
        // boost fine-grained ticks slightly so two-finger pinching feels crisp and 1:1.
        const sensitivity = Math.abs(clamped) < 25 ? 0.015 : 0.0085;
        const factor = Math.exp(-clamped * sensitivity);
        applyZoom(zoomRef.current * factor, e.clientX, e.clientY);
        return;
      }

      if (insideCanvas) {
        e.preventDefault();
        setIsFocusing(false);
        const curPan = panRef.current;
        scheduleViewportUpdate(undefined, { x: curPan.x - e.deltaX, y: curPan.y - e.deltaY });
      }
    };

    // Direct 2-finger touch pinch (touchscreen laptops) & WebKit gesture events (macOS)
    const el = containerRef.current;
    let pinchStartDist = 0;
    let pinchStartZoom = zoomRef.current;
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        pinchStartDist = Math.max(1, Math.hypot(dx, dy));
        pinchStartZoom = zoomRef.current;
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchStartDist > 0) {
        e.preventDefault();
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        applyZoom(pinchStartZoom * (dist / pinchStartDist), midX, midY);
      }
    };
    const onTouchEnd = () => {
      pinchStartDist = 0;
    };

    let gestureStartZoom = zoomRef.current;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureStartZoom = zoomRef.current;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as Event & { scale?: number; clientX?: number; clientY?: number };
      if (typeof ge.scale === "number" && ge.scale > 0) {
        applyZoom(gestureStartZoom * ge.scale, ge.clientX, ge.clientY);
      }
    };

    window.addEventListener("wheel", onWindowWheel, { passive: false, capture: true });
    if (el) {
      el.addEventListener("touchstart", onTouchStart, { passive: false });
      el.addEventListener("touchmove", onTouchMove, { passive: false });
      el.addEventListener("touchend", onTouchEnd);
      el.addEventListener("gesturestart", onGestureStart, { passive: false });
      el.addEventListener("gesturechange", onGestureChange, { passive: false });
    }
    return () => {
      window.removeEventListener("wheel", onWindowWheel, true);
      if (el) {
        el.removeEventListener("touchstart", onTouchStart);
        el.removeEventListener("touchmove", onTouchMove);
        el.removeEventListener("touchend", onTouchEnd);
        el.removeEventListener("gesturestart", onGestureStart);
        el.removeEventListener("gesturechange", onGestureChange);
      }
    };
  }, [page?.id, applyZoom]);

  const handleStageMouseDown = (e: React.MouseEvent) => {
    if (!page) return;
    if (isFocusing) setIsFocusing(false);
    if (spaceDown || e.button === 1) {
      e.preventDefault();
      setDrag({
        kind: "pan",
        startX: e.clientX,
        startY: e.clientY,
        origPanX: panRef.current.x,
        origPanY: panRef.current.y,
      });
      return;
    }
    if (canvasTool === "draw_box" && e.button === 0) {
      const pt = clientToImageCoords(e.clientX, e.clientY);
      setDrag({
        kind: "draw",
        startImgX: pt.x,
        startImgY: pt.y,
        currentBox: { x: pt.x, y: pt.y, w: 1, h: 1 },
      });
      return;
    }
    if (canvasTool === "clean_brush" && e.button === 0) {
      e.preventDefault();
      if (applyingCleanupRef.current) return;
      const pt = clientToImageCoords(e.clientX, e.clientY);
      const effectiveMode: CleanupMode = e.altKey || altDown ? "restore" : cleanupMode;
      if (cleanupShape === "rect") {
        setDrag({
          kind: "clean_rect",
          mode: effectiveMode,
          startImgX: pt.x,
          startImgY: pt.y,
          currentBox: { x: pt.x, y: pt.y, w: 1, h: 1 },
        });
      } else {
        setDrag({
          kind: "brush",
          mode: effectiveMode,
          points: [{ x: pt.x, y: pt.y }],
        });
      }
      return;
    }
    selectRegion(null);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (canvasTool === "clean_brush" && cleanupShape === "brush" && !spaceDown && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      setBrushCursor({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    } else if (brushCursor) {
      setBrushCursor(null);
    }

    if (!drag || !page) return;
    if (drag.kind === "pan") {
      scheduleViewportUpdate(undefined, {
        x: drag.origPanX + (e.clientX - drag.startX),
        y: drag.origPanY + (e.clientY - drag.startY),
      });
      return;
    }
    if (drag.kind === "move") {
      const dx = (e.clientX - drag.startX) / zoomRef.current;
      const dy = (e.clientY - drag.startY) / zoomRef.current;
      pendingBoxDragRef.current = {
        pageId: page.id,
        regionId: drag.regionId,
        box: {
          x: Math.max(0, Math.min(page.width - drag.origBox.w, drag.origBox.x + dx)),
          y: Math.max(0, Math.min(page.height - drag.origBox.h, drag.origBox.y + dy)),
          w: drag.origBox.w,
          h: drag.origBox.h,
        },
      };
      if (!boxDragRafRef.current) {
        boxDragRafRef.current = requestAnimationFrame(() => {
          boxDragRafRef.current = 0;
          const p = pendingBoxDragRef.current;
          pendingBoxDragRef.current = null;
          if (p) updateRegion(p.pageId, p.regionId, { box: p.box }, false);
        });
      }
      return;
    }
    if (drag.kind === "resize") {
      const dx = (e.clientX - drag.startX) / zoomRef.current;
      const dy = (e.clientY - drag.startY) / zoomRef.current;
      const b = { ...drag.origBox };
      const minSize = 28;
      if (drag.handle.includes("e")) {
        b.w = Math.max(minSize, Math.min(page.width - drag.origBox.x, drag.origBox.w + dx));
      }
      if (drag.handle.includes("s")) {
        b.h = Math.max(minSize, Math.min(page.height - drag.origBox.y, drag.origBox.h + dy));
      }
      if (drag.handle.includes("w")) {
        const right = drag.origBox.x + drag.origBox.w;
        const nx = Math.max(0, Math.min(right - minSize, drag.origBox.x + dx));
        b.x = nx;
        b.w = right - nx;
      }
      if (drag.handle.includes("n")) {
        const bottom = drag.origBox.y + drag.origBox.h;
        const ny = Math.max(0, Math.min(bottom - minSize, drag.origBox.y + dy));
        b.y = ny;
        b.h = bottom - ny;
      }
      pendingBoxDragRef.current = { pageId: page.id, regionId: drag.regionId, box: b };
      if (!boxDragRafRef.current) {
        boxDragRafRef.current = requestAnimationFrame(() => {
          boxDragRafRef.current = 0;
          const p = pendingBoxDragRef.current;
          pendingBoxDragRef.current = null;
          if (p) updateRegion(p.pageId, p.regionId, { box: p.box }, false);
        });
      }
      return;
    }
    if (drag.kind === "draw" || drag.kind === "clean_rect") {
      const pt = clientToImageCoords(e.clientX, e.clientY);
      const x = Math.max(0, Math.min(drag.startImgX, pt.x));
      const y = Math.max(0, Math.min(drag.startImgY, pt.y));
      const w = Math.min(page.width - x, Math.abs(pt.x - drag.startImgX));
      const h = Math.min(page.height - y, Math.abs(pt.y - drag.startImgY));
      setDrag({ ...drag, currentBox: { x, y, w, h } });
      return;
    }
    if (drag.kind === "brush") {
      const pt = clientToImageCoords(e.clientX, e.clientY);
      const last = drag.points[drag.points.length - 1];
      const minDist = Math.max(2, brushDiameter * 0.14);
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= minDist) {
        setDrag({ ...drag, points: [...drag.points, { x: pt.x, y: pt.y }] });
      }
    }
  };

  const commitManualCleanup = async (
    payload: {
      shape: CleanupShape;
      mode: CleanupMode;
      points?: Array<{ x: number; y: number }>;
      radius?: number;
      box?: BoundingBox;
    }
  ) => {
    if (applyingCleanupRef.current) return;
    const st = useStudioStore.getState();
    const proj = st.project;
    const targetPageId = page?.id;
    if (!proj || !targetPageId) return;
    applyingCleanupRef.current = true;
    setApplyingCleanup(true);
    try {
      await st.flushPendingSave();
      const res = await engineApi.manualCleanup(proj.id, targetPageId, payload);
      const latestSt = useStudioStore.getState();
      const latestProj = latestSt.project;
      if (!latestProj || latestProj.id !== proj.id) return;
      if (latestSt.activePageId === targetPageId) {
        setCleanUndoDepth(res.undoDepth);
        setCleanRedoDepth(res.redoDepth);
      }
      const nextPages = latestProj.pages.map((p) => (p.id === targetPageId ? res.page : p));
      latestSt.setProjectFromServer({ ...latestProj, pages: nextPages }, true);
    } catch (err) {
      setPendingPreview(null);
      useStudioStore
        .getState()
        .showToast(err instanceof Error ? err.message : "Manual cleanup failed", "error");
    } finally {
      applyingCleanupRef.current = false;
      setApplyingCleanup(false);
    }
  };

  const handleMouseUp = () => {
    if (!drag || !page) return;
    if (drag.kind === "draw") {
      const b = drag.currentBox;
      if (b.w >= 24 && b.h >= 20) {
        addManualRegion(page.id, b);
        useStudioStore
          .getState()
          .showToast("Added manual text box. Click 'Clean Box' to erase English underneath.", "info");
      }
    } else if (drag.kind === "brush") {
      const pts = drag.points;
      if (pts.length > 0) {
        setPendingPreview({
          kind: "brush",
          mode: drag.mode,
          points: pts,
          diameter: brushDiameter,
        });
        void commitManualCleanup({
          shape: "brush",
          mode: drag.mode,
          points: pts,
          radius: Math.max(2, brushDiameter / 2),
        });
      }
    } else if (drag.kind === "clean_rect") {
      const b = drag.currentBox;
      if (b.w >= 4 && b.h >= 4) {
        setPendingPreview({ kind: "rect", mode: drag.mode, box: b });
        void commitManualCleanup({
          shape: "rect",
          mode: drag.mode,
          box: b,
        });
      }
    } else if (drag.kind === "move" || drag.kind === "resize") {
      if (boxDragRafRef.current) {
        cancelAnimationFrame(boxDragRafRef.current);
        boxDragRafRef.current = 0;
      }
      const pending = pendingBoxDragRef.current;
      pendingBoxDragRef.current = null;
      const finalBox =
        pending && pending.regionId === drag.regionId
          ? pending.box
          : page.regions.find((r) => r.id === drag.regionId)?.box;
      if (finalBox) {
        commitRegionBoxDrag(page.id, drag.regionId, drag.origBox, finalBox);
      }
    }
    setDrag(null);
  };

  const handleCleanSelected = async () => {
    const state = useStudioStore.getState();
    const proj = state.project;
    const targetPageId = page?.id;
    if (!proj || !targetPageId || !selectedRegion || cleaningBox) return;
    setCleaningBox(true);
    try {
      await state.flushPendingSave();
      const projToSave = useStudioStore.getState().project;
      if (!projToSave || projToSave.id !== proj.id) return;
      await engineApi.saveProject(projToSave);
      const res = await engineApi.cleanManualRegion(
        proj.id,
        targetPageId,
        selectedRegion.box,
        "auto",
        selectedRegion.id,
        true
      );
      const latestSt = useStudioStore.getState();
      const latestProj = latestSt.project;
      if (!latestProj || latestProj.id !== proj.id) return;
      if (latestSt.activePageId === targetPageId) {
        setCleanUndoDepth(res.undoDepth);
        setCleanRedoDepth(res.redoDepth);
      }
      const nextPages = latestProj.pages.map((p) => (p.id === targetPageId ? res.page : p));
      latestSt.setProjectFromServer({ ...latestProj, pages: nextPages }, true);
      latestSt.showToast(
        boxMovedFromCleaned
          ? "Restored old artwork and re-cleaned adjusted box."
          : "Re-cleaned text underneath selected box.",
        "success"
      );
    } catch (err) {
      useStudioStore
        .getState()
        .showToast(err instanceof Error ? err.message : "Failed to clean region", "error");
    } finally {
      setCleaningBox(false);
    }
  };
  handleCleanSelectedRef.current = handleCleanSelected;

  const handleRestoreSelectedArt = async () => {
    const state = useStudioStore.getState();
    const proj = state.project;
    const targetPageId = page?.id;
    if (!proj || !targetPageId || !selectedRegion) return;
    setCleaningBox(true);
    try {
      await state.flushPendingSave();
      const projToSave = useStudioStore.getState().project;
      if (!projToSave || projToSave.id !== proj.id) return;
      await engineApi.saveProject(projToSave);
      const res = await engineApi.restoreRegionArt(proj.id, targetPageId, selectedRegion.id);
      const latestSt = useStudioStore.getState();
      const latestProj = latestSt.project;
      if (!latestProj || latestProj.id !== proj.id) return;
      if (latestSt.activePageId === targetPageId) {
        setCleanUndoDepth(res.undoDepth);
        setCleanRedoDepth(res.redoDepth);
      }
      const nextPages = latestProj.pages.map((p) => (p.id === targetPageId ? res.page : p));
      latestSt.setProjectFromServer({ ...latestProj, pages: nextPages }, true);
      latestSt.showToast(
        "Restored original artwork under this box (kept Burmese text). Adjust box and click Re-Clean if needed.",
        "info"
      );
    } catch (err) {
      useStudioStore
        .getState()
        .showToast(err instanceof Error ? err.message : "Failed to restore artwork", "error");
    } finally {
      setCleaningBox(false);
    }
  };

  if (!projectId || !page) {
    return (
      <div className="flex-1 studio-canvas-bg flex items-center justify-center text-sm studio-muted">
        Select or upload a manga page to start editing.
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden relative">
      {/* Canvas Control Bar */}
      <div className="min-h-10 shrink-0 border-b studio-panel px-3 py-1.5 flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5 text-xs select-none">
        <div className="flex items-center gap-1 flex-wrap">
          <button
            type="button"
            aria-pressed={canvasTool === "select"}
            onClick={() => setCanvasTool("select")}
            title="Select & move text boxes (V)"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap ${
              canvasTool === "select"
                ? "bg-[var(--color-secondary)] text-[var(--color-brand-text)] font-semibold"
                : "studio-muted hover:text-[var(--color-foreground)]"
            }`}
          >
            <Cursor size={13} aria-hidden="true" />
            <span>Select</span>
          </button>
          <button
            type="button"
            aria-pressed={canvasTool === "draw_box"}
            onClick={() => setCanvasTool("draw_box")}
            title="Draw a new text box (A)"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap ${
              canvasTool === "draw_box"
                ? "bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] border border-[var(--color-brand)]/40 font-semibold"
                : "studio-muted hover:text-[var(--color-foreground)]"
            }`}
          >
            <PlusSquare size={13} aria-hidden="true" />
            <span>Add Box</span>
          </button>
          <button
            type="button"
            aria-pressed={canvasTool === "clean_brush"}
            onClick={() => setCanvasTool("clean_brush")}
            title="Manual Cleanup Tool: brush or drag rectangle to cover any uncleaned English text or restore original art (B)"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap ${
              canvasTool === "clean_brush"
                ? "bg-sky-500/15 text-sky-400 border border-sky-500/45 font-semibold"
                : "studio-muted hover:text-[var(--color-foreground)]"
            }`}
          >
            <Eraser size={13} aria-hidden="true" />
            <span>Clean Up</span>
          </button>

          <div className="h-4 w-px bg-[var(--color-border)] mx-0.5 shrink-0" />
          <select
            aria-label="Text detection scope"
            title="Choose whether to include vertical margin text or SFX & text on paper/signs outside speech bubbles"
            value={detectionScope}
            onChange={(e) => updatePrefs({ detectionScope: e.target.value as DetectionScope })}
            className="h-7 px-2.5 pr-7 rounded-md studio-input text-[11px] cursor-pointer shrink-0 w-auto min-w-[148px]"
          >
            <option value="bubbles_only">Dialogue Only</option>
            <option value="bubbles_and_margins">Dialogue + Margins</option>
            <option value="all_including_sfx">All + SFX & Signs</option>
          </select>
        </div>

        {/* Compare Modes & Zoom Controls */}
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <div
            role="group"
            aria-label="Canvas compare view"
            className="flex items-center gap-0.5 rounded-md border border-[var(--color-border)] bg-[var(--color-primary)] p-0.5 shrink-0"
          >
            {(
              [
                ["translated", "Translated", "View translated Burmese page (1)"],
                ["original", "Original", "View original English page (2, or hold O / 0 anytime)"],
                ["cleaned", "Cleaned", "View cleaned artwork without Burmese text (3)"],
                ["split", "Split", "Side-by-side split comparison slider (4)"],
              ] as [CompareMode, string, string][]
            ).map(([mode, label, tip]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={compareMode === mode}
                title={tip}
                onClick={() => setCompareMode(mode)}
                className={`px-2 py-0.5 rounded text-[11px] cursor-pointer transition-colors inline-flex items-center gap-1 whitespace-nowrap ${
                  compareMode === mode
                    ? "bg-[var(--color-secondary)] text-[var(--color-foreground)] font-semibold"
                    : "studio-muted hover:text-[var(--color-foreground)]"
                }`}
              >
                {mode === "split" && <SplitHorizontal size={12} aria-hidden="true" />}
                <span>{label}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-pressed={hideBoxes}
            onClick={() => setHideBoxes((v) => !v)}
            title={
              hideBoxes
                ? "Show bubble box outlines (H)"
                : "Hide bubble box outlines for clean visual check (H)"
            }
            aria-label={hideBoxes ? "Show bubble box outlines" : "Hide bubble box outlines"}
            className={`p-1 rounded border cursor-pointer transition-colors shrink-0 ${
              hideBoxes
                ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-brand-text)]"
                : "border-transparent hover:bg-[var(--color-secondary)] studio-muted hover:text-[var(--color-foreground)]"
            }`}
          >
            {hideBoxes ? <EyeSlash size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
          </button>

          {/* Zoom Controls */}
          <div className="flex items-center gap-0.5 shrink-0">
            <span
              title="Hold letter O or 0 to peek the original English page (works in both ENG & Myanmar keyboards)"
              className="text-[11px] studio-muted mr-1.5 hidden 2xl:inline-flex items-center gap-1 whitespace-nowrap"
            >
              <Eye size={12} aria-hidden="true" /> Hold O / 0: Original
            </span>
            <button
              type="button"
              onClick={() => applyZoom(zoomRef.current * 0.85)}
              title="Zoom out (- or Ctrl+-)"
              aria-label="Zoom out"
              className="p-1 rounded hover:bg-[var(--color-secondary)] studio-muted hover:text-[var(--color-foreground)] cursor-pointer transition-colors"
            >
              <MagnifyingGlassMinus size={14} aria-hidden="true" />
            </button>

            <div ref={zoomMenuRef} className="relative">
              <button
                type="button"
                onClick={openZoomMenu}
                aria-haspopup="dialog"
                aria-expanded={zoomMenuOpen}
                title="Click to type a custom zoom % or pick a zoom preset"
                className="min-w-[44px] h-6 px-1.5 rounded text-center text-[11px] font-mono hover:bg-[var(--color-secondary)] cursor-pointer transition-colors"
              >
                {Math.round(zoom * 100)}%
              </button>

              {zoomMenuOpen && (
                <div
                  role="dialog"
                  aria-label="Zoom percentage and presets"
                  className="absolute right-0 top-full mt-1.5 z-50 w-44 rounded-xl border studio-card shadow-2xl p-2 space-y-2 studio-enter"
                >
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      commitZoomInput();
                    }}
                    className="flex items-center gap-1"
                  >
                    <div className="relative flex-1">
                      <input
                        ref={zoomInputRef}
                        type="text"
                        inputMode="numeric"
                        aria-label="Custom zoom percentage"
                        value={zoomInput}
                        onChange={(e) => setZoomInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setZoomMenuOpen(false);
                          }
                        }}
                        placeholder="100"
                        className="w-full h-7 pl-2 pr-5 rounded-md studio-input font-mono text-xs"
                      />
                      <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] font-mono studio-muted pointer-events-none">
                        %
                      </span>
                    </div>
                    <button
                      type="submit"
                      className="h-7 px-2 rounded-md bg-[var(--color-brand)] text-zinc-950 font-semibold text-[11px] cursor-pointer hover:opacity-90 transition-opacity"
                    >
                      Set
                    </button>
                  </form>

                  <div className="grid grid-cols-2 gap-1 pt-1 border-t border-[var(--color-border)]">
                    <button
                      type="button"
                      onClick={() => {
                        fitToScreen();
                        setZoomMenuOpen(false);
                      }}
                      className="px-2 py-1 rounded-md border studio-surface hover:border-[var(--color-brand)] text-[11px] font-medium cursor-pointer transition-colors"
                    >
                      Fit Page
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        fitToWidth();
                        setZoomMenuOpen(false);
                      }}
                      className="px-2 py-1 rounded-md border studio-surface hover:border-[var(--color-brand)] text-[11px] font-medium cursor-pointer transition-colors"
                    >
                      Fit Width
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-1">
                    {[50, 75, 100, 125, 150, 200].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => {
                          applyZoom(pct / 100);
                          setZoomMenuOpen(false);
                        }}
                        className={`px-1.5 py-1 rounded-md text-[11px] font-mono cursor-pointer transition-colors ${
                          Math.round(zoom * 100) === pct
                            ? "bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] font-bold border border-[var(--color-brand)]/50"
                            : "hover:bg-[var(--color-secondary)] studio-muted hover:text-[var(--color-foreground)]"
                        }`}
                      >
                        {pct}%
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => applyZoom(zoomRef.current * 1.15)}
              title="Zoom in (+ or Ctrl++)"
              aria-label="Zoom in"
              className="p-1 rounded hover:bg-[var(--color-secondary)] studio-muted hover:text-[var(--color-foreground)] cursor-pointer transition-colors"
            >
              <MagnifyingGlassPlus size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={fitToScreen}
              title="Fit page to viewport (F or Ctrl+0)"
              aria-label="Fit to viewport"
              className="p-1 rounded hover:bg-[var(--color-secondary)] studio-muted hover:text-[var(--color-foreground)] cursor-pointer transition-colors"
            >
              <ArrowsOutSimple size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Selected Box Contextual Sub-Bar (keeps main toolbar spacious & overlap-free) */}
      {canvasTool !== "clean_brush" &&
        (selectedRegion || cleanUndoDepth > 0 || cleanRedoDepth > 0) && (
          <div className="shrink-0 border-b studio-panel px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs select-none">
            <div className="flex items-center gap-1.5 flex-wrap">
              {selectedRegion && (
                <>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] font-mono font-bold text-[10px]">
                    Box #{selectedIdx + 1}
                  </span>
                  <button
                    type="button"
                    disabled={cleaningBox}
                    onClick={() => void handleCleanSelected()}
                    title={
                      boxMovedFromCleaned
                        ? "Restore original artwork from previous box position and re-clean ONLY this adjusted box (R)"
                        : "Re-clean English text underneath this box (R)"
                    }
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border cursor-pointer disabled:opacity-50 transition-colors text-[11px] whitespace-nowrap ${
                      boxMovedFromCleaned
                        ? "border-sky-500/60 bg-sky-500/15 text-sky-400 font-semibold"
                        : "studio-surface hover:border-[var(--color-border-strong)]"
                    }`}
                  >
                    <Broom size={12} className="text-sky-400 shrink-0" aria-hidden="true" />
                    <span>
                      {cleaningBox
                        ? "Cleaning..."
                        : selectedRegion.cleanedBox
                        ? "Re-Clean Box"
                        : "Clean Box"}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={cleaningBox || !page.cleanedFile}
                    onClick={() => void handleRestoreSelectedArt()}
                    title="Restore original artwork/face under this box WITHOUT deleting the bubble or its Burmese text"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border studio-surface hover:border-emerald-500/50 hover:text-emerald-400 cursor-pointer disabled:opacity-40 transition-colors text-[11px] whitespace-nowrap"
                  >
                    <ArrowCounterClockwise size={12} className="shrink-0" aria-hidden="true" />
                    <span>Restore Art</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => useStudioStore.getState().splitRegion(page.id, selectedRegion.id)}
                    title="Split this box into 2 halves along its longer side (Ctrl+Z to undo)"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border studio-surface hover:border-[var(--color-border-strong)] cursor-pointer transition-colors text-[11px] whitespace-nowrap"
                  >
                    <Scissors size={12} aria-hidden="true" />
                    <span>Split</span>
                  </button>
                  {nearestNeighbor && (
                    <button
                      type="button"
                      onClick={() =>
                        useStudioStore
                          .getState()
                          .mergeRegions(page.id, selectedRegion.id, nearestNeighbor.id)
                      }
                      title={`Merge Box #${selectedIdx + 1} with nearest neighbor Box #${nearestNeighbor.num} (Ctrl+Z to undo)`}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border studio-surface hover:border-[var(--color-border-strong)] cursor-pointer transition-colors text-[11px] whitespace-nowrap"
                    >
                      <ArrowsMerge size={12} aria-hidden="true" />
                      <span>Merge #{nearestNeighbor.num}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void deleteRegionWithRestore(page.id, selectedRegion.id)}
                    title="Delete text box and restore original artwork (Del)"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border studio-surface hover:border-red-500/50 hover:text-red-500 cursor-pointer transition-colors text-[11px] whitespace-nowrap"
                  >
                    <Trash size={12} aria-hidden="true" />
                    <span>Delete</span>
                  </button>
                </>
              )}
            </div>

            {(cleanUndoDepth > 0 || cleanRedoDepth > 0) && (
              <div className="flex items-center gap-1">
                <span className="text-[10px] studio-muted mr-0.5">Cleanup:</span>
                <button
                  type="button"
                  disabled={cleanUndoDepth === 0 || applyingCleanup}
                  onClick={() => void handleUndoCleanup()}
                  aria-label="Undo last cleanup change"
                  title="Undo last cleanup change"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border studio-surface hover:border-[var(--color-border-strong)] disabled:opacity-35 cursor-pointer transition-colors text-[11px]"
                >
                  <ArrowCounterClockwise size={12} aria-hidden="true" />
                  <span>Undo{cleanUndoDepth > 0 ? ` (${cleanUndoDepth})` : ""}</span>
                </button>
                <button
                  type="button"
                  disabled={cleanRedoDepth === 0 || applyingCleanup}
                  onClick={() => void handleRedoCleanup()}
                  aria-label="Redo cleanup change"
                  title="Redo cleanup change"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border studio-surface hover:border-[var(--color-border-strong)] disabled:opacity-35 cursor-pointer transition-colors text-[11px]"
                >
                  <ArrowClockwise size={12} aria-hidden="true" />
                  <span>Redo{cleanRedoDepth > 0 ? ` (${cleanRedoDepth})` : ""}</span>
                </button>
              </div>
            )}
          </div>
        )}

      {/* Manual Cleanup Sub-Toolbar (visible when Clean Up tool is active) */}
      {canvasTool === "clean_brush" && (
        <div className="shrink-0 border-b studio-panel px-3 py-1.5 flex items-center justify-between gap-3 text-xs select-none flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            {/* Shape Toggle: Brush vs Rect */}
            <div
              role="group"
              aria-label="Cleanup shape"
              className="flex items-center gap-0.5 rounded-md border border-[var(--color-border)] bg-[var(--color-primary)] p-0.5"
            >
              <button
                type="button"
                aria-pressed={cleanupShape === "brush"}
                onClick={() => setCleanupShape("brush")}
                title="Freehand Brush — dab tiny specks or sweep along curved borders"
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] cursor-pointer transition-colors whitespace-nowrap ${
                  cleanupShape === "brush"
                    ? "bg-[var(--color-secondary)] text-[var(--color-foreground)] font-semibold"
                    : "studio-muted hover:text-[var(--color-foreground)]"
                }`}
              >
                <PaintBrush size={12} aria-hidden="true" />
                <span>Brush</span>
              </button>
              <button
                type="button"
                aria-pressed={cleanupShape === "rect"}
                onClick={() => setCleanupShape("rect")}
                title="Rectangle Wipe — drag a box to cover a vertical strip or block in one go"
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] cursor-pointer transition-colors whitespace-nowrap ${
                  cleanupShape === "rect"
                    ? "bg-[var(--color-secondary)] text-[var(--color-foreground)] font-semibold"
                    : "studio-muted hover:text-[var(--color-foreground)]"
                }`}
              >
                <Selection size={12} aria-hidden="true" />
                <span>Rect</span>
              </button>
            </div>

            {/* Fill Mode Toggle */}
            <div
              role="group"
              aria-label="Cleanup fill mode"
              className="flex items-center gap-0.5 rounded-md border border-[var(--color-border)] bg-[var(--color-primary)] p-0.5"
            >
              {(
                [
                  ["white", "White", "Pure #FFFFFF fill — crispest inside white speech bubbles"],
                  ["sample", "Match BG", "Auto-samples surrounding gray/off-white/black background color"],
                  ["inpaint", "Inpaint", "Blends surrounding screentone, hair, or gradient artwork"],
                  ["restore", "Restore", "Paints original uncleaned artwork pixels back in (or hold Alt)"],
                ] as [CleanupMode, string, string][]
              ).map(([m, label, tip]) => {
                const isActive = (altDown ? "restore" : cleanupMode) === m;
                return (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => setCleanupMode(m)}
                    title={tip}
                    className={`px-2 py-0.5 rounded text-[11px] cursor-pointer transition-colors whitespace-nowrap ${
                      isActive
                        ? m === "restore"
                          ? "bg-emerald-500/20 text-emerald-400 font-semibold"
                          : "bg-sky-500/20 text-sky-400 font-semibold"
                        : "studio-muted hover:text-[var(--color-foreground)]"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {/* Brush Size Slider (supports tiny 4px precision up to 240px) */}
            {cleanupShape === "brush" && (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] studio-muted">Size</span>
                <input
                  type="range"
                  aria-label="Cleanup brush size in pixels"
                  min={4}
                  max={240}
                  step={2}
                  value={brushDiameter}
                  onChange={(e) => setBrushDiameter(Number(e.target.value))}
                  className="w-24 accent-sky-400 cursor-pointer"
                />
                <span className="w-11 text-[11px] font-mono text-right">{brushDiameter}px</span>
              </div>
            )}

            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={cleanUndoDepth === 0 || applyingCleanup}
                onClick={() => void handleUndoCleanup()}
                title="Undo last cleanup stroke (Ctrl+Z)"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border studio-surface hover:border-[var(--color-border-strong)] disabled:opacity-40 cursor-pointer transition-colors text-[11px] whitespace-nowrap"
              >
                <ArrowCounterClockwise size={12} aria-hidden="true" />
                <span>Undo{cleanUndoDepth > 0 ? ` (${cleanUndoDepth})` : ""}</span>
              </button>
              <button
                type="button"
                disabled={cleanRedoDepth === 0 || applyingCleanup}
                onClick={() => void handleRedoCleanup()}
                title="Redo cleanup stroke (Ctrl+Y / Ctrl+Shift+Z)"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border studio-surface hover:border-[var(--color-border-strong)] disabled:opacity-40 cursor-pointer transition-colors text-[11px] whitespace-nowrap"
              >
                <ArrowClockwise size={12} aria-hidden="true" />
                <span>Redo{cleanRedoDepth > 0 ? ` (${cleanRedoDepth})` : ""}</span>
              </button>
            </div>
          </div>

          <span className="text-[11px] studio-muted hidden xl:inline whitespace-nowrap">
            {applyingCleanup
              ? "Applying cleanup..."
              : "Click/drag to clean • Alt: Restore • Ctrl+Z/Y: Undo/Redo • [ / ] Size"}
          </span>
        </div>
      )}

      {/* Live Job Progress Banner */}
      {jobActive && (
        <div className="shrink-0 bg-[var(--color-brand-soft)] border-b border-[var(--color-brand)]/35 px-4 py-1.5 flex items-center justify-between text-xs">
          <span className="text-[var(--color-brand-text)] font-medium truncate">
            {jobMessage || "Processing manga page..."}
          </span>
          <span className="text-[var(--color-brand-text)] font-mono text-[11px] shrink-0">
            {jobCompleted}/{jobTotal} pages
          </span>
        </div>
      )}

      {/* Interactive Stage */}
      <div
        ref={containerRef}
        onMouseDown={handleStageMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => {
          setBrushCursor(null);
          handleMouseUp();
        }}
        className={`flex-1 studio-canvas-bg overflow-hidden relative flex items-center justify-center touch-none ${
          spaceDown
            ? "cursor-grab"
            : canvasTool === "clean_brush" && cleanupShape === "brush"
            ? "cursor-none"
            : canvasTool === "draw_box" || canvasTool === "clean_brush"
            ? "cursor-crosshair"
            : "cursor-default"
        }`}
      >
        <div
          style={{
            width: page.width * zoom,
            height: page.height * zoom,
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0)`,
            boxShadow: "var(--shadow-studio)",
          }}
          className={`relative ring-1 ring-[var(--color-border-strong)] shrink-0 will-change-transform ${
            isFocusing ? "transition-transform duration-200 ease-out" : ""
          }`}
        >
          {/* Base manga image canvas (static between text edits) */}
          <canvas
            ref={baseCanvasRef}
            className="w-full h-full block pointer-events-none"
          />

          {/* Lightweight Burmese text overlay canvas */}
          <canvas
            ref={textCanvasRef}
            className="absolute inset-0 w-full h-full block pointer-events-none"
          />

          {compareMode === "split" && !peekOriginal && (
            <>
              <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-black/80 text-[10px] font-mono font-bold text-white tracking-wider pointer-events-none z-20">
                ORIGINAL (EN)
              </span>
              <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-amber-500 text-[10px] font-mono font-bold text-zinc-950 tracking-wider pointer-events-none z-20">
                TRANSLATED (MM)
              </span>
            </>
          )}

          {!peekOriginal && (!hideBoxes || drag?.kind === "draw") && compareMode !== "original" && (
            <div
              className={`absolute inset-0 ${
                canvasTool === "clean_brush" ? "pointer-events-none opacity-35" : ""
              }`}
            >
              {visibleRegions.map((reg, idx) => {
                const isSelected = reg.id === selectedRegionId;
                const isPulsing = reg.id === focusPulseId;
                return (
                  <div
                    key={reg.id}
                    onMouseDown={(e) => {
                      if (canvasTool !== "select" || spaceDown) return;
                      e.stopPropagation();
                      if (isFocusing) setIsFocusing(false);
                      selectRegion(reg.id, "canvas");
                      setDrag({
                        kind: "move",
                        regionId: reg.id,
                        startX: e.clientX,
                        startY: e.clientY,
                        origBox: { ...reg.box },
                      });
                    }}
                    onDoubleClick={(e) => {
                      if (canvasTool !== "select" || spaceDown) return;
                      e.stopPropagation();
                      setDrag(null);
                      focusBurmeseInputById(reg.id);
                    }}
                    style={{
                      left: reg.box.x * zoom,
                      top: reg.box.y * zoom,
                      width: reg.box.w * zoom,
                      height: reg.box.h * zoom,
                    }}
                    className={`absolute rounded-sm ${
                      isSelected
                        ? isPulsing
                          ? "ring-4 ring-amber-400 bg-amber-400/20 cursor-move z-20 transition-all duration-300"
                          : "ring-2 ring-amber-400 bg-amber-400/5 cursor-move z-20"
                        : "ring-1 ring-sky-400/50 hover:ring-amber-300/85 cursor-pointer z-10"
                    }`}
                  >
                    <span
                      className={`absolute -top-5 left-0 px-1.5 py-0.2 rounded text-[10px] font-mono font-bold leading-4 ${
                        isSelected
                          ? "bg-amber-400 text-zinc-950"
                          : "bg-zinc-900/90 text-zinc-100 border border-zinc-700"
                      }`}
                    >
                      #{idx + 1}
                    </span>

                    {isSelected &&
                      (["nw", "ne", "sw", "se"] as const).map((handle) => (
                        <div
                          key={handle}
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            setDrag({
                              kind: "resize",
                              regionId: reg.id,
                              handle,
                              startX: e.clientX,
                              startY: e.clientY,
                              origBox: { ...reg.box },
                            });
                          }}
                          className={`absolute w-2.5 h-2.5 rounded-full bg-amber-400 border border-zinc-950 ${
                            handle === "nw"
                              ? "-top-1.5 -left-1.5 cursor-nwse-resize"
                              : handle === "ne"
                              ? "-top-1.5 -right-1.5 cursor-nesw-resize"
                              : handle === "sw"
                              ? "-bottom-1.5 -left-1.5 cursor-nesw-resize"
                              : "-bottom-1.5 -right-1.5 cursor-nwse-resize"
                          }`}
                        />
                      ))}
                  </div>
                );
              })}

              {drag?.kind === "draw" && (
                <div
                  style={{
                    left: drag.currentBox.x * zoom,
                    top: drag.currentBox.y * zoom,
                    width: drag.currentBox.w * zoom,
                    height: drag.currentBox.h * zoom,
                  }}
                  className="absolute border-2 border-dashed border-amber-400 bg-amber-400/15 pointer-events-none z-30"
                />
              )}
            </div>
          )}

          {/* Live 60fps Manual Cleanup Stroke / Rect Preview Overlay */}
          {(() => {
            const activeBrush =
              drag?.kind === "brush"
                ? { points: drag.points, mode: drag.mode, diameter: brushDiameter }
                : pendingPreview?.kind === "brush"
                ? pendingPreview
                : null;
            const activeRect =
              drag?.kind === "clean_rect"
                ? { box: drag.currentBox, mode: drag.mode }
                : pendingPreview?.kind === "rect"
                ? pendingPreview
                : null;

            return (
              <>
                {activeBrush && activeBrush.points.length > 0 && (
                  <svg
                    viewBox={`0 0 ${page.width} ${page.height}`}
                    className="absolute inset-0 w-full h-full pointer-events-none z-30"
                  >
                    {activeBrush.points.length === 1 ? (
                      <circle
                        cx={activeBrush.points[0].x}
                        cy={activeBrush.points[0].y}
                        r={Math.max(2, activeBrush.diameter / 2)}
                        fill={
                          activeBrush.mode === "white"
                            ? "rgba(255,255,255,0.92)"
                            : activeBrush.mode === "restore"
                            ? "rgba(16,185,129,0.35)"
                            : "rgba(56,189,248,0.42)"
                        }
                        stroke={
                          activeBrush.mode === "restore"
                            ? "rgba(16,185,129,0.9)"
                            : "rgba(56,189,248,0.85)"
                        }
                        strokeWidth={Math.max(1, 1.5 / zoom)}
                      />
                    ) : (
                      <polyline
                        fill="none"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={Math.max(4, activeBrush.diameter)}
                        stroke={
                          activeBrush.mode === "white"
                            ? "rgba(255,255,255,0.92)"
                            : activeBrush.mode === "restore"
                            ? "rgba(16,185,129,0.38)"
                            : "rgba(56,189,248,0.45)"
                        }
                        points={activeBrush.points.map((p) => `${p.x},${p.y}`).join(" ")}
                      />
                    )}
                  </svg>
                )}

                {activeRect && (
                  <div
                    style={{
                      left: activeRect.box.x * zoom,
                      top: activeRect.box.y * zoom,
                      width: activeRect.box.w * zoom,
                      height: activeRect.box.h * zoom,
                    }}
                    className={`absolute border-2 border-dashed pointer-events-none z-30 ${
                      activeRect.mode === "white"
                        ? "border-sky-400 bg-white/85"
                        : activeRect.mode === "restore"
                        ? "border-emerald-400 bg-emerald-400/20"
                        : "border-sky-400 bg-sky-400/25"
                    }`}
                  />
                )}
              </>
            );
          })()}

          {compareMode === "split" && !peekOriginal && (
            <div
              role="slider"
              tabIndex={0}
              aria-label="Original vs translated split comparison position"
              aria-valuemin={5}
              aria-valuemax={95}
              aria-valuenow={Math.round(splitRatio * 100)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  setSplitRatio(splitRatio - 0.04);
                } else if (e.key === "ArrowRight") {
                  e.preventDefault();
                  setSplitRatio(splitRatio + 0.04);
                }
              }}
              style={{ left: `${splitRatio * 100}%` }}
              onMouseDown={(e) => {
                e.stopPropagation();
                const canvas = baseCanvasRef.current;
                if (!canvas) return;
                const rect = canvas.getBoundingClientRect();
                const onMove = (ev: MouseEvent) => {
                  setSplitRatio((ev.clientX - rect.left) / Math.max(1, rect.width));
                };
                const onUp = () => {
                  window.removeEventListener("mousemove", onMove);
                  window.removeEventListener("mouseup", onUp);
                };
                window.addEventListener("mousemove", onMove);
                window.addEventListener("mouseup", onUp);
              }}
              className="absolute top-0 bottom-0 w-0.5 bg-amber-400 cursor-ew-resize z-30"
            >
              <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-6 h-10 rounded-full bg-amber-400 text-zinc-950 flex items-center justify-center shadow-lg">
                <SplitHorizontal size={14} weight="bold" aria-hidden="true" />
              </div>
            </div>
          )}
        </div>

        {/* Live Scaled Circular Brush Cursor Ring */}
        {canvasTool === "clean_brush" && cleanupShape === "brush" && !spaceDown && brushCursor && (
          <div
            style={{
              left: brushCursor.x,
              top: brushCursor.y,
              width: Math.max(8, brushDiameter * zoom),
              height: Math.max(8, brushDiameter * zoom),
              transform: "translate(-50%, -50%)",
            }}
            className={`absolute rounded-full pointer-events-none z-40 border-[1.5px] shadow-[0_0_0_1px_rgba(0,0,0,0.65)] ${
              altDown || cleanupMode === "restore"
                ? "border-emerald-400 bg-emerald-400/10"
                : cleanupMode === "white"
                ? "border-white bg-white/15"
                : "border-sky-400 bg-sky-400/15"
            }`}
          />
        )}

        {selectedRegion && canvasTool !== "clean_brush" && (
          <div className="absolute bottom-3 left-3 px-2.5 py-1 rounded-lg border studio-card shadow-lg text-[11px] flex items-center gap-2 pointer-events-none">
            <span className="font-mono font-bold text-[var(--color-brand-text)]">
              Box #{selectedIdx + 1}
            </span>
            <span className="studio-muted">•</span>
            <span className="font-mono studio-muted">
              {Math.round(selectedRegion.box.w)}×{Math.round(selectedRegion.box.h)}px
            </span>
            <span className="studio-muted">•</span>
            <span>{selectedRegion.style.fontFamily}</span>
            <span className="studio-muted hidden sm:inline">• Arrow keys nudge</span>
          </div>
        )}
      </div>
    </div>
  );
};
