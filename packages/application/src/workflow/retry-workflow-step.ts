import { DomainError } from "@mediapilot/domain";

import type {
  RetriedWorkflowStep,
  RetryWorkflowStepInput,
  WorkflowDeadLetterRepository,
} from "./workflow-dead-letter.repository.js";

function assertNonBlank(name: string, value: unknown): void {
  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new DomainError(
      "STEP_RUN_INVALID_RETRY_REQUEST",
      `${name} must not be blank.`,
      { field: name },
    );
  }
}

export class RetryWorkflowStep {
  public constructor(
    private readonly repository: WorkflowDeadLetterRepository,
  ) {}

  public async execute(
    input: RetryWorkflowStepInput,
  ): Promise<RetriedWorkflowStep> {
    assertNonBlank("workspaceId", input.workspaceId);
    assertNonBlank("workflowRunId", input.workflowRunId);
    assertNonBlank("stepRunId", input.stepRunId);
    assertNonBlank("requestedBy", input.requestedBy);
    assertNonBlank("correlationId", input.correlationId);
    assertNonBlank("reason", input.reason);

    if (
      !Number.isInteger(input.expectedVersion) ||
      input.expectedVersion < 1
    ) {
      throw new DomainError(
        "STEP_RUN_INVALID_RETRY_REQUEST",
        "expectedVersion must be a positive integer.",
        { field: "expectedVersion" },
      );
    }

    const result = await this.repository.retry(input);

    switch (result.outcome) {
      case "RETRIED":
        return result.stepRun;
      case "NOT_FOUND":
        throw new DomainError(
          "STEP_RUN_NOT_FOUND",
          "The StepRun was not found.",
          { stepRunId: input.stepRunId },
        );
      case "NOT_OPERABLE":
        throw new DomainError(
          "STEP_RUN_NOT_OPERABLE",
          "The StepRun is not an operable dead-letter entry.",
          { stepRunId: input.stepRunId },
        );
      case "RETRY_NOT_ALLOWED":
        throw new DomainError(
          "STEP_RUN_RETRY_NOT_ALLOWED",
          "The requested operator cannot retry this StepRun.",
          {
            stepRunId: input.stepRunId,
            workspaceId: input.workspaceId,
          },
        );
      case "VERSION_CONFLICT":
        throw new DomainError(
          "STEP_RUN_VERSION_CONFLICT",
          "The StepRun version changed before the retry was applied.",
          {
            expectedVersion: input.expectedVersion,
            actualVersion: result.actualVersion,
          },
        );
    }
  }
}
