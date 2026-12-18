import assert from "node:assert/strict";
import test from "node:test";

import type {
  ListWorkflowDeadLettersRepositoryInput,
  RetryWorkflowStepInput,
  WorkflowDeadLetterPage,
  WorkflowDeadLetterRepository,
  WorkflowStepRetryResult,
} from "@mediapilot/application";

import { buildApp } from "../src/app.js";
import { FakeApiActorRepository, testAuthorization } from "./fake-api-actor.js";

const workspaceId =
  "11111111-1111-4111-8111-111111111111";
const workflowRunId =
  "22222222-2222-4222-8222-222222222222";
const stepRunId =
  "33333333-3333-4333-8333-333333333333";
const retryCorrelationId =
  "66666666-6666-4666-8666-666666666666";

class FakeDeadLetterRepository
  implements WorkflowDeadLetterRepository {
  public listInput: ListWorkflowDeadLettersRepositoryInput | null = null;
  public retryInput: RetryWorkflowStepInput | null = null;
  public page: WorkflowDeadLetterPage = {
    items: [{
      workspaceId,
      workflowRunId,
      stepRunId,
      stepKey: "render.video",
      status: "FAILED",
      attemptCount: 3,
      maxAttempts: 3,
      manualRetryCount: 0,
      maxManualRetries: 1,
      version: 4,
      errorCode: "MPF-RENDER-001",
      errorClassification: "TRANSIENT",
      errorMessage: "Renderer unavailable.",
      retryAt: null,
      inputRef: { renderPlanId: "plan-1" },
      outputRef: null,
      startedAt: new Date("2026-07-20T10:00:00.000Z"),
      finishedAt: new Date("2026-07-20T10:01:00.000Z"),
      lastJobAttemptId:
        "44444444-4444-4444-8444-444444444444",
      lastJobAttemptStatus: "FAILED",
    }],
    nextCursor: null,
  };
  public retryResult: WorkflowStepRetryResult = {
    outcome: "RETRIED",
    stepRun: {
      workspaceId,
      workflowRunId,
      stepRunId,
      status: "QUEUED",
      manualRetryCount: 1,
      maxManualRetries: 1,
      version: 5,
      inputRef: { renderPlanId: "plan-1" },
    },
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

test("GET /api/v1/workflows/dlq lists operable failures", async (context) => {
  const repository = new FakeDeadLetterRepository();
  const app = buildApp({
    logger: false,
    workflowDeadLetterRepository: repository,
    apiActorRepository: new FakeApiActorRepository("OPERATOR"),
  });
  context.after(async () => app.close());

  const response = await app.inject({
    method: "GET",
    url:
      "/api/v1/workflows/dlq" +
      `?workspaceId=${workspaceId}` +
      `&workflowRunId=${workflowRunId}` +
      "&status=FAILED&limit=25",
    headers: { authorization: testAuthorization },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().items[0].stepRunId, stepRunId);
  assert.equal(
    response.json().items[0].finishedAt,
    "2026-07-20T10:01:00.000Z",
  );
  assert.equal(
    response.json().items[0].errorMessage,
    "The step exhausted its automatic retries.",
  );
  assert.equal(repository.listInput?.limit, 25);
});

test("GET rejects an invalid DLQ filter", async (context) => {
  const app = buildApp({
    logger: false,
    workflowDeadLetterRepository:
      new FakeDeadLetterRepository(),
    apiActorRepository: new FakeApiActorRepository("OPERATOR"),
  });
  context.after(async () => app.close());

  const response = await app.inject({
    method: "GET",
    url:
      "/api/v1/workflows/dlq" +
      `?workspaceId=${workspaceId}&status=RUNNING`,
    headers: { authorization: testAuthorization },
  });

  assert.equal(response.statusCode, 422);
  assert.equal(
    response.json().error.code,
    "STEP_RUN_INVALID_RETRY_REQUEST",
  );
});

test("POST retries exactly the targeted StepRun", async (context) => {
  const repository = new FakeDeadLetterRepository();
  const app = buildApp({
    logger: false,
    workflowDeadLetterRepository: repository,
    apiActorRepository: new FakeApiActorRepository("OPERATOR"),
  });
  context.after(async () => app.close());

  const response = await app.inject({
    method: "POST",
    url:
      `/api/v1/workflows/${workflowRunId}` +
      `/steps/${stepRunId}/retry`,
    payload: {
      workspaceId,
      expectedVersion: 4,
      reason: "Corrected render plan.",
    },
    headers: {
      authorization: testAuthorization,
      "x-correlation-id": retryCorrelationId,
    },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().status, "QUEUED");
  assert.equal(repository.retryInput?.stepRunId, stepRunId);
});

test("POST maps an optimistic conflict to 409", async (context) => {
  const repository = new FakeDeadLetterRepository();
  repository.retryResult = {
    outcome: "VERSION_CONFLICT",
    actualVersion: 5,
  };
  const app = buildApp({
    logger: false,
    workflowDeadLetterRepository: repository,
    apiActorRepository: new FakeApiActorRepository("OPERATOR"),
  });
  context.after(async () => app.close());

  const response = await app.inject({
    method: "POST",
    url:
      `/api/v1/workflows/${workflowRunId}` +
      `/steps/${stepRunId}/retry`,
    payload: {
      workspaceId,
      expectedVersion: 4,
      reason: "Retry after correction.",
    },
    headers: { authorization: testAuthorization, "x-correlation-id": retryCorrelationId },
  });

  assert.equal(response.statusCode, 409);
  assert.equal(
    response.json().error.code,
    "STEP_RUN_VERSION_CONFLICT",
  );
});

test("POST maps a non-operable StepRun to 409", async (context) => {
  const repository = new FakeDeadLetterRepository();
  repository.retryResult = { outcome: "NOT_OPERABLE" };
  const app = buildApp({
    logger: false,
    workflowDeadLetterRepository: repository,
    apiActorRepository: new FakeApiActorRepository("OPERATOR"),
  });
  context.after(async () => app.close());

  const response = await app.inject({
    method: "POST",
    url:
      `/api/v1/workflows/${workflowRunId}` +
      `/steps/${stepRunId}/retry`,
    payload: {
      workspaceId,
      expectedVersion: 4,
      reason: "Retry after correction.",
    },
    headers: { authorization: testAuthorization, "x-correlation-id": retryCorrelationId },
  });

  assert.equal(response.statusCode, 409);
  assert.equal(
    response.json().error.code,
    "STEP_RUN_NOT_OPERABLE",
  );
});

test("POST maps an unauthorized operator to 409", async (context) => {
  const repository = new FakeDeadLetterRepository();
  repository.retryResult = {
    outcome: "RETRY_NOT_ALLOWED",
  };
  const app = buildApp({
    logger: false,
    workflowDeadLetterRepository: repository,
    apiActorRepository: new FakeApiActorRepository("OPERATOR"),
  });
  context.after(async () => app.close());

  const response = await app.inject({
    method: "POST",
    url:
      `/api/v1/workflows/${workflowRunId}` +
      `/steps/${stepRunId}/retry`,
    payload: {
      workspaceId,
      expectedVersion: 4,
      reason: "Retry after correction.",
    },
    headers: { authorization: testAuthorization, "x-correlation-id": retryCorrelationId },
  });

  assert.equal(response.statusCode, 409);
  assert.equal(
    response.json().error.code,
    "STEP_RUN_RETRY_NOT_ALLOWED",
  );
});

test("GET maps missing or malformed scope to stable 422 errors", async (context) => {
  const app = buildApp({
    logger: false,
    workflowDeadLetterRepository:
      new FakeDeadLetterRepository(),
    apiActorRepository: new FakeApiActorRepository("OPERATOR"),
  });
  context.after(async () => app.close());

  for (const url of [
    "/api/v1/workflows/dlq",
    "/api/v1/workflows/dlq?workspaceId=not-a-uuid",
  ]) {
    const response = await app.inject({
      method: "GET",
      url,
      headers: { authorization: testAuthorization },
    });

    assert.equal(response.statusCode, 422);
    assert.equal(
      response.json().error.code,
      "STEP_RUN_INVALID_RETRY_REQUEST",
    );
  }
});

test("POST maps malformed retry requests to stable 422 errors", async (context) => {
  const repository = new FakeDeadLetterRepository();
  const app = buildApp({
    logger: false,
    workflowDeadLetterRepository: repository,
    apiActorRepository: new FakeApiActorRepository("OPERATOR"),
  });
  context.after(async () => app.close());

  const retryUrl =
    `/api/v1/workflows/${workflowRunId}` +
    `/steps/${stepRunId}/retry`;
  const validPayload = {
    workspaceId,
    expectedVersion: 4,
    reason: "Corrected input.",
  };
  const requests = [
    {
      method: "POST" as const,
      url: retryUrl,
    },
    {
      method: "POST" as const,
      url: retryUrl,
      payload: {
        ...validPayload,
        reason: undefined,
      },
    },
    {
      method: "POST" as const,
      url: retryUrl,
      payload: {
        ...validPayload,
        replacementInputRef: "not-an-object",
      },
    },
    {
      method: "POST" as const,
      url:
        "/api/v1/workflows/not-a-uuid" +
        `/steps/${stepRunId}/retry`,
      payload: validPayload,
    },
  ];

  for (const request of requests) {
    const response = await app.inject({
      ...request,
      headers: {
        authorization: testAuthorization,
        "x-correlation-id": retryCorrelationId,
      },
    });

    assert.equal(response.statusCode, 422);
    assert.equal(
      response.json().error.code,
      "STEP_RUN_INVALID_RETRY_REQUEST",
    );
  }

  assert.equal(repository.retryInput, null);
});

test("DLQ commands deny unauthenticated and wrong-role actors before mutation", async (context) => {
  const repository = new FakeDeadLetterRepository();
  const app = buildApp({
    logger: false,
    workflowDeadLetterRepository: repository,
    apiActorRepository: new FakeApiActorRepository("VIEWER"),
  });
  context.after(async () => app.close());
  const url = `/api/v1/workflows/${workflowRunId}/steps/${stepRunId}/retry`;

  const unauthenticated = await app.inject({
    method: "POST",
    url,
    payload: { workspaceId, expectedVersion: 4, reason: "Operator correction." },
  });
  assert.equal(unauthenticated.statusCode, 401);

  const unauthorized = await app.inject({
    method: "POST",
    url,
    headers: {
      authorization: testAuthorization,
      "x-correlation-id": retryCorrelationId,
    },
    payload: { workspaceId, expectedVersion: 4, reason: "Operator correction." },
  });
  assert.equal(unauthorized.statusCode, 403);
  assert.equal(repository.retryInput, null);
});

test("DLQ retry rejects caller-supplied actor and correlation fields", async (context) => {
  const repository = new FakeDeadLetterRepository();
  const app = buildApp({
    logger: false,
    workflowDeadLetterRepository: repository,
    apiActorRepository: new FakeApiActorRepository("OPERATOR"),
  });
  context.after(async () => app.close());
  const response = await app.inject({
    method: "POST",
    url: `/api/v1/workflows/${workflowRunId}/steps/${stepRunId}/retry`,
    headers: {
      authorization: testAuthorization,
      "x-correlation-id": retryCorrelationId,
    },
    payload: {
      workspaceId,
      expectedVersion: 4,
      reason: "Operator correction.",
      requestedBy: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      correlationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    },
  });
  assert.equal(response.statusCode, 422);
  assert.equal(repository.retryInput, null);
});
