import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { requireApiAuth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { signTicketToken } from "@/lib/tickets";
import { isSafeResourceId } from "@/lib/validation";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireApiAuth();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!isSafeResourceId(id)) {
    return NextResponse.json({ error: "Invalid booking ID." }, { status: 400 });
  }

  const booking = await prisma.booking.findUnique({
    where: { id },
    select: {
      id: true,
      bookingCode: true,
      userId: true,
      status: true,
      ticketToken: true,
    },
  });

  if (!booking) {
    return NextResponse.json({ error: "Booking not found." }, { status: 404 });
  }

  // Strict owner-only access: no other attendee or DEMO_ORGANIZER can view/download a ticket QR.
  if (booking.userId !== auth.user.id) {
    return NextResponse.json(
      { error: "Forbidden: only the ticket owner can access this QR code." },
      { status: 403 }
    );
  }

  if (booking.status !== "CONFIRMED" || !booking.ticketToken) {
    return NextResponse.json(
      { error: "No valid QR ticket is available for this booking." },
      { status: 409 }
    );
  }

  // Signed random token with ZERO personal data (tb1.<token>.<hmac>)
  const qrPayload = signTicketToken(booking.ticketToken);
  const pngBuffer = await QRCode.toBuffer(qrPayload, {
    type: "png",
    width: 384,
    margin: 2,
    errorCorrectionLevel: "M",
    color: {
      dark: "#0f172a",
      light: "#ffffff",
    },
  });

  const url = new URL(req.url);
  const isDownload = url.searchParams.get("download") === "1";

  const headers: Record<string, string> = {
    "Content-Type": "image/png",
    "Cache-Control": "private, no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
  };

  if (isDownload) {
    const safeCode = booking.bookingCode.replace(/[^A-Za-z0-9-]/g, "");
    headers["Content-Disposition"] =
      `attachment; filename="tagbase-2027-${safeCode}.png"`;
  }

  return new NextResponse(new Uint8Array(pngBuffer), { status: 200, headers });
}
