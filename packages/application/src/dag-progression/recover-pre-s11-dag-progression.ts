import {
  PRE_S11_WORKFLOW_DEFINITION_ID,
} from "../production-bootstrap/bootstrap-pre-s11-production.js";

import {
  ProgressPreS11Workflow,
} from "./progress-pre-s11-workflow.js";

import type {
  DurableDagProgressionRepository,
} from "./dag-progression.repository.js";

export interface RecoverPreS11DagProgressionInput {
  readonly batchSize: number;
}

export interface PreS11DagProgressionRecoveryFailure {
  readonly workflowRunId: string;
  readonly error: unknown;
}

export interface RecoverPreS11DagProgressionResult {
  readonly selectedCount: number;
  readonly progressedCount: number;
  readonly queuedJobCount: number;
  readonly terminalizedCount: number;
  readonly failures:
    readonly PreS11DagProgressionRecoveryFailure[];
}

export class RecoverPreS11DagProgression {
  private readonly progress: ProgressPreS11Workflow;

  public constructor(
    private readonly repository:
      DurableDagProgressionRepository,
  ) {
    this.progress = new ProgressPreS11Workflow(repository);
  }

  public async execute(
    input: RecoverPreS11DagProgressionInput,
  ): Promise<RecoverPreS11DagProgressionResult> {
    if (
      !Number.isSafeInteger(input.batchSize) ||
      input.batchSize < 1 ||
      input.batchSize > 1000
    ) {
      throw new Error(
        "batchSize must be an integer between 1 and 1000",
      );
    }

    const workflowRunIds =
      await this.repository.listProgressableWorkflowRunIds({
        workflowDefinitionId:
          PRE_S11_WORKFLOW_DEFINITION_ID,
        batchSize: input.batchSize,
      });
    const failures:
      PreS11DagProgressionRecoveryFailure[] = [];
    let progressedCount = 0;
    let queuedJobCount = 0;
    let terminalizedCount = 0;

    for (const workflowRunId of workflowRunIds) {
      try {
        const result = await this.progress.execute({
          workflowRunId,
        });
        if (
          result.newlyQueuedJobs.length > 0 ||
          result.terminal
        ) {
          progressedCount += 1;
        }
        queuedJobCount += result.newlyQueuedJobs.length;
        terminalizedCount += result.terminal ? 1 : 0;
      } catch (error) {
        failures.push({ workflowRunId, error });
      }
    }

    return {
      selectedCount: workflowRunIds.length,
      progressedCount,
      queuedJobCount,
      terminalizedCount,
      failures,
    };
  }
}
