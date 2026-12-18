import assert from "node:assert/strict";
import test from "node:test";
import { JobIdentityV1 } from "@mediapilot/domain";

import {
  ExecuteStepJob,
  StepJobIdentityMismatchError,
  StepRunLeaseLostError,
  StepRunNotClaimableError,
  type StepHandler,
} from "../../src/workflow/execute-step-job.js";
import {
  StepExecutionError,
  StepRetryPolicy,
} from "../../src/workflow/step-retry-policy.js";
import type {
  ClaimedStepRun,
  ClaimStepRunInput,
  CompleteStepRunInput,
  FailStepRunInput,
  FailedStepRun,
  HeartbeatStepRunInput,
  StepRunClaimResult,
  StepWorkerRepository,
} from "../../src/workflow/step-worker.repository.js";

function createClaimedStep(): ClaimedStepRun {
  return {
    id: "81000000-0000-4000-8000-000000000001",
    workflowRunId:
      "81000000-0000-4000-8000-000000000002",
    stepKey: "editorial.generate_script",
    status: "RUNNING",
    attemptCount: 1,
    maxAttempts: 3,
    manualRetryCount: 0,
    manualRetry: false,
    leaseOwner: "worker-a",
    leaseExpiresAt:
      new Date("2026-07-18T12:01:00.000Z"),
    inputRef: { storyId: "story-1" },
    version: 2,
    jobAttemptId:
      "81000000-0000-4000-8000-000000000003",
  };
}

function createInput() {
  const input = {
    contractVersion: 1 as const,
    jobType: "WorkflowStep.v1",
    stepKey: "editorial.generate_script",
    workspaceId:
      "81000000-0000-4000-8000-000000000004",
    workflowRunId:
      "81000000-0000-4000-8000-000000000002",
    stepRunId:
      "81000000-0000-4000-8000-000000000001",
    resourceId:
      "81000000-0000-4000-8000-000000000005",
    attemptNumber: 1,
    correlationId:
      "81000000-0000-4000-8000-000000000006",
    idempotencyKey:
      "script-81000000-0000-4000-8000-000000000001",
    queueName: "editorial",
    workerId: "worker-a",
  };

  return {
    ...input,
    jobId: JobIdentityV1.derive(input),
  };
}

class FakeStepWorkerRepository
  implements StepWorkerRepository {
  public claimResult: StepRunClaimResult = {
    outcome: "CLAIMED",
    stepRun: createClaimedStep(),
  };

  public heartbeatResult: Date | null =
    new Date("2026-07-18T12:02:00.000Z");

  public completeResult = true;

  public failResult: FailedStepRun | null = {
    status: "FAILED",
    retryable: true,
    retryAt:
      new Date("2026-07-18T12:01:01.000Z"),
  };

  public readonly claimInputs:
    ClaimStepRunInput[] = [];

  public readonly heartbeatInputs:
    HeartbeatStepRunInput[] = [];

  public readonly completeInputs:
    CompleteStepRunInput[] = [];

  public readonly failInputs:
    FailStepRunInput[] = [];

  public async claim(
    input: ClaimStepRunInput,
  ): Promise<StepRunClaimResult> {
    this.claimInputs.push(input);
    return this.claimResult;
  }

  public async heartbeat(
    input: HeartbeatStepRunInput,
  ): Promise<Date | null> {
    this.heartbeatInputs.push(input);
    return this.heartbeatResult;
  }

  public async complete(
    input: CompleteStepRunInput,
  ): Promise<boolean> {
    this.completeInputs.push(input);
    return this.completeResult;
  }

  public async fail(
    input: FailStepRunInput,
  ): Promise<FailedStepRun | null> {
    this.failInputs.push(input);
    return this.failResult;
  }
}

