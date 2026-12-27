import { z } from "zod";

function requireEnv(name: string, schema: z.ZodString = z.string().min(1)): string {
  const value = process.env[name];
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Invalid or missing environment variable: ${name}`);
  }
  return parsed.data;
}

export function getAuthSecret(): string {
  return requireEnv("NEXTAUTH_SECRET", z.string().min(16));
}

export function getQrSigningSecret(): string {
  return requireEnv("QR_SIGNING_SECRET", z.string().min(16));
}

export function getCronSecret(): string {
  return requireEnv("CRON_SECRET", z.string().min(16));
}

export function getRazorpayConfig(): {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
} {
  const keyId = requireEnv("RAZORPAY_KEY_ID", z.string().startsWith("rzp_test_"));
  const keySecret = requireEnv("RAZORPAY_KEY_SECRET", z.string().min(8));
  const webhookSecret = requireEnv("RAZORPAY_WEBHOOK_SECRET", z.string().min(8));
  return { keyId, keySecret, webhookSecret };
}

export function getPublicRazorpayKeyId(): string {
  return requireEnv(
    "NEXT_PUBLIC_RAZORPAY_KEY_ID",
    z.string().startsWith("rzp_test_")
  );
}
