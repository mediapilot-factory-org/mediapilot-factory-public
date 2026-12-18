import { JobIdentityV1 } from "@mediapilot/domain";

export const STEP_JOB_CONTRACT_VERSION = 1 as const;

const STEP_JOB_V1_KEYS = [
  "attemptNumber",
  "contractVersion",
  "correlationId",
  "idempotencyKey",
  "jobId",
  "jobType",
  "resourceId",
  "stepKey",
  "stepRunId",
  "workflowRunId",
  "workspaceId",
] as const;

export interface StepJobV1 {
  contractVersion: typeof STEP_JOB_CONTRACT_VERSION;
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
}

export interface CreateStepJobV1Input {
  queueName: string;
  jobType: string;
  stepKey: string;
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  resourceId: string;
  attemptNumber: number;
  correlationId: string;
  idempotencyKey: string;
}

function assertNonBlank(
  name: string,
  value: unknown,
): asserts value is string {
  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(
      `StepJobV1 property ${name} must be a non-blank string.`,
    );
  }
}

function assertExactKeys(
  payload: Readonly<Record<string, unknown>>,
): void {
  const actualKeys = Object.keys(payload).sort();
  const expectedKeys = [...STEP_JOB_V1_KEYS].sort();

  if (
    actualKeys.length !== expectedKeys.length ||
    actualKeys.some(
      (key, index) => key !== expectedKeys[index],
    )
  ) {
    throw new Error(
      "StepJobV1 must contain exactly the versioned minimal fields.",
    );
  }
}

/**
 * Validates an untrusted StepJobV1 envelope against the queue that carries it.
 *
 * Queue transport is not a business authority: a payload is accepted only when
 * its exact contract shape and deterministic identity match the transport queue.
 */
export function assertStepJobV1(
  payload: unknown,
  queueName: string,
): StepJobV1 {
  assertNonBlank("queueName", queueName);

  if (
    payload === null ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  ) {
    throw new Error("StepJobV1 payload must be an object.");
  }

  const record = payload as Readonly<
    Record<string, unknown>
  >;

  assertExactKeys(record);

  if (
    record.contractVersion !==
    STEP_JOB_CONTRACT_VERSION
  ) {
    throw new Error(
      "Unsupported StepJobV1 contractVersion.",
    );
  }

  assertNonBlank("jobType", record.jobType);
  assertNonBlank("stepKey", record.stepKey);
  assertNonBlank("workspaceId", record.workspaceId);
  assertNonBlank("workflowRunId", record.workflowRunId);
  assertNonBlank("stepRunId", record.stepRunId);
  assertNonBlank("resourceId", record.resourceId);
  assertNonBlank("correlationId", record.correlationId);
  assertNonBlank("idempotencyKey", record.idempotencyKey);
  assertNonBlank("jobId", record.jobId);

  if (
    typeof record.attemptNumber !== "number" ||
    !Number.isInteger(record.attemptNumber) ||
    record.attemptNumber < 1
  ) {
    throw new Error(
      "StepJobV1 attemptNumber must be a positive integer.",
    );
  }

  const stepJob: StepJobV1 = {
    contractVersion: STEP_JOB_CONTRACT_VERSION,
    jobType: record.jobType,
    stepKey: record.stepKey,
    workspaceId: record.workspaceId,
    workflowRunId: record.workflowRunId,
    stepRunId: record.stepRunId,
    resourceId: record.resourceId,
    attemptNumber: record.attemptNumber,
    correlationId: record.correlationId,
    idempotencyKey: record.idempotencyKey,
    jobId: record.jobId,
  };

  const expected = createStepJobV1({
    queueName,
    jobType: stepJob.jobType,
    stepKey: stepJob.stepKey,
    workspaceId: stepJob.workspaceId,
    workflowRunId: stepJob.workflowRunId,
    stepRunId: stepJob.stepRunId,
    resourceId: stepJob.resourceId,
    attemptNumber: stepJob.attemptNumber,
    correlationId: stepJob.correlationId,
    idempotencyKey: stepJob.idempotencyKey,
  });

  if (stepJob.jobId !== expected.jobId) {
    throw new Error(
      "StepJobV1 jobId does not match its deterministic identity.",
    );
  }

  return expected;
}

export function createStepJobV1(
  input: CreateStepJobV1Input,
): StepJobV1 {
  return {
    contractVersion: STEP_JOB_CONTRACT_VERSION,
    jobType: input.jobType,
    stepKey: input.stepKey,
    workspaceId: input.workspaceId,
    workflowRunId: input.workflowRunId,
    stepRunId: input.stepRunId,
    resourceId: input.resourceId,
    attemptNumber: input.attemptNumber,
    correlationId: input.correlationId,
    idempotencyKey: input.idempotencyKey,
    jobId: JobIdentityV1.derive({
      queueName: input.queueName,
      jobType: input.jobType,
      stepRunId: input.stepRunId,
      idempotencyKey: input.idempotencyKey,
      attemptNumber: input.attemptNumber,
    }),
  };
}
