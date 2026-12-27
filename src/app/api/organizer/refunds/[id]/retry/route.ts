import { NextResponse } from "next/server";
import { requireOrganizerWrite } from "@/lib/auth";
import { verifySameOrigin } from "@/lib/csrf";
import { processRefundById } from "@/lib/payments";
import { isSafeResourceId } from "@/lib/validation";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const originCheck = verifySameOrigin(req);
  if (!originCheck.ok) return originCheck.response;

  const auth = await requireOrganizerWrite();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!isSafeResourceId(id)) {
    return NextResponse.json({ error: "Invalid refund ID." }, { status: 400 });
  }

  const result = await processRefundById(id, { actorId: auth.user.id });
  if (result.status === "NOT_FOUND") {
    return NextResponse.json({ error: "Refund record not found." }, { status: 404 });
  }

  if (!result.ok) {
    console.error("Refund retry failed:", result.error);
    return NextResponse.json(
      { ok: false, status: result.status, error: "Refund processing failed. Please try again later." },
      { status: 502 }
    );
  }

  return NextResponse.json(result, { status: 200 });
}
