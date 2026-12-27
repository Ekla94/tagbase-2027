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
import { generateTicketToken } from "../src/lib/tickets";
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

const PORT = 3205;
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
  const pw = "Phase5Test!2027";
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

  // Reset bookings & seats on test DB only
  await testPrisma.$executeRaw`UPDATE "seats" SET "status"='AVAILABLE', "current_booking_id"=NULL, "hold_expires_at"=NULL WHERE "event_id"=${event.id}`;
  await testPrisma.booking.deleteMany({ where: { eventId: event.id } });
  await testPrisma.rateLimitBucket.deleteMany({});

  const upsertUser = (email: string, name: string, role: Role) =>
    testPrisma.user.upsert({
      where: { email },
      update: { passwordHash: hash, role, name },
      create: { email, name, passwordHash: hash, role },
    });

  const owner = await upsertUser("p5.owner@example.invalid", "P5 Owner", Role.ATTENDEE);
  const other = await upsertUser("p5.other@example.invalid", "P5 Other", Role.ATTENDEE);
  await upsertUser("p5.demoorg@example.invalid", "P5 DemoOrg", Role.DEMO_ORGANIZER);
  await upsertUser("p5.fullorg@example.invalid", "P5 FullOrg", Role.ORGANIZER);

  const seat1 = await testPrisma.seat.findFirstOrThrow({ where: { eventId: event.id, seatNumber: 1 } });
  const seat2 = await testPrisma.seat.findFirstOrThrow({ where: { eventId: event.id, seatNumber: 2 } });

  const confirmedBooking = await testPrisma.booking.create({
    data: {
      bookingCode: "TB27-P5OK01",
      eventId: event.id,
      userId: owner.id,
      seatId: seat1.id,
      originalSeatNumber: 1,
      status: "CONFIRMED",
      amountPaise: TICKET_PRICE_PAISE,
      holdExpiresAt: new Date(Date.now() + 300000),
      ticketToken: generateTicketToken(),
      ticketIssuedAt: new Date(),
    },
  });
  await testPrisma.seat.update({
    where: { id: seat1.id },
    data: { status: "CONFIRMED", currentBookingId: confirmedBooking.id },
  });

  const pendingBooking = await testPrisma.booking.create({
    data: {
      bookingCode: "TB27-P5PD01",
      eventId: event.id,
      userId: other.id,
      seatId: seat2.id,
      originalSeatNumber: 2,
      status: "PENDING",
      amountPaise: TICKET_PRICE_PAISE,
      holdExpiresAt: new Date(Date.now() + 300000),
    },
  });

  const refundedBooking = await testPrisma.booking.create({
    data: {
      bookingCode: "TB27-P5RF01",
      eventId: event.id,
      userId: owner.id,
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

    // 1. Unauthenticated -> 401
    const anon = await fetch(`${BASE}/api/bookings/${confirmedBooking.id}/qr`);
    assert.equal(anon.status, 401);

    // 2. Owner CONFIRMED -> 200 PNG + private no-store + download header
    const ownerJar = await login("p5.owner@example.invalid", pw, "198.51.100.1");
    const okQr = await fetch(`${BASE}/api/bookings/${confirmedBooking.id}/qr`, {
      headers: { Cookie: ownerJar.header() },
    });
    assert.equal(okQr.status, 200);
    assert.equal(okQr.headers.get("content-type"), "image/png");
    assert(okQr.headers.get("cache-control")?.includes("no-store"));
    const pngBytes = new Uint8Array(await okQr.arrayBuffer());
    assert.deepEqual(Array.from(pngBytes.slice(0, 4)), [0x89, 0x50, 0x4e, 0x47]);

    const dlQr = await fetch(`${BASE}/api/bookings/${confirmedBooking.id}/qr?download=1`, {
      headers: { Cookie: ownerJar.header() },
    });
    assert.equal(dlQr.status, 200);
    assert(dlQr.headers.get("content-disposition")?.includes("tagbase-2027-TB27-P5OK01.png"));
    console.log("PASS [owner QR]: 200 valid PNG, private no-store, download attachment header");

    // 3. Other attendee, DEMO_ORGANIZER, and non-owner ORGANIZER -> 403
    const otherJar = await login("p5.other@example.invalid", pw, "198.51.100.2");
    const demoJar = await login("p5.demoorg@example.invalid", pw, "198.51.100.3");
    const orgJar = await login("p5.fullorg@example.invalid", pw, "198.51.100.4");

    assert.equal((await fetch(`${BASE}/api/bookings/${confirmedBooking.id}/qr`, { headers: { Cookie: otherJar.header() } })).status, 403);
    assert.equal((await fetch(`${BASE}/api/bookings/${confirmedBooking.id}/qr`, { headers: { Cookie: demoJar.header() } })).status, 403);
    assert.equal((await fetch(`${BASE}/api/bookings/${confirmedBooking.id}/qr`, { headers: { Cookie: orgJar.header() } })).status, 403);
    console.log("PASS [QR owner-only]: other attendee=403, DEMO_ORGANIZER=403, non-owner ORGANIZER=403");

    // 4. Unconfirmed (PENDING) & REFUNDED bookings -> 409 even by owner!
    assert.equal((await fetch(`${BASE}/api/bookings/${pendingBooking.id}/qr`, { headers: { Cookie: otherJar.header() } })).status, 409);
    assert.equal((await fetch(`${BASE}/api/bookings/${refundedBooking.id}/qr`, { headers: { Cookie: ownerJar.header() } })).status, 409);
    console.log("PASS [QR status gate]: PENDING=409, REFUNDED=409 (no valid QR issued)");

    // 5. Event page HTML renders IST time, venue, price, live counts
    const homeHtml = await (await fetch(`${BASE}/`)).text();
    assert(homeHtml.includes("Tagbase 2027"));
    assert(homeHtml.includes("Anna Auditorium, VIT Vellore"));
    assert(homeHtml.includes("IST"));
    assert(homeHtml.includes("Available"));
    assert(homeHtml.includes("Held"));
    assert(homeHtml.includes("Confirmed"));
    console.log("PASS [event page]: renders IST timestamp, venue, and live seat counts");

    // 6. My Tickets page redirects when logged out, renders QR img for owner
    const anonTickets = await fetch(`${BASE}/tickets`, { redirect: "manual" });
    assert([302, 303, 307, 308].includes(anonTickets.status));
    const ownerTicketsHtml = await (await fetch(`${BASE}/tickets`, { headers: { Cookie: ownerJar.header() } })).text();
    assert(ownerTicketsHtml.includes("TB27-P5OK01"));
    assert(ownerTicketsHtml.includes(`/api/bookings/${confirmedBooking.id}/qr`));
    assert(ownerTicketsHtml.includes("REFUNDED"));
    assert(!ownerTicketsHtml.includes(`/api/bookings/${refundedBooking.id}/qr`));
    console.log("PASS [My Tickets page]: redirects logged-out, renders owner QR for CONFIRMED and no QR for REFUNDED");
  } finally {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    await testPrisma.$executeRaw`UPDATE "seats" SET "status"='AVAILABLE', "current_booking_id"=NULL, "hold_expires_at"=NULL WHERE "event_id"=${event.id}`;
    await testPrisma.booking.deleteMany({ where: { eventId: event.id } });
    await testPrisma.rateLimitBucket.deleteMany({});
    await testPrisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("Phase 5 ticket test failed:", err);
  process.exit(1);
});
