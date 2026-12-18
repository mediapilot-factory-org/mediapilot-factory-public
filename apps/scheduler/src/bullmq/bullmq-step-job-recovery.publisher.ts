import type {
  ReconstructibleStepJob,
  StepJobRecoveryPublicationResult,
  StepJobRecoveryPublisher,
} from "@mediapilot/application";
import {
  assertStepJobV1,
  type StepJobV1,
} from "@mediapilot/contracts";
import {
  Queue,
  type ConnectionOptions,
  type JobsOptions,
} from "bullmq";

import type {
  StepJobAdmissionCoordinator,
  StepJobAdmissionDeferralReason,
} from "./postgres-step-job-admission-coordinator.js";

export const PRE_S11_MEASURED_ADMISSION_CEILING = 64;

export type StepJobTransportAdmission =
  | "ALREADY_PUBLISHED"
  | "QUEUE_CAPACITY"
  | "RESERVED";

export interface BullMqStepJobQueue {
  add(
    name: string,
    data: StepJobV1,
    options: JobsOptions,
  ): Promise<unknown>;

  reserveAdmission(
    jobId: string,
    admissionLimit: number,
  ): Promise<StepJobTransportAdmission>;
  completeAdmission(
    jobId: string,
  ): Promise<void>;
  abort(): Promise<void>;
  close(): Promise<void>;
}

export interface BullMqStepJobQueueProvider {
  get(
    queueName: string,
  ): BullMqStepJobQueue;

  invalidate(
    queueName: string,
    queue: BullMqStepJobQueue,
  ): Promise<void>;

  close(): Promise<void>;
}

interface BullMqAdmissionRedisClient {
  eval(
    script: string,
    numberOfKeys: number,
    ...args: readonly string[]
  ): Promise<unknown>;
  srem(
    key: string,
    ...members: readonly string[]
  ): Promise<unknown>;
  disconnect(reconnect?: boolean): void;
}

const reserveAdmissionScript = `
local reservations = redis.call("SMEMBERS", KEYS[6])
for _, reservedJobId in ipairs(reservations) do
  if redis.call("EXISTS", ARGV[3] .. reservedJobId) == 1 then
    redis.call("SREM", KEYS[6], reservedJobId)
  end
end

if redis.call("EXISTS", KEYS[7]) == 1 then
  redis.call("SREM", KEYS[6], ARGV[1])
  return 1
end

if redis.call("SISMEMBER", KEYS[6], ARGV[1]) == 1 then
  return 2
end

local executable =
  redis.call("LLEN", KEYS[1]) +
  redis.call("LLEN", KEYS[2]) +
  redis.call("LLEN", KEYS[3]) +
  redis.call("ZCARD", KEYS[4]) +
  redis.call("ZCARD", KEYS[5])
local reserved = redis.call("SCARD", KEYS[6])

if executable + reserved >= tonumber(ARGV[2]) then
  return 0
end

redis.call("SADD", KEYS[6], ARGV[1])
return 2
`;

class BullMqStepJobQueueAdapter implements BullMqStepJobQueue {
  public constructor(
    private readonly queue: Queue<StepJobV1>,
  ) {}

  public add(
    name: string,
    data: StepJobV1,
    options: JobsOptions,
  ): Promise<unknown> {
    return this.queue.add(name, data, options);
  }

  public async reserveAdmission(
    jobId: string,
    admissionLimit: number,
  ): Promise<StepJobTransportAdmission> {
    const client = (
      await this.queue.client
    ) as unknown as BullMqAdmissionRedisClient;
    const result = await client.eval(
      reserveAdmissionScript,
      7,
      this.queue.toKey("wait"),
      this.queue.toKey("paused"),
      this.queue.toKey("active"),
      this.queue.toKey("delayed"),
      this.queue.toKey("prioritized"),
      this.queue.toKey("mediapilot:admission:reservations"),
      this.queue.toKey(jobId),
      jobId,
      String(admissionLimit),
      this.queue.toKey(""),
    );

    if (result === 0) return "QUEUE_CAPACITY";
    if (result === 1) return "ALREADY_PUBLISHED";
    if (result === 2) return "RESERVED";
    throw new Error("Redis returned an invalid admission result");
  }

  public async completeAdmission(
    jobId: string,
  ): Promise<void> {
    const client = (
      await this.queue.client
    ) as unknown as BullMqAdmissionRedisClient;
    await client.srem(
      this.queue.toKey(
        "mediapilot:admission:reservations",
      ),
      jobId,
    );
  }

  public async abort(): Promise<void> {
    await Promise.allSettled([
      this.queue.close(),
      this.queue.client.then((client) => client.disconnect(false)),
    ]);
  }

  public close(): Promise<void> {
    return this.queue.close();
  }
}

export interface BullMqStepJobRecoveryPublisherOptions {
  readonly admissionCoordinator:
    StepJobAdmissionCoordinator;
  readonly admissionLimit: number;
  readonly onDeferred?: (
    reason: StepJobAdmissionDeferralReason,
  ) => void;
}

