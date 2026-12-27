import { NextResponse } from "next/server";

/**
 * Verifies that a browser-initiated state-changing request originates from this app.
 * - Rejects `Sec-Fetch-Site: cross-site`.
 * - If `Origin` is present, strictly compares its normalized origin against the
 *   request's expected host/protocol (and `NEXTAUTH_URL` origin when configured).
 * - Non-browser callers (e.g. curl/tests without Origin or cross-site Fetch Metadata)
 *   pass through to normal auth/signature checks.
 */
export function verifySameOrigin(
  req: Request
): { ok: true } | { ok: false; response: NextResponse } {
  const fetchSite = req.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite === "cross-site") {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Forbidden: cross-site request blocked." },
        { status: 403 }
      ),
    };
  }

  const originHeader = req.headers.get("origin");
  if (!originHeader) {
    return { ok: true };
  }

  let requestOrigin: string;
  try {
    requestOrigin = new URL(originHeader).origin;
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Forbidden: invalid Origin header." },
        { status: 403 }
      ),
    };
  }

  const allowedOrigins = new Set<string>();

  try {
    allowedOrigins.add(new URL(req.url).origin);
  } catch {
    // ignore malformed req.url
  }

  const host = (
    req.headers.get("x-forwarded-host") ??
    req.headers.get("host") ??
    ""
  )
    .split(",")[0]
    ?.trim();
  const proto = (req.headers.get("x-forwarded-proto") ?? "")
    .split(",")[0]
    ?.trim();

  if (host) {
    if (proto === "https" || proto === "http") {
      allowedOrigins.add(`${proto}://${host}`);
    } else {
      allowedOrigins.add(`https://${host}`);
      allowedOrigins.add(`http://${host}`);
    }
  }

  const nextAuthUrl = process.env.NEXTAUTH_URL;
  if (nextAuthUrl) {
    try {
      allowedOrigins.add(new URL(nextAuthUrl).origin);
    } catch {
      // ignore invalid env value
    }
  }

  if (!allowedOrigins.has(requestOrigin)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Forbidden: request origin mismatch." },
        { status: 403 }
      ),
    };
  }

  return { ok: true };
}
