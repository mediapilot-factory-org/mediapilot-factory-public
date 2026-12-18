import assert from "node:assert/strict";
import {
  randomUUID,
} from "node:crypto";
import test from "node:test";

import {
  PRE_S11_STEP_QUEUE_NAME,
  type ExecuteStepJobInput,
  type ExecuteStepJobResult,
  type StepHandler,
} from "@mediapilot/application";
import {
  createStepJobV1,
  type StepJobV1,
} from "@mediapilot/contracts";
import {
  Queue,
  QueueEvents,
} from "bullmq";

import {
  BullMqPreS11StepWorker,
  StepJobHandlerRegistry,
  parseRedisConnection,
  type StepJobExecutor,
  type StepJobExecutorFactory,
} from "../src/index.js";

const redisTestsEnabled =
  process.env.MEDIAPILOT_REDIS_TESTS === "1";
const redisUrl = process.env.REDIS_URL;

if (redisTestsEnabled && !redisUrl) {
  throw new Error(
    "REDIS_URL is required when MEDIAPILOT_REDIS_TESTS=1",
  );
}

const integrationTest = redisTestsEnabled ? test : test.skip;

function createRedisStepJob(): StepJobV1 {
  const stepRunId = randomUUID();

  return createStepJobV1({
    queueName: PRE_S11_STEP_QUEUE_NAME,
    jobType: "editorial.generate_script",
    stepKey: "editorial.generate_script",
    workspaceId: randomUUID(),
    workflowRunId: randomUUID(),
    stepRunId,
    resourceId: randomUUID(),
    attemptNumber: 1,
    correlationId: randomUUID(),
    idempotencyKey: `step:${stepRunId}`,
  });
}

class ObservingExecutorFactory
  implements StepJobExecutorFactory {
  public readonly inputs: ExecuteStepJobInput[] = [];
  public failingJobId: string | undefined;

  public create(): StepJobExecutor {
    return {
      execute: async (
        input: ExecuteStepJobInput,
      ): Promise<ExecuteStepJobResult> => {
        this.inputs.push(input);

        if (input.jobId === this.failingJobId) {
          throw new Error("integration processor failure");
        }

        return {
          outcome: "SUCCEEDED",
          outputRef: { transport: "observed" },
        };
      },
    };
  }
}

integrationTest(
  "the real PRE-S11 BullMQ worker consumes once, preserves context, does not retry, and cleans Redis",
  async () => {
    if (!redisUrl) {
      throw new Error("REDIS_URL is required");
    }

    const connection = parseRedisConnection(redisUrl);
    const queue = new Queue<StepJobV1>(
      PRE_S11_STEP_QUEUE_NAME,
      { connection },
    );
    const events = new QueueEvents(
      PRE_S11_STEP_QUEUE_NAME,
      { connection },
    );
    const handler: StepHandler = {
      async execute() {
        return { outputRef: {} };
      },
    };
    const executors = new ObservingExecutorFactory();
    const workerId =
      `integration-step-worker-${randomUUID()}`;
    const worker = new BullMqPreS11StepWorker(
      new StepJobHandlerRegistry([
        {
          jobType: "editorial.generate_script",
          stepKey: "editorial.generate_script",
          handler,
        },
      ]),
      executors,
      {
        connection,
        concurrency: 1,
        workerId,
      },
    );
    const jobIds: string[] = [];

    try {
      await Promise.all([
        queue.waitUntilReady(),
        events.waitUntilReady(),
      ]);
      assert.equal(worker.isStarted(), false);
      await worker.start();
      assert.equal(worker.isStarted(), true);

      const successfulStepJob = createRedisStepJob();
      const successfulJob = await queue.add(
        successfulStepJob.jobType,
        successfulStepJob,
        {
          jobId: successfulStepJob.jobId,
          attempts: 1,
          removeOnComplete: false,
          removeOnFail: false,
        },
      );
      jobIds.push(successfulStepJob.jobId);

      const successfulResult =
        await successfulJob.waitUntilFinished(
          events,
          5_000,
        );

      assert.deepEqual(successfulResult, {
        outcome: "SUCCEEDED",
        outputRef: { transport: "observed" },
      });
      assert.deepEqual(executors.inputs[0], {
        ...successfulStepJob,
        queueName: PRE_S11_STEP_QUEUE_NAME,
        workerId,
      });

      const failingStepJob = createRedisStepJob();
      executors.failingJobId = failingStepJob.jobId;
      const failingJob = await queue.add(
        failingStepJob.jobType,
        failingStepJob,
        {
          jobId: failingStepJob.jobId,
          attempts: 1,
          removeOnComplete: false,
          removeOnFail: false,
        },
      );
      jobIds.push(failingStepJob.jobId);

      await assert.rejects(
        failingJob.waitUntilFinished(events, 5_000),
        /integration processor failure/,
      );

      const storedFailure = await queue.getJob(
        failingStepJob.jobId,
      );

      assert.equal(
        executors.inputs.filter(
          (input) => input.jobId === failingStepJob.jobId,
        ).length,
        1,
      );
      assert.equal(storedFailure?.attemptsMade, 1);
      assert.equal(storedFailure?.opts.attempts, 1);
    } finally {
      await worker.close();

      for (const jobId of jobIds) {
        const job = await queue.getJob(jobId);

        await job?.remove();
        assert.equal(await queue.getJob(jobId), undefined);
      }

      await events.close();
      await queue.close();
    }
  },
);
