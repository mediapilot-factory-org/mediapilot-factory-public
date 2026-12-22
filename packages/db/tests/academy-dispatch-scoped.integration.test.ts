import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import test from "node:test";
import {codexCloudExecutionChallenge} from "@mediapilot/application";
import {Pool} from "pg";
import {PostgresCodexCloudDispatchRepository, type CodexCloudDispatchScope} from "../src/workflow/postgres-codex-cloud-specialist-executor.js";

const integration = process.env.MEDIAPILOT_DB_TESTS === "1" ? test : test.skip;

integration("exact TEST scope and a durable claim fence competing consumers and restart", async () => {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || !new URL(connectionString).pathname.endsWith("_test")) throw Error("Disposable PostgreSQL required");
  const schema = "dispatch_fixture_" + randomUUID().replaceAll("-", "");
  const admin = new Pool({connectionString});
  const pool = new Pool({connectionString, options: `-c search_path=${schema}`});
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    // Tables used by the claim repository only. No Academy admission, exam, worker, or provider.
    await pool.query(`
      CREATE TABLE workflow_runs (id uuid PRIMARY KEY, workspace_id uuid, mission_channel_profile_id uuid,
        correlation_id uuid, workflow_scope text, status text, current_stage text);
      CREATE TABLE step_runs (id uuid PRIMARY KEY, workflow_run_id uuid, step_key text, status text,
        lease_owner text, lease_expires_at timestamptz, version integer, input_ref jsonb);
      CREATE TABLE job_attempts (id uuid PRIMARY KEY, step_run_id uuid, status text, worker_id text);
      CREATE TABLE audit_logs (id uuid PRIMARY KEY, workspace_id uuid, actor_type text, actor_id text,
        action text, resource_type text, resource_id text, correlation_id uuid, after_summary jsonb,
        created_at timestamptz DEFAULT clock_timestamp());
    `);
    const binding = {
      missionId: randomUUID(), workspaceId: randomUUID(), channelId: randomUUID(), workflowRunId: randomUUID(),
      stepRunId: randomUUID(), attemptId: randomUUID(), claimVersion: 2, leaseOwner: "fixture-worker",
      executorId: "codex-vps:fixture-thread", roleId: "PENELOPE", mandateVersion: "1", inputVersion: "1",
    };
    const repositorySha = "a".repeat(40);
    const correlationId = randomUUID();
    const scope: CodexCloudDispatchScope = {
      dispatchId: randomUUID(), workspaceId: binding.workspaceId, workflowRunId: binding.workflowRunId,
      attemptId: binding.attemptId, executorId: binding.executorId, repositorySha,
      challengeSha256: codexCloudExecutionChallenge(binding, repositorySha),
    };
    await pool.query("INSERT INTO workflow_runs VALUES ($1,$2,$3,$4,'SPECIALIST_MISSION','RUNNING','specialist.execute')",
      [binding.workflowRunId, binding.workspaceId, binding.channelId, correlationId]);
    await pool.query(`INSERT INTO step_runs VALUES ($1,$2,'specialist.execute','RUNNING',$3,
      clock_timestamp()+interval '1 minute',$4,$5)`, [binding.stepRunId, binding.workflowRunId, binding.leaseOwner,
      binding.claimVersion, {...binding, admissionExpiresAt: new Date(Date.now() + 60_000).toISOString()}]);
    await pool.query("INSERT INTO job_attempts VALUES ($1,$2,'ACTIVE',$3)", [binding.attemptId, binding.stepRunId, binding.leaseOwner]);
    await pool.query(`INSERT INTO audit_logs (id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
      VALUES ($1,$2,'SYSTEM','scheduler','ACADEMY_M0_CODEX_DISPATCH_REQUESTED','STEP_RUN',$3,$4,$5)`, [scope.dispatchId,
      binding.workspaceId, binding.stepRunId, correlationId,
      {schemaVersion: "codex-vps.dispatch.v1", binding, challengeSha256: scope.challengeSha256, repositorySha}]);

    const newConsumer = () => new PostgresCodexCloudDispatchRepository(pool, "codex-vps");
    const consumer = newConsumer();
    assert.equal(await consumer.claimNext({...scope, workspaceId: randomUUID()}), null);
    assert.equal(await new PostgresCodexCloudDispatchRepository(pool, "codex-cloud").claimNext(scope), null);
    await assert.rejects(consumer.claimNext({...scope, attemptId: randomUUID()}), /DISPATCH_SCOPE_INVALID/u);
    const coreFence = {lockId: randomUUID(), revision: "1", expiresAt: Date.now() + 60_000};
    await assert.rejects(consumer.claimNext(scope, {...coreFence, expiresAt: Date.now() - 1}), /DISPATCH_SCOPE_INVALID/u);
    const contenders = await Promise.all(Array.from({length: 4}, () => newConsumer().claimNext(scope, coreFence)));
    const winners = contenders.filter(claim => claim !== null);
    assert.equal(winners.length, 1);
    assert.deepEqual(winners[0]?.coreFence, coreFence);
    const restarted = newConsumer();
    assert.equal(await restarted.claimNext(scope), null);
    assert.deepEqual(await restarted.findActiveClaim(scope), winners[0]);
    const claims = await pool.query("SELECT count(*)::int AS count FROM audit_logs WHERE action='ACADEMY_M0_CODEX_DISPATCH_CLAIMED'");
    assert.equal(claims.rows[0]?.count, 1);

    await pool.query("UPDATE step_runs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [binding.stepRunId]);
    assert.equal(await restarted.findActiveClaim(scope), null);
    assert.equal(await restarted.claimNext(scope), null);
  } finally {
    await pool.end();
    try { await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
    finally { await admin.end(); }
  }
});
