import assert from "node:assert/strict";
import test from "node:test";

import {
  ExecuteStepJob,
  PRE_S11_STEP_QUEUE_NAME,
  type ExecuteStepJobInput,
  type ExecuteStepJobResult,
  type StepHandler,
  type StepRunClaimResult,
} from "@mediapilot/application";
import {
  createStepJobV1,
  type StepJobV1,
} from "@mediapilot/contracts";
import type {
  ConnectionOptions,
  JobsOptions,
} from "bullmq";

import {
  BullMqPreS11StepWorker,
  StepJobHandlerRegistry,
  UnsupportedStepJobHandlerError,
  type BullMqPreS11StepJob,
  type BullMqPreS11StepProcessor,
  type BullMqPreS11StepWorkerFactory,
  type StepJobExecutor,
  type StepJobExecutorFactory,
} from "../src/index.js";

const connection: ConnectionOptions = {
  host: "127.0.0.1",
  port: 6379,
};

function createStepJob(): StepJobV1 {
  return createStepJobV1({
    queueName: PRE_S11_STEP_QUEUE_NAME,
    jobType: "editorial.generate_script",
    stepKey: "editorial.generate_script",
    workspaceId: "86000000-0000-4000-8000-000000000001",
    workflowRunId: "86000000-0000-4000-8000-000000000002",
    stepRunId: "86000000-0000-4000-8000-000000000003",
    resourceId: "86000000-0000-4000-8000-000000000004",
    attemptNumber: 1,
    correlationId: "86000000-0000-4000-8000-000000000005",
    idempotencyKey: "step:86000000-0000-4000-8000-000000000003",
  });
}

function createBullJob(
  data = createStepJob(),
  overrides: Partial<BullMqPreS11StepJob> = {},
): BullMqPreS11StepJob {
  return {
    name: data.jobType,
    data,
    id: data.jobId,
    opts: { attempts: 1 },
    queueName: PRE_S11_STEP_QUEUE_NAME,
    ...overrides,
  };
}

class FakeWorkerFactory
  implements BullMqPreS11StepWorkerFactory {
  public queueName: string | undefined;
  public processor: BullMqPreS11StepProcessor | undefined;
  public options:
    | {
        readonly connection: ConnectionOptions;
        readonly concurrency: number;
        readonly workerId: string;
      }
    | undefined;
  public closeCount = 0;

  public create(
    queueName: string,
    processor: BullMqPreS11StepProcessor,
    options: {
      readonly connection: ConnectionOptions;
      readonly concurrency: number;
      readonly workerId: string;
    },
  ) {
    this.queueName = queueName;
    this.processor = processor;
    this.options = options;

    return {
      close: async (): Promise<void> => {
        this.closeCount += 1;
      },
    };
  }
}

class CapturingExecutorFactory
  implements StepJobExecutorFactory {
  public readonly handlers: StepHandler[] = [];
  public readonly inputs: ExecuteStepJobInput[] = [];

  public constructor(
    private readonly result: ExecuteStepJobResult = {
      outcome: "SUCCEEDED",
      outputRef: { scriptVersionId: "script-1" },
    },
  ) {}

  public create(handler: StepHandler): StepJobExecutor {
    this.handlers.push(handler);

    return {
      execute: async (
        input: ExecuteStepJobInput,
      ): Promise<ExecuteStepJobResult> => {
        this.inputs.push(input);
        return this.result;
      },
    };
  }
}

function createWorker(
  registry: StepJobHandlerRegistry,
  executors: StepJobExecutorFactory,
  factory = new FakeWorkerFactory(),
) {
  const worker = new BullMqPreS11StepWorker(
    registry,
    executors,
    {
      connection,
      concurrency: 3,
      workerId: "scheduler-step-worker-a",
      workerFactory: factory,
    },
  );

  return { worker, factory };
}

test(
  "the production worker consumes only the PRE-S11 queue and delegates the exact context",
  async () => {
    const handler: StepHandler = {
      async execute() {
        return { outputRef: {} };
      },
    };
    const registry = new StepJobHandlerRegistry([
      {
        jobType: "editorial.generate_script",
        stepKey: "editorial.generate_script",
        handler,
      },
    ]);
    const executors = new CapturingExecutorFactory();
    const { worker, factory } = createWorker(
      registry,
      executors,
    );
    const stepJob = createStepJob();

    assert.equal(factory.queueName, PRE_S11_STEP_QUEUE_NAME);
    assert.equal(factory.options?.concurrency, 3);
    assert.equal(
      factory.options?.workerId,
      "scheduler-step-worker-a",
    );

    const result = await worker.process(
      createBullJob(stepJob),
    );

    assert.deepEqual(result, {
      outcome: "SUCCEEDED",
      outputRef: { scriptVersionId: "script-1" },
    });
    assert.deepEqual(executors.handlers, [handler]);
    assert.deepEqual(executors.inputs, [
      {
        ...stepJob,
        queueName: PRE_S11_STEP_QUEUE_NAME,
        workerId: "scheduler-step-worker-a",
      },
    ]);
  },
);

