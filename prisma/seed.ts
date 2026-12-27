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

function requireSeedAccount(params: {
  label: string;
  emailEnv: string;
  passwordEnv: string;
  nameEnv: string;
  defaultName: string;
  role: Role;
}) {
  const emailRaw = process.env[params.emailEnv];
  const password = process.env[params.passwordEnv];
  const name = (process.env[params.nameEnv] ?? params.defaultName).trim();

  if (!emailRaw || !password) {
    throw new Error(
      `Missing ${params.emailEnv} or ${params.passwordEnv} in environment for ${params.label}. Refusing to seed default credentials.`
    );
  }

  if (password.length < 10) {
    throw new Error(
      `${params.passwordEnv} must be at least 10 characters long.`
    );
  }

  return {
    label: params.label,
    name: name || params.defaultName,
    email: normalizeEmail(emailRaw),
    password,
    role: params.role,
  };
}

async function main() {
  const fullOrganizer = requireSeedAccount({
    label: "full organizer",
    emailEnv: "ORGANIZER_EMAIL",
    passwordEnv: "ORGANIZER_PASSWORD",
    nameEnv: "ORGANIZER_NAME",
    defaultName: "Tagbase Organizer",
    role: Role.ORGANIZER,
  });

  const demoOrganizer = requireSeedAccount({
    label: "demo organizer",
    emailEnv: "DEMO_ORGANIZER_EMAIL",
    passwordEnv: "DEMO_ORGANIZER_PASSWORD",
    nameEnv: "DEMO_ORGANIZER_NAME",
    defaultName: "Demo Organizer",
    role: Role.DEMO_ORGANIZER,
  });

  const demoAttendee = requireSeedAccount({
    label: "demo attendee",
    emailEnv: "DEMO_ATTENDEE_EMAIL",
    passwordEnv: "DEMO_ATTENDEE_PASSWORD",
    nameEnv: "DEMO_ATTENDEE_NAME",
    defaultName: "Demo Attendee",
    role: Role.ATTENDEE,
  });

  const accounts = [fullOrganizer, demoOrganizer, demoAttendee];
  const uniqueEmails = new Set(accounts.map((a) => a.email));
  if (uniqueEmails.size !== accounts.length) {
    throw new Error(
      "ORGANIZER_EMAIL, DEMO_ORGANIZER_EMAIL, and DEMO_ATTENDEE_EMAIL must all be distinct."
    );
  }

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

  // 2. Seed exactly 100 seats idempotently (never overwrite live statuses)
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

  // 3. Upsert all three accounts from environment variables
  for (const account of accounts) {
    const passwordHash = await bcrypt.hash(account.password, 12);
    await prisma.user.upsert({
      where: { email: account.email },
      update: {
        name: account.name,
        passwordHash,
        role: account.role,
      },
      create: {
        name: account.name,
        email: account.email,
        passwordHash,
        role: account.role,
      },
    });
  }

  const totalSeatsInDb = await prisma.seat.count({ where: { eventId: event.id } });

  // Never log email addresses or passwords from env
  console.log(
    `Seeded event "${event.name}" (${event.slug}) | seats created now: ${createdSeats.count} | total seats in DB: ${totalSeatsInDb} | accounts upserted: ORGANIZER, DEMO_ORGANIZER, ATTENDEE (demo).`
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
