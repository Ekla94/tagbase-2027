"use client";

import { AlertTriangle, Loader2, Search, ShieldCheck, WifiOff, XCircle } from "lucide-react";
import Link from "next/link";
import { Html5Qrcode } from "html5-qrcode";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatTimestampIST } from "@/lib/format";
import { CheckmarkDraw } from "./CheckmarkDraw";
import { DecodeText } from "./DecodeText";
import { IconSwap } from "./IconSwap";
import type { OrganizerPermissionsView } from "./OrganizerDashboardClient";
import { useToast } from "./ToastProvider";

interface ScanResultView {
  verdict: "GREEN" | "YELLOW" | "RED";
  code: string;
  message: string;
  booking?: {
    id: string;
    bookingCode: string;
    status: string;
    attendeeName: string;
    seatLabel: string | null;
    originalSeatNumber: number;
    checkedInAt: string | null;
    checkedInByName: string | null;
  };
}

interface NetworkErrorState {
  message: string;
  payloadToRetry?: string;
}

interface SearchBookingRow {
  id: string;
  bookingCode: string;
  status: string;
  seatLabel: string | null;
  originalSeatNumber: number;
  checkedInAt: string | null;
  checkedInByName: string | null;
  attendee: { name: string; email: string };
}

const SCANNER_ELEMENT_ID = "tagbase-qr-reader";

