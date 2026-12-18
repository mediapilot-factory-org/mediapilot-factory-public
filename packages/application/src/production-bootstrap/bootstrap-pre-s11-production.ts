import {
  randomUUID,
} from "node:crypto";

import {
  DomainError,
  assertWorkflowDefinitionIsValid,
  youtubeLongformPreS11WorkflowV2,
} from "@mediapilot/domain";

import {
  computeWorkflowContentHash,
} from "../workflow/workflow-content-hash.js";

import type {
  BootstrappedProductionRuntime,
  ProductionBootstrapRepository,
} from "./production-bootstrap.repository.js";
import type {
  ProductionAdmissionGate,
} from "../production-admission/production-admission.js";

export const PRE_S11_STEP_QUEUE_NAME =
  "mediapilot-steps";

export const PRE_S11_WORKFLOW_DEFINITION_ID =
  "00000000-0000-4000-8000-000000000714";

/**
 * The transport identity for each PRE-S11 step is derived from the immutable
 * workflow authority. Scheduler uses this instead of maintaining its own list.
 */
export const PRE_S11_PRODUCTION_STEP_JOBS = Object.freeze(
  youtubeLongformPreS11WorkflowV2.graph.steps.map(
    (step) =>
      Object.freeze({
        jobType: step.key,
        stepKey: step.key,
      }),
  ),
);

export interface BootstrapPreS11ProductionInput {
  readonly kickoffReceiptId: string;
}

export interface BootstrapPreS11ProductionOptions {
  readonly createId?: () => string;
}

export class BootstrapPreS11Production {
  private readonly createId: () => string;

  public constructor(
    private readonly repository:
      ProductionBootstrapRepository,
    private readonly admission:
      ProductionAdmissionGate,
    options: BootstrapPreS11ProductionOptions = {},
  ) {
    this.createId = options.createId ?? randomUUID;
  }

  public async execute(
    input: BootstrapPreS11ProductionInput,
  ): Promise<BootstrappedProductionRuntime> {
    const kickoffReceiptId =
      input.kickoffReceiptId.trim();

    if (kickoffReceiptId === "") {
      throw new DomainError(
        "PRODUCTION_BOOTSTRAP_INVALID",
        "A durable kickoff receipt id is required.",
      );
    }

    await this.admission.assert({ kickoffReceiptId });

    assertWorkflowDefinitionIsValid(
      youtubeLongformPreS11WorkflowV2,
    );

    const stepRuns =
      youtubeLongformPreS11WorkflowV2.graph.steps.map(
        (step) => {
          if (step.maxAttempts === undefined) {
            throw new DomainError(
              "PRODUCTION_BOOTSTRAP_INVALID",
              "Every PRE-S11 step requires an explicit durable retry budget.",
              { stepKey: step.key },
            );
          }

          return {
            id: this.createId(),
            stepKey: step.key,
            maxAttempts: step.maxAttempts,
          };
        },
      );

    return this.repository.bootstrap({
      kickoffReceiptId,
      productionRunId: this.createId(),
      workflowRunId: this.createId(),
      workflowDefinitionId:
        PRE_S11_WORKFLOW_DEFINITION_ID,
      workflowKey:
        youtubeLongformPreS11WorkflowV2.key,
      workflowVersion:
        youtubeLongformPreS11WorkflowV2.versionNumber,
      workflowContentHash:
        computeWorkflowContentHash(
          youtubeLongformPreS11WorkflowV2.graph,
        ),
      workflowGraph:
        youtubeLongformPreS11WorkflowV2.graph,
      stepRuns,
      stepQueueName: PRE_S11_STEP_QUEUE_NAME,
    });
  }
}
