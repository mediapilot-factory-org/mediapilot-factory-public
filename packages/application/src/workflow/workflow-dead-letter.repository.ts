import type {
  OperableStepRunStatus,
} from "@mediapilot/domain";

import type { StepRunJson } from "./step-worker.repository.js";

export interface WorkflowDeadLetterCursor {
  finishedAt: Date;
  stepRunId: string;
}

export interface WorkflowDeadLetterEntry {
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  stepKey: string;
  status: OperableStepRunStatus;
  attemptCount: number;
  maxAttempts: number;
  manualRetryCount: number;
  maxManualRetries: number;
  version: number;
  errorCode: string;
  errorClassification: string | null;
  errorMessage: string | null;
  retryAt: Date | null;
  inputRef: StepRunJson | null;
  outputRef: StepRunJson | null;
  startedAt: Date | null;
  finishedAt: Date;
  lastJobAttemptId: string | null;
  lastJobAttemptStatus: string | null;
}

export interface ListWorkflowDeadLettersRepositoryInput {
  workspaceId: string;
  workflowRunId?: string;
  status?: OperableStepRunStatus;
  limit: number;
  cursor?: WorkflowDeadLetterCursor;
}

export interface WorkflowDeadLetterPage {
  items: readonly WorkflowDeadLetterEntry[];
  nextCursor: WorkflowDeadLetterCursor | null;
}

export interface RetryWorkflowStepInput {
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  expectedVersion: number;
  requestedBy: string;
  correlationId: string;
  reason: string;
}

export interface RetriedWorkflowStep {
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  status: "QUEUED";
  manualRetryCount: number;
  maxManualRetries: number;
  version: number;
  inputRef: StepRunJson | null;
}

export type WorkflowStepRetryResult =
  | {
      outcome: "RETRIED";
      stepRun: RetriedWorkflowStep;
    }
  | { outcome: "NOT_FOUND" }
  | { outcome: "NOT_OPERABLE" }
  | { outcome: "RETRY_NOT_ALLOWED" }
  | {
      outcome: "VERSION_CONFLICT";
      actualVersion: number;
    };

export interface WorkflowDeadLetterRepository {
  list(
    input: ListWorkflowDeadLettersRepositoryInput,
  ): Promise<WorkflowDeadLetterPage>;

  retry(
    input: RetryWorkflowStepInput,
  ): Promise<WorkflowStepRetryResult>;
}
