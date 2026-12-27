import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { prisma } from "../src/lib/db";
import {
  checkRateLimit,
  hashRateLimitSubject,
} from "../src/lib/rate-limit";
import { normalizeEmail } from "../src/lib/validation";

const PORT = 3199;
const BASE = `http://127.0.0.1:${PORT}`;

class CookieJar {
  private cookies = new Map<string, string>();

  absorb(res: Response) {
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [];
    for (const raw of setCookies) {
      const pair = raw.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) {
        this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    }
  }

  header(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
}

async function waitForServer(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/auth/csrf`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("Next.js server did not become ready in time.");
}

async function loginWithCredentials(params: {
  email: string;
  password: string;
  ip: string;
}) {
  const jar = new CookieJar();
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`, {
    headers: { "x-forwarded-for": params.ip },
  });
  jar.absorb(csrfRes);
  const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };

  const body = new URLSearchParams({
    csrfToken,
    email: params.email,
    password: params.password,
    json: "true",
    callbackUrl: `${BASE}/`,
  });

  const loginRes = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: jar.header(),
      "x-forwarded-for": params.ip,
    },
    body: body.toString(),
    redirect: "manual",
  });
  jar.absorb(loginRes);

  const location = loginRes.headers.get("location") ?? "";
  let jsonBody: { url?: string } = {};
  try {
    jsonBody = (await loginRes.json()) as { url?: string };
  } catch {
    // redirect response may have empty body
  }

  return { jar, status: loginRes.status, location, url: jsonBody.url ?? location };
}

