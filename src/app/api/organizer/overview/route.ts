import { NextResponse } from "next/server";
import { requireOrganizerRead } from "@/lib/auth";
import { EVENT_SLUG } from "@/lib/constants";
import { prisma } from "@/lib/db";
import {
  formatEmailForViewer,
  getOrganizerPermissions,
} from "@/lib/permissions";

export async function GET() {
  const auth = await requireOrganizerRead();
  if (!auth.ok) return auth.response;

  const permissions = getOrganizerPermissions(auth.user.role);

  const event = await prisma.event.findUnique({
    where: { slug: EVENT_SLUG },
    select: {
      id: true,
      name: true,
      venue: true,
      startsAt: true,
      pricePaise: true,
      totalSeats: true,
    },
  });

  if (!event) {
    return NextResponse.json({ error: "Event not found." }, { status: 404 });
  }

  const [availableSeats, heldSeats, confirmedSeats, recentUsers] =
    await Promise.all([
      prisma.seat.count({ where: { eventId: event.id, status: "AVAILABLE" } }),
      prisma.seat.count({ where: { eventId: event.id, status: "HELD" } }),
      prisma.seat.count({ where: { eventId: event.id, status: "CONFIRMED" } }),
      prisma.user.findMany({
        orderBy: { createdAt: "desc" },
        take: 25,
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          createdAt: true,
        },
      }),
    ]);

  // Server-side email masking: DEMO_ORGANIZER never receives raw email addresses.
  const directory = recentUsers.map((u) => ({
    id: u.id,
    name: u.name,
    email: formatEmailForViewer(u.email, auth.user.role),
    role: u.role,
    createdAt: u.createdAt,
  }));

  return NextResponse.json({
    viewer: {
      id: auth.user.id,
      name: auth.user.name,
      role: auth.user.role,
    },
    permissions,
    event,
    metrics: {
      totalSeats: event.totalSeats,
      availableSeats,
      heldSeats,
      confirmedSeats,
    },
    directory,
  });
}
