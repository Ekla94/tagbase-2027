import { NextResponse } from "next/server";
import { processRazorpayWebhook } from "@/lib/webhooks";

export const dynamic = "force-dynamic";

const MAX_WEBHOOK_BYTES = 1024 * 1024; // 1 MB safety cap

export async function POST(req: Request) {
  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_WEBHOOK_BYTES) {
    return NextResponse.json(
      { error: "Webhook payload too large." },
      { status: 413 }
    );
  }

  // IMPORTANT: Read exact raw request body BEFORE parsing JSON so HMAC-SHA256 matches Razorpay.
  const rawBody = await req.text();
  if (Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BYTES) {
    return NextResponse.json(
      { error: "Webhook payload too large." },
      { status: 413 }
    );
  }
  const signature = req.headers.get("x-razorpay-signature") ?? "";
  const eventIdHeader = req.headers.get("x-razorpay-event-id");

  const result = await processRazorpayWebhook({
    rawBody,
    signature,
    eventIdHeader,
  });

  return NextResponse.json(result.body, { status: result.httpStatus });
}
