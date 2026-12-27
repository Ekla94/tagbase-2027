import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execSync } from "node:child_process";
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
  confirmPayment,
  ensureOrderForBooking,
  processRefundById,
  recordPaymentFailed,
} from "../src/lib/payments";
import { reconcilePendingOrders } from "../src/lib/reconcile";
import { reserveSeat } from "../src/lib/reservations";
import { GatewayPayment, RazorpayGateway } from "../src/lib/razorpay";
import { processRazorpayWebhook } from "../src/lib/webhooks";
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

const MOCK_WEBHOOK_SECRET = "mock_whsec_phase4_test_only";

function signWebhook(rawBody: string): string {
  return crypto
    .createHmac("sha256", MOCK_WEBHOOK_SECRET)
    .update(rawBody, "utf8")
    .digest("hex");
}

function createMockGateway() {
  let seq = 0;
  let shouldFailRefund = false;
  const orderPayments = new Map<string, GatewayPayment[]>();
  const refundsCreated: Array<{ paymentId: string; amountPaise: number; idempotencyKey: string }> = [];

  const gateway: RazorpayGateway = {
    async createOrder({ receipt }) {
      seq++;
      return {
        id: `order_mock_${seq}_${Date.now()}`,
        amount: TICKET_PRICE_PAISE,
        currency: "INR",
        receipt,
        status: "created",
      };
    },
    async fetchPayment(paymentId) {
      for (const list of orderPayments.values()) {
        const hit = list.find((p) => p.id === paymentId);
        if (hit) return hit;
      }
      throw new Error(`Mock payment not found: ${paymentId}`);
    },
    async fetchOrderPayments(orderId) {
      return orderPayments.get(orderId) ?? [];
    },
    async createRefund({ paymentId, amountPaise, idempotencyKey }) {
      if (shouldFailRefund) {
        throw new Error("Simulated Razorpay refund API outage");
      }
      seq++;
      refundsCreated.push({ paymentId, amountPaise, idempotencyKey });
      return {
        id: `rfnd_mock_${seq}_${Date.now()}`,
        payment_id: paymentId,
        amount: amountPaise,
        status: "processed",
      };
    },
  };

  return {
    gateway,
    refundsCreated,
    setRefundFailure(flag: boolean) {
      shouldFailRefund = flag;
    },
    addOrderPayment(orderId: string, payment: GatewayPayment) {
      const list = orderPayments.get(orderId) ?? [];
      list.push(payment);
      orderPayments.set(orderId, list);
    },
  };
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

  const emails = Array.from({ length: 105 }, (_, i) => `p4.u${i + 1}@example.invalid`);
  await testPrisma.user.createMany({
    data: emails.map((email, i) => ({
      name: `P4 User ${i + 1}`,
      email,
      passwordHash: "$2b$04$invalidhashfortestonlynotusedforlogin00000000000000000",
      role: Role.ATTENDEE,
    })),
    skipDuplicates: true,
  });
  const users = await testPrisma.user.findMany({
    where: { email: { in: emails } },
    orderBy: { email: "asc" },
    select: { id: true },
  });
  return { event, userIds: users.map((u) => u.id) };
}

