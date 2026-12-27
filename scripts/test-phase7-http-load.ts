import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient, Role } from "@prisma/client";
import { encode } from "next-auth/jwt";
import {
  EVENT_DESCRIPTION,
  EVENT_NAME,
  EVENT_SLUG,
  EVENT_STARTS_AT_ISO,
  EVENT_VENUE,
  HOLD_MINUTES,
  TICKET_PRICE_PAISE,
  TOTAL_SEATS,
  seatLabelForNumber,
} from "../src/lib/constants";
import { getAuthSecret } from "../src/lib/env";
import { assertIsolatedTestDatabase } from "./test-db-guard";

// Hard safety guard BEFORE connecting to any DB
const { testDatabaseUrl, testDirectUrl } = assertIsolatedTestDatabase();

execSync("npx prisma migrate deploy", {
  stdio: "inherit",
  env: {
    ...process.env,
    DATABASE_URL: testDatabaseUrl,
    DIRECT_URL: testDirectUrl,
  },
});

const testPrisma = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl } },
});

const PORT = 3207;
const BASE = `http://127.0.0.1:${PORT}`;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function resetTestDb(eventId: string) {
  await testPrisma.$transaction(async (tx) => {
    await tx.auditLog.deleteMany({});
    await tx.webhookEvent.deleteMany({});
    await tx.refund.deleteMany({});
    await tx.payment.deleteMany({});
    await tx.$executeRaw`UPDATE "seats" SET "status" = 'AVAILABLE', "current_booking_id" = NULL, "hold_expires_at" = NULL WHERE "event_id" = ${eventId}`;
    await tx.booking.deleteMany({ where: { eventId } });
    await tx.rateLimitBucket.deleteMany({});
  });
}

async function ensureFixtures() {
  const event = await testPrisma.event.upsert({
    where: { slug: EVENT_SLUG },
    update: {},
    create: {
      slug: EVENT_SLUG,
      name: EVENT_NAME,
      description: EVENT_DESCRIPTION,
      startsAt: new Date(EVENT_STARTS_AT_ISO),
      venue: EVENT_VENUE,
      pricePaise: TICKET_PRICE_PAISE,
      totalSeats: TOTAL_SEATS,
      holdMinutes: HOLD_MINUTES,
    },
  });

  await testPrisma.seat.createMany({
    data: Array.from({ length: TOTAL_SEATS }, (_, i) => ({
      eventId: event.id,
      seatNumber: i + 1,
      label: seatLabelForNumber(i + 1),
    })),
    skipDuplicates: true,
  });

  const emails = Array.from({ length: 500 }, (_, i) => `p7.u${i + 1}@example.invalid`);
  await testPrisma.user.createMany({
    data: emails.map((email, i) => ({
      name: `P7 User ${i + 1}`,
      email,
      passwordHash: "$2b$04$invalidhashfortestonlynotusedforlogin00000000000000000",
      role: Role.ATTENDEE,
    })),
    skipDuplicates: true,
  });

  const users = await testPrisma.user.findMany({
    where: { email: { in: emails } },
    orderBy: { email: "asc" },
    select: { id: true, name: true, email: true, role: true },
  });
  assert.equal(users.length, 500);
  return { event, users };
}

async function mintSessionCookie(
  user: { id: string; name: string; email: string; role: Role },
  secret: string
): Promise<string> {
  const token = await encode({
    secret,
    token: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      sub: user.id,
    },
    maxAge: 3600,
  });
  // Production next-auth uses __Secure- on HTTPS; on http://127.0.0.1 it uses `next-auth.session-token`
  return `next-auth.session-token=${token}`;
}

function ipForIndex(i: number): string {
  const hi = Math.floor(i / 250) + 1;
  const lo = (i % 250) + 1;
  return `10.20.${hi}.${lo}`;
}

