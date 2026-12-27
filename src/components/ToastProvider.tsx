"use client";

import { X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
} from "react";

export type ToastKind = "success" | "info" | "error";

export interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
  collapsing?: boolean;
}

interface ToastContextValue {
  pushToast: (kind: ToastKind, message: string) => void;
}

const ToastContext = createContext<ToastContextValue>({
  pushToast: () => {},
});

export function useToast() {
  return useContext(ToastContext);
}

/**
 * Micro-interaction 6 + 9: Accessible toast stack with collapse-on-dismiss.
 * - Bottom-right on desktop, top on mobile.
 * - Errors STAY until manually dismissed.
 * - Never replaces on-page payment or scan verdicts.
 */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const seqRef = useRef(0);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) =>
      prev.map((t) => (t.id === id ? { ...t, collapsing: true } : t))
    );
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 230);
  }, []);

  const pushToast = useCallback(
    (kind: ToastKind, message: string) => {
      const id = ++seqRef.current;
      setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);

      // Only non-error toasts auto-dismiss; errors persist until user dismisses.
      if (kind !== "error") {
        window.setTimeout(() => dismiss(id), 4500);
      }
    },
    [dismiss]
  );

  const kindStyle: Record<ToastKind, string> = {
    success: "border-status-ok bg-status-ok-bg text-status-ok-text",
    info: "border-rule-strong bg-surface text-fg",
    error: "border-status-bad bg-status-bad-bg text-status-bad-text",
  };

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      <div
        aria-label="Notifications"
        className="pointer-events-none fixed left-3 right-3 top-[72px] z-50 flex flex-col gap-2 sm:bottom-5 sm:left-auto sm:right-5 sm:top-auto sm:w-80"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            className="tb-collapse pointer-events-auto"
            data-collapsed={t.collapsing ? "true" : "false"}
          >
            <div>
              <div
                role={t.kind === "error" ? "alert" : "status"}
                aria-live={t.kind === "error" ? "assertive" : "polite"}
                className={`tb-toast-in flex items-start justify-between gap-2 border-l-4 border border-rule px-3.5 py-3 text-xs font-medium leading-snug ${kindStyle[t.kind]}`}
              >
                <span className="min-w-0 flex-1">{t.message}</span>
                <button
                  type="button"
                  onClick={() => dismiss(t.id)}
                  aria-label="Dismiss notification"
                  className="-my-2 -mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center transition-opacity duration-[var(--tb-dur-fast)] hover:opacity-75"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
