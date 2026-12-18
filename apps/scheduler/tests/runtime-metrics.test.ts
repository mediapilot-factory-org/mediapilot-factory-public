import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import type {
  ObjectStorageHeadResult,
  ObjectStorageObject,
  ObjectStoragePutIfAbsentResult,
  ProductionObjectStorage,
  ProductionObjectStoragePutIfAbsentRequest,
} from "@mediapilot/application";

import { InstrumentedProductionObjectStorage } from "../src/operations/instrumented-production-object-storage.js";
import { RuntimeMetrics } from "../src/operations/runtime-metrics.js";
import {
  RuntimeTelemetrySampler,
  type RuntimeQueueProbe,
} from "../src/operations/runtime-telemetry-sampler.js";

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 1_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for telemetry test condition.");
    }
    await new Promise<void>(
      (resolve) => setTimeout(resolve, 5),
    );
  }
}

test("runtime metrics expose worker, queue, pool, provider, storage, and scratch pressure", () => {
  const metrics = new RuntimeMetrics();
  metrics.recordWorkerStarted(125);
  metrics.recordWorker(
    { outcome: "SUCCEEDED", outputRef: { artifact: "ready" } },
    40,
  );
  metrics.recordWorkerSettled();
  metrics.recordWorkerStarted(25);
  metrics.recordWorker(
    {
      outcome: "RETRY_SCHEDULED",
      errorCode: "OPENAI_RATE_LIMITED",
      retryAt: new Date("2026-08-27T12:00:00.000Z"),
    },
    10,
  );
  metrics.recordWorkerSettled();
  metrics.recordRecovery({
    selectedCount: 3,
    publishedCount: 2,
    deferredCount: 1,
    failedCount: 1,
  });
  metrics.recordAdmissionDeferral(
    "QUEUE_CAPACITY",
  );
  metrics.recordQueueSnapshot({
    queueName: "pre-s11-steps",
    waiting: 7,
    active: 2,
    delayed: 1,
    failed: 3,
    oldestWaitingAgeMs: 2_500,
  });
  metrics.recordDatabasePoolSnapshot({
    maximum: 5,
    total: 5,
    idle: 1,
    waiting: 2,
  });
  metrics.recordScratchSnapshot({
    capacityBytes: 1_000,
    freeBytes: 400,
    usedBytes: 600,
    trackedBytes: 200,
    trackedFiles: 4,
    scanTruncated: false,
  });
  metrics.recordStorageRequest("put", "success", 512);
  metrics.recordStorageRequest("head", "error");

  const rendered = metrics.render();
  assert.match(rendered, /mediapilot_worker_started_total 2/u);
  assert.match(rendered, /mediapilot_worker_completed_total 1/u);
  assert.match(rendered, /mediapilot_worker_rejected_total 1/u);
  assert.match(rendered, /mediapilot_worker_in_flight 0/u);
  assert.match(rendered, /mediapilot_worker_in_flight_maximum 1/u);
  assert.match(rendered, /mediapilot_worker_queue_latency_milliseconds_sum 150/u);
  assert.match(rendered, /mediapilot_worker_processing_latency_milliseconds_max 40/u);
  assert.match(rendered, /mediapilot_provider_limit_events_total 1/u);
  assert.match(rendered, /mediapilot_recovery_deferred_total 1/u);
  assert.match(
    rendered,
    /mediapilot_step_job_admission_deferred_total\{reason="QUEUE_CAPACITY"\} 1/u,
  );
  assert.match(
    rendered,
    /mediapilot_queue_jobs\{queue="pre-s11-steps",state="waiting"\} 7/u,
  );
  assert.match(
    rendered,
    /mediapilot_queue_oldest_waiting_age_seconds\{queue="pre-s11-steps"\} 2\.5/u,
  );
  assert.match(
    rendered,
    /mediapilot_database_pool_connections\{state="waiting"\} 2/u,
  );
  assert.match(rendered, /mediapilot_scratch_tracked_bytes 200/u);
  assert.match(rendered, /mediapilot_object_storage_produced_bytes_total 512/u);
  assert.match(
    rendered,
    /mediapilot_object_storage_requests_total\{operation="head",outcome="error"\} 1/u,
  );
});

