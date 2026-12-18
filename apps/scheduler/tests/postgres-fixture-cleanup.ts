import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { createDatabasePool } from "@mediapilot/db";

type TestAdmin = Pick<ReturnType<typeof createDatabasePool>, "query">;

/** Pool.end drains its client list before server-side disconnect is observable. */
export async function waitForPostgresFixtureDisconnect(
  admin: TestAdmin,
  databaseName: string,
  timeoutMs = 3_000,
): Promise<void> {
  assert.ok(databaseName.endsWith("_test"));
  assert.ok(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 10_000);
  const deadline = performance.now() + timeoutMs;
  let count: string | undefined;
  do {
    const remaining = await admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM pg_stat_activity WHERE datname = $1",
      [databaseName],
    );
    count = remaining.rows[0]?.count;
    if (count === "0") return;
    if (performance.now() >= deadline) break;
    await delay(25);
  } while (true);
  assert.equal(count, "0",
    "H-02 fixture cleanup must release every PostgreSQL connection before DROP DATABASE");
}
