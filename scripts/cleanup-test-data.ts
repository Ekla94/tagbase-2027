import { PrismaClient } from "@prisma/client";
import { normalizeEmail } from "../src/lib/validation";

const prisma = new PrismaClient();

/**
 * Explicit list of throwaway test emails to remove before submission.
 * Add your Vercel test attendee email here or pass --emails=a@b,c@d on the CLI.
 * Seeded accounts (ORGANIZER, DEMO_ORGANIZER, DEMO_ATTENDEE) are ALWAYS protected.
 */
const DEFAULT_TEST_EMAILS: readonly string[] = [
  "rzptest1@example.com",
  "rzptest2@example.com",
  "rzptest3@example.com",
  "rzptest4@example.com",
  "rzptest5@example.com",
];

function parseCliArgs(argv: string[]) {
  const confirm = argv.includes("--confirm");
  const emailsArg = argv.find((a) => a.startsWith("--emails="));
  const rawEmails = emailsArg
    ? emailsArg
        .slice("--emails=".length)
        .split(",")
        .map((e) => e.trim())
        .filter(Boolean)
    : [...DEFAULT_TEST_EMAILS];

  return {
    confirm,
    targetEmails: Array.from(new Set(rawEmails.map(normalizeEmail))),
  };
}

function getProtectedSeededEmails(): Set<string> {
  const envKeys = [
    "ORGANIZER_EMAIL",
    "DEMO_ORGANIZER_EMAIL",
    "DEMO_ATTENDEE_EMAIL",
  ];
  const protectedSet = new Set<string>();
  for (const key of envKeys) {
    const val = process.env[key];
    if (!val || !val.trim()) {
      throw new Error(
        `Missing ${key} in environment. Refusing to run cleanup without knowing all 3 protected seeded accounts.`
      );
    }
    protectedSet.add(normalizeEmail(val));
  }
  // Also protect the temporary evaluator account when configured
  const evaluatorEmail = process.env.EVALUATOR_EMAIL;
  if (evaluatorEmail && evaluatorEmail.trim()) {
    protectedSet.add(normalizeEmail(evaluatorEmail));
  }
  return protectedSet;
}