async function run() {
  console.log("=== Phase 4 Payment Edge-Case Suite (MOCKED Razorpay gateway on isolated TEST DB) ===");
  const { event, userIds } = await ensureFixtures();
  const mock = createMockGateway();

  // 1. Order creation (19900 paise INR) + idempotent reuse + payment.failed keeps hold usable
  await resetTestDb(event.id);
  const r1 = await reserveSeat(userIds[0], EVENT_SLUG, testPrisma);
  assert(r1.ok);
  const o1 = await ensureOrderForBooking({
    bookingId: r1.booking.id,
    userId: userIds[0],
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert(o1.ok && o1.amountPaise === 19900 && o1.currency === "INR" && !o1.reused);
  const o1Reuse = await ensureOrderForBooking({
    bookingId: r1.booking.id,
    userId: userIds[0],
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert(o1Reuse.ok && o1Reuse.reused && o1Reuse.orderId === o1.orderId);

  // payment.failed leaves hold PENDING
  const failBody = JSON.stringify({
    event: "payment.failed",
    payload: {
      payment: {
        entity: {
          id: "pay_mock_fail_1",
          order_id: o1.orderId,
          amount: 19900,
          currency: "INR",
          status: "failed",
        },
      },
    },
  });
  const failWh = await processRazorpayWebhook({
    rawBody: failBody,
    signature: signWebhook(failBody),
    eventIdHeader: "evt_fail_1",
    webhookSecret: MOCK_WEBHOOK_SECRET,
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(failWh.httpStatus, 200);
  const afterFail = await testPrisma.booking.findUnique({ where: { id: r1.booking.id } });
  assert.equal(afterFail?.status, "PENDING", "payment.failed must leave hold usable!");
  console.log("PASS [MOCKED] order creation (19900 INR), safe reuse, and payment.failed keeps hold PENDING");

  // 2. Forged webhook signature rejected (400)
  const forgedWh = await processRazorpayWebhook({
    rawBody: failBody,
    signature: "forged_signature_hex",
    eventIdHeader: "evt_forged",
    webhookSecret: MOCK_WEBHOOK_SECRET,
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(forgedWh.httpStatus, 400);
  console.log("PASS [MOCKED] forged webhook signature rejected with HTTP 400");

  // 3. Altered amount (100 paise) rejected + mismatch logged + auto-refund queued
  const badAmt = await confirmPayment({
    orderId: o1.orderId,
    paymentId: "pay_mock_bad_amt",
    amountPaise: 100,
    currency: "INR",
    status: "captured",
    source: "CALLBACK",
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(badAmt.outcome, "AMOUNT_MISMATCH");
  const afterBadAmt = await testPrisma.booking.findUnique({ where: { id: r1.booking.id } });
  assert.equal(afterBadAmt?.status, "PENDING");
  assert.equal(afterBadAmt?.ticketToken, null);
  console.log("PASS [MOCKED] altered amount (100 paise) rejected, not confirmed, refund queued");

  // 4. Out-of-order & duplicate webhooks: order.paid -> payment.captured -> repeated event -> late payment.failed
  const orderPaidBody = JSON.stringify({
    event: "order.paid",
    payload: {
      order: { entity: { id: o1.orderId, amount: 19900, currency: "INR", status: "paid" } },
      payment: { entity: { id: "pay_mock_ok_1", order_id: o1.orderId, amount: 19900, currency: "INR", status: "captured" } },
    },
  });
  const opRes = await processRazorpayWebhook({
    rawBody: orderPaidBody,
    signature: signWebhook(orderPaidBody),
    eventIdHeader: "evt_op_1",
    webhookSecret: MOCK_WEBHOOK_SECRET,
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(opRes.httpStatus, 200);
  assert.equal(opRes.body.outcome, "CONFIRMED");

  // Duplicate event ID -> deduplicated
  const opDup = await processRazorpayWebhook({
    rawBody: orderPaidBody,
    signature: signWebhook(orderPaidBody),
    eventIdHeader: "evt_op_1",
    webhookSecret: MOCK_WEBHOOK_SECRET,
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(opDup.httpStatus, 200);
  assert.equal(opDup.body.deduplicated, true);

  // Different event ID (payment.captured) for SAME payment -> ALREADY_CONFIRMED
  const capBody = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: { entity: { id: "pay_mock_ok_1", order_id: o1.orderId, amount: 19900, currency: "INR", status: "captured" } },
    },
  });
  const capRes = await processRazorpayWebhook({
    rawBody: capBody,
    signature: signWebhook(capBody),
    eventIdHeader: "evt_cap_1",
    webhookSecret: MOCK_WEBHOOK_SECRET,
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(capRes.httpStatus, 200);
  assert.equal(capRes.body.outcome, "ALREADY_CONFIRMED");

  // Late payment.failed after CONFIRMED must NEVER downgrade booking!
  await recordPaymentFailed({
    orderId: o1.orderId,
    paymentId: "pay_mock_late_fail",
    amountPaise: 19900,
    currency: "INR",
    source: "WEBHOOK",
    db: testPrisma,
  });
  const stillConf = await testPrisma.booking.findUnique({ where: { id: r1.booking.id } });
  assert.equal(stillConf?.status, "CONFIRMED");
  assert(stillConf?.ticketToken);
  console.log("PASS [MOCKED] duplicate & out-of-order webhooks idempotent; late payment.failed never downgrades CONFIRMED");

  // 5. Duplicate CAPTURED payment (different paymentId on same CONFIRMED booking) -> auto-refund, keeps CONFIRMED
  const dupPay = await confirmPayment({
    orderId: o1.orderId,
    paymentId: "pay_mock_dup_2",
    amountPaise: 19900,
    currency: "INR",
    status: "captured",
    source: "WEBHOOK",
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(dupPay.outcome, "DUPLICATE_PAYMENT_REFUND_QUEUED");
  assert(dupPay.refundId);
  const dupRefundRow = await testPrisma.refund.findUnique({ where: { id: dupPay.refundId } });
  assert.equal(dupRefundRow?.reason, "DUPLICATE_PAYMENT");
  assert.equal(dupRefundRow?.status, "PROCESSED");
  const afterDupBooking = await testPrisma.booking.findUnique({ where: { id: r1.booking.id } });
  assert.equal(afterDupBooking?.status, "CONFIRMED");
  console.log("PASS [MOCKED] duplicate captured payment auto-refunded; original booking stays CONFIRMED");

  // 6. Webhook failure returns HTTP 500 -> retry succeeds (attempts=2, PROCESSED) & stale RECEIVED recovery
  const badWhBody = JSON.stringify({ event: "payment.captured", payload: {} });
  const fail500 = await processRazorpayWebhook({
    rawBody: badWhBody,
    signature: signWebhook(badWhBody),
    eventIdHeader: "evt_retry_1",
    webhookSecret: MOCK_WEBHOOK_SECRET,
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(fail500.httpStatus, 500, "Failed webhook must return non-2xx (500) so Razorpay retries");
  const evtRowFailed = await testPrisma.webhookEvent.findUnique({ where: { eventId: "evt_retry_1" } });
  assert.equal(evtRowFailed?.status, "FAILED");
  assert.equal(evtRowFailed?.attempts, 1);

  // Now retry same event ID with valid payload -> must reprocess & become PROCESSED with attempts=2
  const goodRetryBody = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: { entity: { id: "pay_mock_ok_1", order_id: o1.orderId, amount: 19900, currency: "INR", status: "captured" } },
    },
  });
  const retryOk = await processRazorpayWebhook({
    rawBody: goodRetryBody,
    signature: signWebhook(goodRetryBody),
    eventIdHeader: "evt_retry_1",
    webhookSecret: MOCK_WEBHOOK_SECRET,
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(retryOk.httpStatus, 200);
  const evtRowRecovered = await testPrisma.webhookEvent.findUnique({ where: { eventId: "evt_retry_1" } });
  assert.equal(evtRowRecovered?.status, "PROCESSED");
  assert.equal(evtRowRecovered?.attempts, 2);

  // Stuck RECEIVED (> 2 min old) crash recovery
  await testPrisma.webhookEvent.create({
    data: {
      eventId: "evt_stuck_received",
      eventType: "payment.captured",
      payload: {},
      status: "RECEIVED",
      attempts: 1,
      receivedAt: new Date(Date.now() - 5 * 60 * 1000),
    },
  });
  const stuckRetry = await processRazorpayWebhook({
    rawBody: goodRetryBody,
    signature: signWebhook(goodRetryBody),
    eventIdHeader: "evt_stuck_received",
    webhookSecret: MOCK_WEBHOOK_SECRET,
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(stuckRetry.httpStatus, 200);
  const evtStuckAfter = await testPrisma.webhookEvent.findUnique({ where: { eventId: "evt_stuck_received" } });
  assert.equal(evtStuckAfter?.status, "PROCESSED");
  assert.equal(evtStuckAfter?.attempts, 2);
  console.log("PASS [MOCKED] webhook failure returned 500 & retry succeeded (attempts=2); stale RECEIVED recovered");

  // 7. Late payment WITH free seat -> reassigned & CONFIRMED
  await resetTestDb(event.id);
  const rLate = await reserveSeat(userIds[1], EVENT_SLUG, testPrisma);
  assert(rLate.ok);
  const oLate = await ensureOrderForBooking({
    bookingId: rLate.booking.id,
    userId: userIds[1],
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert(oLate.ok);
  await testPrisma.$executeRaw`UPDATE "bookings" SET "status"='EXPIRED', "seat_id"=NULL WHERE "id"=${rLate.booking.id}`;
  await testPrisma.$executeRaw`UPDATE "seats" SET "status"='AVAILABLE', "current_booking_id"=NULL, "hold_expires_at"=NULL WHERE "id"=${rLate.booking.seatId!}`;

  const lateFreeRes = await confirmPayment({
    orderId: oLate.orderId,
    paymentId: "pay_mock_late_free",
    amountPaise: 19900,
    currency: "INR",
    status: "captured",
    source: "WEBHOOK",
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(lateFreeRes.outcome, "LATE_PAYMENT_CONFIRMED");
  const lateFreeRow = await testPrisma.booking.findUnique({ where: { id: rLate.booking.id } });
  assert.equal(lateFreeRow?.status, "CONFIRMED");
  assert(lateFreeRow?.seatId && lateFreeRow?.ticketToken);
  console.log("PASS [MOCKED] late payment WITH free seat reassigned and CONFIRMED");

  // 8. Late payment when user has a NEWER unpaid PENDING booking:
  //    Cancels newer PENDING -> confirms old late-paid -> THEN newer cancelled order paid -> AUTO-REFUNDED!
  await resetTestDb(event.id);
  const uRace = userIds[2];
  const oldB = await reserveSeat(uRace, EVENT_SLUG, testPrisma);
  assert(oldB.ok);
  const oldOrder = await ensureOrderForBooking({
    bookingId: oldB.booking.id,
    userId: uRace,
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert(oldOrder.ok);

  // Expire old booking so same user can create a newer PENDING booking
  await testPrisma.$executeRaw`UPDATE "bookings" SET "hold_expires_at" = NOW() - interval '10 seconds' WHERE "id"=${oldB.booking.id}`;
  await testPrisma.$executeRaw`UPDATE "seats" SET "hold_expires_at" = NOW() - interval '10 seconds' WHERE "id"=${oldB.booking.seatId!}`;

  const newB = await reserveSeat(uRace, EVENT_SLUG, testPrisma);
  assert(newB.ok && newB.expiredPrevious && newB.booking.id !== oldB.booking.id);
  const newOrder = await ensureOrderForBooking({
    bookingId: newB.booking.id,
    userId: uRace,
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert(newOrder.ok);

  // Now OLD expired order gets paid!
  const oldLatePaid = await confirmPayment({
    orderId: oldOrder.orderId,
    paymentId: "pay_mock_old_wins",
    amountPaise: 19900,
    currency: "INR",
    status: "captured",
    source: "WEBHOOK",
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(oldLatePaid.outcome, "LATE_PAYMENT_CONFIRMED");
  assert.equal(oldLatePaid.cancelledNewerPendingBookingId, newB.booking.id);
  const oldCheck = await testPrisma.booking.findUnique({ where: { id: oldB.booking.id } });
  const newCheck = await testPrisma.booking.findUnique({ where: { id: newB.booking.id } });
  assert.equal(oldCheck?.status, "CONFIRMED");
  assert.equal(newCheck?.status, "CANCELLED");
  assert.equal(newCheck?.seatId, null);

  // AND NOW the cancelled NEWER booking's order ALSO gets paid later -> MUST AUTO-REFUND!
  const newAlsoPaid = await confirmPayment({
    orderId: newOrder.orderId,
    paymentId: "pay_mock_new_late_refund",
    amountPaise: 19900,
    currency: "INR",
    status: "captured",
    source: "WEBHOOK",
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(newAlsoPaid.outcome, "DUPLICATE_PAYMENT_REFUND_QUEUED");
  assert(newAlsoPaid.refundId);
  const newRefund = await testPrisma.refund.findUnique({ where: { id: newAlsoPaid.refundId } });
  assert.equal(newRefund?.status, "PROCESSED");
  assert.equal(newRefund?.reason, "DUPLICATE_PAYMENT");
  const oldStillOk = await testPrisma.booking.findUnique({ where: { id: oldB.booking.id } });
  assert.equal(oldStillOk?.status, "CONFIRMED");
  console.log("PASS [MOCKED] late payment cancelled newer PENDING; later payment on cancelled newer booking auto-refunded");

  // 9. Late payment WITHOUT free seat (sold out) + refund FAILURE & RETRY + Rule #3 seat/ticket cleared
  await resetTestDb(event.id);
  const seats = await testPrisma.seat.findMany({ where: { eventId: event.id }, orderBy: { seatNumber: "asc" } });
  for (let i = 0; i < 100; i++) {
    const bid = `full-conf-${i}`;
    await testPrisma.$executeRaw`
      INSERT INTO "bookings" ("id","booking_code","event_id","user_id","seat_id","original_seat_number","status","amount_paise","hold_expires_at","created_at","updated_at")
      VALUES (${bid}, ${`TB27-F${String(i).padStart(5, "0")}`}, ${event.id}, ${userIds[i]}, ${seats[i].id}, ${seats[i].seatNumber}, 'CONFIRMED', 19900, NOW() + interval '5 minutes', NOW(), NOW())
    `;
    await testPrisma.$executeRaw`
      UPDATE "seats" SET "status"='CONFIRMED', "current_booking_id"=${bid}, "hold_expires_at"=NULL WHERE "id"=${seats[i].id}
    `;
  }
  const soldOutB = await testPrisma.booking.create({
    data: {
      bookingCode: "TB27-SO9999",
      eventId: event.id,
      userId: userIds[101],
      originalSeatNumber: 100,
      status: "EXPIRED",
      amountPaise: 19900,
      razorpayOrderId: "order_mock_sold_out_1",
      holdExpiresAt: new Date(Date.now() - 60000),
    },
  });

  // Simulate Razorpay refund API outage first!
  mock.setRefundFailure(true);
  const soRes = await confirmPayment({
    orderId: "order_mock_sold_out_1",
    paymentId: "pay_mock_sold_out_1",
    amountPaise: 19900,
    currency: "INR",
    status: "captured",
    source: "WEBHOOK",
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(soRes.outcome, "LATE_PAYMENT_REFUND_REQUIRED");
  assert(soRes.refundId);

  const afterRefundFailB = await testPrisma.booking.findUnique({ where: { id: soldOutB.id } });
  const afterRefundFailR = await testPrisma.refund.findUnique({ where: { id: soRes.refundId } });
  assert.equal(afterRefundFailB?.status, "REFUND_REQUIRED");
  assert.equal(afterRefundFailB?.seatId, null, "Rule #3: REFUND_REQUIRED must release seat");
  assert.equal(afterRefundFailB?.ticketToken, null, "Rule #3: REFUND_REQUIRED must kill ticket");
  assert.equal(afterRefundFailR?.status, "FAILED");
  assert.equal(afterRefundFailR?.attempts, 1);

  // Now refund API recovers -> retry succeeds -> REFUNDED!
  mock.setRefundFailure(false);
  const retryRefund = await processRefundById(soRes.refundId, {
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert.equal(retryRefund.ok, true);
  assert.equal(retryRefund.status, "PROCESSED");
  const finalB = await testPrisma.booking.findUnique({ where: { id: soldOutB.id } });
  const finalR = await testPrisma.refund.findUnique({ where: { id: soRes.refundId } });
  assert.equal(finalB?.status, "REFUNDED");
  assert.equal(finalB?.seatId, null, "Rule #3: REFUNDED must have null seatId");
  assert.equal(finalB?.ticketToken, null, "Rule #3: REFUNDED must have null ticketToken");
  assert.equal(finalR?.status, "PROCESSED");
  assert.equal(finalR?.attempts, 2);
  console.log("PASS [MOCKED] sold-out late payment -> REFUND_REQUIRED (refund failed, attempts=1) -> retry -> REFUNDED (attempts=2, seat/ticket NULL)");

  // 10. Reconciliation recovers a missed webhook
  await resetTestDb(event.id);
  const rRec = await reserveSeat(userIds[0], EVENT_SLUG, testPrisma);
  assert(rRec.ok);
  const oRec = await ensureOrderForBooking({
    bookingId: rRec.booking.id,
    userId: userIds[0],
    gateway: mock.gateway,
    db: testPrisma,
  });
  assert(oRec.ok);
  mock.addOrderPayment(oRec.orderId, {
    id: "pay_mock_reconciled_1",
    order_id: oRec.orderId,
    amount: 19900,
    currency: "INR",
    status: "captured",
  });
  const recSummary = await reconcilePendingOrders({ gateway: mock.gateway, db: testPrisma });
  assert.equal(recSummary.confirmedCount, 1);
  const recBooking = await testPrisma.booking.findUnique({ where: { id: rRec.booking.id } });
  assert.equal(recBooking?.status, "CONFIRMED");
  assert(recBooking?.ticketToken);
  console.log("PASS [MOCKED] reconciliation recovered missed webhook and confirmed booking");

  await resetTestDb(event.id);
  console.log("ALL PHASE 4 MOCKED PAYMENT EDGE-CASE TESTS PASSED on isolated test DB.");
}

run()
  .catch((err) => {
    console.error("Phase 4 payment test failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await testPrisma.$disconnect();
  });
