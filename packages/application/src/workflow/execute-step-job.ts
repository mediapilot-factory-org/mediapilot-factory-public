import type {
  ClaimedStepRun,
  StepRunJson,
  StepWorkerRepository,
} from "./step-worker.repository.js";
import { JobIdentityV1 } from "@mediapilot/domain";
import {
  StepRetryPolicy,
  classifyStepExecutionError,
  type StepFailure,
} from "./step-retry-policy.js";

export interface StepHandlerResult {
  outputRef: StepRunJson;
  metrics?: StepRunJson;
}

export interface StepHandlerInput {
  stepRun: ClaimedStepRun;
  signal: AbortSignal;
}

export interface StepHandler {
  execute(
    input: StepHandlerInput,
  ): Promise<StepHandlerResult>;
}

export interface ExecuteStepJobInput {
  contractVersion: 1;
  jobType: string;
  stepKey: string;
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  resourceId: string;
  attemptNumber: number;
  correlationId: string;
  idempotencyKey: string;
  jobId: string;
  queueName: string;
  workerId: string;
  signal?: AbortSignal;
}

export type ExecuteStepJobResult =
  | {
      outcome: "SUCCEEDED";
      outputRef: StepRunJson;
    }
  | {
      outcome: "ALREADY_SUCCEEDED";
      outputRef: StepRunJson | null;
    }
  | {
      outcome: "RETRY_SCHEDULED";
      errorCode: string;
      retryAt: Date;
    }
  | {
      outcome: "FAILED";
      errorCode: string;
    }
  | {
      outcome: "BLOCKED";
      errorCode: string;
    };

export interface ExecuteStepJobOptions {
  leaseDurationMs?: number;
  heartbeatIntervalMs?: number;
  sleep?: (
    durationMs: number,
    signal: AbortSignal,
  ) => Promise<void>;
  retryPolicy?: StepRetryPolicy;
  classifyError?: (error: unknown) => StepFailure;
}

export class StepRunNotClaimableError extends Error {
  public constructor(stepRunId: string) {
    super(`StepRun ${stepRunId} is not claimable.`);
    this.name = "StepRunNotClaimableError";
  }
}

export class StepRunLeaseLostError extends Error {
  public constructor(stepRunId: string) {
    super(`StepRun ${stepRunId} lost its lease.`);
    this.name = "StepRunLeaseLostError";
  }
}

export class StepJobIdentityMismatchError extends Error {
  public readonly code =
    "STEP_JOB_IDENTITY_MISMATCH" as const;

  public constructor(stepRunId: string) {
    super(
      `Step job identity does not match its immutable inputs for StepRun ${stepRunId}.`,
    );
    this.name = "StepJobIdentityMismatchError";
  }
}

function assertPositiveInteger(
  name: string,
  value: number,
): void {
  if (
    !Number.isInteger(value) ||
    value < 1
  ) {
    throw new Error(
      `${name} must be a positive integer`,
    );
  }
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

    signal.addEventListener("abort", finish, {
      once: true,
    });
  });
}

export class ExecuteStepJob {
  private readonly leaseDurationMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly sleep: (
    durationMs: number,
    signal: AbortSignal,
  ) => Promise<void>;
  private readonly retryPolicy: StepRetryPolicy;
  private readonly classifyError:
    (error: unknown) => StepFailure;

  public constructor(
    private readonly repository: StepWorkerRepository,
    private readonly handler: StepHandler,
    options: ExecuteStepJobOptions = {},
  ) {
    this.leaseDurationMs =
      options.leaseDurationMs ?? 30_000;

    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs ??
      Math.max(
        1,
        Math.floor(this.leaseDurationMs / 3),
      );

    assertPositiveInteger(
      "leaseDurationMs",
      this.leaseDurationMs,
    );

    assertPositiveInteger(
      "heartbeatIntervalMs",
      this.heartbeatIntervalMs,
    );

    if (
      this.heartbeatIntervalMs >=
      this.leaseDurationMs
    ) {
      throw new Error(
        "heartbeatIntervalMs must be shorter than leaseDurationMs",
      );
    }

    this.sleep = options.sleep ?? sleepWithSignal;
    this.retryPolicy =
      options.retryPolicy ?? new StepRetryPolicy();
    this.classifyError =
      options.classifyError ?? classifyStepExecutionError;
  }

