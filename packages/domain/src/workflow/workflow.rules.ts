import { DomainError } from "../errors.js";

import type {
  WorkflowDefinition,
  WorkflowStepDefinition,
} from "./workflow-definition.js";

function assertOrdersAreSequential(
  steps: readonly WorkflowStepDefinition[],
): void {
  for (const [index, step] of steps.entries()) {
    const expectedOrder = index + 1;

    if (step.order !== expectedOrder) {
      throw new DomainError(
        "WORKFLOW_INVALID_STEP_ORDER",
        "Workflow step orders must be sequential.",
        {
          stepKey: step.key,
          actualOrder: step.order,
          expectedOrder,
        },
      );
    }
  }
}

function assertStepKeysAreUnique(
  steps: readonly WorkflowStepDefinition[],
): void {
  const seenKeys = new Set<string>();

  for (const step of steps) {
    if (seenKeys.has(step.key)) {
      throw new DomainError(
        "WORKFLOW_DUPLICATE_STEP",
        "Workflow step keys must be unique.",
        {
          stepKey: step.key,
        },
      );
    }

    seenKeys.add(step.key);
  }
}

function assertDependenciesExistAndPrecedeSteps(
  steps: readonly WorkflowStepDefinition[],
): void {
  const knownOrders = new Map(
    steps.map((step) => [step.key, step.order]),
  );

  for (const step of steps) {
    const uniqueDependencies = new Set(step.dependencies);

    if (uniqueDependencies.size !== step.dependencies.length) {
      throw new DomainError(
        "WORKFLOW_DUPLICATE_DEPENDENCY",
        "A workflow step cannot repeat a dependency.",
        {
          stepKey: step.key,
        },
      );
    }

    for (const dependency of step.dependencies) {
      const dependencyOrder = knownOrders.get(dependency);

      if (dependencyOrder === undefined) {
        throw new DomainError(
          "WORKFLOW_UNKNOWN_DEPENDENCY",
          "Every workflow dependency must reference an existing step.",
          {
            stepKey: step.key,
            dependency,
          },
        );
      }

      if (dependency === step.key) {
        throw new DomainError(
          "WORKFLOW_SELF_DEPENDENCY",
          "A workflow step cannot depend on itself.",
          {
            stepKey: step.key,
          },
        );
      }

      if (dependencyOrder >= step.order) {
        throw new DomainError(
          "WORKFLOW_INVALID_DEPENDENCY_ORDER",
          "A workflow step can only depend on an earlier step.",
          {
            stepKey: step.key,
            stepOrder: step.order,
            dependency,
            dependencyOrder,
          },
        );
      }
    }
  }
}

function assertRetryBudgetsAreValid(
  steps: readonly WorkflowStepDefinition[],
): void {
  for (const step of steps) {
    if (
      step.maxAttempts !== undefined &&
      (
        !Number.isSafeInteger(step.maxAttempts) ||
        step.maxAttempts < 1
      )
    ) {
      throw new DomainError(
        "WORKFLOW_INVALID_DEFINITION",
        "Workflow maxAttempts must be a positive safe integer when present.",
        {
          stepKey: step.key,
          maxAttempts: step.maxAttempts,
        },
      );
    }
  }
}

export function assertWorkflowDefinitionIsValid(
  definition: WorkflowDefinition,
): void {
  if (definition.key.trim() === "") {
    throw new DomainError(
      "WORKFLOW_INVALID_DEFINITION",
      "Workflow definition key cannot be blank.",
    );
  }

  if (
    !Number.isInteger(definition.versionNumber) ||
    definition.versionNumber < 1
  ) {
    throw new DomainError(
      "WORKFLOW_INVALID_DEFINITION",
      "Workflow definition version must be a positive integer.",
      {
        versionNumber: definition.versionNumber,
      },
    );
  }

  if (definition.graph.steps.length === 0) {
    throw new DomainError(
      "WORKFLOW_INVALID_DEFINITION",
      "Workflow definition must contain at least one step.",
    );
  }

  assertOrdersAreSequential(definition.graph.steps);
  assertStepKeysAreUnique(definition.graph.steps);
  assertDependenciesExistAndPrecedeSteps(
    definition.graph.steps,
  );
  assertRetryBudgetsAreValid(
    definition.graph.steps,
  );
}
