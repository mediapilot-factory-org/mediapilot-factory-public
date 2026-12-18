import assert from "node:assert/strict";
import {
  randomUUID,
} from "node:crypto";
import test from "node:test";

import type {
  ReconstructibleStepJob,
} from "@mediapilot/application";
import {
  createStepJobV1,
  type StepJobV1,
} from "@mediapilot/contracts";
import {
  createDatabasePool,
} from "@mediapilot/db";
import {
  Queue,
} from "bullmq";

import {
  BullMqStepJobQueueRegistry,
  BullMqStepJobRecoveryPublisher,
  PostgresStepJobAdmissionCoordinator,
  parseRedisConnection,
} from "../src/index.js";

const redisTestsEnabled =
  process.env.MEDIAPILOT_REDIS_TESTS === "1";

const redisUrl =
  process.env.REDIS_URL;
const databaseUrl =
  process.env.DATABASE_URL;
const databaseTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";

if (
  redisTestsEnabled &&
  (!redisUrl || !databaseUrl)
) {
  throw new Error(
    "REDIS_URL and DATABASE_URL are required when " +
      "Redis and database integration tests are enabled",
  );
}

const integrationTest =
  redisTestsEnabled && databaseTestsEnabled
    ? test
    : test.skip;

integrationTest(
  "Redis keeps one reconstructed job for the same deterministic identity",
  async () => {
    if (!redisUrl || !databaseUrl) {
      throw new Error(
        "REDIS_URL and DATABASE_URL are required",
      );
    }

    const queueName =
      `step-recovery-${randomUUID()}`;

    const connection =
      parseRedisConnection(redisUrl);
    const pool = createDatabasePool({
      connectionString: databaseUrl,
      maxConnections: 5,
    });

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

    const typedPayload =
      createStepJobV1({
        queueName,
        jobType:
          "editorial.generate_script",
        stepKey:
          "editorial.generate_script",
        workspaceId:
          "85000000-0000-4000-8000-000000000001",
        workflowRunId:
          "85000000-0000-4000-8000-000000000002",
        stepRunId:
          "85000000-0000-4000-8000-000000000003",
        resourceId:
          "85000000-0000-4000-8000-000000000004",
        attemptNumber: 1,
        correlationId:
          "85000000-0000-4000-8000-000000000005",
        idempotencyKey:
          "step:85000000-0000-4000-8000-000000000003",
      });

    const reconstructible:
      ReconstructibleStepJob = {
        jobAttemptId:
          "85000000-0000-4000-8000-000000000006",
        jobId: typedPayload.jobId,
        queueName,
        jobPayload: {
          ...typedPayload,
        },
        reason: "QUEUED_ATTEMPT",
      };

    try {
      await inspectionQueue.waitUntilReady();

      await publisher.publish(
        reconstructible,
      );

      await publisher.publish(
        reconstructible,
      );

      const waitingCount =
        await inspectionQueue.getWaitingCount();

      assert.equal(
        waitingCount,
        1,
      );

      const storedJob =
        await inspectionQueue.getJob(
          typedPayload.jobId,
        );

      assert.ok(storedJob);

      assert.equal(
        storedJob.id,
        typedPayload.jobId,
      );

      assert.equal(
        storedJob.name,
        typedPayload.jobType,
      );

      assert.deepEqual(
        storedJob.data,
        typedPayload,
      );

      assert.equal(
        storedJob.opts.removeOnComplete,
        false,
      );

      assert.equal(
        storedJob.opts.attempts,
        1,
      );

      assert.equal(
        storedJob.opts.removeOnFail,
        false,
      );
    } finally {
      await inspectionQueue.obliterate({
        force: true,
      });

      await publisher.close();
      await inspectionQueue.close();
      await pool.end();
    }
  },
);

integrationTest(
  "independent publishers share one global admission ceiling and resume without duplicate jobs",
  async () => {
    if (!redisUrl || !databaseUrl) {
      throw new Error(
        "REDIS_URL and DATABASE_URL are required",
      );
    }
    const queueName =
      "step-admission-" + randomUUID();
    const connection =
      parseRedisConnection(redisUrl);
    const pool = createDatabasePool({
      connectionString: databaseUrl,
      maxConnections: 5,
    });
    const inspectionQueue =
      new Queue<StepJobV1>(
        queueName,
        { connection },
      );
    const registries = Array.from(
      { length: 3 },
      () => new BullMqStepJobQueueRegistry(
        connection,
      ),
    );
    const publishers = registries.map(
      (registry) =>
        new BullMqStepJobRecoveryPublisher(
          registry,
          {
            admissionCoordinator:
              new PostgresStepJobAdmissionCoordinator(
                pool,
                5,
              ),
            admissionLimit: 2,
          },
        ),
    );
    const reconstructibles =
      Array.from(
        { length: 3 },
        () => {
          const stepJob =
            createStepJobV1({
              queueName,
              jobType:
                "editorial.generate_script",
              stepKey:
                "editorial.generate_script",
              workspaceId: randomUUID(),
              workflowRunId: randomUUID(),
              stepRunId: randomUUID(),
              resourceId: randomUUID(),
              attemptNumber: 1,
              correlationId: randomUUID(),
              idempotencyKey:
                "step:" + randomUUID(),
            });

          return {
            jobAttemptId: randomUUID(),
            jobId: stepJob.jobId,
            queueName,
            jobPayload: { ...stepJob },
            reason:
              "QUEUED_ATTEMPT" as const,
          };
        },
      );

    try {
      await inspectionQueue.waitUntilReady();
      const outcomes = await Promise.all(
        reconstructibles.map(
          async (job, index) =>
            await publishers[index]!.publish(
              job,
            ),
        ),
      );

      assert.equal(
        outcomes.filter(
          (outcome) =>
            outcome === "PUBLISHED",
        ).length,
        2,
      );
      assert.equal(
        outcomes.filter(
          (outcome) =>
            outcome === "DEFERRED",
        ).length,
        1,
      );
      assert.equal(
        await inspectionQueue.getWaitingCount(),
        2,
      );

      const admittedJobs =
        await inspectionQueue.getJobs(
          ["waiting"],
          0,
          -1,
          true,
        );
      assert.equal(
        new Set(
          admittedJobs.map((job) => job.id),
        ).size,
        2,
      );
      await admittedJobs[0]!.remove();

      const deferredIndex =
        outcomes.findIndex(
          (outcome) =>
            outcome === "DEFERRED",
        );
      assert.notEqual(deferredIndex, -1);
      assert.equal(
        await publishers[
          deferredIndex
        ]!.publish(
          reconstructibles[deferredIndex]!,
        ),
        "PUBLISHED",
      );
      assert.equal(
        await inspectionQueue.getWaitingCount(),
        2,
      );

      const resumedJobs =
        await inspectionQueue.getJobs(
          ["waiting"],
          0,
          -1,
          true,
        );
      assert.equal(
        new Set(
          resumedJobs.map((job) => job.id),
        ).size,
        2,
      );
      assert.ok(
        resumedJobs.some(
          (job) =>
            job.id ===
            reconstructibles[deferredIndex]!.jobId,
        ),
      );
      assert.ok(
        resumedJobs.every(
          (job) =>
            job.opts.attempts === 1,
        ),
      );
    }
    finally {
      await inspectionQueue.obliterate({
        force: true,
      });
      await Promise.all(
        publishers.map(
          async (publisher) =>
            await publisher.close(),
        ),
      );
      await inspectionQueue.close();
      await pool.end();
    }
  },
);
