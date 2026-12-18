import assert from "node:assert/strict";
import {
  execFile as execFileCallback,
} from "node:child_process";
import {
  randomUUID,
} from "node:crypto";
import {
  writeFile,
} from "node:fs/promises";
import {
  performance,
} from "node:perf_hooks";
import test from "node:test";
import {
  promisify,
} from "node:util";

import {
  PRE_S11_STEP_QUEUE_NAME,
  ReconstructStepJobs,
  type StepHandler,
  type StepJobRecoveryRepository,
} from "@mediapilot/application";
import {
  createStepJobV1,
  type StepJobV1,
} from "@mediapilot/contracts";
import {
  PostgresStepJobRecoveryRepository,
  PostgresStepWorkerRepository,
  createDatabasePool,
  seedPilotProfile,
} from "@mediapilot/db";
import {
  Queue,
} from "bullmq";

import {
  PILOT_FIXTURES,
} from "../../../packages/db/src/seed/pilot-fixtures.js";

import {
  BullMqPreS11StepWorker,
  BullMqStepJobQueueRegistry,
  BullMqStepJobRecoveryPublisher,
  ExecuteStepJobFactory,
  PostgresStepJobAdmissionCoordinator,
  StepJobHandlerRegistry,
  createStepJobPublisherRedisConnection,
  parseRedisConnection,
  type BullMqStepJobQueue,
  type BullMqStepJobQueueProvider,
} from "../src/index.js";

const execFile = promisify(
  execFileCallback,
);
const databaseUrl =
  process.env.DATABASE_URL;
const enabled =
  process.env.MEDIAPILOT_DB_TESTS === "1" &&
  process.env.MEDIAPILOT_DB_SEED === "1" &&
  process.env.MEDIAPILOT_REDIS_TESTS === "1";
const integrationTest =
  enabled ? test : test.skip;

if (enabled && !databaseUrl) {
  throw new Error(
    "DATABASE_URL is required for the Redis admission outage proof.",
  );
}

if (enabled && databaseUrl) {
  const databaseName =
    new URL(databaseUrl).pathname.replace(
      /^\//u,
      "",
    );
  if (!databaseName.toLowerCase().includes("test")) {
    throw new Error(
      "The Redis admission outage proof refuses a PostgreSQL database without 'test' in its name.",
    );
  }
}

type Pool = ReturnType<
  typeof createDatabasePool
>;

interface ProofRedisClient {
  flushdb(): Promise<unknown>;
  ping(): Promise<unknown>;
}

interface BackendStateRow {
  state: string | null;
  xact_start: Date | null;
  advisory_locks: string;
}

interface DurableAttemptRow {
  id: string;
  job_id: string;
  status: string;
  attempt_number: number;
  job_payload:
    Readonly<Record<string, unknown>>;
}

interface DurableStepRow {
  status: string;
  attempt_count: number;
}

class CountingStepJobQueueProvider
  implements BullMqStepJobQueueProvider {
  private readonly queues = new Map<
    string,
    Readonly<{
      inner: BullMqStepJobQueue;
      exposed: BullMqStepJobQueue;
    }>
  >();
  public reserveAdmissionCalls = 0;

  public constructor(
    private readonly inner:
      BullMqStepJobQueueProvider,
  ) {}

  public get(
    queueName: string,
  ): BullMqStepJobQueue {
    const existing =
      this.queues.get(queueName);
    if (existing) return existing.exposed;

    const innerQueue =
      this.inner.get(queueName);
    const exposed: BullMqStepJobQueue = {
      add: async (name, data, options) =>
        await innerQueue.add(
          name,
          data,
          options,
        ),
      reserveAdmission: async (
        jobId,
        admissionLimit,
      ) => {
        this.reserveAdmissionCalls += 1;
        return await innerQueue.reserveAdmission(
          jobId,
          admissionLimit,
        );
      },
      completeAdmission: async (
        jobId,
      ) =>
        await innerQueue.completeAdmission(
          jobId,
        ),
      abort: async () =>
        await innerQueue.abort(),
      close: async () =>
        await innerQueue.close(),
    };
    this.queues.set(
      queueName,
      Object.freeze({
        inner: innerQueue,
        exposed,
      }),
    );
    return exposed;
  }

  public async invalidate(
    queueName: string,
    queue: BullMqStepJobQueue,
  ): Promise<void> {
    const current =
      this.queues.get(queueName);
    if (!current || current.exposed !== queue) {
      return;
    }
    this.queues.delete(queueName);
    await this.inner.invalidate(
      queueName,
      current.inner,
    );
  }

  public async close(): Promise<void> {
    this.queues.clear();
    await this.inner.close();
  }
}

