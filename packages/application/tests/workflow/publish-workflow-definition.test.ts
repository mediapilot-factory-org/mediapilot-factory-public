import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  youtubeLongformWorkflowV1,
  type WorkflowDefinition,
} from "@mediapilot/domain";

import {
  PublishWorkflowDefinition,
  canonicalizeWorkflowGraph,
  computeWorkflowContentHash,
  type PublishWorkflowDefinitionRecord,
  type StoredWorkflowDefinition,
  type WorkflowDefinitionRepository,
} from "../../src/index.js";

class InMemoryWorkflowDefinitionRepository
  implements WorkflowDefinitionRepository {
  public receivedInput:
    | PublishWorkflowDefinitionRecord
    | null = null;

  public async publish(
    input: PublishWorkflowDefinitionRecord,
  ): Promise<StoredWorkflowDefinition> {
    this.receivedInput = input;

    return {
      ...input,
      createdAt: new Date(
        "2026-07-16T12:00:00.000Z",
      ),
    };
  }
}

test("the workflow graph has a deterministic canonical representation", () => {
  const reorderedDefinition: WorkflowDefinition = {
    status: "PUBLISHED",
    versionNumber: 1,
    key: "youtube-longform",
    graph: {
      steps: youtubeLongformWorkflowV1.graph.steps.map(
        (step) => ({
          expectedOutput: step.expectedOutput,
          dependencies: [...step.dependencies],
          kind: step.kind,
          key: step.key,
          order: step.order,
        }),
      ),
    },
  };

  assert.equal(
    canonicalizeWorkflowGraph(
      reorderedDefinition.graph,
    ),
    canonicalizeWorkflowGraph(
      youtubeLongformWorkflowV1.graph,
    ),
  );
});

test("the workflow content hash is a lowercase SHA-256", () => {
  const contentHash = computeWorkflowContentHash(
    youtubeLongformWorkflowV1.graph,
  );

  assert.match(contentHash, /^[0-9a-f]{64}$/);
});

test("the same workflow graph always produces the same hash", () => {
  assert.equal(
    computeWorkflowContentHash(
      youtubeLongformWorkflowV1.graph,
    ),
    computeWorkflowContentHash(
      structuredClone(
        youtubeLongformWorkflowV1.graph,
      ),
    ),
  );
});

test("changing the workflow graph changes its hash", () => {
  const changedDefinition: WorkflowDefinition = {
    ...youtubeLongformWorkflowV1,
    graph: {
      steps: youtubeLongformWorkflowV1.graph.steps.map(
        (step) =>
          step.key === "quality.run"
            ? {
                ...step,
                expectedOutput:
                  "A deliberately different output.",
              }
            : step,
      ),
    },
  };

  assert.notEqual(
    computeWorkflowContentHash(
      youtubeLongformWorkflowV1.graph,
    ),
    computeWorkflowContentHash(
      changedDefinition.graph,
    ),
  );
});

test("the publication use case validates and publishes the workflow", async () => {
  const repository =
    new InMemoryWorkflowDefinitionRepository();

  const publishWorkflow =
    new PublishWorkflowDefinition(repository);

  const result = await publishWorkflow.execute({
    id: "00000000-0000-4000-8000-000000000801",
    definition: youtubeLongformWorkflowV1,
  });

  const receivedInput = repository.receivedInput;

  assert.ok(receivedInput);
  assert.equal(
    receivedInput.key,
    "youtube-longform",
  );
  assert.equal(receivedInput.versionNumber, 1);
  assert.equal(receivedInput.status, "PUBLISHED");
  assert.equal(
    receivedInput.graph.steps.length,
    12,
  );
  assert.match(
    receivedInput.contentHash,
    /^[0-9a-f]{64}$/,
  );

  assert.deepEqual(result, {
    ...receivedInput,
    createdAt: new Date(
      "2026-07-16T12:00:00.000Z",
    ),
  });
});

test("a draft workflow cannot be published", async () => {
  const repository =
    new InMemoryWorkflowDefinitionRepository();

  const publishWorkflow =
    new PublishWorkflowDefinition(repository);

  const draftDefinition: WorkflowDefinition = {
    ...youtubeLongformWorkflowV1,
    status: "DRAFT",
  };

  await assert.rejects(
    async () => {
      await publishWorkflow.execute({
        id: "00000000-0000-4000-8000-000000000801",
        definition: draftDefinition,
      });
    },
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(
        error.code,
        "WORKFLOW_INVALID_DEFINITION",
      );
      return true;
    },
  );

  assert.equal(repository.receivedInput, null);
});
