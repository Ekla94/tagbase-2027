import { PrismaClient, Role } from "@prisma/client";
import bcrypt from "bcryptjs";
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

const prisma = new PrismaClient();

function normalizeEmail(email: string): string {
  return email.trim().normalize("NFKC").toLowerCase();
}

async function main() {
  const organizerEmailRaw = process.env.ORGANIZER_EMAIL;
  const organizerPassword = process.env.ORGANIZER_PASSWORD;
  const organizerName = (process.env.ORGANIZER_NAME ?? "Tagbase Organizer").trim();

  if (!organizerEmailRaw || !organizerPassword) {
    throw new Error(
      "Missing ORGANIZER_EMAIL or ORGANIZER_PASSWORD in environment. Refusing to seed default credentials."
    );
  }

  if (organizerPassword.length < 10) {
    throw new Error("ORGANIZER_PASSWORD must be at least 10 characters long.");
  }

  const organizerEmail = normalizeEmail(organizerEmailRaw);

  // 1. Upsert the single Tagbase 2027 event
  const event = await prisma.event.upsert({
    where: { slug: EVENT_SLUG },
    update: {
      name: EVENT_NAME,
      description: EVENT_DESCRIPTION,
      startsAt: new Date(EVENT_STARTS_AT_ISO),
      venue: EVENT_VENUE,
      pricePaise: TICKET_PRICE_PAISE,
      totalSeats: TOTAL_SEATS,
      holdMinutes: HOLD_MINUTES,
    },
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

  // 2. Seed exactly 100 seats idempotently (skip existing so live statuses are never overwritten)
  const seatsData = Array.from({ length: TOTAL_SEATS }, (_, idx) => {
    const seatNumber = idx + 1;
    return {
      eventId: event.id,
      seatNumber,
      label: seatLabelForNumber(seatNumber),
    };
  });

  const createdSeats = await prisma.seat.createMany({
    data: seatsData,
    skipDuplicates: true,
  });

  // 3. Upsert the single ORGANIZER account from environment variables
  const passwordHash = await bcrypt.hash(organizerPassword, 12);
  await prisma.user.upsert({
    where: { email: organizerEmail },
    update: {
      name: organizerName,
      passwordHash,
      role: Role.ORGANIZER,
    },
    create: {
      name: organizerName,
      email: organizerEmail,
      passwordHash,
      role: Role.ORGANIZER,
    },
  });

  const totalSeatsInDb = await prisma.seat.count({ where: { eventId: event.id } });

  console.log(
    `Seeded event "${event.name}" (${event.slug}), seats created now: ${createdSeats.count}, total seats in DB: ${totalSeatsInDb}, organizer ready (${organizerEmail}).`
  );
}

main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
