import assert from "node:assert/strict";
import test from "node:test";
import type { Pool, PoolClient } from "pg";
import { PostgresGoogleReadinessBudget } from "../src/operations/postgres-google-readiness-budget.js";
test("lost database acquisition is bounded and a late client is destroyed", async () => {
  let acquire!: (client: PoolClient) => void; let destroyed = false;
  const pool = { connect: () => new Promise<PoolClient>(resolve => { acquire = resolve; }) } as unknown as Pool;
  const budget = new PostgresGoogleReadinessBudget(pool, 20);
  await assert.rejects(budget.begin("a".repeat(64)), /GOOGLE_READINESS_AUTHORITY_UNAVAILABLE/);
  acquire({ release(error?: boolean) { destroyed = error === true; } } as unknown as PoolClient);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(destroyed, true);
});
test("uncertain reservation commit acknowledgment destroys connection and never grants dispatch", async () => {
  let destroyed = false; let inserted = false;
  const client = {
    release(error?: boolean) { destroyed = error === true; },
    async query(sql: string) {
      if (sql.startsWith("SELECT *")) return { rows: [{ probe_id: "probe", probe_started_at: new Date(), probe_fingerprint: "a".repeat(64) }] };
      if (sql.startsWith("SELECT clock")) return { rows: [{ now: new Date() }] };
      if (sql.startsWith("SELECT count")) return { rows: [{ token: 0, voices: 0 }] };
      if (sql.startsWith("INSERT")) inserted = true;
      if (sql === "COMMIT") return new Promise(() => {});
      return { rows: [], rowCount: 1 };
    },
  } as unknown as PoolClient;
  const budget = new PostgresGoogleReadinessBudget({ connect: async () => client } as unknown as Pool, 20);
  await assert.rejects(budget.reserve("probe", "TOKEN"), /GOOGLE_READINESS_AUTHORITY_UNAVAILABLE/);
  assert.equal(inserted, true); assert.equal(destroyed, true);
});
test("lost outcome persistence is bounded and never refunds its reservation", async () => {
  let destroyed = false;
  const client = { release(error?: boolean) { destroyed = error === true; }, query: () => new Promise(() => {}) } as unknown as PoolClient;
  const budget = new PostgresGoogleReadinessBudget({ connect: async () => client } as unknown as Pool, 20);
  await assert.rejects(budget.finishAttempt("spent", "UNKNOWN", null));
  assert.equal(destroyed, true);
});
