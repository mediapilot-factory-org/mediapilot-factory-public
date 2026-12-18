import assert from "node:assert/strict";
import test from "node:test";
import { JobIdentityV1 } from "@mediapilot/domain";

import {
  PostgresStepWorkerRepository,
  PostgresWorkflowDeadLetterRepository,
  createDatabasePool,
} from "../src/index.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
const enabled =
  process.env.MEDIAPILOT_DB_TESTS === "1" &&
  process.env.MEDIAPILOT_DB_SEED === "1";

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const requiredDatabaseUrl: string = databaseUrl;
const databaseName = new URL(requiredDatabaseUrl).pathname.slice(1);

if (!enabled || !databaseName.endsWith("_test")) {
  throw new Error(
    "Workflow DLQ integration tests require disposable test infrastructure.",
  );
}

const pool = createDatabasePool({
  connectionString: requiredDatabaseUrl,
  maxConnections: 5,
});

const productionRunId =
  "83000000-0000-4000-8000-000000000001";
const workflowRunId =
  "83000000-0000-4000-8000-000000000002";
const stepRunId =
  "83000000-0000-4000-8000-000000000003";
const jobAttemptId =
  "83000000-0000-4000-8000-000000000004";
const correlationId =
  "83000000-0000-4000-8000-000000000005";

function manualAttemptJobId(): string {
  return JobIdentityV1.derive({
    queueName: "render",
    jobType: "render.video",
    stepRunId,
    idempotencyKey: `workflow:${workflowRunId}:step:render.video`,
    attemptNumber: 4,
  });
}