function assertNonBlank(
  name: string,
  value: string,
): void {
  if (value.trim() === "") {
    throw new Error(`${name} must not be blank`);
  }
}

function toStepJobV1(
  reconstructible:
    ReconstructibleStepJob,
): StepJobV1 {
  assertNonBlank(
    "jobAttemptId",
    reconstructible.jobAttemptId,
  );

  assertNonBlank(
    "jobId",
    reconstructible.jobId,
  );

  assertNonBlank(
    "queueName",
    reconstructible.queueName,
  );

  const payload =
    reconstructible.jobPayload;

  const stepJob = assertStepJobV1(
    payload,
    reconstructible.queueName,
  );

  if (
    stepJob.jobId !==
    reconstructible.jobId
  ) {
    throw new Error(
      "StepJobV1 jobId must match " +
        "the persisted JobAttempt jobId.",
    );
  }

  return stepJob;
}

export class BullMqStepJobQueueRegistry
  implements BullMqStepJobQueueProvider {
  private readonly queues =
    new Map<string, BullMqStepJobQueueAdapter>();

  public constructor(
    private readonly connection:
      ConnectionOptions,
  ) {}

  public get(
    queueName: string,
  ): BullMqStepJobQueue {
    assertNonBlank(
      "queueName",
      queueName,
    );

    const existing =
      this.queues.get(queueName);

    if (existing) {
      return existing;
    }

    const bullMqQueue =
      new Queue<StepJobV1>(
        queueName,
        {
          connection: this.connection,
        },
      );
    const queue =
      new BullMqStepJobQueueAdapter(
        bullMqQueue,
      );

    this.queues.set(
      queueName,
      queue,
    );

    return queue;
  }

  public async invalidate(
    queueName: string,
    queue: BullMqStepJobQueue,
  ): Promise<void> {
    const current = this.queues.get(queueName);
    if (current !== queue) return;
    this.queues.delete(queueName);
    await current.abort();
  }

  public async close(): Promise<void> {
    const queues =
      [...this.queues.values()];

    await Promise.all(
      queues.map(
        async (queue) => {
          await queue.close();
        },
      ),
    );

    this.queues.clear();
  }
}

export class BullMqStepJobRecoveryPublisher
  implements StepJobRecoveryPublisher {
  public constructor(
    private readonly queues:
      BullMqStepJobQueueProvider,
    private readonly options:
      BullMqStepJobRecoveryPublisherOptions,
  ) {
    if (
      !Number.isSafeInteger(options.admissionLimit) ||
      options.admissionLimit < 1 ||
      options.admissionLimit >
        PRE_S11_MEASURED_ADMISSION_CEILING
    ) {
      throw new Error(
        "admissionLimit must be an integer between 1 and " +
          PRE_S11_MEASURED_ADMISSION_CEILING,
      );
    }
  }

  private recordDeferral(
    reason: StepJobAdmissionDeferralReason,
  ): void {
    try {
      this.options.onDeferred?.(reason);
    }
    catch {
      // Observability must not alter durable publication behavior.
    }
  }

  public async publish(
    reconstructible:
      ReconstructibleStepJob,
  ): Promise<StepJobRecoveryPublicationResult> {
    const stepJob =
      toStepJobV1(reconstructible);

    let queue:
      BullMqStepJobQueue |
      undefined;
    let coordinated;
    try {
      coordinated = await this.options.admissionCoordinator.execute(
        reconstructible.queueName,
        async () => {
          queue = this.queues.get(
            reconstructible.queueName,
          );
          const admission = await queue.reserveAdmission(
            stepJob.jobId,
            this.options.admissionLimit,
          );
          if (admission === "ALREADY_PUBLISHED") {
            return "PUBLISHED" as const;
          }
          if (admission === "QUEUE_CAPACITY") {
            return "DEFERRED" as const;
          }

          await queue.add(
            stepJob.jobType,
            stepJob,
            {
              jobId: stepJob.jobId,
              attempts: 1,
              removeOnComplete: false,
              removeOnFail: false,
            },
          );
          await queue.completeAdmission(
            stepJob.jobId,
          );

          return "PUBLISHED" as const;
        },
      );
    }
    catch {
      if (queue) {
        await this.queues.invalidate(
          reconstructible.queueName,
          queue,
        ).catch(() => undefined);
      }
      this.recordDeferral("TRANSPORT_UNAVAILABLE");
      return "DEFERRED";
    }

    if (coordinated.outcome === "DEFERRED") {
      this.recordDeferral(coordinated.reason);
      return "DEFERRED";
    }

    if (coordinated.value === "DEFERRED") {
      this.recordDeferral("QUEUE_CAPACITY");
    }

    return coordinated.value;
  }

  public async close(): Promise<void> {
    await this.queues.close();
  }
}
