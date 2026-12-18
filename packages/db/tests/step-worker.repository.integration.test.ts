import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { AttestedSpecialistStepHandler, ExecuteStepJob, type SpecialistStepBinding, type SpecialistStepAuthority, type SpecialistExecutionReceipt } from "@mediapilot/application";
import { PostgresSpecialistStepAuthority } from "../src/workflow/postgres-specialist-step-authority.js";
import { JobIdentityV1 } from "@mediapilot/domain";

import {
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
    "Step worker integration tests require " +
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
  "82000000-0000-4000-8000-000000000001";
const workflowRunId =
  "82000000-0000-4000-8000-000000000002";
const stepRunId =
  "82000000-0000-4000-8000-000000000003";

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
        '82000000-0000-4000-8000-000000000004',
        '82000000-0000-4000-8000-000000000005',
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
        '82000000-0000-4000-8000-000000000006',
        now()
      )
    `,
    [
      workflowRunId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.workflowDefinition.id,
      productionRunId,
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
        '{"storyId":"00000000-0000-4000-8000-000000000710"}'::jsonb
      )
    `,
    [stepRunId, workflowRunId],
  );
}

function createRepository():
PostgresStepWorkerRepository {
  return new PostgresStepWorkerRepository(pool);
}

function createClaimInput(
  workerId: string,
  attemptNumber = 1,
) {
  const identity = {
    queueName: "editorial",
    jobType: "editorial.generate_script",
    stepRunId,
    idempotencyKey: `step:${stepRunId}`,
    attemptNumber,
  };

  return {
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    stepRunId,
    stepKey: "editorial.generate_script",
    jobId: JobIdentityV1.derive(identity),
    queueName: "editorial",
    attemptNumber,
    workerId,
    leaseDurationMs: 60_000,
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
  "a queued StepRun is claimed with an active JobAttempt",
  async () => {
    const repository = createRepository();

    const result = await repository.claim(
      createClaimInput("worker-a"),
    );

    assert.equal(result.outcome, "CLAIMED");

    if (result.outcome !== "CLAIMED") {
      return;
    }

    assert.equal(result.stepRun.status, "RUNNING");
    assert.equal(result.stepRun.attemptCount, 1);
    assert.equal(result.stepRun.leaseOwner, "worker-a");
    assert.equal(result.stepRun.version, 2);

    const attempt = await pool.query<{
      job_id: string;
      status: string;
      attempt_number: number;
      worker_id: string;
    }>(
      `
        SELECT
          job_id,
          status,
          attempt_number,
          worker_id
        FROM job_attempts
        WHERE id = $1
      `,
      [result.stepRun.jobAttemptId],
    );

    assert.deepEqual(attempt.rows[0], {
      job_id:
        createClaimInput("worker-a").jobId,
      status: "ACTIVE",
      attempt_number: 1,
      worker_id: "worker-a",
    });
  },
);

test(
  "an unexpected attempt number is rejected before mutation",
  async () => {
    const repository = createRepository();

    const result = await repository.claim(
      createClaimInput("worker-a", 2),
    );

    assert.deepEqual(result, {
      outcome: "NOT_CLAIMABLE",
    });

    const state = await pool.query<{
      status: string;
      attempt_count: number;
      version: number;
      job_attempt_count: string;
    }>(
      `
        SELECT
          step_runs.status,
          step_runs.attempt_count,
          step_runs.version,
          (
            SELECT count(*)::text
            FROM job_attempts
            WHERE step_run_id = step_runs.id
          ) AS job_attempt_count
        FROM step_runs
        WHERE id = $1
      `,
      [stepRunId],
    );

    assert.deepEqual(state.rows[0], {
      status: "QUEUED",
      attempt_count: 0,
      version: 1,
      job_attempt_count: "0",
    });
  },
);

test(
  "an active lease cannot be stolen",
  async () => {
    const repository = createRepository();

    const first = await repository.claim(
      createClaimInput("worker-a"),
    );

    assert.equal(first.outcome, "CLAIMED");

    const second = await repository.claim(
      createClaimInput("worker-b"),
    );

    assert.deepEqual(second, {
      outcome: "NOT_CLAIMABLE",
    });

    const state = await pool.query<{
      attempt_count: number;
      lease_owner: string;
      job_attempt_count: string;
    }>(
      `
        SELECT
          attempt_count,
          lease_owner,
          (
            SELECT count(*)::text
            FROM job_attempts
            WHERE step_run_id = step_runs.id
          ) AS job_attempt_count
        FROM step_runs
        WHERE id = $1
      `,
      [stepRunId],
    );

    assert.deepEqual(state.rows[0], {
      attempt_count: 1,
      lease_owner: "worker-a",
      job_attempt_count: "1",
    });
  },
);

test(
  "only the current owner and version can heartbeat",
  async () => {
    const repository = createRepository();
    const claim = await repository.claim(
      createClaimInput("worker-a"),
    );

    assert.equal(claim.outcome, "CLAIMED");

    if (claim.outcome !== "CLAIMED") {
      return;
    }

    const wrongOwner = await repository.heartbeat({
      stepRunId,
      workerId: "worker-b",
      expectedVersion: claim.stepRun.version,
      leaseDurationMs: 60_000,
    });

    assert.equal(wrongOwner, null);

    const wrongVersion = await repository.heartbeat({
      stepRunId,
      workerId: "worker-a",
      expectedVersion:
        claim.stepRun.version + 1,
      leaseDurationMs: 60_000,
    });

    assert.equal(wrongVersion, null);

    const renewed = await repository.heartbeat({
      stepRunId,
      workerId: "worker-a",
      expectedVersion: claim.stepRun.version,
      leaseDurationMs: 60_000,
    });

    assert.ok(renewed);
    assert.ok(
      renewed.getTime() >=
        claim.stepRun.leaseExpiresAt.getTime(),
    );
  },
);

test(
  "the lease owner completes the StepRun and JobAttempt atomically",
  async () => {
    const repository = createRepository();
    const claim = await repository.claim(
      createClaimInput("worker-a"),
    );

    assert.equal(claim.outcome, "CLAIMED");

    if (claim.outcome !== "CLAIMED") {
      return;
    }

    const completed = await repository.complete({
      stepRunId,
      jobAttemptId: claim.stepRun.jobAttemptId,
      workerId: "worker-a",
      expectedVersion: claim.stepRun.version,
      outputRef: { scriptVersionId: "script-1" },
      metrics: { durationMs: 250 },
    });

    assert.equal(completed, true);

    const state = await pool.query<{
      step_status: string;
      lease_owner: string | null;
      output_ref: Record<string, unknown>;
      step_version: number;
      attempt_status: string;
      metrics: Record<string, unknown>;
    }>(
      `
        SELECT
          step_runs.status AS step_status,
          step_runs.lease_owner,
          step_runs.output_ref,
          step_runs.version AS step_version,
          job_attempts.status AS attempt_status,
          job_attempts.metrics
        FROM step_runs
        JOIN job_attempts
          ON job_attempts.step_run_id = step_runs.id
        WHERE step_runs.id = $1
      `,
      [stepRunId],
    );

    assert.deepEqual(state.rows[0], {
      step_status: "SUCCEEDED",
      lease_owner: null,
      output_ref: { scriptVersionId: "script-1" },
      step_version: 3,
      attempt_status: "COMPLETED",
      metrics: { durationMs: 250 },
    });

    const repeated = await repository.claim(
      createClaimInput("worker-b"),
    );

    assert.deepEqual(repeated, {
      outcome: "ALREADY_SUCCEEDED",
      outputRef: { scriptVersionId: "script-1" },
    });
  },
);

test(
  "an expired lease is recovered and the stale worker cannot finalize",
  async () => {
    const repository = createRepository();

    const first = await repository.claim(
      createClaimInput("worker-a"),
    );

    assert.equal(first.outcome, "CLAIMED");

    if (first.outcome !== "CLAIMED") {
      return;
    }

    await pool.query(
      `
        UPDATE step_runs
        SET lease_expires_at =
          now() - interval '1 second'
        WHERE id = $1
      `,
      [stepRunId],
    );

    const recovered = await repository.claim(
      createClaimInput("worker-b"),
    );

    assert.equal(recovered.outcome, "CLAIMED");

    if (recovered.outcome !== "CLAIMED") {
      return;
    }

    assert.equal(recovered.stepRun.attemptCount, 1);
    assert.equal(recovered.stepRun.leaseOwner, "worker-b");
    assert.equal(recovered.stepRun.version, 3);

    const staleCompletion =
      await repository.complete({
        stepRunId,
        jobAttemptId: first.stepRun.jobAttemptId,
        workerId: "worker-a",
        expectedVersion: first.stepRun.version,
        outputRef: { stale: true },
      });

    assert.equal(staleCompletion, false);

    const recoveredCompletion =
      await repository.complete({
        stepRunId,
        jobAttemptId:
          recovered.stepRun.jobAttemptId,
        workerId: "worker-b",
        expectedVersion:
          recovered.stepRun.version,
        outputRef: { scriptVersionId: "script-2" },
      });

    assert.equal(recoveredCompletion, true);

    const attempts = await pool.query<{
      job_id: string;
      status: string;
      attempt_number: number;
    }>(
      `
        SELECT job_id, status, attempt_number
        FROM job_attempts
        WHERE step_run_id = $1
        ORDER BY attempt_number, job_id
      `,
      [stepRunId],
    );

    assert.equal(
      recovered.stepRun.jobAttemptId,
      first.stepRun.jobAttemptId,
    );
    assert.deepEqual(attempts.rows, [
      {
        job_id:
          createClaimInput("worker-a").jobId,
        status: "COMPLETED",
        attempt_number: 1,
      },
    ]);
  },
);

test(
  "a transient failure becomes claimable only after its backoff",
  async () => {
    const repository = createRepository();
    const first = await repository.claim(
      createClaimInput("worker-a"),
    );

    assert.equal(first.outcome, "CLAIMED");

    if (first.outcome !== "CLAIMED") {
      return;
    }

    const failed = await repository.fail({
      stepRunId,
      jobAttemptId: first.stepRun.jobAttemptId,
      workerId: "worker-a",
      expectedVersion: first.stepRun.version,
      errorCode: "MPF-TTS-001",
      errorDetails: {
        classification: "TRANSIENT",
        message: "TTS temporarily unavailable.",
      },
      retryable: true,
      terminalStatus: "FAILED",
      retryDelayMs: 60_000,
    });

    assert.ok(failed);
    assert.equal(failed.retryable, true);
    assert.ok(failed.retryAt);

    const tooEarly = await repository.claim(
      createClaimInput("worker-b", 2),
    );

    assert.deepEqual(tooEarly, {
      outcome: "NOT_CLAIMABLE",
    });

    await pool.query(
      `
        UPDATE step_runs
        SET error_details = jsonb_set(
          error_details,
          '{retryAt}',
          to_jsonb(
            (now() - interval '1 second')::text
          )
        )
        WHERE id = $1
      `,
      [stepRunId],
    );

    const retried = await repository.claim(
      createClaimInput("worker-b", 2),
    );

    assert.equal(retried.outcome, "CLAIMED");

    if (retried.outcome !== "CLAIMED") {
      return;
    }

    assert.equal(retried.stepRun.attemptCount, 2);
    assert.equal(retried.stepRun.leaseOwner, "worker-b");

    const state = await pool.query<{
      step_status: string;
      step_error_code: string | null;
      first_attempt_status: string;
      first_attempt_error_code: string | null;
      first_attempt_job_id: string;
      first_attempt_queue_name: string;
      first_attempt_number: number;
      first_attempt_worker_id: string;
    }>(
      `
        SELECT
          step_runs.status AS step_status,
          step_runs.error_code AS step_error_code,
          job_attempts.status AS first_attempt_status,
          job_attempts.error_code
            AS first_attempt_error_code,
          job_attempts.job_id
            AS first_attempt_job_id,
          job_attempts.queue_name
            AS first_attempt_queue_name,
          job_attempts.attempt_number
            AS first_attempt_number,
          job_attempts.worker_id
            AS first_attempt_worker_id
        FROM step_runs
        JOIN job_attempts
          ON job_attempts.id = $2
        WHERE step_runs.id = $1
      `,
      [stepRunId, first.stepRun.jobAttemptId],
    );

    assert.deepEqual(state.rows[0], {
      step_status: "RUNNING",
      step_error_code: null,
      first_attempt_status: "FAILED",
      first_attempt_error_code: "MPF-TTS-001",
      first_attempt_job_id:
        createClaimInput("worker-a").jobId,
      first_attempt_queue_name: "editorial",
      first_attempt_number: 1,
      first_attempt_worker_id: "worker-a",
    });
  },
);

test(
  "a permanent failure cannot be claimed again",
  async () => {
    const repository = createRepository();
    const claim = await repository.claim(
      createClaimInput("worker-a"),
    );

    assert.equal(claim.outcome, "CLAIMED");

    if (claim.outcome !== "CLAIMED") {
      return;
    }

    const failed = await repository.fail({
      stepRunId,
      jobAttemptId: claim.stepRun.jobAttemptId,
      workerId: "worker-a",
      expectedVersion: claim.stepRun.version,
      errorCode: "MPF-RENDER-002",
      errorDetails: {
        classification: "PERMANENT",
        message: "Render plan is invalid.",
      },
      retryable: false,
      terminalStatus: "BLOCKED",
    });

    assert.deepEqual(failed, {
      status: "BLOCKED",
      retryable: false,
      retryAt: null,
    });

    const repeated = await repository.claim(
      createClaimInput("worker-b", 2),
    );

    assert.deepEqual(repeated, {
      outcome: "NOT_CLAIMABLE",
    });

    const state = await pool.query<{
      step_status: string;
      retryable: boolean;
      attempt_status: string;
      error_code: string;
    }>(
      `
        SELECT
          step_runs.status AS step_status,
          (step_runs.error_details
            ->> 'retryable')::boolean AS retryable,
          job_attempts.status AS attempt_status,
          job_attempts.error_code
        FROM step_runs
        JOIN job_attempts
          ON job_attempts.id = $2
        WHERE step_runs.id = $1
      `,
      [stepRunId, claim.stepRun.jobAttemptId],
    );

    assert.deepEqual(state.rows[0], {
      step_status: "BLOCKED",
      retryable: false,
      attempt_status: "FAILED",
      error_code: "MPF-RENDER-002",
    });
  },
);


test("specialist fixture delivery, rejection, correction and approval survive actual worker transactions and replay", async () => {
  // Synthetic executor and admission only. PostgreSQL claims, job attempts,
  // completion, exact review links and replay use the real worker path.
  // This is not a real AI execution or an Academy exam.
  const repository = createRepository();
  const writer = "fixture-writer", reviewer = "fixture-reviewer";
  const digest = (body: string) => createHash("sha256").update(body).digest("hex");
  let executions = 0;
  let previous: SpecialistStepBinding | undefined;
  let previousDigest: string | undefined;
  let previousStepId: string | undefined;
  const rows: {id:string; verdict:string|null; sha:string; missionId:string; reviewedMissionId?:string}[] = [];

  for (const phase of ["write", "reject", "correct", "approve"] as const) {
    const isReview = phase === "reject" || phase === "approve";
    const id = phase === "write" ? stepRunId : randomUUID();
    const key = phase === "write" ? "editorial.generate_script" : "academy.fixture." + phase;
    if (phase !== "write") {
      await pool.query(
        "INSERT INTO step_runs(id,workflow_run_id,step_key,status,max_attempts,input_ref) VALUES($1,$2,$3,'QUEUED',1,$4)",
        [id,workflowRunId,key,{fixture:true,phase}],
      );
    }
    const missionId = randomUUID();
    const body = "SYNTHETIC specialist test: " + phase;
    const sha = digest(body);
    const target = isReview && previous && previousDigest && previousStepId ? {
      missionId:previous.missionId,workspaceId:previous.workspaceId,
      channelId:previous.channelId,roleId:previous.roleId,
      executorId:previous.executorId,artifactSha256:previousDigest,
    } : undefined;
    if (isReview) {
      assert.ok(target);
      const persisted = await pool.query("SELECT output_ref FROM step_runs WHERE id=$1 AND status='SUCCEEDED'",[previousStepId]);
      assert.equal(persisted.rows[0]?.output_ref.missionId,target.missionId);
      assert.equal(persisted.rows[0]?.output_ref.artifactSha256,target.artifactSha256);
    }
    const verdict = phase === "reject" ? "REJECT" : phase === "approve" ? "APPROVE" : null;
    const workerId = isReview ? reviewer : writer;
    let bound: SpecialistStepBinding | undefined;
    const fixtureAuthority: SpecialistStepAuthority = {
      async resolve({stepRun}) {
        bound = {
          missionId,workspaceId:PILOT_FIXTURES.workspace.id,channelId:PILOT_FIXTURES.channelProfile.id,
          workflowRunId,stepRunId:id,attemptId:stepRun.jobAttemptId,
          claimVersion:stepRun.version,leaseOwner:stepRun.leaseOwner,
          roleId:isReview?"OSCAR":"PENELOPE",executorId:workerId,
          mandateVersion:"mp-agent-mandates-v1",inputVersion:phase,
          ...(target ? {reviewTarget:target} : {}),
        };
        return bound;
      },
      async verify(binding,receipt) {
        return binding === bound && receipt.executionId === "fixture-"+missionId &&
          receipt.artifactRef === "fixture:"+body && receipt.artifactSha256 === digest(body);
      },
    };
    const handler = new AttestedSpecialistStepHandler(new PostgresSpecialistStepAuthority(pool,fixtureAuthority),{
      async execute(binding): Promise<SpecialistExecutionReceipt> {
        executions++;
        return {...binding,executionId:"fixture-"+missionId,artifactRef:"fixture:"+body,
          artifactSha256:sha,
          ...(target && verdict ? {review:{targetMissionId:target.missionId,targetSha256:target.artifactSha256,
            verdict,rationale:"SYNTHETIC "+phase}} : {}),
        };
      },
    });
    const identity = {queueName:"editorial",jobType:key,stepRunId:id,
      idempotencyKey:"step:"+id,attemptNumber:1};
    const input = {...identity,contractVersion:1 as const,stepKey:key,
      workspaceId:PILOT_FIXTURES.workspace.id,workflowRunId,resourceId:PILOT_FIXTURES.story.id,
      correlationId:"82000000-0000-4000-8000-000000000006",jobId:JobIdentityV1.derive(identity),workerId};
    const job = new ExecuteStepJob(repository,handler);
    const result = await job.execute(input);
    assert.equal(result.outcome,"SUCCEEDED");
    assert.ok(bound);
    if (result.outcome !== "SUCCEEDED") throw new Error("Expected fixture success");
    assert.equal(result.outputRef.artifactSha256,sha);
    assert.equal(result.outputRef.reviewVerdict,verdict);
    assert.equal(result.outputRef.reviewedMissionId,target?.missionId);
    const replay = await job.execute(input);
    assert.deepEqual(replay,{outcome:"ALREADY_SUCCEEDED",outputRef:result.outputRef});
    rows.push({id,verdict,sha,missionId,...(target?{reviewedMissionId:target.missionId}:{})});
    if (!isReview) {
      previous=bound;
      previousDigest=sha;
      previousStepId=id;
    }
  }
  assert.equal(executions,4);
  for (const expected of rows) {
    const persisted = await pool.query(
      `SELECT step.status,step.output_ref,attempt.status AS attempt_status,attempt.started_at,attempt.finished_at
       FROM step_runs step JOIN job_attempts attempt ON attempt.step_run_id=step.id WHERE step.id=$1`,
      [expected.id],
    );
    assert.equal(persisted.rowCount,1);
    const row=persisted.rows[0];
    assert.equal(row.status,"SUCCEEDED");
    assert.equal(row.attempt_status,"COMPLETED");
    assert.ok(row.started_at && row.finished_at);
    assert.equal(row.output_ref.missionId,expected.missionId);
    assert.equal(row.output_ref.artifactSha256,expected.sha);
    assert.equal(row.output_ref.reviewVerdict,expected.verdict);
    assert.equal(row.output_ref.reviewedMissionId,expected.reviewedMissionId);
  }
  assert.notEqual(rows[0]?.sha,rows[2]?.sha);
});
