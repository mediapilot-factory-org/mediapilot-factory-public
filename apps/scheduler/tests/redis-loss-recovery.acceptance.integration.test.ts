import assert from "node:assert/strict";
import {
  randomUUID,
} from "node:crypto";
import test from "node:test";

import {
  ReconstructStepJobs,
} from "@mediapilot/application";
import {
  createStepJobV1,
  type StepJobV1,
} from "@mediapilot/contracts";
import {
  PostgresStepJobRecoveryRepository,
  createDatabasePool,
} from "@mediapilot/db";
import {
  Queue,
} from "bullmq";

import {
  PILOT_FIXTURES,
} from "../../../packages/db/src/seed/pilot-fixtures.js";
import {
  seedPilotProfile,
} from "../../../packages/db/src/seed/seed-pilot-profile.js";

import {
  BullMqStepJobQueueRegistry,
  BullMqStepJobRecoveryPublisher,
  PostgresStepJobAdmissionCoordinator,
  parseRedisConnection,
} from "../src/index.js";

const databaseUrl =
  process.env.DATABASE_URL;

const redisUrl =
  process.env.REDIS_URL;

const databaseTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";

const seedTestsEnabled =
  process.env.MEDIAPILOT_DB_SEED === "1";

const redisTestsEnabled =
  process.env.MEDIAPILOT_REDIS_TESTS === "1";

if (
  databaseTestsEnabled &&
  !databaseUrl
) {
  throw new Error(
    "DATABASE_URL is required when " +
      "MEDIAPILOT_DB_TESTS=1",
  );
}

if (
  redisTestsEnabled &&
  !redisUrl
) {
  throw new Error(
    "REDIS_URL is required when " +
      "MEDIAPILOT_REDIS_TESTS=1",
  );
}

if (databaseUrl) {
  const databaseName =
    new URL(databaseUrl).pathname.slice(1);

  if (
    databaseTestsEnabled &&
    !databaseName.endsWith("_test")
  ) {
    throw new Error(
      "Redis loss acceptance tests require " +
        "a database name ending with _test",
    );
  }
}

const acceptanceTest =
  databaseTestsEnabled &&
  seedTestsEnabled &&
  redisTestsEnabled
    ? test
    : test.skip;

interface JobAttemptStateRow {
  id: string;
  step_run_id: string;
  job_id: string;
  queue_name: string;
  attempt_number: number;
  worker_id: string | null;
  status: string;
  started_at: Date | null;
  job_payload:
    Readonly<Record<string, unknown>> | null;
}

interface StepRunStateRow {
  status: string;
  attempt_count: number;
  lease_owner: string | null;
  lease_expires_at: Date | null;
}

interface FlushableRedisClient {
  flushdb(): Promise<unknown>;
}

function requireFlushableRedisClient(
  value: unknown,
): FlushableRedisClient {
  if (
    value === null ||
    typeof value !== "object" ||
    typeof Reflect.get(value, "flushdb") !==
      "function"
  ) {
    throw new Error(
      "The Redis test client must support flushdb.",
    );
  }

  return value as FlushableRedisClient;
}

