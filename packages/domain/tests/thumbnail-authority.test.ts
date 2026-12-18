import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { assertThumbnailRestrictionsV1, assertThumbnailUseAtV1, canonicalThumbnailAuthorityV1, createThumbnailAuthorizationEvidenceV1, createThumbnailExecutionFreezeV1, createThumbnailPresentationProfileV1, evaluateThumbnailAuthorizationV1, hashThumbnailAuthorityV1, rehydrateThumbnailAuthorizationEvidenceV1, rehydrateThumbnailExecutionFreezeV1, thumbnailAuthorizationSlotV1, type ThumbnailExecutionInputsV1 } from "../src/index.js";
import { thumbnailParentFixture } from "./thumbnail-authority-fixture.js";
import { thumbnailAssetBytes, thumbnailRequest } from "./thumbnail-fixture.js";

function legal() {
  const p = thumbnailParentFixture();
  const parent = p.evidenceDocument;
  const presentation = createThumbnailPresentationProfileV1({ workspaceId: parent.payload.workspaceId, channelProfileId: parent.payload.channelProfileId, profileId: "thumbnail-profile", profileVersion: "1", status: "PUBLISHED", foreground: "#ffffff", background: "#102030", titleSource: "APPROVED_STORY_TITLE", rightsUseContext: { ...p.useContext, transformations: ["SCALE", "CROP"] }, publishedAt: "2026-08-31T09:10:00.000Z" });
  const input = { parent, parentObject: { objectKey: parent.payload.evidenceObjectKey, sha256: "f".repeat(64), sizeBytes: 15000, contentHash: parent.payloadHash }, presentation, provisioningId: "provision-c", actorId: "owner", correlationId: "correlation-c", justification: "Explicit human thumbnail authorization", legalAt: "2026-08-31T09:15:00.000Z", policy: p.policy, sourceProfile: p.sourceProfile };
  return { ...p, input, evidence: createThumbnailAuthorizationEvidenceV1(input) };
}
function execution(validUntil: string | null = null): ThumbnailExecutionInputsV1 {
  const request = thumbnailRequest({ validUntil });
  return { workspaceId: request.workspaceId, channelProfileId: request.channelProfileId, productionRunId: "production", workflowRunId: "workflow", stepRunId: "step", storyId: "story", approvedStoryTitle: request.title, template: request.template, useContext: request.visual.useContext, resolvedAssets: { stepRunId: "resolved", contentHash: "a".repeat(64), selectionAuthorityId: "scene-v1-000001", position: 1 }, presentation: createThumbnailPresentationProfileV1({ workspaceId: request.workspaceId, channelProfileId: request.channelProfileId, profileId: "profile", profileVersion: "1", status: "PUBLISHED", foreground: request.foreground, background: request.background, titleSource: "APPROVED_STORY_TITLE", rightsUseContext: request.visual.useContext, publishedAt: "2026-08-03T09:00:00.000Z" }), asset: { assetId: request.visual.assetId, assetVersionId: request.visual.assetVersionId, assetSha256: request.visual.assetSha256, objectKey: request.visual.objectKey, mimeType: request.visual.mimeType, sizeBytes: thumbnailAssetBytes.length, rightsDecision: request.visual.rightsDecision } };
}

test("019C legal canonical envelope is deterministic, complete, and non self-referential", () => {
  const { input, evidence, asset } = legal();
  assert.deepEqual(createThumbnailAuthorizationEvidenceV1(input), evidence);
  assert.deepEqual(rehydrateThumbnailAuthorizationEvidenceV1(JSON.parse(canonicalThumbnailAuthorityV1(evidence))), evidence);
  assert.equal(evidence.payload.humanDecision.usePurpose, "THUMBNAIL_COMPOSITION");
  assert.equal(evidence.payload.humanDecision.decidedBy, input.actorId);
  assert.equal("rightsDecision" in evidence.payload, false);
  const sha = createHash("sha256").update(canonicalThumbnailAuthorityV1(evidence)).digest("hex");
  const rights = evaluateThumbnailAuthorizationV1(asset, evidence, sha);
  assert.equal(rights.decision, "ALLOW");
  assert.ok(rights.evidenceRefs.some((ref) => ref.contentHash === sha));
  assert.equal(evidence.payloadHash, hashThumbnailAuthorityV1(evidence.payload));
});

