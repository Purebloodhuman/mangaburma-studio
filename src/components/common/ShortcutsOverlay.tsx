import React, { useRef } from "react";
import { Keyboard, X } from "@phosphor-icons/react";
import { useDialogA11y } from "@/hooks/useDialogA11y";
import { SHORTCUT_GROUPS } from "@/lib/shortcuts";
import { useStudioStore } from "@/stores/useStudioStore";

export const ShortcutsOverlay: React.FC = () => {
  const shortcutsOpen = useStudioStore((s) => s.shortcutsOpen);
  const setShortcutsOpen = useStudioStore((s) => s.setShortcutsOpen);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useDialogA11y(shortcutsOpen, dialogRef, () => setShortcutsOpen(false));

  if (!shortcutsOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--color-scrim)] backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => setShortcutsOpen(false)}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-overlay-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[88vh] rounded-2xl border studio-card shadow-2xl flex flex-col overflow-hidden studio-enter outline-none"
      >
        <div className="h-13 shrink-0 px-5 border-b border-[var(--color-border)] studio-panel flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard size={16} className="text-[var(--color-brand)]" aria-hidden="true" />
            <h2 id="shortcuts-overlay-title" className="text-sm font-heading font-bold">
              Keyboard Shortcuts
            </h2>
            <span className="text-[11px] studio-muted hidden sm:inline">
              • Works in both English & Myanmar keyboard layouts
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShortcutsOpen(false)}
            aria-label="Close shortcuts overlay"
            className="p-1.5 rounded-md studio-muted hover:text-[var(--color-foreground)] hover:bg-[var(--color-secondary)] cursor-pointer transition-colors"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          {SHORTCUT_GROUPS.map((group) => (
            <div
              key={group.title}
              className={`rounded-xl border studio-surface p-3.5 space-y-1.5 ${
                group.title.startsWith("Tools") ? "md:col-span-2" : ""
              }`}
            >
              <div className="text-[11px] font-heading font-bold uppercase tracking-wider text-[var(--color-brand-text)] mb-2">
                {group.title}
              </div>
              <div
                className={
                  group.title.startsWith("Tools")
                    ? "grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1"
                    : "space-y-1"
                }
              >
                {group.items.map(([label, keys]) => (
                  <div
                    key={label}
                    className="flex items-center justify-between gap-2 py-1 border-b border-[var(--color-border)]/70 last:border-b-0"
                  >
                    <span>{label}</span>
                    <kbd className="px-1.5 py-0.5 rounded border studio-card font-mono text-[10px] whitespace-nowrap shrink-0">
                      {keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