function scanClientBundlesForSecrets() {
  const staticDir = path.join(process.cwd(), ".next", "static");
  assert(fs.existsSync(staticDir), ".next/static directory missing — run npm run build first!");

  const envLines = fs.readFileSync(".env", "utf8").split(/\r?\n/);
  const privateSecrets: Array<{ key: string; value: string }> = [];

  for (const line of envLines) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 1) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
    if (
      val.length >= 2 &&
      ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1);
    }
    if (
      key.startsWith("NEXT_PUBLIC_") ||
      key === "NEXTAUTH_URL" ||
      key.endsWith("_NAME") ||
      !val ||
      val.length < 8
    ) {
      continue;
    }
    privateSecrets.push({ key, value: val });
  }

  let jsFilesScanned = 0;
  const leaks: string[] = [];

  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".js")) {
        jsFilesScanned++;
        const content = fs.readFileSync(full, "utf8");
        for (const { key, value } of privateSecrets) {
          if (content.includes(value)) {
            leaks.push(`${key} leaked in ${path.relative(process.cwd(), full)}`);
          }
        }
      }
    }
  }

  walk(staticDir);
  assert.equal(leaks.length, 0, `CLIENT BUNDLE SECRET LEAKS: ${leaks.join("; ")}`);
  console.log(
    `PASS [client bundle secret scan]: scanned ${jsFilesScanned} JS chunks against ${privateSecrets.length} private env values; leaks=0`
  );
}

