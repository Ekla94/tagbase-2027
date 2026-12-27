export interface DbIdentity {
  host: string;
  port: string;
  dbName: string;
}

/**
 * Extracts a normalized identity for a Postgres URL.
 * Strips Neon's "-pooler" suffix so pooled and direct endpoints of the same Neon project
 * are recognized as the SAME database.
 */
export function parseDbIdentity(rawUrl: string): DbIdentity {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase().replace("-pooler.", ".");
  const port = parsed.port || "5432";
  const dbName = parsed.pathname.replace(/^\/+/, "").toLowerCase();
  if (!host || !dbName) {
    throw new Error("Invalid PostgreSQL URL (missing host or database name).");
  }
  return { host, port, dbName };
}

export function isSameDatabase(a: DbIdentity, b: DbIdentity): boolean {
  return a.host === b.host && a.port === b.port && a.dbName === b.dbName;
}

function isPlaceholder(val: string): boolean {
  return (
    val.includes("ep-test-xxxx") ||
    val.includes("USER:PASSWORD") ||
    val.includes("replace-with")
  );
}

/**
 * Hard safety gate: refuses to run booking/seat-mutating tests unless
 * TEST_DATABASE_URL and TEST_DIRECT_URL are both set and point to a DIFFERENT
 * database than DATABASE_URL and DIRECT_URL.
 * Never logs any URL or secret.
 */
export function assertIsolatedTestDatabase(): {
  testDatabaseUrl: string;
  testDirectUrl: string;
} {
  const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() ?? "";
  const testDirectUrl = process.env.TEST_DIRECT_URL?.trim() ?? "";
  const liveDatabaseUrl = process.env.DATABASE_URL?.trim() ?? "";
  const liveDirectUrl = process.env.DIRECT_URL?.trim() ?? "";

  if (!testDatabaseUrl || isPlaceholder(testDatabaseUrl)) {
    throw new Error(
      "REFUSED: TEST_DATABASE_URL is missing or still a placeholder. Configure a separate test PostgreSQL database before running mutation/load tests."
    );
  }
  if (!testDirectUrl || isPlaceholder(testDirectUrl)) {
    throw new Error(
      "REFUSED: TEST_DIRECT_URL is missing or still a placeholder. Configure a separate test PostgreSQL direct URL before running mutation/load tests."
    );
  }

  const testPooledId = parseDbIdentity(testDatabaseUrl);
  const testDirectId = parseDbIdentity(testDirectUrl);

  const liveIds: DbIdentity[] = [];
  if (liveDatabaseUrl && !isPlaceholder(liveDatabaseUrl)) {
    liveIds.push(parseDbIdentity(liveDatabaseUrl));
  }
  if (liveDirectUrl && !isPlaceholder(liveDirectUrl)) {
    liveIds.push(parseDbIdentity(liveDirectUrl));
  }

  for (const liveId of liveIds) {
    if (
      isSameDatabase(testPooledId, liveId) ||
      isSameDatabase(testDirectId, liveId)
    ) {
      throw new Error(
        "REFUSED: TEST_DATABASE_URL / TEST_DIRECT_URL points to the SAME database as the live DATABASE_URL / DIRECT_URL. Use a separate Neon project or database for tests."
      );
    }
  }

  return { testDatabaseUrl, testDirectUrl };
}