async function resetDatabase(): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      outbox_events,
      cost_ledger_entries,
      audit_logs,
      job_attempts,
      step_runs,
      workflow_runs,
      production_runs,
      workflow_definitions,
      story_facts,
      story_sources,
      stories,
      topic_candidate_items,
      topic_candidates,
      source_items,
      source_subscriptions,
      sources,
      channel_profiles,
      workspace_memberships,
      users,
      workspaces
    CASCADE
  `);
}

async function insertFailedStep(): Promise<void> {
  await seedPilotProfile({
    connectionString: requiredDatabaseUrl,
  });

  await pool.query(
    `
      INSERT INTO production_runs (
        id, workspace_id, story_id, channel_profile_id,
        format_type, status, strategy_version_id,
        template_version_id, requested_by
      )
      VALUES ($1, $2, $3, $4, 'YOUTUBE_LONG', 'RUNNING',
        '83000000-0000-4000-8000-000000000006',
        '83000000-0000-4000-8000-000000000007', $5)
    `,
    [
      productionRunId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.story.id,
      PILOT_FIXTURES.channelProfile.id,
      PILOT_FIXTURES.owner.id,
    ],
  );

  await pool.query(
    `
      INSERT INTO workflow_runs (
        id, workspace_id, workflow_definition_id,
        production_run_id, status, current_stage,
        correlation_id, started_at
      )
      VALUES ($1, $2, $3, $4, 'RUNNING',
        'render.video', $5, now())
    `,
    [
      workflowRunId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.workflowDefinition.id,
      productionRunId,
      correlationId,
    ],
  );

  await pool.query(
    `
      UPDATE production_runs
      SET workflow_run_id = $2, updated_at = now(),
        version = version + 1
      WHERE id = $1
    `,
    [productionRunId, workflowRunId],
  );

  await pool.query(
    `
      INSERT INTO step_runs (
        id, workflow_run_id, step_key, status,
        attempt_count, max_attempts, max_manual_retries, input_ref,
        error_code, error_details, started_at,
        finished_at, version
      )
      VALUES (
        $1, $2, 'render.video', 'FAILED',
        3, 3, 1, '{"renderPlanId":"plan-1"}'::jsonb,
        'MPF-RENDER-001',
        '{"classification":"TRANSIENT","message":"Renderer unavailable.","retryable":false,"retryAt":null}'::jsonb,
        now(), now(), 4
      )
    `,
    [stepRunId, workflowRunId],
  );

  await pool.query(
    `
      INSERT INTO job_attempts (
        id, step_run_id, job_id, queue_name,
        attempt_number, worker_id, status,
        recovery_policy, job_payload,
        started_at, finished_at, error_code
      )
      VALUES ($1, $2, $3, 'render', 3,
        'worker-a', 'FAILED', 'AUTOMATIC', $4::jsonb,
        now(), now(), 'MPF-RENDER-001')
    `,
    [
      jobAttemptId,
      stepRunId,
      JobIdentityV1.derive({
        queueName: "render",
        jobType: "render.video",
        stepRunId,
        idempotencyKey: `workflow:${workflowRunId}:step:render.video`,
        attemptNumber: 3,
      }),
      {
        contractVersion: 1,
        jobType: "render.video",
        stepKey: "render.video",
        workspaceId: PILOT_FIXTURES.workspace.id,
        workflowRunId,
        stepRunId,
        resourceId: PILOT_FIXTURES.story.id,
        attemptNumber: 3,
        correlationId,
        idempotencyKey: `workflow:${workflowRunId}:step:render.video`,
        jobId: JobIdentityV1.derive({
          queueName: "render",
          jobType: "render.video",
          stepRunId,
          idempotencyKey: `workflow:${workflowRunId}:step:render.video`,
          attemptNumber: 3,
        }),
      },
    ],
  );
}

function retryInput() {
  return {
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    stepRunId,
    expectedVersion: 4,
    requestedBy: PILOT_FIXTURES.owner.id,
    correlationId,
    reason: "Corrected render input.",
  };
}

test.beforeEach(async () => {
  await resetDatabase();
  await insertFailedStep();
});

test.after(async () => {
  await resetDatabase();
  await pool.end();
});

test("the DLQ list is workspace-scoped and excludes non-operable rows", async () => {
  await pool.query(
    `
      INSERT INTO step_runs (
        id, workflow_run_id, step_key, status,
        attempt_count, max_attempts, max_manual_retries, error_code,
        error_details, started_at, finished_at
      ) VALUES
      (
        '83000000-0000-4000-8000-000000000008',
        $1, 'media.generate_voice', 'FAILED', 1, 1, 0,
        'MPF-TTS-001',
        '{"retryable":true,"retryAt":"2099-01-01T00:00:00.000Z"}'::jsonb,
        now(), now()
      ),
      (
        '83000000-0000-4000-8000-000000000009',
        $1, 'quality.run', 'BLOCKED', 0, 2, 1,
        NULL, NULL, NULL, NULL
      )
    `,
    [workflowRunId],
  );

  const repository =
    new PostgresWorkflowDeadLetterRepository(pool);
  const page = await repository.list({
    workspaceId: PILOT_FIXTURES.workspace.id,
    limit: 50,
  });
  const foreignPage = await repository.list({
    workspaceId:
      "83000000-0000-4000-8000-000000000099",
    limit: 50,
  });

  assert.deepEqual(page.items.map((item) => item.stepRunId), [
    stepRunId,
  ]);
  assert.equal(
    page.items[0]?.errorMessage,
    "The step exhausted its automatic retries.",
  );
  assert.deepEqual(foreignPage.items, []);
});

test("a targeted retry is atomic, audited and preserves prior attempts", async () => {
  const repository =
    new PostgresWorkflowDeadLetterRepository(pool);
  const result = await repository.retry(retryInput());

  assert.equal(result.outcome, "RETRIED");

  const state = await pool.query<{
    status: string;
    manual_retry_count: number;
    version: number;
    input_ref: Record<string, unknown>;
    attempt_status: string;
    audit_action: string;
    audit_reason: string;
    audit_before_summary: string;
  }>(
    `
      SELECT
        step_runs.status,
        step_runs.manual_retry_count,
        step_runs.version,
        step_runs.input_ref,
        job_attempts.status AS attempt_status,
        audit_logs.action AS audit_action,
        audit_logs.after_summary ->> 'reason' AS audit_reason,
        audit_logs.before_summary::text AS audit_before_summary
      FROM step_runs
      JOIN job_attempts ON job_attempts.id = $2
      JOIN audit_logs
        ON audit_logs.resource_id = step_runs.id::text
      WHERE step_runs.id = $1
    `,
    [stepRunId, jobAttemptId],
  );

  const row = state.rows[0];

  assert.equal(row?.status, "QUEUED");
  assert.equal(row?.manual_retry_count, 1);
  assert.equal(row?.version, 5);
  assert.deepEqual(row?.input_ref, {
    renderPlanId: "plan-1",
  });
  assert.equal(row?.attempt_status, "FAILED");
  assert.equal(row?.audit_action, "STEP_RETRY_REQUESTED");
  assert.equal(row?.audit_reason, "Corrected render input.");
  assert.equal(
    row?.audit_before_summary.includes("Renderer unavailable"),
    false,
  );
  assert.equal(
    row?.audit_before_summary.includes("TRANSIENT"),
    true,
  );
});

test("two concurrent operator retries cannot both succeed", async () => {
  const repository =
    new PostgresWorkflowDeadLetterRepository(pool);

  const results = await Promise.all([
    repository.retry(retryInput()),
    repository.retry(retryInput()),
  ]);

  assert.deepEqual(
    results.map((result) => result.outcome).sort(),
    ["RETRIED", "VERSION_CONFLICT"],
  );

  const count = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM audit_logs
      WHERE action = 'STEP_RETRY_REQUESTED'`,
  );
  assert.equal(count.rows[0]?.count, "1");
});