test(
  "an unregistered handler fails closed before ExecuteStepJob is called",
  async () => {
    const executors = new CapturingExecutorFactory();
    const { worker } = createWorker(
      new StepJobHandlerRegistry([
        {
          jobType: "other.job.type",
          stepKey: "editorial.generate_script",
          handler: {
            async execute() {
              return { outputRef: {} };
            },
          },
        },
      ]),
      executors,
    );

    await assert.rejects(
      worker.process(createBullJob()),
      (error: unknown) => {
        assert.ok(
          error instanceof UnsupportedStepJobHandlerError,
        );
        return true;
      },
    );
    assert.equal(executors.inputs.length, 0);
  },
);

test(
  "malformed transport envelopes and identity mismatches are rejected before handler resolution",
  async () => {
    const executors = new CapturingExecutorFactory();
    const { worker } = createWorker(
      new StepJobHandlerRegistry([]),
      executors,
    );
    const stepJob = createStepJob();
    const invalidJobs: BullMqPreS11StepJob[] = [
      createBullJob(stepJob, {
        data: { ...stepJob, extra: true },
      }),
      createBullJob(stepJob, {
        name: "other.job.type",
      }),
      createBullJob(stepJob, {
        id: `mpj-v1-${"0".repeat(64)}`,
      }),
      createBullJob(stepJob, {
        opts: {} as Readonly<JobsOptions>,
      }),
      createBullJob(stepJob, {
        queueName: "other-queue",
      }),
    ];

    for (const invalidJob of invalidJobs) {
      await assert.rejects(
        worker.process(invalidJob),
      );
    }

    assert.equal(executors.inputs.length, 0);
  },
);

test(
  "an already-succeeded StepRun does not re-execute the resolved handler",
  async () => {
    let handlerCalls = 0;
    const handler: StepHandler = {
      async execute() {
        handlerCalls += 1;
        return { outputRef: {} };
      },
    };
    const registry = new StepJobHandlerRegistry([
      {
        jobType: "editorial.generate_script",
        stepKey: "editorial.generate_script",
        handler,
      },
    ]);
    const claim: StepRunClaimResult = {
      outcome: "ALREADY_SUCCEEDED",
      outputRef: { scriptVersionId: "existing-script" },
    };
    const executors: StepJobExecutorFactory = {
      create(resolvedHandler) {
        return new ExecuteStepJob(
          {
            async claim() {
              return claim;
            },
            async heartbeat() {
              return null;
            },
            async complete() {
              return false;
            },
            async fail() {
              return null;
            },
          },
          resolvedHandler,
        );
      },
    };
    const { worker } = createWorker(registry, executors);

    const result = await worker.process(createBullJob());

    assert.deepEqual(result, {
      outcome: "ALREADY_SUCCEEDED",
      outputRef: { scriptVersionId: "existing-script" },
    });
    assert.equal(handlerCalls, 0);
  },
);

test(
  "closing the production worker awaits the BullMQ worker shutdown",
  async () => {
    const factory = new FakeWorkerFactory();
    const { worker } = createWorker(
      new StepJobHandlerRegistry([]),
      new CapturingExecutorFactory(),
      factory,
    );

    await worker.close();

    assert.equal(factory.closeCount, 1);
  },
);

test(
  "worker telemetry observes queue latency, processing latency, and in-flight settlement",
  async () => {
    const clock = [1_500, 1_540];
    const started: Array<Readonly<{ queueLatencyMs?: number }>> = [];
    const completed: Array<Readonly<{ processingLatencyMs: number }>> = [];
    let settled = 0;
    const worker = new BullMqPreS11StepWorker(
      new StepJobHandlerRegistry([{
        jobType: "editorial.generate_script",
        stepKey: "editorial.generate_script",
        handler: { async execute() { return { outputRef: {} }; } },
      }]),
      new CapturingExecutorFactory(),
      {
        connection,
        concurrency: 1,
        workerId: "scheduler-step-worker-telemetry",
        workerFactory: new FakeWorkerFactory(),
        now: () => {
          const value = clock.shift();
          if (value === undefined) throw new Error("Unexpected clock read");
          return value;
        },
        onStarted: (value) => started.push(value),
        onResult: (_result, value) => completed.push(value),
        onSettled: () => { settled += 1; },
      },
    );

    await worker.process(createBullJob(createStepJob(), { timestamp: 1_000 }));

    assert.deepEqual(started, [{ queueLatencyMs: 500 }]);
    assert.deepEqual(completed, [{ processingLatencyMs: 40 }]);
    assert.equal(settled, 1);
  },
);
