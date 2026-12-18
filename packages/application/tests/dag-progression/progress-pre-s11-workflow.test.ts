import assert from "node:assert/strict";
import test from "node:test";

import {
  PRE_S11_STEP_QUEUE_NAME,
  PRE_S11_WORKFLOW_DEFINITION_ID,
  ProgressPreS11Workflow,
  RecoverPreS11DagProgression,
  type DurableDagProgressionRepository,
  type DurableDagProgressionResult,
  type ListProgressablePreS11WorkflowsInput,
  type ProgressPreS11WorkflowRecord,
} from "../../src/index.js";
import {
  DomainError,
  youtubeLongformPreS11WorkflowV2,
} from "@mediapilot/domain";

const result: DurableDagProgressionResult = {
  workflowRunId: "workflow-1",
  productionRunId: "production-1",
  workflowStatus: "RUNNING",
  productionStatus: "RUNNING",
  terminal: false,
  steps: [],
  newlyQueuedJobs: [],
};

class FakeRepository
  implements DurableDagProgressionRepository {
  public progressInputs: ProgressPreS11WorkflowRecord[] = [];
  public listInputs:
    ListProgressablePreS11WorkflowsInput[] = [];
  public workflowRunIds: readonly string[] = ["workflow-1"];

  public async progress(
    input: ProgressPreS11WorkflowRecord,
  ): Promise<DurableDagProgressionResult> {
    this.progressInputs.push(input);
    return result;
  }

  public async listProgressableWorkflowRunIds(
    input: ListProgressablePreS11WorkflowsInput,
  ): Promise<readonly string[]> {
    this.listInputs.push(input);
    return this.workflowRunIds;
  }
}

test("progression delegates the exact immutable PRE-S11 graph and StepJobV1 queue", async () => {
  const repository = new FakeRepository();
  const useCase = new ProgressPreS11Workflow(repository);

  await useCase.execute({ workflowRunId: " workflow-1 " });

  assert.equal(repository.progressInputs.length, 1);
  const input = repository.progressInputs[0];
  assert.equal(input?.workflowRunId, "workflow-1");
  assert.equal(
    input?.workflowDefinitionId,
    PRE_S11_WORKFLOW_DEFINITION_ID,
  );
  assert.equal(input?.workflowVersion, 2);
  assert.equal(input?.stepQueueName, PRE_S11_STEP_QUEUE_NAME);
  assert.deepEqual(
    input?.workflowGraph,
    youtubeLongformPreS11WorkflowV2.graph,
  );
  assert.match(input?.workflowContentHash ?? "", /^[0-9a-f]{64}$/);
});

test("blank WorkflowRun authority is rejected before persistence", async () => {
  const repository = new FakeRepository();

  await assert.rejects(
    new ProgressPreS11Workflow(repository).execute({
      workflowRunId: " ",
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "DAG_PROGRESSION_INVALID");
      return true;
    },
  );
  assert.deepEqual(repository.progressInputs, []);
});

test("recovery selects active PRE-S11 runs only through PostgreSQL authority", async () => {
  const repository = new FakeRepository();
  const recovery = new RecoverPreS11DagProgression(repository);

  const recovered = await recovery.execute({ batchSize: 25 });

  assert.deepEqual(repository.listInputs, [{
    workflowDefinitionId: PRE_S11_WORKFLOW_DEFINITION_ID,
    batchSize: 25,
  }]);
  assert.equal(recovered.selectedCount, 1);
  assert.equal(recovered.progressedCount, 0);
  assert.equal(recovered.queuedJobCount, 0);
  assert.deepEqual(recovered.failures, []);
});
