import { NextResponse } from "next/server";
import { requireOrganizerWrite } from "@/lib/auth";
import { verifySameOrigin } from "@/lib/csrf";
import { processRefundById } from "@/lib/payments";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const originCheck = verifySameOrigin(req);
  if (!originCheck.ok) return originCheck.response;

  const auth = await requireOrganizerWrite();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!id || id.length > 100) {
    return NextResponse.json({ error: "Invalid refund ID." }, { status: 400 });
  }

  const result = await processRefundById(id, { actorId: auth.user.id });
  if (result.status === "NOT_FOUND") {
    return NextResponse.json({ error: result.error }, { status: 404 });
  }

  return NextResponse.json(result, { status: result.ok ? 200 : 502 });
}
