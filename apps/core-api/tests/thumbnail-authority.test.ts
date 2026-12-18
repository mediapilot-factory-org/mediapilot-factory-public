import assert from "node:assert/strict";
import test from "node:test";
import { ThumbnailAuthorityError, type ApiActorRepository, type ProvisionThumbnailAuthorityInputV1, type ProvisionThumbnailAuthorityResultV1 } from "@mediapilot/application";
import { buildApp } from "../src/app.js";
import { testAuthorization } from "./fake-api-actor.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const channelProfileId = "22222222-2222-4222-8222-222222222222";
const id = "33333333-3333-4333-8333-333333333333";
const assetVersionId = `direct-image-v1-${"a".repeat(32)}`;
const url = `/api/v1/workspaces/${workspaceId}/channels/${channelProfileId}/assets/${assetVersionId}/thumbnail-provisions/${id}`;
const headers = { authorization: testAuthorization, "x-correlation-id": id };
const body = { schemaVersion: "thumbnail-provisioning-request.v1", parentDirectImageProvision: { ingestionId: id, provisioningId: id }, presentation: { profileId: "profile", profileVersion: "1", foreground: "#ffffff", background: "#102030" }, authorization: { usePurpose: "THUMBNAIL_COMPOSITION", accepted: true, justification: "Explicit human thumbnail permission" } };
function actors(role: "OWNER" | "VIEWER" = "OWNER", wrongChannel = false): ApiActorRepository {
  return { async authenticateTokenHash() { return { credentialId: "credential", userId: "owner-from-auth" }; }, async findWorkspaceRole(input) { return input.workspaceId === workspaceId ? role : null; }, async findChannelRole(input) { return !wrongChannel && input.channelProfileId === channelProfileId && input.workspaceId === workspaceId ? role : null; } };
}
const result: ProvisionThumbnailAuthorityResultV1 = { schemaVersion: "thumbnail-provisioning-response.v1", outcome: "RECORDED", assetVersionId, slotId: "a".repeat(64), evidenceId: "evidence", evidenceSha256: "b".repeat(64), rightsDecisionId: "rights", rightsDecisionHash: "c".repeat(64), presentationProfileId: "profile", presentationProfileHash: "d".repeat(64) };

test("019C operator auth is before body parsing/business and requires exact OWNER scope", async () => {
  for (const [repository, credentials, expected] of [[actors(), {}, 401], [actors("VIEWER"), headers, 403], [actors("OWNER", true), headers, 403]] as const) {
    let effects = 0;
    const app = buildApp({ logger: false, apiActorRepository: repository, thumbnailProvisioning: { async execute() { effects++; return result; } } });
    try {
      const response = await app.inject({ method: "PUT", url, headers: { ...credentials, "content-type": "application/json" }, payload: "{" });
      assert.equal(response.statusCode, expected); assert.equal(effects, 0);
    } finally { await app.close(); }
  }
});

test("019C strict operator contract rejects caller authority, invalid paths and oversized payloads", async () => {
  let effects = 0;
  const app = buildApp({ logger: false, apiActorRepository: actors(), thumbnailProvisioning: { async execute() { effects++; return result; } } });
  try {
    for (const payload of [{ ...body, actorId: "forged" }, { ...body, rightsDecision: {} }, { ...body, presentation: { ...body.presentation, publishedAt: "forged" } }, { ...body, authorization: { ...body.authorization, accepted: false } }, { ...body, parentDirectImageProvision: { ...body.parentDirectImageProvision, ingestionId: "../bad" } }]) assert.equal((await app.inject({ method: "PUT", url, headers, payload })).statusCode, 422);
    assert.equal((await app.inject({ method: "PUT", url, headers: { ...headers, "x-rights-policy-id": "forged" }, payload: body })).statusCode, 422);
    assert.equal((await app.inject({ method: "PUT", url: url.replace(assetVersionId, "latest"), headers, payload: body })).statusCode, 422);
    assert.equal((await app.inject({ method: "PUT", url, headers, payload: { ...body, padding: "x".repeat(65536) } })).statusCode, 413);
    assert.equal(effects, 0);
  } finally { await app.close(); }
});

