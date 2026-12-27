"use client";

import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  GripVertical,
  Loader2,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatINRFromPaise, formatTimestampIST } from "@/lib/format";
import { CheckedInAvatars } from "./CheckedInAvatars";
import { CopyButton } from "./CopyButton";
import { DecodeText } from "./DecodeText";
import { IconSwap } from "./IconSwap";
import { OdometerNumber } from "./OdometerNumber";
import { useToast } from "./ToastProvider";

interface OverviewMetrics {
  totalSeats: number;
  availableSeats: number;
  heldSeats: number;
  confirmedSeats: number;
  grossCapturedPaise: number;
  refundedPaise: number;
  netRevenuePaise: number;
  capturedPaymentsCount: number;
  processedRefundsCount: number;
  pendingRefundsCount: number;
  failedRefundsCount: number;
  mismatchCount: number;
  checkedInCount: number;
  pendingOrdersCount: number;
}

interface BookingRow {
  id: string;
  bookingCode: string;
  status: string;
  amountPaise: number;
  seatLabel: string | null;
  originalSeatNumber: number;
  razorpayOrderId: string | null;
  checkedInAt: string | null;
  checkedInByName: string | null;
  createdAt: string;
  attendee: { name: string; email: string };
  hasMismatch: boolean;
  payments: Array<{
    id: string;
    razorpayOrderId: string;
    razorpayPaymentId: string | null;
    amountPaise: number;
    status: string;
    source: string;
    mismatchReason: string | null;
    createdAt: string;
  }>;
  refunds: Array<{
    id: string;
    razorpayRefundId: string | null;
    amountPaise: number;
    status: string;
    reason: string;
    attempts: number;
    lastError: string | null;
    createdAt: string;
  }>;
}

interface AuditRow {
  id: string;
  action: string;
  reason: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  actorName: string;
  actorRole: string | null;
  bookingCode: string | null;
}

export interface OrganizerPermissionsView {
  canView: boolean;
  canScan: boolean;
  canWrite: boolean;
  canExport: boolean;
  canSeeUnmaskedEmails: boolean;
  isDemoOrganizer: boolean;
}

type MetricKey =
  | "available"
  | "held"
  | "confirmed"
  | "checkedIn"
  | "netRevenue"
  | "refunds";

const DEFAULT_METRIC_ORDER: MetricKey[] = [
  "available",
  "held",
  "confirmed",
  "checkedIn",
  "netRevenue",
  "refunds",
];

const METRIC_ORDER_STORAGE_KEY = "tb-org-metric-order";

const STATUS_BADGE: Record<string, string> = {
  CONFIRMED: "border-status-ok bg-status-ok-bg text-status-ok-text",
  PENDING: "border-status-warn bg-status-warn-bg text-status-warn-text",
  EXPIRED: "border-rule-strong bg-surface text-muted",
  CANCELLED: "border-rule-strong bg-surface text-muted",
  FAILED: "border-status-bad bg-status-bad-bg text-status-bad-text",
  REFUND_REQUIRED: "border-status-warn bg-status-warn-bg text-status-warn-text",
  REFUNDED: "border-rule-strong bg-surface text-fg",
};

