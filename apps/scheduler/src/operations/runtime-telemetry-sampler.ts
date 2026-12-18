import {
  lstat,
  readdir,
  statfs,
} from "node:fs/promises";
import { join } from "node:path";

import type {
  RuntimeDatabasePoolSnapshot,
  RuntimeQueueSnapshot,
  RuntimeScratchSnapshot,
} from "./runtime-metrics.js";
import type { RuntimeMetrics } from "./runtime-metrics.js";

export interface RuntimeQueueProbe {
  readonly name: string;
  getWaitingCount(): Promise<number>;
  getActiveCount(): Promise<number>;
  getDelayedCount(): Promise<number>;
  getFailedCount(): Promise<number>;
  getJobs(
    types: "waiting",
    start: number,
    end: number,
    ascending: boolean,
  ): Promise<readonly Readonly<{ timestamp?: number }>[]>;
  resetAfterFailure(): Promise<void>;
  disconnect(): Promise<void>;
  close(): Promise<void>;
}

export interface RuntimeBullMqQueueProbeSource {
  readonly name: string;
  readonly client: Promise<Readonly<{
    readonly status: string;
    disconnect(reconnect?: boolean): void;
  }>>;
  getWaitingCount(): Promise<number>;
  getActiveCount(): Promise<number>;
  getDelayedCount(): Promise<number>;
  getFailedCount(): Promise<number>;
  getJobs(
    types: "waiting",
    start: number,
    end: number,
    ascending: boolean,
  ): Promise<readonly Readonly<{ timestamp?: number }>[]>;
  disconnect(): Promise<void>;
  close(): Promise<void>;
}

export class BullMqRuntimeQueueProbe
  implements RuntimeQueueProbe {
  public readonly name: string;

  public constructor(
    private readonly queue:
      RuntimeBullMqQueueProbeSource,
  ) {
    this.name = queue.name;
  }

  public getWaitingCount(): Promise<number> {
    return this.queue.getWaitingCount();
  }

  public getActiveCount(): Promise<number> {
    return this.queue.getActiveCount();
  }

  public getDelayedCount(): Promise<number> {
    return this.queue.getDelayedCount();
  }

  public getFailedCount(): Promise<number> {
    return this.queue.getFailedCount();
  }

  public getJobs(
    types: "waiting",
    start: number,
    end: number,
    ascending: boolean,
  ): Promise<
    readonly Readonly<{
      timestamp?: number;
    }>[]
  > {
    return this.queue.getJobs(
      types,
      start,
      end,
      ascending,
    );
  }

  public async resetAfterFailure(): Promise<void> {
    const client = await this.queue.client;
    if (
      client.status === "ready" ||
      client.status === "connect"
    ) {
      client.disconnect(true);
    }
  }

  public disconnect(): Promise<void> {
    return this.queue.client.then(
      (client) => {
        client.disconnect(false);
      },
    );
  }

  public close(): Promise<void> {
    return this.queue.close();
  }
}

export interface RuntimeDatabasePoolProbe {
  readonly totalCount: number;
  readonly idleCount: number;
  readonly waitingCount: number;
}

export interface RuntimeTelemetrySamplerOptions {
  readonly queues: readonly RuntimeQueueProbe[];
  readonly databasePool: RuntimeDatabasePoolProbe;
  readonly databasePoolMaximum: number;
  readonly scratchRoot: string;
  readonly maximumScratchEntries?: number;
  readonly now?: () => number;
  readonly sleep?: (
    durationMs: number,
    signal: AbortSignal,
  ) => Promise<void>;
}

