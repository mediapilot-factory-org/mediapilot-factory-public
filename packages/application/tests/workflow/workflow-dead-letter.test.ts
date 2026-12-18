import assert from "node:assert/strict";
import test from "node:test";

import { DomainError } from "@mediapilot/domain";

import {
  ListWorkflowDeadLetters,
} from "../../src/workflow/list-workflow-dead-letters.js";
import {
  RetryWorkflowStep,
} from "../../src/workflow/retry-workflow-step.js";
import type {
  ListWorkflowDeadLettersRepositoryInput,
  RetryWorkflowStepInput,
  WorkflowDeadLetterPage,
  WorkflowDeadLetterRepository,
  WorkflowStepRetryResult,
} from "../../src/workflow/workflow-dead-letter.repository.js";

class FakeRepository implements WorkflowDeadLetterRepository {
  public listInput: ListWorkflowDeadLettersRepositoryInput | null = null;
  public retryInput: RetryWorkflowStepInput | null = null;
  public page: WorkflowDeadLetterPage = {
    items: [],
    nextCursor: null,
  };
  public retryResult: WorkflowStepRetryResult = {
    outcome: "NOT_FOUND",
  };

  public async list(
    input: ListWorkflowDeadLettersRepositoryInput,
  ): Promise<WorkflowDeadLetterPage> {
    this.listInput = input;
    return this.page;
  }

  public async retry(
    input: RetryWorkflowStepInput,
  ): Promise<WorkflowStepRetryResult> {
    this.retryInput = input;
    return this.retryResult;
  }
}

const retryInput: RetryWorkflowStepInput = {
  workspaceId: "workspace-1",
  workflowRunId: "workflow-1",
  stepRunId: "step-1",
  expectedVersion: 4,
  requestedBy: "user-1",
  correlationId: "correlation-1",
  reason: "Input corrected.",
};

test("the DLQ list is bounded and forwards filters", async () => {
  const repository = new FakeRepository();
  const useCase = new ListWorkflowDeadLetters(repository);

  await useCase.execute({
    workspaceId: "workspace-1",
    workflowRunId: "workflow-1",
    status: "FAILED",
    limit: 25,
  });

  assert.deepEqual(repository.listInput, {
    workspaceId: "workspace-1",
    workflowRunId: "workflow-1",
    status: "FAILED",
    limit: 25,
  });
});

test("an invalid DLQ cursor is rejected", async () => {
  await assert.rejects(
    new ListWorkflowDeadLetters(new FakeRepository()).execute({
      workspaceId: "workspace-1",
      cursor: "not-a-cursor",
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "STEP_RUN_INVALID_RETRY_REQUEST");
      return true;
    },
  );
});

test("a targeted retry returns the requeued StepRun", async () => {
  const repository = new FakeRepository();
  repository.retryResult = {
    outcome: "RETRIED",
    stepRun: {
      workspaceId: "workspace-1",
      workflowRunId: "workflow-1",
      stepRunId: "step-1",
      status: "QUEUED",
      manualRetryCount: 1,
      maxManualRetries: 1,
      version: 5,
      inputRef: { storyId: "story-2" },
    },
  };

  const result = await new RetryWorkflowStep(repository)
    .execute(retryInput);

  assert.equal(result.status, "QUEUED");
  assert.deepEqual(repository.retryInput, retryInput);
});

test("retry conflicts expose a stable error", async () => {
  const repository = new FakeRepository();
  repository.retryResult = {
    outcome: "VERSION_CONFLICT",
    actualVersion: 5,
  };

  await assert.rejects(
    new RetryWorkflowStep(repository).execute(retryInput),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "STEP_RUN_VERSION_CONFLICT");
      return true;
    },
  );
});

test("a blank retry reason is rejected before persistence", async () => {
  const repository = new FakeRepository();

  await assert.rejects(
    new RetryWorkflowStep(repository).execute({
      ...retryInput,
      reason: "   ",
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "STEP_RUN_INVALID_RETRY_REQUEST");
      return true;
    },
  );

  assert.equal(repository.retryInput, null);
});

test("an unauthorized retry exposes a stable error", async () => {
  const repository = new FakeRepository();
  repository.retryResult = {
    outcome: "RETRY_NOT_ALLOWED",
  };

  await assert.rejects(
    new RetryWorkflowStep(repository).execute(retryInput),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "STEP_RUN_RETRY_NOT_ALLOWED");
      return true;
    },
  );
});