class OutageProofHandler
  implements StepHandler {
  public calls = 0;

  public async execute(
    input:
      Parameters<StepHandler["execute"]>[0],
  ) {
    this.calls += 1;
    return {
      outputRef: Object.freeze({
        proofKind:
          "REDIS_OUTAGE_RUNTIME_BOUNDARY_NOT_PRODUCTION_PASS",
        stepRunId: input.stepRun.id,
      }),
    };
  }
}

async function docker(
  args: readonly string[],
): Promise<string> {
  const result = await execFile(
    "docker",
    [...args],
    {
      timeout: 15_000,
      windowsHide: true,
    },
  );
  return result.stdout.trim();
}

function requireRedisClient(
  value: unknown,
): ProofRedisClient {
  if (
    value === null ||
    typeof value !== "object" ||
    typeof Reflect.get(value, "flushdb") !==
      "function" ||
    typeof Reflect.get(value, "ping") !==
      "function"
  ) {
    throw new Error(
      "The outage proof requires a flushable Redis client.",
    );
  }
  return value as ProofRedisClient;
}

async function waitFor(
  operation: () => Promise<boolean>,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!await operation()) {
    if (Date.now() >= deadline) {
      throw new Error(
        "Timed out waiting for the Redis admission outage proof.",
      );
    }
    await new Promise<void>(
      (resolve) => setTimeout(resolve, 50),
    );
  }
}