function positiveInteger(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive safe integer.`);
  }
  return value;
}

function safeBigInt(name: string, value: bigint): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`${name} is outside the observable safe-integer range.`);
  }
  return Number(value);
}

function sleepWithSignal(
  durationMs: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, durationMs);
    signal.addEventListener("abort", finish, { once: true });
  });
}

async function queueSnapshot(
  queue: RuntimeQueueProbe,
  now: number,
): Promise<RuntimeQueueSnapshot> {
  const settled = await Promise.allSettled([
    queue.getWaitingCount(),
    queue.getActiveCount(),
    queue.getDelayedCount(),
    queue.getFailedCount(),
    queue.getJobs("waiting", 0, 0, true),
  ]);
  const failure = settled.find(
    (
      observation,
    ): observation is PromiseRejectedResult =>
      observation.status === "rejected",
  );

  if (failure !== undefined) {
    await queue.resetAfterFailure().catch(
      () => undefined,
    );
    throw failure.reason;
  }

  type QueueObservations =
    readonly [
      number,
      number,
      number,
      number,
      readonly Readonly<{
        timestamp?: number;
      }>[],
    ];
  const observations =
    settled.map(
      (observation) =>
        (
          observation as
            PromiseFulfilledResult<
              unknown
            >
        ).value,
    ) as unknown as QueueObservations;
  const [
    waiting,
    active,
    delayed,
    failed,
    oldestJobs,
  ] = observations;
  const timestamp = oldestJobs[0]?.timestamp;
  const oldestWaitingAgeMs = typeof timestamp === "number" &&
      Number.isFinite(timestamp)
    ? Math.max(0, now - timestamp)
    : 0;

  return Object.freeze({
    queueName: queue.name,
    waiting,
    active,
    delayed,
    failed,
    oldestWaitingAgeMs,
  });
}

async function scratchSnapshot(
  root: string,
  maximumEntries: number,
  signal?: AbortSignal,
): Promise<RuntimeScratchSnapshot> {
  signal?.throwIfAborted();
  const filesystem = await statfs(root, { bigint: true });
  const blockSize = filesystem.bsize;
  const capacityBytes = safeBigInt(
    "scratch capacity",
    filesystem.blocks * blockSize,
  );
  const freeBytes = safeBigInt(
    "scratch free bytes",
    filesystem.bavail * blockSize,
  );
  const pending = [root];
  let observedEntries = 0;
  let trackedBytes = 0;
  let trackedFiles = 0;
  let scanTruncated = false;

  scan: while (pending.length > 0) {
    signal?.throwIfAborted();
    const directory = pending.pop();
    if (directory === undefined) {
      break;
    }

    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (observedEntries >= maximumEntries) {
        scanTruncated = true;
        break scan;
      }
      observedEntries += 1;
      const path = join(directory, entry.name);
      const info = await lstat(path, { bigint: true });
      if (info.isSymbolicLink()) {
        continue;
      }
      if (info.isDirectory()) {
        pending.push(path);
      }
      else if (info.isFile()) {
        trackedFiles += 1;
        trackedBytes += safeBigInt("scratch file bytes", info.size);
        if (!Number.isSafeInteger(trackedBytes)) {
          throw new Error("Scratch tracked bytes exceed the safe-integer range.");
        }
      }
    }
  }

  return Object.freeze({
    capacityBytes,
    freeBytes,
    usedBytes: capacityBytes - freeBytes,
    trackedBytes,
    trackedFiles,
    scanTruncated,
  });
}

export class RuntimeTelemetrySampler {
  private readonly maximumScratchEntries: number;
  private readonly now: () => number;
  private readonly sleep: (
    durationMs: number,
    signal: AbortSignal,
  ) => Promise<void>;
  private closePromise: Promise<void> | undefined;

  public constructor(
    private readonly metrics: RuntimeMetrics,
    private readonly options: RuntimeTelemetrySamplerOptions,
  ) {
    if (
      options.queues.length < 1 ||
      new Set(options.queues.map((queue) => queue.name)).size !==
        options.queues.length
    ) {
      throw new Error("Telemetry requires unique queue probes.");
    }
    positiveInteger("databasePoolMaximum", options.databasePoolMaximum);
    if (options.scratchRoot.trim() === "") {
      throw new Error("scratchRoot must not be blank.");
    }
    this.maximumScratchEntries = positiveInteger(
      "maximumScratchEntries",
      options.maximumScratchEntries ?? 10_000,
    );
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? sleepWithSignal;
  }

  public async sample(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const now = this.now();
    if (!Number.isFinite(now)) {
      throw new Error("Telemetry clock must return a finite value.");
    }

    const poolSnapshot: RuntimeDatabasePoolSnapshot = Object.freeze({
      maximum: this.options.databasePoolMaximum,
      total: this.options.databasePool.totalCount,
      idle: this.options.databasePool.idleCount,
      waiting: this.options.databasePool.waitingCount,
    });
    this.metrics.recordDatabasePoolSnapshot(poolSnapshot);

    const observations = await Promise.allSettled([
      ...this.options.queues.map(async (queue) => ({
        type: "queue" as const,
        snapshot: await queueSnapshot(queue, now),
      })),
      (async () => ({
        type: "scratch" as const,
        snapshot: await scratchSnapshot(
          this.options.scratchRoot,
          this.maximumScratchEntries,
          signal,
        ),
      }))(),
    ]);

    for (const observation of observations) {
      if (observation.status === "rejected") {
        if (signal?.aborted !== true) {
          this.metrics.recordTelemetryFailure();
        }
      }
      else if (observation.value.type === "queue") {
        this.metrics.recordQueueSnapshot(observation.value.snapshot);
      }
      else {
        this.metrics.recordScratchSnapshot(observation.value.snapshot);
      }
    }
  }

  public async run(
    signal: AbortSignal,
    pollIntervalMs: number,
  ): Promise<void> {
    positiveInteger("pollIntervalMs", pollIntervalMs);
    const closeOnAbort = (): void => {
      void this.close();
    };
    signal.addEventListener("abort", closeOnAbort, { once: true });

    try {
      while (!signal.aborted) {
        await this.sample(signal);
        if (!signal.aborted) {
          await this.sleep(pollIntervalMs, signal);
        }
      }
    }
    catch (error) {
      if (!signal.aborted) {
        throw error;
      }
    }
    finally {
      signal.removeEventListener("abort", closeOnAbort);
      if (signal.aborted) {
        await this.close();
      }
    }
  }

  /**
   * Queue probes are dedicated to telemetry. Closing them cancels any current
   * Redis command and prevents an observability probe from pinning shutdown.
   */
  public close(): Promise<void> {
    this.closePromise ??= (async () => {
      await Promise.allSettled(
        this.options.queues.map(
          async (queue) => {
            await Promise.allSettled([
              queue.close(),
              queue.disconnect(),
            ]);
          },
        ),
      );
    })();

    return this.closePromise;
  }
}
