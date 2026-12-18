import assert from "node:assert/strict";
import {
  execFile as execFileCallback,
} from "node:child_process";
import {
  randomUUID,
} from "node:crypto";
import {
  mkdtemp,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  tmpdir,
} from "node:os";
import {
  join,
} from "node:path";
import {
  performance,
} from "node:perf_hooks";
import test from "node:test";
import {
  promisify,
} from "node:util";

import {
  Queue,
} from "bullmq";

import {
  BullMqRuntimeQueueProbe,
  RuntimeMetrics,
  RuntimeTelemetrySampler,
  createTelemetryRedisConnection,
  parseRedisConnection,
  type RuntimeQueueProbe,
} from "../src/index.js";

const execFile = promisify(
  execFileCallback,
);
const enabled =
  process.env.MEDIAPILOT_REDIS_TESTS === "1";
const integrationTest =
  enabled ? test : test.skip;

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

async function waitFor(
  operation: () => Promise<boolean>,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!await operation()) {
    if (Date.now() >= deadline) {
      throw new Error(
        "Timed out waiting for Redis telemetry restoration.",
      );
    }
    await new Promise<void>(
      (resolve) => setTimeout(resolve, 50),
    );
  }
}

integrationTest(
  "real Redis loss keeps telemetry bounded, abortable, and observable after restoration",
  {
    timeout: 30_000,
  },
  async () => {
    const containerName =
      "mpf-telemetry-" + randomUUID();
    const queueName =
      "telemetry-fault-" + randomUUID();
    const scratchRoot =
      await mkdtemp(
        join(
          tmpdir(),
          "mpf-telemetry-redis-",
        ),
      );
    let containerCreated = false;
    let containerPaused = false;
    let sampler:
      RuntimeTelemetrySampler |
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
      const queue =
        new Queue(
          queueName,
          {
            connection:
              createTelemetryRedisConnection(
                parseRedisConnection(
                  redisUrl,
                ),
                100,
              ),
          },
        );
      queue.on(
        "error",
        () => undefined,
      );
      let activeProbeOperations = 0;
      let maximumProbeOperations = 0;
      let successfulProbeOperations = 0;
      const bullMqProbe =
        new BullMqRuntimeQueueProbe(
          queue,
        );
      const track = async <T>(
        operation: () => Promise<T>,
      ): Promise<T> => {
        activeProbeOperations += 1;
        maximumProbeOperations =
          Math.max(
            maximumProbeOperations,
            activeProbeOperations,
          );
        try {
          const value = await operation();
          successfulProbeOperations += 1;
          return value;
        }
        finally {
          activeProbeOperations -= 1;
        }
      };
      const probe: RuntimeQueueProbe = {
        name: queueName,
        async getWaitingCount() {
          return await track(
            async () =>
              await queue.getWaitingCount(),
          );
        },
        async getActiveCount() {
          return await track(
            async () =>
              await queue.getActiveCount(),
          );
        },
        async getDelayedCount() {
          return await track(
            async () =>
              await queue.getDelayedCount(),
          );
        },
        async getFailedCount() {
          return await track(
            async () =>
              await queue.getFailedCount(),
          );
        },
        async getJobs(
          _types,
          start,
          end,
          ascending,
        ) {
          return await track(
            async () =>
              await queue.getJobs(
                "waiting",
                start,
                end,
                ascending,
              ),
          );
        },
        async resetAfterFailure() {
          await bullMqProbe
            .resetAfterFailure();
        },
        async disconnect() {
          await bullMqProbe.disconnect();
        },
        async close() {
          await bullMqProbe.close();
        },
      };
      const metrics =
        new RuntimeMetrics();
      sampler =
        new RuntimeTelemetrySampler(
          metrics,
          {
            queues: [probe],
            databasePool: {
              totalCount: 0,
              idleCount: 0,
              waitingCount: 0,
            },
            databasePoolMaximum: 5,
            scratchRoot,
          },
        );

      await queue.waitUntilReady();
      await queue.add(
        "probe",
        { proof: true },
        {
          jobId:
            "telemetry-proof-job",
          attempts: 1,
        },
      );
      await sampler.sample();
      assert.match(
        metrics.render(),
        /state="waiting"\} 1/u,
      );

      await docker([
        "kill",
        "--signal",
        "STOP",
        containerName,
      ]);
      containerPaused = true;
      const unavailableStarted =
        performance.now();
      for (let sample = 0; sample < 3; sample += 1) {
        await sampler.sample();
      }
      const unavailableElapsed =
        performance.now() -
        unavailableStarted;

      assert.ok(
        unavailableElapsed < 1_000,
        "Redis telemetry must fail within the configured bound.",
      );
      assert.equal(
        activeProbeOperations,
        0,
      );
      assert.ok(
        maximumProbeOperations <= 5,
        "One queue snapshot has exactly five concurrent probe operations.",
      );
      assert.match(
        metrics.render(),
        /mediapilot_telemetry_collection_failures_total 3/u,
      );

      const successesBeforeRestore =
        successfulProbeOperations;
      await docker([
        "kill",
        "--signal",
        "CONT",
        containerName,
      ]);
      containerPaused = false;
      await waitFor(
        async () => {
          await sampler!.sample();
          return (
            successfulProbeOperations >
            successesBeforeRestore
          );
        },
        5_000,
      );
      assert.match(
        metrics.render(),
        /state="waiting"\} 1/u,
      );

      await docker([
        "kill",
        "--signal",
        "STOP",
        containerName,
      ]);
      containerPaused = true;
      const abortController =
        new AbortController();
      let shutdownReached = false;
      const schedulerLoop = (async () => {
        try {
          await sampler!.run(
            abortController.signal,
            100,
          );
        }
        finally {
          shutdownReached = true;
        }
      })();
      await new Promise<void>(
        (resolve) => setTimeout(resolve, 25),
      );
      const abortStarted =
        performance.now();
      abortController.abort();
      await Promise.race([
        schedulerLoop,
        new Promise<never>(
          (_resolve, reject) =>
            setTimeout(
              () => reject(
                new Error(
                  "Telemetry blocked Scheduler shutdown.",
                ),
              ),
              1_000,
            ),
        ),
      ]);

      assert.ok(
        performance.now() -
          abortStarted <
          1_000,
      );
      assert.equal(
        shutdownReached,
        true,
      );
      assert.equal(
        activeProbeOperations,
        0,
      );
      const abortElapsedMs =
        performance.now() -
        abortStarted;

      const evidencePath =
        process.env
          .MEDIAPILOT_REDIS_TELEMETRY_EVIDENCE_PATH;
      if (evidencePath !== undefined) {
        await writeFile(
          evidencePath,
          JSON.stringify(
            {
              schemaVersion:
                "s10bis-018-redis-telemetry-proof.v2",
              generatedAt:
                new Date().toISOString(),
              candidateRevision:
                process.env
                  .MEDIAPILOT_SCALE_CANDIDATE_REVISION ??
                null,
              dependency:
                "disposable redis:7.2.14 container",
              probePolicy: {
                pollIntervalMs: 100,
                commandTimeoutMs: 100,
                connectTimeoutMs: 100,
                enableOfflineQueue: false,
                maxRetriesPerRequest: 0,
                reconnectAttempts:
                  "one per poll interval",
                pendingCommandPurge:
                  "disconnect(true) after a failed complete snapshot",
              },
              unavailableRedis: {
                mechanism: "docker kill --signal STOP",
                consecutiveSamples: 3,
                elapsedMs:
                  unavailableElapsed,
                boundMs: 1_000,
                telemetryFailures: 3,
                maximumConcurrentProbeOperations:
                  maximumProbeOperations,
                activeProbeOperationsAfterSamples:
                  activeProbeOperations,
              },
              restoration: {
                mechanism:
                  "docker kill --signal CONT",
                observed: true,
                waitingJobsObserved: 1,
              },
              shutdown: {
                mechanism:
                  "AbortController while Redis is paused",
                elapsedMs:
                  abortElapsedMs,
                boundMs: 1_000,
                schedulerFinallyReached:
                  shutdownReached,
                activeProbeOperationsAfterAbort:
                  activeProbeOperations,
              },
              retryAuthority: {
                bullMqAttempts: 1,
                postgresqlBusinessAuthority:
                  "unchanged",
                proof:
                  "publisher unit/integration tests and scale-proof.json",
              },
              limitations: [
                "The fault test exercises the dedicated telemetry connections, not an active production handler.",
                "Production BullMQ client shutdown outside the telemetry path remains a separate operational limitation.",
              ],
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
      await sampler?.close();
      if (containerCreated) {
        await docker([
          "rm",
          "--force",
          containerName,
        ]).catch(() => undefined);
      }
      await rm(
        scratchRoot,
        {
          recursive: true,
          force: true,
        },
      );
    }
  },
);