async function resetDatabase(
  pool: Pool,
): Promise<void> {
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

async function prepareQueuedStep(
  pool: Pool,
  requiredDatabaseUrl: string,
  ids: Readonly<{
    productionRunId: string;
    workflowRunId: string;
    stepRunId: string;
    correlationId: string;
    strategyVersionId: string;
    templateVersionId: string;
  }>,
): Promise<void> {
  await seedPilotProfile({
    connectionString:
      requiredDatabaseUrl,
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
      ids.productionRunId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.story.id,
      PILOT_FIXTURES.channelProfile.id,
      ids.strategyVersionId,
      ids.templateVersionId,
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
      ids.workflowRunId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.workflowDefinition.id,
      ids.productionRunId,
      ids.correlationId,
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
      ids.productionRunId,
      ids.workflowRunId,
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
      ids.stepRunId,
      ids.workflowRunId,
      PILOT_FIXTURES.story.id,
    ],
  );
}

async function inspectBackend(
  inspectionPool: Pool,
  backendPid: number,
): Promise<BackendStateRow> {
  const result =
    await inspectionPool.query<BackendStateRow>(
      `
        SELECT
          activity.state,
          activity.xact_start,
          count(locks.pid)::text AS advisory_locks
        FROM pg_stat_activity AS activity
        LEFT JOIN pg_locks AS locks
          ON locks.pid = activity.pid
          AND locks.locktype = 'advisory'
          AND locks.granted = true
        WHERE activity.pid = $1
        GROUP BY
          activity.state,
          activity.xact_start
      `,
      [backendPid],
    );
  const row = result.rows[0];
  assert.ok(row);
  return row;
}

integrationTest(
  "a real Redis outage releases PostgreSQL admission resources, stops one batch, and recovers exactly once",
  {
    timeout: 45_000,
  },
  async () => {
    if (!databaseUrl) {
      throw new Error(
        "DATABASE_URL is required.",
      );
    }
    const requiredDatabaseUrl: string =
      databaseUrl;
    const containerName =
      "mpf-admission-" + randomUUID();
    const ids = Object.freeze({
      productionRunId: randomUUID(),
      workflowRunId: randomUUID(),
      stepRunId: randomUUID(),
      correlationId: randomUUID(),
      strategyVersionId: randomUUID(),
      templateVersionId: randomUUID(),
    });
    const pool = createDatabasePool({
      connectionString:
        requiredDatabaseUrl,
      maxConnections: 5,
    });
    const inspectionPool = createDatabasePool({
      connectionString:
        requiredDatabaseUrl,
      maxConnections: 1,
    });
    let containerCreated = false;
    let containerPaused = false;
    let inspectionQueue:
      Queue<StepJobV1> | undefined;
    let outagePublisher:
      BullMqStepJobRecoveryPublisher |
      undefined;
    let recoveryPublisherA:
      BullMqStepJobRecoveryPublisher |
      undefined;
    let recoveryPublisherB:
      BullMqStepJobRecoveryPublisher |
      undefined;
    let worker:
      BullMqPreS11StepWorker |
      undefined;

    try {
      await docker([
        "run",
        "--detach",
        "--rm",
        "--name",
        containerName,
        "--publish",
        "127.0.0.1::6379",
        "redis:7.2.14",
      ]);
      containerCreated = true;
      const publishedPort = await docker([
        "port",
        containerName,
        "6379/tcp",
      ]);
      const portMatch =
        /:(\d+)\s*$/u.exec(
          publishedPort,
        );
      assert.ok(portMatch);
      const redisUrl =
        "redis://127.0.0.1:" +
        portMatch[1] +
        "/0";
      const connection =
        parseRedisConnection(redisUrl);
      const boundedConnection =
        createStepJobPublisherRedisConnection(
          connection,
          100,
        );
      inspectionQueue = new Queue<StepJobV1>(
        PRE_S11_STEP_QUEUE_NAME,
        { connection },
      );
      inspectionQueue.on(
        "error",
        () => undefined,
      );
      await inspectionQueue.waitUntilReady();
      const redisClient =
        requireRedisClient(
          await inspectionQueue.client,
        );
      await redisClient.flushdb();
      await resetDatabase(pool);
      await prepareQueuedStep(
        pool,
        requiredDatabaseUrl,
        ids,
      );

      const repository =
        new PostgresStepJobRecoveryRepository(
          pool,
        );
      const stepJob = createStepJobV1({
        queueName:
          PRE_S11_STEP_QUEUE_NAME,
        jobType:
          "editorial.generate_script",
        stepKey:
          "editorial.generate_script",
        workspaceId:
          PILOT_FIXTURES.workspace.id,
        workflowRunId:
          ids.workflowRunId,
        stepRunId: ids.stepRunId,
        resourceId:
          PILOT_FIXTURES.story.id,
        attemptNumber: 1,
        correlationId:
          ids.correlationId,
        idempotencyKey:
          `step:${ids.stepRunId}`,
      });
      const persisted =
        await repository.persistQueued({
          stepRunId: ids.stepRunId,
          jobId: stepJob.jobId,
          queueName:
            PRE_S11_STEP_QUEUE_NAME,
          attemptNumber: 1,
          jobPayload: { ...stepJob },
        });

      const outageRegistry =
        new BullMqStepJobQueueRegistry(
          boundedConnection,
        );
      const countingProvider =
        new CountingStepJobQueueProvider(
          outageRegistry,
        );
      outagePublisher =
        new BullMqStepJobRecoveryPublisher(
          countingProvider,
          {
            admissionCoordinator:
              new PostgresStepJobAdmissionCoordinator(
                pool,
                5,
              ),
            admissionLimit: 64,
          },
        );
      const reconstructible = {
        jobAttemptId:
          persisted.jobAttemptId,
        jobId: stepJob.jobId,
        queueName:
          PRE_S11_STEP_QUEUE_NAME,
        jobPayload: { ...stepJob },
        reason:
          "QUEUED_ATTEMPT" as const,
      };

      assert.equal(
        await outagePublisher.publish(
          reconstructible,
        ),
        "PUBLISHED",
      );
      assert.equal(
        await inspectionQueue.getWaitingCount(),
        1,
      );
      const initiallyPublished =
        await inspectionQueue.getJob(
          stepJob.jobId,
        );
      assert.ok(initiallyPublished);
      assert.equal(
        initiallyPublished.opts.attempts,
        1,
      );
      await redisClient.flushdb();

      const listed =
        await repository.listReconstructible({
          batchSize: 10,
          now: new Date(),
        });
      assert.equal(listed.length, 1);
      const batchRepository:
        StepJobRecoveryRepository = {
          persistQueued: async (input) =>
            await repository.persistQueued(
              input,
            ),
          listReconstructible: async () =>
            Array.from(
              { length: 5 },
              () => listed[0]!,
            ),
        };
      const outageReconstruction =
        new ReconstructStepJobs(
          batchRepository,
          outagePublisher,
        );
      const backend =
        await pool.query<{
          pid: number;
        }>(
          "SELECT pg_backend_pid()::integer AS pid",
        );
      const backendPid =
        backend.rows[0]?.pid;
      assert.ok(backendPid);
      assert.equal(
        pool.totalCount,
        pool.idleCount,
      );

      await docker([
        "kill",
        "--signal",
        "STOP",
        containerName,
      ]);
      containerPaused = true;
      let settled = false;
      const outageStarted =
        performance.now();
      const outageOperation =
        outageReconstruction.execute({
          batchSize: 5,
          now: new Date(),
        }).finally(() => {
          settled = true;
        });
      await new Promise<void>(
        (resolve) => setTimeout(resolve, 25),
      );
      assert.equal(
        settled,
        false,
        "The Redis command must be in flight for the PostgreSQL observation.",
      );
      assert.equal(pool.waitingCount, 0);
      assert.equal(
        pool.totalCount,
        pool.idleCount,
        "No business PostgreSQL connection may be checked out while Redis is suspended.",
      );
      const duringOutage =
        await inspectBackend(
          inspectionPool,
          backendPid,
        );
      assert.equal(
        duringOutage.state,
        "idle",
      );
      assert.equal(
        duringOutage.xact_start,
        null,
      );
      assert.equal(
        duringOutage.advisory_locks,
        "0",
      );

      const outageResult =
        await outageOperation;
      const outageElapsedMs =
        performance.now() -
        outageStarted;
      assert.ok(
        outageElapsedMs < 1_000,
        "Admission must degrade within the configured deterministic bound.",
      );
      assert.deepEqual(
        outageResult,
        {
          selectedCount: 5,
          publishedCount: 0,
          deferredCount: 5,
          failedCount: 0,
        },
      );
      assert.equal(
        countingProvider
          .reserveAdmissionCalls,
        2,
        "One warm-up admission plus exactly one failed outage admission is expected.",
      );
      assert.equal(pool.waitingCount, 0);
      assert.equal(
        pool.totalCount,
        pool.idleCount,
      );
      const afterDeferral =
        await inspectBackend(
          inspectionPool,
          backendPid,
        );
      assert.equal(
        afterDeferral.xact_start,
        null,
      );
      assert.equal(
        afterDeferral.advisory_locks,
        "0",
      );
      const outageShutdownStarted =
        performance.now();
      await outagePublisher.close();
      const outageShutdownElapsedMs =
        performance.now() -
        outageShutdownStarted;
      assert.ok(
        outageShutdownElapsedMs < 1_000,
        "Publisher shutdown must remain bounded while Redis is suspended.",
      );
      outagePublisher = undefined;

      const durableDuringOutage =
        await pool.query<DurableAttemptRow>(
          `
            SELECT
              id,
              job_id,
              status,
              attempt_number,
              job_payload
            FROM job_attempts
            WHERE id = $1
          `,
          [persisted.jobAttemptId],
        );
      assert.deepEqual(
        durableDuringOutage.rows,
        [{
          id: persisted.jobAttemptId,
          job_id: stepJob.jobId,
          status: "QUEUED",
          attempt_number: 1,
          job_payload: stepJob,
        }],
      );

      await docker([
        "kill",
        "--signal",
        "CONT",
        containerName,
      ]);
      containerPaused = false;
      await waitFor(
        async () => {
          try {
            return await redisClient.ping() ===
              "PONG";
          }
          catch {
            return false;
          }
        },
        5_000,
      );

      const recoveryRegistryA =
        new BullMqStepJobQueueRegistry(
          boundedConnection,
        );
      const recoveryRegistryB =
        new BullMqStepJobQueueRegistry(
          boundedConnection,
        );
      recoveryPublisherA =
        new BullMqStepJobRecoveryPublisher(
          recoveryRegistryA,
          {
            admissionCoordinator:
              new PostgresStepJobAdmissionCoordinator(
                pool,
                5,
              ),
            admissionLimit: 64,
          },
        );
      recoveryPublisherB =
        new BullMqStepJobRecoveryPublisher(
          recoveryRegistryB,
          {
            admissionCoordinator:
              new PostgresStepJobAdmissionCoordinator(
                pool,
                5,
              ),
            admissionLimit: 64,
          },
        );
      const recoveryA =
        new ReconstructStepJobs(
          repository,
          recoveryPublisherA,
        );
      const recoveryB =
        new ReconstructStepJobs(
          repository,
          recoveryPublisherB,
        );
      const recoveryResults =
        await Promise.all([
          recoveryA.execute({
            batchSize: 10,
            now: new Date(),
          }),
          recoveryB.execute({
            batchSize: 10,
            now: new Date(),
          }),
        ]);
      assert.deepEqual(
        recoveryResults,
        [
          {
            selectedCount: 1,
            publishedCount: 1,
            deferredCount: 0,
            failedCount: 0,
          },
          {
            selectedCount: 1,
            publishedCount: 1,
            deferredCount: 0,
            failedCount: 0,
          },
        ],
      );
      assert.equal(
        await inspectionQueue.getWaitingCount(),
        1,
      );
      const recoveredJobs =
        await inspectionQueue.getJobs([
          "waiting",
          "active",
          "delayed",
          "completed",
          "failed",
        ]);
      assert.equal(recoveredJobs.length, 1);
      assert.equal(
        recoveredJobs[0]?.id,
        stepJob.jobId,
      );
      assert.equal(
        recoveredJobs[0]?.opts.attempts,
        1,
      );

      const handler =
        new OutageProofHandler();
      worker = new BullMqPreS11StepWorker(
        new StepJobHandlerRegistry([{
          jobType:
            "editorial.generate_script",
          stepKey:
            "editorial.generate_script",
          handler,
        }]),
        new ExecuteStepJobFactory(
          new PostgresStepWorkerRepository(
            pool,
          ),
          {
            leaseDurationMs: 5_000,
            heartbeatIntervalMs: 1_000,
          },
        ),
        {
          connection,
          concurrency: 2,
          workerId:
            "redis-outage-proof-" +
            randomUUID(),
        },
      );
      await worker.start();
      await waitFor(
        async () => {
          const step =
            await pool.query<DurableStepRow>(
              `
                SELECT
                  status,
                  attempt_count
                FROM step_runs
                WHERE id = $1
              `,
              [ids.stepRunId],
            );
          return (
            step.rows[0]?.status ===
              "SUCCEEDED"
          );
        },
        10_000,
      );
      await waitFor(
        async () =>
          await inspectionQueue!.getWaitingCount() === 0 &&
          await inspectionQueue!.getActiveCount() === 0,
        5_000,
      );
      assert.equal(handler.calls, 1);
      const durableAfterDrain =
        await pool.query<DurableAttemptRow>(
          `
            SELECT
              id,
              job_id,
              status,
              attempt_number,
              job_payload
            FROM job_attempts
            WHERE id = $1
          `,
          [persisted.jobAttemptId],
        );
      assert.deepEqual(
        durableAfterDrain.rows,
        [{
          id: persisted.jobAttemptId,
          job_id: stepJob.jobId,
          status: "COMPLETED",
          attempt_number: 1,
          job_payload: stepJob,
        }],
      );
      const stepAfterDrain =
        await pool.query<DurableStepRow>(
          `
            SELECT
              status,
              attempt_count
            FROM step_runs
            WHERE id = $1
          `,
          [ids.stepRunId],
        );
      assert.deepEqual(
        stepAfterDrain.rows,
        [{
          status: "SUCCEEDED",
          attempt_count: 1,
        }],
      );
      const finalJobs =
        await inspectionQueue.getJobs([
          "waiting",
          "active",
          "delayed",
          "completed",
          "failed",
        ]);
      assert.equal(finalJobs.length, 1);
      assert.equal(
        finalJobs[0]?.id,
        stepJob.jobId,
      );
      assert.equal(
        finalJobs[0]?.opts.attempts,
        1,
      );
      assert.equal(
        finalJobs[0]?.attemptsMade,
        1,
      );

      const evidencePath =
        process.env
          .MEDIAPILOT_ADMISSION_REDIS_OUTAGE_EVIDENCE_PATH;
      if (evidencePath !== undefined) {
        await writeFile(
          evidencePath,
          JSON.stringify(
            {
              schemaVersion:
                "s10bis-018-admission-redis-outage-proof.v1",
              generatedAt:
                new Date().toISOString(),
              candidateRevision:
                process.env
                  .MEDIAPILOT_SCALE_CANDIDATE_REVISION ??
                null,
              dependencies: {
                postgresqlPoolMaximum: 5,
                redis:
                  "disposable redis:7.2.14 container",
              },
              outage: {
                mechanism: "docker kill --signal STOP",
                commandBoundMs: 100,
                elapsedMs:
                  outageElapsedMs,
                assertedBoundMs: 1_000,
                batchSelected: 5,
                redisAdmissionCalls: 1,
                batchDeferred: 5,
                batchFailed: 0,
              },
              postgresqlDuringOutage: {
                poolTotal:
                  pool.totalCount,
                poolIdle:
                  pool.idleCount,
                poolWaiting:
                  pool.waitingCount,
                backendState:
                  duringOutage.state,
                transactionStartedAt:
                  duringOutage.xact_start,
                advisoryLocks:
                  Number(
                    duringOutage
                      .advisory_locks,
                  ),
              },
              shutdownDuringOutage: {
                elapsedMs:
                  outageShutdownElapsedMs,
                assertedBoundMs: 1_000,
              },
              recovery: {
                concurrentPublishers: 2,
                durableAttemptsBefore: 1,
                durableAttemptsAfter: 1,
                finalJobAttemptStatus:
                  "COMPLETED",
                finalStepRunStatus:
                  "SUCCEEDED",
                handlerExecutions:
                  handler.calls,
                finalWaiting: 0,
                finalActive: 0,
                bullMqJobsAcrossAllStates:
                  finalJobs.length,
                bullMqAttempts: 1,
                bullMqAttemptsMade:
                  finalJobs[0]?.attemptsMade,
              },
              classification:
                "REDIS_OUTAGE_RUNTIME_BOUNDARY_NOT_PRODUCTION_PASS",
              retainedGovernance: {
                admissionCeiling: 64,
                recommendedConcurrency: 2,
                postgresqlRetryAuthority:
                  true,
              },
            },
            null,
            2,
          ) + "\n",
          "utf8",
        );
      }
    }
    finally {
      if (
        containerCreated &&
        containerPaused
      ) {
        await docker([
          "kill",
          "--signal",
          "CONT",
          containerName,
        ]).catch(() => undefined);
      }
      await worker?.close()
        .catch(() => undefined);
      await recoveryPublisherA?.close()
        .catch(() => undefined);
      await recoveryPublisherB?.close()
        .catch(() => undefined);
      await outagePublisher?.close()
        .catch(() => undefined);
      if (inspectionQueue) {
        await inspectionQueue.obliterate({
          force: true,
        }).catch(() => undefined);
        await inspectionQueue.close()
          .catch(() => undefined);
      }
      if (containerCreated) {
        await docker([
          "rm",
          "--force",
          containerName,
        ]).catch(() => undefined);
      }
      await resetDatabase(pool)
        .catch(() => undefined);
      await inspectionPool.end();
      await pool.end();
    }
  },
);