acceptanceTest(
  "queues are reconstructed from PostgreSQL after Redis is flushed",
  async () => {
    if (!databaseUrl || !redisUrl) {
      throw new Error(
        "DATABASE_URL and REDIS_URL are required",
      );
    }

    const requiredDatabaseUrl: string =
      databaseUrl;

    const requiredRedisUrl: string =
      redisUrl;

    const pool = createDatabasePool({
      connectionString:
        requiredDatabaseUrl,
      maxConnections: 5,
    });

    const queueName =
      `redis-loss-${randomUUID()}`;

    const connection =
      parseRedisConnection(requiredRedisUrl);

    const inspectionQueue =
      new Queue<StepJobV1>(
        queueName,
        {
          connection,
        },
      );

    const registry =
      new BullMqStepJobQueueRegistry(
        connection,
      );

    const publisher =
      new BullMqStepJobRecoveryPublisher(
        registry,
        {
          admissionCoordinator:
            new PostgresStepJobAdmissionCoordinator(
              pool,
              5,
            ),
          admissionLimit: 64,
        },
      );

    const repository =
      new PostgresStepJobRecoveryRepository(
        pool,
      );

    const reconstruction =
      new ReconstructStepJobs(
        repository,
        publisher,
      );

    const productionRunId =
      "86000000-0000-4000-8000-000000000001";

    const workflowRunId =
      "86000000-0000-4000-8000-000000000002";

    const stepRunId =
      "86000000-0000-4000-8000-000000000003";

    const correlationId =
      "86000000-0000-4000-8000-000000000004";

    const strategyVersionId =
      "86000000-0000-4000-8000-000000000005";

    const templateVersionId =
      "86000000-0000-4000-8000-000000000006";

    async function resetDatabase():
    Promise<void> {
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

    async function prepareQueuedStep():
    Promise<void> {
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
            $5,
            $6,
            $7
          )
        `,
        [
          productionRunId,
          PILOT_FIXTURES.workspace.id,
          PILOT_FIXTURES.story.id,
          PILOT_FIXTURES.channelProfile.id,
          strategyVersionId,
          templateVersionId,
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
        [
          productionRunId,
          workflowRunId,
        ],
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
          PILOT_FIXTURES.story.id,
        ],
      );
    }

    try {
      await inspectionQueue.waitUntilReady();

      const redisClient =
        requireFlushableRedisClient(
          await inspectionQueue.client,
        );

      await redisClient.flushdb();

      await resetDatabase();
      await prepareQueuedStep();

      const typedPayload =
        createStepJobV1({
          queueName,
          jobType:
            "editorial.generate_script",
          stepKey:
            "editorial.generate_script",
          workspaceId:
            PILOT_FIXTURES.workspace.id,
          workflowRunId,
          stepRunId,
          resourceId:
            PILOT_FIXTURES.story.id,
          attemptNumber: 1,
          correlationId,
          idempotencyKey:
            `step:${stepRunId}`,
        });

      const persisted =
        await repository.persistQueued({
          stepRunId,
          jobId: typedPayload.jobId,
          queueName,
          attemptNumber: 1,
          jobPayload: {
            ...typedPayload,
          },
        });

      await publisher.publish({
        jobAttemptId:
          persisted.jobAttemptId,
        jobId: typedPayload.jobId,
        queueName,
        jobPayload: {
          ...typedPayload,
        },
        reason: "QUEUED_ATTEMPT",
      });

      assert.equal(
        await inspectionQueue.getWaitingCount(),
        1,
      );

      const initialJob =
        await inspectionQueue.getJob(
          typedPayload.jobId,
        );

      assert.ok(initialJob);

      const postgresBeforeLoss =
        await pool.query<JobAttemptStateRow>(
          `
            SELECT
              id,
              step_run_id,
              job_id,
              queue_name,
              attempt_number,
              worker_id,
              status,
              started_at,
              job_payload
            FROM job_attempts
            WHERE id = $1
          `,
          [persisted.jobAttemptId],
        );

      const stepBeforeLoss =
        await pool.query<StepRunStateRow>(
          `
            SELECT
              status,
              attempt_count,
              lease_owner,
              lease_expires_at
            FROM step_runs
            WHERE id = $1
          `,
          [stepRunId],
        );

      await redisClient.flushdb();

      assert.equal(
        await inspectionQueue.getWaitingCount(),
        0,
      );

      assert.equal(
        await inspectionQueue.getJob(
          typedPayload.jobId,
        ),
        undefined,
      );

      const [
        firstRecovery,
        concurrentRecovery,
      ] = await Promise.all([
        reconstruction.execute({
          batchSize: 10,
          now: new Date(),
        }),

        reconstruction.execute({
          batchSize: 10,
          now: new Date(),
        }),
      ]);

      assert.deepEqual(firstRecovery, {
        selectedCount: 1,
        publishedCount: 1,
        deferredCount: 0,
        failedCount: 0,
      });

      assert.deepEqual(
        concurrentRecovery,
        {
          selectedCount: 1,
          publishedCount: 1,
          deferredCount: 0,
          failedCount: 0,
        },
      );

      assert.equal(
        await inspectionQueue.getWaitingCount(),
        1,
      );

      const recoveredJob =
        await inspectionQueue.getJob(
          typedPayload.jobId,
        );

      assert.ok(recoveredJob);

      assert.equal(
        recoveredJob.id,
        typedPayload.jobId,
      );

      assert.equal(
        recoveredJob.name,
        typedPayload.jobType,
      );

      assert.deepEqual(
        recoveredJob.data,
        typedPayload,
      );

      const secondRecovery =
        await reconstruction.execute({
          batchSize: 10,
          now: new Date(),
        });

      assert.deepEqual(secondRecovery, {
        selectedCount: 1,
        publishedCount: 1,
        deferredCount: 0,
        failedCount: 0,
      });

      assert.equal(
        await inspectionQueue.getWaitingCount(),
        1,
      );

      const jobs =
        await inspectionQueue.getJobs([
          "waiting",
          "delayed",
          "active",
          "completed",
          "failed",
        ]);

      assert.equal(jobs.length, 1);

      assert.equal(
        jobs[0]?.id,
        typedPayload.jobId,
      );

      const postgresAfterRecovery =
        await pool.query<JobAttemptStateRow>(
          `
            SELECT
              id,
              step_run_id,
              job_id,
              queue_name,
              attempt_number,
              worker_id,
              status,
              started_at,
              job_payload
            FROM job_attempts
            WHERE id = $1
          `,
          [persisted.jobAttemptId],
        );

      const stepAfterRecovery =
        await pool.query<StepRunStateRow>(
          `
            SELECT
              status,
              attempt_count,
              lease_owner,
              lease_expires_at
            FROM step_runs
            WHERE id = $1
          `,
          [stepRunId],
        );

      assert.deepEqual(
        postgresAfterRecovery.rows,
        postgresBeforeLoss.rows,
      );

      assert.deepEqual(
        stepAfterRecovery.rows,
        stepBeforeLoss.rows,
      );

      assert.deepEqual(
        postgresAfterRecovery.rows[0],
        {
          id: persisted.jobAttemptId,
          step_run_id: stepRunId,
          job_id: typedPayload.jobId,
          queue_name: queueName,
          attempt_number: 1,
          worker_id: null,
          status: "QUEUED",
          started_at: null,
          job_payload: typedPayload,
        },
      );

      assert.deepEqual(
        stepAfterRecovery.rows[0],
        {
          status: "QUEUED",
          attempt_count: 0,
          lease_owner: null,
          lease_expires_at: null,
        },
      );
    } finally {
      try {
        const redisClient =
          requireFlushableRedisClient(
            await inspectionQueue.client,
          );

        await redisClient.flushdb();
      } finally {
        await publisher.close();
        await inspectionQueue.close();

        await resetDatabase();
        await pool.end();
      }
    }
  },
);
