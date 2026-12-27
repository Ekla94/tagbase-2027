import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getCronSecret } from "./env";

export function verifyCronAuthorization(req: Request):
  | { ok: true }
  | { ok: false; response: NextResponse } {
  const authHeader = req.headers.get("authorization") ?? "";
  const prefix = "Bearer ";
  if (!authHeader.startsWith(prefix)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized." }, { status: 401 }),
    };
  }

  const provided = authHeader.slice(prefix.length).trim();
  const expected = getCronSecret();

  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");

  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized." }, { status: 401 }),
    };
  }

  return { ok: true };
}
