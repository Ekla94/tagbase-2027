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
  const lastScanRef = useRef<{ payload: string; at: number }>({
    payload: "",
    at: 0,
  });

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualPayload, setManualPayload] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ScanResultView | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchBookingRow[]>([]);
  const [searching, setSearching] = useState(false);

  const submitQr = useCallback(
    async (payload: string) => {
      if (!permissions.canWrite) {
        setResult({
          verdict: "RED",
          code: "FORBIDDEN",
          message: "View-only demo organizer cannot perform check-ins.",
        });
        return;
      }

      const trimmed = payload.trim();
      if (!trimmed) return;

      setSubmitting(true);
      try {
        const res = await fetch("/api/organizer/checkin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "qr", payload: trimmed }),
        });
        const data = await res.json().catch(() => ({}));
        if (data.verdict) {
          setResult(data as ScanResultView);
        } else {
          setResult({
            verdict: "RED",
            code: "ERROR",
            message: data.error ?? "Check-in request failed.",
          });
        }
      } catch {
        setResult({
          verdict: "RED",
          code: "NETWORK_ERROR",
          message: "Network error — check internet connection or use backup roster.",
        });
      } finally {
        setSubmitting(false);
      }
    },
    [permissions.canWrite]
  );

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
  }, []);

  const startCamera = useCallback(async () => {
    if (!permissions.canWrite) return;
    setCameraError(null);
    try {
      const scanner = new Html5Qrcode(SCANNER_ELEMENT_ID);
      scannerRef.current = scanner;
      await scanner.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        (decodedText) => {
          const now = Date.now();
          if (
            decodedText === lastScanRef.current.payload &&
            now - lastScanRef.current.at < 2500
          ) {
            return;
          }
          lastScanRef.current = { payload: decodedText, at: now };
          void submitQr(decodedText);
        },
        () => {
          // ignore per-frame decode misses
        }
      );
      setCameraActive(true);
    } catch (err) {
      scannerRef.current = null;
      setCameraActive(false);
      setCameraError(
        err instanceof Error
          ? `Camera unavailable: ${err.message}`
          : "Could not access camera. Check HTTPS/permissions or use manual code entry."
      );
    }
  }, [permissions.canWrite, submitQr]);

  useEffect(() => {
    return () => {
      void stopCamera();
    };
  }, [stopCamera]);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      const params = new URLSearchParams({ q: searchQuery.trim() });
      const res = await fetch(`/api/organizer/bookings?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      setSearchResults(data.bookings ?? []);
    } finally {
      setSearching(false);
    }
  }

  async function handleManualCheckIn(bookingId: string) {
    setSubmitting(true);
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
      const data = await res.json().catch(() => ({}));
      if (data.verdict) {
        setResult(data as ScanResultView);
      } else {
        setResult({
          verdict: "RED",
          code: "ERROR",
          message: data.error ?? "Manual check-in failed.",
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
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUndo(bookingId: string, bookingCode: string) {
    const reason = window.prompt(
      `Undo check-in for ${bookingCode}. Enter mandatory reason:`
    );
    if (!reason || reason.trim().length < 3) return;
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

      {/* Verdict banner */}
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
        </section>
      )}

      {/* Camera QR scanner */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-slate-900">Camera QR Scanner</h2>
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
            <button
              type="button"
              onClick={stopCamera}
              className="rounded-lg border border-red-300 bg-white px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
            >
              Stop Camera
            </button>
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
