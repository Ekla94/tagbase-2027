import crypto from "node:crypto";
import { PrismaClient, Role } from "@prisma/client";
import bcrypt from "bcryptjs";
import { normalizeEmail } from "../src/lib/validation";

const prisma = new PrismaClient();

function passwordFingerprint(passwordHash: string): string {
  return crypto
    .createHash("sha256")
    .update(passwordHash)
    .digest("hex")
    .slice(0, 16);
}

/**
 * Safely disables the temporary evaluator account after evaluation and
 * immediately invalidates all of its active JWT sessions by rotating its
 * password hash to a random 256-bit secret (matched by `pwdVer` in auth.ts).
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/disable-evaluator.ts           # dry run
 *   npx tsx --env-file=.env scripts/disable-evaluator.ts --confirm # disable
 */
async function main() {
  const confirm = process.argv.includes("--confirm");
  const rawEvalEmail = process.env.EVALUATOR_EMAIL;

  if (!rawEvalEmail || !rawEvalEmail.trim()) {
    throw new Error("Missing EVALUATOR_EMAIL in environment.");
  }

  const evalEmail = normalizeEmail(rawEvalEmail);

  // Safety gate: never touch the 3 seeded accounts
  const protectedEnvKeys = [
    "ORGANIZER_EMAIL",
    "DEMO_ORGANIZER_EMAIL",
    "DEMO_ATTENDEE_EMAIL",
  ];
  for (const key of protectedEnvKeys) {
    const val = process.env[key];
    if (val && normalizeEmail(val) === evalEmail) {
      throw new Error(
        `REFUSED: EVALUATOR_EMAIL matches protected seeded account (${key}).`
      );
    }
  }

  const user = await prisma.user.findUnique({
    where: { email: evalEmail },
    select: { id: true, email: true, role: true, passwordHash: true },
  });

  if (!user) {
    console.log("Evaluator account not found in database. Nothing to disable.");
    return;
  }

  if (user.role !== Role.ORGANIZER) {
    throw new Error(
      `REFUSED: account has unexpected role ${user.role} (expected ORGANIZER).`
    );
  }

  console.log(
    confirm
      ? "=== DISABLE EVALUATOR: --confirm (WILL ROTATE PASSWORD & END SESSIONS) ==="
      : "=== DISABLE EVALUATOR DRY RUN (no changes made; pass --confirm to execute) ==="
  );
  console.log(`Target: evaluator account (role=${user.role}, id=${user.id})`);

  if (!confirm) {
    console.log(
      "Dry run complete. Re-run with --confirm to disable the account and invalidate all active sessions."
    );
    return;
  }

  const oldFp = passwordFingerprint(user.passwordHash);
  const randomSecret = crypto.randomBytes(32).toString("base64url");
  const disabledHash = await bcrypt.hash(randomSecret, 12);

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: disabledHash },
    select: { id: true, role: true, passwordHash: true },
  });

  const newFp = passwordFingerprint(updated.passwordHash);
  if (oldFp === newFp) {
    throw new Error("Unexpected error: password fingerprint did not change.");
  }

  console.log(
    `Evaluator account disabled (id=${updated.id}, pwdVer rotated=${oldFp !== newFp}). All existing sessions are now invalid.`
  );
}

main()
  .catch((err) => {
    console.error("Failed to disable evaluator:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
