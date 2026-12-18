import { DomainError } from "../errors.js";

export type WorkflowStepRunStatus =
  | "BLOCKED"
  | "QUEUED"
  | "RUNNING"
  | "WAITING_REVIEW"
  | "SUCCEEDED"
  | "FAILED"
  | "SKIPPED"
  | "CANCELED";

export const operableStepRunStatuses = [
  "FAILED",
  "BLOCKED",
] as const;

export type OperableStepRunStatus =
  (typeof operableStepRunStatuses)[number];

export interface StepRunOperability {
  status: WorkflowStepRunStatus;
  errorCode: string | null;
  errorDetails: Readonly<Record<string, unknown>> | null;
}

export function isOperableStepRun(
  stepRun: StepRunOperability,
): stepRun is StepRunOperability & {
  status: OperableStepRunStatus;
  errorCode: string;
} {
  if (
    !operableStepRunStatuses.includes(
      stepRun.status as OperableStepRunStatus,
    ) ||
    stepRun.errorCode === null ||
    stepRun.errorCode.trim() === ""
  ) {
    return false;
  }

  return stepRun.errorDetails?.["retryable"] === false;
}

export function assertStepRunCanBeRetried(
  stepRun: StepRunOperability,
): asserts stepRun is StepRunOperability & {
  status: OperableStepRunStatus;
  errorCode: string;
} {
  if (!isOperableStepRun(stepRun)) {
    throw new DomainError(
      "STEP_RUN_NOT_OPERABLE",
      "The StepRun is not an operable dead-letter entry.",
      { status: stepRun.status },
    );
  }
}