test("019C semantic slot ignores transport ids and context array order, not legal intent", () => {
  const { input, evidence } = legal();
  const retry = createThumbnailAuthorizationEvidenceV1({ ...input, provisioningId: "another-id", correlationId: "another-correlation", legalAt: "2026-08-31T10:00:00.000Z" });
  assert.equal(retry.payload.slotId, evidence.payload.slotId); assert.equal(retry.payload.requestHash, evidence.payload.requestHash);
  assert.notEqual(createThumbnailAuthorizationEvidenceV1({ ...input, actorId: "another-owner" }).payload.requestHash, evidence.payload.requestHash);
  const p = evidence.payload;
  assert.equal(thumbnailAuthorizationSlotV1({ ...p, useContext: { ...p.useContext, transformations: ["SCALE", "CROP"] } }), p.slotId);
  assert.notEqual(thumbnailAuthorizationSlotV1({ ...p, useContext: { ...p.useContext, territory: "US" } }), p.slotId);
});

test("019C strict legal rehydration rejects unknown, accessors, symbols, hash and purpose substitution", () => {
  const { evidence } = legal();
  const invalid: unknown[] = [{ ...evidence, rightsDecision: {} }, { ...evidence, payloadHash: "0".repeat(64) }, { ...evidence, [Symbol("authority")]: true }];
  let getterCalls = 0;
  invalid.push(Object.defineProperty({ ...evidence }, "payload", { enumerable: true, get() { getterCalls++; return evidence.payload; } }));
  for (const usePurpose of ["SEARCH", "RENDER_PLAN_FREEZE"]) {
    const payload = { ...evidence.payload, humanDecision: { ...evidence.payload.humanDecision, usePurpose } };
    invalid.push({ ...evidence, payload, payloadHash: hashThumbnailAuthorityV1(payload) });
  }
  for (const input of invalid) assert.throws(() => rehydrateThumbnailAuthorizationEvidenceV1(input));
  assert.equal(getterCalls, 0);
});

test("019C inherited restrictions cannot be widened by union of transformation allow-lists", () => {
  const context = { platform: "YOUTUBE", territory: "FR", transformations: ["CROP", "SCALE"], attributionApplied: true };
  assert.throws(() => assertThumbnailRestrictionsV1([{ key: "TRANSFORMATION_ALLOWED", value: "CROP" }], context));
  assert.throws(() => assertThumbnailRestrictionsV1([{ key: "TERRITORY", value: "US" }], context));
  assert.doesNotThrow(() => assertThumbnailRestrictionsV1([{ key: "TRANSFORMATION_ALLOWED", value: "CROP" }, { key: "TRANSFORMATION_ALLOWED", value: "SCALE" }], context));
  const { input, evidence } = legal();
  assert.deepEqual(evidence.payload.humanDecision.restrictions, input.parent.payload.rightsDeclaration.restrictions);
  assert.equal(evidence.payload.humanDecision.validUntil, input.parent.payload.rightsDeclaration.validUntil);
});

test("019C immutable freeze binds all input hashes; historic verification differs from current use", () => {
  const input = execution("2026-08-03T11:00:00.000Z");
  const freeze = createThumbnailExecutionFreezeV1(input, "2026-08-03T10:00:00.000Z");
  assert.deepEqual(rehydrateThumbnailExecutionFreezeV1(freeze), freeze);
  assert.throws(() => rehydrateThumbnailExecutionFreezeV1({ ...freeze, inputs: { ...input, approvedStoryTitle: "NEW TITLE" } }));
  assert.throws(() => rehydrateThumbnailExecutionFreezeV1({ ...freeze, unknown: 1 }));
  assert.doesNotThrow(() => assertThumbnailUseAtV1(input, "2026-08-03T10:59:59.999Z"));
  assert.throws(() => assertThumbnailUseAtV1(input, "2026-08-03T11:00:00.000Z"));
  assert.throws(() => createThumbnailExecutionFreezeV1(input, "2026-08-03T11:00:00.000Z"));
  assert.deepEqual(rehydrateThumbnailExecutionFreezeV1(freeze), freeze);
});

test("S10BIS-019 template-only freeze is durable without synthetic asset rights", () => {
  const input = { ...execution(), asset: null };
  const freeze = createThumbnailExecutionFreezeV1(input, "2026-08-03T10:00:00.000Z");
  assert.equal(freeze.inputs.asset, null);
  assert.deepEqual(rehydrateThumbnailExecutionFreezeV1(freeze), freeze);
  assert.doesNotThrow(() => assertThumbnailUseAtV1(input, "2099-01-01T00:00:00.000Z"));
});

test("019C strict freeze rejects consumer size >5MB and SEARCH/FREEZE substitution", () => {
  const input = execution();
  const asset = input.asset!;
  assert.throws(() => createThumbnailExecutionFreezeV1({ ...input, asset: { ...asset, sizeBytes: 5_000_001 } }, "2026-08-03T10:00:00.000Z"));
  for (const purpose of ["SEARCH", "RENDER_PLAN_FREEZE"] as const) assert.throws(() => createThumbnailExecutionFreezeV1({ ...input, asset: { ...asset, rightsDecision: { ...asset.rightsDecision, usePurpose: purpose } } }, "2026-08-03T10:00:00.000Z"));
});
