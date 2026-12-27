import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  CaretDown,
  CaretLeft,
  CaretUp,
  CheckCircle,
  CircleDashed,
  Prohibit,
  SpinnerGap,
  Trash,
  WarningCircle,
} from "@phosphor-icons/react";
import { engineApi } from "@/services/api";
import { useStudioStore } from "@/stores/useStudioStore";
import type { PageRecord } from "@/types";

interface PageThumbCardProps {
  projectId: string;
  page: PageRecord;
  idx: number;
  totalPages: number;
  isActive: boolean;
  isDropOver: boolean;
  onSelect: (pageId: string) => void;
  onDragStart: (pageId: string) => void;
  onDragOver: (pageId: string) => void;
  onDragLeave: () => void;
  onDrop: (pageId: string) => void;
  onMoveStep: (idx: number, delta: -1 | 1) => void;
  onToggleExcluded: (pageId: string) => void;
  isConfirmingDelete: boolean;
  onRequestDelete: (pageId: string) => void;
  onConfirmDelete: (pageId: string) => void;
  onCancelDelete: () => void;
}

const PageThumbCard = React.memo<PageThumbCardProps>(
  ({
    projectId,
    page,
    idx,
    totalPages,
    isActive,
    isDropOver,
    onSelect,
    onDragStart,
    onDragOver,
    onDragLeave,
    onDrop,
    onMoveStep,
    onToggleExcluded,
    isConfirmingDelete,
    onRequestDelete,
    onConfirmDelete,
    onCancelDelete,
  }) => {
    const activeRegions = page.regions.reduce((acc, r) => (r.deleted ? acc : acc + 1), 0);
    const isExcluded = Boolean(page.excluded);

    return (
      <div
        data-page-id={page.id}
        draggable
        onDragStart={() => onDragStart(page.id)}
        onDragOver={(e) => {
          e.preventDefault();
          onDragOver(page.id);
        }}
        onDragLeave={onDragLeave}
        onDrop={() => onDrop(page.id)}
        style={{
          contentVisibility: "auto",
          containIntrinsicSize: "148px 218px",
        }}
        className={`group relative rounded-lg border p-1.5 transition-colors contain-[layout_style_paint] ${
          isActive
            ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)]"
            : isDropOver
            ? "border-sky-400 bg-sky-500/10"
            : "studio-card hover:border-[var(--color-border-strong)]"
        }`}
      >
        {/* Sibling page-select button (avoids nesting <button> inside role="button") */}
        <button
          type="button"
          onClick={() => onSelect(page.id)}
          aria-current={isActive ? "page" : undefined}
          className="w-full text-left cursor-pointer block focus-visible:outline-offset-[-2px]"
        >
          <div className="aspect-[3/4] w-full rounded overflow-hidden bg-[var(--color-primary)] relative">
            <img
              src={engineApi.thumbUrl(projectId, page.id, 280)}
              onError={(e) => {
                const el = e.currentTarget;
                if (!el.dataset.fallbackUsed) {
                  el.dataset.fallbackUsed = "1";
                  el.src = engineApi.fileUrl(projectId, page.originalFile);
                }
              }}
              alt={`Page ${idx + 1}: ${page.filename}`}
              loading="lazy"
              decoding="async"
              draggable={false}
              className={`w-full h-full object-cover transition-opacity ${
                isExcluded ? "opacity-40 grayscale" : ""
              }`}
            />
            <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/80 text-[10px] font-mono font-bold text-white">
              {idx + 1}
            </span>

            {isExcluded && (
              <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-zinc-900/90 border border-zinc-600 text-[10px] font-semibold text-zinc-200 whitespace-nowrap">
                Skip
              </span>
            )}

            {activeRegions > 0 && (
              <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/80 text-[10px] text-amber-300 font-medium whitespace-nowrap">
                {activeRegions} txt
              </span>
            )}
          </div>

          <div className="mt-1.5 flex items-center justify-between gap-1 px-0.5">
            <span className="text-[11px] truncate">{page.filename}</span>
            {page.status === "done" && (
              <CheckCircle
                size={13}
                weight="fill"
                role="img"
                className="text-[var(--color-success-text)] shrink-0"
                aria-label="Reviewed"
              />
            )}
            {page.status === "review" && (
              <CheckCircle
                size={13}
                weight="duotone"
                role="img"
                className="text-[var(--color-brand)] shrink-0"
                aria-label="Ready for review"
              />
            )}
            {page.status === "processing" && (
              <SpinnerGap
                size={13}
                role="img"
                className="text-[var(--color-info-text)] animate-spin shrink-0"
                aria-label="Processing"
              />
            )}
            {page.status === "error" && (
              <WarningCircle
                size={13}
                weight="fill"
                role="img"
                className="text-[var(--color-danger-text)] shrink-0"
                aria-label="Error"
              />
            )}
            {page.status === "pending" && (
              <CircleDashed
                size={13}
                role="img"
                className="studio-muted shrink-0"
                aria-label="Pending"
              />
            )}
          </div>
        </button>

        {/* Sibling hover action buttons */}
        <div className="absolute top-2.5 right-2.5 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity z-10">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleExcluded(page.id);
            }}
            aria-label={
              isExcluded
                ? `Include page ${idx + 1} in Translate All`
                : `Skip page ${idx + 1} (cover/art) in Translate All`
            }
            title={
              isExcluded
                ? "Excluded from Translate All (click to include)"
                : "Exclude from Translate All (e.g. cover image)"
            }
            className={`p-1 rounded cursor-pointer ${
              isExcluded
                ? "bg-amber-500 text-zinc-950"
                : "bg-black/80 text-zinc-200 hover:text-amber-300"
            }`}
          >
            <Prohibit size={11} weight="bold" aria-hidden="true" />
          </button>
          {idx > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMoveStep(idx, -1);
              }}
              aria-label={`Move page ${idx + 1} up`}
              className="p-1 rounded bg-black/80 text-zinc-200 hover:text-amber-300 cursor-pointer"
            >
              <CaretUp size={11} weight="bold" aria-hidden="true" />
            </button>
          )}
          {idx < totalPages - 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMoveStep(idx, 1);
              }}
              aria-label={`Move page ${idx + 1} down`}
              className="p-1 rounded bg-black/80 text-zinc-200 hover:text-amber-300 cursor-pointer"
            >
              <CaretDown size={11} weight="bold" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRequestDelete(page.id);
            }}
            aria-label={`Delete page ${idx + 1}`}
            title={`Delete page ${idx + 1}`}
            className="p-1 rounded bg-black/80 text-zinc-200 hover:text-red-400 cursor-pointer"
          >
            <Trash size={11} aria-hidden="true" />
          </button>
        </div>

        {/* Sibling inline delete confirmation overlay */}
        {isConfirmingDelete && (
          <div
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className="absolute inset-1.5 z-20 flex flex-col items-center justify-center gap-1.5 rounded bg-[var(--color-scrim)] p-1.5 backdrop-blur-[1px]"
          >
            <span className="text-[11px] font-semibold text-white text-center leading-tight drop-shadow">
              Delete page?
            </span>
            <div className="flex items-center gap-1 w-full">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onConfirmDelete(page.id);
                }}
                className="flex-1 py-1 px-1.5 rounded bg-[var(--color-destructive)] text-white text-[10px] font-semibold hover:opacity-90 cursor-pointer transition-opacity whitespace-nowrap"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCancelDelete();
                }}
                className="flex-1 py-1 px-1.5 rounded border border-[var(--color-border-strong)] bg-[var(--color-card)] text-[var(--color-foreground)] text-[10px] font-medium hover:bg-[var(--color-secondary)] cursor-pointer transition-colors whitespace-nowrap"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }
);

