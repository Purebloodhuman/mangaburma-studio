import React, { useEffect, useRef } from "react";
import { CheckCircle, Info, WarningCircle, X } from "@phosphor-icons/react";
import { type StudioToast, useStudioStore } from "@/stores/useStudioStore";

const ToastItem: React.FC<{
  toast: StudioToast;
  onDismiss: (id: string) => void;
}> = ({ toast, onDismiss }) => {
  const remainingRef = useRef<number>(toast.durationMs);
  const startedAtRef = useRef<number>(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pausedRef = useRef<boolean>(false);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const startTimer = () => {
    clearTimer();
    if (pausedRef.current) return;
    if (remainingRef.current <= 0) {
      onDismiss(toast.id);
      return;
    }
    startedAtRef.current = Date.now();
    timerRef.current = setTimeout(() => {
      onDismiss(toast.id);
    }, remainingRef.current);
  };

  const pauseTimer = () => {
    if (pausedRef.current) return;
    pausedRef.current = true;
    if (timerRef.current !== null) {
      const elapsed = Date.now() - startedAtRef.current;
      remainingRef.current = Math.max(0, remainingRef.current - elapsed);
      clearTimer();
    }
  };

  const resumeTimer = () => {
    if (!pausedRef.current) return;
    pausedRef.current = false;
    startTimer();
  };

  useEffect(() => {
    remainingRef.current = toast.durationMs;
    pausedRef.current = false;
    startTimer();
    return clearTimer;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast.id, toast.durationMs]);

  const variantStyle: React.CSSProperties =
    toast.type === "error"
      ? {
          backgroundColor: "var(--color-toast-error-bg)",
          borderColor: "var(--color-toast-error-border)",
          color: "var(--color-toast-error-text)",
        }
      : toast.type === "success"
      ? {
          backgroundColor: "var(--color-toast-success-bg)",
          borderColor: "var(--color-toast-success-border)",
          color: "var(--color-toast-success-text)",
        }
      : {
          backgroundColor: "var(--color-toast-bg)",
          borderColor: "var(--color-toast-border)",
          color: "var(--color-toast-text)",
        };

  return (
    <div
      role={toast.type === "error" ? "alert" : "status"}
      onMouseEnter={pauseTimer}
      onMouseLeave={resumeTimer}
      onFocus={pauseTimer}
      onBlur={resumeTimer}
      style={variantStyle}
      className="rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-xl pointer-events-auto flex items-start gap-2.5 w-full studio-enter"
    >
      {toast.type === "success" ? (
        <CheckCircle
          size={16}
          weight="fill"
          className="shrink-0 mt-0.5 text-[var(--color-success-text)]"
          aria-hidden="true"
        />
      ) : toast.type === "error" ? (
        <WarningCircle
          size={16}
          weight="fill"
          className="shrink-0 mt-0.5 text-[var(--color-danger-text)]"
          aria-hidden="true"
        />
      ) : (
        <Info
          size={16}
          weight="fill"
          className="shrink-0 mt-0.5 text-[var(--color-info-text)]"
          aria-hidden="true"
        />
      )}
      <span className="flex-1 min-w-0 break-words leading-snug">{toast.text}</span>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        className="p-0.5 rounded opacity-70 hover:opacity-100 cursor-pointer shrink-0 transition-opacity"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
};

export const ToastStack: React.FC = () => {
  const toasts = useStudioStore((s) => s.toasts);
  const dismissToast = useStudioStore((s) => s.dismissToast);

  return (
    <div
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 flex flex-col items-end gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
    >
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} onDismiss={dismissToast} />
      ))}
    </div>
  );
};