export function OrganizerDashboardClient({
  permissions,
  eventName,
  eventDateLabel,
}: {
  permissions: OrganizerPermissionsView;
  eventName: string;
  eventDateLabel: string;
}) {
  const { pushToast } = useToast();
  const [metrics, setMetrics] = useState<OverviewMetrics | null>(null);
  const [bookings, setBookings] = useState<BookingRow[]>([]);
  const [exitingIds, setExitingIds] = useState<Set<string>>(new Set());
  const [auditLogs, setAuditLogs] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [mismatchOnly, setMismatchOnly] = useState(false);
  const [refundIssueOnly, setRefundIssueOnly] = useState(false);
  const [checkedInFilter, setCheckedInFilter] = useState("");

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [reconcilePulse, setReconcilePulse] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Phase 10 #2: Inline expandable Undo reason panel (replaces window.prompt)
  const [undoTarget, setUndoTarget] = useState<{
    id: string;
    bookingCode: string;
  } | null>(null);
  const [undoReason, setUndoReason] = useState("");
  const undoInputRef = useRef<HTMLInputElement | null>(null);
  const undoTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  // Phase 10 #2: Expandable offline backup plan panel
  const [backupOpen, setBackupOpen] = useState(false);
  const backupBtnRef = useRef<HTMLButtonElement | null>(null);
  const backupPanelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = backupPanelRef.current;
    if (!el) return;
    if (backupOpen) el.removeAttribute("inert");
    else el.setAttribute("inert", "");
  }, [backupOpen]);

  useEffect(() => {
    if (!backupOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        setBackupOpen(false);
        window.setTimeout(() => backupBtnRef.current?.focus(), 0);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [backupOpen]);

  useEffect(() => {
    if (!undoTarget) return;
    window.setTimeout(() => undoInputRef.current?.focus(), 20);
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        const prevId = undoTarget?.id;
        setUndoTarget(null);
        setUndoReason("");
        if (prevId) {
          window.setTimeout(() => undoTriggerRefs.current[prevId]?.focus(), 0);
        }
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [undoTarget]);

  // Micro-interaction 4: Drag lift metric reordering + keyboard buttons + localStorage persistence
  const [metricOrder, setMetricOrder] = useState<MetricKey[]>(DEFAULT_METRIC_ORDER);
  const [draggingKey, setDraggingKey] = useState<MetricKey | null>(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(METRIC_ORDER_STORAGE_KEY);
      if (!saved) return;
      const parsed = JSON.parse(saved) as string[];
      const valid =
        Array.isArray(parsed) &&
        parsed.length === DEFAULT_METRIC_ORDER.length &&
        DEFAULT_METRIC_ORDER.every((k) => parsed.includes(k));
      if (valid) setMetricOrder(parsed as MetricKey[]);
    } catch {
      // ignore invalid localStorage
    }
  }, []);

  function saveMetricOrder(next: MetricKey[]) {
    setMetricOrder(next);
    try {
      window.localStorage.setItem(METRIC_ORDER_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }

  function moveMetric(key: MetricKey, delta: -1 | 1) {
    const idx = metricOrder.indexOf(key);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= metricOrder.length) return;
    const next = [...metricOrder];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    saveMetricOrder(next);
  }

  function dropMetric(targetKey: MetricKey) {
    if (!draggingKey || draggingKey === targetKey) {
      setDraggingKey(null);
      return;
    }
    const next = [...metricOrder];
    const fromIdx = next.indexOf(draggingKey);
    const toIdx = next.indexOf(targetKey);
    if (fromIdx < 0 || toIdx < 0) {
      setDraggingKey(null);
      return;
    }
    const [item] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, item);
    saveMetricOrder(next);
    setDraggingKey(null);
  }

  const fetchAll = useCallback(async () => {
    setError(null);
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (statusFilter) params.set("status", statusFilter);
    if (mismatchOnly) params.set("mismatch", "1");
    if (refundIssueOnly) params.set("refundIssue", "1");
    if (checkedInFilter) params.set("checkedIn", checkedInFilter);

    try {
      const [ovRes, bkRes, auRes] = await Promise.all([
        fetch("/api/organizer/overview", { cache: "no-store" }),
        fetch(`/api/organizer/bookings?${params.toString()}`, {
          cache: "no-store",
        }),
        fetch("/api/organizer/audit", { cache: "no-store" }),
      ]);

      if (!ovRes.ok || !bkRes.ok || !auRes.ok) {
        setError("Failed to load organizer data.");
        return;
      }

      const [ovJson, bkJson, auJson] = await Promise.all([
        ovRes.json(),
        bkRes.json(),
        auRes.json(),
      ]);

      setMetrics(ovJson.metrics);
      const nextRows: BookingRow[] = bkJson.bookings ?? [];
      setBookings((prev) => {
        const nextIds = new Set(nextRows.map((r) => r.id));
        const removed = prev.filter((r) => !nextIds.has(r.id));
        if (removed.length === 0) {
          setExitingIds(new Set());
          return nextRows;
        }
        // Keep filtered-out rows mounted for 220ms so they collapse smoothly
        const removedIds = new Set(removed.map((r) => r.id));
        setExitingIds(removedIds);
        window.setTimeout(() => {
          setBookings((curr) => curr.filter((r) => !removedIds.has(r.id)));
          setExitingIds(new Set());
        }, 230);
        return [...nextRows, ...removed];
      });
      setAuditLogs(auJson.logs ?? []);
    } catch {
      setError("Network error while loading dashboard.");
    } finally {
      setLoading(false);
    }
  }, [query, statusFilter, mismatchOnly, refundIssueOnly, checkedInFilter]);

  useEffect(() => {
    const t = window.setTimeout(fetchAll, 150);
    return () => window.clearTimeout(t);
  }, [fetchAll]);

  // Micro-interaction 5: Avatar fan-out using ONLY already-loaded checked-in bookings (no raw emails)
  const recentlyCheckedIn = useMemo(() => {
    return bookings
      .filter((b) => Boolean(b.checkedInAt))
      .sort(
        (a, b) =>
          Date.parse(b.checkedInAt ?? "0") - Date.parse(a.checkedInAt ?? "0")
      )
      .slice(0, 6)
      .map((b) => ({
        id: b.id,
        name: b.attendee.name,
        bookingCode: b.bookingCode,
        checkedInAt: b.checkedInAt!,
      }));
  }, [bookings]);

  async function handleReconcile() {
    setNotice(null);
    setError(null);
    setReconcilePulse(false);
    setReconciling(true);
    try {
      const res = await fetch("/api/organizer/reconcile", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? "Reconciliation failed.";
        setError(msg);
        pushToast("error", msg);
        return;
      }
      const msg = `Reconciled ${data.ordersChecked} orders · confirmed: ${data.confirmedCount} · refunds queued: ${data.refundQueuedCount} · refunds retried: ${data.refundsRetried} (${data.refundsProcessed} processed).`;
      setNotice(msg);
      // Pulse ONLY after server confirms reconciliation
      setReconcilePulse(true);
      window.setTimeout(() => setReconcilePulse(false), 320);
      pushToast("success", "Reconciliation finished.");
      await fetchAll();
    } catch {
      setError("Network error during reconciliation.");
      pushToast("error", "Network error during reconciliation.");
    } finally {
      setReconciling(false);
    }
  }

  async function handleRetryRefund(refundId: string) {
    setNotice(null);
    setError(null);
    setBusyId(refundId);
    try {
      const res = await fetch(`/api/organizer/refunds/${refundId}/retry`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? "Refund retry failed.";
        setError(msg);
        pushToast("error", msg);
        await fetchAll();
        return;
      }
      setNotice(`Refund status: ${data.status}.`);
      pushToast("success", `Refund status: ${data.status}.`);
      await fetchAll();
    } catch {
      setError("Network error retrying refund.");
      pushToast("error", "Network error retrying refund.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleManualCheckIn(bookingId: string) {
    setNotice(null);
    setError(null);
    setBusyId(bookingId);
    try {
      const res = await fetch("/api/organizer/checkin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "manual",
          bookingId,
          note: "Checked in from organizer dashboard after ID check",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.message ?? data.error ?? "Check-in denied.";
        setError(msg);
        pushToast("error", msg);
      } else {
        const msg = `${data.booking?.bookingCode ?? "Ticket"} checked in.`;
        setNotice(msg);
        pushToast("success", msg);
      }
      await fetchAll();
    } catch {
      setError("Network error during check-in.");
      pushToast("error", "Network error during check-in.");
    } finally {
      setBusyId(null);
    }
  }

  function openUndoPanel(bookingId: string, bookingCode: string) {
    if (undoTarget?.id === bookingId) {
      setUndoTarget(null);
      setUndoReason("");
      return;
    }
    setUndoReason("");
    setUndoTarget({ id: bookingId, bookingCode });
  }

  function closeUndoPanel(returnFocus = true) {
    const prevId = undoTarget?.id;
    setUndoTarget(null);
    setUndoReason("");
    if (returnFocus && prevId) {
      window.setTimeout(() => undoTriggerRefs.current[prevId]?.focus(), 0);
    }
  }

  async function submitUndoCheckIn(bookingId: string, bookingCode: string) {
    const trimmed = undoReason.trim();
    if (trimmed.length < 3) {
      setError("Undo cancelled: reason must be at least 3 characters.");
      return;
    }

    setNotice(null);
    setError(null);
    setBusyId(bookingId);
    try {
      const res = await fetch("/api/organizer/checkin/undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookingId, reason: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? "Could not undo check-in.";
        setError(msg);
        pushToast("error", msg);
      } else {
        const msg = `Check-in undone for ${bookingCode}.`;
        setNotice(msg);
        pushToast("info", msg);
        closeUndoPanel(false);
      }
      await fetchAll();
    } catch {
      setError("Network error during undo.");
      pushToast("error", "Network error during undo.");
    } finally {
      setBusyId(null);
    }
  }

  function renderMetricCard(key: MetricKey, idx: number) {
    let label = "";
    let valueNode: React.ReactNode = "–";
    let sub: string | null = null;
    let valueClass = "text-fg";

    if (key === "available") {
      label = "Available";
      valueClass = "text-status-ok-text";
      valueNode = metrics ? <OdometerNumber value={metrics.availableSeats} /> : "–";
    } else if (key === "held") {
      label = "Held";
      valueClass = "text-status-warn-text";
      valueNode = metrics ? <OdometerNumber value={metrics.heldSeats} /> : "–";
    } else if (key === "confirmed") {
      label = "Confirmed";
      valueNode = metrics ? <OdometerNumber value={metrics.confirmedSeats} /> : "–";
    } else if (key === "checkedIn") {
      label = "Checked In";
      valueNode = metrics ? (
        <>
          <OdometerNumber value={metrics.checkedInCount} />
          <span className="ml-1 text-sm font-normal text-muted">
            /{metrics.confirmedSeats}
          </span>
        </>
      ) : (
        "–"
      );
    } else if (key === "netRevenue") {
      label = "Net Revenue";
      valueNode = metrics ? (
        <OdometerNumber value={formatINRFromPaise(metrics.netRevenuePaise)} />
      ) : (
        "–"
      );
      sub = metrics
        ? `Gross ${formatINRFromPaise(metrics.grossCapturedPaise)}`
        : null;
    } else if (key === "refunds") {
      label = "Refunds";
      valueNode = metrics ? (
        <OdometerNumber value={formatINRFromPaise(metrics.refundedPaise)} />
      ) : (
        "–"
      );
      sub = metrics
        ? `${metrics.pendingRefundsCount + metrics.failedRefundsCount} open · ${metrics.mismatchCount} mismatch`
        : null;
    }

    const lifted = draggingKey === key;

    return (
      <div
        key={key}
        draggable
        onDragStart={() => setDraggingKey(key)}
        onDragEnd={() => setDraggingKey(null)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={() => dropMetric(key)}
        className={`relative flex flex-col justify-between border border-rule bg-surface p-3.5 transition-[transform,box-shadow] duration-150 ${
          lifted ? "tb-drag-lifted border-fg" : ""
        }`}
      >
        <div>
          <div className="flex items-center justify-between gap-2">
            <p className="whitespace-nowrap font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-muted">
              {label}
            </p>
            <span
              aria-hidden="true"
              title="Drag to reorder"
              className="hidden cursor-grab text-muted sm:inline-flex"
            >
              <GripVertical className="h-3.5 w-3.5" />
            </span>
          </div>
          <p className={`mt-2 font-mono text-2xl font-semibold leading-none ${valueClass}`}>
            {valueNode}
          </p>
          {sub && (
            <p className="mt-1.5 text-[11px] leading-tight text-muted tabular-nums">
              {sub}
            </p>
          )}
        </div>
        <div className="mt-2.5 flex items-center justify-end gap-1 border-t border-rule pt-1.5 text-muted">
          <button
            type="button"
            onClick={() => moveMetric(key, -1)}
            disabled={idx === 0}
            aria-label={`Move ${label} left`}
            className="inline-flex h-11 w-11 items-center justify-center transition-[color,opacity] duration-[var(--tb-dur-fast)] hover:text-fg disabled:opacity-30"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => moveMetric(key, 1)}
            disabled={idx === metricOrder.length - 1}
            aria-label={`Move ${label} right`}
            className="inline-flex h-11 w-11 items-center justify-center transition-[color,opacity] duration-[var(--tb-dur-fast)] hover:text-fg disabled:opacity-30"
          >
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Dense, calm header — intentionally NOT poster-like */}
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-rule pb-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            {eventName} · {eventDateLabel}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-fg">
            Organizer Dashboard
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {recentlyCheckedIn.length > 0 && (
            <CheckedInAvatars attendees={recentlyCheckedIn} />
          )}
          <span
            className={`inline-flex items-center border px-2.5 py-1 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] ${
              permissions.isDemoOrganizer
                ? "border-status-warn bg-status-warn-bg text-status-warn-text"
                : "border-status-ok bg-status-ok-bg text-status-ok-text"
            }`}
          >
            {permissions.isDemoOrganizer ? "Read-only demo" : "Full organizer"}
          </span>
        </div>
      </header>

      {permissions.isDemoOrganizer && (
        <div
          role="note"
          className="border-l-4 border-status-warn bg-status-warn-bg px-4 py-3 text-sm text-status-warn-text"
        >
          <strong>Read-only demo:</strong> Names and emails are masked on the server and
          cannot be searched. Check-in, undo, refund retry, reconcile, and CSV
          export are disabled and blocked by the server.
        </div>
      )}

      {notice && (
        <div
          role="status"
          className={`border-l-4 border-status-ok bg-status-ok-bg px-4 py-2.5 text-sm text-status-ok-text ${
            reconcilePulse ? "tb-pulse-confirm" : ""
          }`}
        >
          {notice}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border-l-4 border-status-bad bg-status-bad-bg px-4 py-2.5 text-sm text-status-bad-text"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={fetchAll}
            className="inline-flex min-h-[44px] items-center border border-status-bad px-3.5 text-xs font-semibold uppercase tracking-[0.06em] hover:bg-bg"
          >
            Retry
          </button>
        </div>
      )}

      {/* Draggable / keyboard-reorderable metrics */}
      <section aria-label="Event metrics" className="space-y-2">
        <div className="flex items-center justify-between gap-2 text-xs text-muted">
          <span>Drag or use arrows to reorder metrics (saved locally).</span>
          <button
            type="button"
            onClick={() => saveMetricOrder(DEFAULT_METRIC_ORDER)}
            className="inline-flex min-h-[44px] items-center gap-1.5 border border-rule px-3 font-mono text-[10px] uppercase tracking-[0.1em] text-muted transition-[border-color,color] duration-[var(--tb-dur-fast)] hover:border-fg hover:text-fg"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {metricOrder.map((key, idx) => renderMetricCard(key, idx))}
        </div>
      </section>

      {/* Actions bar (Hick's law: ONE primary vermilion action) */}
      <section className="flex flex-col gap-2 border-t border-b border-rule py-3.5 sm:flex-row sm:flex-wrap sm:items-center">
        <Link
          href="/organizer/scan"
          className="inline-flex min-h-[48px] w-full items-center justify-center rounded-[2px] bg-vermilion px-4 text-xs font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover sm:w-auto"
        >
          Open Gate Scanner
        </Link>
        <button
          type="button"
          onClick={handleReconcile}
          disabled={!permissions.canWrite || reconciling}
          className={`inline-flex min-h-[44px] items-center justify-center gap-2 border border-rule-strong bg-surface px-4 text-xs font-semibold uppercase tracking-[0.05em] text-fg transition-[border-color,background-color] duration-[var(--tb-dur-fast)] hover:border-fg disabled:cursor-not-allowed disabled:opacity-40 ${
            reconcilePulse ? "tb-pulse-confirm" : ""
          }`}
        >
          <IconSwap
            active={reconciling}
            className="h-3.5 w-3.5"
            first={<RefreshCw className="h-3.5 w-3.5" />}
            second={<Loader2 className="h-3.5 w-3.5 animate-spin" />}
          />
          <span>
            {reconciling ? "Reconciling..." : "Reconcile Pending Orders"}
          </span>
        </button>
        {permissions.canExport ? (
          <a
            href="/api/organizer/export"
            className="inline-flex min-h-[44px] items-center border border-rule-strong bg-bg px-4 text-xs font-semibold uppercase tracking-[0.05em] text-fg hover:border-fg"
          >
            Export CSV
          </a>
        ) : (
          <button
            type="button"
            disabled
            className="inline-flex min-h-[44px] cursor-not-allowed items-center border border-rule px-4 text-xs font-semibold uppercase tracking-[0.05em] text-muted opacity-50"
          >
            Export CSV (Disabled)
          </button>
        )}
        <button
          type="button"
          onClick={fetchAll}
          className="inline-flex min-h-[44px] items-center border border-rule px-3.5 text-xs font-medium text-muted hover:border-fg hover:text-fg"
        >
          Refresh
        </button>
      </section>

      {/* Search & filters */}
      <section aria-label="Filter bookings" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(280px,1.4fr)_1fr_1fr_auto]">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={
            permissions.canSeeUnmaskedEmails
              ? "Search name, email, TB27-, order/pay ID..."
              : "Search TB27-, order/pay ID..."
          }
          className="min-h-[44px] rounded-[2px] border border-rule-strong bg-bg px-3 text-sm text-fg placeholder:text-muted/70 focus:border-vermilion focus:outline-none"
        />
        <select
          aria-label="Filter by booking status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="min-h-[44px] rounded-[2px] border border-rule-strong bg-bg px-3 text-sm text-fg"
        >
          <option value="">All booking statuses</option>
          <option value="CONFIRMED">
            CONFIRMED{metrics ? ` (${metrics.confirmedSeats})` : ""}
          </option>
          <option value="PENDING">
            PENDING{metrics ? ` (${metrics.heldSeats})` : ""}
          </option>
          <option value="EXPIRED">EXPIRED</option>
          <option value="CANCELLED">CANCELLED</option>
          <option value="FAILED">FAILED</option>
          <option value="REFUND_REQUIRED">REFUND_REQUIRED</option>
          <option value="REFUNDED">REFUNDED</option>
        </select>
        <select
          aria-label="Filter by check-in state"
          value={checkedInFilter}
          onChange={(e) => setCheckedInFilter(e.target.value)}
          className="min-h-[44px] rounded-[2px] border border-rule-strong bg-bg px-3 text-sm text-fg"
        >
          <option value="">All check-in states</option>
          <option value="yes">
            Checked in{metrics ? ` (${metrics.checkedInCount})` : ""}
          </option>
          <option value="no">Not checked in</option>
        </select>
        <div className="flex flex-wrap items-center gap-4 text-xs font-medium text-fg">
          <label className="inline-flex min-h-[44px] items-center gap-2">
            <input
              type="checkbox"
              checked={mismatchOnly}
              onChange={(e) => setMismatchOnly(e.target.checked)}
              className="h-4 w-4 accent-vermilion"
            />
            Mismatches{metrics ? ` (${metrics.mismatchCount})` : ""}
          </label>
          <label className="inline-flex min-h-[44px] items-center gap-2">
            <input
              type="checkbox"
              checked={refundIssueOnly}
              onChange={(e) => setRefundIssueOnly(e.target.checked)}
              className="h-4 w-4 accent-vermilion"
            />
            Open refunds
            {metrics
              ? ` (${metrics.pendingRefundsCount + metrics.failedRefundsCount})`
              : ""}
          </label>
        </div>
      </section>

      {/* Bookings table (desktop) + stacked rows (mobile 360px, zero horizontal scroll!) */}
      <section aria-label="Bookings and transactions" className="border-t border-rule pt-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-fg">
            Bookings &amp; Transactions{" "}
            <span className="font-mono text-xs text-muted tabular-nums">
              ({bookings.length})
            </span>
          </h2>
          {metrics && (
            <span className="font-mono text-[11px] text-muted tabular-nums">
              {metrics.pendingOrdersCount} pending orders
            </span>
          )}
        </div>

        {loading ? (
          <div aria-busy="true" aria-label="Loading bookings" className="divide-y divide-rule border-t border-b border-rule">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="grid grid-cols-2 gap-4 py-4 md:grid-cols-6">
                <div className="space-y-2">
                  <div className="tb-skeleton h-4 w-24" />
                  <div className="tb-skeleton h-3 w-16" />
                </div>
                <div className="space-y-2">
                  <div className="tb-skeleton h-4 w-28" />
                  <div className="tb-skeleton h-3 w-36" />
                </div>
                <div className="hidden tb-skeleton h-4 w-12 md:block" />
                <div className="hidden space-y-2 md:block">
                  <div className="tb-skeleton h-3 w-32" />
                  <div className="tb-skeleton h-3 w-24" />
                </div>
                <div className="hidden tb-skeleton h-4 w-20 md:block" />
                <div className="hidden justify-end md:flex">
                  <div className="tb-skeleton h-10 w-20" />
                </div>
              </div>
            ))}
          </div>
        ) : bookings.length === 0 ? (
          <p className="border-b border-rule py-6 text-sm text-muted">
            No bookings match your filters.
          </p>
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="min-w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-rule-strong font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                    <th className="py-2.5 pr-3">Booking</th>
                    <th className="py-2.5 px-3">Attendee</th>
                    <th className="py-2.5 px-3">Seat</th>
                    <th className="py-2.5 px-3">Payment / IDs</th>
                    <th className="py-2.5 px-3">Check-in</th>
                    <th className="py-2.5 px-3">Refund</th>
                    <th className="py-2.5 pl-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rule">
                  {bookings.map((b) => {
                    const captured = b.payments.find(
                      (p) => p.status === "CAPTURED"
                    );
                    const latestPay = captured ?? b.payments[0];
                    const latestRefund = b.refunds[0];
                    return (
                      <tr
                        key={b.id}
                        className={`align-top transition-opacity duration-200 hover:bg-surface/60 ${
                          exitingIds.has(b.id) ? "opacity-0" : "opacity-100"
                        }`}
                      >
                        <td className="py-3 pr-3">
                          <div className="flex items-center gap-1.5">
                            <p className="font-mono font-semibold text-fg">
                              <DecodeText text={b.bookingCode} />
                            </p>
                            <CopyButton
                              value={b.bookingCode}
                              label={`Copy booking ID ${b.bookingCode}`}
                            />
                          </div>
                          <span
                            className={`mt-1 inline-flex border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                              STATUS_BADGE[b.status] ?? STATUS_BADGE.EXPIRED
                            }`}
                          >
                            {b.status}
                          </span>
                          <p className="mt-1 text-[10px] text-muted tabular-nums">
                            {formatTimestampIST(b.createdAt)}
                          </p>
                        </td>
                        <td className="py-3 px-3">
                          <p className="font-medium text-fg">{b.attendee.name}</p>
                          <p className="font-mono text-[11px] text-muted">
                            {b.attendee.email}
                          </p>
                        </td>
                        <td className="py-3 px-3 font-mono font-semibold text-fg tabular-nums">
                          {b.seatLabel ?? `#${b.originalSeatNumber}`}
                          {!b.seatLabel && (
                            <span className="block text-[10px] font-normal text-muted">
                              released
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          {latestPay ? (
                            <div className="space-y-0.5">
                              <p className="font-semibold text-fg">
                                {latestPay.status} · {latestPay.source} ·{" "}
                                <span className="font-mono tabular-nums">
                                  {formatINRFromPaise(latestPay.amountPaise)}
                                </span>
                              </p>
                              {b.razorpayOrderId && (
                                <p className="font-mono text-[10px] text-muted">
                                  {b.razorpayOrderId}
                                </p>
                              )}
                              {latestPay.razorpayPaymentId && (
                                <p className="font-mono text-[10px] text-muted">
                                  {latestPay.razorpayPaymentId}
                                </p>
                              )}
                              {b.hasMismatch && (
                                <span className="inline-block border border-status-bad bg-status-bad-bg px-1.5 py-0.5 font-mono text-[10px] font-semibold text-status-bad-text">
                                  MISMATCH
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-muted">None</span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          {b.checkedInAt ? (
                            <div>
                              <p className="font-semibold text-status-ok-text">
                                Checked in
                              </p>
                              <p className="text-[10px] text-muted tabular-nums">
                                {formatTimestampIST(b.checkedInAt)}
                              </p>
                              <p className="text-[10px] text-muted">
                                by {b.checkedInByName ?? "Organizer"}
                              </p>
                            </div>
                          ) : (
                            <span className="text-muted">Not checked in</span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          {latestRefund ? (
                            <div className="space-y-1">
                              <p className="font-semibold text-fg">
                                {latestRefund.status}
                              </p>
                              <p className="text-[10px] text-muted">
                                {latestRefund.reason} ·{" "}
                                {formatINRFromPaise(latestRefund.amountPaise)} ·
                                try {latestRefund.attempts}
                              </p>
                              {latestRefund.lastError && (
                                <p className="max-w-[160px] truncate text-[10px] text-status-bad-text">
                                  {latestRefund.lastError}
                                </p>
                              )}
                              {latestRefund.status !== "PROCESSED" && (
                                <button
                                  type="button"
                                  disabled={
                                    !permissions.canWrite ||
                                    busyId === latestRefund.id
                                  }
                                  onClick={() =>
                                    handleRetryRefund(latestRefund.id)
                                  }
                                  className="min-h-[44px] border border-status-warn px-3 py-1 font-mono text-[10px] font-semibold uppercase text-status-warn-text disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  Retry Refund
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="text-muted">–</span>
                          )}
                        </td>
                        <td className="py-3 pl-3 text-right">
                          {b.status === "CONFIRMED" && !b.checkedInAt && (
                            <button
                              type="button"
                              disabled={!permissions.canWrite || busyId === b.id}
                              onClick={() => handleManualCheckIn(b.id)}
                              className="min-h-[44px] border border-status-ok bg-status-ok-bg px-3.5 text-[11px] font-semibold text-status-ok-text disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              Check In
                            </button>
                          )}
                          {b.checkedInAt && (
                            <button
                              ref={(el) => {
                                undoTriggerRefs.current[b.id] = el;
                              }}
                              type="button"
                              aria-expanded={undoTarget?.id === b.id}
                              disabled={!permissions.canWrite || busyId === b.id}
                              onClick={() =>
                                openUndoPanel(b.id, b.bookingCode)
                              }
                              className="min-h-[44px] border border-status-bad bg-status-bad-bg px-3.5 text-[11px] font-semibold text-status-bad-text disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              Undo
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile stacked ledger (zero horizontal overflow at 360px) */}
            <div className="divide-y divide-rule md:hidden">
              {bookings.map((b) => {
                const captured = b.payments.find((p) => p.status === "CAPTURED");
                const latestPay = captured ?? b.payments[0];
                const latestRefund = b.refunds[0];
                return (
                  <div
                    key={b.id}
                    className="tb-collapse"
                    data-collapsed={exitingIds.has(b.id) ? "true" : "false"}
                  >
                    <div>
                      <article className="space-y-2 py-4 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-mono text-sm font-semibold text-fg">
                          <DecodeText text={b.bookingCode} />
                        </p>
                        <p className="text-fg">{b.attendee.name}</p>
                        <p className="font-mono text-[11px] text-muted break-all">
                          {b.attendee.email}
                        </p>
                      </div>
                      <div className="text-right">
                        <span
                          className={`inline-flex border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                            STATUS_BADGE[b.status] ?? STATUS_BADGE.EXPIRED
                          }`}
                        >
                          {b.status}
                        </span>
                        <p className="mt-1 font-mono font-semibold text-fg">
                          {b.seatLabel ?? `#${b.originalSeatNumber}`}
                        </p>
                      </div>
                    </div>

                    {latestPay && (
                      <p className="font-mono text-[11px] text-muted break-all">
                        {latestPay.status} · {latestPay.source} ·{" "}
                        {formatINRFromPaise(latestPay.amountPaise)}
                        {latestPay.razorpayPaymentId
                          ? ` · ${latestPay.razorpayPaymentId}`
                          : ""}
                      </p>
                    )}

                    {b.hasMismatch && (
                      <span className="inline-block border border-status-bad bg-status-bad-bg px-1.5 py-0.5 font-mono text-[10px] font-semibold text-status-bad-text">
                        PAYMENT MISMATCH
                      </span>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="text-[11px] text-muted">
                        {b.checkedInAt
                          ? `Checked in ${formatTimestampIST(b.checkedInAt)} by ${b.checkedInByName ?? "Organizer"}`
                          : formatTimestampIST(b.createdAt)}
                      </span>
                      <div className="flex gap-2">
                        {latestRefund && latestRefund.status !== "PROCESSED" && (
                          <button
                            type="button"
                            disabled={
                              !permissions.canWrite || busyId === latestRefund.id
                            }
                            onClick={() => handleRetryRefund(latestRefund.id)}
                            className="min-h-[44px] border border-status-warn px-3.5 font-mono text-[10px] font-semibold uppercase text-status-warn-text disabled:opacity-40"
                          >
                            Retry Refund
                          </button>
                        )}
                        {b.status === "CONFIRMED" && !b.checkedInAt && (
                          <button
                            type="button"
                            disabled={!permissions.canWrite || busyId === b.id}
                            onClick={() => handleManualCheckIn(b.id)}
                            className="min-h-[44px] border border-status-ok bg-status-ok-bg px-3.5 font-semibold text-status-ok-text disabled:opacity-40"
                          >
                            Check In
                          </button>
                        )}
                        {b.checkedInAt && (
                          <button
                            ref={(el) => {
                              undoTriggerRefs.current[b.id] = el;
                            }}
                            type="button"
                            aria-expanded={undoTarget?.id === b.id}
                            disabled={!permissions.canWrite || busyId === b.id}
                            onClick={() => openUndoPanel(b.id, b.bookingCode)}
                            className="min-h-[44px] border border-status-bad bg-status-bad-bg px-3.5 font-semibold text-status-bad-text disabled:opacity-40"
                          >
                            Undo
                          </button>
                        )}
                      </div>
                    </div>
                      </article>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* Phase 10 #2: Inline expandable Undo reason panel (replaces window.prompt) */}
        <div
          className="tb-expand mt-4"
          data-open={undoTarget ? "true" : "false"}
          aria-hidden={!undoTarget}
        >
          <div>
            {undoTarget && (
              <form
                role="region"
                aria-label={`Undo check-in for ${undoTarget.bookingCode}`}
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitUndoCheckIn(undoTarget.id, undoTarget.bookingCode);
                }}
                className="space-y-3 border-l-4 border-status-bad bg-surface p-4"
              >
                <p className="text-sm font-semibold text-fg">
                  Undo check-in for{" "}
                  <span className="font-mono text-accent-text">
                    {undoTarget.bookingCode}
                  </span>
                </p>
                <label className="block text-xs text-muted">
                  Mandatory reason (min 3 characters)
                  <input
                    ref={undoInputRef}
                    type="text"
                    required
                    minLength={3}
                    maxLength={300}
                    value={undoReason}
                    onChange={(e) => setUndoReason(e.target.value)}
                    placeholder="e.g. Scanned wrong ticket at Gate A"
                    className="mt-1.5 block min-h-[46px] w-full rounded-[2px] border border-rule-strong bg-bg px-3 text-sm text-fg placeholder:text-muted/70"
                  />
                </label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <button
                    type="submit"
                    disabled={busyId === undoTarget.id || undoReason.trim().length < 3}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 border border-status-bad bg-status-bad-bg px-4 text-xs font-semibold uppercase tracking-[0.05em] text-status-bad-text disabled:opacity-40"
                  >
                    {busyId === undoTarget.id && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    <span>Confirm Undo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => closeUndoPanel(true)}
                    className="inline-flex min-h-[44px] items-center justify-center border border-rule-strong px-4 text-xs font-medium text-fg hover:border-fg"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </section>

      {/* Audit log */}
      <section aria-label="Audit log" className="border-t border-rule pt-4">
        <h2 className="mb-3 text-sm font-semibold text-fg">
          Recent Audit Log{" "}
          <span className="font-mono text-xs text-muted tabular-nums">
            ({auditLogs.length})
          </span>
        </h2>
        <div className="max-h-72 divide-y divide-rule overflow-y-auto border border-rule bg-surface text-xs">
          {loading ? (
            <div className="space-y-3 p-4">
              <div className="tb-skeleton h-3 w-3/4" />
              <div className="tb-skeleton h-3 w-2/3" />
            </div>
          ) : auditLogs.length === 0 ? (
            <p className="px-4 py-4 text-muted">No audit entries yet.</p>
          ) : (
            auditLogs.map((log) => (
              <div
                key={log.id}
                className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2.5"
              >
                <div className="min-w-0">
                  <span className="font-mono font-semibold text-fg">
                    {log.action}
                  </span>
                  {log.bookingCode && (
                    <span className="ml-2 font-mono text-accent-text">
                      {log.bookingCode}
                    </span>
                  )}
                  <span className="ml-2 text-muted">by {log.actorName}</span>
                  {log.reason && (
                    <p className="mt-0.5 text-fg">Reason: {log.reason}</p>
                  )}
                </div>
                <span className="shrink-0 font-mono text-[10px] text-muted tabular-nums">
                  {formatTimestampIST(log.createdAt)}
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Phase 10 #2: Expandable offline venue backup plan (hidden content is inert) */}
      <section className="border-l-4 border-rule-strong bg-surface text-sm text-fg">
        <button
          ref={backupBtnRef}
          type="button"
          aria-expanded={backupOpen}
          aria-controls="offline-backup-plan"
          onClick={() => setBackupOpen((prev) => !prev)}
          className="flex min-h-[48px] w-full items-center justify-between gap-3 px-5 py-3 text-left transition-[background-color] duration-[var(--tb-dur-fast)] hover:bg-bg/40"
        >
          <span className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-muted">
            Backup Plan · Venue Internet Failure
          </span>
          <ChevronDown
            aria-hidden="true"
            className={`h-4 w-4 shrink-0 text-muted transition-transform duration-[var(--tb-dur-mid)] ${
              backupOpen ? "rotate-180" : "rotate-0"
            }`}
          />
        </button>
        <div
          ref={backupPanelRef}
          id="offline-backup-plan"
          aria-hidden={!backupOpen}
          className="tb-expand"
          data-open={backupOpen ? "true" : "false"}
        >
          <div>
            <ol className="list-decimal space-y-1.5 border-t border-rule px-5 pb-5 pl-10 pt-3 text-xs leading-relaxed text-fg">
              <li>
                <strong>30 min before doors open:</strong> full organizer clicks{" "}
                <strong>Export CSV</strong> and saves the confirmed list onto two
                offline devices plus a printed copy (Booking ID, Seat, Name).
              </li>
              <li>
                <strong>Hotspot failover:</strong> keep a second carrier SIM /
                mobile hotspot ready at the gate.
              </li>
              <li>
                <strong>If internet stays down:</strong> split the printed sheet
                alphabetically (A–M / N–Z) across two desks, check physical ID
                against Booking ID and Seat, and mark admitted entries with time and
                volunteer initials.
              </li>
              <li>
                <strong>When back online:</strong> record each offline admission via
                manual search in <code>/organizer/scan</code> so the audit log and
                headcount stay accurate.
              </li>
            </ol>
          </div>
        </div>
      </section>
    </div>
  );
}