PageThumbCard.displayName = "PageThumbCard";

export const PagesSidebar: React.FC = () => {
  const projectId = useStudioStore((s) => s.project?.id ?? null);
  const pages = useStudioStore((s) => s.project?.pages ?? null);
  const activePageId = useStudioStore((s) => s.activePageId);
  const setActivePage = useStudioStore((s) => s.setActivePage);
  const togglePageExcluded = useStudioStore((s) => s.togglePageExcluded);
  const leftSidebarCollapsed = useStudioStore((s) => s.leftSidebarCollapsed);
  const toggleLeftSidebar = useStudioStore((s) => s.toggleLeftSidebar);

  const draggedIdRef = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  useEffect(() => {
    if (!activePageId || !listRef.current) return;
    const card = listRef.current.querySelector<HTMLElement>(`[data-page-id="${CSS.escape(activePageId)}"]`);
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    card?.scrollIntoView({ block: "nearest", behavior: prefersReduced ? "auto" : "smooth" });
  }, [activePageId]);

  const handleDragStart = useCallback((pageId: string) => {
    draggedIdRef.current = pageId;
  }, []);

  const commitOrder = useCallback(async (ids: string[]) => {
    const { project, flushPendingSave, setProjectFromServer, showToast } =
      useStudioStore.getState();
    if (!project) return;
    try {
      await flushPendingSave();
      const updated = await engineApi.reorderPages(project.id, ids);
      if (useStudioStore.getState().project?.id === project.id) {
        setProjectFromServer(updated);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to reorder pages", "error");
    }
  }, []);

  const handleDrop = useCallback(
    (targetId: string) => {
      setOverId(null);
      const prevDragged = draggedIdRef.current;
      draggedIdRef.current = null;
      if (!prevDragged || prevDragged === targetId) return;
      const proj = useStudioStore.getState().project;
      if (!proj) return;
      const ids = proj.pages.map((p) => p.id);
      const fromIdx = ids.indexOf(prevDragged);
      const toIdx = ids.indexOf(targetId);
      if (fromIdx === -1 || toIdx === -1) return;
      ids.splice(fromIdx, 1);
      ids.splice(toIdx, 0, prevDragged);
      void commitOrder(ids);
    },
    [commitOrder]
  );

  const handleMoveStep = useCallback(
    (idx: number, delta: -1 | 1) => {
      const proj = useStudioStore.getState().project;
      if (!proj) return;
      const targetIdx = idx + delta;
      if (targetIdx < 0 || targetIdx >= proj.pages.length) return;
      const ids = proj.pages.map((p) => p.id);
      const [moved] = ids.splice(idx, 1);
      ids.splice(targetIdx, 0, moved);
      void commitOrder(ids);
    },
    [commitOrder]
  );

  const [confirmDeletePageId, setConfirmDeletePageId] = useState<string | null>(null);

  useEffect(() => {
    setConfirmDeletePageId(null);
  }, [projectId]);

  useEffect(() => {
    if (!confirmDeletePageId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setConfirmDeletePageId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [confirmDeletePageId]);

  const handleRequestDeletePage = useCallback((pageId: string) => {
    setConfirmDeletePageId(pageId);
  }, []);

  const handleCancelDeletePage = useCallback(() => {
    setConfirmDeletePageId(null);
  }, []);

  const handleDeletePage = useCallback(async (pageId: string) => {
    const { project, flushPendingSave, setProjectFromServer, showToast } =
      useStudioStore.getState();
    setConfirmDeletePageId(null);
    if (!project) return;
    try {
      await flushPendingSave();
      const updated = await engineApi.deletePage(project.id, pageId);
      if (useStudioStore.getState().project?.id === project.id) {
        setProjectFromServer(updated, true, true);
        showToast("Page deleted.", "info");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to remove page", "error");
    }
  }, []);

  const handleDragLeave = useCallback(() => setOverId(null), []);

  if (!projectId || !pages || leftSidebarCollapsed) return null;

  const skippedCount = pages.reduce((acc, p) => (p.excluded ? acc + 1 : acc), 0);

  return (
    <aside className="w-44 shrink-0 border-r studio-panel flex flex-col overflow-hidden select-none">
      <div className="px-2 py-2 border-b border-[var(--color-border)] flex items-center justify-between gap-1">
        <span className="text-[11px] font-heading font-bold uppercase tracking-wider studio-muted truncate">
          Pages ({pages.length})
        </span>
        <div className="flex items-center gap-1 shrink-0">
          {pages.length > 1 && (
            <button
              type="button"
              onClick={() => togglePageExcluded(pages[0].id)}
              title="Toggle skipping Page 1 (cover image) in Translate All"
              className={`text-[10px] px-1.5 py-0.5 rounded border cursor-pointer whitespace-nowrap transition-colors ${
                pages[0].excluded
                  ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] font-semibold"
                  : "studio-surface studio-muted hover:text-[var(--color-foreground)]"
              }`}
            >
              {pages[0].excluded ? `Skip ${skippedCount}` : "Skip Cover"}
            </button>
          )}
          <button
            type="button"
            onClick={toggleLeftSidebar}
            title="Hide Pages sidebar"
            aria-label="Hide Pages sidebar"
            className="p-0.5 rounded studio-muted hover:text-[var(--color-foreground)] hover:bg-[var(--color-secondary)] cursor-pointer transition-colors"
          >
            <CaretLeft size={13} weight="bold" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div ref={listRef} className="flex-1 overflow-y-auto p-2 space-y-2 will-change-scroll">
        {pages.map((page, idx) => (
          <PageThumbCard
            key={page.id}
            projectId={projectId}
            page={page}
            idx={idx}
            totalPages={pages.length}
            isActive={page.id === activePageId}
            isDropOver={overId === page.id}
            onSelect={setActivePage}
            onDragStart={handleDragStart}
            onDragOver={setOverId}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onMoveStep={handleMoveStep}
            onToggleExcluded={togglePageExcluded}
            isConfirmingDelete={confirmDeletePageId === page.id}
            onRequestDelete={handleRequestDeletePage}
            onConfirmDelete={handleDeletePage}
            onCancelDelete={handleCancelDeletePage}
          />
        ))}
      </div>
    </aside>
  );
};