  public async execute(
    input: ExecuteStepJobInput,
  ): Promise<ExecuteStepJobResult> {
    if (
      input.contractVersion !== 1 ||
      !JobIdentityV1.matches(input.jobId, {
        queueName: input.queueName,
        jobType: input.jobType,
        stepRunId: input.stepRunId,
        idempotencyKey: input.idempotencyKey,
        attemptNumber: input.attemptNumber,
      })
    ) {
      throw new StepJobIdentityMismatchError(
        input.stepRunId,
      );
    }

    const claim = await this.repository.claim({
      workspaceId: input.workspaceId,
      workflowRunId: input.workflowRunId,
      stepRunId: input.stepRunId,
      stepKey: input.stepKey,
      jobId: input.jobId,
      queueName: input.queueName,
      attemptNumber: input.attemptNumber,
      workerId: input.workerId,
      leaseDurationMs: this.leaseDurationMs,
    });

    if (claim.outcome === "ALREADY_SUCCEEDED") {
      return claim;
    }

    if (claim.outcome === "NOT_CLAIMABLE") {
      throw new StepRunNotClaimableError(
        input.stepRunId,
      );
    }

    const stepRun = claim.stepRun;
    const heartbeatController =
      new AbortController();
    const handlerController =
      new AbortController();

    let heartbeatFailure: unknown;

    const abortHandler = (): void => {
      handlerController.abort(
        input.signal?.reason,
      );
    };

    if (input.signal) {
      if (input.signal.aborted) {
        abortHandler();
      } else {
        input.signal.addEventListener(
          "abort",
          abortHandler,
          { once: true },
        );
      }
    }

    const heartbeat = this.runHeartbeat(
      stepRun,
      input.workerId,
      heartbeatController.signal,
    ).catch((error: unknown) => {
      heartbeatFailure = error;
      handlerController.abort(error);
    });

    try {
      let result: StepHandlerResult;

      try {
        result = await this.handler.execute({
          stepRun,
          signal: handlerController.signal,
        });
      } catch (error) {
        heartbeatController.abort();
        await heartbeat;

        if (heartbeatFailure !== undefined) {
          throw heartbeatFailure;
        }

        if (input.signal?.aborted === true) {
          throw error;
        }

        return await this.recordFailure(
          stepRun,
          input.workerId,
          error,
        );
      }

      heartbeatController.abort();
      await heartbeat;

      if (heartbeatFailure !== undefined) {
        throw heartbeatFailure;
      }

      const completed =
        await this.repository.complete({
          stepRunId: stepRun.id,
          jobAttemptId:
            stepRun.jobAttemptId,
          workerId: input.workerId,
          expectedVersion: stepRun.version,
          outputRef: result.outputRef,
          ...(result.metrics !== undefined
            ? { metrics: result.metrics }
            : {}),
        });

      if (!completed) {
        throw new StepRunLeaseLostError(
          stepRun.id,
        );
      }

      return {
        outcome: "SUCCEEDED",
        outputRef: result.outputRef,
      };
    } finally {
      heartbeatController.abort();
      await heartbeat;

      input.signal?.removeEventListener(
        "abort",
        abortHandler,
      );
    }
  }

  private async recordFailure(
    stepRun: ClaimedStepRun,
    workerId: string,
    error: unknown,
  ): Promise<ExecuteStepJobResult> {
    const failure = this.classifyError(error);
    const decision = this.retryPolicy.decide({
      attemptNumber: stepRun.attemptCount,
      maxAttempts:
        stepRun.maxAttempts +
        stepRun.manualRetryCount +
        (stepRun.reconciledReplayCount ?? 0),
      failure,
    });
    const retryable =
      decision.outcome === "RETRY" && !stepRun.manualRetry;
    const terminalStatus =
      failure.classification === "PERMANENT"
        ? "BLOCKED"
        : "FAILED";
    const persisted = await this.repository.fail({
      stepRunId: stepRun.id,
      jobAttemptId: stepRun.jobAttemptId,
      workerId,
      expectedVersion: stepRun.version,
      errorCode: failure.code,
      errorDetails: {
        classification: failure.classification,
        message: failure.message,
        ...(failure.details !== undefined
          ? { details: failure.details }
          : {}),
      },
      retryable,
      terminalStatus,
      ...(decision.outcome === "RETRY"
        ? { retryDelayMs: decision.delayMs }
        : {}),
    });

    if (!persisted) {
      throw new StepRunLeaseLostError(stepRun.id);
    }

    if (persisted.retryable !== retryable) {
      throw new Error(
        `StepRun ${stepRun.id} persisted an inconsistent retry decision.`,
      );
    }

    if (persisted.status !== (retryable ? "FAILED" : terminalStatus)) {
      throw new Error(
        `StepRun ${stepRun.id} persisted an inconsistent terminal status.`,
      );
    }

    if (
      retryable &&
      persisted.retryAt === null
    ) {
      throw new Error(
        `Retryable StepRun ${stepRun.id} has no retry date.`,
      );
    }

    if (
      !retryable &&
      persisted.retryAt !== null
    ) {
      throw new Error(
        `Permanent StepRun ${stepRun.id} has an unexpected retry date.`,
      );
    }

    if (
      retryable &&
      persisted.retryAt !== null
    ) {
      return {
        outcome: "RETRY_SCHEDULED",
        errorCode: failure.code,
        retryAt: persisted.retryAt,
      };
    }

    return {
      outcome: terminalStatus,
      errorCode: failure.code,
    };
  }

  private async runHeartbeat(
    stepRun: ClaimedStepRun,
    workerId: string,
    signal: AbortSignal,
  ): Promise<void> {
    while (!signal.aborted) {
      await this.sleep(
        this.heartbeatIntervalMs,
        signal,
      );

      if (signal.aborted) {
        return;
      }

      const leaseExpiresAt =
        await this.repository.heartbeat({
          stepRunId: stepRun.id,
          workerId,
          expectedVersion: stepRun.version,
          leaseDurationMs:
            this.leaseDurationMs,
        });

      if (!leaseExpiresAt) {
        throw new StepRunLeaseLostError(
          stepRun.id,
        );
      }
    }
  }
}
