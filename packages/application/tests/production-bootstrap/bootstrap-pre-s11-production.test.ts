import assert from "node:assert/strict";
import test from "node:test";

import {
  BootstrapPreS11Production,
  PRE_S11_STEP_QUEUE_NAME,
  PRE_S11_WORKFLOW_DEFINITION_ID,
  RecoverProductionBootstraps,
  type BootstrappedProductionRuntime,
  type BootstrapProductionRuntimeRecord,
  type ListPendingProductionBootstrapInput,
  type ProductionBootstrapRepository,
} from "../../src/index.js";

class InMemoryProductionBootstrapRepository
  implements ProductionBootstrapRepository {
  public readonly records:
    BootstrapProductionRuntimeRecord[] = [];
  public readonly listInputs:
    ListPendingProductionBootstrapInput[] = [];
  public pending: string[] = [];
  public failReceiptId: string | null = null;

  public async bootstrap(
    input: BootstrapProductionRuntimeRecord,
  ): Promise<BootstrappedProductionRuntime> {
    this.records.push(input);

    if (input.kickoffReceiptId === this.failReceiptId) {
      throw new Error("bootstrap failed");
    }

    const initial = input.stepRuns[0];

    if (!initial) {
      throw new Error("initial step missing");
    }

    return {
      created: true,
      kickoffReceiptId: input.kickoffReceiptId,
      productionRunId: input.productionRunId,
      workflowRunId: input.workflowRunId,
      workflowDefinitionId: input.workflowDefinitionId,
      workspaceId: "workspace-v1",
      channelProfileId: "channel-v1",
      storyId: "story-v1",
      strategyVersionId: "strategy-v1",
      templateVersionId: "template-v1",
      correlationId: "correlation-v1",
      stepRuns: input.stepRuns.map((step, index) => ({
        ...step,
        status: index === 0 ? "QUEUED" : "BLOCKED",
      })),
      initialJob: {
        contractVersion: 1,
        jobType: initial.stepKey,
        stepKey: initial.stepKey,
        workspaceId: "workspace-v1",
        workflowRunId: input.workflowRunId,
        stepRunId: initial.id,
        resourceId: "story-v1",
        attemptNumber: 1,
        correlationId: "correlation-v1",
        idempotencyKey: "fixture",
        jobId: "job-v1",
      },
    };
  }

  public async listPendingReceiptIds(
    input: ListPendingProductionBootstrapInput,
  ): Promise<readonly string[]> {
    this.listInputs.push(input);
    return this.pending.slice(0, input.batchSize);
  }
}

function sequentialIdFactory(): () => string {
  let next = 0;

  return () => {
    next += 1;
    return `generated-id-${next}`;
  };
}

const allowAdmission = Object.freeze({
  async assert() {},
});

test("bootstrap requests the exact immutable PRE-S11 runtime", async () => {
  const repository =
    new InMemoryProductionBootstrapRepository();
  const bootstrap = new BootstrapPreS11Production(
    repository,
    allowAdmission,
    { createId: sequentialIdFactory() },
  );

  const result = await bootstrap.execute({
    kickoffReceiptId: "receipt-v1",
  });

  assert.equal(result.created, true);
  assert.equal(repository.records.length, 1);

  const record = repository.records[0];

  assert.ok(record);
  assert.equal(
    record.workflowDefinitionId,
    PRE_S11_WORKFLOW_DEFINITION_ID,
  );
  assert.equal(record.workflowKey, "youtube-longform");
  assert.equal(record.workflowVersion, 2);
  assert.equal(record.workflowGraph.steps.length, 10);
  assert.equal(record.stepRuns.length, 10);
  assert.equal(record.stepQueueName, PRE_S11_STEP_QUEUE_NAME);
  assert.deepEqual(
    record.stepRuns.map((step) => step.stepKey),
    record.workflowGraph.steps.map((step) => step.key),
  );
  assert.equal(
    record.stepRuns.every(
      (step) => step.maxAttempts === 1,
    ),
    true,
  );
  assert.equal(
    record.stepRuns.some(
      (step) =>
        [
          "platform.publish",
          "analytics.bootstrap",
        ].includes(step.stepKey),
    ),
    false,
  );
});

test("pending receipts are replayed independently and failures remain visible", async () => {
  const repository =
    new InMemoryProductionBootstrapRepository();
  repository.pending = ["receipt-a", "receipt-b"];
  repository.failReceiptId = "receipt-b";

  const recovery =
    new RecoverProductionBootstraps(repository, allowAdmission);
  const result = await recovery.execute({ batchSize: 20 });

  assert.deepEqual(repository.listInputs, [{ batchSize: 20 }]);
  assert.equal(result.selectedCount, 2);
  assert.equal(result.bootstrappedCount, 1);
  assert.equal(result.failures.length, 1);
  assert.equal(
    result.failures[0]?.kickoffReceiptId,
    "receipt-b",
  );
  assert.match(
    String(result.failures[0]?.error),
    /bootstrap failed/,
  );
});
