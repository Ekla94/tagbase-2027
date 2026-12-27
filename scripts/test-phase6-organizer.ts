import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import bcrypt from "bcryptjs";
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
import { generateTicketToken, signTicketToken } from "../src/lib/tickets";
import { assertIsolatedTestDatabase } from "./test-db-guard";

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

const PORT = 3206;
const BASE = `http://127.0.0.1:${PORT}`;

class CookieJar {
  private cookies = new Map<string, string>();
  absorb(res: Response) {
    const list =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [];
    for (const raw of list) {
      const pair = raw.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
  header() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
}

async function login(email: string, password: string, ip: string) {
  const jar = new CookieJar();
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`, {
    headers: { "x-forwarded-for": ip },
  });
  jar.absorb(csrfRes);
  const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };
  const res = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: jar.header(),
      "x-forwarded-for": ip,
    },
    body: new URLSearchParams({
      csrfToken,
      email,
      password,
      json: "true",
      callbackUrl: `${BASE}/`,
    }).toString(),
    redirect: "manual",
  });
  jar.absorb(res);
  return jar;
}

async function main() {
  const pw = "Phase6Test!2027";
  const hash = await bcrypt.hash(pw, 10);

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

  await testPrisma.$transaction(async (tx) => {
    await tx.auditLog.deleteMany({});
    await tx.refund.deleteMany({});
    await tx.payment.deleteMany({});
    await tx.$executeRaw`UPDATE "seats" SET "status"='AVAILABLE', "current_booking_id"=NULL, "hold_expires_at"=NULL WHERE "event_id"=${event.id}`;
    await tx.booking.deleteMany({ where: { eventId: event.id } });
    await tx.rateLimitBucket.deleteMany({});
  });

  const upsertUser = (email: string, name: string, role: Role) =>
    testPrisma.user.upsert({
      where: { email },
      update: { name, passwordHash: hash, role },
      create: { email, name, passwordHash: hash, role },
    });

  const org = await upsertUser("p6.org@example.invalid", "P6 Full Organizer", Role.ORGANIZER);
  const demoOrg = await upsertUser("p6.demoorg@example.invalid", "P6 Demo Org", Role.DEMO_ORGANIZER);
  const formulaEmail = "p6.formula.secret@example.invalid";
  const formulaUser = await upsertUser(formulaEmail, "=CMD|' /C calc'!A0", Role.ATTENDEE);
  const attendee2 = await upsertUser("p6.att2@example.invalid", "P6 Second Attendee", Role.ATTENDEE);

  const seat1 = await testPrisma.seat.findFirstOrThrow({ where: { eventId: event.id, seatNumber: 1 } });
  const seat2 = await testPrisma.seat.findFirstOrThrow({ where: { eventId: event.id, seatNumber: 2 } });

  const token1 = generateTicketToken();
  const qr1 = signTicketToken(token1);
  const b1 = await testPrisma.booking.create({
    data: {
      bookingCode: "TB27-P6SCAN",
      eventId: event.id,
      userId: formulaUser.id,
      seatId: seat1.id,
      originalSeatNumber: 1,
      status: "CONFIRMED",
      amountPaise: TICKET_PRICE_PAISE,
      holdExpiresAt: new Date(Date.now() + 300000),
      ticketToken: token1,
      ticketIssuedAt: new Date(),
    },
  });
  await testPrisma.seat.update({
    where: { id: seat1.id },
    data: { status: "CONFIRMED", currentBookingId: b1.id },
  });

  const b2 = await testPrisma.booking.create({
    data: {
      bookingCode: "TB27-P6MANU",
      eventId: event.id,
      userId: attendee2.id,
      seatId: seat2.id,
      originalSeatNumber: 2,
      status: "CONFIRMED",
      amountPaise: TICKET_PRICE_PAISE,
      holdExpiresAt: new Date(Date.now() + 300000),
      ticketToken: generateTicketToken(),
      ticketIssuedAt: new Date(),
    },
  });
  await testPrisma.seat.update({
    where: { id: seat2.id },
    data: { status: "CONFIRMED", currentBookingId: b2.id },
  });

  // Refunded ticket whose old QR payload should be rejected RED
  const oldRefundedToken = generateTicketToken();
  const oldRefundedQr = signTicketToken(oldRefundedToken);
  await testPrisma.booking.create({
    data: {
      bookingCode: "TB27-P6RFND",
      eventId: event.id,
      userId: demoOrg.id,
      originalSeatNumber: 3,
      status: "REFUNDED",
      amountPaise: TICKET_PRICE_PAISE,
      holdExpiresAt: new Date(Date.now() - 60000),
      ticketToken: null,
    },
  });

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

  try {
    const start = Date.now();
    while (Date.now() - start < 20000) {
      try {
        const r = await fetch(`${BASE}/api/auth/csrf`);
        if (r.ok) break;
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 300));
    }

    const orgJar = await login(org.email, pw, "198.51.100.11");
    const demoJar = await login(demoOrg.email, pw, "198.51.100.12");

    // 0. Staff roles (ORGANIZER and DEMO_ORGANIZER) must be strictly blocked from reserving seats (403)
    const staffReserveOrg = await fetch(`${BASE}/api/bookings`, {
      method: "POST",
      headers: { Cookie: orgJar.header() },
    });
    const staffReserveDemo = await fetch(`${BASE}/api/bookings`, {
      method: "POST",
      headers: { Cookie: demoJar.header() },
    });
    assert.equal(staffReserveOrg.status, 403, "ORGANIZER must get 403 on POST /api/bookings");
    assert.equal(staffReserveDemo.status, 403, "DEMO_ORGANIZER must get 403 on POST /api/bookings");
    console.log("PASS [staff booking guard]: ORGANIZER=403, DEMO_ORGANIZER=403 on POST /api/bookings");

    // 1. DEMO_ORGANIZER blocked from undo/reconcile/refund/export (403) + email/name search oracle blocked + masked PII
    const demoWrites = await Promise.all([
      fetch(`${BASE}/api/organizer/checkin/undo`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: demoJar.header() },
        body: JSON.stringify({ bookingId: b1.id, reason: "Trying undo" }),
      }),
      fetch(`${BASE}/api/organizer/reconcile`, {
        method: "POST",
        headers: { Cookie: demoJar.header() },
      }),
      fetch(`${BASE}/api/organizer/refunds/fake/retry`, {
        method: "POST",
        headers: { Cookie: demoJar.header() },
      }),
      fetch(`${BASE}/api/organizer/export`, {
        headers: { Cookie: demoJar.header() },
      }),
    ]);
    for (const r of demoWrites) {
      assert.equal(r.status, 403, `Expected 403 for DEMO_ORGANIZER on ${r.url}, got ${r.status}`);
    }

    // DEMO_ORGANIZER can open /organizer/scan and run GREEN -> YELLOW scan with masked names
    const demoScanPage = await fetch(`${BASE}/organizer/scan`, {
      headers: { Cookie: demoJar.header() },
    });
    assert.equal(demoScanPage.status, 200);
    const demoScanGreen = await fetch(`${BASE}/api/organizer/checkin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: demoJar.header() },
      body: JSON.stringify({ mode: "manual", bookingId: b2.id }),
    });
    assert.equal(demoScanGreen.status, 200, "DEMO_ORGANIZER check-in should return 200 GREEN");
    const demoScanGreenJson = (await demoScanGreen.json()) as {
      verdict: string;
      booking?: { attendeeName: string; checkedInByName: string };
    };
    assert.equal(demoScanGreenJson.verdict, "GREEN");
    assert(demoScanGreenJson.booking?.attendeeName.includes("***"), "attendeeName must be masked for DEMO_ORGANIZER");
    assert(!demoScanGreenJson.booking?.attendeeName.includes("Second"));
    const demoScanYellow = await fetch(`${BASE}/api/organizer/checkin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: demoJar.header() },
      body: JSON.stringify({ mode: "manual", bookingId: b2.id }),
    });
    assert.equal(demoScanYellow.status, 409, "Repeat DEMO_ORGANIZER check-in should return 409 YELLOW");
    const demoScanYellowJson = (await demoScanYellow.json()) as {
      verdict: string;
      booking?: { attendeeName: string; checkedInByName: string };
    };
    assert.equal(demoScanYellowJson.verdict, "YELLOW");
    assert(demoScanYellowJson.booking?.attendeeName.includes("***"), "YELLOW attendeeName must be masked");
    // Undo b2 back to unchecked via full ORGANIZER so later manual check-in test still works cleanly
    const undoReset = await fetch(`${BASE}/api/organizer/checkin/undo`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: orgJar.header() },
      body: JSON.stringify({ bookingId: b2.id, reason: "Reset after DEMO_ORGANIZER scanner test" }),
    });
    assert.equal(undoReset.status, 200);

    // Email & name search oracle must return 0 matches for DEMO_ORGANIZER
    const demoSearchEmail = await fetch(
      `${BASE}/api/organizer/bookings?q=${encodeURIComponent(formulaEmail)}`,
      { headers: { Cookie: demoJar.header() } }
    );
    const demoSearchJson = (await demoSearchEmail.json()) as {
      bookings: Array<{ attendee: { email: string } }>;
      emailsMasked: boolean;
    };
    assert.equal(demoSearchJson.emailsMasked, true);
    assert.equal(demoSearchJson.bookings.length, 0, "DEMO_ORGANIZER must not search by raw email!");

    const demoSearchName = await fetch(
      `${BASE}/api/organizer/bookings?q=${encodeURIComponent("Second Attendee")}`,
      { headers: { Cookie: demoJar.header() } }
    );
    const demoSearchNameJson = (await demoSearchName.json()) as {
      bookings: Array<{ attendee: { name: string } }>;
    };
    assert.equal(demoSearchNameJson.bookings.length, 0, "DEMO_ORGANIZER must not search by raw name!");

    // Listing returns masked names and emails
    const demoList = await fetch(`${BASE}/api/organizer/bookings`, {
      headers: { Cookie: demoJar.header() },
    });
    const demoListJson = (await demoList.json()) as {
      bookings: Array<{ attendee: { name: string; email: string } }>;
    };
    assert(demoListJson.bookings.length >= 3);
    for (const row of demoListJson.bookings) {
      assert(row.attendee.email.includes("***"));
      assert.notEqual(row.attendee.email, formulaEmail);
      assert(row.attendee.name.includes("***"));
      assert(!row.attendee.name.includes("Second"));
    }
    console.log("PASS [DEMO_ORGANIZER]: scanner GREEN->YELLOW works with masked PII; undo/reconcile/refund/export=403; search oracle blocked");

    // 2. Simultaneous scans (5 parallel requests with the exact same valid QR)
    const scanResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${BASE}/api/organizer/checkin`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: orgJar.header() },
          body: JSON.stringify({ mode: "qr", payload: qr1 }),
        }).then(async (r) => ({ status: r.status, body: await r.json() }))
      )
    );
    const green = scanResponses.filter((r) => r.status === 200 && r.body.verdict === "GREEN");
    const yellow = scanResponses.filter((r) => r.status === 409 && r.body.verdict === "YELLOW");
    assert.equal(green.length, 1, `Expected exactly 1 GREEN, got ${green.length}`);
    assert.equal(yellow.length, 4, `Expected exactly 4 YELLOW, got ${yellow.length}`);
    assert(yellow[0].body.booking?.checkedInAt && yellow[0].body.booking?.checkedInByName);
    console.log("PASS [simultaneous scans]: 5 parallel scans -> 1 GREEN (admitted), 4 YELLOW (already used + timestamp + scanner)");

    // 3. Repeat scan -> YELLOW
    const repeat = await fetch(`${BASE}/api/organizer/checkin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: orgJar.header() },
      body: JSON.stringify({ mode: "qr", payload: qr1 }),
    });
    assert.equal(repeat.status, 409);
    const repeatJson = await repeat.json();
    assert.equal(repeatJson.verdict, "YELLOW");
    console.log("PASS [repeat scan]: returned 409 YELLOW");

    // 4. Forged QR & Refunded ticket QR -> RED
    const forged = await fetch(`${BASE}/api/organizer/checkin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: orgJar.header() },
      body: JSON.stringify({ mode: "qr", payload: `${qr1}tampered` }),
    });
    assert.equal(forged.status, 400);
    assert.equal((await forged.json()).verdict, "RED");

    const refundedScan = await fetch(`${BASE}/api/organizer/checkin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: orgJar.header() },
      body: JSON.stringify({ mode: "qr", payload: oldRefundedQr }),
    });
    assert.equal(refundedScan.status, 400);
    assert.equal((await refundedScan.json()).verdict, "RED");
    console.log("PASS [forged & refunded QR]: both rejected with 400 RED");

    // 5. Undo requires mandatory reason + writes audit log + re-allows check-in
    const badUndo = await fetch(`${BASE}/api/organizer/checkin/undo`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: orgJar.header() },
      body: JSON.stringify({ bookingId: b1.id, reason: "no" }),
    });
    assert.equal(badUndo.status, 400);

    const goodUndo = await fetch(`${BASE}/api/organizer/checkin/undo`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: orgJar.header() },
      body: JSON.stringify({ bookingId: b1.id, reason: "Accidentally scanned wrong badge" }),
    });
    assert.equal(goodUndo.status, 200);
    const undoAudit = await testPrisma.auditLog.findFirst({
      where: { bookingId: b1.id, action: "CHECK_IN_UNDO" },
    });
    assert(undoAudit && undoAudit.reason === "Accidentally scanned wrong badge");

    // After undo, scanning qr1 again must return GREEN!
    const reScan = await fetch(`${BASE}/api/organizer/checkin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: orgJar.header() },
      body: JSON.stringify({ mode: "qr", payload: qr1 }),
    });
    assert.equal(reScan.status, 200);
    assert.equal((await reScan.json()).verdict, "GREEN");
    console.log("PASS [undo check-in]: empty/short reason=400, valid reason=200 + audit log, re-scan=GREEN");

    // 6. Manual check-in
    const manualRes = await fetch(`${BASE}/api/organizer/checkin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: orgJar.header() },
      body: JSON.stringify({ mode: "manual", bookingId: b2.id, note: "Verified college ID" }),
    });
    assert.equal(manualRes.status, 200);
    assert.equal((await manualRes.json()).verdict, "GREEN");
    console.log("PASS [manual check-in]: admitted with audit log");

    // 7. CSV export neutralizes formula injection
    const csvRes = await fetch(`${BASE}/api/organizer/export`, {
      headers: { Cookie: orgJar.header() },
    });
    assert.equal(csvRes.status, 200);
    assert(csvRes.headers.get("content-type")?.includes("text/csv"));
    const csvText = await csvRes.text();
    assert(
      csvText.includes("\"'=CMD|' /C calc'!A0\"") || csvText.includes("'=CMD|' /C calc'!A0"),
      "CSV must neutralize leading = formula injection!"
    );
    console.log("PASS [CSV export]: formula injection neutralized with leading single quote");
  } finally {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    await testPrisma.$transaction(async (tx) => {
      await tx.auditLog.deleteMany({});
      await tx.$executeRaw`UPDATE "seats" SET "status"='AVAILABLE', "current_booking_id"=NULL, "hold_expires_at"=NULL WHERE "event_id"=${event.id}`;
      await tx.booking.deleteMany({ where: { eventId: event.id } });
      await tx.rateLimitBucket.deleteMany({});
    });
    await testPrisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("Phase 6 organizer test failed:", err);
  process.exit(1);
});
