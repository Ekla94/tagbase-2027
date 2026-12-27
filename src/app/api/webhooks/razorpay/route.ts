import { NextResponse } from "next/server";
import { processRazorpayWebhook } from "@/lib/webhooks";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  // IMPORTANT: Read exact raw request body BEFORE parsing JSON so HMAC-SHA256 matches Razorpay.
  const rawBody = await req.text();
  const signature = req.headers.get("x-razorpay-signature") ?? "";
  const eventIdHeader = req.headers.get("x-razorpay-event-id");

  const result = await processRazorpayWebhook({
    rawBody,
    signature,
    eventIdHeader,
  });

  return NextResponse.json(result.body, { status: result.httpStatus });
}
