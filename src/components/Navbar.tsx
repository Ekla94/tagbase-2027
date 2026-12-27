"use client";

import Link from "next/link";
import { Menu, X } from "lucide-react";
import { signOut, useSession } from "next-auth/react";
import { useEffect, useRef, useState } from "react";
import { EVENT_NAME } from "@/lib/constants";
import { IconSwap } from "./IconSwap";
import { ThemeToggle } from "./ThemeToggle";

const ROLE_LABELS: Record<string, string> = {
  ORGANIZER: "Organizer",
  DEMO_ORGANIZER: "Demo · Read-Only",
  ATTENDEE: "Attendee",
};

const ROLE_STYLES: Record<string, string> = {
  ORGANIZER: "border-status-ok/70 text-status-ok-text",
  DEMO_ORGANIZER: "border-status-warn/70 text-status-warn-text",
  ATTENDEE: "border-rule-strong text-muted",
};

export function Navbar() {
  const { data: session, status } = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);

  const user = session?.user;
  const canViewOrganizer =
    user?.role === "ORGANIZER" || user?.role === "DEMO_ORGANIZER";
  const showMyTickets = user?.role === "ATTENDEE";

  function closeMenu(returnFocus = false) {
    setMenuOpen(false);
    if (returnFocus) {
      window.setTimeout(() => menuBtnRef.current?.focus(), 0);
    }
  }

  useEffect(() => {
    if (!menuOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeMenu(true);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  // Keep closed drawer inert so hidden links are never focusable via Tab
  useEffect(() => {
    const el = drawerRef.current;
    if (!el) return;
    if (menuOpen) {
      el.removeAttribute("inert");
    } else {
      el.setAttribute("inert", "");
    }
  }, [menuOpen]);

  return (
    <header className="sticky top-0 z-40 border-b border-rule bg-bg">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-4 sm:h-16 sm:gap-4 sm:px-6">
        {/* Wordmark */}
        <Link
          href="/"
          onClick={() => closeMenu()}
          className="flex min-h-[44px] items-center gap-2 text-fg hover:text-accent-text"
        >
          <span
            aria-hidden="true"
            className="inline-block h-4 w-2.5 bg-vermilion"
          />
          <span className="font-poster text-xl uppercase leading-none tracking-[0.03em] sm:text-2xl">
            {EVENT_NAME}
          </span>
        </Link>

        {/* Desktop navigation */}
        <nav
          aria-label="Primary"
          className="hidden items-center gap-1.5 text-sm md:flex"
        >
          {status === "loading" ? (
            <span className="h-9 w-24 bg-surface" />
          ) : user ? (
            <>
              {showMyTickets && (
                <Link
                  href="/tickets"
                  className="inline-flex min-h-[44px] items-center px-3 font-medium text-fg hover:text-accent-text"
                >
                  My Tickets
                </Link>
              )}
              {canViewOrganizer && (
                <>
                  <Link
                    href="/organizer"
                    className="inline-flex min-h-[44px] items-center px-3 font-medium text-fg hover:text-accent-text"
                  >
                    Organizer
                  </Link>
                  <Link
                    href="/organizer/scan"
                    className="inline-flex min-h-[44px] items-center px-3 font-medium text-fg hover:text-accent-text"
                  >
                    Scanner
                  </Link>
                </>
              )}
              <span
                className={`ml-1 inline-flex items-center border px-2 py-1 font-mono text-[11px] font-medium uppercase tracking-[0.08em] ${
                  ROLE_STYLES[user.role] ?? ROLE_STYLES.ATTENDEE
                }`}
              >
                {ROLE_LABELS[user.role] ?? user.role}
              </span>
              <button
                type="button"
                onClick={() => signOut({ callbackUrl: "/" })}
                className="ml-1 inline-flex min-h-[44px] items-center border border-rule-strong px-3.5 font-medium text-fg hover:border-fg hover:bg-surface"
              >
                Log out
              </button>
            </>
          ) : (
            <>
              <Link
                href="/login"
                className="inline-flex min-h-[44px] items-center px-3 font-medium text-fg hover:text-accent-text"
              >
                Log in
              </Link>
              <Link
                href="/signup"
                className="ml-1 inline-flex min-h-[44px] items-center rounded-[2px] bg-vermilion px-4 font-bold uppercase tracking-[0.04em] text-vermilion-ink hover:bg-vermilion-hover"
              >
                Sign up
              </Link>
            </>
          )}
          <div className="ml-1">
            <ThemeToggle />
          </div>
        </nav>

        {/* Mobile controls */}
        <div className="flex items-center gap-2 md:hidden">
          <ThemeToggle />
          <button
            ref={menuBtnRef}
            type="button"
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen}
            aria-controls="mobile-nav-drawer"
            onClick={() => setMenuOpen((prev) => !prev)}
            className="inline-flex h-11 w-11 items-center justify-center border border-rule-strong text-fg transition-[border-color,background-color] duration-[var(--tb-dur-fast)] hover:border-fg hover:bg-surface"
          >
            <IconSwap
              active={menuOpen}
              className="h-5 w-5"
              first={<Menu className="h-5 w-5" />}
              second={<X className="h-5 w-5" />}
            />
          </button>
        </div>
      </div>

      {/* Phase 10 #2: Mobile drawer expands smoothly from header; hidden content is inert */}
      <div
        className="tb-expand md:hidden"
        data-open={menuOpen ? "true" : "false"}
      >
        <div>
          <nav
            ref={drawerRef}
            id="mobile-nav-drawer"
            aria-label="Mobile"
            aria-hidden={!menuOpen}
            className="border-t border-rule bg-surface px-4 py-3"
          >
            <div className="flex flex-col divide-y divide-rule text-sm">
              {status === "loading" ? (
                <div className="py-3 text-muted">Loading...</div>
              ) : user ? (
                <>
                  <div className="flex items-center justify-between gap-2 py-3">
                    <span className="truncate font-medium text-fg">
                      {user.name}
                    </span>
                    <span
                      className={`shrink-0 border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.08em] ${
                        ROLE_STYLES[user.role] ?? ROLE_STYLES.ATTENDEE
                      }`}
                    >
                      {ROLE_LABELS[user.role] ?? user.role}
                    </span>
                  </div>
                  {showMyTickets && (
                    <Link
                      href="/tickets"
                      onClick={() => closeMenu()}
                      className="flex min-h-[44px] items-center font-medium text-fg transition-opacity duration-[var(--tb-dur-fast)] hover:text-accent-text"
                    >
                      My Tickets
                    </Link>
                  )}
                  {canViewOrganizer && (
                    <>
                      <Link
                        href="/organizer"
                        onClick={() => closeMenu()}
                        className="flex min-h-[44px] items-center font-medium text-fg transition-opacity duration-[var(--tb-dur-fast)] hover:text-accent-text"
                      >
                        Organizer Dashboard
                      </Link>
                      <Link
                        href="/organizer/scan"
                        onClick={() => closeMenu()}
                        className="flex min-h-[44px] items-center font-medium text-fg transition-opacity duration-[var(--tb-dur-fast)] hover:text-accent-text"
                      >
                        Gate Scanner
                      </Link>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      closeMenu();
                      void signOut({ callbackUrl: "/" });
                    }}
                    className="flex min-h-[44px] w-full items-center text-left font-medium text-fg transition-opacity duration-[var(--tb-dur-fast)] hover:text-accent-text"
                  >
                    Log out
                  </button>
                </>
              ) : (
                <>
                  <Link
                    href="/login"
                    onClick={() => closeMenu()}
                    className="flex min-h-[44px] items-center font-medium text-fg transition-opacity duration-[var(--tb-dur-fast)] hover:text-accent-text"
                  >
                    Log in
                  </Link>
                  <div className="pt-3">
                    <Link
                      href="/signup"
                      onClick={() => closeMenu()}
                      className="flex min-h-[48px] w-full items-center justify-center rounded-[2px] bg-vermilion px-4 font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover"
                    >
                      Sign up
                    </Link>
                  </div>
                </>
              )}
            </div>
          </nav>
        </div>
      </div>
    </header>
  );
}