test("telemetry samples BullMQ-compatible queue state, pool waits, and bounded scratch usage", async () => {
  const root = await mkdtemp(join(tmpdir(), "mpf-runtime-telemetry-"));
  try {
    await writeFile(join(root, "scratch.bin"), Buffer.alloc(128, 1));
    const queue: RuntimeQueueProbe = {
      name: "pre-s11-steps",
      async getWaitingCount() { return 4; },
      async getActiveCount() { return 2; },
      async getDelayedCount() { return 1; },
      async getFailedCount() { return 0; },
      async getJobs() { return [{ timestamp: 1_000 }]; },
      async resetAfterFailure() {},
      async disconnect() {},
      async close() {},
    };
    const metrics = new RuntimeMetrics();
    const sampler = new RuntimeTelemetrySampler(metrics, {
      queues: [queue],
      databasePool: {
        totalCount: 5,
        idleCount: 0,
        waitingCount: 3,
      },
      databasePoolMaximum: 5,
      scratchRoot: root,
      now: () => 4_000,
    });

    await sampler.sample();

    const rendered = metrics.render();
    assert.match(rendered, /state="waiting"\} 4/u);
    assert.match(rendered, /oldest_waiting_age_seconds.* 3/u);
    assert.match(rendered, /database_pool_connections\{state="waiting"\} 3/u);
    assert.match(rendered, /mediapilot_scratch_tracked_bytes 128/u);
    assert.match(rendered, /mediapilot_scratch_tracked_files 1/u);
    assert.match(rendered, /mediapilot_scratch_scan_truncated 0/u);
  }
  finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("object-storage instrumentation counts logical operations and newly produced bytes", async () => {
  const bytes = Buffer.from("scale-proof", "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const object: ObjectStorageObject = Object.freeze({
    objectKey: "proof/object.bin",
    mimeType: "application/octet-stream",
    sizeBytes: bytes.byteLength,
    sha256,
    metadata: Object.freeze({
      "artifact-id": "artifact-1",
      "generation-key": "generation-1",
      sha256,
    }),
  });
  const storage: ProductionObjectStorage = {
    async putIfAbsent(): Promise<ObjectStoragePutIfAbsentResult> {
      return { outcome: "CREATED", object };
    },
    async head(): Promise<ObjectStorageHeadResult> {
      return { exists: true, object };
    },
    async download() { return Readable.from(bytes); },
    async verifyObject() { return object; },
    async delete() {},
  };
  const metrics = new RuntimeMetrics();
  const instrumented = new InstrumentedProductionObjectStorage(storage, metrics);
  const request: ProductionObjectStoragePutIfAbsentRequest = {
    objectKey: object.objectKey,
    body: Readable.from(bytes),
    mimeType: object.mimeType,
    sizeBytes: object.sizeBytes,
    sha256,
    metadata: object.metadata,
  };

  await instrumented.putIfAbsent(request);
  await instrumented.head(object.objectKey);
  await instrumented.download(object.objectKey);
  await instrumented.verifyObject({
    objectKey: object.objectKey,
    mimeType: object.mimeType,
    sizeBytes: object.sizeBytes,
    sha256,
    artifactId: "artifact-1",
    generationKey: "generation-1",
  });
  await instrumented.delete(object.objectKey);

  const rendered = metrics.render();
  assert.match(
    rendered,
    new RegExp(`mediapilot_object_storage_produced_bytes_total ${bytes.byteLength}`, "u"),
  );
  for (const operation of ["delete", "download", "head", "put", "verify"]) {
    assert.match(
      rendered,
      new RegExp(`operation="${operation}",outcome="success"\\} 1`, "u"),
    );
  }
});

