import type {
  WorkflowDefinitionGraph,
} from "@mediapilot/domain";

export interface BootstrapStepRunRecord {
  readonly id: string;
  readonly stepKey: string;
  readonly maxAttempts: number;
}

export interface BootstrapProductionRuntimeRecord {
  readonly kickoffReceiptId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly workflowDefinitionId: string;
  readonly workflowKey: string;
  readonly workflowVersion: number;
  readonly workflowContentHash: string;
  readonly workflowGraph: WorkflowDefinitionGraph;
  readonly stepRuns: readonly BootstrapStepRunRecord[];
  readonly stepQueueName: string;
}

export interface BootstrappedStepRun {
  readonly id: string;
  readonly stepKey: string;
  readonly status:
    | "BLOCKED"
    | "QUEUED"
    | "RUNNING"
    | "WAITING_REVIEW"
    | "SUCCEEDED"
    | "FAILED"
    | "SKIPPED"
    | "CANCELED";
  readonly maxAttempts: number;
}

export interface BootstrappedStepJobV1 {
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

export interface BootstrappedProductionRuntime {
  readonly created: boolean;
  readonly kickoffReceiptId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly workflowDefinitionId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly storyId: string;
  readonly strategyVersionId: string;
  readonly templateVersionId: string;
  readonly correlationId: string;
  readonly stepRuns: readonly BootstrappedStepRun[];
  readonly initialJob: BootstrappedStepJobV1;
}

export interface ListPendingProductionBootstrapInput {
  readonly batchSize: number;
  readonly includeSuccessors?: boolean;
}

export interface ProductionBootstrapRepository {
  bootstrap(
    input: BootstrapProductionRuntimeRecord,
  ): Promise<BootstrappedProductionRuntime>;

  listPendingReceiptIds(
    input: ListPendingProductionBootstrapInput,
  ): Promise<readonly string[]>;
}
