import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import { PrismaClient, Role } from "@prisma/client";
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
import {
  cancelBooking,
  expireStaleHolds,
  getEventWithLiveCounts,
  reserveSeat,
} from "../src/lib/reservations";
import { assertIsolatedTestDatabase } from "./test-db-guard";

// Hard safety check BEFORE connecting to any database
const { testDatabaseUrl, testDirectUrl } = assertIsolatedTestDatabase();

// Re-target Prisma CLI migration to test DB only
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

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function resetTestDb(eventId: string) {
  await testPrisma.$transaction(async (tx) => {
    await tx.auditLog.deleteMany({});
    await tx.refund.deleteMany({});
    await tx.payment.deleteMany({});
    await tx.$executeRaw`UPDATE "seats" SET "status" = 'AVAILABLE', "current_booking_id" = NULL, "hold_expires_at" = NULL WHERE "event_id" = ${eventId}`;
    await tx.booking.deleteMany({ where: { eventId } });
    await tx.rateLimitBucket.deleteMany({});
  });
}

async function ensureBaseEventAndSeats() {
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

  return event;
}

async function ensureTestUsers(count: number): Promise<string[]> {
  const emails = Array.from({ length: count }, (_, i) => `loadtest.u${i + 1}@example.invalid`);
  await testPrisma.user.createMany({
    data: emails.map((email, i) => ({
      name: `Load User ${i + 1}`,
      email,
      passwordHash: "$2b$04$invalidhashfortestonlynotusedforlogin00000000000000000",
      role: Role.ATTENDEE,
    })),
    skipDuplicates: true,
  });
  const rows = await testPrisma.user.findMany({
    where: { email: { in: emails } },
    orderBy: { email: "asc" },
    select: { id: true },
  });
  assert.equal(rows.length, count);
  return rows.map((r) => r.id);
}

async function verifySeatBookingInvariant(eventId: string) {
  const activeBookings = await testPrisma.booking.findMany({
    where: { eventId, status: { in: ["PENDING", "CONFIRMED"] } },
    select: { id: true, userId: true, seatId: true, status: true },
  });
  const seats = await testPrisma.seat.findMany({
    where: { eventId },
    select: { id: true, status: true, currentBookingId: true },
  });

  assert(activeBookings.length <= TOTAL_SEATS, `Overbooking! active=${activeBookings.length}`);
  assert.equal(
    new Set(activeBookings.map((b) => b.userId)).size,
    activeBookings.length,
    "Duplicate active booking for same user!"
  );
  assert.equal(
    new Set(activeBookings.map((b) => b.seatId)).size,
    activeBookings.length,
    "Duplicate active booking for same seat!"
  );

  const bookingMap = new Map(activeBookings.map((b) => [b.id, b]));
  for (const s of seats) {
    if (s.status === "AVAILABLE") {
      assert.equal(s.currentBookingId, null, "AVAILABLE seat still linked to a booking!");
    } else {
      assert(s.currentBookingId, `${s.status} seat missing currentBookingId!`);
      const b = bookingMap.get(s.currentBookingId);
      assert(b, `Seat ${s.id} points to inactive/missing booking ${s.currentBookingId}`);
      assert.equal(b.seatId, s.id, "Seat/Booking cross-reference mismatch!");
    }
  }
}

