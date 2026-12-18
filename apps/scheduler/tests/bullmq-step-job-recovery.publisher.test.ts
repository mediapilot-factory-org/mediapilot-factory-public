import assert from "node:assert/strict";
import test from "node:test";

import type {
  ReconstructibleStepJob,
} from "@mediapilot/application";
import {
  createStepJobV1,
  type StepJobV1,
} from "@mediapilot/contracts";
import type {
  JobsOptions,
} from "bullmq";

import {
  BullMqStepJobRecoveryPublisher,
  type BullMqStepJobQueue,
  type BullMqStepJobQueueProvider,
  type StepJobAdmissionCoordinator,
  type StepJobAdmissionDeferralReason,
  type StepJobTransportAdmission,
} from "../src/index.js";

interface AddCall {
  name: string;
  data: StepJobV1;
  options: JobsOptions;
}

class FakeStepJobQueue
  implements BullMqStepJobQueue {
  public readonly addCalls: AddCall[] = [];
  public readonly reserveCalls: Array<{
    jobId: string;
    admissionLimit: number;
  }> = [];
  public admission:
    StepJobTransportAdmission =
      "RESERVED";
  public addError: Error | undefined;
  public abortCount = 0;
  public closeCount = 0;
  public readonly completedAdmissions:
    string[] = [];

  public async add(
    name: string,
    data: StepJobV1,
    options: JobsOptions,
  ): Promise<unknown> {
    if (this.addError) {
      throw this.addError;
    }

    this.addCalls.push({
      name,
      data,
      options,
    });

    return {
      id: options.jobId,
    };
  }

  public async reserveAdmission(
    jobId: string,
    admissionLimit: number,
  ): Promise<StepJobTransportAdmission> {
    this.reserveCalls.push({
      jobId,
      admissionLimit,
    });
    return this.admission;
  }

  public async abort(): Promise<void> {
    this.abortCount += 1;
  }

  public async completeAdmission(
    jobId: string,
  ): Promise<void> {
    this.completedAdmissions.push(jobId);
  }

  public async close(): Promise<void> {
    this.closeCount += 1;
  }
}

class FakeStepJobQueueProvider
  implements BullMqStepJobQueueProvider {
  public readonly requestedQueues:
    string[] = [];

  public closeCount = 0;
  public invalidateCount = 0;

  public constructor(
    public readonly queue:
      FakeStepJobQueue,
  ) {}

  public get(
    queueName: string,
  ): BullMqStepJobQueue {
    this.requestedQueues.push(
      queueName,
    );

    return this.queue;
  }

  public async invalidate(
    _queueName: string,
    queue: BullMqStepJobQueue,
  ): Promise<void> {
    assert.equal(queue, this.queue);
    this.invalidateCount += 1;
    await queue.abort();
  }

  public async close(): Promise<void> {
    this.closeCount += 1;
  }
}

const immediateAdmissionCoordinator:
StepJobAdmissionCoordinator = {
  async execute(_queueName, operation) {
    return Object.freeze({
      outcome: "EXECUTED" as const,
      value: await operation(),
    });
  },
};

function createPublisher(
  provider: BullMqStepJobQueueProvider,
  admissionLimit = 64,
  onDeferred?: (
    reason: StepJobAdmissionDeferralReason,
  ) => void,
): BullMqStepJobRecoveryPublisher {
  return new BullMqStepJobRecoveryPublisher(
    provider,
    {
      admissionCoordinator:
        immediateAdmissionCoordinator,
      admissionLimit,
      ...(onDeferred === undefined
        ? {}
        : { onDeferred }),
    },
  );
}

function createReconstructible():
ReconstructibleStepJob {
  const queueName = "editorial";

  const jobPayload = {
    ...createStepJobV1({
      queueName,
      jobType:
        "editorial.generate_script",
      stepKey:
        "editorial.generate_script",
      workspaceId:
        "84000000-0000-4000-8000-000000000001",
      workflowRunId:
        "84000000-0000-4000-8000-000000000002",
      stepRunId:
        "84000000-0000-4000-8000-000000000003",
      resourceId:
        "84000000-0000-4000-8000-000000000004",
      attemptNumber: 1,
      correlationId:
        "84000000-0000-4000-8000-000000000005",
      idempotencyKey:
        "step:84000000-0000-4000-8000-000000000003",
    }),
  };

  return {
    jobAttemptId:
      "84000000-0000-4000-8000-000000000006",
    jobId: jobPayload.jobId,
    queueName,
    jobPayload: { ...jobPayload },
    reason: "QUEUED_ATTEMPT",
  };
}

test(
  "a valid reconstructed StepJob is published with its deterministic identity",
  async () => {
    const queue =
      new FakeStepJobQueue();

    const provider =
      new FakeStepJobQueueProvider(
        queue,
      );

    const publisher =
      createPublisher(provider);

    const reconstructible =
      createReconstructible();

    await publisher.publish(
      reconstructible,
    );

    assert.deepEqual(
      provider.requestedQueues,
      ["editorial"],
    );

    assert.equal(
      queue.addCalls.length,
      1,
    );
    assert.deepEqual(
      queue.completedAdmissions,
      [reconstructible.jobId],
    );

    const call = queue.addCalls[0];

    assert.ok(call);

    assert.equal(
      call.name,
      "editorial.generate_script",
    );

    assert.deepEqual(
      call.data,
      reconstructible.jobPayload,
    );

    assert.deepEqual(
      call.options,
      {
        jobId: reconstructible.jobId,
        attempts: 1,
        removeOnComplete: false,
        removeOnFail: false,
      },
    );
  },
);