test(
  "a claimed StepRun executes and persists its result",
  async () => {
    const repository =
      new FakeStepWorkerRepository();

    const handler: StepHandler = {
      async execute() {
        return {
          outputRef: { scriptVersionId: "script-1" },
          metrics: { durationMs: 125 },
        };
      },
    };

    const worker = new ExecuteStepJob(
      repository,
      handler,
      {
        leaseDurationMs: 30_000,
        heartbeatIntervalMs: 10_000,
      },
    );

    const input = createInput();
    const result = await worker.execute(input);

    assert.deepEqual(result, {
      outcome: "SUCCEEDED",
      outputRef: { scriptVersionId: "script-1" },
    });

    assert.equal(repository.claimInputs.length, 1);
    assert.deepEqual(repository.claimInputs[0], {
      workspaceId: input.workspaceId,
      workflowRunId: input.workflowRunId,
      stepRunId: input.stepRunId,
      stepKey: input.stepKey,
      jobId: input.jobId,
      queueName: input.queueName,
      attemptNumber: input.attemptNumber,
      workerId: input.workerId,
      leaseDurationMs: 30_000,
    });
    assert.deepEqual(repository.completeInputs, [
      {
        stepRunId:
          "81000000-0000-4000-8000-000000000001",
        jobAttemptId:
          "81000000-0000-4000-8000-000000000003",
        workerId: "worker-a",
        expectedVersion: 2,
        outputRef: {
          scriptVersionId: "script-1",
        },
        metrics: { durationMs: 125 },
      },
    ]);
  },
);

test(
  "an existing successful result skips the handler",
  async () => {
    const repository =
      new FakeStepWorkerRepository();

    repository.claimResult = {
      outcome: "ALREADY_SUCCEEDED",
      outputRef: { scriptVersionId: "script-existing" },
    };

    let handlerCalls = 0;

    const worker = new ExecuteStepJob(
      repository,
      {
        async execute() {
          handlerCalls += 1;
          return { outputRef: {} };
        },
      },
    );

    const result = await worker.execute(
      createInput(),
    );

    assert.deepEqual(result, {
      outcome: "ALREADY_SUCCEEDED",
      outputRef: {
        scriptVersionId: "script-existing",
      },
    });

    assert.equal(handlerCalls, 0);
    assert.equal(repository.completeInputs.length, 0);
  },
);

test(
  "a forged job identity is rejected before any durable operation",
  async () => {
    const repository =
      new FakeStepWorkerRepository();
    let handlerCalls = 0;

    const worker = new ExecuteStepJob(
      repository,
      {
        async execute() {
          handlerCalls += 1;
          return { outputRef: {} };
        },
      },
    );

    await assert.rejects(
      worker.execute({
        ...createInput(),
        jobId:
          "mpj-v1-0000000000000000000000000000000000000000000000000000000000000000",
      }),
      (error: unknown) => {
        assert.ok(
          error instanceof
            StepJobIdentityMismatchError,
        );
        assert.equal(
          error.code,
          "STEP_JOB_IDENTITY_MISMATCH",
        );
        return true;
      },
    );

    assert.equal(repository.claimInputs.length, 0);
    assert.equal(handlerCalls, 0);
  },
);

test(
  "malformed identity inputs use the stable pre-claim rejection",
  async () => {
    const repository =
      new FakeStepWorkerRepository();
    const worker = new ExecuteStepJob(
      repository,
      {
        async execute() {
          return { outputRef: {} };
        },
      },
    );

    await assert.rejects(
      worker.execute({
        ...createInput(),
        attemptNumber: 0,
      }),
      (error: unknown) => {
        assert.ok(
          error instanceof
            StepJobIdentityMismatchError,
        );
        assert.equal(
          error.code,
          "STEP_JOB_IDENTITY_MISMATCH",
        );
        return true;
      },
    );

    assert.equal(repository.claimInputs.length, 0);
  },
);

test(
  "a long handler renews its PostgreSQL lease",
  async () => {
    const repository =
      new FakeStepWorkerRepository();

    const worker = new ExecuteStepJob(
      repository,
      {
        async execute() {
          await new Promise((resolve) => {
            setTimeout(resolve, 20);
          });

          return { outputRef: { ok: true } };
        },
      },
      {
        leaseDurationMs: 20,
        heartbeatIntervalMs: 5,
      },
    );

    await worker.execute(createInput());

    assert.ok(
      repository.heartbeatInputs.length >= 1,
    );

    assert.deepEqual(
      repository.heartbeatInputs[0],
      {
        stepRunId:
          "81000000-0000-4000-8000-000000000001",
        workerId: "worker-a",
        expectedVersion: 2,
        leaseDurationMs: 20,
      },
    );
  },
);

