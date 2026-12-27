import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowsClockwise,
  BookBookmark,
  CheckCircle,
  Eye,
  Funnel,
  MagnifyingGlass,
  PaintBrush,
  Plus,
  SkipForward,
  TextAlignCenter,
  TextAlignLeft,
  TextAlignRight,
  TextB,
  TextItalic,
  Translate,
  Trash,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { getRegionQaIssues, type QaIssue } from "@/lib/qa/regionQa";
import { engineApi } from "@/services/api";
import { useStudioStore } from "@/stores/useStudioStore";
import {
  MYANMAR_FONTS,
  type GlossaryEntry,
  type TextRegion,
  type TranslationTone,
} from "@/types";

interface RegionCardProps {
  pageId: string;
  reg: TextRegion;
  idx: number;
  isSelected: boolean;
  isBusy: boolean;
  qaIssues: QaIssue[];
  onSelect: (regionId: string) => void;
  onStepBubble: (regionId: string, delta: 1 | -1) => void;
  onUpdate: (pageId: string, regionId: string, patch: Partial<TextRegion>) => void;
  onRetranslate: (regionId: string, useVision: boolean) => void;
  onDelete: (pageId: string, regionId: string) => void;
}

const RegionTranslationCard = React.memo<RegionCardProps>(
  ({
    pageId,
    reg,
    idx,
    isSelected,
    isBusy,
    qaIssues,
    onSelect,
    onStepBubble,
    onUpdate,
    onRetranslate,
    onDelete,
  }) => {
    return (
      <div
        data-region-id={reg.id}
        onClick={() => onSelect(reg.id)}
        style={{
          contentVisibility: "auto",
          containIntrinsicSize: "310px 218px",
        }}
        className={`rounded-xl border p-2.5 transition-colors cursor-pointer contain-[layout_style_paint] ${
          isSelected
            ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)]/50"
            : qaIssues.some((q) => q.severity === "error")
            ? "studio-card border-red-500/45 hover:border-red-400"
            : "studio-card hover:border-[var(--color-border-strong)]"
        }`}
      >
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold shrink-0 ${
                isSelected
                  ? "bg-amber-400 text-zinc-950"
                  : "bg-[var(--color-secondary)] text-[var(--color-foreground)]"
              }`}
            >
              #{idx + 1}
            </span>
            <span className="text-[10px] uppercase tracking-wider studio-muted truncate">
              {reg.regionType}
            </span>
            {qaIssues.slice(0, 2).map((issue) => (
              <span
                key={issue.code}
                title={issue.detail}
                className={`text-[10px] px-1.5 py-0.5 rounded font-medium whitespace-nowrap ${
                  issue.severity === "error"
                    ? "bg-red-500/15 text-red-400 border border-red-500/30"
                    : "bg-[var(--color-brand-soft)] text-[var(--color-brand-text)]"
                }`}
              >
                {issue.label}
              </span>
            ))}
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              disabled={isBusy}
              onClick={(e) => {
                e.stopPropagation();
                onRetranslate(reg.id, false);
              }}
              aria-label={`Re-translate bubble ${idx + 1}`}
              title="Re-translate this bubble with current provider & reasoning speed"
              className="p-1.5 rounded studio-muted hover:text-[var(--color-brand-text)] hover:bg-[var(--color-secondary)] disabled:opacity-40 cursor-pointer transition-colors"
            >
              <ArrowsClockwise
                size={13}
                className={isBusy ? "animate-spin" : ""}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={(e) => {
                e.stopPropagation();
                onRetranslate(reg.id, true);
              }}
              aria-label={`Vision OCR bubble ${idx + 1}`}
              title="Vision-LLM OCR + translate crop (for stylized comic fonts)"
              className="p-1.5 rounded studio-muted hover:text-sky-500 hover:bg-[var(--color-secondary)] disabled:opacity-40 cursor-pointer transition-colors"
            >
              <Eye size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDelete(pageId, reg.id);
              }}
              aria-label={`Delete bubble ${idx + 1} and restore original artwork`}
              title="Delete bubble & restore original artwork"
              className="p-1.5 rounded studio-muted hover:text-red-500 hover:bg-red-500/10 cursor-pointer transition-colors"
            >
              <Trash size={13} aria-hidden="true" />
            </button>
          </div>
        </div>

        <label className="block text-[10px] studio-muted mb-0.5">English OCR</label>
        <textarea
          rows={2}
          value={reg.englishText}
          onClick={(e) => e.stopPropagation()}
          onFocus={() => {
            if (!isSelected) onSelect(reg.id);
          }}
          onChange={(e) => onUpdate(pageId, reg.id, { englishText: e.target.value })}
          placeholder="Detected English text..."
          className="w-full rounded-md studio-input px-2 py-1.5 text-xs resize-none mb-2"
        />

        <div className="flex items-center justify-between mb-0.5">
          <label className="text-[10px] font-semibold text-[var(--color-brand-text)]">
            Burmese (Myanmar Unicode)
          </label>
          <span className="text-[10px] font-mono studio-muted">{reg.burmeseText.length} chars</span>
        </div>
        <textarea
          data-burmese-input={reg.id}
          rows={3}
          value={reg.burmeseText}
          onClick={(e) => e.stopPropagation()}
          onFocus={() => {
            if (!isSelected) onSelect(reg.id);
          }}
          onKeyDown={(e) => {
            if (e.key === "Tab") {
              e.preventDefault();
              onStepBubble(reg.id, e.shiftKey ? -1 : 1);
            }
          }}
          onChange={(e) => onUpdate(pageId, reg.id, { burmeseText: e.target.value })}
          placeholder="မြန်မာဘာသာပြန် ရေးထည့်ပါ..."
          className="w-full rounded-md studio-input px-2.5 py-2 text-sm font-myanmar resize-y"
        />
      </div>
    );
  }
);

RegionTranslationCard.displayName = "RegionTranslationCard";

export const RightInspector: React.FC = () => {
  const hasProject = useStudioStore((s) => Boolean(s.project));
  const activePageId = useStudioStore((s) => s.activePageId);
  // Defer only page-switch ID by 1 frame so clicking a new page reveals the image instantly,
  // while typing edits on the active page stay synchronous (preventing cursor jumps in textareas).
  const deferredPageId = useDeferredValue(activePageId);
  const page = useStudioStore((s) =>
    s.project?.pages.find((p) => p.id === deferredPageId) ?? null
  );
  const projectTone = useStudioStore((s) => s.project?.tone ?? "colloquial");
  const projectGlossary = useStudioStore((s) => s.project?.glossary ?? []);
  const projectKeepNames = useStudioStore(
    (s) => s.project?.keepNamesInEnglish ?? s.prefs.keepNamesInEnglish ?? false
  );
  const projectSeriesId = useStudioStore((s) => s.project?.seriesGlossaryId ?? null);
  const seriesGlossaries = useStudioStore((s) => s.seriesGlossaries);
  const selectedRegionId = useStudioStore((s) => s.selectedRegionId);
  const selectionSource = useStudioStore((s) => s.selectionSource);
  const selectionSeq = useStudioStore((s) => s.selectionSeq);
  const rightTab = useStudioStore((s) => s.rightTab);

  const selectRegion = useStudioStore((s) => s.selectRegion);
  const setActivePage = useStudioStore((s) => s.setActivePage);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const setRightTab = useStudioStore((s) => s.setRightTab);
  const updateRegion = useStudioStore((s) => s.updateRegion);
  const updateRegionStyle = useStudioStore((s) => s.updateRegionStyle);
  const applyStyleToPage = useStudioStore((s) => s.applyStyleToPage);
  const applyStyleToChapter = useStudioStore((s) => s.applyStyleToChapter);
  const deleteRegionWithRestore = useStudioStore((s) => s.deleteRegionWithRestore);
  const setTone = useStudioStore((s) => s.setTone);
  const setKeepNamesInEnglish = useStudioStore((s) => s.setKeepNamesInEnglish);
  const setSeriesGlossaryId = useStudioStore((s) => s.setSeriesGlossaryId);
  const setGlossary = useStudioStore((s) => s.setGlossary);
  const createSeriesGlossary = useStudioStore((s) => s.createSeriesGlossary);
  const saveSeriesGlossary = useStudioStore((s) => s.saveSeriesGlossary);
  const deleteSeriesGlossary = useStudioStore((s) => s.deleteSeriesGlossary);
  const replaceTextInProject = useStudioStore((s) => s.replaceTextInProject);

  const [busyRegionId, setBusyRegionId] = useState<string | null>(null);
  const [issuesOnly, setIssuesOnly] = useState(false);

  // Chapter-wide Find & Replace state
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceValue, setReplaceValue] = useState("");
  const [findField, setFindField] = useState<"burmese" | "english">("burmese");
  const [findScope, setFindScope] = useState<"chapter" | "page">("chapter");
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);

  // Series Glossary creation state
  const [creatingSeries, setCreatingSeries] = useState(false);
  const [newSeriesName, setNewSeriesName] = useState("");
  const pendingFocusIdRef = useRef<string | null>(null);

  const linkedSeries = useMemo(
    () => seriesGlossaries.find((sg) => sg.id === projectSeriesId) || null,
    [seriesGlossaries, projectSeriesId]
  );

  const regions = useMemo(
    () => (page?.regions || []).filter((r) => !r.deleted),
    [page?.regions]
  );

  const qaMap = useMemo(() => {
    const map = new Map<string, QaIssue[]>();
    for (const r of regions) {
      map.set(r.id, getRegionQaIssues(r, projectKeepNames));
    }
    return map;
  }, [regions, projectKeepNames]);

  const flaggedRegions = useMemo(
    () => regions.filter((r) => (qaMap.get(r.id)?.length || 0) > 0),
    [regions, qaMap]
  );

  const displayedRegions = useMemo(
    () => (issuesOnly ? flaggedRegions : regions),
    [issuesOnly, flaggedRegions, regions]
  );

  const findMatchSummary = useMemo(() => {
    if (!findOpen || !findQuery) return { count: 0, pageCount: 0 };
    const proj = useStudioStore.getState().project;
    if (!proj) return { count: 0, pageCount: 0 };
    const escaped = findQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, findCaseSensitive ? "g" : "gi");
    let count = 0;
    const pages = new Set<string>();
    for (const pg of proj.pages) {
      if (findScope === "page" && pg.id !== activePageId) continue;
      for (const r of pg.regions) {
        if (r.deleted) continue;
        const val = findField === "burmese" ? r.burmeseText : r.englishText;
        const m = val.match(regex);
        if (m && m.length > 0) {
          count += m.length;
          pages.add(pg.id);
        }
      }
    }
    return { count, pageCount: pages.size };
  }, [findOpen, findQuery, findField, findScope, findCaseSensitive, activePageId, page?.regions]);

  const selectedRegion = useMemo(
    () => regions.find((r) => r.id === selectedRegionId) || regions[0] || null,
    [regions, selectedRegionId]
  );

  const focusBurmeseInput = useCallback((regionId: string) => {
    requestAnimationFrame(() => {
      const container = listContainerRef.current;
      if (!container) return;
      const safeId =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(regionId)
          : regionId.replace(/"/g, '\\"');
      const cardEl = container.querySelector(`[data-region-id="${safeId}"]`) as HTMLElement | null;
      const prefersReduced =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      cardEl?.scrollIntoView({
        behavior: prefersReduced ? "auto" : "smooth",
        block: "center",
      });
      const inputEl = container.querySelector(
        `[data-burmese-input="${safeId}"]`
      ) as HTMLTextAreaElement | null;
      if (inputEl) {
        inputEl.focus({ preventScroll: true });
        inputEl.select();
      }
    });
  }, []);

  // If Next Issue jumped to another page, focus the target bubble once that page mounts
  useEffect(() => {
    const pendingId = pendingFocusIdRef.current;
    if (!pendingId || !page) return;
    if (page.regions.some((r) => r.id === pendingId && !r.deleted)) {
      pendingFocusIdRef.current = null;
      selectRegion(pendingId, "inspector");
      focusBurmeseInput(pendingId);
    }
  }, [page, selectRegion, focusBurmeseInput]);

  // Global keyboard shortcut: Ctrl+H opens Find & Replace (page flip handled centrally in InteractiveCanvas)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const st = useStudioStore.getState();
      if (st.settingsOpen || st.exportOpen || st.shortcutsOpen) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === "KeyH" || e.key.toLowerCase() === "h")) {
        e.preventDefault();
        setRightTab("translations");
        setFindOpen((v) => !v);
      } else if (e.key === "Escape" && findOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setFindOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [setRightTab, findOpen]);

  // Keyboard-first Tab / Shift+Tab bubble-to-bubble proofreading
  const handleStepBubble = useCallback(
    (currentId: string, delta: 1 | -1) => {
      const list = displayedRegions;
      if (!list.length) return;
      const curIdx = list.findIndex((r) => r.id === currentId);
      const nextIdx = curIdx === -1 ? 0 : (curIdx + delta + list.length) % list.length;
      const target = list[nextIdx];
      if (!target) return;
      selectRegion(target.id, "inspector");
      focusBurmeseInput(target.id);
    },
    [displayedRegions, selectRegion, focusBurmeseInput]
  );

  // Jump straight to the next QA-flagged bubble across the current page or entire chapter!
  const handleJumpNextIssue = useCallback(() => {
    const st = useStudioStore.getState();
    const proj = st.project;
    if (!proj || !proj.pages.length) return;
    const keepNames = Boolean(proj.keepNamesInEnglish ?? st.prefs.keepNamesInEnglish);

    const orderedHits: Array<{ pageId: string; regionId: string }> = [];
    for (const pg of proj.pages) {
      if (pg.excluded) continue;
      for (const r of pg.regions) {
        if (r.deleted) continue;
        if (getRegionQaIssues(r, keepNames).length > 0) {
          orderedHits.push({ pageId: pg.id, regionId: r.id });
        }
      }
    }

    if (orderedHits.length === 0) {
      st.showToast("All bubbles look clean across this chapter!", "success");
      return;
    }

    const curIdx = orderedHits.findIndex(
      (h) => h.pageId === st.activePageId && h.regionId === st.selectedRegionId
    );
    let nextHit = orderedHits[0];
    if (curIdx !== -1) {
      nextHit = orderedHits[(curIdx + 1) % orderedHits.length];
    } else {
      const curPageIdx = proj.pages.findIndex((p) => p.id === st.activePageId);
      const onOrAfter = orderedHits.find(
        (h) => proj.pages.findIndex((p) => p.id === h.pageId) >= curPageIdx
      );
      if (onOrAfter) nextHit = onOrAfter;
    }

    setRightTab("translations");
    if (nextHit.pageId === st.activePageId) {
      selectRegion(nextHit.regionId, "inspector");
      focusBurmeseInput(nextHit.regionId);
    } else {
      pendingFocusIdRef.current = nextHit.regionId;
      setActivePage(nextHit.pageId);
    }
  }, [selectRegion, setActivePage, setRightTab, focusBurmeseInput]);

  const handleSelectFromInspector = useCallback(
    (regionId: string) => {
      selectRegion(regionId, "inspector");
    },
    [selectRegion]
  );

  // Two-way sync: clicking a bubble (#16) on the manga canvas smoothly scrolls the
  // right translation panel directly to card #16.
  useEffect(() => {
    if (selectionSource !== "canvas" || !selectedRegionId || rightTab !== "translations") {
      return;
    }
    const rafId = requestAnimationFrame(() => {
      const container = listContainerRef.current;
      if (!container) return;
      const safeId =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(selectedRegionId)
          : selectedRegionId.replace(/"/g, '\\"');
      const cardEl = container.querySelector(`[data-region-id="${safeId}"]`) as HTMLElement | null;
      if (!cardEl) return;
      const prefersReduced =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      cardEl.scrollIntoView({
        behavior: prefersReduced ? "auto" : "smooth",
        block: "center",
      });
    });
    return () => cancelAnimationFrame(rafId);
  }, [selectedRegionId, selectionSeq, selectionSource, rightTab, page?.id]);

  const handleRegionChange = useCallback(
    (pageId: string, regionId: string, patch: Partial<TextRegion>) => {
      updateRegion(pageId, regionId, patch, true);
    },
    [updateRegion]
  );

  const handleRetranslate = useCallback(async (regionId: string, useVision = false) => {
    const state = useStudioStore.getState();
    const proj = state.project;
    const pg = proj?.pages.find((p) => p.id === state.activePageId);
    const reg = pg?.regions.find((r) => r.id === regionId);
    if (!proj || !pg || !reg) return;

    setBusyRegionId(regionId);
    try {
      await engineApi.saveProject(proj);
      const translator = await state.buildActiveTranslatorConfig();
      const updated = await engineApi.retranslateRegion(
        proj.id,
        pg.id,
        regionId,
        translator,
        reg.englishText,
        useVision
      );
      state.updateRegion(
        pg.id,
        regionId,
        {
          englishText: updated.englishText,
          burmeseText: updated.burmeseText,
          needsVisionFallback: updated.needsVisionFallback,
        },
        true
      );
      state.showToast(
        useVision ? "Vision OCR + translation updated." : "Bubble re-translated.",
        "success"
      );
    } catch (err) {
      state.showToast(err instanceof Error ? err.message : "Re-translation failed", "error");
    } finally {
      setBusyRegionId(null);
    }
  }, []);

  const handleDeleteRegion = useCallback(
    (pageId: string, regionId: string) => {
      void deleteRegionWithRestore(pageId, regionId);
    },
    [deleteRegionWithRestore]
  );

  const togglePageReviewed = useCallback(() => {
    if (!activePageId) return;
    useStudioStore.getState().applyProjectMutation((draft) => {
      const target = draft.pages.find((p) => p.id === activePageId);
      if (target) {
        target.status = target.status === "done" ? "review" : "done";
      }
    }, false);
  }, [activePageId]);

  if (!hasProject) return null;

  return (
    <aside className="w-[348px] shrink-0 border-l studio-panel flex flex-col overflow-hidden">
      {/* Tab Header */}
      <div
        role="tablist"
        aria-label="Inspector tabs"
        className="h-10 shrink-0 border-b border-[var(--color-border)] px-2 flex items-center gap-1 select-none"
      >
        {(
          [
            ["translations", "Translations", Translate],
            ["style", "Burmese Style", PaintBrush],
            ["glossary", "Glossary", BookBookmark],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            role="tab"
            aria-selected={rightTab === id}
            type="button"
            onClick={() => setRightTab(id)}
            className={`flex-1 h-7 rounded-md text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
              rightTab === id
                ? "bg-[var(--color-secondary)] text-[var(--color-brand-text)] font-semibold"
                : "studio-muted hover:text-[var(--color-foreground)]"
            }`}
          >
            <Icon size={14} className="shrink-0" aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* TAB 1: Side-by-Side Translations */}
      {rightTab === "translations" && (
        <div className="flex-1 flex flex-col overflow-hidden">
          {page && (
            <div className="px-3 py-2 border-b border-[var(--color-border)] space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="studio-muted">
                  {regions.length} bubble{regions.length === 1 ? "" : "s"}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={findOpen}
                    onClick={() => setFindOpen((v) => !v)}
                    title="Find & Replace across page or chapter (Ctrl+H)"
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] border cursor-pointer transition-colors whitespace-nowrap ${
                      findOpen
                        ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] font-semibold"
                        : "studio-surface hover:border-[var(--color-border-strong)]"
                    }`}
                  >
                    <MagnifyingGlass size={12} aria-hidden="true" />
                    <span>Find</span>
                  </button>
                  <button
                    type="button"
                    onClick={togglePageReviewed}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                      page.status === "done"
                        ? "bg-emerald-500/15 text-emerald-500 border border-emerald-500/40"
                        : "border studio-surface hover:border-[var(--color-border-strong)]"
                    }`}
                  >
                    <CheckCircle
                      size={13}
                      weight={page.status === "done" ? "fill" : "regular"}
                      aria-hidden="true"
                    />
                    <span>{page.status === "done" ? "Reviewed" : "Mark Reviewed"}</span>
                  </button>
                </div>
              </div>

              {/* QA Filter & Quick Proofreading Bar */}
              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  aria-pressed={issuesOnly}
                  onClick={() => setIssuesOnly((v) => !v)}
                  title="Filter list to only bubbles with QA warnings (Low OCR, Empty, Script Leak, Untranslated, Tight Fit)"
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] border cursor-pointer transition-colors whitespace-nowrap ${
                    issuesOnly
                      ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] font-semibold"
                      : flaggedRegions.length > 0
                      ? "border-amber-500/35 bg-amber-500/10 text-amber-400 hover:border-amber-400"
                      : "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                  }`}
                >
                  {flaggedRegions.length > 0 ? (
                    <WarningCircle size={12} aria-hidden="true" />
                  ) : (
                    <Funnel size={12} aria-hidden="true" />
                  )}
                  <span>
                    {flaggedRegions.length > 0
                      ? `${flaggedRegions.length} issue${flaggedRegions.length === 1 ? "" : "s"}`
                      : "All clear"}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleJumpNextIssue}
                  title="Jump to next flagged bubble across the chapter (also press Tab inside Burmese boxes to step bubble-by-bubble)"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] border studio-surface hover:border-[var(--color-border-strong)] cursor-pointer transition-colors whitespace-nowrap"
                >
                  <SkipForward size={12} aria-hidden="true" />
                  <span>Next Issue</span>
                </button>
              </div>

              {/* Collapsible Chapter-Wide Find & Replace Bar */}
              {findOpen && (
                <div className="rounded-lg border studio-card p-2 space-y-2">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-semibold">Find & Replace</span>
                    <button
                      type="button"
                      onClick={() => setFindOpen(false)}
                      aria-label="Close Find and Replace"
                      className="p-0.5 studio-muted hover:text-[var(--color-foreground)] cursor-pointer"
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    <input
                      type="text"
                      value={findQuery}
                      onChange={(e) => setFindQuery(e.target.value)}
                      placeholder={
                        findField === "burmese"
                          ? "Find Burmese text (e.g. အခိုင်)..."
                          : "Find English OCR text..."
                      }
                      className="w-full h-7 px-2 rounded studio-input text-xs font-myanmar"
                    />
                    <input
                      type="text"
                      value={replaceValue}
                      onChange={(e) => setReplaceValue(e.target.value)}
                      placeholder="Replace with..."
                      className="w-full h-7 px-2 rounded studio-input text-xs font-myanmar"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-1.5 flex-wrap">
                    <div className="flex items-center gap-1">
                      <select
                        aria-label="Search field"
                        value={findField}
                        onChange={(e) => setFindField(e.target.value as "burmese" | "english")}
                        className="h-6 px-1.5 rounded studio-input text-[10px] cursor-pointer"
                      >
                        <option value="burmese">Burmese</option>
                        <option value="english">English</option>
                      </select>
                      <select
                        aria-label="Search scope"
                        value={findScope}
                        onChange={(e) => setFindScope(e.target.value as "chapter" | "page")}
                        className="h-6 px-1.5 rounded studio-input text-[10px] cursor-pointer"
                      >
                        <option value="chapter">Whole Chapter</option>
                        <option value="page">This Page</option>
                      </select>
                      <button
                        type="button"
                        aria-pressed={findCaseSensitive}
                        onClick={() => setFindCaseSensitive((v) => !v)}
                        title="Match exact letter case"
                        className={`h-6 px-1.5 rounded border text-[10px] font-mono cursor-pointer ${
                          findCaseSensitive
                            ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-brand-text)]"
                            : "studio-surface studio-muted"
                        }`}
                      >
                        Aa
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={!findQuery || findMatchSummary.count === 0}
                      onClick={() => {
                        const res = replaceTextInProject(findQuery, replaceValue, {
                          field: findField,
                          scope: findScope,
                          caseSensitive: findCaseSensitive,
                        });
                        useStudioStore
                          .getState()
                          .showToast(
                            res.count > 0
                              ? `Replaced ${res.count} match(es) across ${res.pageCount} page(s).`
                              : "No matches found.",
                            res.count > 0 ? "success" : "info"
                          );
                      }}
                      className="px-2 py-1 rounded bg-[var(--color-brand)] text-zinc-950 font-semibold text-[11px] disabled:opacity-40 cursor-pointer whitespace-nowrap"
                    >
                      Replace All
                    </button>
                  </div>
                  {findQuery && (
                    <div className="text-[10px] studio-muted">
                      {findMatchSummary.count > 0
                        ? `${findMatchSummary.count} match(es) across ${findMatchSummary.pageCount} page(s)`
                        : "No matches found"}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div
            ref={listContainerRef}
            className="flex-1 overflow-y-auto p-2.5 space-y-2.5 will-change-scroll"
          >
            {displayedRegions.length === 0 || !page ? (
              <div className="rounded-xl border border-dashed border-[var(--color-border)] p-6 text-center text-xs studio-muted leading-relaxed">
                {issuesOnly && regions.length > 0 ? (
                  <>
                    No QA issues flagged on this page. Click{" "}
                    <button
                      type="button"
                      onClick={() => setIssuesOnly(false)}
                      className="text-[var(--color-brand-text)] underline cursor-pointer"
                    >
                      Show all {regions.length} bubbles
                    </button>{" "}
                    or click <strong className="text-[var(--color-foreground)]">Next Issue</strong>{" "}
                    to check other pages.
                  </>
                ) : (
                  <>
                    No translated bubbles on this page yet. Click{" "}
                    <strong className="text-[var(--color-foreground)]">Translate</strong> above, or
                    use <strong className="text-[var(--color-foreground)]">Add Box</strong> to draw
                    one manually.
                  </>
                )}
              </div>
            ) : (
              displayedRegions.map((reg) => {
                const realIdx = regions.findIndex((r) => r.id === reg.id);
                return (
                  <RegionTranslationCard
                    key={reg.id}
                    pageId={page.id}
                    reg={reg}
                    idx={realIdx === -1 ? 0 : realIdx}
                    isSelected={reg.id === selectedRegionId}
                    isBusy={busyRegionId === reg.id}
                    qaIssues={qaMap.get(reg.id) || []}
                    onSelect={handleSelectFromInspector}
                    onStepBubble={handleStepBubble}
                    onUpdate={handleRegionChange}
                    onRetranslate={handleRetranslate}
                    onDelete={handleDeleteRegion}
                  />
                );
              })
            )}
          </div>
          {regions.length > 0 && (
            <div className="px-3 py-1.5 border-t border-[var(--color-border)] text-[10px] studio-muted flex items-center justify-between">
              <span>Tab / Shift+Tab: Next/Prev bubble</span>
              <span>Alt+←/→: Page</span>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Burmese Typography & Style Inspector */}
      {rightTab === "style" && (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
          {!selectedRegion || !page ? (
            <div className="rounded-xl border border-dashed border-[var(--color-border)] p-6 text-center studio-muted">
              Select a text box on the canvas to customize Burmese font, size, color, position, and outline.
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-heading font-bold">
                  Box #{regions.findIndex((r) => r.id === selectedRegion.id) + 1}
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      applyStyleToPage(page.id, selectedRegion.style);
                      useStudioStore.getState().showToast("Applied style to all bubbles on this page.", "success");
                    }}
                    className="px-2 py-1 rounded border studio-surface hover:border-[var(--color-border-strong)] text-[11px] font-medium cursor-pointer whitespace-nowrap"
                  >
                    Apply Page
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      applyStyleToChapter(selectedRegion.style);
                      useStudioStore.getState().showToast("Applied style to entire chapter.", "success");
                    }}
                    className="px-2 py-1 rounded border border-[var(--color-brand)]/40 bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                  >
                    Apply Chapter
                  </button>
                </div>
              </div>

              {/* 1-Click Burmese Style Presets */}
              <div className="space-y-1.5">
                <span className="text-[11px] studio-muted block">Quick Style Presets</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      {
                        label: "Dialogue",
                        patch: {
                          fontFamily: "Noto Sans Myanmar",
                          bold: false,
                          italic: false,
                          color: "#111111",
                          strokeColor: "#FFFFFF",
                          strokeWidth: 0,
                          align: "center" as const,
                          bgOverride: null,
                          autoFit: true,
                        },
                      },
                      {
                        label: "Shout",
                        patch: {
                          fontFamily: "Noto Sans Myanmar",
                          bold: true,
                          italic: false,
                          color: "#111111",
                          strokeColor: "#FFFFFF",
                          strokeWidth: 1.5,
                          align: "center" as const,
                          bgOverride: null,
                          autoFit: true,
                        },
                      },
                      {
                        label: "Narration",
                        patch: {
                          fontFamily: "Noto Serif Myanmar",
                          bold: false,
                          italic: false,
                          color: "#111111",
                          strokeColor: "#FFFFFF",
                          strokeWidth: 0,
                          align: "left" as const,
                          bgOverride: null,
                          autoFit: true,
                        },
                      },
                      {
                        label: "Whisper",
                        patch: {
                          fontFamily: "Padauk",
                          bold: false,
                          italic: true,
                          color: "#444444",
                          strokeColor: "#FFFFFF",
                          strokeWidth: 0,
                          align: "center" as const,
                          bgOverride: null,
                          autoFit: true,
                        },
                      },
                      {
                        label: "Dark Bubble",
                        patch: {
                          fontFamily: "Noto Sans Myanmar",
                          bold: false,
                          italic: false,
                          color: "#FAFAFA",
                          strokeColor: "#09090B",
                          strokeWidth: 2.2,
                          align: "center" as const,
                          bgOverride: null,
                          autoFit: true,
                        },
                      },
                      {
                        label: "SFX Halo",
                        patch: {
                          fontFamily: "Noto Sans Myanmar",
                          bold: true,
                          italic: false,
                          color: "#111111",
                          strokeColor: "#FFFFFF",
                          strokeWidth: 3.5,
                          align: "center" as const,
                          bgOverride: null,
                          autoFit: true,
                        },
                      },
                    ]
                  ).map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => updateRegionStyle(page.id, selectedRegion.id, preset.patch)}
                      className="px-2 py-1.5 rounded-lg border studio-surface hover:border-[var(--color-brand)] hover:text-[var(--color-brand-text)] text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] studio-muted block">Myanmar Unicode Font</label>
                <select
                  value={selectedRegion.style.fontFamily}
                  onChange={(e) =>
                    updateRegionStyle(page.id, selectedRegion.id, { fontFamily: e.target.value })
                  }
                  className="w-full h-8 px-2.5 rounded-lg studio-input text-xs cursor-pointer"
                >
                  {MYANMAR_FONTS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-2.5 rounded-xl border studio-card p-3">
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="font-medium">Auto-Fit Inside Bubble</span>
                  <input
                    type="checkbox"
                    checked={selectedRegion.style.autoFit}
                    onChange={(e) =>
                      updateRegionStyle(page.id, selectedRegion.id, { autoFit: e.target.checked })
                    }
                    className="accent-amber-500"
                  />
                </label>

                <div className={selectedRegion.style.autoFit ? "opacity-45 pointer-events-none" : ""}>
                  <div className="flex justify-between text-[11px] studio-muted mb-1">
                    <span>Manual Font Size</span>
                    <span className="font-mono">{selectedRegion.style.fontSize}px</span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={160}
                    value={selectedRegion.style.fontSize}
                    onChange={(e) =>
                      updateRegionStyle(page.id, selectedRegion.id, {
                        fontSize: Number(e.target.value),
                        autoFit: false,
                      })
                    }
                    className="w-full accent-amber-500"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-[11px] studio-muted mb-1">
                    <span>Myanmar Line Height</span>
                    <span className="font-mono">{selectedRegion.style.lineHeight.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={1.2}
                    max={1.9}
                    step={0.05}
                    value={selectedRegion.style.lineHeight}
                    onChange={(e) =>
                      updateRegionStyle(page.id, selectedRegion.id, {
                        lineHeight: Number(e.target.value),
                      })
                    }
                    className="w-full accent-amber-500"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-[11px] studio-muted mb-1">
                    <span>Inner Padding</span>
                    <span className="font-mono">{selectedRegion.style.padding}px</span>
                  </div>
                  <input
                    type="range"
                    min={2}
                    max={28}
                    value={selectedRegion.style.padding}
                    onChange={(e) =>
                      updateRegionStyle(page.id, selectedRegion.id, {
                        padding: Number(e.target.value),
                      })
                    }
                    className="w-full accent-amber-500"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex rounded-lg border border-[var(--color-border)] bg-[var(--color-primary)] p-0.5">
                  {(
                    [
                      ["left", TextAlignLeft],
                      ["center", TextAlignCenter],
                      ["right", TextAlignRight],
                    ] as const
                  ).map(([al, Icon]) => (
                    <button
                      key={al}
                      type="button"
                      aria-pressed={selectedRegion.style.align === al}
                      onClick={() => updateRegionStyle(page.id, selectedRegion.id, { align: al })}
                      aria-label={`Align ${al}`}
                      className={`p-1.5 rounded cursor-pointer transition-colors ${
                        selectedRegion.style.align === al
                          ? "bg-[var(--color-secondary)] text-[var(--color-brand-text)]"
                          : "studio-muted hover:text-[var(--color-foreground)]"
                      }`}
                    >
                      <Icon size={15} aria-hidden="true" />
                    </button>
                  ))}
                </div>

                <div className="inline-flex rounded-lg border border-[var(--color-border)] bg-[var(--color-primary)] p-0.5">
                  <button
                    type="button"
                    aria-pressed={selectedRegion.style.bold}
                    onClick={() =>
                      updateRegionStyle(page.id, selectedRegion.id, {
                        bold: !selectedRegion.style.bold,
                      })
                    }
                    aria-label="Toggle bold"
                    className={`p-1.5 rounded cursor-pointer transition-colors ${
                      selectedRegion.style.bold
                        ? "bg-[var(--color-secondary)] text-[var(--color-brand-text)]"
                        : "studio-muted hover:text-[var(--color-foreground)]"
                    }`}
                  >
                    <TextB size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-pressed={selectedRegion.style.italic}
                    onClick={() =>
                      updateRegionStyle(page.id, selectedRegion.id, {
                        italic: !selectedRegion.style.italic,
                      })
                    }
                    aria-label="Toggle italic"
                    className={`p-1.5 rounded cursor-pointer transition-colors ${
                      selectedRegion.style.italic
                        ? "bg-[var(--color-secondary)] text-[var(--color-brand-text)]"
                        : "studio-muted hover:text-[var(--color-foreground)]"
                    }`}
                  >
                    <TextItalic size={15} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="space-y-3 rounded-xl border studio-card p-3">
                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-[11px] studio-muted block">Text Color</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={selectedRegion.style.color}
                        onChange={(e) =>
                          updateRegionStyle(page.id, selectedRegion.id, { color: e.target.value })
                        }
                        className="w-7 h-7 rounded cursor-pointer bg-transparent border border-[var(--color-border)]"
                      />
                      <span className="font-mono text-[11px]">{selectedRegion.style.color}</span>
                    </div>
                  </label>

                  <label className="space-y-1">
                    <span className="text-[11px] studio-muted block">Outline Color</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={selectedRegion.style.strokeColor}
                        onChange={(e) =>
                          updateRegionStyle(page.id, selectedRegion.id, {
                            strokeColor: e.target.value,
                          })
                        }
                        className="w-7 h-7 rounded cursor-pointer bg-transparent border border-[var(--color-border)]"
                      />
                      <span className="font-mono text-[11px]">
                        {selectedRegion.style.strokeColor}
                      </span>
                    </div>
                  </label>
                </div>

                <div>
                  <div className="flex justify-between text-[11px] studio-muted mb-1">
                    <span>Outline Width</span>
                    <span className="font-mono">
                      {selectedRegion.style.strokeWidth.toFixed(1)}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={6}
                    step={0.5}
                    value={selectedRegion.style.strokeWidth}
                    onChange={(e) =>
                      updateRegionStyle(page.id, selectedRegion.id, {
                        strokeWidth: Number(e.target.value),
                      })
                    }
                    className="w-full accent-amber-500"
                  />
                </div>

                <div>
                  <span className="text-[11px] studio-muted block mb-1.5">
                    Box Background Fill Override
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        [null, "None (Cleaned)"],
                        ["#FFFFFF", "White"],
                        ["#111111", "Black"],
                      ] as [string | null, string][]
                    ).map(([bg, label]) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() =>
                          updateRegionStyle(page.id, selectedRegion.id, { bgOverride: bg })
                        }
                        className={`px-2 py-1 rounded text-[11px] border cursor-pointer transition-colors whitespace-nowrap ${
                          selectedRegion.style.bgOverride === bg
                            ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] font-semibold"
                            : "studio-surface studio-muted hover:text-[var(--color-foreground)]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border studio-card p-3 space-y-2.5">
                <div className="text-[11px] studio-muted font-medium">
                  Box Position, Size & Rotation
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {(["x", "y", "w", "h"] as const).map((axis) => (
                    <label key={axis} className="space-y-0.5">
                      <span className="text-[10px] uppercase font-mono studio-muted block">
                        {axis}
                      </span>
                      <input
                        type="number"
                        value={Math.round(selectedRegion.box[axis])}
                        onChange={(e) => {
                          const val = Math.max(
                            axis === "w" || axis === "h" ? 24 : 0,
                            Number(e.target.value) || 0
                          );
                          updateRegion(
                            page.id,
                            selectedRegion.id,
                            { box: { ...selectedRegion.box, [axis]: val } },
                            true
                          );
                        }}
                        className="w-full h-7 px-1.5 rounded studio-input font-mono text-[11px]"
                      />
                    </label>
                  ))}
                </div>

                <div className="pt-1 border-t border-[var(--color-border)] space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] studio-muted">
                    <span>Rotation</span>
                    <span className="font-mono">
                      {Math.round(selectedRegion.style.rotation || 0)}°
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {([0, 90, -90] as const).map((deg) => (
                      <button
                        key={deg}
                        type="button"
                        onClick={() =>
                          updateRegionStyle(page.id, selectedRegion.id, { rotation: deg })
                        }
                        className={`px-2 py-0.5 rounded text-[11px] border cursor-pointer ${
                          Math.round(selectedRegion.style.rotation || 0) === deg
                            ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] font-semibold"
                            : "studio-surface studio-muted"
                        }`}
                      >
                        {deg}°
                      </button>
                    ))}
                    <input
                      type="range"
                      min={-180}
                      max={180}
                      step={5}
                      value={selectedRegion.style.rotation || 0}
                      onChange={(e) =>
                        updateRegionStyle(page.id, selectedRegion.id, {
                          rotation: Number(e.target.value),
                        })
                      }
                      className="flex-1 accent-amber-500"
                    />
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 3: Glossary, Keep Names & Manga Tone */}
      {rightTab === "glossary" && (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
          {/* Keep Character Names in English Toggle */}
          <div className="rounded-xl border studio-card p-3 space-y-2">
            <div className="flex items-start justify-between gap-2.5">
              <div>
                <div className="font-heading font-bold text-[11px]">
                  Keep Names in English
                </div>
                <p className="text-[11px] studio-muted mt-0.5 leading-snug">
                  Leave character, place & organization names in English instead of transliterating them into Burmese.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={projectKeepNames}
                aria-label="Keep character names in English"
                onClick={() => setKeepNamesInEnglish(!projectKeepNames)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer mt-0.5 ${
                  projectKeepNames
                    ? "bg-[var(--color-brand)] border-[var(--color-brand)]"
                    : "bg-[var(--color-primary)] border-[var(--color-border-strong)]"
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                    projectKeepNames ? "translate-x-4" : "translate-x-0.5"
                  }`}
                />
              </button>
            </div>
            <div className="text-[10px] studio-muted rounded bg-[var(--color-primary)] px-2 py-1 font-myanmar">
              {projectKeepNames
                ? "Example: Yamato က အဲဒီလို ပြောခဲ့တာလား?"
                : "Example: ယာမာတိုက အဲဒီလို ပြောခဲ့တာလား?"}
            </div>
          </div>

          {/* Shared Series Glossary (Reusable Across Chapters) */}
          <div className="rounded-xl border studio-card p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-heading font-bold">
                Shared Series Glossary
              </span>
              <button
                type="button"
                onClick={() => {
                  setCreatingSeries((v) => !v);
                  setNewSeriesName("");
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border studio-surface hover:border-[var(--color-border-strong)] text-[10px] cursor-pointer whitespace-nowrap"
              >
                <Plus size={11} aria-hidden="true" />
                <span>New Series</span>
              </button>
            </div>

            {creatingSeries && (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={newSeriesName}
                  onChange={(e) => setNewSeriesName(e.target.value)}
                  placeholder="Series name (e.g. Detective Conan)"
                  className="flex-1 min-w-0 h-7 px-2 rounded studio-input text-xs"
                />
                <button
                  type="button"
                  disabled={!newSeriesName.trim()}
                  onClick={async () => {
                    const created = await createSeriesGlossary(
                      newSeriesName.trim(),
                      projectGlossary.filter((g) => g.source.trim() && g.target.trim()),
                      projectKeepNames
                    );
                    setSeriesGlossaryId(created.id);
                    setCreatingSeries(false);
                    setNewSeriesName("");
                    useStudioStore
                      .getState()
                      .showToast(`Created shared series glossary "${created.name}".`, "success");
                  }}
                  className="px-2.5 h-7 rounded bg-[var(--color-brand)] text-zinc-950 font-semibold text-[11px] disabled:opacity-40 cursor-pointer"
                >
                  Save
                </button>
              </div>
            )}

            <div className="flex items-center gap-1.5">
              <select
                aria-label="Linked shared series glossary"
                value={projectSeriesId || ""}
                onChange={(e) => setSeriesGlossaryId(e.target.value || null)}
                className="flex-1 min-w-0 h-8 px-2 rounded-lg studio-input text-xs cursor-pointer"
              >
                <option value="">None (This chapter only)</option>
                {seriesGlossaries.map((sg) => (
                  <option key={sg.id} value={sg.id}>
                    {sg.name} ({sg.entries.length} term{sg.entries.length === 1 ? "" : "s"})
                  </option>
                ))}
              </select>
              {linkedSeries && (
                <button
                  type="button"
                  onClick={() => void deleteSeriesGlossary(linkedSeries.id)}
                  title={`Delete "${linkedSeries.name}" shared glossary`}
                  aria-label="Delete shared series glossary"
                  className="p-1.5 rounded-lg border studio-surface studio-muted hover:text-red-500 hover:border-red-500/40 cursor-pointer shrink-0"
                >
                  <Trash size={13} aria-hidden="true" />
                </button>
              )}
            </div>

            {linkedSeries && (
              <div className="space-y-2 pt-1 border-t border-[var(--color-border)]">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] studio-muted">
                    Shared across every chapter linked to{" "}
                    <strong className="text-[var(--color-foreground)]">{linkedSeries.name}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const nextEntries: GlossaryEntry[] = [
                        ...linkedSeries.entries,
                        { source: "", target: "", note: "" },
                      ];
                      void saveSeriesGlossary({ ...linkedSeries, entries: nextEntries });
                    }}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border studio-surface hover:border-[var(--color-border-strong)] text-[10px] cursor-pointer whitespace-nowrap"
                  >
                    <Plus size={10} aria-hidden="true" />
                    <span>Add</span>
                  </button>
                </div>

                {linkedSeries.entries.length === 0 ? (
                  <p className="text-[10px] studio-muted">
                    No shared terms yet. Click <strong>Add</strong> to keep character names consistent across chapters.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {linkedSeries.entries.map((entry, idx) => (
                      <div key={idx} className="flex items-center gap-1">
                        <input
                          type="text"
                          value={entry.source}
                          onChange={(e) => {
                            const copy = [...linkedSeries.entries];
                            copy[idx] = { ...entry, source: e.target.value };
                            void saveSeriesGlossary({ ...linkedSeries, entries: copy });
                          }}
                          placeholder="English"
                          className="flex-1 min-w-0 h-7 px-2 rounded studio-input text-xs"
                        />
                        <input
                          type="text"
                          value={entry.target}
                          onChange={(e) => {
                            const copy = [...linkedSeries.entries];
                            copy[idx] = { ...entry, target: e.target.value };
                            void saveSeriesGlossary({ ...linkedSeries, entries: copy });
                          }}
                          placeholder="Burmese / Keep EN"
                          className="flex-1 min-w-0 h-7 px-2 rounded studio-input text-xs font-myanmar"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const copy = linkedSeries.entries.filter((_, i) => i !== idx);
                            void saveSeriesGlossary({ ...linkedSeries, entries: copy });
                          }}
                          aria-label="Remove series glossary entry"
                          className="p-1 studio-muted hover:text-red-500 cursor-pointer shrink-0"
                        >
                          <Trash size={12} aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] font-heading font-bold block">
              Burmese Manga Tone & Register
            </label>
            <div className="grid grid-cols-1 gap-1.5">
              {(
                [
                  [
                    "colloquial",
                    "Colloquial Manga (စကားပြော)",
                    "Natural spoken Burmese dialogue + crisp literary narration",
                  ],
                  [
                    "action",
                    "Action / Shonen (တက်ကြွ)",
                    "Short, punchy, dramatic lines for fast battle scenes",
                  ],
                  [
                    "formal",
                    "Polite / Historical (ယဉ်ကျေး)",
                    "Polite & refined speech for period or formal drama",
                  ],
                ] as [TranslationTone, string, string][]
              ).map(([tone, title, desc]) => (
                <button
                  key={tone}
                  type="button"
                  aria-pressed={projectTone === tone}
                  onClick={() => setTone(tone)}
                  className={`p-2.5 rounded-lg border text-left cursor-pointer transition-colors ${
                    projectTone === tone
                      ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)]"
                      : "studio-card hover:border-[var(--color-border-strong)]"
                  }`}
                >
                  <div className="font-semibold">{title}</div>
                  <div className="text-[11px] studio-muted mt-0.5">{desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-heading font-bold">
                Chapter-Only Glossary Overrides
              </span>
              <button
                type="button"
                onClick={() =>
                  setGlossary([...projectGlossary, { source: "", target: "", note: "" }])
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded border studio-surface hover:border-[var(--color-border-strong)] text-[11px] cursor-pointer whitespace-nowrap"
              >
                <Plus size={12} aria-hidden="true" />
                <span>Add Term</span>
              </button>
            </div>
            <p className="text-[11px] studio-muted">
              Terms unique to this chapter (automatically merged on top of your linked Series Glossary).
            </p>

            <div className="space-y-2">
              {projectGlossary.map((entry, idx) => (
                <div
                  key={idx}
                  className="rounded-lg border studio-card p-2 flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={entry.source}
                    onChange={(e) => {
                      const copy = [...projectGlossary];
                      copy[idx] = { ...entry, source: e.target.value };
                      setGlossary(copy);
                    }}
                    placeholder="English (e.g. Sensei)"
                    aria-label="English glossary source term"
                    className="flex-1 min-w-0 h-7 px-2 rounded studio-input text-xs"
                  />
                  <input
                    type="text"
                    value={entry.target}
                    onChange={(e) => {
                      const copy = [...projectGlossary];
                      copy[idx] = { ...entry, target: e.target.value };
                      setGlossary(copy);
                    }}
                    placeholder="Burmese (e.g. ဆရာ)"
                    aria-label="Burmese glossary target term"
                    className="flex-1 min-w-0 h-7 px-2 rounded studio-input text-xs font-myanmar"
                  />
                  <button
                    type="button"
                    onClick={() => setGlossary(projectGlossary.filter((_, i) => i !== idx))}
                    aria-label="Remove glossary entry"
                    className="p-1 studio-muted hover:text-red-500 cursor-pointer shrink-0"
                  >
                    <Trash size={13} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
