import { Role } from "@prisma/client";
import bcrypt from "bcryptjs";
import type { NextAuthOptions } from "next-auth";
import { getServerSession } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { NextResponse } from "next/server";
import { prisma } from "./db";
import { getAuthSecret } from "./env";
import {
  canExportOrganizerData,
  canPerformOrganizerWriteAction,
  canScanCheckIn,
  canViewOrganizerDashboard,
} from "./permissions";
import {
  RATE_LIMIT_RULES,
  checkRateLimit,
  extractClientIpFromHeaders,
} from "./rate-limit";
import { loginSchema } from "./validation";

// Precomputed valid bcrypt hash (cost 12) for dummy timing-safe comparison when user does not exist.
const DUMMY_PASSWORD_HASH =
  "$2b$12$CwTycUXWue0Thq9StjUM0uJ8uE3wC0a6X8r0L3vP0bF9qG2n4y1eW";

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

const USE_SECURE_COOKIES =
  (process.env.NEXTAUTH_URL ?? "").startsWith("https://") ||
  process.env.VERCEL === "1";

export const authOptions: NextAuthOptions = {
  secret: getAuthSecret(),
  useSecureCookies: USE_SECURE_COOKIES,
  session: {
    strategy: "jwt",
    maxAge: 60 * 60 * 24, // 24 hours
  },
  cookies: {
    sessionToken: {
      name: USE_SECURE_COOKIES
        ? "__Secure-next-auth.session-token"
        : "next-auth.session-token",
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: USE_SECURE_COOKIES,
      },
    },
  },
  pages: {
    signIn: "/login",
  },
  providers: [
    CredentialsProvider({
      name: "Email and Password",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, req) {
        const parsed = loginSchema.safeParse(credentials);
        if (!parsed.success) {
          return null;
        }

        const { email, password } = parsed.data;
        const ip = extractClientIpFromHeaders(req?.headers ?? {});

        // Rate limit by IP and by IP+email ONLY (never account-wide, never permanent).
        // Public demo accounts cannot be locked out for everyone by a stranger's failed attempts.
        const [ipLimit, ipEmailLimit] = await Promise.all([
          checkRateLimit(RATE_LIMIT_RULES.LOGIN_IP, ip),
          checkRateLimit(RATE_LIMIT_RULES.LOGIN_IP_EMAIL, `${ip}:${email}`),
        ]);

        if (!ipLimit.allowed || !ipEmailLimit.allowed) {
          throw new Error("TOO_MANY_REQUESTS");
        }

        const user = await prisma.user.findUnique({
          where: { email },
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            passwordHash: true,
          },
        });

        const hashToCheck = user?.passwordHash ?? DUMMY_PASSWORD_HASH;
        const isValid = await bcrypt.compare(password, hashToCheck);

        if (!user || !isValid) {
          return null;
        }

        return {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
        };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user && token.id) {
        session.user.id = token.id;
        session.user.role = token.role;
      }
      return session;
    },
  },
};

/**
 * Fetches the authenticated user directly from PostgreSQL on every call.
 * Ensures role changes or deleted accounts take effect immediately and avoids trusting middleware.
 */
export async function getCurrentUser(): Promise<AuthenticatedUser | null> {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) return null;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, role: true },
  });

  return user ?? null;
}

type GuardResult =
  | { ok: true; user: AuthenticatedUser }
  | { ok: false; response: NextResponse };

export async function requireApiAuth(): Promise<GuardResult> {
  const user = await getCurrentUser();
  if (!user) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Authentication required." },
        { status: 401 }
      ),
    };
  }
  return { ok: true, user };
}

export async function requireOrganizerRead(): Promise<GuardResult> {
  const auth = await requireApiAuth();
  if (!auth.ok) return auth;

  if (!canViewOrganizerDashboard(auth.user.role)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Forbidden: organizer access required." },
        { status: 403 }
      ),
    };
  }

  return auth;
}

export async function requireScannerAccess(): Promise<GuardResult> {
  const auth = await requireApiAuth();
  if (!auth.ok) return auth;

  if (!canScanCheckIn(auth.user.role)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Forbidden: scanner access required." },
        { status: 403 }
      ),
    };
  }

  return auth;
}

export async function requireOrganizerWrite(): Promise<GuardResult> {
  const auth = await requireApiAuth();
  if (!auth.ok) return auth;

  if (!canPerformOrganizerWriteAction(auth.user.role)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error:
            auth.user.role === Role.DEMO_ORGANIZER
              ? "Forbidden: view-only demo organizer cannot perform write actions."
              : "Forbidden: full organizer access required.",
        },
        { status: 403 }
      ),
    };
  }

  return auth;
}

export async function requireOrganizerExport(): Promise<GuardResult> {
  const auth = await requireApiAuth();
  if (!auth.ok) return auth;

  if (!canExportOrganizerData(auth.user.role)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error:
            auth.user.role === Role.DEMO_ORGANIZER
              ? "Forbidden: view-only demo organizer cannot export data."
              : "Forbidden: full organizer access required.",
        },
        { status: 403 }
      ),
    };
  }

  return auth;
}

export function isOwnerOrFullOrganizer(
  ownerUserId: string,
  currentUser: AuthenticatedUser
): boolean {
  return (
    ownerUserId === currentUser.id || currentUser.role === Role.ORGANIZER
  );
}