test("019C creation/replay bind authenticated actor and errors never expose provider internals", async () => {
  let calls = 0; let received: ProvisionThumbnailAuthorityInputV1 | undefined;
  const app = buildApp({ logger: false, apiActorRepository: actors(), thumbnailProvisioning: { async execute(input) { received = input; return { ...result, outcome: calls++ === 0 ? "RECORDED" : "REPLAYED" }; } } });
  try {
    assert.equal((await app.inject({ method: "PUT", url, headers, payload: body })).statusCode, 201);
    assert.equal((await app.inject({ method: "PUT", url, headers, payload: body })).statusCode, 200);
    assert.equal(received?.actorId, "owner-from-auth"); assert.equal(received?.correlationId, id);
  } finally { await app.close(); }
  for (const [code, status] of [["THUMBNAIL_INVALID", 422], ["THUMBNAIL_AUTHORITY_ABSENT", 404], ["THUMBNAIL_INTEGRITY_CONFLICT", 409], ["THUMBNAIL_RECONCILIATION_REQUIRED", 503]] as const) {
    const failure = buildApp({ logger: false, apiActorRepository: actors(), thumbnailProvisioning: { async execute() { throw new ThumbnailAuthorityError(code, "provider-internal-private-details"); } } });
    try { const response = await failure.inject({ method: "PUT", url, headers, payload: body }); assert.equal(response.statusCode, status); assert.doesNotMatch(response.body, /provider-internal/u); } finally { await failure.close(); }
  }
});

test("019C read scope authenticates before bytes and exposes only canonical private variants", async () => {
  let reads = 0;
  const scope = { workspaceId, channelProfileId, productionRunId: id };
  const app = buildApp({ logger: false, apiActorRepository: actors(), productionReviewEvidence: {
    async verifyAuthority() { throw new Error("This read-only route test must not submit a decision"); },
    async scope() { return scope; },
    async metadata() { return { schemaVersion: "production-review-evidence.v1" as const, ...scope, workflowRunId: id, storyId: id, finalMediaIdentity: "final", quality: { evidenceId: "qc", evidenceHash: "a".repeat(64) }, thumbnail: { title: "Title", presentationProfileId: "p", presentationProfileHash: "b".repeat(64), templateHash: "c".repeat(64), physicalIntegrity: "VERIFIED" as const, variants: [] }, decision: { decisionId: "first-decision", outcome: "REJECT" as const, selectedVariantId: null } }; },
    async bytes() { reads++; return Buffer.from("<svg/>"); },
  } });
  const base = `/api/v1/productions/${id}`;
  try {
    assert.equal((await app.inject(`${base}/thumbnail-candidates/thumbnail-a?workspaceId=${workspaceId}`)).statusCode, 401);
    for (const suffix of [`thumbnail-candidates/latest?workspaceId=${workspaceId}`, `thumbnail-candidates/thumbnail-a?workspaceId=${id}`, `thumbnail-candidates/thumbnail-a?workspaceId=${workspaceId}&objectKey=private`]) assert.ok([403, 422].includes((await app.inject({ url: `${base}/${suffix}`, headers })).statusCode));
    assert.equal(reads, 0);
    const response = await app.inject({ url: `${base}/thumbnail-candidates/thumbnail-a?workspaceId=${workspaceId}`, headers });
    assert.equal(response.statusCode, 200); assert.equal(response.body, "<svg/>"); assert.equal(response.headers["cache-control"], "private, no-store"); assert.equal(response.headers["x-content-type-options"], "nosniff"); assert.match(String(response.headers["content-disposition"]), /attachment/u); assert.match(String(response.headers["content-security-policy"]), /sandbox/u);
    const metadata = await app.inject({ url: `${base}/review-evidence?workspaceId=${workspaceId}`, headers });
    assert.equal(metadata.json().decision.decisionId, "first-decision");
  } finally { await app.close(); }
});

test("019C admission is bounded to two settled provisioning effects", async () => {
  let active = 0; const release: (() => void)[] = [];
  const app = buildApp({ logger: false, apiActorRepository: actors(), thumbnailProvisioning: { async execute() { active++; await new Promise<void>((resolve) => release.push(resolve)); active--; return result; } } });
  try {
    const first = app.inject({ method: "PUT", url, headers, payload: body }); const second = app.inject({ method: "PUT", url, headers, payload: body });
    while (active < 2) await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal((await app.inject({ method: "PUT", url, headers, payload: body })).statusCode, 429);
    for (const finish of release) finish();
    assert.equal((await first).statusCode, 201); assert.equal((await second).statusCode, 201); assert.equal(active, 0);
  } finally { for (const finish of release) finish(); await app.close(); }
});
