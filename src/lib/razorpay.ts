import crypto from "node:crypto";
import Razorpay from "razorpay";
import { TICKET_CURRENCY, TICKET_PRICE_PAISE } from "./constants";
import { getRazorpayConfig } from "./env";

export interface GatewayOrder {
  id: string;
  amount: number;
  currency: string;
  receipt?: string;
  status: string;
}

export interface GatewayPayment {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  method?: string;
  error_description?: string | null;
}

export interface GatewayRefund {
  id: string;
  payment_id: string;
  amount: number;
  status: string;
}

export interface RazorpayGateway {
  createOrder(params: { receipt: string; notes: Record<string, string> }): Promise<GatewayOrder>;
  fetchPayment(paymentId: string): Promise<GatewayPayment>;
  fetchOrderPayments(orderId: string): Promise<GatewayPayment[]>;
  createRefund(params: {
    paymentId: string;
    amountPaise: number;
    idempotencyKey: string;
    notes: Record<string, string>;
  }): Promise<GatewayRefund>;
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyCheckoutSignature(params: {
  orderId: string;
  paymentId: string;
  signature: string;
  keySecret?: string;
}): boolean {
  const secret = params.keySecret ?? getRazorpayConfig().keySecret;
  if (!params.orderId || !params.paymentId || !params.signature) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${params.orderId}|${params.paymentId}`)
    .digest("hex");
  return timingSafeHexEqual(expected, params.signature);
}

export function verifyWebhookSignature(params: {
  rawBody: string;
  signature: string;
  webhookSecret?: string;
}): boolean {
  const secret = params.webhookSecret ?? getRazorpayConfig().webhookSecret;
  if (!params.rawBody || !params.signature) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(params.rawBody, "utf8")
    .digest("hex");
  return timingSafeHexEqual(expected, params.signature);
}

function getSdk(): Razorpay {
  const { keyId, keySecret } = getRazorpayConfig();
  return new Razorpay({ key_id: keyId, key_secret: keySecret });
}

export const liveRazorpayGateway: RazorpayGateway = {
  async createOrder({ receipt, notes }) {
    const sdk = getSdk();
    // Server always hardcodes 19900 paise INR — never accepts client amounts.
    const order = await sdk.orders.create({
      amount: TICKET_PRICE_PAISE,
      currency: TICKET_CURRENCY,
      receipt: receipt.slice(0, 40),
      notes,
    });
    return {
      id: order.id,
      amount: Number(order.amount),
      currency: String(order.currency),
      receipt: order.receipt,
      status: String(order.status),
    };
  },

  async fetchPayment(paymentId) {
    const sdk = getSdk();
    const p = await sdk.payments.fetch(paymentId);
    return {
      id: p.id,
      order_id: String(p.order_id ?? ""),
      amount: Number(p.amount),
      currency: String(p.currency),
      status: String(p.status),
      method: typeof p.method === "string" ? p.method : undefined,
      error_description:
        typeof p.error_description === "string" ? p.error_description : null,
    };
  },

  async fetchOrderPayments(orderId) {
    const sdk = getSdk();
    const res = await sdk.orders.fetchPayments(orderId);
    const items = Array.isArray(res?.items) ? res.items : [];
    return items.map((p) => ({
      id: p.id,
      order_id: String(p.order_id ?? orderId),
      amount: Number(p.amount),
      currency: String(p.currency),
      status: String(p.status),
      method: typeof p.method === "string" ? p.method : undefined,
      error_description:
        typeof p.error_description === "string" ? p.error_description : null,
    }));
  },

  async createRefund({ paymentId, amountPaise, idempotencyKey, notes }) {
    const sdk = getSdk();
    const refund = await sdk.payments.refund(paymentId, {
      amount: amountPaise,
      speed: "optimum",
      receipt: idempotencyKey.slice(0, 40),
      notes,
    });
    return {
      id: refund.id,
      payment_id: String(refund.payment_id ?? paymentId),
      amount: Number(refund.amount),
      status: String(refund.status),
    };
  },
};
