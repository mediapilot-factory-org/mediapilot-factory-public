import assert from "node:assert/strict";
import test from "node:test";
import { StepExecutionError, type ApiActorRepository, type YoutubeMetadataApprovalRepository } from "@mediapilot/application";
import { buildApp } from "../src/app.js";
import { testAuthorization } from "./fake-api-actor.js";

const workspaceId = "22222222-2222-4222-8222-222222222222";
const productionRunId = "33333333-3333-4333-8333-333333333333";
const scriptVersionId = "44444444-4444-4444-8444-444444444444";
const actorId = "11111111-1111-4111-8111-111111111111";
const metadata = { title: "Approved title", description: "Exact approved description", tags: ["approved"], chapters: [], categoryId: null };
const body = { workspaceId, productionRunId, scriptVersionId, metadata };
const actorRepository: ApiActorRepository = {
  async authenticateTokenHash() { return { credentialId: "55555555-5555-4555-8555-555555555555", userId: actorId }; },
  async findWorkspaceRole() { throw new Error("Membership must be checked transactionally with the production scope."); },
  async findChannelRole() { throw new Error("Membership must be checked transactionally with the production scope."); },
};

function setup(approve: YoutubeMetadataApprovalRepository["approve"]) {
  return buildApp({ logger: false, apiActorRepository: actorRepository, youtubeMetadataApprovalRepository: { approve } });
}

test("metadata approval requires authentication before any durable write", async () => {
  let calls = 0;
  const app = setup(async () => { calls += 1; throw new Error("must not run"); });
  try {
    const response = await app.inject({ method: "POST", url: "/api/v1/youtube/metadata-approvals", payload: body });
    assert.equal(response.statusCode, 401);
    assert.equal(calls, 0);
  } finally { await app.close(); }
});

test("metadata approval binds the authenticated actor and exact supplied scope without echoing editorial content", async () => {
  let observed: Parameters<YoutubeMetadataApprovalRepository["approve"]>[0] | undefined;
  const app = setup(async (input) => {
    observed = input;
    return { schemaVersion: "youtube-metadata-approval.v1", id: "approval-1", workspaceId, productionRunId, scriptVersionId, storyId: "story-1", scriptOutputHash: "a".repeat(64), approvedBy: actorId, approvedAt: input.occurredAt.toISOString(), metadata, contentHash: "b".repeat(64) };
  });
  try {
    const response = await app.inject({ method: "POST", url: "/api/v1/youtube/metadata-approvals", headers: { authorization: testAuthorization }, payload: body });
    assert.equal(response.statusCode, 201);
    assert.ok(observed);
    assert.equal(observed.actorId, actorId);
    assert.equal(observed.workspaceId, workspaceId);
    assert.equal(observed.productionRunId, productionRunId);
    assert.equal(observed.scriptVersionId, scriptVersionId);
    assert.deepEqual(observed.metadata, metadata);
    assert.ok(observed.occurredAt instanceof Date);
    assert.deepEqual(response.json(), { approvalId: "approval-1", contentHash: "b".repeat(64) });
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.body.includes(metadata.description), false);
  } finally { await app.close(); }
});

test("metadata approval rejects unknown fields, spoofed actors and malformed scopes before persistence", async () => {
  let calls = 0;
  const app = setup(async () => { calls += 1; throw new Error("must not run"); });
  try {
    for (const payload of [null, [], {}, { ...body, actorId }, { ...body, channelProfileId: productionRunId }, { ...body, workspaceId: "invalid" }, { ...body, productionRunId: "invalid" }, { ...body, scriptVersionId: "invalid" }, { ...body, metadata: null }, { ...body, metadata: [] }]) {
      const response = await app.inject({ method: "POST", url: "/api/v1/youtube/metadata-approvals", headers: { authorization: testAuthorization, "content-type": "application/json" }, payload: JSON.stringify(payload) });
      assert.equal(response.statusCode, 422);
      assert.equal(response.json().error.code, "YOUTUBE_METADATA_APPROVAL_INVALID");
    }
    assert.equal(calls, 0);
  } finally { await app.close(); }
});

test("approval authority failures remain stable and sanitized", async () => {
  for (const [code, status] of [["YOUTUBE_METADATA_APPROVAL_FORBIDDEN", 403], ["YOUTUBE_METADATA_APPROVAL_AUTHORITY_INVALID", 409], ["YOUTUBE_METADATA_APPROVAL_CONFLICT", 409], ["YOUTUBE_METADATA_APPROVAL_INVALID", 422], ["unrecognized-provider-code", 503]] as const) {
    const app = setup(async () => { throw new StepExecutionError({ classification: "PERMANENT", code, message: "private-provider-and-editorial-sentinel" }); });
    try {
      const response = await app.inject({ method: "POST", url: "/api/v1/youtube/metadata-approvals", headers: { authorization: testAuthorization }, payload: body });
      assert.equal(response.statusCode, status);
      assert.equal(response.body.includes("private-provider-and-editorial-sentinel"), false);
      assert.equal(response.body.includes(metadata.description), false);
      assert.equal(response.json().error.code, status === 503 ? "YOUTUBE_METADATA_APPROVAL_UNAVAILABLE" : code);
    } finally { await app.close(); }
  }
});

test("enabling metadata approval requires the existing actor authority", () => {
  assert.throws(() => buildApp({ logger: false, youtubeMetadataApprovalRepository: { async approve() { throw new Error("unused"); } } }), /ApiActorRepository/u);
});

test("malformed JSON and oversized approval bodies return a fixed sanitized error", async () => {
  let calls = 0;
  const app = setup(async () => { calls += 1; throw new Error("must not run"); });
  try {
    for (const payload of ['{"metadata":"private-editorial-sentinel",', JSON.stringify({ ...body, metadata: { ...metadata, description: "private-editorial-sentinel".repeat(4000) } })]) {
      const response = await app.inject({ method: "POST", url: "/api/v1/youtube/metadata-approvals", headers: { authorization: testAuthorization, "content-type": "application/json" }, payload });
      assert.equal(response.statusCode, 422);
      assert.equal(response.json().error.code, "YOUTUBE_METADATA_APPROVAL_INVALID");
      assert.equal(response.body.includes("private-editorial-sentinel"), false);
    }
    assert.equal(calls, 0);
  } finally { await app.close(); }
});