test(
  "lease loss aborts the handler and prevents completion",
  async () => {
    const repository =
      new FakeStepWorkerRepository();
    repository.heartbeatResult = null;

    const worker = new ExecuteStepJob(
      repository,
      {
        execute({ signal }) {
          return new Promise((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => {
                reject(signal.reason);
              },
              { once: true },
            );
          });
        },
      },
      {
        leaseDurationMs: 20,
        heartbeatIntervalMs: 1,
      },
    );

    await assert.rejects(
      worker.execute(createInput()),
      StepRunLeaseLostError,
    );

    assert.equal(repository.completeInputs.length, 0);
  },
);

test(
  "a non-claimable StepRun is surfaced",
  async () => {
    const repository =
      new FakeStepWorkerRepository();
    repository.claimResult = {
      outcome: "NOT_CLAIMABLE",
    };

    const worker = new ExecuteStepJob(
      repository,
      {
        async execute() {
          return { outputRef: {} };
        },
      },
    );

    await assert.rejects(
      worker.execute(createInput()),
      StepRunNotClaimableError,
    );
  },
);

test(
  "a stale completion is rejected as lease loss",
  async () => {
    const repository =
      new FakeStepWorkerRepository();
    repository.completeResult = false;

    const worker = new ExecuteStepJob(
      repository,
      {
        async execute() {
          return { outputRef: { ok: true } };
        },
      },
    );

    await assert.rejects(
      worker.execute(createInput()),
      StepRunLeaseLostError,
    );
  },
);

test(
  "the heartbeat interval must be shorter than the lease",
  () => {
    const repository =
      new FakeStepWorkerRepository();

    assert.throws(
      () => new ExecuteStepJob(
        repository,
        {
          async execute() {
            return { outputRef: {} };
          },
        },
        {
          leaseDurationMs: 1_000,
          heartbeatIntervalMs: 1_000,
        },
      ),
      /heartbeatIntervalMs must be shorter/,
    );
  },
);

test(
  "a transient failure schedules a bounded retry",
  async () => {
    const repository =
      new FakeStepWorkerRepository();
    const retryPolicy = new StepRetryPolicy({
      baseDelayMs: 1_000,
      maxDelayMs: 10_000,
      jitterRatio: 0,
      random: () => 0,
    });
    const worker = new ExecuteStepJob(
      repository,
      {
        async execute() {
          throw new StepExecutionError({
            classification: "TRANSIENT",
            code: "MPF-TTS-001",
            message: "TTS temporarily unavailable.",
            details: { providerStatus: 503 },
          });
        },
      },
      { retryPolicy },
    );

    const result = await worker.execute(createInput());

    assert.deepEqual(result, {
      outcome: "RETRY_SCHEDULED",
      errorCode: "MPF-TTS-001",
      retryAt:
        new Date("2026-07-18T12:01:01.000Z"),
    });
    assert.deepEqual(repository.failInputs, [
      {
        stepRunId:
          "81000000-0000-4000-8000-000000000001",
        jobAttemptId:
          "81000000-0000-4000-8000-000000000003",
        workerId: "worker-a",
        expectedVersion: 2,
        errorCode: "MPF-TTS-001",
        errorDetails: {
          classification: "TRANSIENT",
          message: "TTS temporarily unavailable.",
          details: { providerStatus: 503 },
        },
        retryable: true,
        terminalStatus: "FAILED",
        retryDelayMs: 1_000,
      },
    ]);
  },
);

