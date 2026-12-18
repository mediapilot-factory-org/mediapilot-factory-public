import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { cpus, freemem, hostname, platform, release, totalmem } from "node:os";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";

import {
  PRE_S11_STEP_QUEUE_NAME,
  ReconstructStepJobs,
  type StepHandler,
} from "@mediapilot/application";
import { createStepJobV1, type StepJobV1 } from "@mediapilot/contracts";
import {
  PostgresStepJobRecoveryRepository,
  PostgresStepWorkerRepository,
  createDatabasePool,
  seedPilotProfile,
} from "@mediapilot/db";
import { Queue, type Job } from "bullmq";

import { PILOT_FIXTURES } from "../../../packages/db/src/seed/pilot-fixtures.js";
import {
  BullMqPreS11StepWorker,
  BullMqStepJobQueueRegistry,
  BullMqStepJobRecoveryPublisher,
  ExecuteStepJobFactory,
  PostgresStepJobAdmissionCoordinator,
  StepJobHandlerRegistry,
  parseRedisConnection,
} from "../src/index.js";

type Pool = ReturnType<typeof createDatabasePool>;
interface ReleasablePoolClient {
  release(): void;
}

const scaleTestsEnabled = process.env.MEDIAPILOT_SCALE_TESTS === "1";
const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
const scaleTest = scaleTestsEnabled ? test : test.skip;

if (scaleTestsEnabled && (!databaseUrl || !redisUrl)) {
  throw new Error(
    "DATABASE_URL and REDIS_URL are required when MEDIAPILOT_SCALE_TESTS=1.",
  );
}

