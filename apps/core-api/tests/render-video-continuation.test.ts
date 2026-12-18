import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { FakeApiActorRepository, testActorId } from "./fake-api-actor.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const workflowRunId = "6fa931fd-3f7d-5d94-a535-4f18153fe2be";
const stepRunId = "e21a7372-000f-53b0-865a-ef96051c2ae4";
const correlationId = "55555555-5555-4555-8555-555555555555";
const url = `/api/v1/workflows/${workflowRunId}/steps/${stepRunId}/video-continuation`;
const headers = {
  authorization: `Bearer ${"operator-test-token-".padEnd(43, "x")}`,
  "x-correlation-id": correlationId,
};

class Repository {
  inputs: unknown[] = [];
  async continueAfterFix(input: unknown) {
    this.inputs.push(input);
    return {
      schemaVersion: "render-video-continuation.v1",
      workspaceId,
      workflowRunId,
      stepRunId,
      evidenceHash: "b".repeat(64),
      nextAttemptNumber: 4,
      nextReconciledReplayCount: 2,
      approvedAt: "2026-09-09T12:00:00.000Z",
    } as const;
  }
}

class SubtitleRepository {
  inputs: unknown[] = [];
  async continueAfterFix(input: unknown) {
    this.inputs.push(input);
    return {
      schemaVersion: "render-video-continuation.v2",
      workspaceId,
      workflowRunId,
      stepRunId,
      evidenceHash: "c".repeat(64),
      nextAttemptNumber: 5,
      nextReconciledReplayCount: 3,
      maxUses: 1,
      approvedAt: "2026-09-10T12:00:00.000Z",
      consumedAt: "2026-09-10T12:00:00.000Z",
    } as const;
  }
}

test("video continuation authenticates and authorizes attempt four without a manual retry", async (context) => {
  const repository = new Repository();
  const options = {
    logger: false,
    apiActorRepository: new FakeApiActorRepository("OPERATOR"),
    renderVideoContinuationRepository: repository,
  } as Parameters<typeof buildApp>[0] & { renderVideoContinuationRepository: Repository };
  const app = buildApp(options);
  context.after(() => app.close());
  const response = await app.inject({
    method: "POST",
    url,
    headers,
    payload: {
      workspaceId,
      expectedVersion: 9,
      reason: "Continue exact S10BIS-019 render.video after canonical PCM fix deployment",
    },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(repository.inputs.length, 1);
  assert.equal((repository.inputs[0] as { requestedBy: string }).requestedBy, testActorId);
  assert.equal((repository.inputs[0] as { correlationId: string }).correlationId, correlationId);
  assert.deepEqual(response.json(), {
    schemaVersion: "render-video-continuation.v1",
    workspaceId,
    workflowRunId,
    stepRunId,
    evidenceHash: "b".repeat(64),
    nextAttemptNumber: 4,
    nextReconciledReplayCount: 2,
    approvedAt: "2026-09-09T12:00:00.000Z",
    retryTriggered: true,
  });
});

test("video continuation rejects viewer and caller-supplied authority fields", async (context) => {
  const repository = new Repository();
  const app = buildApp({
    logger: false,
    apiActorRepository: new FakeApiActorRepository("VIEWER"),
    renderVideoContinuationRepository: repository,
  } as Parameters<typeof buildApp>[0] & { renderVideoContinuationRepository: Repository });
  context.after(() => app.close());
  const payload = {
    workspaceId,
    expectedVersion: 9,
    reason: "Continue exact S10BIS-019 render.video after canonical PCM fix deployment",
  };
  assert.equal((await app.inject({ method: "POST", url, headers, payload })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url, headers, payload: { ...payload, requestedBy: testActorId } })).statusCode, 422);
  assert.equal(repository.inputs.length, 0);
});

test("video subtitle continuation accepts only the approved revision and returns attempt five authority", async (context) => {
  const repository = new SubtitleRepository();
  const app = buildApp({
    logger: false,
    apiActorRepository: new FakeApiActorRepository("OPERATOR"),
    renderVideoContinuationRepository: repository,
  } as Parameters<typeof buildApp>[0] & { renderVideoContinuationRepository: SubtitleRepository });
  context.after(() => app.close());
  const payload = {
    workspaceId,
    expectedVersion: 12,
    reason: "Continue the exact subtitle-failed render.video after revision 547fa2b is deployed",
    sourceRevision: "9b5b3c88aa67fc5a85226192779ddcf2873fe124",
  };
  const rejected = await app.inject({
    method: "POST",
    url,
    headers,
    payload: { ...payload, sourceRevision: "0".repeat(40) },
  });
  assert.equal(rejected.statusCode, 422);
  assert.equal(repository.inputs.length, 0);
  const response = await app.inject({ method: "POST", url, headers, payload });
  assert.equal(response.statusCode, 200);
  assert.equal((repository.inputs[0] as { sourceRevision: string }).sourceRevision, payload.sourceRevision);
  assert.deepEqual(response.json(), {
    schemaVersion: "render-video-continuation.v2",
    workspaceId,
    workflowRunId,
    stepRunId,
    evidenceHash: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    nextAttemptNumber: 5,
    nextReconciledReplayCount: 3,
    maxUses: 1,
    approvedAt: "2026-09-10T12:00:00.000Z",
    consumedAt: "2026-09-10T12:00:00.000Z",
    retryTriggered: true,
  });
  assert.equal((await app.inject({
    method: "POST",
    url,
    headers,
    payload: { ...payload, sourceRevision: "0".repeat(40) },
  })).statusCode, 422);
});