test("the manually granted attempt is claimable beyond max_attempts", async () => {
  const deadLetters =
    new PostgresWorkflowDeadLetterRepository(pool);
  await deadLetters.retry(retryInput());

  const worker = new PostgresStepWorkerRepository(pool);
  const claimed = await worker.claim({
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    stepRunId,
    stepKey: "render.video",
    jobId: manualAttemptJobId(),
    queueName: "render",
    attemptNumber: 4,
    workerId: "worker-b",
    leaseDurationMs: 60_000,
  });

  assert.equal(claimed.outcome, "CLAIMED");
  if (claimed.outcome !== "CLAIMED") return;

  assert.equal(claimed.stepRun.attemptCount, 4);
  assert.equal(claimed.stepRun.manualRetryCount, 1);
  assert.equal(claimed.stepRun.manualRetry, true);
});

test("an expired manual attempt is recovered without consuming another grant", async () => {
  const deadLetters =
    new PostgresWorkflowDeadLetterRepository(pool);
  await deadLetters.retry(retryInput());

  const worker = new PostgresStepWorkerRepository(pool);
  const first = await worker.claim({
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    stepRunId,
    stepKey: "render.video",
    jobId: manualAttemptJobId(),
    queueName: "render",
    attemptNumber: 4,
    workerId: "worker-b",
    leaseDurationMs: 60_000,
  });

  assert.equal(first.outcome, "CLAIMED");
  if (first.outcome !== "CLAIMED") return;

  await pool.query(
    `UPDATE step_runs
      SET lease_expires_at = now() - interval '1 second'
      WHERE id = $1`,
    [stepRunId],
  );

  const recovered = await worker.claim({
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    stepRunId,
    stepKey: "render.video",
    jobId: manualAttemptJobId(),
    queueName: "render",
    attemptNumber: 4,
    workerId: "worker-c",
    leaseDurationMs: 60_000,
  });

  assert.equal(recovered.outcome, "CLAIMED");
  if (recovered.outcome !== "CLAIMED") return;

  assert.equal(recovered.stepRun.attemptCount, 4);
  assert.equal(recovered.stepRun.manualRetryCount, 1);
  assert.equal(recovered.stepRun.manualRetry, true);
  assert.equal(recovered.stepRun.version, 7);

  assert.equal(
    await worker.complete({
      stepRunId,
      jobAttemptId: first.stepRun.jobAttemptId,
      workerId: "worker-b",
      expectedVersion: first.stepRun.version,
      outputRef: { stale: true },
    }),
    false,
  );

  const recoveredFailure = await worker.fail({
    stepRunId,
    jobAttemptId: recovered.stepRun.jobAttemptId,
    workerId: "worker-c",
    expectedVersion: recovered.stepRun.version,
    errorCode: "MPF-RENDER-003",
    errorDetails: {
      classification: "TRANSIENT",
      message: "Render retry failed.",
    },
    retryable: false,
    terminalStatus: "FAILED",
  });

  assert.deepEqual(recoveredFailure, {
    status: "FAILED",
    retryable: false,
    retryAt: null,
  });

  const attempts = await pool.query<{
    job_id: string;
    status: string;
    attempt_number: number;
  }>(
    `SELECT job_id, status, attempt_number
      FROM job_attempts
      WHERE step_run_id = $1
        AND attempt_number = 4
      ORDER BY created_at`,
    [stepRunId],
  );

  assert.equal(
    recovered.stepRun.jobAttemptId,
    first.stepRun.jobAttemptId,
  );
  assert.deepEqual(attempts.rows, [
    {
      job_id: manualAttemptJobId(),
      status: "FAILED",
      attempt_number: 4,
    },
  ]);

  const page = await deadLetters.list({
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    limit: 10,
  });

  assert.equal(page.items[0]?.lastJobAttemptStatus, "FAILED");
});