test("an abort closes a blocked queue probe, creates no second sample, and reaches scheduler-style shutdown", async () => {
  const root = await mkdtemp(join(tmpdir(), "mpf-runtime-telemetry-abort-"));
  const pending = new Set<Readonly<{
    resolve: () => void;
  }>>();
  let probeCalls = 0;
  let inFlight = 0;
  let maximumInFlight = 0;
  let closeCount = 0;

  const probe = async (value: number): Promise<number> => {
    probeCalls += 1;
    inFlight += 1;
    maximumInFlight = Math.max(maximumInFlight, inFlight);
    await new Promise<void>((resolve) => {
      pending.add({
        resolve: () => {
          inFlight -= 1;
          resolve();
        },
      });
    });
    return value;
  };
  const queue: RuntimeQueueProbe = {
    name: "blocked-redis-probe",
    async getWaitingCount() { return await probe(1); },
    async getActiveCount() { return await probe(0); },
    async getDelayedCount() { return await probe(0); },
    async getFailedCount() { return await probe(0); },
    async getJobs() {
      await probe(0);
      return [];
    },
    async resetAfterFailure() {},
    async disconnect() {
      for (const operation of pending) {
        operation.resolve();
      }
      pending.clear();
    },
    async close() {
      closeCount += 1;
      for (const operation of pending) {
        operation.resolve();
      }
      pending.clear();
    },
  };
  const sampler = new RuntimeTelemetrySampler(
    new RuntimeMetrics(),
    {
      queues: [queue],
      databasePool: {
        totalCount: 0,
        idleCount: 0,
        waitingCount: 0,
      },
      databasePoolMaximum: 5,
      scratchRoot: root,
    },
  );
  const abortController = new AbortController();
  let shutdownReached = false;

  try {
    const schedulerLoop = (async () => {
      try {
        await sampler.run(
          abortController.signal,
          1,
        );
      }
      finally {
        shutdownReached = true;
      }
    })();

    await waitFor(() => probeCalls === 5);
    await new Promise<void>(
      (resolve) => setTimeout(resolve, 25),
    );
    assert.equal(probeCalls, 5);
    assert.equal(maximumInFlight, 5);

    abortController.abort();
    await Promise.race([
      schedulerLoop,
      new Promise<never>((_resolve, reject) =>
        setTimeout(
          () => reject(
            new Error("Telemetry prevented shutdown."),
          ),
          500,
        )
      ),
    ]);

    assert.equal(closeCount, 1);
    assert.equal(inFlight, 0);
    assert.equal(shutdownReached, true);
  }
  finally {
    await sampler.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a failed Redis-compatible probe is observable and a later sample records restoration", async () => {
  const root = await mkdtemp(join(tmpdir(), "mpf-runtime-telemetry-recovery-"));
  let available = false;
  const read = async (value: number): Promise<number> => {
    if (!available) {
      throw new Error("Injected Redis unavailability");
    }
    return value;
  };
  const queue: RuntimeQueueProbe = {
    name: "recoverable-redis-probe",
    async getWaitingCount() { return await read(3); },
    async getActiveCount() { return await read(1); },
    async getDelayedCount() { return await read(0); },
    async getFailedCount() { return await read(0); },
    async getJobs() {
      await read(0);
      return [{ timestamp: 1_000 }];
    },
    async resetAfterFailure() {},
    async disconnect() {},
    async close() {},
  };
  const metrics = new RuntimeMetrics();
  const sampler = new RuntimeTelemetrySampler(
    metrics,
    {
      queues: [queue],
      databasePool: {
        totalCount: 1,
        idleCount: 1,
        waitingCount: 0,
      },
      databasePoolMaximum: 5,
      scratchRoot: root,
      now: () => 4_000,
    },
  );

  try {
    await sampler.sample();
    assert.match(
      metrics.render(),
      /mediapilot_telemetry_collection_failures_total 1/u,
    );

    available = true;
    await sampler.sample();
    const restored = metrics.render();
    assert.match(
      restored,
      /queue="recoverable-redis-probe",state="waiting"\} 3/u,
    );
    assert.match(
      restored,
      /queue="recoverable-redis-probe",state="active"\} 1/u,
    );
  }
  finally {
    await sampler.close();
    await rm(root, { recursive: true, force: true });
  }
});