async function run() {
  console.log("Safety gate passed: TEST_DATABASE_URL / TEST_DIRECT_URL are isolated from live DB.");
  const event = await ensureBaseEventAndSeats();
  await resetTestDb(event.id);
  const userIds = await ensureTestUsers(500);

  // Create a DEMO_ORGANIZER user on test DB for write-block test
  const demoOrg = await testPrisma.user.upsert({
    where: { email: "loadtest.demo-org@example.invalid" },
    update: { role: Role.DEMO_ORGANIZER },
    create: {
      name: "Test Demo Org",
      email: "loadtest.demo-org@example.invalid",
      passwordHash: "$2b$04$invalidhashfortestonlynotusedforlogin00000000000000000",
      role: Role.DEMO_ORGANIZER,
    },
  });

  // 1. DEMO_ORGANIZER blocked from reserving
  const demoRes = await reserveSeat(demoOrg.id, EVENT_SLUG, testPrisma);
  assert.equal(demoRes.ok, false);
  if (!demoRes.ok) assert.equal(demoRes.status, 403);
  console.log("PASS [DEMO_ORGANIZER reserve blocked]: returned 403");

  // 2. 500 different users reserving simultaneously
  console.log("Running Test A: 500 simultaneous reservations by different users...");
  const t0 = Date.now();
  const latencies: number[] = [];
  const results500 = await Promise.allSettled(
    userIds.map(async (uid) => {
      const s = Date.now();
      const res = await reserveSeat(uid, EVENT_SLUG, testPrisma);
      latencies.push(Date.now() - s);
      return res;
    })
  );
  const wall500 = Date.now() - t0;
  latencies.sort((a, b) => a - b);

  let ok500 = 0;
  let held500 = 0;
  let soldOut500 = 0;
  let other500 = 0;
  let rejected500 = 0;
  for (const r of results500) {
    if (r.status === "rejected") {
      rejected500++;
      console.error("Unexpected rejection:", r.reason);
    } else if (r.value.ok) {
      ok500++;
    } else if (r.value.code === "ALL_SEATS_HELD") {
      held500++;
    } else if (r.value.code === "SOLD_OUT") {
      soldOut500++;
    } else {
      other500++;
    }
  }
  await verifySeatBookingInvariant(event.id);
  const dupCheck500 = await testPrisma.booking.findMany({
    where: { eventId: event.id, status: { in: ["PENDING", "CONFIRMED"] } },
    select: { seatId: true, userId: true },
  });
  const dupSeats500 = dupCheck500.length - new Set(dupCheck500.map((b) => b.seatId)).size;
  const dupUsers500 = dupCheck500.length - new Set(dupCheck500.map((b) => b.userId)).size;
  console.log(
    `RESULT [500 simultaneous]: sent=500, succeeded=${ok500}, ALL_SEATS_HELD=${held500}, SOLD_OUT=${soldOut500}, other=${other500}, errors=${rejected500}, duplicateSeats=${dupSeats500}, duplicateUsers=${dupUsers500}, wallMs=${wall500}, p50=${percentile(latencies, 50)}ms, p95=${percentile(latencies, 95)}ms, max=${percentile(latencies, 100)}ms`
  );
  assert.equal(ok500, 100, `Expected exactly 100 holds, got ${ok500}`);
  assert.equal(rejected500, 0, "Expected 0 unhandled errors/deadlocks");
  assert.equal(other500, 0);

  // 3. 50 users competing for the LAST seat (99 CONFIRMED, 1 AVAILABLE)
  await resetTestDb(event.id);
  const seats = await testPrisma.seat.findMany({
    where: { eventId: event.id },
    orderBy: { seatNumber: "asc" },
  });
  // Confirm first 99 seats using users 0..98
  for (let i = 0; i < 99; i++) {
    const bid = `seed-conf-${i}`;
    await testPrisma.$executeRaw`
      INSERT INTO "bookings" ("id","booking_code","event_id","user_id","seat_id","original_seat_number","status","amount_paise","hold_expires_at","created_at","updated_at")
      VALUES (${bid}, ${`TB27-C${String(i).padStart(5, "0")}`}, ${event.id}, ${userIds[i]}, ${seats[i].id}, ${seats[i].seatNumber}, 'CONFIRMED', 19900, NOW() + interval '5 minutes', NOW(), NOW())
    `;
    await testPrisma.$executeRaw`
      UPDATE "seats" SET "status"='CONFIRMED', "current_booking_id"=${bid}, "hold_expires_at"=NULL WHERE "id"=${seats[i].id}
    `;
  }

  const competitors = userIds.slice(100, 150);
  const tLast = Date.now();
  const lastResults = await Promise.allSettled(
    competitors.map((uid) => reserveSeat(uid, EVENT_SLUG, testPrisma))
  );
  const wallLast = Date.now() - tLast;
  let lastOk = 0;
  let lastHeld = 0;
  let lastErr = 0;
  for (const r of lastResults) {
    if (r.status === "rejected") lastErr++;
    else if (r.value.ok) lastOk++;
    else if (r.value.code === "ALL_SEATS_HELD") lastHeld++;
  }
  await verifySeatBookingInvariant(event.id);
  console.log(
    `RESULT [50 competing for last seat]: succeeded=${lastOk}, ALL_SEATS_HELD=${lastHeld}, errors=${lastErr}, wallMs=${wallLast}`
  );
  assert.equal(lastOk, 1);
  assert.equal(lastHeld, 49);
  assert.equal(lastErr, 0);

  // Also verify user with CONFIRMED booking gets 409 ALREADY_CONFIRMED
  const confRes = await reserveSeat(userIds[0], EVENT_SLUG, testPrisma);
  assert.equal(confRes.ok, false);
  if (!confRes.ok) {
    assert.equal(confRes.status, 409);
    assert.equal(confRes.code, "ALREADY_CONFIRMED");
  }
  console.log("PASS [CONFIRMED user]: returned 409 ALREADY_CONFIRMED");

  // 4. Double click / two tabs (5 simultaneous calls by same user)
  await resetTestDb(event.id);
  const dcUser = userIds[0];
  const dcResults = await Promise.all(
    Array.from({ length: 5 }, () => reserveSeat(dcUser, EVENT_SLUG, testPrisma))
  );
  assert(dcResults.every((r) => r.ok));
  const firstBooking = dcResults[0].ok ? dcResults[0].booking : null;
  assert(firstBooking);
  for (const r of dcResults) {
    assert(r.ok);
    assert.equal(r.booking.id, firstBooking.id);
    assert.equal(r.booking.seatId, firstBooking.seatId);
    assert.equal(
      r.booking.holdExpiresAt,
      firstBooking.holdExpiresAt,
      "Double click must NEVER extend holdExpiresAt!"
    );
  }
  assert.equal(dcResults.filter((r) => r.ok && !r.reused).length, 1);
  assert.equal(dcResults.filter((r) => r.ok && r.reused).length, 4);
  console.log("PASS [double click / two tabs]: 1 created, 4 reused same booking & exact holdExpiresAt");

  // 5. Expired own booking -> expired and new seat assigned in same tx + lazy expiry on read
  await testPrisma.$executeRaw`
    UPDATE "bookings" SET "hold_expires_at" = NOW() - interval '10 seconds' WHERE "id" = ${firstBooking.id}
  `;
  await testPrisma.$executeRaw`
    UPDATE "seats" SET "hold_expires_at" = NOW() - interval '10 seconds' WHERE "id" = ${firstBooking.seatId!}
  `;
  const countsLazy = await getEventWithLiveCounts(EVENT_SLUG, testPrisma);
  assert.equal(countsLazy?.counts.available, 100, "Expired hold must immediately read as AVAILABLE");
  assert.equal(countsLazy?.counts.held, 0);
  console.log("PASS [lazy expiry on read]: expired hold counted as AVAILABLE without cleanup job");

  const rebook = await reserveSeat(dcUser, EVENT_SLUG, testPrisma);
  assert(rebook.ok && !rebook.reused && rebook.expiredPrevious);
  const oldRow = await testPrisma.booking.findUnique({ where: { id: firstBooking.id } });
  assert.equal(oldRow?.status, "EXPIRED");
  assert.equal(oldRow?.seatId, null);
  console.log("PASS [expired own booking]: old booking marked EXPIRED and new seat assigned in same tx");

  // 6. Cancel ownership & cancel/expiry/reserve race (zero deadlocks)
  const otherCancel = await cancelBooking(rebook.booking.id, userIds[1], testPrisma);
  assert.equal(otherCancel.ok, false);
  if (!otherCancel.ok) assert.equal(otherCancel.status, 403);
  const demoCancel = await cancelBooking(rebook.booking.id, demoOrg.id, testPrisma);
  assert.equal(demoCancel.ok, false);
  if (!demoCancel.ok) assert.equal(demoCancel.status, 403);

  const ownCancel = await cancelBooking(rebook.booking.id, dcUser, testPrisma);
  assert.equal(ownCancel.ok, true);
  if (ownCancel.ok) assert.equal(ownCancel.status, "CANCELLED");
  console.log("PASS [cancel ownership]: other user=403, DEMO_ORGANIZER=403, owner=CANCELLED");

  // Race: 20 users reserving, 10 expiring, and cancelling simultaneously
  await resetTestDb(event.id);
  const raceUsers = userIds.slice(0, 20);
  const raceBookings: string[] = [];
  for (let i = 0; i < 10; i++) {
    const r = await reserveSeat(raceUsers[i], EVENT_SLUG, testPrisma);
    if (r.ok) raceBookings.push(r.booking.id);
  }
  // Force first 5 expired
  for (let i = 0; i < 5; i++) {
    await testPrisma.$executeRaw`
      UPDATE "bookings" SET "hold_expires_at" = NOW() - interval '5 seconds' WHERE "id" = ${raceBookings[i]}
    `;
    await testPrisma.$executeRaw`
      UPDATE "seats" SET "hold_expires_at" = NOW() - interval '5 seconds' WHERE "current_booking_id" = ${raceBookings[i]}
    `;
  }
  const raceSettled = await Promise.allSettled([
    expireStaleHolds(event.id, 50, testPrisma),
    ...raceBookings.slice(0, 8).map((bid, i) => cancelBooking(bid, raceUsers[i], testPrisma)),
    ...raceUsers.map((uid) => reserveSeat(uid, EVENT_SLUG, testPrisma)),
  ]);
  const raceRejected = raceSettled.filter((r) => r.status === "rejected");
  assert.equal(raceRejected.length, 0, `Unexpected race error: ${String(raceRejected[0])}`);
  await verifySeatBookingInvariant(event.id);
  console.log("PASS [reserve + cancel + expiry race]: 0 deadlocks, 0 errors, all invariants intact");

  // 7. Unauthorized HTTP cleanup endpoint check (server pointed at TEST_DATABASE_URL only!)
  const cleanupPort = 3201;
  const cleanupBase = `http://127.0.0.1:${cleanupPort}`;
  const server = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-p", String(cleanupPort), "-H", "127.0.0.1"],
    {
      env: {
        ...process.env,
        DATABASE_URL: testDatabaseUrl,
        DIRECT_URL: testDirectUrl,
        NEXTAUTH_URL: cleanupBase,
        NODE_ENV: "production",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  try {
    const waitStart = Date.now();
    while (Date.now() - waitStart < 20000) {
      try {
        const r = await fetch(`${cleanupBase}/api/internal/cleanup`);
        if (r.status === 401) break;
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 300));
    }

    const noAuthGet = await fetch(`${cleanupBase}/api/internal/cleanup`);
    const badAuthPost = await fetch(`${cleanupBase}/api/internal/cleanup`, {
      method: "POST",
      headers: { Authorization: "Bearer definitely-wrong-secret" },
    });
    const goodAuthPost = await fetch(`${cleanupBase}/api/internal/cleanup`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    });
    assert.equal(noAuthGet.status, 401, "Missing CRON_SECRET must return 401");
    assert.equal(badAuthPost.status, 401, "Wrong CRON_SECRET must return 401");
    assert.equal(goodAuthPost.status, 200, "Valid CRON_SECRET must return 200");
    console.log("PASS [HTTP cleanup auth]: missing=401, wrong=401, valid=200 (on test DB server)");
  } finally {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
  }

  await resetTestDb(event.id);
  console.log("ALL PHASE 3 CONCURRENCY TESTS PASSED on isolated test DB.");
}

run()
  .catch((err) => {
    console.error("Phase 3 concurrency test failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await testPrisma.$disconnect();
  });
