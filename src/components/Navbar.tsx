"use client";

import Link from "next/link";
import { signOut, useSession } from "next-auth/react";
import { EVENT_NAME } from "@/lib/constants";

const ROLE_BADGE_STYLES: Record<string, string> = {
  ORGANIZER: "bg-emerald-50 text-emerald-700 border-emerald-200",
  DEMO_ORGANIZER: "bg-amber-50 text-amber-800 border-amber-200",
  ATTENDEE: "bg-slate-100 text-slate-700 border-slate-200",
};

const ROLE_LABELS: Record<string, string> = {
  ORGANIZER: "Organizer",
  DEMO_ORGANIZER: "Demo Organizer (View Only)",
  ATTENDEE: "Attendee",
};

export function Navbar() {
  const { data: session, status } = useSession();
  const user = session?.user;
  const canViewOrganizer =
    user?.role === "ORGANIZER" || user?.role === "DEMO_ORGANIZER";

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Link
          href="/"
          className="text-base font-bold tracking-tight text-slate-900 hover:text-indigo-700"
        >
          {EVENT_NAME}
        </Link>

        <nav className="flex items-center gap-2 text-sm sm:gap-3">
          {status === "loading" ? (
            <span className="h-8 w-24 animate-pulse rounded-lg bg-slate-100" />
          ) : user ? (
            <>
              {user.role !== "DEMO_ORGANIZER" && (
                <Link
                  href="/tickets"
                  className="rounded-lg px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100"
                >
                  My Tickets
                </Link>
              )}
              {canViewOrganizer && (
                <Link
                  href="/organizer"
                  className="rounded-lg px-3 py-1.5 font-medium text-indigo-700 hover:bg-indigo-50"
                >
                  Organizer
                </Link>
              )}
              <span
                className={`hidden items-center rounded-full border px-2.5 py-0.5 text-xs font-medium sm:inline-flex ${
                  ROLE_BADGE_STYLES[user.role] ?? ROLE_BADGE_STYLES.ATTENDEE
                }`}
              >
                {ROLE_LABELS[user.role] ?? user.role}
              </span>
              <span className="hidden max-w-[140px] truncate text-slate-600 md:inline">
                {user.name}
              </span>
              <button
                type="button"
                onClick={() => signOut({ callbackUrl: "/" })}
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
              >
                Log out
              </button>
            </>
          ) : (
            <>
              <Link
                href="/login"
                className="rounded-lg px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100"
              >
                Log in
              </Link>
              <Link
                href="/signup"
                className="rounded-lg bg-indigo-600 px-3.5 py-1.5 font-medium text-white hover:bg-indigo-700"
              >
                Sign up
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
