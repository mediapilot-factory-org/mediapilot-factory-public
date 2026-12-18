import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Pool, Client } from "pg";
import { PostgresGoogleReadinessBudget } from "../src/operations/postgres-google-readiness-budget.js";

const enabled = process.env.MEDIAPILOT_DB_TESTS === "1";
const url = process.env.DATABASE_URL;
if (enabled && (!url || !new URL(url).pathname.endsWith("_test"))) throw Error("Disposable _test database required");
const dedicatedName = "google_readiness_" + process.pid + "_test";
const dedicatedUrl = url ? new URL(url) : null;
if (dedicatedUrl) dedicatedUrl.pathname = "/" + dedicatedName;
const pool = enabled ? new Pool({ connectionString: dedicatedUrl!.toString(), max: 12 }) : null;
let created = false;
async function admin(sql: string) {
  const adminUrl = new URL(url!); adminUrl.pathname = "/postgres";
  const client = new Client({ connectionString: adminUrl.toString() });
  try { await client.connect(); await client.query(sql); } finally { await client.end(); }
}
const fingerprint = "a".repeat(64), changed = "b".repeat(64);
const up = await readFile(new URL("../migrations/0051_google_readiness_budget.up.sql", import.meta.url), "utf8");
const down = await readFile(new URL("../migrations/0051_google_readiness_budget.down.sql", import.meta.url), "utf8");
test.before(async () => { if (pool) { await admin('CREATE DATABASE "' + dedicatedName + '"'); created = true; await pool.query(up); } });
test.after(async () => { if (pool) { await pool.end(); if (created) await admin('DROP DATABASE "' + dedicatedName + '"'); } });
const store = () => new PostgresGoogleReadinessBudget(pool!);
async function reset() {
  await pool!.query("TRUNCATE google_readiness_attempts; UPDATE google_readiness_state SET probe_id=NULL,probe_started_at=NULL,probe_fingerprint=NULL,next_probe_after=NULL,last_success_at=NULL,success_fingerprint=NULL");
}
async function begin() {
  const result = await store().begin(fingerprint);
  assert.equal(result.kind, "PROBE");
  if (result.kind !== "PROBE") throw Error("probe missing");
  return result.probeId;
}
test("0051 empty down/up preserves unrelated rows and refuses rollback after a spent attempt", { skip: !enabled }, async () => {
  await pool!.query("CREATE TABLE readiness_preserved(v text); INSERT INTO readiness_preserved VALUES('history')");
  await pool!.query(down); await pool!.query(up);
  assert.equal((await pool!.query("SELECT * FROM readiness_preserved")).rows[0].v, "history");
  const id = await begin(); await store().reserve(id, "TOKEN");
  await assert.rejects(pool!.query(down), /preserve/i);
  assert.equal((await pool!.query("SELECT count(*)::int AS n FROM google_readiness_attempts")).rows[0].n, 1);
  await reset();
});
test("multiple instances share one probe, crash embargo and stale fencing", { skip: !enabled }, async () => {
  await reset();
  const results = await Promise.all(Array.from({ length: 20 }, () => store().begin(fingerprint)));
  assert.equal(results.filter(x => x.kind === "PROBE").length, 1);
  const first = results.find(x => x.kind === "PROBE")!;
  if (first.kind !== "PROBE") throw Error("probe missing");
  await store().reserve(first.probeId, "TOKEN");
  assert.equal((await store().begin(changed)).kind, "BLOCKED");
  await pool!.query("UPDATE google_readiness_state SET next_probe_after=clock_timestamp()-interval '1 second',probe_started_at=clock_timestamp()-interval '32 minutes'");
  const second = await begin();
  await assert.rejects(store().reserve(first.probeId, "VOICES"));
  await assert.rejects(store().complete(first.probeId, true));
  await store().complete(second, false);
  assert.equal((await pool!.query("SELECT count(*)::int AS n FROM google_readiness_attempts")).rows[0].n, 1);
});
test("exact TOKEN and VOICES ceilings are atomic across instances; saturation overrides cached success", { skip: !enabled }, async () => {
  for (const [operation, limit] of [["TOKEN", 12], ["VOICES", 24]] as const) {
    await reset(); const probe = await begin();
    const results = await Promise.allSettled(Array.from({ length: limit + 10 }, () => store().reserve(probe, operation)));
    assert.equal(results.filter(x => x.status === "fulfilled").length, limit);
    assert.equal((await pool!.query("SELECT count(*)::int AS n FROM google_readiness_attempts")).rows[0].n, limit);
    await assert.rejects(store().complete(probe, true));
    await pool!.query("UPDATE google_readiness_state SET last_success_at=clock_timestamp(),success_fingerprint=$1", [fingerprint]);
    const result = await store().begin(fingerprint);
    assert.deepEqual(result, { kind: "BLOCKED", reason: "GOOGLE_READINESS_BUDGET_EXHAUSTED" });
  }
});
test("cache persists across repository restart, is bound to authority, and expires after two hours", { skip: !enabled }, async () => {
  await reset(); const probe = await begin();
  const attempt = await store().reserve(probe, "TOKEN"); await store().finishAttempt(attempt, "HTTP_RESPONSE", 200);
  await store().complete(probe, true);
  assert.equal((await store().begin(fingerprint)).kind, "CACHED");
  const rotated = await store().begin(changed); assert.equal(rotated.kind, "PROBE");
  if (rotated.kind !== "PROBE") throw Error("probe missing");
  await store().complete(rotated.probeId, true);
  await pool!.query("UPDATE google_readiness_state SET last_success_at=clock_timestamp()-interval '2 hours 1 second'");
  assert.equal((await store().begin(changed)).kind, "PROBE");
  assert.equal((await pool!.query("SELECT count(*)::int AS n FROM google_readiness_attempts")).rows[0].n, 1);
});
test("failure cooldown lasts thirty minutes from completion; unknown and unfinished attempts still consume rolling24h", { skip: !enabled }, async () => {
  await reset(); const probe = await begin();
  const attempt = await store().reserve(probe, "TOKEN"); await store().finishAttempt(attempt, "UNKNOWN", null);
  await pool!.query("UPDATE google_readiness_state SET probe_started_at=clock_timestamp()-interval '30 seconds'");
  await store().complete(probe, false);
  const delay = (await pool!.query("SELECT extract(epoch FROM next_probe_after-clock_timestamp()) AS seconds FROM google_readiness_state")).rows[0].seconds;
  assert.ok(Number(delay) > 1790);
  assert.equal((await store().begin(fingerprint)).kind, "BLOCKED");
  await pool!.query("UPDATE google_readiness_state SET next_probe_after=clock_timestamp()-interval '1 second'");
  await pool!.query("INSERT INTO google_readiness_attempts(id,probe_id,operation,reserved_at) SELECT gen_random_uuid(),gen_random_uuid(),'TOKEN',clock_timestamp()-interval '23 hours 59 minutes' FROM generate_series(1,11)");
  assert.equal((await store().begin(fingerprint)).kind, "BLOCKED");
  await pool!.query("UPDATE google_readiness_attempts SET reserved_at=clock_timestamp()-interval '24 hours 1 second'");
  assert.equal((await store().begin(fingerprint)).kind, "PROBE");
});

