import assert from "node:assert/strict";
import test from "node:test";

import { JobIdentityV1 } from "@mediapilot/domain";

import {
  PostgresStepJobRecoveryRepository,
  PostgresStepWorkerRepository,
  createDatabasePool,
} from "../src/index.js";
import {
  PILOT_FIXTURES,
} from "../src/seed/pilot-fixtures.js";
import {
  seedPilotProfile,
} from "../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
const destructiveTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";
const seedTestsEnabled =
  process.env.MEDIAPILOT_DB_SEED === "1";

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const requiredDatabaseUrl: string = databaseUrl;

const databaseName =
  new URL(requiredDatabaseUrl).pathname.slice(1);

if (
  !destructiveTestsEnabled ||
  !seedTestsEnabled ||
  !databaseName.endsWith("_test")
) {
  throw new Error(
    "Step job recovery integration tests require " +
      "MEDIAPILOT_DB_TESTS=1, " +
      "MEDIAPILOT_DB_SEED=1 and a database " +
      "name ending with _test",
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
const resourceId =
  "83000000-0000-4000-8000-000000000004";
const correlationId =
  "83000000-0000-4000-8000-000000000005";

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

async function insertQueuedStep(): Promise<void> {
  await seedPilotProfile({
    connectionString: requiredDatabaseUrl,
  });

  await pool.query(
    `
      INSERT INTO production_runs (
        id,
        workspace_id,
        story_id,
        channel_profile_id,
        format_type,
        status,
        strategy_version_id,
        template_version_id,
        requested_by
      )
      VALUES (
        $1,
        $2,
        $3,
        $4,
        'YOUTUBE_LONG',
        'RUNNING',
        '83000000-0000-4000-8000-000000000006',
        '83000000-0000-4000-8000-000000000007',
        $5
      )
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
        id,
        workspace_id,
        workflow_definition_id,
        production_run_id,
        status,
        current_stage,
        correlation_id,
        started_at
      )
      VALUES (
        $1,
        $2,
        $3,
        $4,
        'RUNNING',
        'editorial.generate_script',
        $5,
        now()
      )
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
      SET
        workflow_run_id = $2,
        updated_at = now(),
        version = version + 1
      WHERE id = $1
    `,
    [productionRunId, workflowRunId],
  );

  await pool.query(
    `
      INSERT INTO step_runs (
        id,
        workflow_run_id,
        step_key,
        status,
        max_attempts,
        input_ref
      )
      VALUES (
        $1,
        $2,
        'editorial.generate_script',
        'QUEUED',
        3,
        jsonb_build_object(
          'storyId',
          $3::text
        )
      )
    `,
    [
      stepRunId,
      workflowRunId,
      resourceId,
    ],
  );
}

function createJobPayload():
Readonly<Record<string, unknown>> {
  const queueName = "editorial";
  const jobType = "editorial.generate_script";
  const attemptNumber = 1;
  const idempotencyKey = `step:${stepRunId}`;

  const jobId = JobIdentityV1.derive({
    queueName,
    jobType,
    stepRunId,
    idempotencyKey,
    attemptNumber,
  });

  return {
    contractVersion: 1,
    jobType,
    stepKey: jobType,
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    stepRunId,
    resourceId,
    attemptNumber,
    correlationId,
    idempotencyKey,
    jobId,
  };
}

test.beforeEach(async () => {
  await resetDatabase();
  await insertQueuedStep();
});

test.after(async () => {
  await resetDatabase();
  await pool.end();
});

test(
  "a queued StepJob is persisted idempotently before publication",
  async () => {
    const repository =
      new PostgresStepJobRecoveryRepository(pool);

    const jobPayload = createJobPayload();

    const jobId = jobPayload.jobId;

    if (typeof jobId !== "string") {
      throw new Error("Test jobId is invalid");
    }

    const input = {
      stepRunId,
      jobId,
      queueName: "editorial",
      attemptNumber: 1,
      jobPayload,
    };

    const first =
      await repository.persistQueued(input);

    const second =
      await repository.persistQueued(input);

    assert.equal(first.created, true);
    assert.equal(first.status, "QUEUED");

    assert.equal(second.created, false);
    assert.equal(second.status, "QUEUED");

    assert.equal(
      second.jobAttemptId,
      first.jobAttemptId,
    );

    const stored = await pool.query<{
      status: string;
      worker_id: string | null;
      started_at: Date | null;
      job_payload: Record<string, unknown>;
    }>(
      `
        SELECT
          status,
          worker_id,
          started_at,
          job_payload
        FROM job_attempts
        WHERE id = $1
      `,
      [first.jobAttemptId],
    );

    assert.deepEqual(stored.rows[0], {
      status: "QUEUED",
      worker_id: null,
      started_at: null,
      job_payload: jobPayload,
    });
  },
);

test(
  "a deterministic job id rejects a conflicting immutable payload",
  async () => {
    const repository =
      new PostgresStepJobRecoveryRepository(pool);

    const jobPayload = createJobPayload();

    const jobId = jobPayload.jobId;

    if (typeof jobId !== "string") {
      throw new Error("Test jobId is invalid");
    }

    await repository.persistQueued({
      stepRunId,
      jobId,
      queueName: "editorial",
      attemptNumber: 1,
      jobPayload,
    });

    await assert.rejects(
      repository.persistQueued({
        stepRunId,
        jobId,
        queueName: "editorial",
        attemptNumber: 1,
        jobPayload: {
          ...jobPayload,
          resourceId:
            "83000000-0000-4000-8000-000000000099",
        },
      }),
      /conflicts with an existing immutable identity or payload/,
    );

    const count = await pool.query<{
      count: string;
    }>(
      `
        SELECT count(*)::text AS count
        FROM job_attempts
        WHERE job_id = $1
      `,
      [jobId],
    );

    assert.equal(count.rows[0]?.count, "1");
  },
);
test(
  "a persisted queued JobAttempt is activated by the worker",
  async () => {
    const recoveryRepository =
      new PostgresStepJobRecoveryRepository(pool);

    const workerRepository =
      new PostgresStepWorkerRepository(pool);

    const jobPayload = createJobPayload();
    const jobId = jobPayload.jobId;

    if (typeof jobId !== "string") {
      throw new Error("Test jobId is invalid");
    }

    const persisted =
      await recoveryRepository.persistQueued({
        stepRunId,
        jobId,
        queueName: "editorial",
        attemptNumber: 1,
        jobPayload,
      });

    const claimed = await workerRepository.claim({
      workspaceId: PILOT_FIXTURES.workspace.id,
      workflowRunId,
      stepRunId,
      stepKey: "editorial.generate_script",
      jobId,
      queueName: "editorial",
      attemptNumber: 1,
      workerId: "worker-recovery",
      leaseDurationMs: 60_000,
    });

    assert.equal(claimed.outcome, "CLAIMED");

    if (claimed.outcome !== "CLAIMED") {
      return;
    }

    assert.equal(
      claimed.stepRun.jobAttemptId,
      persisted.jobAttemptId,
    );

    const attempts = await pool.query<{
      id: string;
      status: string;
      worker_id: string | null;
      started_at: Date | null;
      job_payload: Record<string, unknown> | null;
    }>(
      `
        SELECT
          id,
          status,
          worker_id,
          started_at,
          job_payload
        FROM job_attempts
        WHERE step_run_id = $1
        ORDER BY created_at, id
      `,
      [stepRunId],
    );

    assert.equal(attempts.rowCount, 1);

    const attempt = attempts.rows[0];

    assert.ok(attempt);
    assert.equal(attempt.id, persisted.jobAttemptId);
    assert.equal(attempt.status, "ACTIVE");
    assert.equal(
      attempt.worker_id,
      "worker-recovery",
    );
    assert.ok(attempt.started_at instanceof Date);
    assert.deepEqual(
      attempt.job_payload,
      jobPayload,
    );
  },
);

test(
  "queued and expired active attempts are reconstructible",
  async () => {
    const recoveryRepository =
      new PostgresStepJobRecoveryRepository(pool);

    const workerRepository =
      new PostgresStepWorkerRepository(pool);

    const jobPayload = createJobPayload();
    const jobId = jobPayload.jobId;

    if (typeof jobId !== "string") {
      throw new Error("Test jobId is invalid");
    }

    const persisted =
      await recoveryRepository.persistQueued({
        stepRunId,
        jobId,
        queueName: "editorial",
        attemptNumber: 1,
        jobPayload,
      });

    const queued =
      await recoveryRepository.listReconstructible({
        batchSize: 10,
        now: new Date(),
      });

    assert.deepEqual(queued, [
      {
        jobAttemptId: persisted.jobAttemptId,
        jobId,
        queueName: "editorial",
        jobPayload,
        reason: "QUEUED_ATTEMPT",
      },
    ]);

    const claimed = await workerRepository.claim({
      workspaceId: PILOT_FIXTURES.workspace.id,
      workflowRunId,
      stepRunId,
      stepKey: "editorial.generate_script",
      jobId,
      queueName: "editorial",
      attemptNumber: 1,
      workerId: "worker-reconstruction",
      leaseDurationMs: 60_000,
    });

    assert.equal(claimed.outcome, "CLAIMED");

    const activeLease =
      await recoveryRepository.listReconstructible({
        batchSize: 10,
        now: new Date(),
      });

    assert.deepEqual(activeLease, []);

    await pool.query(
      `
        UPDATE step_runs
        SET lease_expires_at =
          now() - interval '1 second'
        WHERE id = $1
      `,
      [stepRunId],
    );

    const expired =
      await recoveryRepository.listReconstructible({
        batchSize: 10,
        now: new Date(),
      });

    assert.deepEqual(expired, [
      {
        jobAttemptId: persisted.jobAttemptId,
        jobId,
        queueName: "editorial",
        jobPayload,
        reason: "EXPIRED_ACTIVE_ATTEMPT",
      },
    ]);
  },
);

test(
  "reconstructible selection respects its batch size",
  async () => {
    const recoveryRepository =
      new PostgresStepJobRecoveryRepository(pool);

    const jobPayload = createJobPayload();
    const jobId = jobPayload.jobId;

    if (typeof jobId !== "string") {
      throw new Error("Test jobId is invalid");
    }

    await recoveryRepository.persistQueued({
      stepRunId,
      jobId,
      queueName: "editorial",
      attemptNumber: 1,
      jobPayload,
    });

    const selected =
      await recoveryRepository.listReconstructible({
        batchSize: 1,
        now: new Date(),
      });

    assert.equal(selected.length, 1);
  },
);
test(
  "a due retry prepares exactly one deterministic queued attempt",
  async () => {
    const recoveryRepository =
      new PostgresStepJobRecoveryRepository(pool);

    const workerRepository =
      new PostgresStepWorkerRepository(pool);

    const firstPayload =
      createJobPayload();

    const firstJobId =
      firstPayload.jobId;

    if (typeof firstJobId !== "string") {
      throw new Error(
        "First test jobId is invalid",
      );
    }

    const firstPersisted =
      await recoveryRepository.persistQueued({
        stepRunId,
        jobId: firstJobId,
        queueName: "editorial",
        attemptNumber: 1,
        jobPayload: firstPayload,
      });

    const firstClaim =
      await workerRepository.claim({
        workspaceId:
          PILOT_FIXTURES.workspace.id,
        workflowRunId,
        stepRunId,
        stepKey:
          "editorial.generate_script",
        jobId: firstJobId,
        queueName: "editorial",
        attemptNumber: 1,
        workerId: "worker-retry-first",
        leaseDurationMs: 60_000,
      });

    assert.equal(
      firstClaim.outcome,
      "CLAIMED",
    );

    if (
      firstClaim.outcome !== "CLAIMED"
    ) {
      return;
    }

    assert.equal(
      firstClaim.stepRun.jobAttemptId,
      firstPersisted.jobAttemptId,
    );

    const failed =
      await workerRepository.fail({
        stepRunId,
        jobAttemptId:
          firstClaim.stepRun.jobAttemptId,
        workerId: "worker-retry-first",
        expectedVersion:
          firstClaim.stepRun.version,
        errorCode: "MPF-TTS-001",
        errorDetails: {
          classification: "TRANSIENT",
          message:
            "Temporary provider failure.",
        },
        retryable: true,
        terminalStatus: "FAILED",
        retryDelayMs: 60_000,
      });

    assert.ok(failed);
    assert.equal(
      failed.retryable,
      true,
    );
    assert.ok(failed.retryAt);

    const futureSelection =
      await recoveryRepository.listReconstructible({
        batchSize: 10,
        now: new Date(),
      });

    assert.deepEqual(
      futureSelection,
      [],
    );

    await pool.query(
      `
        UPDATE step_runs
        SET error_details = jsonb_set(
          error_details,
          '{retryAt}',
          to_jsonb(
            (
              now() - interval '1 second'
            )::text
          )
        )
        WHERE id = $1
      `,
      [stepRunId],
    );

    const secondJobId =
      JobIdentityV1.derive({
        queueName: "editorial",
        jobType:
          "editorial.generate_script",
        stepRunId,
        idempotencyKey:
          `step:${stepRunId}`,
        attemptNumber: 2,
      });

    assert.notEqual(
      secondJobId,
      firstJobId,
    );

    const expectedSecondPayload = {
      ...firstPayload,
      attemptNumber: 2,
      jobId: secondJobId,
    };

    const firstRecovery =
      await recoveryRepository.listReconstructible({
        batchSize: 10,
        now: new Date(),
      });

    assert.equal(
      firstRecovery.length,
      1,
    );

    const retry =
      firstRecovery[0];

    assert.ok(retry);

    assert.deepEqual(
      retry,
      {
        jobAttemptId:
          retry.jobAttemptId,
        jobId: secondJobId,
        queueName: "editorial",
        jobPayload:
          expectedSecondPayload,
        reason: "DUE_RETRY",
      },
    );

    const secondRecovery =
      await recoveryRepository.listReconstructible({
        batchSize: 10,
        now: new Date(),
      });

    assert.deepEqual(
      secondRecovery,
      firstRecovery,
    );

    const attempts =
      await pool.query<{
        id: string;
        job_id: string;
        attempt_number: number;
        status: string;
        worker_id: string | null;
        job_payload:
          Record<string, unknown> | null;
      }>(
        `
          SELECT
            id,
            job_id,
            attempt_number,
            status,
            worker_id,
            job_payload
          FROM job_attempts
          WHERE step_run_id = $1
          ORDER BY attempt_number
        `,
        [stepRunId],
      );

    assert.equal(
      attempts.rowCount,
      2,
    );

    assert.equal(
      attempts.rows[0]?.status,
      "FAILED",
    );

    assert.deepEqual(
      attempts.rows[1],
      {
        id: retry.jobAttemptId,
        job_id: secondJobId,
        attempt_number: 2,
        status: "QUEUED",
        worker_id: null,
        job_payload:
          expectedSecondPayload,
      },
    );

    const stepBeforeClaim =
      await pool.query<{
        status: string;
        attempt_count: number;
      }>(
        `
          SELECT
            status,
            attempt_count
          FROM step_runs
          WHERE id = $1
        `,
        [stepRunId],
      );

    assert.deepEqual(
      stepBeforeClaim.rows[0],
      {
        status: "FAILED",
        attempt_count: 1,
      },
    );

    const secondClaim =
      await workerRepository.claim({
        workspaceId:
          PILOT_FIXTURES.workspace.id,
        workflowRunId,
        stepRunId,
        stepKey:
          "editorial.generate_script",
        jobId: secondJobId,
        queueName: "editorial",
        attemptNumber: 2,
        workerId: "worker-retry-second",
        leaseDurationMs: 60_000,
      });

    assert.equal(
      secondClaim.outcome,
      "CLAIMED",
    );

    if (
      secondClaim.outcome !== "CLAIMED"
    ) {
      return;
    }

    assert.equal(
      secondClaim.stepRun.jobAttemptId,
      retry.jobAttemptId,
    );

    assert.equal(
      secondClaim.stepRun.attemptCount,
      2,
    );

    const activatedRetry =
      await pool.query<{
        status: string;
        worker_id: string | null;
      }>(
        `
          SELECT
            status,
            worker_id
          FROM job_attempts
          WHERE id = $1
        `,
        [retry.jobAttemptId],
      );

    assert.deepEqual(
      activatedRetry.rows[0],
      {
        status: "ACTIVE",
        worker_id:
          "worker-retry-second",
      },
    );
  },
);
test(
  "an uncertain external attempt waits for reconciliation",
  async () => {
    const recoveryRepository =
      new PostgresStepJobRecoveryRepository(pool);

    const workerRepository =
      new PostgresStepWorkerRepository(pool);

    const payload =
      createJobPayload();

    const jobId =
      payload.jobId;

    if (typeof jobId !== "string") {
      throw new Error(
        "External test jobId is invalid",
      );
    }

    const persisted =
      await recoveryRepository.persistQueued({
        stepRunId,
        jobId,
        queueName: "editorial",
        attemptNumber: 1,
        jobPayload: payload,
        recoveryPolicy:
          "RECONCILE_BEFORE_REPLAY",
      });

    const claim =
      await workerRepository.claim({
        workspaceId:
          PILOT_FIXTURES.workspace.id,
        workflowRunId,
        stepRunId,
        stepKey:
          "editorial.generate_script",
        jobId,
        queueName: "editorial",
        attemptNumber: 1,
        workerId:
          "worker-external-operation",
        leaseDurationMs: 60_000,
      });

    assert.equal(
      claim.outcome,
      "CLAIMED",
    );

    if (claim.outcome !== "CLAIMED") {
      return;
    }

    assert.equal(
      claim.stepRun.jobAttemptId,
      persisted.jobAttemptId,
    );

    await pool.query(
      `
        UPDATE step_runs
        SET lease_expires_at =
          now() - interval '1 second'
        WHERE id = $1
      `,
      [stepRunId],
    );

    const blocked =
      await recoveryRepository.listReconstructible({
        batchSize: 10,
        now: new Date(),
      });

    assert.deepEqual(
      blocked,
      [],
    );

    const policyBeforeAuthorization =
      await pool.query<{
        recovery_policy: string;
        replay_authorized_at: Date | null;
      }>(
        `
          SELECT
            recovery_policy,
            replay_authorized_at
          FROM job_attempts
          WHERE id = $1
        `,
        [persisted.jobAttemptId],
      );

    assert.deepEqual(
      policyBeforeAuthorization.rows[0],
      {
        recovery_policy:
          "RECONCILE_BEFORE_REPLAY",
        replay_authorized_at: null,
      },
    );

    await pool.query(
      `
        UPDATE job_attempts
        SET
          replay_authorized_at = now(),
          reconciliation_evidence = jsonb_build_object(
            'schemaVersion', 'step-reconciliation-evidence.v1',
            'evidenceHash', repeat('0', 64)
          ),
          reconciled_by = $2,
          reconciled_at = now()
        WHERE id = $1
      `,
      [persisted.jobAttemptId, PILOT_FIXTURES.owner.id],
    );

    const authorized =
      await recoveryRepository.listReconstructible({
        batchSize: 10,
        now: new Date(),
      });

    assert.equal(
      authorized.length,
      1,
    );

    assert.deepEqual(
      authorized[0],
      {
        jobAttemptId:
          persisted.jobAttemptId,
        jobId,
        queueName: "editorial",
        jobPayload: payload,
        reason:
          "EXPIRED_ACTIVE_ATTEMPT",
      },
    );

    await assert.rejects(
      pool.query(
        `
          UPDATE job_attempts
          SET recovery_policy = 'AUTOMATIC'
          WHERE id = $1
        `,
        [persisted.jobAttemptId],
      ),
      /identity, payload, and recovery policy cannot be changed/,
    );
  },
);
