import { PrismaClient, Role } from "@prisma/client";
import bcrypt from "bcryptjs";
import { EVENT_SLUG, TOTAL_SEATS } from "../src/lib/constants";

const prisma = new PrismaClient();

function normalizeEmail(email: string): string {
  return email.trim().normalize("NFKC").toLowerCase();
}

async function expectConstraintFailure(
  label: string,
  fn: () => Promise<unknown>
) {
  try {
    await fn();
    throw new Error(`CONSTRAINT_CHECK_FAILED: "${label}" unexpectedly succeeded`);
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.startsWith("CONSTRAINT_CHECK_FAILED")
    ) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    const shortCode =
      (err as { code?: string })?.code ??
      (msg.match(/violates [a-z ]+ constraint "[^"]+"/i)?.[0] ||
        msg.match(/duplicate key value/i)?.[0] ||
        "rejected");
    console.log(`PASS constraint rejected [${label}]: ${shortCode}`);
  }
}

async function main() {
  // 1. Check event & 100 seats
  const event = await prisma.event.findUnique({ where: { slug: EVENT_SLUG } });
  if (!event) throw new Error("Event not found");
  console.log(
    `Event OK: "${event.name}" | venue="${event.venue}" | startsAt=${event.startsAt.toISOString()} | pricePaise=${event.pricePaise} | totalSeats=${event.totalSeats} | holdMinutes=${event.holdMinutes}`
  );

  const seatCount = await prisma.seat.count({ where: { eventId: event.id } });
  const availableCount = await prisma.seat.count({
    where: { eventId: event.id, status: "AVAILABLE" },
  });
  const firstSeat = await prisma.seat.findFirst({
    where: { eventId: event.id },
    orderBy: { seatNumber: "asc" },
  });
  const lastSeat = await prisma.seat.findFirst({
    where: { eventId: event.id },
    orderBy: { seatNumber: "desc" },
  });
  if (seatCount !== TOTAL_SEATS) {
    throw new Error(`Expected ${TOTAL_SEATS} seats, found ${seatCount}`);
  }
  console.log(
    `Seats OK: count=${seatCount}, available=${availableCount}, range=${firstSeat?.seatNumber}(${firstSeat?.label})..${lastSeat?.seatNumber}(${lastSeat?.label})`
  );

  // 2. Check custom partial unique indexes & CHECK constraints exist in catalog
  const indexes = await prisma.$queryRaw<Array<{ indexname: string }>>`
    SELECT indexname FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname IN (
        'uniq_active_booking_per_seat',
        'uniq_active_booking_per_user',
        'bookings_razorpay_order_id_key',
        'payments_razorpay_payment_id_key',
        'refunds_payment_id_key',
        'refunds_razorpay_refund_id_key',
        'webhook_events_event_id_key'
      )
    ORDER BY indexname ASC
  `;
  console.log(
    `Indexes found (${indexes.length}/7): ${indexes.map((i) => i.indexname).join(", ")}`
  );
  if (indexes.length !== 7) {
    throw new Error(`Missing expected unique indexes (found ${indexes.length}/7)`);
  }

  const checks = await prisma.$queryRaw<Array<{ conname: string }>>`
    SELECT conname FROM pg_constraint
    WHERE contype = 'c'
      AND conname IN (
        'chk_active_booking_has_seat',
        'chk_booking_amount_fixed',
        'chk_seat_number_range',
        'chk_event_fixed_rules'
      )
    ORDER BY conname ASC
  `;
  console.log(
    `CHECK constraints found (${checks.length}/4): ${checks.map((c) => c.conname).join(", ")}`
  );
  if (checks.length !== 4) {
    throw new Error(`Missing expected CHECK constraints (found ${checks.length}/4)`);
  }

  // 3. Verify all 3 accounts exist with correct roles & matching password hashes (NEVER print emails/passwords)
  const expectedAccounts = [
    {
      label: "ORGANIZER",
      emailEnv: "ORGANIZER_EMAIL",
      passwordEnv: "ORGANIZER_PASSWORD",
      role: Role.ORGANIZER,
    },
    {
      label: "DEMO_ORGANIZER",
      emailEnv: "DEMO_ORGANIZER_EMAIL",
      passwordEnv: "DEMO_ORGANIZER_PASSWORD",
      role: Role.DEMO_ORGANIZER,
    },
    {
      label: "DEMO_ATTENDEE",
      emailEnv: "DEMO_ATTENDEE_EMAIL",
      passwordEnv: "DEMO_ATTENDEE_PASSWORD",
      role: Role.ATTENDEE,
    },
  ];

  const accountRows: Array<{ label: string; id: string }> = [];
  for (const acc of expectedAccounts) {
    const emailRaw = process.env[acc.emailEnv];
    const password = process.env[acc.passwordEnv];
    if (!emailRaw || !password) {
      throw new Error(`Missing env vars for ${acc.label}`);
    }
    const user = await prisma.user.findUnique({
      where: { email: normalizeEmail(emailRaw) },
      select: { id: true, role: true, passwordHash: true },
    });
    if (!user) throw new Error(`Account missing in DB: ${acc.label}`);
    if (user.role !== acc.role) {
      throw new Error(`Account ${acc.label} has role ${user.role}, expected ${acc.role}`);
    }
    const match = await bcrypt.compare(password, user.passwordHash);
    if (!match) {
      throw new Error(`Password hash mismatch for ${acc.label}`);
    }
    console.log(`Account OK [${acc.label}]: role=${user.role}, envPasswordMatch=${match}`);
    accountRows.push({ label: acc.label, id: user.id });
  }

  const totalUsers = await prisma.user.count();
  console.log(`Total users in DB: ${totalUsers}`);

  // 4. Behaviorally test raw SQL constraints using SAVEPOINTs so zero test data persists
  const demoAttendeeId = accountRows.find((a) => a.label === "DEMO_ATTENDEE")!.id;
  const demoOrgId = accountRows.find((a) => a.label === "DEMO_ORGANIZER")!.id;
  const seat1 = firstSeat!;
  const seat2 = (await prisma.seat.findFirst({
    where: { eventId: event.id, seatNumber: 2 },
  }))!;

  await prisma.$transaction(async (tx) => {
    // Insert one valid PENDING booking inside the transaction
    await tx.$executeRaw`
      INSERT INTO bookings (id, booking_code, event_id, user_id, seat_id, original_seat_number, status, amount_paise, hold_expires_at, created_at, updated_at)
      VALUES ('__verify_b1', '__VERIFY_B1', ${event.id}, ${demoAttendeeId}, ${seat1.id}, 1, 'PENDING', 19900, NOW() + interval '5 minutes', NOW(), NOW())
    `;

    // a) Duplicate active booking on same seat (different user)
    await expectConstraintFailure("duplicate active booking per seat", async () => {
      await tx.$executeRaw`SAVEPOINT sp_seat`;
      try {
        await tx.$executeRaw`
          INSERT INTO bookings (id, booking_code, event_id, user_id, seat_id, original_seat_number, status, amount_paise, hold_expires_at, created_at, updated_at)
          VALUES ('__verify_b2', '__VERIFY_B2', ${event.id}, ${demoOrgId}, ${seat1.id}, 1, 'PENDING', 19900, NOW() + interval '5 minutes', NOW(), NOW())
        `;
      } catch (e) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_seat`;
        throw e;
      }
    });

    // b) Duplicate active booking for same user (different seat)
    await expectConstraintFailure("duplicate active booking per user", async () => {
      await tx.$executeRaw`SAVEPOINT sp_user`;
      try {
        await tx.$executeRaw`
          INSERT INTO bookings (id, booking_code, event_id, user_id, seat_id, original_seat_number, status, amount_paise, hold_expires_at, created_at, updated_at)
          VALUES ('__verify_b3', '__VERIFY_B3', ${event.id}, ${demoAttendeeId}, ${seat2.id}, 2, 'CONFIRMED', 19900, NOW() + interval '5 minutes', NOW(), NOW())
        `;
      } catch (e) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_user`;
        throw e;
      }
    });

    // c) Active booking with NULL seat_id
    await expectConstraintFailure("active booking without seat", async () => {
      await tx.$executeRaw`SAVEPOINT sp_noseat`;
      try {
        await tx.$executeRaw`
          INSERT INTO bookings (id, booking_code, event_id, user_id, seat_id, original_seat_number, status, amount_paise, hold_expires_at, created_at, updated_at)
          VALUES ('__verify_b4', '__VERIFY_B4', ${event.id}, ${demoOrgId}, NULL, 2, 'CONFIRMED', 19900, NOW() + interval '5 minutes', NOW(), NOW())
        `;
      } catch (e) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_noseat`;
        throw e;
      }
    });

    // d) Altered amount_paise
    await expectConstraintFailure("altered booking amount_paise=100", async () => {
      await tx.$executeRaw`SAVEPOINT sp_amt`;
      try {
        await tx.$executeRaw`
          INSERT INTO bookings (id, booking_code, event_id, user_id, seat_id, original_seat_number, status, amount_paise, hold_expires_at, created_at, updated_at)
          VALUES ('__verify_b5', '__VERIFY_B5', ${event.id}, ${demoOrgId}, ${seat2.id}, 2, 'PENDING', 100, NOW() + interval '5 minutes', NOW(), NOW())
        `;
      } catch (e) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_amt`;
        throw e;
      }
    });

    // e) Out-of-range seat number 101
    await expectConstraintFailure("seat_number=101 out of range", async () => {
      await tx.$executeRaw`SAVEPOINT sp_snum`;
      try {
        await tx.$executeRaw`
          INSERT INTO seats (id, event_id, seat_number, label, status, updated_at)
          VALUES ('__verify_s101', ${event.id}, 101, 'K-01', 'AVAILABLE', NOW())
        `;
      } catch (e) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_snum`;
        throw e;
      }
    });

    // Roll back the whole verification transaction cleanly
    throw new Error("__ROLLBACK_VERIFY__");
  }).catch((e) => {
    if (e instanceof Error && e.message === "__ROLLBACK_VERIFY__") {
      console.log("Verification transaction rolled back cleanly (0 test rows persisted).");
      return;
    }
    throw e;
  });

  const fnRows = await prisma.$queryRaw<Array<{ proname: string }>>`
    SELECT proname FROM pg_proc
    WHERE proname = 'reserve_seat_atomic'
      AND pronamespace = 'public'::regnamespace
  `;
  if (fnRows.length !== 1) {
    throw new Error("Missing PostgreSQL function reserve_seat_atomic");
  }
  console.log("Function OK: reserve_seat_atomic exists in public schema");

  const remainingBookings = await prisma.booking.count();
  console.log(`Post-verify booking count: ${remainingBookings}`);
}

main()
  .catch((err) => {
    console.error("Verification failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
