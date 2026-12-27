import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  CaretDown,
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
  onDelete: (pageId: string) => void;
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
    onDelete,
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
        onClick={() => onSelect(page.id)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect(page.id);
          }
        }}
        aria-current={isActive ? "page" : undefined}
        style={{
          contentVisibility: "auto",
          containIntrinsicSize: "148px 218px",
        }}
        className={`group relative rounded-lg border p-1.5 cursor-pointer transition-colors contain-[layout_style_paint] ${
          isActive
            ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)]"
            : isDropOver
            ? "border-sky-400 bg-sky-500/10"
            : "studio-card hover:border-[var(--color-border-strong)]"
        }`}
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

          <div className="absolute top-1 right-1 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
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
                onDelete(page.id);
              }}
              aria-label={`Delete page ${idx + 1}`}
              className="p-1 rounded bg-black/80 text-zinc-200 hover:text-red-400 cursor-pointer"
            >
              <Trash size={11} aria-hidden="true" />
            </button>
          </div>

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
              className="text-emerald-500 shrink-0"
              aria-label="Reviewed"
            />
          )}
          {page.status === "review" && (
            <CheckCircle
              size={13}
              weight="duotone"
              className="text-[var(--color-brand)] shrink-0"
              aria-label="Ready for review"
            />
          )}
          {page.status === "processing" && (
            <SpinnerGap
              size={13}
              className="text-sky-500 animate-spin shrink-0"
              aria-label="Processing"
            />
          )}
          {page.status === "error" && (
            <WarningCircle
              size={13}
              weight="fill"
              className="text-red-500 shrink-0"
              aria-label="Error"
            />
          )}
          {page.status === "pending" && (
            <CircleDashed size={13} className="studio-muted shrink-0" aria-label="Pending" />
          )}
        </div>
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

  const draggedIdRef = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  useEffect(() => {
    if (!activePageId || !listRef.current) return;
    const card = listRef.current.querySelector<HTMLElement>(`[data-page-id="${CSS.escape(activePageId)}"]`);
    card?.scrollIntoView({ block: "nearest", behavior: "smooth" });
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

  const handleDeletePage = useCallback(async (pageId: string) => {
    const { project, flushPendingSave, setProjectFromServer, showToast } =
      useStudioStore.getState();
    if (!project) return;
    try {
      await flushPendingSave();
      const updated = await engineApi.deletePage(project.id, pageId);
      if (useStudioStore.getState().project?.id === project.id) {
        setProjectFromServer(updated, true, true);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to remove page", "error");
    }
  }, []);

  const handleDragLeave = useCallback(() => setOverId(null), []);

  if (!projectId || !pages) return null;

  const skippedCount = pages.reduce((acc, p) => (p.excluded ? acc + 1 : acc), 0);

  return (
    <aside className="w-44 shrink-0 border-r studio-panel flex flex-col overflow-hidden select-none">
      <div className="px-2.5 py-2 border-b border-[var(--color-border)] flex items-center justify-between gap-1">
        <span className="text-[11px] font-heading font-bold uppercase tracking-wider studio-muted">
          Pages ({pages.length})
        </span>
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
            onDelete={handleDeletePage}
          />
        ))}
      </div>
    </aside>
  );
};