export function ScannerClient({
  permissions,
}: {
  permissions: OrganizerPermissionsView;
}) {
  const { pushToast } = useToast();
  const scannerRef = useRef<Html5Qrcode | null>(null);
  // Synchronous lock ensures ONE decode triggers exactly ONE HTTP request.
  const scanLockedRef = useRef(false);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraPaused, setCameraPaused] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualPayload, setManualPayload] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ScanResultView | null>(null);
  const [networkError, setNetworkError] = useState<NetworkErrorState | null>(
    null
  );

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchBookingRow[]>([]);
  const [searching, setSearching] = useState(false);

  // Phase 10 #2: Inline expandable Undo reason panel (replaces window.prompt)
  const [undoTarget, setUndoTarget] = useState<{
    id: string;
    bookingCode: string;
  } | null>(null);
  const [undoReason, setUndoReason] = useState("");
  const undoInputRef = useRef<HTMLInputElement | null>(null);
  const undoTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});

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

  const stopCamera = useCallback(async () => {
    const inst = scannerRef.current;
    scannerRef.current = null;
    if (inst) {
      try {
        await inst.stop();
        inst.clear();
      } catch {
        // ignore already stopped errors
      }
    }
    setCameraActive(false);
    setCameraPaused(false);
  }, []);

  const pauseCameraAfterDecode = useCallback(() => {
    const inst = scannerRef.current;
    if (!inst) return;
    try {
      inst.pause(true);
      setCameraPaused(true);
    } catch {
      void stopCamera();
    }
  }, [stopCamera]);

  const submitQr = useCallback(
    async (payload: string) => {
      if (!permissions.canScan) {
        setNetworkError(null);
        setResult({
          verdict: "RED",
          code: "FORBIDDEN",
          message: "You do not have permission to scan tickets.",
        });
        return;
      }

      const trimmed = payload.trim();
      if (!trimmed) return;

      setNetworkError(null);
      setResult(null);
      setSubmitting(true);
      try {
        const res = await fetch("/api/organizer/checkin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "qr", payload: trimmed }),
        });

        // Keep 5xx outages strictly separate from valid/invalid ticket verdicts.
        if (res.status >= 500) {
          setNetworkError({
            message:
              "Server error while checking this ticket. Do not turn the attendee away — tap Retry.",
            payloadToRetry: trimmed,
          });
          return;
        }

        const data = await res.json().catch(() => null);
        if (data && data.verdict) {
          setResult(data as ScanResultView);
        } else {
          setNetworkError({
            message:
              data?.error ??
              "Could not read verification response. Please retry.",
            payloadToRetry: trimmed,
          });
        }
      } catch {
        setNetworkError({
          message:
            "Network error — could not reach the server. Check connection and tap Retry, or use the offline roster.",
          payloadToRetry: trimmed,
        });
      } finally {
        setSubmitting(false);
      }
    },
    [permissions.canScan]
  );

  const startCamera = useCallback(async () => {
    if (!permissions.canScan) return;
    setCameraError(null);
    setResult(null);
    setNetworkError(null);
    scanLockedRef.current = false;

    try {
      const scanner = new Html5Qrcode(SCANNER_ELEMENT_ID);
      scannerRef.current = scanner;
      await scanner.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        (decodedText) => {
          if (scanLockedRef.current) return;
          scanLockedRef.current = true;
          pauseCameraAfterDecode();
          void submitQr(decodedText);
        },
        () => {
          // ignore per-frame decode misses
        }
      );
      setCameraActive(true);
      setCameraPaused(false);
    } catch (err) {
      scannerRef.current = null;
      setCameraActive(false);
      setCameraPaused(false);
      setCameraError(
        err instanceof Error
          ? `Camera unavailable: ${err.message}`
          : "Could not access camera. Check HTTPS/permissions or paste the code below."
      );
    }
  }, [pauseCameraAfterDecode, permissions.canScan, submitQr]);

  const handleScanNextTicket = useCallback(() => {
    setResult(null);
    setNetworkError(null);
    setManualPayload("");
    scanLockedRef.current = false;

    const inst = scannerRef.current;
    if (inst && cameraActive) {
      try {
        inst.resume();
        setCameraPaused(false);
      } catch {
        void startCamera();
      }
    }
  }, [cameraActive, startCamera]);

  useEffect(() => {
    return () => {
      void stopCamera();
    };
  }, [stopCamera]);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    setNetworkError(null);
    try {
      const params = new URLSearchParams({ q: searchQuery.trim() });
      const res = await fetch(`/api/organizer/bookings?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        setNetworkError({ message: "Search request failed. Please retry." });
        return;
      }
      const data = await res.json();
      setSearchResults(data.bookings ?? []);
    } catch {
      setNetworkError({
        message: "Network error while searching attendees. Please retry.",
      });
    } finally {
      setSearching(false);
    }
  }

  async function handleManualCheckIn(bookingId: string) {
    setSubmitting(true);
    setNetworkError(null);
    try {
      const res = await fetch("/api/organizer/checkin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "manual",
          bookingId,
          note: "Manual check-in at gate after verifying physical ID",
        }),
      });
      if (res.status >= 500) {
        setNetworkError({
          message: "Server error during manual check-in. Please retry.",
        });
        return;
      }
      const data = await res.json().catch(() => null);
      if (data && data.verdict) {
        setResult(data as ScanResultView);
      } else {
        setNetworkError({
          message: data?.error ?? "Manual check-in failed. Please retry.",
        });
      }
      if (searchQuery.trim()) {
        const params = new URLSearchParams({ q: searchQuery.trim() });
        const r = await fetch(`/api/organizer/bookings?${params.toString()}`, {
          cache: "no-store",
        });
        if (r.ok) {
          const j = await r.json();
          setSearchResults(j.bookings ?? []);
        }
      }
    } catch {
      setNetworkError({
        message: "Network error during manual check-in. Please retry.",
      });
    } finally {
      setSubmitting(false);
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

  async function submitUndo(bookingId: string, bookingCode: string) {
    const trimmed = undoReason.trim();
    if (trimmed.length < 3) return;
    setNetworkError(null);
    try {
      const res = await fetch("/api/organizer/checkin/undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookingId, reason: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        pushToast("info", `Check-in undone for ${bookingCode}.`);
        closeUndoPanel(false);
        setResult({
          verdict: "YELLOW",
          code: "UNDONE",
          message: `Check-in undone for ${bookingCode}.`,
        });
      } else if (res.status >= 500) {
        setNetworkError({
          message: "Server error while undoing check-in. Please retry.",
        });
      } else {
        setResult({
          verdict: "RED",
          code: "ERROR",
          message: data.error ?? "Undo failed.",
        });
      }
      if (searchQuery.trim()) {
        const params = new URLSearchParams({ q: searchQuery.trim() });
        const r = await fetch(`/api/organizer/bookings?${params.toString()}`, {
          cache: "no-store",
        });
        if (r.ok) {
          const j = await r.json();
          setSearchResults(j.bookings ?? []);
        }
      }
    } catch {
      setNetworkError({
        message: "Network error while undoing check-in. Please retry.",
      });
    }
  }

  const verdictConfig: Record<
    ScanResultView["verdict"],
    { word: string; style: string }
  > = {
    GREEN: {
      word: "VALID",
      style: "border-status-ok bg-status-ok-bg text-status-ok-text",
    },
    YELLOW: {
      word: "ALREADY USED",
      style: "border-status-warn bg-status-warn-bg text-status-warn-text",
    },
    RED: {
      word: "INVALID",
      style: "border-status-bad bg-status-bad-bg text-status-bad-text",
    },
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-rule pb-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            Gate Entry
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-fg">
            Gate Scanner
          </h1>
        </div>
        <Link
          href="/organizer"
          className="inline-flex min-h-[44px] items-center border border-rule-strong px-4 text-xs font-semibold uppercase tracking-[0.06em] text-fg hover:border-fg hover:bg-surface"
        >
          Dashboard
        </Link>
      </header>

      {permissions.isDemoOrganizer && (
        <div
          role="note"
          className="border-l-4 border-status-warn bg-status-warn-bg px-4 py-3 text-sm text-status-warn-text"
        >
          <strong>Demo scanner mode:</strong> You can scan and check in tickets
          (including GREEN &rarr; YELLOW duplicate checks). Attendee and scanner
          names are masked, and Undo remains restricted to full organizers.
        </div>
      )}

      {/* Verifying state */}
      {submitting && !result && !networkError && (
        <section className="border-l-4 border-rule-strong bg-surface p-5 text-sm font-semibold text-fg">
          Checking ticket...
        </section>
      )}

      {/* Network error — strictly neutral, never GREEN valid or RED invalid */}
      {networkError && (
        <section
          role="alert"
          className="border-2 border-rule-strong bg-surface p-5 text-fg"
        >
          <div className="flex items-start gap-3">
            <WifiOff aria-hidden="true" className="mt-0.5 h-8 w-8 shrink-0 text-fg" />
            <div className="min-w-0 flex-1">
              <p className="font-poster text-3xl uppercase leading-none text-fg">
                Not Verified
              </p>
              <p className="mt-2 text-sm font-medium leading-snug text-fg">
                {networkError.message}
              </p>
            </div>
          </div>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row">
            {networkError.payloadToRetry && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submitQr(networkError.payloadToRetry!)}
                className="min-h-[52px] flex-1 rounded-[2px] bg-vermilion px-5 text-sm font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover"
              >
                Retry Verification
              </button>
            )}
            <button
              type="button"
              onClick={handleScanNextTicket}
              className="min-h-[52px] flex-1 border border-rule-strong bg-bg px-5 text-sm font-semibold uppercase tracking-[0.05em] text-fg hover:border-fg"
            >
              Scan Next Ticket
            </button>
          </div>
        </section>
      )}

      {/* Instant full-width verdict banner (stays locked until "Scan Next Ticket") */}
      {result && (
        <section
          role="status"
          className={`border-2 p-5 sm:p-6 ${verdictConfig[result.verdict].style} ${
            result.verdict === "GREEN" ? "tb-pulse-confirm" : ""
          }`}
        >
          <div className="flex items-start gap-3.5">
            {result.verdict === "GREEN" ? (
              <CheckmarkDraw className="mt-0.5 h-10 w-10" />
            ) : result.verdict === "YELLOW" ? (
              <AlertTriangle aria-hidden="true" className="mt-0.5 h-10 w-10 shrink-0" />
            ) : (
              <XCircle aria-hidden="true" className="mt-0.5 h-10 w-10 shrink-0" />
            )}
            <div className="min-w-0 flex-1">
              {result.code.replaceAll("_", " ") !==
                verdictConfig[result.verdict].word && (
                <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] opacity-85">
                  {result.code}
                </p>
              )}
              <h2 className="mt-0.5 font-poster text-4xl uppercase leading-[0.92] sm:text-5xl">
                {verdictConfig[result.verdict].word}
              </h2>
              <p className="mt-2 text-sm font-medium">{result.message}</p>
            </div>
          </div>

          {result.booking && (
            <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-2 border-t border-current/25 pt-4 text-sm sm:grid-cols-3">
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.12em] opacity-75">
                  Attendee
                </dt>
                <dd className="font-semibold">{result.booking.attendeeName}</dd>
              </div>
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.12em] opacity-75">
                  Booking / Seat
                </dt>
                <dd className="flex flex-wrap items-baseline gap-x-2 font-mono font-semibold tabular-nums">
                  <span className="whitespace-nowrap">
                    <DecodeText text={result.booking.bookingCode} />
                  </span>
                  <span className="whitespace-nowrap">
                    {result.booking.seatLabel ??
                      `#${result.booking.originalSeatNumber}`}
                  </span>
                </dd>
              </div>
              {result.booking.checkedInAt && (
                <div className="col-span-2 sm:col-span-1">
                  <dt className="font-mono text-[10px] uppercase tracking-[0.12em] opacity-75">
                    Checked In
                  </dt>
                  <dd className="font-semibold tabular-nums">
                    {formatTimestampIST(result.booking.checkedInAt)}
                    {result.booking.checkedInByName
                      ? ` · ${result.booking.checkedInByName}`
                      : ""}
                  </dd>
                </div>
              )}
            </dl>
          )}

          {/* Big one-handed button */}
          <button
            type="button"
            onClick={handleScanNextTicket}
            className="mt-5 flex min-h-[54px] w-full items-center justify-center rounded-[2px] bg-vermilion px-5 text-base font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover"
          >
            Scan Next Ticket
          </button>
        </section>
      )}

      {/* Camera scanner (Phase 10 #6: dims ONLY camera/entry when verdict is locked) */}
      <section
        className={`border-t border-rule pt-5 transition-opacity duration-[var(--tb-dur-mid)] ${
          result || networkError ? "tb-dim-locked" : "opacity-100"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-fg">Camera QR Scanner</h2>
            {cameraActive && cameraPaused && (
              <p className="text-xs text-status-warn-text">
                Paused after scan. Tap &ldquo;Scan Next Ticket&rdquo; to resume.
              </p>
            )}
          </div>
          {!cameraActive ? (
            <button
              type="button"
              disabled={!permissions.canScan}
              onClick={startCamera}
              className="min-h-[48px] w-full rounded-[2px] bg-vermilion px-4 text-xs font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover disabled:cursor-not-allowed disabled:opacity-40 sm:w-auto"
            >
              Start Camera
            </button>
          ) : (
            <div className="flex flex-wrap gap-2">
              {cameraPaused && (
                <button
                  type="button"
                  onClick={handleScanNextTicket}
                  className="min-h-[44px] rounded-[2px] bg-vermilion px-4 text-xs font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover"
                >
                  Scan Next Ticket
                </button>
              )}
              <button
                type="button"
                onClick={stopCamera}
                className="min-h-[44px] border border-status-bad px-4 text-xs font-semibold uppercase tracking-[0.05em] text-status-bad-text hover:bg-status-bad-bg"
              >
                Stop Camera
              </button>
            </div>
          )}
        </div>

        <div
          id={SCANNER_ELEMENT_ID}
          className="mt-4 overflow-hidden border border-rule bg-surface"
        />

        {cameraError && (
          <p className="mt-3 text-xs font-medium text-status-bad-text">
            {cameraError}
          </p>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (cameraActive && !cameraPaused) pauseCameraAfterDecode();
            scanLockedRef.current = true;
            void submitQr(manualPayload);
          }}
          className="mt-4 flex flex-col gap-2 sm:flex-row"
        >
          <input
            type="text"
            value={manualPayload}
            onChange={(e) => setManualPayload(e.target.value)}
            placeholder="Paste QR token payload (tb1.xxx.yyy)"
            disabled={!permissions.canScan}
            className="min-h-[46px] flex-1 rounded-[2px] border border-rule-strong bg-bg px-3 font-mono text-xs text-fg placeholder:text-muted/70 disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={!permissions.canScan || submitting || !manualPayload.trim()}
            className="inline-flex min-h-[48px] items-center justify-center gap-2 border border-rule-strong bg-surface px-5 text-xs font-semibold uppercase tracking-[0.06em] text-fg hover:border-fg disabled:cursor-not-allowed disabled:opacity-40"
          >
            <IconSwap
              active={submitting}
              className="h-4 w-4"
              first={<ShieldCheck className="h-4 w-4" />}
              second={<Loader2 className="h-4 w-4 animate-spin" />}
            />
            <span>Verify Code</span>
          </button>
        </form>
      </section>

      {/* Manual search & ID check */}
      <section className="border-t border-rule pt-5">
        <h2 className="text-sm font-semibold text-fg">
          Manual Check-In (After ID Check)
        </h2>
        <p className="mt-1 text-xs text-muted">
          Use when a phone battery dies or a QR will not scan.
        </p>

        <form onSubmit={handleSearch} className="mt-3 flex gap-2">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              permissions.canSeeUnmaskedEmails
                ? "Name, email, or TB27-..."
                : "TB27-, order/pay ID..."
            }
            className="min-h-[46px] flex-1 rounded-[2px] border border-rule-strong bg-bg px-3 text-sm text-fg placeholder:text-muted/70"
          />
          <button
            type="submit"
            disabled={searching}
            className="inline-flex min-h-[46px] items-center justify-center gap-2 border border-rule-strong bg-surface px-4 text-xs font-semibold uppercase tracking-[0.06em] text-fg hover:border-fg disabled:opacity-50"
          >
            <IconSwap
              active={searching}
              className="h-4 w-4"
              first={<Search className="h-4 w-4" />}
              second={<Loader2 className="h-4 w-4 animate-spin" />}
            />
            <span>Search</span>
          </button>
        </form>

        {searchResults.length > 0 && (
          <div className="mt-4 divide-y divide-rule border border-rule bg-surface">
            {searchResults.map((row) => (
              <div
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-fg">
                    {row.attendee.name}{" "}
                    <span className="font-mono text-xs text-accent-text">
                      ({row.bookingCode})
                    </span>
                  </p>
                  <p className="break-all font-mono text-xs text-muted">
                    {row.attendee.email} · {row.status} ·{" "}
                    {row.seatLabel ?? `#${row.originalSeatNumber}`}
                  </p>
                  {row.checkedInAt && (
                    <p className="mt-0.5 text-xs font-medium text-status-warn-text tabular-nums">
                      Checked in {formatTimestampIST(row.checkedInAt)} ·{" "}
                      {row.checkedInByName ?? "Organizer"}
                    </p>
                  )}
                </div>
                <div className="flex gap-2">
                  {row.status === "CONFIRMED" && !row.checkedInAt && (
                    <button
                      type="button"
                      disabled={!permissions.canScan || submitting}
                      onClick={() => handleManualCheckIn(row.id)}
                      className="min-h-[44px] border border-status-ok bg-status-ok-bg px-3.5 text-xs font-semibold text-status-ok-text disabled:opacity-40"
                    >
                      Check In
                    </button>
                  )}
                  {row.checkedInAt && (
                    <button
                      ref={(el) => {
                        undoTriggerRefs.current[row.id] = el;
                      }}
                      type="button"
                      aria-expanded={undoTarget?.id === row.id}
                      disabled={!permissions.canWrite || submitting}
                      onClick={() => openUndoPanel(row.id, row.bookingCode)}
                      className="min-h-[44px] border border-status-bad bg-status-bad-bg px-3.5 text-xs font-semibold text-status-bad-text disabled:opacity-40"
                    >
                      Undo
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        <div
          className="tb-expand mt-3"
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
                  void submitUndo(undoTarget.id, undoTarget.bookingCode);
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
                    disabled={undoReason.trim().length < 3}
                    className="inline-flex min-h-[44px] items-center justify-center border border-status-bad bg-status-bad-bg px-4 text-xs font-semibold uppercase tracking-[0.05em] text-status-bad-text disabled:opacity-40"
                  >
                    Confirm Undo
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
    </div>
  );
}
