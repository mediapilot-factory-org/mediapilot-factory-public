import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { TTSProviderRunReconciliationError } from "@mediapilot/application";
import { PostgresTTSProviderRunRepository } from "../src/tts/postgres-tts-provider-run.repository.js";
import { budgetGrant, budgetStart, budgetId } from "./helpers/production-start-budget-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1" || !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) {
  throw new Error("Production budget integration tests require explicit disposable PostgreSQL _test database.");
}
// These isolated tables exercise the actual repository's transaction and PostgreSQL lock semantics.
// The existing TTS repository integration suite separately exercises all migrated FK/financial guards.
const schema = `production_budget_${randomUUID().replaceAll("-", "")}`;
const admin = new Pool({ connectionString: databaseUrl, max: 1 });
const pool = new Pool({ connectionString: databaseUrl, max: 4, options: `-c search_path=${schema}` });
const repository = new PostgresTTSProviderRunRepository(pool);

test.before(async () => {
  await admin.query(`CREATE SCHEMA ${schema}`);
  await pool.query(`
    CREATE TABLE production_start_authorizations(kickoff_receipt_id uuid PRIMARY KEY,command_id uuid,authorized_by uuid,
      authorized_at timestamptz,authorization_hash text,evidence jsonb);
    CREATE TABLE story_approved_kickoff_receipts(id uuid PRIMARY KEY,workspace_id uuid,channel_profile_id uuid,
      story_id uuid,correlation_id uuid,story_version integer);
    CREATE TABLE production_runs(id uuid PRIMARY KEY,workspace_id uuid,kickoff_receipt_id uuid);
    CREATE TABLE cost_ledger_entries(provider_run_id uuid,workspace_id uuid,production_run_id uuid,amount_minor bigint,currency text);
    CREATE TABLE editorial_generation_claims(workspace_id uuid,story_id uuid,route text,target jsonb,reserved_minor bigint,currency text);
    CREATE TABLE provider_runs(id uuid PRIMARY KEY,workspace_id uuid,production_run_id uuid,audio_master_generation_id uuid,
      provider_type text,provider_name text,model_name text,operation text,request_fingerprint text,status text,metadata jsonb,
      started_at timestamptz,finished_at timestamptz,external_request_id text,input_characters bigint,billable_characters bigint,
      latency_ms bigint,cost_estimate_minor bigint,error_classification text,error_code text);
  `);
});
test.after(async () => {
  await pool.end();
  await admin.query(`DROP SCHEMA ${schema} CASCADE`);
  await admin.end();
});
async function reset(maximumMinor = 1, currency = "USD", authorized = true) {
  await pool.query("TRUNCATE production_start_authorizations,story_approved_kickoff_receipts,production_runs,cost_ledger_entries,editorial_generation_claims,provider_runs");
  const grant = budgetGrant(maximumMinor, currency);
  await pool.query("INSERT INTO production_runs VALUES($1,$2,$3)", [budgetId(2), budgetId(1), budgetId(7)]);
  await pool.query("INSERT INTO story_approved_kickoff_receipts VALUES($1,$2,$3,$4,$5,1)", [budgetId(7), budgetId(1), budgetId(10), budgetId(11), budgetId(3)]);
  if (authorized) await pool.query("INSERT INTO production_start_authorizations VALUES($1,$2,$3,$4,$5,$6::jsonb)", [grant.kickoff_receipt_id, grant.command_id, grant.authorized_by, grant.authorized_at, grant.authorization_hash, JSON.stringify(grant.evidence)]);
}
const count = async () => Number((await pool.query("SELECT count(*) AS count FROM provider_runs")).rows[0].count);

test("grant row lock allows only one concurrent attempt when two reservations exceed the cap", async () => {
  await reset();
  const outcomes = await Promise.allSettled([repository.start(budgetStart(20)), repository.start(budgetStart(21))]);
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(outcomes.filter(result => result.status === "rejected").length, 1);
  assert.equal(await count(), 1);
});
test("concurrent identical provider starts reuse one reservation and one durable run", async () => {
  await reset();
  await Promise.all([repository.start(budgetStart()), repository.start(budgetStart())]);
  assert.equal(await count(), 1);
});
test("currency mismatch rejects TTS before any dispatch evidence is inserted", async () => {
  await reset(50, "EUR");
  await assert.rejects(repository.start(budgetStart()), TTSProviderRunReconciliationError);
  assert.equal(await count(), 0);
});
test("unresolved and failed attempts retain their reservation for a later retry", async () => {
  await reset();
  await repository.start(budgetStart(20));
  await pool.query("UPDATE provider_runs SET status='UNKNOWN' WHERE id=$1", [budgetId(20)]);
  await assert.rejects(repository.start(budgetStart(21)), TTSProviderRunReconciliationError);
  assert.equal(await count(), 1);
});
test("legacy production without a grant remains replayable", async () => {
  await reset(1, "EUR", false);
  await Promise.all([repository.start(budgetStart(20)), repository.start(budgetStart(21))]);
  assert.equal(await count(), 2);
});