async function main() {
  const { event, users } = await ensureFixtures();
  const secret = getAuthSecret();

  await resetTestDb(event.id);

  // Place a unique sentinel hold in TEST DB to PROVE the spawned HTTP server is attached to TEST DB (never live!)
  const sentinelSeats = await testPrisma.seat.findMany({
    where: { eventId: event.id },
    orderBy: { seatNumber: "asc" },
    take: 37,
  });
  await testPrisma.$executeRaw`
    UPDATE "seats"
    SET "status" = 'HELD', "hold_expires_at" = NOW() + interval '10 minutes'
    WHERE "id" = ANY(${sentinelSeats.map((s) => s.id)}::text[])
  `;

  // IMPORTANT: Test server runs with production build, pointed STRICTLY at TEST_DATABASE_URL / TEST_DIRECT_URL
  const server = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-p", String(PORT), "-H", "127.0.0.1"],
    {
      env: {
        ...process.env,
        DATABASE_URL: testDatabaseUrl,
        DIRECT_URL: testDirectUrl,
        NEXTAUTH_URL: BASE,
        NODE_ENV: "production",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  let stderrBuf = "";
  server.stderr?.on("data", (chunk) => {
    stderrBuf += String(chunk);
  });

  try {
    // Wait for server startup
    const startWait = Date.now();
    let ready = false;
    while (Date.now() - startWait < 25000) {
      try {
        const r = await fetch(`${BASE}/api/event`);
        if (r.ok) {
          ready = true;
          break;
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    assert(ready, "next start server did not become ready in time");

    // Verify server DB matches our TEST DB sentinel (held=37, available=63, confirmed=0)
    const verifyEventRes = await fetch(`${BASE}/api/event`, { cache: "no-store" });
    const verifyEventJson = (await verifyEventRes.json()) as {
      event: { counts: { held: number; available: number; confirmed: number } };
    };
    assert.equal(verifyEventJson.event.counts.held, 37, "Server is NOT connected to TEST DB (sentinel held mismatch)!");
    assert.equal(verifyEventJson.event.counts.available, 63, "Server is NOT connected to TEST DB (sentinel avail mismatch)!");
    assert.equal(verifyEventJson.event.counts.confirmed, 0, "Server is NOT connected to TEST DB (sentinel confirmed mismatch)!");
    console.log("PASS [DB isolation check]: spawned next start server confirmed attached to TEST DB (sentinel held=37, avail=63, confirmed=0)");

    // Reset sentinel seats before load test
    await resetTestDb(event.id);

    // Pre-mint 500 real next-auth JWT session cookies
    const cookies = await Promise.all(users.map((u) => mintSessionCookie(u, secret)));

    // 1. 500 different logged-in users hitting POST /api/bookings simultaneously over real HTTP
    console.log("Running HTTP Load Test A: 500 distinct logged-in users hitting POST /api/bookings simultaneously...");
    const t0 = Date.now();
    const latencies: number[] = [];
    const statusCounts: Record<string, number> = {};
    let succeeded = 0;
    let allHeld = 0;
    let soldOut = 0;
    let rateLimited = 0;
    let serverErrors = 0;
    let netErrors = 0;
    const otherSamples: string[] = [];

    const results500 = await Promise.allSettled(
      users.map(async (_u, i) => {
        const s = Date.now();
        const res = await fetch(`${BASE}/api/bookings`, {
          method: "POST",
          headers: {
            Cookie: cookies[i],
            "x-forwarded-for": ipForIndex(i),
          },
        });
        const text = await res.text();
        latencies.push(Date.now() - s);
        statusCounts[String(res.status)] = (statusCounts[String(res.status)] ?? 0) + 1;
        return { status: res.status, text };
      })
    );
    const wall500 = Date.now() - t0;
    latencies.sort((a, b) => a - b);

    for (const r of results500) {
      if (r.status === "rejected") {
        netErrors++;
        if (otherSamples.length < 3) otherSamples.push(String(r.reason));
        continue;
      }
      const { status, text } = r.value;
      assert(!text.includes("PrismaClient") && !text.includes("at Object."), `Error leak detected: ${text.slice(0, 120)}`);
      if (status === 201) {
        succeeded++;
      } else if (status === 409) {
        if (text.includes("ALL_SEATS_HELD")) allHeld++;
        else if (text.includes("SOLD_OUT")) soldOut++;
        else if (otherSamples.length < 3) otherSamples.push(`409:${text}`);
      } else if (status === 429) {
        rateLimited++;
      } else if (status >= 500) {
        serverErrors++;
        if (otherSamples.length < 3) otherSamples.push(`${status}:${text.slice(0, 120)}`);
      } else {
        if (otherSamples.length < 3) otherSamples.push(`${status}:${text.slice(0, 120)}`);
      }
    }

    const activeRows = await testPrisma.booking.findMany({
      where: { eventId: event.id, status: { in: ["PENDING", "CONFIRMED"] } },
      select: { seatId: true, userId: true },
    });
    const dupSeats = activeRows.length - new Set(activeRows.map((b) => b.seatId)).size;
    const dupUsers = activeRows.length - new Set(activeRows.map((b) => b.userId)).size;

    console.log(
      `RESULT [HTTP 500 simultaneous]: sent=500, succeeded=${succeeded}, ALL_SEATS_HELD=${allHeld}, SOLD_OUT=${soldOut}, rateLimited429=${rateLimited}, server5xx=${serverErrors}, netErrors=${netErrors}, activeInDb=${activeRows.length}, dupSeats=${dupSeats}, dupUsers=${dupUsers}, statuses=${JSON.stringify(statusCounts)}, wallMs=${wall500}, p50=${percentile(latencies, 50)}ms, p95=${percentile(latencies, 95)}ms, max=${percentile(latencies, 100)}ms`
    );
    if (otherSamples.length > 0) console.log("Sample non-standard responses:", otherSamples);

    assert.equal(succeeded, 100, `Expected 100 holds, got ${succeeded}`);
    assert.equal(activeRows.length, 100);
    assert.equal(dupSeats, 0);
    assert.equal(dupUsers, 0);
    assert.equal(serverErrors, 0, `Expected 0 HTTP 5xx errors, got ${serverErrors}`);
    assert.equal(netErrors, 0, `Expected 0 network errors, got ${netErrors}`);
    assert.equal(rateLimited, 0, `Expected 0 429 rate-limit hits with distinct IPs/users, got ${rateLimited}`);

    // 2. 50 logged-in users competing for the LAST seat over real HTTP (99 confirmed, 1 free)
    await resetTestDb(event.id);
    const seats = await testPrisma.seat.findMany({ where: { eventId: event.id }, orderBy: { seatNumber: "asc" } });
    for (let i = 0; i < 99; i++) {
      const bid = `http-last-c-${i}`;
      await testPrisma.$executeRaw`
        INSERT INTO "bookings" ("id","booking_code","event_id","user_id","seat_id","original_seat_number","status","amount_paise","hold_expires_at","created_at","updated_at")
        VALUES (${bid}, ${`TB27-L${String(i).padStart(5, "0")}`}, ${event.id}, ${users[i].id}, ${seats[i].id}, ${seats[i].seatNumber}, 'CONFIRMED', 19900, NOW() + interval '5 minutes', NOW(), NOW())
      `;
      await testPrisma.$executeRaw`
        UPDATE "seats" SET "status"='CONFIRMED', "current_booking_id"=${bid}, "hold_expires_at"=NULL WHERE "id"=${seats[i].id}
      `;
    }

    const lastLat: number[] = [];
    const tLast = Date.now();
    const lastSettled = await Promise.allSettled(
      users.slice(100, 150).map(async (_u, idx) => {
        const s = Date.now();
        const res = await fetch(`${BASE}/api/bookings`, {
          method: "POST",
          headers: {
            Cookie: cookies[100 + idx],
            "x-forwarded-for": ipForIndex(100 + idx),
          },
        });
        const text = await res.text();
        lastLat.push(Date.now() - s);
        return { status: res.status, text };
      })
    );
    const wallLast = Date.now() - tLast;
    lastLat.sort((a, b) => a - b);

    let lastOk = 0;
    let lastHeld = 0;
    let lastErr = 0;
    for (const r of lastSettled) {
      if (r.status === "rejected") lastErr++;
      else if (r.value.status === 201) lastOk++;
      else if (r.value.status === 409 && r.value.text.includes("ALL_SEATS_HELD")) lastHeld++;
      else lastErr++;
    }
    const lastActive = await testPrisma.booking.count({
      where: { eventId: event.id, status: { in: ["PENDING", "CONFIRMED"] } },
    });
    console.log(
      `RESULT [HTTP 50 last seat]: sent=50, succeeded=${lastOk}, ALL_SEATS_HELD=${lastHeld}, errors=${lastErr}, activeInDb=${lastActive}, wallMs=${wallLast}, p50=${percentile(lastLat, 50)}ms, p95=${percentile(lastLat, 95)}ms, max=${percentile(lastLat, 100)}ms`
    );
    assert.equal(lastOk, 1);
    assert.equal(lastHeld, 49);
    assert.equal(lastErr, 0);
    assert.equal(lastActive, 100);

    // 3. Security review over HTTP: horizontal IDOR + attendee calling all organizer APIs
    const winner = await testPrisma.booking.findFirstOrThrow({
      where: { eventId: event.id, status: "PENDING" },
    });
    const attackerCookie = cookies[200];

    const idorChecks = await Promise.all([
      fetch(`${BASE}/api/bookings/${winner.id}`, { headers: { Cookie: attackerCookie } }),
      fetch(`${BASE}/api/bookings/${winner.id}/cancel`, { method: "POST", headers: { Cookie: attackerCookie } }),
      fetch(`${BASE}/api/bookings/${winner.id}/order`, { method: "POST", headers: { Cookie: attackerCookie } }),
      fetch(`${BASE}/api/bookings/${winner.id}/qr`, { headers: { Cookie: attackerCookie } }),
    ]);
    for (const r of idorChecks) {
      assert.equal(r.status, 403, `IDOR check failed on ${r.url}: expected 403, got ${r.status}`);
    }

    const orgEndpoints: Array<[string, "GET" | "POST"]> = [
      ["/api/organizer/overview", "GET"],
      ["/api/organizer/bookings", "GET"],
      ["/api/organizer/audit", "GET"],
      ["/api/organizer/export", "GET"],
      ["/api/organizer/reconcile", "POST"],
      ["/api/organizer/checkin", "POST"],
      ["/api/organizer/checkin/undo", "POST"],
      ["/api/organizer/refunds/fake/retry", "POST"],
    ];
    for (const [ep, method] of orgEndpoints) {
      const r = await fetch(`${BASE}${ep}`, { method, headers: { Cookie: attackerCookie } });
      assert.equal(r.status, 403, `Attendee calling ${method} ${ep} expected 403, got ${r.status}`);
    }
    console.log("PASS [HTTP security review]: all 4 cross-user IDOR checks=403; all 8 attendee->organizer API calls=403; zero stack/SQL leaks");

    // 4. Scan compiled client JS bundles for ANY leaked private env secrets
    scanClientBundlesForSecrets();
  } catch (err) {
    if (stderrBuf) console.error("Server stderr tail:", stderrBuf.slice(-2000));
    throw err;
  } finally {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 400));
    await resetTestDb(event.id);
    await testPrisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("Phase 7 HTTP load test failed:", err);
  process.exit(1);
});
