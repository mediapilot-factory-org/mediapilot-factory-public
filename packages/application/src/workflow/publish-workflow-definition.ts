import {
  DomainError,
  assertWorkflowDefinitionIsValid,
  type WorkflowDefinition,
} from "@mediapilot/domain";

import {
  computeWorkflowContentHash,
} from "./workflow-content-hash.js";

import type {
  StoredWorkflowDefinition,
  WorkflowDefinitionRepository,
} from "./workflow-definition.repository.js";

export interface PublishWorkflowDefinitionInput {
  id: string;
  definition: WorkflowDefinition;
}

export class PublishWorkflowDefinition {
  public constructor(
    private readonly repository:
      WorkflowDefinitionRepository,
  ) {}

  public async execute(
    input: PublishWorkflowDefinitionInput,
  ): Promise<StoredWorkflowDefinition> {
    const id = input.id.trim();

    if (id.length === 0) {
      throw new DomainError(
        "WORKFLOW_INVALID_DEFINITION",
        "Workflow definition id cannot be blank.",
      );
    }

    assertWorkflowDefinitionIsValid(input.definition);

    if (input.definition.status !== "PUBLISHED") {
      throw new DomainError(
        "WORKFLOW_INVALID_DEFINITION",
        "Only a published workflow definition can be published.",
        {
          status: input.definition.status,
        },
      );
    }

    const contentHash = computeWorkflowContentHash(
      input.definition.graph,
    );

    return this.repository.publish({
      id,
      key: input.definition.key,
      versionNumber: input.definition.versionNumber,
      status: input.definition.status,
      graph: input.definition.graph,
      contentHash,
    });
  }
}
