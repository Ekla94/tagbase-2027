"use client";

import Link from "next/link";
import { Html5Qrcode } from "html5-qrcode";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatTimestampIST } from "@/lib/format";
import type { OrganizerPermissionsView } from "./OrganizerDashboardClient";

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
  const scannerRef = useRef<Html5Qrcode | null>(null);
  // Synchronous lock ensures exactly ONE decode triggers ONE HTTP request.
  const scanLockedRef = useRef(false);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraPaused, setCameraPaused] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualPayload, setManualPayload] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ScanResultView | null>(null);
  const [networkError, setNetworkError] = useState<NetworkErrorState | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchBookingRow[]>([]);
  const [searching, setSearching] = useState(false);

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
      // Fallback: stop camera if pause is unsupported on a specific browser
      void stopCamera();
    }
  }, [stopCamera]);

  const submitQr = useCallback(
    async (payload: string) => {
      if (!permissions.canWrite) {
        setNetworkError(null);
        setResult({
          verdict: "RED",
          code: "FORBIDDEN",
          message: "View-only demo organizer cannot perform check-ins.",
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

        // Distinguish server outages (5xx) from actual ticket verdicts (200/400/409).
        if (res.status >= 500) {
          setNetworkError({
            message:
              "Server error while checking this ticket. Do NOT turn the attendee away yet — tap Retry.",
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
        // Network error must NEVER display as GREEN valid or RED invalid!
        setNetworkError({
          message:
            "Network error — could not reach the server. Check connection and tap Retry, or use the offline backup roster.",
          payloadToRetry: trimmed,
        });
      } finally {
        setSubmitting(false);
      }
    },
    [permissions.canWrite]
  );

  const startCamera = useCallback(async () => {
    if (!permissions.canWrite) return;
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
          // Immediately ignore every subsequent frame until volunteer taps "Scan Next Ticket"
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
          : "Could not access camera. Check HTTPS/permissions or use manual code entry."
      );
    }
  }, [pauseCameraAfterDecode, permissions.canWrite, submitQr]);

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

  async function handleUndo(bookingId: string, bookingCode: string) {
    const reason = window.prompt(
      `Undo check-in for ${bookingCode}. Enter mandatory reason:`
    );
    if (!reason || reason.trim().length < 3) return;
    setNetworkError(null);
    try {
      const res = await fetch("/api/organizer/checkin/undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookingId, reason: reason.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setResult({
          verdict: "YELLOW",
          code: "UNDONE",
          message: `Check-in undone for ${bookingCode}. Audit logged.`,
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

  const verdictStyles: Record<ScanResultView["verdict"], string> = {
    GREEN: "border-emerald-400 bg-emerald-50 text-emerald-950",
    YELLOW: "border-amber-400 bg-amber-50 text-amber-950",
    RED: "border-red-400 bg-red-50 text-red-950",
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Venue Gate Scanner
          </h1>
          <p className="text-sm text-slate-600">
            Scan signed QR tickets or verify by name/email after checking ID.
          </p>
        </div>
        <Link
          href="/organizer"
          className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Back to Dashboard
        </Link>
      </div>

      {permissions.isDemoOrganizer && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <strong>View-only mode:</strong> Demo organizer cannot check in or
          undo tickets. All write calls are blocked on the server.
        </div>
      )}

      {/* Verifying indicator */}
      {submitting && !result && !networkError && (
        <section className="rounded-2xl border border-indigo-200 bg-indigo-50 p-5 text-center text-indigo-900">
          <p className="text-sm font-semibold">Verifying ticket with server...</p>
        </section>
      )}

      {/* Network error (distinct from GREEN/YELLOW/RED ticket verdicts!) */}
      {networkError && (
        <section
          role="alert"
          className="rounded-2xl border-2 border-slate-400 bg-slate-100 p-5 text-slate-900 shadow-sm"
        >
          <p className="text-xs font-bold uppercase tracking-wider text-slate-600">
            Connection Issue · Not Verified
          </p>
          <p className="mt-1 text-base font-semibold">{networkError.message}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            {networkError.payloadToRetry && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submitQr(networkError.payloadToRetry!)}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Retry Verification
              </button>
            )}
            <button
              type="button"
              onClick={handleScanNextTicket}
              className="rounded-lg border border-slate-400 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              Scan Next Ticket
            </button>
          </div>
        </section>
      )}

      {/* Verdict banner — stays on screen until volunteer taps "Scan Next Ticket" */}
      {result && (
        <section
          role="status"
          className={`rounded-2xl border-2 p-5 shadow-sm ${verdictStyles[result.verdict]}`}
        >
          <p className="text-xs font-bold uppercase tracking-wider">
            {result.verdict} · {result.code}
          </p>
          <p className="mt-1 text-xl font-bold">{result.message}</p>
          {result.booking && (
            <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-xs opacity-70">Attendee</dt>
                <dd className="font-semibold">{result.booking.attendeeName}</dd>
              </div>
              <div>
                <dt className="text-xs opacity-70">Booking / Seat</dt>
                <dd className="font-mono font-semibold">
                  {result.booking.bookingCode} ·{" "}
                  {result.booking.seatLabel ?? `#${result.booking.originalSeatNumber}`}
                </dd>
              </div>
              {result.booking.checkedInAt && (
                <div className="col-span-2 sm:col-span-1">
                  <dt className="text-xs opacity-70">Checked in</dt>
                  <dd className="font-semibold">
                    {formatTimestampIST(result.booking.checkedInAt)}
                    {result.booking.checkedInByName
                      ? ` by ${result.booking.checkedInByName}`
                      : ""}
                  </dd>
                </div>
              )}
            </dl>
          )}
          <div className="mt-4">
            <button
              type="button"
              onClick={handleScanNextTicket}
              className="w-full rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 sm:w-auto"
            >
              Scan Next Ticket
            </button>
          </div>
        </section>
      )}

      {/* Camera QR scanner */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Camera QR Scanner
            </h2>
            {cameraActive && cameraPaused && (
              <p className="text-xs font-medium text-amber-700">
                Paused after scan — tap &ldquo;Scan Next Ticket&rdquo; to resume.
              </p>
            )}
          </div>
          {!cameraActive ? (
            <button
              type="button"
              disabled={!permissions.canWrite}
              onClick={startCamera}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
            >
              Start Camera
            </button>
          ) : (
            <div className="flex gap-2">
              {cameraPaused && (
                <button
                  type="button"
                  onClick={handleScanNextTicket}
                  className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                >
                  Scan Next Ticket
                </button>
              )}
              <button
                type="button"
                onClick={stopCamera}
                className="rounded-lg border border-red-300 bg-white px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
              >
                Stop Camera
              </button>
            </div>
          )}
        </div>

        <div
          id={SCANNER_ELEMENT_ID}
          className="mt-4 overflow-hidden rounded-xl bg-slate-100"
        />

        {cameraError && (
          <p className="mt-3 text-xs font-medium text-red-700">{cameraError}</p>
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
            disabled={!permissions.canWrite}
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs disabled:bg-slate-100"
          />
          <button
            type="submit"
            disabled={!permissions.canWrite || submitting || !manualPayload.trim()}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
          >
            Verify Code
          </button>
        </form>
      </section>

      {/* Manual search & ID check */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-bold text-slate-900">
          Manual Check-In (Name / Email / Booking ID)
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          Use when a phone battery dies or QR won&apos;t scan. Always verify
          physical college/government ID first.
        </p>

        <form onSubmit={handleSearch} className="mt-3 flex gap-2">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              permissions.canSeeUnmaskedEmails
                ? "Search attendee name, email, or TB27-..."
                : "Search attendee name or TB27-..."
            }
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={searching}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            {searching ? "Searching..." : "Search"}
          </button>
        </form>

        {searchResults.length > 0 && (
          <div className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
            {searchResults.map((row) => (
              <div
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
              >
                <div>
                  <p className="font-semibold text-slate-900">
                    {row.attendee.name}{" "}
                    <span className="font-mono text-xs text-indigo-700">
                      ({row.bookingCode})
                    </span>
                  </p>
                  <p className="font-mono text-xs text-slate-600">
                    {row.attendee.email} · {row.status} · Seat{" "}
                    {row.seatLabel ?? `#${row.originalSeatNumber}`}
                  </p>
                  {row.checkedInAt && (
                    <p className="text-xs font-medium text-amber-800">
                      Checked in {formatTimestampIST(row.checkedInAt)} by{" "}
                      {row.checkedInByName ?? "Organizer"}
                    </p>
                  )}
                </div>
                <div className="flex gap-2">
                  {row.status === "CONFIRMED" && !row.checkedInAt && (
                    <button
                      type="button"
                      disabled={!permissions.canWrite || submitting}
                      onClick={() => handleManualCheckIn(row.id)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                    >
                      Check In
                    </button>
                  )}
                  {row.checkedInAt && (
                    <button
                      type="button"
                      disabled={!permissions.canWrite || submitting}
                      onClick={() => handleUndo(row.id, row.bookingCode)}
                      className="rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Undo
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