if (scaleTestsEnabled && databaseUrl) {
  const databaseName = new URL(databaseUrl).pathname.replace(/^\//u, "");
  if (!databaseName.toLowerCase().includes("test")) {
    throw new Error("Scale proof refuses a PostgreSQL database without 'test' in its name.");
  }
}

interface FlushableRedisClient {
  flushdb(): Promise<unknown>;
  info(section: string): Promise<string>;
  ping(): Promise<string>;
}

interface PreparedScaleJob {
  readonly jobAttemptId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly stepJob: StepJobV1;
}

interface LoadSample {
  readonly elapsedMs: number;
  readonly waiting: number;
  readonly active: number;
  readonly delayed: number;
  readonly failed: number;
  readonly oldestWaitingAgeMs: number;
  readonly poolTotal: number;
  readonly poolIdle: number;
  readonly poolWaiting: number;
  readonly databaseProbeLatencyMs: number;
  readonly redisProbeLatencyMs: number;
  readonly rssBytes: number;
  readonly heapUsedBytes: number;
}

interface ScenarioResult {
  readonly name: string;
  readonly workload: "SYNTHETIC_RUNTIME_BOUNDARY_NOT_PRODUCTION_PASS";
  readonly jobCount: number;
  readonly workerCount: number;
  readonly workerConcurrencies: readonly number[];
  readonly syntheticHandlerDurationMs: number;
  readonly elapsedMs: number;
  readonly throughputJobsPerSecond: number;
  readonly queueLatencyMs: Readonly<{
    minimum: number;
    p50: number;
    p95: number;
    p99: number;
    maximum: number;
  }>;
  readonly processingLatencyMs: Readonly<{
    minimum: number;
    p50: number;
    p95: number;
    p99: number;
    maximum: number;
  }>;
  readonly queue: Readonly<{
    maximumWaiting: number;
    maximumActive: number;
    maximumDelayed: number;
    maximumFailed: number;
    maximumOldestWaitingAgeMs: number;
    finalWaiting: number;
    finalActive: number;
    finalDelayed: number;
    finalFailed: number;
  }>;
  readonly database: Readonly<{
    poolMaximum: 5;
    maximumTotal: number;
    minimumIdle: number;
    maximumWaiting: number;
    probeLatencyP95Ms: number;
    probeLatencyMaximumMs: number;
  }>;
  readonly redis: Readonly<{
    probeLatencyP95Ms: number;
    probeLatencyMaximumMs: number;
  }>;
  readonly process: Readonly<{
    cpuCorePercent: number;
    peakRssBytes: number;
    peakHeapUsedBytes: number;
  }>;
  readonly handlerMaximumInFlight: number;
  readonly duplicateHandlerExecutions: number;
  readonly duplicateJobAttemptIdentities: number;
  readonly succeededStepRuns: number;
  readonly admission: Readonly<{
    limit: 64;
    deferredAttempts: number;
    deferredJobs: number;
    maximumAdmitted: number;
  }>;
  readonly restart?: Readonly<{
    completedBeforeRestart: number;
    waitingAtRestart: number;
  }>;
  readonly saturation?: Readonly<{
    heldConnections: 5;
    holdDurationMs: number;
    observedPoolWaiters: number;
  }>;
}

class SyntheticRuntimeBoundaryHandler implements StepHandler {
  private active = 0;
  public maximumActive = 0;
  public readonly calls = new Map<string, number>();

  public constructor(private readonly durationMs: number) {}

  public async execute(input: Parameters<StepHandler["execute"]>[0]) {
    this.calls.set(
      input.stepRun.id,
      (this.calls.get(input.stepRun.id) ?? 0) + 1,
    );
    this.active += 1;
    this.maximumActive = Math.max(this.maximumActive, this.active);
    try {
      await delay(this.durationMs, input.signal);
      return {
        outputRef: Object.freeze({
          proofKind: "SYNTHETIC_RUNTIME_BOUNDARY_NOT_PRODUCTION_PASS",
          stepRunId: input.stepRun.id,
        }),
      };
    }
    finally {
      this.active -= 1;
    }
  }
}

function delay(durationMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) return Promise.resolve();
  return new Promise((done) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      done();
    };
    const timer = setTimeout(finish, durationMs);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

function requireRedisClient(value: unknown): FlushableRedisClient {
  if (
    value === null ||
    typeof value !== "object" ||
    typeof Reflect.get(value, "flushdb") !== "function" ||
    typeof Reflect.get(value, "info") !== "function" ||
    typeof Reflect.get(value, "ping") !== "function"
  ) {
    throw new Error("The scale proof requires a flushable Redis test client.");
  }
  return value as FlushableRedisClient;
}

function percentile(values: readonly number[], ratio: number): number {
  if (values.length < 1) return 0;
  const ordered = [...values].sort((left, right) => left - right);
  const index = Math.min(
    ordered.length - 1,
    Math.max(0, Math.ceil(ordered.length * ratio) - 1),
  );
  return ordered[index] ?? 0;
}

function distribution(values: readonly number[]) {
  return Object.freeze({
    minimum: values.length === 0 ? 0 : Math.min(...values),
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    p99: percentile(values, 0.99),
    maximum: values.length === 0 ? 0 : Math.max(...values),
  });
}

function maximum(samples: readonly LoadSample[], select: (sample: LoadSample) => number): number {
  return samples.length === 0 ? 0 : Math.max(...samples.map(select));
}

function minimum(samples: readonly LoadSample[], select: (sample: LoadSample) => number): number {
  return samples.length === 0 ? 0 : Math.min(...samples.map(select));
}

async function prepareJobs(
  pool: Pool,
  repository: PostgresStepJobRecoveryRepository,
  count: number,
): Promise<readonly PreparedScaleJob[]> {
  const jobs: PreparedScaleJob[] = [];
  for (let index = 0; index < count; index += 1) {
    const storyId = randomUUID();
    const productionRunId = randomUUID();
    const workflowRunId = randomUUID();
    const stepRunId = randomUUID();
    const correlationId = randomUUID();
    await pool.query(
      `
        INSERT INTO stories (
          id, workspace_id, channel_profile_id, title, angle, audience,
          summary, promise, why_now, viewer_value, status, risk_level, facts_version
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'DRAFT', 'LOW', 1)
      `,
      [
        storyId,
        PILOT_FIXTURES.workspace.id,
        PILOT_FIXTURES.channelProfile.id,
        `SCALE-001 synthetic runtime story ${storyId}`,
        "Runtime-boundary load evidence only",
        "SCALE-001 test operator",
        "Synthetic story used only to satisfy production-run identity invariants.",
        "Exercise the durable runtime boundary without claiming production output.",
        "A bounded pre-S11 scale proof is required before S11.",
        "Measured queue, worker, PostgreSQL, and Redis behavior.",
      ],
    );
    await pool.query(
      `
        INSERT INTO production_runs (
          id, workspace_id, story_id, channel_profile_id, format_type,
          status, strategy_version_id, template_version_id, requested_by
        )
        VALUES ($1, $2, $3, $4, 'YOUTUBE_LONG', 'RUNNING', $5, $6, $7)
      `,
      [
        productionRunId,
        PILOT_FIXTURES.workspace.id,
        storyId,
        PILOT_FIXTURES.channelProfile.id,
        randomUUID(),
        randomUUID(),
        PILOT_FIXTURES.owner.id,
      ],
    );
    await pool.query(
      `
        INSERT INTO workflow_runs (
          id, workspace_id, workflow_definition_id, production_run_id,
          status, current_stage, correlation_id, started_at
        )
        VALUES ($1, $2, $3, $4, 'RUNNING', 'editorial.ensure_story', $5, now())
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
      `UPDATE production_runs SET workflow_run_id = $2 WHERE id = $1`,
      [productionRunId, workflowRunId],
    );
    await pool.query(
      `
        INSERT INTO step_runs (
          id, workflow_run_id, step_key, status, max_attempts, input_ref
        )
        VALUES ($1, $2, 'editorial.ensure_story', 'QUEUED', 3, $3::jsonb)
      `,
      [stepRunId, workflowRunId, { syntheticScaleProof: true }],
    );
    const stepJob = createStepJobV1({
      queueName: PRE_S11_STEP_QUEUE_NAME,
      jobType: "editorial.ensure_story",
      stepKey: "editorial.ensure_story",
      workspaceId: PILOT_FIXTURES.workspace.id,
      workflowRunId,
      stepRunId,
      resourceId: storyId,
      attemptNumber: 1,
      correlationId,
      idempotencyKey: `step:${stepRunId}`,
    });
    const persisted = await repository.persistQueued({
      stepRunId,
      jobId: stepJob.jobId,
      queueName: PRE_S11_STEP_QUEUE_NAME,
      attemptNumber: 1,
      jobPayload: { ...stepJob },
    });
    jobs.push(Object.freeze({
      jobAttemptId: persisted.jobAttemptId,
      productionRunId,
      workflowRunId,
      stepRunId,
      stepJob,
    }));
  }
  return Object.freeze(jobs);
}

async function cleanPreparedJobs(
  pool: Pool,
  jobs: readonly PreparedScaleJob[],
): Promise<void> {
  if (jobs.length === 0) return;
  const stepRunIds = jobs.map((job) => job.stepRunId);
  await pool.query("DELETE FROM job_attempts WHERE step_run_id = ANY($1::uuid[])", [stepRunIds]);
  await pool.query("DELETE FROM step_runs WHERE id = ANY($1::uuid[])", [stepRunIds]);
}

async function countSucceeded(pool: Pool, jobs: readonly PreparedScaleJob[]): Promise<number> {
  const result = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM step_runs WHERE id = ANY($1::uuid[]) AND status = 'SUCCEEDED'",
    [jobs.map((job) => job.stepRunId)],
  );
  return Number(result.rows[0]?.count ?? "0");
}

async function waitFor(
  condition: () => Promise<boolean>,
  timeoutMs: number,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (await condition()) return;
    await delay(20);
  }
  throw new Error(`Scale scenario did not converge within ${timeoutMs}ms.`);
}

async function sampleLoad(
  pool: Pool,
  queue: Queue<StepJobV1>,
  redis: FlushableRedisClient,
  startedAt: number,
): Promise<LoadSample> {
  const oldest = await queue.getJobs(["waiting"], 0, 0, true) as Job<StepJobV1>[];
  const oldestTimestamp = oldest[0]?.timestamp;
  const databaseStartedAt = performance.now();
  await pool.query("SELECT 1");
  const databaseProbeLatencyMs = performance.now() - databaseStartedAt;
  const redisStartedAt = performance.now();
  await redis.ping();
  const redisProbeLatencyMs = performance.now() - redisStartedAt;
  const [waiting, active, delayed, failed] = await Promise.all([
    queue.getWaitingCount(),
    queue.getActiveCount(),
    queue.getDelayedCount(),
    queue.getFailedCount(),
  ]);
  const memory = process.memoryUsage();
  return Object.freeze({
    elapsedMs: performance.now() - startedAt,
    waiting,
    active,
    delayed,
    failed,
    oldestWaitingAgeMs: oldestTimestamp === undefined
      ? 0
      : Math.max(0, Date.now() - oldestTimestamp),
    poolTotal: pool.totalCount,
    poolIdle: pool.idleCount,
    poolWaiting: pool.waitingCount,
    databaseProbeLatencyMs,
    redisProbeLatencyMs,
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
  });
}

function createWorker(
  pool: Pool,
  connection: ReturnType<typeof parseRedisConnection>,
  handler: StepHandler,
  concurrency: number,
  queueLatencies: number[],
  processingLatencies: number[],
): BullMqPreS11StepWorker {
  return new BullMqPreS11StepWorker(
    new StepJobHandlerRegistry([{
      jobType: "editorial.ensure_story",
      stepKey: "editorial.ensure_story",
      handler,
    }]),
    new ExecuteStepJobFactory(
      new PostgresStepWorkerRepository(pool),
      { leaseDurationMs: 5_000, heartbeatIntervalMs: 1_000 },
    ),
    {
      connection,
      concurrency,
      workerId: `scale-proof-${concurrency}-${randomUUID()}`,
      onStarted(telemetry) {
        if (telemetry.queueLatencyMs !== undefined) {
          queueLatencies.push(telemetry.queueLatencyMs);
        }
      },
      onResult(_result, telemetry) {
        processingLatencies.push(telemetry.processingLatencyMs);
      },
    },
  );
}

async function runScenario(input: Readonly<{
  name: string;
  pool: Pool;
  queue: Queue<StepJobV1>;
  redis: FlushableRedisClient;
  publisher: BullMqStepJobRecoveryPublisher;
  repository: PostgresStepJobRecoveryRepository;
  connection: ReturnType<typeof parseRedisConnection>;
  jobCount: number;
  workerConcurrencies: readonly number[];
  handlerDurationMs: number;
  pacedPublishIntervalMs?: number;
  restartAfterCompleted?: number;
  holdPoolConnectionsMs?: number;
}>): Promise<ScenarioResult> {
  const jobs = await prepareJobs(input.pool, input.repository, input.jobCount);
  const handler = new SyntheticRuntimeBoundaryHandler(input.handlerDurationMs);
  const queueLatencies: number[] = [];
  const processingLatencies: number[] = [];
  const samples: LoadSample[] = [];
  const cpuStart = process.cpuUsage();
  const startedAt = performance.now();
  let sampling = true;
  let restartEvidence: ScenarioResult["restart"];
  let saturationEvidence: ScenarioResult["saturation"];
  let workers: BullMqPreS11StepWorker[] = [];
  let heldClients: ReleasablePoolClient[] = [];
  let poolWaitingMaximum = 0;
  let deferredAdmissionAttempts = 0;
  const deferredJobIds =
    new Set<string>();
  const poolGauge = setInterval(() => {
    poolWaitingMaximum = Math.max(poolWaitingMaximum, input.pool.waitingCount);
  }, 5);

  const publish = async (
    job: PreparedScaleJob,
  ): Promise<"PUBLISHED" | "DEFERRED"> => {
    const outcome =
      await input.publisher.publish({
      jobAttemptId: job.jobAttemptId,
      jobId: job.stepJob.jobId,
      queueName: PRE_S11_STEP_QUEUE_NAME,
      jobPayload: { ...job.stepJob },
      reason: "QUEUED_ATTEMPT",
    });
    if (outcome === "DEFERRED") {
      deferredAdmissionAttempts += 1;
    }
    return outcome;
  };
  const drainDeferredAdmission = async (
    initiallyDeferred:
      readonly PreparedScaleJob[],
  ): Promise<void> => {
    let deferred = [...initiallyDeferred];
    while (deferred.length > 0) {
      await delay(5_000);
      const next: PreparedScaleJob[] = [];
      for (
        const [index, job]
        of deferred.entries()
      ) {
        if (await publish(job) === "DEFERRED") {
          const stillDeferred =
            deferred.slice(index);
          for (
            const pendingJob
            of stillDeferred
          ) {
            deferredJobIds.add(
              pendingJob.stepJob.jobId,
            );
          }
          next.push(...stillDeferred);
          break;
        }
      }
      deferred = next;
    }
  };
  const startWorkers = async (): Promise<void> => {
    workers = input.workerConcurrencies.map((concurrency) => createWorker(
      input.pool,
      input.connection,
      handler,
      concurrency,
      queueLatencies,
      processingLatencies,
    ));
    await Promise.all(workers.map(async (worker) => worker.start()));
  };
  const sampleLoop = (async () => {
    while (sampling) {
      try {
        samples.push(await sampleLoad(
          input.pool,
          input.queue,
          input.redis,
          startedAt,
        ));
      }
      catch {
        // Dependency degradation is reflected by the missing sample and by
        // the independent pool-wait gauge; the scenario still must recover.
      }
      if (sampling) await delay(50);
    }
  })();

  try {
    if (input.holdPoolConnectionsMs !== undefined) {
      heldClients = await Promise.all(
        Array.from({ length: 5 }, async () => input.pool.connect()),
      );
    }

    const deferred: PreparedScaleJob[] = [];
    if (input.pacedPublishIntervalMs === undefined) {
      for (
        const [index, job]
        of jobs.entries()
      ) {
        if (await publish(job) === "DEFERRED") {
          const notAdmitted =
            jobs.slice(index);
          for (
            const pendingJob
            of notAdmitted
          ) {
            deferredJobIds.add(
              pendingJob.stepJob.jobId,
            );
          }
          deferred.push(...notAdmitted);
          break;
        }
      }
      await startWorkers();
    }
    else {
      await startWorkers();
      for (
        const [index, job]
        of jobs.entries()
      ) {
        if (await publish(job) === "DEFERRED") {
          const notAdmitted =
            jobs.slice(index);
          for (
            const pendingJob
            of notAdmitted
          ) {
            deferredJobIds.add(
              pendingJob.stepJob.jobId,
            );
          }
          deferred.push(...notAdmitted);
          break;
        }
        await delay(input.pacedPublishIntervalMs);
      }
    }

    if (input.holdPoolConnectionsMs !== undefined) {
      await delay(input.holdPoolConnectionsMs);
      const observedPoolWaiters = poolWaitingMaximum;
      for (const client of heldClients) client.release();
      heldClients = [];
      saturationEvidence = Object.freeze({
        heldConnections: 5,
        holdDurationMs: input.holdPoolConnectionsMs,
        observedPoolWaiters,
      });
    }

    await drainDeferredAdmission(
      deferred,
    );

    if (input.restartAfterCompleted !== undefined) {
      await waitFor(
        async () => await countSucceeded(input.pool, jobs) >= input.restartAfterCompleted!,
        30_000,
      );
      await Promise.all(workers.map(async (worker) => worker.close()));
      workers = [];
      const completedBeforeRestart = await countSucceeded(input.pool, jobs);
      const waitingAtRestart = await input.queue.getWaitingCount();
      restartEvidence = Object.freeze({ completedBeforeRestart, waitingAtRestart });
      await startWorkers();
    }

    await waitFor(
      async () => await countSucceeded(input.pool, jobs) === jobs.length,
      Math.max(30_000, input.jobCount * input.handlerDurationMs * 4),
    );
    await waitFor(
      async () =>
        await input.queue.getWaitingCount() === 0 &&
        await input.queue.getActiveCount() === 0,
      10_000,
    );
  }
  finally {
    for (const client of heldClients) client.release();
    await Promise.allSettled(workers.map(async (worker) => worker.close()));
    sampling = false;
    clearInterval(poolGauge);
    await sampleLoop;
  }

  const elapsedMs = performance.now() - startedAt;
  const cpu = process.cpuUsage(cpuStart);
  const succeededStepRuns = await countSucceeded(input.pool, jobs);
  const duplicateAttempts = await input.pool.query<{ count: string }>(
    `
      SELECT count(*)::text AS count
      FROM (
        SELECT step_run_id, attempt_number
        FROM job_attempts
        WHERE step_run_id = ANY($1::uuid[])
        GROUP BY step_run_id, attempt_number
        HAVING count(*) > 1
      ) AS duplicates
    `,
    [jobs.map((job) => job.stepRunId)],
  );
  const finalWaiting = await input.queue.getWaitingCount();
  const finalActive = await input.queue.getActiveCount();
  const finalDelayed = await input.queue.getDelayedCount();
  const finalFailed = await input.queue.getFailedCount();
  const duplicateHandlerExecutions = [...handler.calls.values()]
    .filter((count) => count > 1)
    .reduce((sum, count) => sum + count - 1, 0);
  const result: ScenarioResult = Object.freeze({
    name: input.name,
    workload: "SYNTHETIC_RUNTIME_BOUNDARY_NOT_PRODUCTION_PASS",
    jobCount: jobs.length,
    workerCount: input.workerConcurrencies.length,
    workerConcurrencies: Object.freeze([...input.workerConcurrencies]),
    syntheticHandlerDurationMs: input.handlerDurationMs,
    elapsedMs,
    throughputJobsPerSecond: jobs.length / (elapsedMs / 1_000),
    queueLatencyMs: distribution(queueLatencies),
    processingLatencyMs: distribution(processingLatencies),
    queue: Object.freeze({
      maximumWaiting: maximum(samples, (sample) => sample.waiting),
      maximumActive: maximum(samples, (sample) => sample.active),
      maximumDelayed: maximum(samples, (sample) => sample.delayed),
      maximumFailed: maximum(samples, (sample) => sample.failed),
      maximumOldestWaitingAgeMs: maximum(samples, (sample) => sample.oldestWaitingAgeMs),
      finalWaiting,
      finalActive,
      finalDelayed,
      finalFailed,
    }),
    database: Object.freeze({
      poolMaximum: 5,
      maximumTotal: maximum(samples, (sample) => sample.poolTotal),
      minimumIdle: minimum(samples, (sample) => sample.poolIdle),
      maximumWaiting: Math.max(
        poolWaitingMaximum,
        maximum(samples, (sample) => sample.poolWaiting),
      ),
      probeLatencyP95Ms: percentile(
        samples.map((sample) => sample.databaseProbeLatencyMs),
        0.95,
      ),
      probeLatencyMaximumMs: maximum(samples, (sample) => sample.databaseProbeLatencyMs),
    }),
    redis: Object.freeze({
      probeLatencyP95Ms: percentile(
        samples.map((sample) => sample.redisProbeLatencyMs),
        0.95,
      ),
      probeLatencyMaximumMs: maximum(samples, (sample) => sample.redisProbeLatencyMs),
    }),
    process: Object.freeze({
      cpuCorePercent: ((cpu.user + cpu.system) / 1_000) / elapsedMs * 100,
      peakRssBytes: maximum(samples, (sample) => sample.rssBytes),
      peakHeapUsedBytes: maximum(samples, (sample) => sample.heapUsedBytes),
    }),
    handlerMaximumInFlight: handler.maximumActive,
    duplicateHandlerExecutions,
    duplicateJobAttemptIdentities: Number(duplicateAttempts.rows[0]?.count ?? "0"),
    succeededStepRuns,
    admission: Object.freeze({
      limit: 64,
      deferredAttempts:
        deferredAdmissionAttempts,
      deferredJobs:
        deferredJobIds.size,
      maximumAdmitted: maximum(
        samples,
        (sample) =>
          sample.waiting +
          sample.active +
          sample.delayed,
      ),
    }),
    ...(restartEvidence === undefined ? {} : { restart: restartEvidence }),
    ...(saturationEvidence === undefined ? {} : { saturation: saturationEvidence }),
  });
  assert.equal(result.succeededStepRuns, jobs.length);
  assert.equal(result.duplicateHandlerExecutions, 0);
  assert.equal(result.duplicateJobAttemptIdentities, 0);
  assert.equal(result.queue.finalWaiting, 0);
  assert.equal(result.queue.finalActive, 0);
  assert.ok(
    result.admission.maximumAdmitted <=
      result.admission.limit,
  );
  await cleanPreparedJobs(input.pool, jobs);
  await input.redis.flushdb();
  return result;
}

scaleTest(
  "SCALE-001 traverses PostgreSQL, BullMQ, the real worker, saturation, recovery, and restart reproducibly",
  { timeout: 180_000 },
  async () => {
    if (!databaseUrl || !redisUrl) throw new Error("Scale proof environment is absent.");
    const pool = createDatabasePool({ connectionString: databaseUrl, maxConnections: 5 });
    const connection = parseRedisConnection(redisUrl);
    const queue = new Queue<StepJobV1>(PRE_S11_STEP_QUEUE_NAME, { connection });
    const redis = requireRedisClient(await queue.client);
    const registry = new BullMqStepJobQueueRegistry(connection);
    const publisher = new BullMqStepJobRecoveryPublisher(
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
    const repository = new PostgresStepJobRecoveryRepository(pool);
    const results: ScenarioResult[] = [];

    try {
      const pilotWorkspace = await pool.query(
        "SELECT 1 FROM workspaces WHERE id = $1",
        [PILOT_FIXTURES.workspace.id],
      );
      if (pilotWorkspace.rowCount === 0) {
        await seedPilotProfile({ connectionString: databaseUrl });
      }
      await redis.flushdb();
      const common = { pool, queue, redis, publisher, repository, connection };
      results.push(await runScenario({
        ...common,
        name: "baseline-single",
        jobCount: 1,
        workerConcurrencies: [1],
        handlerDurationMs: 25,
      }));
      for (const concurrency of [1, 2, 4, 8]) {
        results.push(await runScenario({
          ...common,
          name: `progressive-c${concurrency}`,
          jobCount: concurrency * 16,
          workerConcurrencies: [concurrency],
          handlerDurationMs: 25,
        }));
      }
      results.push(await runScenario({
        ...common,
        name: "multi-worker-2x2",
        jobCount: 64,
        workerConcurrencies: [2, 2],
        handlerDurationMs: 25,
      }));
      results.push(await runScenario({
        ...common,
        name: "burst-backlog",
        jobCount: 64,
        workerConcurrencies: [2],
        handlerDurationMs: 75,
      }));
      results.push(await runScenario({
        ...common,
        name: "sustained-paced-10s",
        jobCount: 100,
        workerConcurrencies: [2],
        handlerDurationMs: 50,
        pacedPublishIntervalMs: 100,
      }));
      results.push(await runScenario({
        ...common,
        name: "controlled-db-pool-saturation",
        jobCount: 16,
        workerConcurrencies: [4],
        handlerDurationMs: 25,
        holdPoolConnectionsMs: 500,
      }));
      results.push(await runScenario({
        ...common,
        name: "restart-with-backlog",
        jobCount: 40,
        workerConcurrencies: [2],
        handlerDurationMs: 75,
        restartAfterCompleted: 6,
      }));

      const recoveryJobs = await prepareJobs(pool, repository, 32);
      for (const job of recoveryJobs) {
        await publisher.publish({
          jobAttemptId: job.jobAttemptId,
          jobId: job.stepJob.jobId,
          queueName: PRE_S11_STEP_QUEUE_NAME,
          jobPayload: { ...job.stepJob },
          reason: "QUEUED_ATTEMPT",
        });
      }
      assert.equal(await queue.getWaitingCount(), 32);
      await redis.flushdb();
      assert.equal(await queue.getWaitingCount(), 0);
      const reconstructed = await new ReconstructStepJobs(repository, publisher).execute({
        batchSize: 50,
        now: new Date(),
      });
      assert.deepEqual(reconstructed, {
        selectedCount: 32,
        publishedCount: 32,
        deferredCount: 0,
        failedCount: 0,
      });
      assert.equal(await queue.getWaitingCount(), 32);
      await cleanPreparedJobs(pool, recoveryJobs);
      await redis.flushdb();

      const postgresVersion = await pool.query<{ server_version: string }>(
        "SHOW server_version",
      );
      const redisInfo = await redis.info("server");
      const redisVersion = /^redis_version:(.+)$/mu.exec(redisInfo)?.[1]?.trim() ?? "UNKNOWN";
      const evidence = Object.freeze({
        schemaVersion: "s10bis-018-scale-proof.v1",
        generatedAt: new Date().toISOString(),
        candidateRevision: process.env.MEDIAPILOT_SCALE_CANDIDATE_REVISION ?? null,
        candidateLimitation: process.env.MEDIAPILOT_SCALE_CANDIDATE_REVISION === undefined
          ? "No committed candidate revision exists because this audit session forbids commits."
          : null,
        environment: Object.freeze({
          hostname: hostname(),
          platform: platform(),
          release: release(),
          node: process.version,
          cpuModel: cpus()[0]?.model ?? "UNKNOWN",
          logicalCpuCount: cpus().length,
          totalMemoryBytes: totalmem(),
          freeMemoryBytesAtReport: freemem(),
          postgres: postgresVersion.rows[0]?.server_version ?? "UNKNOWN",
          redis: redisVersion,
          databasePoolMaximum: 5,
        }),
        workload: Object.freeze({
          kind: "SYNTHETIC_RUNTIME_BOUNDARY_NOT_PRODUCTION_PASS",
          boundaries: Object.freeze([
            "StepJobV1",
            "PostgresStepJobRecoveryRepository",
            "BullMqStepJobRecoveryPublisher",
            "BullMqPreS11StepWorker",
            "ExecuteStepJob",
            "PostgresStepWorkerRepository",
          ]),
          explicitExclusions: Object.freeze([
            "production handler success",
            "paid OpenAI load",
            "paid Google TTS load",
            "end-to-end PRE-S11 acceptance",
          ]),
        }),
        scenarios: Object.freeze(results),
        redisLossRecovery: Object.freeze({
          queuedBeforeLoss: 32,
          queuedAfterFlush: 0,
          ...reconstructed,
          queuedAfterReconstruction: 32,
          businessExecutionPerformed: false,
        }),
      });
      const evidencePath = process.env.MEDIAPILOT_SCALE_EVIDENCE_PATH ??
        resolve(process.cwd(), "../../docs/evidence/s10bis-018/scale-proof.json");
      await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
    }
    finally {
      await redis.flushdb().catch(() => undefined);
      await publisher.close();
      await queue.close();
      await pool.end();
    }
  },
);