test("a non-member cannot forge the retry audit actor", async () => {
  const repository =
    new PostgresWorkflowDeadLetterRepository(pool);
  const result = await repository.retry({
    ...retryInput(),
    requestedBy:
      "83000000-0000-4000-8000-000000000098",
  });

  assert.deepEqual(result, {
    outcome: "RETRY_NOT_ALLOWED",
  });

  const state = await pool.query<{
    status: string;
    manual_retry_count: number;
    version: number;
    audit_count: number;
  }>(
    `SELECT
       step_runs.status,
       step_runs.manual_retry_count,
       step_runs.version,
       count(audit_logs.id)::integer AS audit_count
     FROM step_runs
     LEFT JOIN audit_logs
       ON audit_logs.resource_id = step_runs.id::text
     WHERE step_runs.id = $1
     GROUP BY step_runs.id`,
    [stepRunId],
  );

  assert.deepEqual(state.rows[0], {
    status: "FAILED",
    manual_retry_count: 0,
    version: 4,
    audit_count: 0,
  });
});

test("an audit failure rolls back the retry transition", async () => {
  await pool.query(`
    CREATE FUNCTION reject_step_retry_audit()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.action = 'STEP_RETRY_REQUESTED' THEN
        RAISE EXCEPTION 'audit rejected for test';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER reject_step_retry_audit_trigger
    BEFORE INSERT ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION reject_step_retry_audit();
  `);

  try {
    await assert.rejects(
      new PostgresWorkflowDeadLetterRepository(pool)
        .retry(retryInput()),
      /audit rejected for test/,
    );

    const state = await pool.query<{
      status: string;
      manual_retry_count: number;
      version: number;
    }>(
      `SELECT status, manual_retry_count, version
        FROM step_runs WHERE id = $1`,
      [stepRunId],
    );
    assert.deepEqual(state.rows[0], {
      status: "FAILED",
      manual_retry_count: 0,
      version: 4,
    });
  } finally {
    await pool.query(`
      DROP TRIGGER IF EXISTS reject_step_retry_audit_trigger
        ON audit_logs;
      DROP FUNCTION IF EXISTS reject_step_retry_audit();
    `);
  }
});
