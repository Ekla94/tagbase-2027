"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatINRFromPaise, formatTimestampIST } from "@/lib/format";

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
  canWrite: boolean;
  canExport: boolean;
  canSeeUnmaskedEmails: boolean;
  isDemoOrganizer: boolean;
}

const STATUS_BADGE: Record<string, string> = {
  CONFIRMED: "bg-emerald-50 text-emerald-800 border-emerald-200",
  PENDING: "bg-indigo-50 text-indigo-800 border-indigo-200",
  EXPIRED: "bg-slate-100 text-slate-600 border-slate-200",
  CANCELLED: "bg-slate-100 text-slate-600 border-slate-200",
  FAILED: "bg-red-50 text-red-700 border-red-200",
  REFUND_REQUIRED: "bg-amber-50 text-amber-900 border-amber-200",
  REFUNDED: "bg-sky-50 text-sky-800 border-sky-200",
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
  const [metrics, setMetrics] = useState<OverviewMetrics | null>(null);
  const [bookings, setBookings] = useState<BookingRow[]>([]);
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
  const [busyId, setBusyId] = useState<string | null>(null);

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
        fetch(`/api/organizer/bookings?${params.toString()}`, { cache: "no-store" }),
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
      setBookings(bkJson.bookings ?? []);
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

  async function handleReconcile() {
    setNotice(null);
    setError(null);
    setReconciling(true);
    try {
      const res = await fetch("/api/organizer/reconcile", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Reconciliation failed.");
        return;
      }
      setNotice(
        `Reconciled ${data.ordersChecked} orders · confirmed: ${data.confirmedCount} · refunds queued: ${data.refundQueuedCount} · refunds retried: ${data.refundsRetried} (${data.refundsProcessed} processed).`
      );
      await fetchAll();
    } catch {
      setError("Network error during reconciliation.");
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
        setError(data.error ?? "Refund retry failed.");
        await fetchAll();
        return;
      }
      setNotice(`Refund status: ${data.status}.`);
      await fetchAll();
    } catch {
      setError("Network error retrying refund.");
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
        setError(data.message ?? data.error ?? "Check-in denied.");
      } else {
        setNotice(`${data.booking?.bookingCode ?? "Ticket"} checked in (GREEN).`);
      }
      await fetchAll();
    } catch {
      setError("Network error during check-in.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleUndoCheckIn(bookingId: string, bookingCode: string) {
    const reason = window.prompt(
      `Undo check-in for ${bookingCode}. Enter mandatory reason (min 3 chars):`
    );
    if (reason === null) return;
    if (reason.trim().length < 3) {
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
        body: JSON.stringify({ bookingId, reason: reason.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not undo check-in.");
      } else {
        setNotice(`Check-in undone for ${bookingCode} (audit logged).`);
      }
      await fetchAll();
    } catch {
      setError("Network error during undo.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            Organizer Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {eventName} · {eventDateLabel}
          </p>
        </div>
        <span
          className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${
            permissions.isDemoOrganizer
              ? "border-amber-200 bg-amber-50 text-amber-800"
              : "border-emerald-200 bg-emerald-50 text-emerald-700"
          }`}
        >
          {permissions.isDemoOrganizer
            ? "View-Only Demo Organizer"
            : "Full Organizer Access"}
        </span>
      </div>

      {permissions.isDemoOrganizer && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <strong>View-only mode:</strong> Emails are masked on the server (and
          cannot be searched), and check-in, undo, refund retry, reconcile, and
          CSV export are disabled and blocked by the server API.
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-900">
          {notice}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      {/* Metrics */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-[11px] font-semibold uppercase text-slate-500">
            Available
          </p>
          <p className="mt-1 text-2xl font-bold text-emerald-700">
            {metrics?.availableSeats ?? "–"}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-[11px] font-semibold uppercase text-slate-500">
            Held
          </p>
          <p className="mt-1 text-2xl font-bold text-amber-600">
            {metrics?.heldSeats ?? "–"}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-[11px] font-semibold uppercase text-slate-500">
            Confirmed
          </p>
          <p className="mt-1 text-2xl font-bold text-indigo-700">
            {metrics?.confirmedSeats ?? "–"}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-[11px] font-semibold uppercase text-slate-500">
            Checked In
          </p>
          <p className="mt-1 text-2xl font-bold text-slate-900">
            {metrics?.checkedInCount ?? "–"}
            <span className="text-sm font-medium text-slate-400">
              /{metrics?.confirmedSeats ?? 0}
            </span>
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-[11px] font-semibold uppercase text-slate-500">
            Net Revenue
          </p>
          <p className="mt-1 text-xl font-bold text-slate-900">
            {metrics ? formatINRFromPaise(metrics.netRevenuePaise) : "–"}
          </p>
          <p className="text-[11px] text-slate-500">
            Gross {metrics ? formatINRFromPaise(metrics.grossCapturedPaise) : "–"}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-[11px] font-semibold uppercase text-slate-500">
            Refunds / Issues
          </p>
          <p className="mt-1 text-xl font-bold text-sky-700">
            {metrics ? formatINRFromPaise(metrics.refundedPaise) : "–"}
          </p>
          <p className="text-[11px] text-slate-500">
            {(metrics?.pendingRefundsCount ?? 0) + (metrics?.failedRefundsCount ?? 0)}{" "}
            open · {metrics?.mismatchCount ?? 0} mismatches
          </p>
        </div>
      </section>

      {/* Actions */}
      <section className="flex flex-wrap items-center gap-2">
        <Link
          href="/organizer/scan"
          className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
        >
          Open Gate Scanner
        </Link>
        <button
          type="button"
          onClick={handleReconcile}
          disabled={!permissions.canWrite || reconciling}
          className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
        >
          {reconciling ? "Reconciling..." : "Reconcile Pending Orders"}
        </button>
        {permissions.canExport ? (
          <a
            href="/api/organizer/export"
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
          >
            Export CSV
          </a>
        ) : (
          <button
            type="button"
            disabled
            className="cursor-not-allowed rounded-xl border border-slate-200 bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-400"
          >
            Export CSV (Disabled)
          </button>
        )}
        <button
          type="button"
          onClick={fetchAll}
          className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Refresh
        </button>
      </section>

      {/* Search & Filters */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              permissions.canSeeUnmaskedEmails
                ? "Search name, email, TB27-, order/pay ID..."
                : "Search name, TB27-, order/pay ID (no email)..."
            }
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="">All booking statuses</option>
            <option value="CONFIRMED">CONFIRMED</option>
            <option value="PENDING">PENDING</option>
            <option value="EXPIRED">EXPIRED</option>
            <option value="CANCELLED">CANCELLED</option>
            <option value="FAILED">FAILED</option>
            <option value="REFUND_REQUIRED">REFUND_REQUIRED</option>
            <option value="REFUNDED">REFUNDED</option>
          </select>
          <select
            value={checkedInFilter}
            onChange={(e) => setCheckedInFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="">All check-in states</option>
            <option value="yes">Checked in</option>
            <option value="no">Not checked in</option>
          </select>
          <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-slate-700">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={mismatchOnly}
                onChange={(e) => setMismatchOnly(e.target.checked)}
              />
              Mismatches
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={refundIssueOnly}
                onChange={(e) => setRefundIssueOnly(e.target.checked)}
              />
              Open refunds
            </label>
          </div>
        </div>
      </section>

      {/* Bookings table */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-slate-900">
            Bookings &amp; Transactions ({bookings.length})
          </h2>
        </div>
        {loading ? (
          <p className="px-5 py-8 text-sm text-slate-500">Loading bookings...</p>
        ) : bookings.length === 0 ? (
          <p className="px-5 py-8 text-sm text-slate-500">
            No bookings match your filters.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Booking</th>
                  <th className="px-4 py-3">Attendee</th>
                  <th className="px-4 py-3">Seat</th>
                  <th className="px-4 py-3">Payment / Razorpay IDs</th>
                  <th className="px-4 py-3">Check-in</th>
                  <th className="px-4 py-3">Refund</th>
                  <th className="px-4 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {bookings.map((b) => {
                  const captured = b.payments.find((p) => p.status === "CAPTURED");
                  const latestPay = captured ?? b.payments[0];
                  const latestRefund = b.refunds[0];
                  return (
                    <tr key={b.id} className="align-top hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <p className="font-mono font-bold text-slate-900">
                          {b.bookingCode}
                        </p>
                        <span
                          className={`mt-1 inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            STATUS_BADGE[b.status] ?? STATUS_BADGE.EXPIRED
                          }`}
                        >
                          {b.status}
                        </span>
                        <p className="mt-1 text-[10px] text-slate-500">
                          {formatTimestampIST(b.createdAt)}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-900">
                          {b.attendee.name}
                        </p>
                        <p className="font-mono text-[11px] text-slate-600">
                          {b.attendee.email}
                        </p>
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-800">
                        {b.seatLabel ?? `#${b.originalSeatNumber} (rel)`}
                      </td>
                      <td className="px-4 py-3">
                        {latestPay ? (
                          <div className="space-y-0.5">
                            <p className="font-semibold text-slate-800">
                              {latestPay.status} · {latestPay.source} ·{" "}
                              {formatINRFromPaise(latestPay.amountPaise)}
                            </p>
                            {b.razorpayOrderId && (
                              <p className="font-mono text-[10px] text-slate-500">
                                {b.razorpayOrderId}
                              </p>
                            )}
                            {latestPay.razorpayPaymentId && (
                              <p className="font-mono text-[10px] text-slate-600">
                                {latestPay.razorpayPaymentId}
                              </p>
                            )}
                            {b.hasMismatch && (
                              <span className="inline-block rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
                                MISMATCH
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">No payment yet</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {b.checkedInAt ? (
                          <div>
                            <p className="font-semibold text-emerald-700">
                              Checked in
                            </p>
                            <p className="text-[10px] text-slate-500">
                              {formatTimestampIST(b.checkedInAt)}
                            </p>
                            <p className="text-[10px] text-slate-500">
                              by {b.checkedInByName ?? "Organizer"}
                            </p>
                          </div>
                        ) : (
                          <span className="text-slate-400">Not checked in</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {latestRefund ? (
                          <div className="space-y-1">
                            <p className="font-semibold text-slate-800">
                              {latestRefund.status} ({latestRefund.reason})
                            </p>
                            <p className="text-[10px] text-slate-500">
                              {formatINRFromPaise(latestRefund.amountPaise)} ·
                              attempts: {latestRefund.attempts}
                            </p>
                            {latestRefund.lastError && (
                              <p className="max-w-[160px] truncate text-[10px] text-red-600">
                                {latestRefund.lastError}
                              </p>
                            )}
                            {latestRefund.status !== "PROCESSED" && (
                              <button
                                type="button"
                                disabled={!permissions.canWrite || busyId === latestRefund.id}
                                onClick={() => handleRetryRefund(latestRefund.id)}
                                className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Retry Refund
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">–</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {b.status === "CONFIRMED" && !b.checkedInAt && (
                          <button
                            type="button"
                            disabled={!permissions.canWrite || busyId === b.id}
                            onClick={() => handleManualCheckIn(b.id)}
                            className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                          >
                            Check In
                          </button>
                        )}
                        {b.checkedInAt && (
                          <button
                            type="button"
                            disabled={!permissions.canWrite || busyId === b.id}
                            onClick={() => handleUndoCheckIn(b.id, b.bookingCode)}
                            className="rounded-lg border border-red-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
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
        )}
      </section>

      {/* Audit Log */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-slate-900">
            Recent Audit Log ({auditLogs.length})
          </h2>
        </div>
        <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto text-xs">
          {auditLogs.length === 0 ? (
            <p className="px-5 py-4 text-slate-500">No audit entries yet.</p>
          ) : (
            auditLogs.map((log) => (
              <div
                key={log.id}
                className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5"
              >
                <div>
                  <span className="font-mono font-semibold text-slate-900">
                    {log.action}
                  </span>
                  {log.bookingCode && (
                    <span className="ml-2 font-mono text-indigo-700">
                      {log.bookingCode}
                    </span>
                  )}
                  <span className="ml-2 text-slate-500">by {log.actorName}</span>
                  {log.reason && (
                    <p className="mt-0.5 text-slate-700">Reason: {log.reason}</p>
                  )}
                </div>
                <span className="text-[11px] text-slate-500">
                  {formatTimestampIST(log.createdAt)}
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Offline Backup Plan */}
      <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5 text-sm text-slate-700">
        <h2 className="text-sm font-bold text-slate-900">
          Backup Plan: Venue Internet Failure
        </h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs leading-relaxed">
          <li>
            <strong>30 minutes before doors open:</strong> a full organizer clicks{" "}
            <strong>Export CSV</strong> and downloads the confirmed attendee list
            onto two offline devices (laptop + printed backup sheet), including
            Booking ID, Seat, and Attendee Name.
          </li>
          <li>
            <strong>Mobile hotspot failover:</strong> keep a second carrier SIM /
            mobile hotspot ready at the Anna Auditorium gate to restore the live
            scanner within 60 seconds.
          </li>
          <li>
            <strong>If internet stays down:</strong> switch to the offline roster
            (check government/college ID against Name + Booking ID + Seat), mark
            admitted entries with a highlighter/timestamp + gate volunteer initials
            on <em>one master sheet</em> (split alphabetically A–M / N–Z across
            two desks so no one gets double-admitted offline).
          </li>
          <li>
            <strong>After connectivity returns:</strong> immediately use the
            scanner&apos;s manual search to record every offline admission in the
            database so the audit log and headcount stay accurate.
          </li>
        </ol>
      </section>
    </div>
  );
}
