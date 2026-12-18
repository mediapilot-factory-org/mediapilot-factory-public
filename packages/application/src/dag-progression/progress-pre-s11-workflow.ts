import {
  DomainError,
  assertWorkflowDefinitionIsValid,
  youtubeLongformPreS11WorkflowV2,
} from "@mediapilot/domain";

import {
  PRE_S11_STEP_QUEUE_NAME,
  PRE_S11_WORKFLOW_DEFINITION_ID,
} from "../production-bootstrap/bootstrap-pre-s11-production.js";
import {
  computeWorkflowContentHash,
} from "../workflow/workflow-content-hash.js";

import type {
  DurableDagProgressionRepository,
  DurableDagProgressionResult,
} from "./dag-progression.repository.js";

export interface ProgressPreS11WorkflowInput {
  readonly workflowRunId: string;
}

export class ProgressPreS11Workflow {
  public constructor(
    private readonly repository:
      DurableDagProgressionRepository,
  ) {}

  public async execute(
    input: ProgressPreS11WorkflowInput,
  ): Promise<DurableDagProgressionResult> {
    const workflowRunId = input.workflowRunId.trim();

    if (workflowRunId === "") {
      throw new DomainError(
        "DAG_PROGRESSION_INVALID",
        "A durable WorkflowRun id is required.",
      );
    }

    assertWorkflowDefinitionIsValid(
      youtubeLongformPreS11WorkflowV2,
    );

    return this.repository.progress({
      workflowRunId,
      workflowDefinitionId:
        PRE_S11_WORKFLOW_DEFINITION_ID,
      workflowKey: youtubeLongformPreS11WorkflowV2.key,
      workflowVersion:
        youtubeLongformPreS11WorkflowV2.versionNumber,
      workflowContentHash:
        computeWorkflowContentHash(
          youtubeLongformPreS11WorkflowV2.graph,
        ),
      workflowGraph:
        youtubeLongformPreS11WorkflowV2.graph,
      stepQueueName: PRE_S11_STEP_QUEUE_NAME,
    });
  }
}