async function main() {
  const { confirm, targetEmails } = parseCliArgs(process.argv.slice(2));
  const protectedEmails = getProtectedSeededEmails();

  // Safety gate: refuse if any target email matches a protected account
  for (const email of targetEmails) {
    if (protectedEmails.has(email)) {
      throw new Error(
        "REFUSED: target list includes a protected account (ORGANIZER / DEMO_ORGANIZER / DEMO_ATTENDEE / EVALUATOR)."
      );
    }
  }

  console.log(
    confirm
      ? "=== CLEANUP MODE: --confirm (WILL DELETE LISTED DATA) ==="
      : "=== CLEANUP DRY RUN (NO CHANGES WILL BE MADE; pass --confirm to execute) ==="
  );

  // Check protected accounts exist
  const seededUsers = await prisma.user.findMany({
    where: { email: { in: Array.from(protectedEmails) } },
    select: { id: true, role: true },
  });
  console.log(
    `Protected accounts found in DB: ${seededUsers.length}/${protectedEmails.size} (${seededUsers
      .map((u) => u.role)
      .sort()
      .join(", ")})`
  );

  // Find target test users & all OTHER non-seeded users
  const allNonSeededUsers = await prisma.user.findMany({
    where: { email: { notIn: Array.from(protectedEmails) } },
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true, name: true, role: true, createdAt: true },
  });

  const targetEmailSet = new Set(targetEmails);
  const matchedUsers = allNonSeededUsers.filter((u) =>
    targetEmailSet.has(normalizeEmail(u.email))
  );
  const otherUsers = allNonSeededUsers.filter(
    (u) => !targetEmailSet.has(normalizeEmail(u.email))
  );

  const matchedUserIds = matchedUsers.map((u) => u.id);

  // Find bookings belonging to matched users
  const targetBookings =
    matchedUserIds.length > 0
      ? await prisma.booking.findMany({
          where: { userId: { in: matchedUserIds } },
          orderBy: { createdAt: "asc" },
          include: {
            seat: { select: { id: true, label: true, status: true, currentBookingId: true } },
            payments: {
              select: {
                id: true,
                razorpayOrderId: true,
                razorpayPaymentId: true,
                amountPaise: true,
                status: true,
              },
            },
            refunds: {
              select: {
                id: true,
                razorpayRefundId: true,
                amountPaise: true,
                status: true,
              },
            },
          },
        })
      : [];

  const targetBookingIds = targetBookings.map((b) => b.id);
  const targetOrderIds = Array.from(
    new Set(
      targetBookings
        .map((b) => b.razorpayOrderId)
        .filter((id): id is string => Boolean(id))
    )
  );
  const targetPaymentIds = Array.from(
    new Set(
      targetBookings.flatMap((b) =>
        b.payments
          .map((p) => p.razorpayPaymentId)
          .filter((id): id is string => Boolean(id))
      )
    )
  );

  const capturedPayments = targetBookings.flatMap((b) =>
    b.payments
      .filter((p) => p.status === "CAPTURED" && p.razorpayPaymentId)
      .map((p) => ({
        bookingCode: b.bookingCode,
        paymentId: p.razorpayPaymentId!,
        orderId: p.razorpayOrderId,
        amountPaise: p.amountPaise,
      }))
  );

  // Seats currently owned by the target bookings
  const seatsToFree = targetBookings
    .filter((b) => b.seat && b.seat.currentBookingId === b.id)
    .map((b) => ({
      seatId: b.seat!.id,
      label: b.seat!.label,
      bookingCode: b.bookingCode,
      status: b.seat!.status,
    }));

  // Audit logs linked to matched bookings or matched users
  const targetAuditLogs =
    targetBookingIds.length > 0 || matchedUserIds.length > 0
      ? await prisma.auditLog.findMany({
          where: {
            OR: [
              ...(targetBookingIds.length > 0
                ? [{ bookingId: { in: targetBookingIds } }]
                : []),
              ...(matchedUserIds.length > 0
                ? [{ actorId: { in: matchedUserIds } }]
                : []),
            ],
          },
          select: { id: true, action: true },
        })
      : [];

  // Match webhook_events strictly by order/payment IDs belonging to target bookings
  const allWebhookEvents = await prisma.webhookEvent.findMany({
    orderBy: { receivedAt: "asc" },
    select: { id: true, eventId: true, eventType: true, status: true, payload: true },
  });

  const targetWebhooks: typeof allWebhookEvents = [];
  const otherWebhooks: typeof allWebhookEvents = [];
  for (const evt of allWebhookEvents) {
    const raw = JSON.stringify(evt.payload ?? {});
    const matchesTarget =
      targetOrderIds.some((oid) => raw.includes(oid)) ||
      targetPaymentIds.some((pid) => raw.includes(pid));
    if (matchesTarget) {
      targetWebhooks.push(evt);
    } else {
      otherWebhooks.push(evt);
    }
  }

  // Bookings NOT on the target list (shown and NEVER deleted!)
  const otherBookings = await prisma.booking.findMany({
    where:
      targetBookingIds.length > 0 ? { id: { notIn: targetBookingIds } } : {},
    select: {
      bookingCode: true,
      status: true,
      seat: { select: { label: true } },
    },
  });

  const otherAuditLogsCount = await prisma.auditLog.count({
    where:
      targetAuditLogs.length > 0
        ? { id: { notIn: targetAuditLogs.map((a) => a.id) } }
        : {},
  });

  console.log("\n--- TARGETED FOR REMOVAL ---");
  console.log(`Target test accounts (${matchedUsers.length}):`);
  for (const u of matchedUsers) {
    console.log(`  - ${u.email} (${u.name}, ${u.role})`);
  }
  const missingTargets = targetEmails.filter(
    (e) => !matchedUsers.some((u) => normalizeEmail(u.email) === e)
  );
  if (missingTargets.length > 0) {
    console.log(`Not found in DB (skipped): ${missingTargets.join(", ")}`);
  }

  console.log(`\nTarget bookings (${targetBookings.length}):`);
  for (const b of targetBookings) {
    console.log(
      `  - ${b.bookingCode} | status=${b.status} | seat=${b.seat?.label ?? "NULL"} | payments=${b.payments.length} | refunds=${b.refunds.length}`
    );
  }

  console.log(`\nSeats to reset to AVAILABLE (${seatsToFree.length}):`);
  for (const s of seatsToFree) {
    console.log(`  - ${s.label} (currently ${s.status}, booking ${s.bookingCode})`);
  }

  console.log(
    `\nRelated rows to remove: payments=${targetBookings.reduce(
      (n, b) => n + b.payments.length,
      0
    )}, refunds=${targetBookings.reduce(
      (n, b) => n + b.refunds.length,
      0
    )}, auditLogs=${targetAuditLogs.length}, webhookEvents=${targetWebhooks.length}`
  );

  console.log("\n--- RAZORPAY TEST MODE PAYMENTS TO REFUND MANUALLY (OPTIONAL) ---");
  if (capturedPayments.length === 0) {
    console.log("  (none)");
  } else {
    for (const p of capturedPayments) {
      console.log(
        `  - ${p.paymentId} | order=${p.orderId} | booking=${p.bookingCode} | amount=₹${(
          p.amountPaise / 100
        ).toFixed(2)}`
      );
    }
  }

  console.log("\n--- DATA NOT ON DELETE LIST (WILL NOT BE TOUCHED) ---");
  console.log(`Other non-seeded accounts (${otherUsers.length}):`);
  for (const u of otherUsers) {
    console.log(`  - ${u.email} (${u.name}, ${u.role})`);
  }
  console.log(`Other bookings (${otherBookings.length}):`);
  for (const b of otherBookings) {
    console.log(
      `  - ${b.bookingCode} | status=${b.status} | seat=${b.seat?.label ?? "NULL"}`
    );
  }
  console.log(
    `Other webhookEvents=${otherWebhooks.length}, other auditLogs=${otherAuditLogsCount}`
  );

  if (!confirm) {
    console.log(
      "\nDry run complete. Nothing was deleted or modified. Pass --confirm to apply after Vercel testing."
    );
    return;
  }

  // Execute cleanup atomically inside a single transaction
  await prisma.$transaction(async (tx) => {
    if (seatsToFree.length > 0) {
      await tx.$executeRaw`
        UPDATE "seats"
        SET "status" = 'AVAILABLE',
            "current_booking_id" = NULL,
            "hold_expires_at" = NULL,
            "updated_at" = NOW()
        WHERE "id" = ANY(${seatsToFree.map((s) => s.seatId)}::text[])
          AND "current_booking_id" = ANY(${targetBookingIds}::text[])
      `;
    }

    if (targetAuditLogs.length > 0) {
      await tx.auditLog.deleteMany({
        where: { id: { in: targetAuditLogs.map((a) => a.id) } },
      });
    }

    if (targetWebhooks.length > 0) {
      await tx.webhookEvent.deleteMany({
        where: { id: { in: targetWebhooks.map((w) => w.id) } },
      });
    }

    if (targetBookingIds.length > 0) {
      // Cascades remove associated payments & refunds cleanly
      await tx.booking.deleteMany({
        where: { id: { in: targetBookingIds } },
      });
    }

    if (matchedUserIds.length > 0) {
      await tx.user.deleteMany({
        where: { id: { in: matchedUserIds } },
      });
    }
  });

  console.log("\nCleanup complete! Targeted test accounts, bookings, payments, refunds, logs, and linked webhook_events removed; only their seats were freed.");
}

main()
  .catch((err) => {
    console.error("Cleanup failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