test(
  "a permanent failure is recorded without retry",
  async () => {
    const repository =
      new FakeStepWorkerRepository();
    repository.failResult = {
      status: "BLOCKED",
      retryable: false,
      retryAt: null,
    };
    const worker = new ExecuteStepJob(
      repository,
      {
        async execute() {
          throw new StepExecutionError({
            classification: "PERMANENT",
            code: "MPF-RENDER-002",
            message: "Render plan is invalid.",
          });
        },
      },
    );

    const result = await worker.execute(createInput());

    assert.deepEqual(result, {
      outcome: "BLOCKED",
      errorCode: "MPF-RENDER-002",
    });
    assert.equal(
      repository.failInputs[0]?.retryable,
      false,
    );
    assert.equal(
      repository.failInputs[0]?.retryDelayMs,
      undefined,
    );
  },
);

test(
  "a transient failure stops after max attempts",
  async () => {
    const repository =
      new FakeStepWorkerRepository();
    repository.claimResult = {
      outcome: "CLAIMED",
      stepRun: {
        ...createClaimedStep(),
        attemptCount: 3,
        maxAttempts: 3,
      },
    };
    repository.failResult = {
      status: "FAILED",
      retryable: false,
      retryAt: null,
    };
    const worker = new ExecuteStepJob(
      repository,
      {
        async execute() {
          throw new StepExecutionError({
            classification: "TRANSIENT",
            code: "MPF-DB-001",
            message: "Database unavailable.",
          });
        },
      },
    );

    const result = await worker.execute(createInput());

    assert.equal(result.outcome, "FAILED");
    assert.equal(
      repository.failInputs[0]?.retryable,
      false,
    );
  },
);

test(
  "the retry policy caps exponential backoff and retry hints",
  () => {
    const policy = new StepRetryPolicy({
      baseDelayMs: 1_000,
      maxDelayMs: 8_000,
      jitterRatio: 0,
      random: () => 0,
    });
    const failure = {
      classification: "TRANSIENT" as const,
      code: "MPF-LLM-002",
      message: "Rate limited.",
      retryAfterMs: 60_000,
    };

    assert.deepEqual(
      policy.decide({
        attemptNumber: 4,
        maxAttempts: 5,
        failure,
      }),
      {
        outcome: "RETRY",
        delayMs: 8_000,
      },
    );
  },
);

test(
  "an unclassified handler error is permanent by default",
  async () => {
    const repository =
      new FakeStepWorkerRepository();
    repository.failResult = {
      status: "BLOCKED",
      retryable: false,
      retryAt: null,
    };
    const worker = new ExecuteStepJob(
      repository,
      {
        async execute() {
          throw new Error("Unexpected handler error");
        },
      },
    );

    const result = await worker.execute(createInput());

    assert.deepEqual(result, {
      outcome: "BLOCKED",
      errorCode: "MPF-WORKER-UNCLASSIFIED",
    });
  },
);

test(
  "a manually retried transient failure requires another operator action",
  async () => {
    const repository = new FakeStepWorkerRepository();
    repository.claimResult = {
      outcome: "CLAIMED",
      stepRun: {
        ...createClaimedStep(),
        attemptCount: 4,
        maxAttempts: 3,
        manualRetryCount: 1,
        manualRetry: true,
      },
    };
    repository.failResult = {
      status: "FAILED",
      retryable: false,
      retryAt: null,
    };

    const worker = new ExecuteStepJob(
      repository,
      {
        async execute() {
          throw new StepExecutionError({
            classification: "TRANSIENT",
            code: "MPF-DB-001",
            message: "Database unavailable.",
          });
        },
      },
    );

    const result = await worker.execute(createInput());

    assert.deepEqual(result, {
      outcome: "FAILED",
      errorCode: "MPF-DB-001",
    });
    assert.equal(repository.failInputs[0]?.retryable, false);
    assert.equal(
      repository.failInputs[0]?.terminalStatus,
      "FAILED",
    );
  },
);

test(
  "lease loss while recording failure is surfaced",
  async () => {
    const repository =
      new FakeStepWorkerRepository();
    repository.failResult = null;
    const worker = new ExecuteStepJob(
      repository,
      {
        async execute() {
          throw new StepExecutionError({
            classification: "TRANSIENT",
            code: "MPF-QUEUE-001",
            message: "Queue unavailable.",
          });
        },
      },
    );

    await assert.rejects(
      worker.execute(createInput()),
      StepRunLeaseLostError,
    );
  },
);