test(
  "a forged deterministic identity is rejected before BullMQ publication",
  async () => {
    const queue =
      new FakeStepJobQueue();

    const provider =
      new FakeStepJobQueueProvider(
        queue,
      );

    const publisher =
      createPublisher(provider);

    const reconstructible =
      createReconstructible();

    const forgedJobId =
      `mpj-v1-${"0".repeat(64)}`;

    await assert.rejects(
      publisher.publish({
        ...reconstructible,
        jobId: forgedJobId,
        jobPayload: {
          ...reconstructible.jobPayload,
          jobId: forgedJobId,
        },
      }),
      /does not match its deterministic identity/,
    );

    assert.equal(
      queue.addCalls.length,
      0,
    );

    assert.equal(
      provider.requestedQueues.length,
      0,
    );
  },
);

test(
  "a JobAttempt and payload identity mismatch is rejected",
  async () => {
    const queue =
      new FakeStepJobQueue();

    const provider =
      new FakeStepJobQueueProvider(
        queue,
      );

    const publisher =
      createPublisher(provider);

    const reconstructible =
      createReconstructible();

    await assert.rejects(
      publisher.publish({
        ...reconstructible,
        jobId:
          `mpj-v1-${"1".repeat(64)}`,
      }),
      /must match the persisted JobAttempt jobId/,
    );

    assert.equal(
      queue.addCalls.length,
      0,
    );
  },
);

test(
  "an extended StepJob envelope is rejected",
  async () => {
    const queue =
      new FakeStepJobQueue();

    const provider =
      new FakeStepJobQueueProvider(
        queue,
      );

    const publisher =
      createPublisher(provider);

    const reconstructible =
      createReconstructible();

    await assert.rejects(
      publisher.publish({
        ...reconstructible,
        jobPayload: {
          ...reconstructible.jobPayload,
          secretValue: "must-not-enter-redis",
        },
      }),
      /must contain exactly the versioned minimal fields/,
    );

    assert.equal(
      queue.addCalls.length,
      0,
    );
  },
);

test(
  "closing the recovery publisher closes its queue provider",
  async () => {
    const queue =
      new FakeStepJobQueue();

    const provider =
      new FakeStepJobQueueProvider(
        queue,
      );

    const publisher =
      createPublisher(provider);

    await publisher.close();

    assert.equal(
      provider.closeCount,
      1,
    );
  },
);

test(
  "measured queue capacity defers new work and resumes without duplicating an admitted identity",
  async () => {
    const queue = new FakeStepJobQueue();
    const provider =
      new FakeStepJobQueueProvider(queue);
    const deferrals: string[] = [];
    const publisher = createPublisher(
      provider,
      2,
      (reason) => deferrals.push(reason),
    );
    const reconstructible = createReconstructible();

    queue.admission = "QUEUE_CAPACITY";
    assert.equal(
      await publisher.publish(reconstructible),
      "DEFERRED",
    );
    assert.equal(queue.addCalls.length, 0);
    assert.deepEqual(deferrals, ["QUEUE_CAPACITY"]);

    queue.admission = "RESERVED";
    assert.equal(
      await publisher.publish(reconstructible),
      "PUBLISHED",
    );
    assert.equal(queue.addCalls.length, 1);
    assert.deepEqual(
      queue.completedAdmissions,
      [reconstructible.jobId],
    );
    assert.equal(
      queue.addCalls[0]?.options.attempts,
      1,
    );

    queue.admission = "ALREADY_PUBLISHED";
    assert.equal(
      await publisher.publish(reconstructible),
      "PUBLISHED",
    );
    assert.equal(queue.addCalls.length, 1);
    assert.deepEqual(
      queue.reserveCalls.map(
        (call) => call.admissionLimit,
      ),
      [2, 2, 2],
    );
  },
);

test(
  "database pool pressure defers before any BullMQ probe",
  async () => {
    const queue = new FakeStepJobQueue();
    const provider =
      new FakeStepJobQueueProvider(queue);
    const coordinator:
      StepJobAdmissionCoordinator = {
        async execute() {
          return Object.freeze({
            outcome: "DEFERRED" as const,
            reason:
              "DATABASE_POOL_PRESSURE" as const,
          });
        },
      };
    const publisher =
      new BullMqStepJobRecoveryPublisher(
        provider,
        {
          admissionCoordinator:
            coordinator,
          admissionLimit: 2,
        },
      );

    assert.equal(
      await publisher.publish(
        createReconstructible(),
      ),
      "DEFERRED",
    );
    assert.equal(queue.addCalls.length, 0);
    assert.equal(queue.reserveCalls.length, 0);
    assert.equal(
      provider.requestedQueues.length,
      0,
    );
  },
);

test(
  "a Redis publication failure aborts the client and defers the batch item",
  async () => {
    const queue = new FakeStepJobQueue();
    queue.addError = new Error(
      "Redis unavailable",
    );
    const provider =
      new FakeStepJobQueueProvider(queue);
    const deferrals:
      StepJobAdmissionDeferralReason[] = [];
    const publisher = createPublisher(
      provider,
      64,
      (reason) => deferrals.push(reason),
    );

    assert.equal(
      await publisher.publish(
        createReconstructible(),
      ),
      "DEFERRED",
    );
    assert.equal(provider.invalidateCount, 1);
    assert.equal(queue.abortCount, 1);
    assert.equal(queue.addCalls.length, 0);
    assert.deepEqual(
      deferrals,
      ["TRANSPORT_UNAVAILABLE"],
    );
  },
);
