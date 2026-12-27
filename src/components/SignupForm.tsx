"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { useState } from "react";
import { useToast } from "./ToastProvider";

export function SignupForm() {
  const router = useRouter();
  const { pushToast } = useToast();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          password,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Signup failed. Please check your details.");
        return;
      }

      const signInRes = await signIn("credentials", {
        email: email.trim(),
        password,
        redirect: false,
      });

      if (!signInRes || signInRes.error) {
        pushToast("info", "Account created. Please log in.");
        router.push("/login");
        return;
      }

      pushToast("success", "Attendee account created.");
      router.push("/");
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
          htmlFor="signup-name"
          className="block font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-muted"
        >
          Full name
        </label>
        <input
          id="signup-name"
          name="name"
          type="text"
          autoComplete="name"
          required
          minLength={2}
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="mt-1.5 block min-h-[46px] w-full rounded-[2px] border border-rule-strong bg-bg px-3.5 py-2.5 text-sm text-fg placeholder:text-muted/70 focus:border-vermilion focus:outline-none"
          placeholder="Your full name"
        />
      </div>

      <div>
        <label
          htmlFor="signup-email"
          className="block font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-muted"
        >
          Email
        </label>
        <input
          id="signup-email"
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
          htmlFor="signup-password"
          className="block font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-muted"
        >
          Password
        </label>
        <input
          id="signup-password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          maxLength={128}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-1.5 block min-h-[46px] w-full rounded-[2px] border border-rule-strong bg-bg px-3.5 py-2.5 text-sm text-fg placeholder:text-muted/70 focus:border-vermilion focus:outline-none"
          placeholder="10+ chars with upper, lower, and a number"
        />
      </div>

      <p className="text-xs text-muted">
        New accounts are created with the{" "}
        <span className="font-mono text-fg">ATTENDEE</span> role.
      </p>

      <div className="border-l-2 border-vermilion bg-bg/60 px-3 py-2 text-xs text-muted">
        This is a demo &mdash; don&apos;t use a real password or sensitive
        personal details.
      </div>

      <button
        type="submit"
        disabled={submitting}
        className="flex min-h-[48px] w-full items-center justify-center rounded-[2px] bg-vermilion px-4 py-3 text-sm font-bold uppercase tracking-[0.06em] text-vermilion-ink hover:bg-vermilion-hover disabled:cursor-not-allowed disabled:opacity-60"
      >
        {submitting ? "Creating account..." : "Create account"}
      </button>

      <p className="border-t border-rule pt-4 text-sm text-muted">
        Already have an account?{" "}
        <Link
          href="/login"
          className="font-semibold text-fg underline underline-offset-4 hover:text-accent-text"
        >
          Log in
        </Link>
      </p>
    </form>
  );
}
