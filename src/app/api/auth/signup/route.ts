import { Role } from "@prisma/client";
import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";
import { verifySameOrigin } from "@/lib/csrf";
import { prisma } from "@/lib/db";
import {
  RATE_LIMIT_RULES,
  checkRateLimit,
  extractClientIpFromHeaders,
} from "@/lib/rate-limit";
import { parseJsonBody, signupSchema } from "@/lib/validation";

export async function POST(req: Request) {
  const originCheck = verifySameOrigin(req);
  if (!originCheck.ok) return originCheck.response;

  const ip = extractClientIpFromHeaders(req.headers);
  const rate = await checkRateLimit(RATE_LIMIT_RULES.SIGNUP_IP, ip);

  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many signup attempts. Please try again later." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      }
    );
  }

  const parsed = await parseJsonBody(req, signupSchema);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error, details: parsed.details },
      { status: parsed.status }
    );
  }

  const { name, email, password } = parsed.data;

  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });

  if (existing) {
    return NextResponse.json(
      {
        error:
          "Could not create account with these details. If you already registered, please log in.",
      },
      { status: 409 }
    );
  }

  const passwordHash = await bcrypt.hash(password, 12);

  try {
    // Hardcode Role.ATTENDEE — client can never choose or escalate a role.
    const user = await prisma.user.create({
      data: {
        name,
        email,
        passwordHash,
        role: Role.ATTENDEE,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        createdAt: true,
      },
    });

    return NextResponse.json({ user }, { status: 201 });
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === "P2002") {
      return NextResponse.json(
        {
          error:
            "Could not create account with these details. If you already registered, please log in.",
        },
        { status: 409 }
      );
    }
    throw err;
  }
}