test("rollback preserves a cooldown even before the first HTTP; missing authority fails closed", { skip: !enabled }, async () => {
  await reset(); const probe = await begin(); await store().complete(probe, false);
  await assert.rejects(pool!.query(down), /preserve/i);
  await pool!.query("DELETE FROM google_readiness_state");
  await assert.rejects(store().begin(fingerprint), /GOOGLE_READINESS_AUTHORITY_UNAVAILABLE/);
  await pool!.query("INSERT INTO google_readiness_state(singleton) VALUES(true)");
});

test("expired current probes persist failure cooldown and cannot publish stale success", { skip: !enabled }, async () => {
  for (const success of [false, true]) {
    await reset(); const probe = await begin();
    await pool!.query("UPDATE google_readiness_state SET probe_started_at=clock_timestamp()-interval '65 seconds'");
    if (success) await assert.rejects(store().complete(probe, true));
    else await store().complete(probe, false);
    const row = (await pool!.query("SELECT last_success_at,extract(epoch FROM next_probe_after-clock_timestamp()) AS seconds FROM google_readiness_state")).rows[0];
    assert.equal(row.last_success_at, null); assert.ok(Number(row.seconds) > 1790);
  }
});

test("rollback waits for a concurrent reservation and cannot erase its committed history", { skip: !enabled }, async () => {
  await reset(); const writer = await pool!.connect();
  try {
    await writer.query("BEGIN"); await writer.query("SELECT * FROM google_readiness_state FOR UPDATE");
    const rollback = pool!.query(down);
    const rejected = assert.rejects(rollback, /preserve/i);
    await writer.query("INSERT INTO google_readiness_attempts(id,probe_id,operation,reserved_at) VALUES(gen_random_uuid(),gen_random_uuid(),'TOKEN',clock_timestamp())");
    await writer.query("COMMIT"); await rejected;
    assert.equal((await pool!.query("SELECT count(*)::int AS n FROM google_readiness_attempts")).rows[0].n, 1);
  } finally { await writer.query("ROLLBACK"); writer.release(); }
});
