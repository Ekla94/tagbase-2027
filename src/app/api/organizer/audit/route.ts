import { NextResponse } from "next/server";
import { requireOrganizerRead } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { formatNameForViewer } from "@/lib/permissions";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireOrganizerRead();
  if (!auth.ok) return auth.response;

  const logs = await prisma.auditLog.findMany({
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      action: true,
      reason: true,
      metadata: true,
      createdAt: true,
      actor: { select: { name: true, role: true } },
      booking: { select: { bookingCode: true } },
    },
  });

  return NextResponse.json(
    {
      logs: logs.map((l) => ({
        id: l.id,
        action: l.action,
        reason: l.reason,
        metadata: l.metadata,
        createdAt: l.createdAt.toISOString(),
        actorName: l.actor?.name
          ? formatNameForViewer(l.actor.name, auth.user.role)
          : "System",
        actorRole: l.actor?.role ?? null,
        bookingCode: l.booking?.bookingCode ?? null,
      })),
    },
    { headers: { "Cache-Control": "private, no-store, max-age=0" } }
  );
}
