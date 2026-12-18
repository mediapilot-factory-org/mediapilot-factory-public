import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createDatabasePool } from "@mediapilot/db";
import { waitForPostgresFixtureDisconnect } from "./postgres-fixture-cleanup.js";

const enabled = process.env.MEDIAPILOT_DB_TESTS === "1";
const integration = enabled ? test : test.skip;
async function fixture() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(url.pathname.includes("test"));
  assert.notEqual(process.env.NODE_ENV, "production");
  const name = `cleanup_${randomUUID().replaceAll("-", "")}_test`;
  const adminUrl = new URL(url); adminUrl.pathname = "/postgres";
  const admin = createDatabasePool({ connectionString: adminUrl.toString(), maxConnections: 1 });
  await admin.query(`CREATE DATABASE "${name}"`);
  url.pathname = `/${name}`;
  const pool = createDatabasePool({ connectionString: url.toString(), maxConnections: 1 });
  await pool.query("SELECT 1");
  return { admin, pool, name, async drop() {
    try { await admin.query(`DROP DATABASE "${name}"`); } finally { await admin.end(); }
  } };
}

integration("fixture teardown waits for real PostgreSQL disconnect propagation", async () => {
  const f = await fixture();
  // Keep a real backend visible briefly, modelling server-side close propagation.
  const closing = delay(75).then(() => f.pool.end());
  try {
    await waitForPostgresFixtureDisconnect(f.admin, f.name, 2_000);
    const count = await f.admin.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM pg_stat_activity WHERE datname=$1", [f.name]);
    assert.equal(count.rows[0]?.count, "0");
  } finally { await closing; await f.drop(); }
});

integration("fixture teardown still rejects a real connection leak without terminating it", async () => {
  const f = await fixture();
  try {
    await assert.rejects(waitForPostgresFixtureDisconnect(f.admin, f.name, 100),
      /must release every PostgreSQL connection/u);
    assert.equal((await f.pool.query<{ value: number }>("SELECT 1::int AS value")).rows[0]?.value, 1);
  } finally { await f.pool.end(); await f.drop(); }
});

integration("forced fixture DROP causes the observed 57P01 on an idle pool backend", async () => {
  const f = await fixture();
  let dropped = false;
  const terminated = new Promise<Error & { code?: string }>((resolve) => {
    f.pool.once("error", resolve);
  });
  try {
    // Characterize the old 019B1 teardown against one exact private test DB.
    // The safe teardown must wait instead of terminating this backend.
    await f.admin.query(`DROP DATABASE "${f.name}" WITH (FORCE)`);
    dropped = true;
    const error = await Promise.race([
      terminated,
      delay(2_000).then(() => { throw new Error("Expected the forced-drop backend termination"); }),
    ]);
    assert.equal(error.code, "57P01");
    assert.match(error.message, /terminating connection due to administrator command/u);
  } finally {
    await f.pool.end();
    if (!dropped) {
      await waitForPostgresFixtureDisconnect(f.admin, f.name, 2_000);
      await f.drop();
    } else {
      await f.admin.end();
    }
  }
});
