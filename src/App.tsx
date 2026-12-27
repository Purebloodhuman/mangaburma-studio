import React, { Suspense, lazy, useEffect } from "react";
import { SpinnerGap, WarningCircle } from "@phosphor-icons/react";
import { InteractiveCanvas } from "@/components/canvas/InteractiveCanvas";
import { RightInspector } from "@/components/editor/RightInspector";
import { PagesSidebar } from "@/components/layout/PagesSidebar";
import { TopToolbar } from "@/components/layout/TopToolbar";
import { ProjectHome } from "@/components/upload/ProjectHome";
import { useStudioStore } from "@/stores/useStudioStore";

const SettingsModal = lazy(() =>
  import("@/components/settings/SettingsModal").then((m) => ({ default: m.SettingsModal }))
);
const ExportModal = lazy(() =>
  import("@/components/export/ExportModal").then((m) => ({ default: m.ExportModal }))
);
const ShortcutsOverlay = lazy(() =>
  import("@/components/common/ShortcutsOverlay").then((m) => ({ default: m.ShortcutsOverlay }))
);

export const App: React.FC = () => {
  const engineReady = useStudioStore((s) => s.engineReady);
  const engineError = useStudioStore((s) => s.engineError);
  const theme = useStudioStore((s) => s.theme);
  const hasProject = useStudioStore((s) => Boolean(s.project));
  const settingsOpen = useStudioStore((s) => s.settingsOpen);
  const exportOpen = useStudioStore((s) => s.exportOpen);
  const shortcutsOpen = useStudioStore((s) => s.shortcutsOpen);
  const toast = useStudioStore((s) => s.toast);
  const bootstrap = useStudioStore((s) => s.bootstrap);
  const checkForUpdates = useStudioStore((s) => s.checkForUpdates);
  const undo = useStudioStore((s) => s.undo);
  const redo = useStudioStore((s) => s.redo);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    void bootstrap();
    void checkForUpdates();
  }, [bootstrap, checkForUpdates]);

  // Global shortcuts: Ctrl+Z/Y undo/redo, Ctrl+T translate current page, Ctrl+E export, ? shortcuts cheat sheet
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const st = useStudioStore.getState();
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (e.code === "KeyE" || e.key.toLowerCase() === "e") {
          if (
            st.project &&
            st.project.pages.length > 0 &&
            !st.settingsOpen &&
            !st.shortcutsOpen &&
            !st.exportOpen
          ) {
            e.preventDefault();
            st.setExportOpen(true);
            return;
          }
        }
        if (e.code === "KeyT" || e.key.toLowerCase() === "t") {
          if (
            st.project &&
            st.activePageId &&
            !st.job.active &&
            !st.settingsOpen &&
            !st.exportOpen &&
            !st.shortcutsOpen
          ) {
            e.preventDefault();
            void st.startTranslation([st.activePageId]);
            return;
          }
        }
      }

      if (isTyping) return;

      if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (!st.settingsOpen && !st.exportOpen) {
          e.preventDefault();
          st.setShortcutsOpen(!st.shortcutsOpen);
          return;
        }
      }

      if (st.settingsOpen || st.exportOpen || st.shortcutsOpen) return;

      const isMod = (e.ctrlKey || e.metaKey) && !e.altKey;
      const k = e.key.toLowerCase();
      const isZ = k === "z" || (e.code === "KeyZ" && !/^[a-z]$/i.test(e.key));
      const isY = k === "y" || (e.code === "KeyY" && !/^[a-z]$/i.test(e.key));
      if (isMod && isZ) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (isMod && isY) {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undo, redo]);

  if (!engineReady && !engineError) {
    return (
      <div className="h-screen w-screen studio-bg flex flex-col items-center justify-center gap-3">
        <SpinnerGap size={28} className="text-[var(--color-brand)] animate-spin" aria-hidden="true" />
        <p className="text-sm font-heading font-semibold">Starting MangaBurma Studio & ONNX Engine...</p>
        <p className="text-xs studio-muted">Connecting to local Python sidecar on 127.0.0.1</p>
      </div>
    );
  }

  if (engineError && !engineReady) {
    return (
      <div className="h-screen w-screen studio-bg flex flex-col items-center justify-center gap-4 px-6 text-center">
        <WarningCircle size={36} weight="duotone" className="text-red-500" aria-hidden="true" />
        <div>
          <h1 className="text-base font-heading font-semibold">
            Could not connect to local ML Engine
          </h1>
          <p className="text-xs studio-muted mt-1 max-w-md">{engineError}</p>
        </div>
        <button
          type="button"
          onClick={() => void bootstrap()}
          className="px-4 py-2 rounded-lg studio-cta text-xs font-semibold cursor-pointer"
        >
          Retry Connection
        </button>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col studio-bg">
      {!hasProject ? (
        <ProjectHome />
      ) : (
        <>
          <TopToolbar />
          <div className="flex-1 flex overflow-hidden">
            <PagesSidebar />
            <InteractiveCanvas />
            <RightInspector />
          </div>
        </>
      )}

      <Suspense fallback={null}>
        {settingsOpen && <SettingsModal />}
        {exportOpen && <ExportModal />}
        {shortcutsOpen && <ShortcutsOverlay />}
      </Suspense>

      {/* Studio Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-4 right-4 z-50 px-4 py-2.5 rounded-xl border text-xs font-medium shadow-2xl transition-all ${
            toast.type === "error"
              ? "bg-red-950/95 border-red-500/50 text-red-100"
              : toast.type === "success"
              ? "bg-emerald-950/95 border-emerald-500/50 text-emerald-100"
              : "bg-zinc-900/95 border-zinc-700 text-zinc-100"
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
};

export default App;