async function runTests() {
  const testEmail = `phase2.test.${Date.now()}@example.com`;
  const testPassword = "TestPassword!2027";
  const attackerIp = "203.0.113.77";
  const evaluatorIp = "203.0.113.88";
  const signupIp = "203.0.113.99";

  const orgEmail = normalizeEmail(process.env.ORGANIZER_EMAIL ?? "");
  const orgPassword = process.env.ORGANIZER_PASSWORD ?? "";
  const demoOrgEmail = normalizeEmail(process.env.DEMO_ORGANIZER_EMAIL ?? "");
  const demoOrgPassword = process.env.DEMO_ORGANIZER_PASSWORD ?? "";
  const demoAttEmail = normalizeEmail(process.env.DEMO_ATTENDEE_EMAIL ?? "");
  const demoAttPassword = process.env.DEMO_ATTENDEE_PASSWORD ?? "";

  assert(orgEmail && orgPassword, "Missing ORGANIZER env vars");
  assert(demoOrgEmail && demoOrgPassword, "Missing DEMO_ORGANIZER env vars");
  assert(demoAttEmail && demoAttPassword, "Missing DEMO_ATTENDEE env vars");

  const protectedWrites: Array<{ path: string; method: "GET" | "POST" }> = [
    { path: "/api/organizer/export", method: "GET" },
    { path: "/api/organizer/reconcile", method: "POST" },
    { path: "/api/organizer/checkin", method: "POST" },
    { path: "/api/organizer/checkin/undo", method: "POST" },
    { path: "/api/organizer/refunds/sample/retry", method: "POST" },
  ];

  // Clear any stale test buckets before starting
  const ipKeys = [attackerIp, evaluatorIp, signupIp].flatMap((ip) => [
    `login:ip:${hashRateLimitSubject(ip)}`,
    `signup:ip:${hashRateLimitSubject(ip)}`,
    `login:ip-email:${hashRateLimitSubject(`${ip}:${demoAttEmail}`)}`,
    `login:ip-email:${hashRateLimitSubject(`${ip}:${demoOrgEmail}`)}`,
    `login:ip-email:${hashRateLimitSubject(`${ip}:${orgEmail}`)}`,
    `login:ip-email:${hashRateLimitSubject(`${ip}:${testEmail}`)}`,
  ]);
  const atomicScope = `test:atomic:${Date.now()}`;

  try {
    // 1. Unauthenticated requests
    const meAnon = await fetch(`${BASE}/api/me`);
    assert.equal(meAnon.status, 401, "Expected 401 on /api/me");
    const ovAnon = await fetch(`${BASE}/api/organizer/overview`);
    assert.equal(ovAnon.status, 401, "Expected 401 on /api/organizer/overview");
    for (const ep of protectedWrites) {
      const r = await fetch(`${BASE}${ep.path}`, { method: ep.method });
      assert.equal(r.status, 401, `Expected 401 on ${ep.path}`);
    }
    const pageAnon = await fetch(`${BASE}/organizer`, { redirect: "manual" });
    assert(
      [302, 303, 307, 308].includes(pageAnon.status),
      `Expected redirect on /organizer when logged out, got ${pageAnon.status}`
    );
    console.log("PASS [unauthenticated]: all protected APIs returned 401 and /organizer redirected to login");

    // 2. Signup role tampering & validation
    const badSignup = await fetch(`${BASE}/api/auth/signup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": signupIp,
      },
      body: JSON.stringify({ name: "X", email: "bad", password: "123" }),
    });
    assert.equal(badSignup.status, 400, "Expected 400 on invalid signup");

    const tamperRes = await fetch(`${BASE}/api/auth/signup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": signupIp,
      },
      body: JSON.stringify({
        name: "Role Tamper Test",
        email: `  ${testEmail.toUpperCase()}  `,
        password: testPassword,
        role: "ORGANIZER",
      }),
    });
    assert.equal(tamperRes.status, 201, "Expected 201 on signup");
    const tamperJson = (await tamperRes.json()) as {
      user: { id: string; role: string; email: string };
    };
    assert.equal(tamperJson.user.role, "ATTENDEE", "Signup must force ATTENDEE");
    assert.equal(tamperJson.user.email, testEmail, "Email must be normalized");

    const dbUser = await prisma.user.findUnique({ where: { email: testEmail } });
    assert.equal(dbUser?.role, "ATTENDEE", "DB role must be ATTENDEE");

    const dupRes = await fetch(`${BASE}/api/auth/signup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": signupIp,
      },
      body: JSON.stringify({
        name: "Dup Test",
        email: testEmail,
        password: testPassword,
      }),
    });
    assert.equal(dupRes.status, 409, "Expected 409 on duplicate signup");
    console.log("PASS [signup]: role tampering forced ATTENDEE, normalization worked, invalid=400, duplicate=409");

    // 3. ATTENDEE login & RBAC denial
    const attLogin = await loginWithCredentials({
      email: testEmail,
      password: testPassword,
      ip: evaluatorIp,
    });
    const attMe = await fetch(`${BASE}/api/me`, {
      headers: { Cookie: attLogin.jar.header() },
    });
    assert.equal(attMe.status, 200, "Attendee /api/me should return 200");
    const attMeJson = (await attMe.json()) as { user: { role: string } };
    assert.equal(attMeJson.user.role, "ATTENDEE");

    const attOv = await fetch(`${BASE}/api/organizer/overview`, {
      headers: { Cookie: attLogin.jar.header() },
    });
    assert.equal(attOv.status, 403, "Attendee must get 403 on overview");
    for (const ep of protectedWrites) {
      const r = await fetch(`${BASE}${ep.path}`, {
        method: ep.method,
        headers: { Cookie: attLogin.jar.header() },
      });
      assert.equal(r.status, 403, `Attendee must get 403 on ${ep.path}`);
    }
    const attPage = await fetch(`${BASE}/organizer`, {
      headers: { Cookie: attLogin.jar.header() },
    });
    const attHtml = await attPage.text();
    assert(attHtml.includes("403"), "Attendee /organizer page should show 403 Forbidden");
    console.log("PASS [attendee RBAC]: /api/me=200, all organizer APIs=403, /organizer page shows 403");

    // 4. DEMO_ORGANIZER view-only & server-side email masking
    const demoOrgLogin = await loginWithCredentials({
      email: demoOrgEmail,
      password: demoOrgPassword,
      ip: evaluatorIp,
    });
    const demoOv = await fetch(`${BASE}/api/organizer/overview`, {
      headers: { Cookie: demoOrgLogin.jar.header() },
    });
    assert.equal(demoOv.status, 200, "DEMO_ORGANIZER overview should be 200");
    const demoOvJson = (await demoOv.json()) as {
      permissions: {
        canView: boolean;
        canWrite: boolean;
        canExport: boolean;
        canSeeUnmaskedEmails: boolean;
        isDemoOrganizer: boolean;
      };
      directory: Array<{ email: string }>;
    };
    assert.equal(demoOvJson.permissions.canView, true);
    assert.equal(demoOvJson.permissions.canWrite, false);
    assert.equal(demoOvJson.permissions.canExport, false);
    assert.equal(demoOvJson.permissions.canSeeUnmaskedEmails, false);
    assert.equal(demoOvJson.permissions.isDemoOrganizer, true);
    assert(demoOvJson.directory.length >= 3);
    for (const row of demoOvJson.directory) {
      assert(row.email.includes("***"), "DEMO_ORGANIZER email must be masked");
      assert.notEqual(row.email, orgEmail, "Full organizer email leaked!");
      assert.notEqual(row.email, demoOrgEmail, "Demo organizer raw email leaked!");
      assert.notEqual(row.email, demoAttEmail, "Demo attendee raw email leaked!");
    }
    for (const ep of protectedWrites) {
      const r = await fetch(`${BASE}${ep.path}`, {
        method: ep.method,
        headers: { Cookie: demoOrgLogin.jar.header() },
      });
      assert.equal(r.status, 403, `DEMO_ORGANIZER must get 403 on ${ep.path}`);
    }
    console.log("PASS [DEMO_ORGANIZER]: overview=200 with all emails masked server-side; all write/export APIs=403");

    // 5. Full ORGANIZER access (unmasked + passes RBAC guard -> 501 stub)
    const orgLogin = await loginWithCredentials({
      email: orgEmail,
      password: orgPassword,
      ip: evaluatorIp,
    });
    const orgOv = await fetch(`${BASE}/api/organizer/overview`, {
      headers: { Cookie: orgLogin.jar.header() },
    });
    assert.equal(orgOv.status, 200, "ORGANIZER overview should be 200");
    const orgOvJson = (await orgOv.json()) as {
      permissions: { canWrite: boolean; canExport: boolean; canSeeUnmaskedEmails: boolean };
      directory: Array<{ email: string }>;
    };
    assert.equal(orgOvJson.permissions.canWrite, true);
    assert.equal(orgOvJson.permissions.canExport, true);
    assert.equal(orgOvJson.permissions.canSeeUnmaskedEmails, true);
    assert(
      orgOvJson.directory.some((d) => d.email === orgEmail),
      "Full ORGANIZER should see unmasked emails"
    );
    for (const ep of protectedWrites) {
      const r = await fetch(`${BASE}${ep.path}`, {
        method: ep.method,
        headers: { Cookie: orgLogin.jar.header() },
      });
      assert.equal(r.status, 501, `ORGANIZER should pass RBAC guard (501 stub) on ${ep.path}, got ${r.status}`);
    }
    console.log("PASS [ORGANIZER]: overview=200 unmasked; all write/export APIs passed RBAC guard (501 stub)");

    // 6. Failed logins rate-limit attacker IP WITHOUT locking out demo attendee for other IPs
    let sawRateLimitError = false;
    for (let i = 1; i <= 11; i++) {
      const bad = await loginWithCredentials({
        email: demoAttEmail,
        password: "wrong-password-1234",
        ip: attackerIp,
      });
      if (bad.url.includes("TOO_MANY_REQUESTS")) {
        sawRateLimitError = true;
      }
    }
    assert(sawRateLimitError, "Expected attacker IP to hit TOO_MANY_REQUESTS on 11th failed attempt");

    // Different IP with correct DEMO_ATTENDEE password must STILL succeed!
    const validDemoAtt = await loginWithCredentials({
      email: demoAttEmail,
      password: demoAttPassword,
      ip: evaluatorIp,
    });
    const demoAttMe = await fetch(`${BASE}/api/me`, {
      headers: { Cookie: validDemoAtt.jar.header() },
    });
    assert.equal(
      demoAttMe.status,
      200,
      "Demo attendee must NOT be locked out for another IP after attacker failures!"
    );
    console.log("PASS [login rate limit]: attacker IP blocked (TOO_MANY_REQUESTS) while other IP logged into demo attendee cleanly");

    // 7. Atomic concurrent Postgres rate limiter check (25 parallel increments -> exact count=25)
    const atomicRule = { scope: atomicScope, limit: 100, windowSeconds: 60 };
    const results = await Promise.all(
      Array.from({ length: 25 }, () => checkRateLimit(atomicRule, "parallel-check"))
    );
    const counts = results.map((r) => r.count).sort((a, b) => a - b);
    assert.equal(counts[0], 1);
    assert.equal(counts[counts.length - 1], 25);
    assert.equal(new Set(counts).size, 25, "Every concurrent increment must get a unique count 1..25");
    console.log("PASS [atomic rate limiter]: 25 concurrent increments yielded unique counts 1..25 with zero lost updates");
  } finally {
    // Cleanup ALL test data so live Neon DB stays spotless
    await prisma.user.deleteMany({ where: { email: testEmail } });
    await prisma.rateLimitBucket.deleteMany({
      where: {
        OR: [
          { key: { in: ipKeys } },
          { key: { startsWith: atomicScope } },
        ],
      },
    });
    const userCount = await prisma.user.count();
    const bucketCount = await prisma.rateLimitBucket.count();
    console.log(`Cleanup done: users in DB=${userCount}, rate_limit_buckets in DB=${bucketCount}`);
    await prisma.$disconnect();
  }
}

async function main() {
  const server = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-p", String(PORT), "-H", "127.0.0.1"],
    {
      env: { ...process.env, NEXTAUTH_URL: BASE, NODE_ENV: "production" },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  let stderrBuf = "";
  server.stderr?.on("data", (chunk) => {
    stderrBuf += String(chunk);
  });

  try {
    await waitForServer();
    await runTests();
  } catch (err) {
    if (stderrBuf) console.error("Server stderr:", stderrBuf.slice(-1500));
    throw err;
  } finally {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
  }
}

main().catch((err) => {
  console.error("Phase 2 live test failed:", err);
  process.exit(1);
});
