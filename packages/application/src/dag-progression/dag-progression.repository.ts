import type {
  WorkflowDefinitionGraph,
} from "@mediapilot/domain";

export type DurableStepRunStatus =
  | "BLOCKED"
  | "QUEUED"
  | "RUNNING"
  | "WAITING_REVIEW"
  | "SUCCEEDED"
  | "FAILED"
  | "SKIPPED"
  | "CANCELED";

export interface ProgressPreS11WorkflowRecord {
  readonly workflowRunId: string;
  readonly workflowDefinitionId: string;
  readonly workflowKey: string;
  readonly workflowVersion: number;
  readonly workflowContentHash: string;
  readonly workflowGraph: WorkflowDefinitionGraph;
  readonly stepQueueName: string;
}

export interface DurableDagStepState {
  readonly stepRunId: string;
  readonly stepKey: string;
  readonly status: DurableStepRunStatus;
  readonly missingDependencies: readonly string[];
}

export interface DurableDagQueuedJobV1 {
  readonly contractVersion: 1;
  readonly jobType: string;
  readonly stepKey: string;
  readonly workspaceId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly resourceId: string;
  readonly attemptNumber: number;
  readonly correlationId: string;
  readonly idempotencyKey: string;
  readonly jobId: string;
}

export interface DurableDagProgressionResult {
  readonly workflowRunId: string;
  readonly productionRunId: string;
  readonly workflowStatus:
    | "RUNNING"
    | "WAITING_REVIEW"
    | "SUCCEEDED";
  readonly productionStatus:
    | "RUNNING"
    | "READY_FOR_REVIEW"
    | "APPROVED"
    | "REJECTED"
    | "COMPLETED";
  readonly terminal: boolean;
  readonly steps: readonly DurableDagStepState[];
  readonly newlyQueuedJobs:
    readonly DurableDagQueuedJobV1[];
}

export interface ListProgressablePreS11WorkflowsInput {
  readonly workflowDefinitionId: string;
  readonly batchSize: number;
}

export interface DurableDagProgressionRepository {
  progress(
    input: ProgressPreS11WorkflowRecord,
  ): Promise<DurableDagProgressionResult>;

  listProgressableWorkflowRunIds(
    input: ListProgressablePreS11WorkflowsInput,
  ): Promise<readonly string[]>;
}
