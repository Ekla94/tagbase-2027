"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { useState } from "react";
import { useToast } from "./ToastProvider";

function sanitizeClientCallbackUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return "/";
  if (trimmed.includes("\\") || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return "/";
  }
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.origin !== window.location.origin) return "/";
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

export function LoginForm({ callbackUrl }: { callbackUrl: string }) {
  const router = useRouter();
  const { pushToast } = useToast();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const result = await signIn("credentials", {
        email: email.trim(),
        password,
        redirect: false,
      });

      if (!result || result.error) {
        if (result?.error === "TOO_MANY_REQUESTS") {
          setError(
            "Too many login attempts from your network. Please wait a few minutes and try again."
          );
        } else {
          setError("Invalid email or password.");
        }
        return;
      }

      pushToast("success", "Signed in.");
      router.push(sanitizeClientCallbackUrl(callbackUrl));
      router.refresh();
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && (
        <div
          role="alert"
          className="border-l-4 border-status-bad bg-status-bad-bg px-3.5 py-2.5 text-sm font-medium text-status-bad-text"
        >
          {error}
        </div>
      )}

      <div>
        <label
          htmlFor="login-email"
          className="block font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-muted"
        >
          Email
        </label>
        <input
          id="login-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="mt-1.5 block min-h-[46px] w-full rounded-[2px] border border-rule-strong bg-bg px-3.5 py-2.5 text-sm text-fg placeholder:text-muted/70 focus:border-vermilion focus:outline-none"
          placeholder="you@example.com"
        />
      </div>

      <div>
        <label
          htmlFor="login-password"
          className="block font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-muted"
        >
          Password
        </label>
        <input
          id="login-password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-1.5 block min-h-[46px] w-full rounded-[2px] border border-rule-strong bg-bg px-3.5 py-2.5 text-sm text-fg focus:border-vermilion focus:outline-none"
        />
      </div>

      <button
        type="submit"
        disabled={submitting}
        className="flex min-h-[48px] w-full items-center justify-center rounded-[2px] bg-vermilion px-4 py-3 text-sm font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover disabled:cursor-not-allowed disabled:opacity-60"
      >
        {submitting ? "Logging in..." : "Log in"}
      </button>

      <p className="border-t border-rule pt-4 text-sm text-muted">
        New here?{" "}
        <Link
          href="/signup"
          className="font-semibold text-fg underline underline-offset-4 hover:text-accent-text"
        >
          Create an attendee account
        </Link>
      </p>
    </form>
  );
}
