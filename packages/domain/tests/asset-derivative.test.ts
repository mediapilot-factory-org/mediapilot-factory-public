import assert from "node:assert/strict";
import test from "node:test";

import {
  createAsset,
  createAssetDerivativeV1,
  DomainError,
  evaluateAssetRightsV1,
  publishRightsPolicyV1,
  rehydrateAssetDerivativeV1,
  rightsHumanReviewCategories,
  validateRightsSourceProfileV1,
  type Asset,
  type AssetDerivativeTransformationKind,
  type RightsDecisionValue,
} from "../src/index.js";

const workspaceId = "80000000-0000-4000-8000-000000000001";
const parentVersionId = "80000000-0000-4000-8000-000000000002";
const createdAt = "2026-08-02T21:50:00.000Z";

function imageAsset(id: string, width: number, height: number): Asset {
  return createAsset({
    id,
    workspaceId,
    assetType: "IMAGE",
    title: `asset-${id.slice(-3)}`,
    metadata: {
      objectKey: `workspaces/${workspaceId}/assets/${id}`,
      mimeType: "image/png",
      sizeBytes: 48_044,
      sha256: id.replaceAll("-", "").padEnd(64, "a").slice(0, 64),
      dimensions: { width, height },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Validated library item" },
      sourceUrl: { status: "KNOWN", value: "https://assets.example.test/item" },
      sourceIdentifier: { status: "KNOWN", value: "item-123" },
      occurredAt: { status: "KNOWN", value: new Date("2026-08-01T10:00:00.000Z") },
      author: { status: "KNOWN", value: "Example creator" },
    },
    createdAt: new Date("2026-08-02T10:00:00.000Z"),
  });
}

function parentRightsDecision(
  asset: Asset,
  transformation: AssetDerivativeTransformationKind,
  defaultDecision: RightsDecisionValue = "ALLOW",
) {
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId: "licensed-library-workspace",
    profileVersion: "1.0.0",
    workspaceId,
    scope: "WORKSPACE",
    channelProfileId: null,
    sourceCategory: "LICENSED_LIBRARY",
    status: "VALIDATED",
    defaultDecision,
    requiredEvidenceKinds: defaultDecision === "BLOCK" ? [] : ["LICENSE_MANIFEST"],
    requiredProvenanceFields: ["source"],
    restrictions: [],
    validatedBy: "rights-owner",
    validatedAt: "2026-08-01T08:00:00.000Z",
    validFrom: "2026-08-01T09:00:00.000Z",
    validUntil: null,
  });
  const policy = publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1",
    policyId: "rights-policy-mvp",
    policyVersion: "1.0.0",
    workspaceId,
    status: "PUBLISHED",
    sourceProfiles: [profile],
    decisionPriority: [
      "EXPLICIT_BLOCK",
      "HUMAN_ASSET_VERSION",
      "CHANNEL",
      "WORKSPACE",
    ],
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: "rights-owner",
    publishedAt: "2026-08-02T18:00:00.000Z",
  });
  return evaluateAssetRightsV1({
    decisionId: `parent-rights-${transformation.toLowerCase()}-${defaultDecision.toLowerCase()}`,
    assetVersionId: parentVersionId,
    asset,
    sourceCategory: "LICENSED_LIBRARY",
    policy,
    workspaceSourceProfileId: profile.profileId,
    channelSourceProfileId: null,
    evidence: defaultDecision === "BLOCK" ? [] : [{
      evidenceId: "license-manifest",
      assetVersionId: parentVersionId,
      evidenceKind: "LICENSE_MANIFEST",
      contentHash: "b".repeat(64),
      evidenceObjectKey: `workspaces/${workspaceId}/rights/license-manifest`,
      status: "VERIFIED",
      verifiedAt: "2026-08-01T08:00:00.000Z",
      validFrom: "2026-08-01T09:00:00.000Z",
      validUntil: null,
    }],
    humanDecision: null,
    parentDecisions: [],
    context: {
      workspaceId,
      channelProfileId: null,
      usePurpose: "RENDER_PLAN_FREEZE",
      useContext: {
        platform: "YOUTUBE",
        territory: "EU",
        transformations: [transformation],
        attributionApplied: true,
      },
      evaluatedAt: createdAt,
    },
  });
}

test("creates immutable, queryable resize derivatives with deterministic reuse identity", () => {
  const parent = imageAsset("80000000-0000-4000-8000-000000000010", 1920, 1080);
  const rights = parentRightsDecision(parent, "RESIZE");
  const first = createAssetDerivativeV1({
    derivativeId: "80000000-0000-4000-8000-000000000011",
    parentAssetVersionId: parentVersionId,
    parentAsset: parent,
    derivativeAsset: imageAsset("80000000-0000-4000-8000-000000000012", 1280, 720),
    transformation: { kind: "RESIZE", width: 1280, height: 720 },
    parentRightsDecision: rights,
    createdAt,
  });
  const reusable = createAssetDerivativeV1({
    ...first,
    derivativeId: "80000000-0000-4000-8000-000000000013",
    parentAsset: parent,
    derivativeAsset: imageAsset("80000000-0000-4000-8000-000000000014", 1280, 720),
    parentRightsDecision: rights,
  });

  assert.equal(first.parentAssetId, parent.id);
  assert.equal(first.parentAssetSha256, parent.metadata.sha256);
  assert.equal(first.parentRightsDecisionRef.decisionHash, rights.decisionHash);
  assert.equal(first.derivativeIdentity, reusable.derivativeIdentity);
  assert.notEqual(first.contentHash, reusable.contentHash);
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.transformation));
});

test("creates bounded crop derivatives and never mutates the original after a failed transform", () => {
  const parent = imageAsset("80000000-0000-4000-8000-000000000020", 1920, 1080);
  const parentBefore = structuredClone(parent);
  const rights = parentRightsDecision(parent, "CROP");
  const derivative = createAssetDerivativeV1({
    derivativeId: "80000000-0000-4000-8000-000000000021",
    parentAssetVersionId: parentVersionId,
    parentAsset: parent,
    derivativeAsset: imageAsset("80000000-0000-4000-8000-000000000022", 1080, 1080),
    transformation: { kind: "CROP", x: 420, y: 0, width: 1080, height: 1080 },
    parentRightsDecision: rights,
    createdAt,
  });

  assert.deepEqual(derivative.transformation, {
    kind: "CROP", x: 420, y: 0, width: 1080, height: 1080,
  });
  assert.throws(
    () => createAssetDerivativeV1({
      ...derivative,
      parentAsset: parent,
      derivativeAsset: imageAsset("80000000-0000-4000-8000-000000000023", 1080, 1080),
      parentRightsDecision: rights,
      transformation: { kind: "CROP", x: 1_000, y: 0, width: 1080, height: 1080 },
    }),
    (error: unknown) =>
      error instanceof DomainError && error.code === "ASSET_DERIVATIVE_INVALID",
  );
  assert.deepEqual(parent, parentBefore);
});

test("rehydrates complete JSONB-safe RESIZE and CROP derivative proofs", () => {
  const parent = imageAsset("80000000-0000-4000-8000-000000000024", 1920, 1080);
  const rights = parentRightsDecision(parent, "RESIZE");
  const derivative = createAssetDerivativeV1({
    derivativeId: "80000000-0000-4000-8000-000000000025", parentAssetVersionId: parentVersionId,
    parentAsset: parent, derivativeAsset: imageAsset("80000000-0000-4000-8000-000000000026", 1280, 720),
    transformation: { kind: "RESIZE", width: 1280, height: 720 }, parentRightsDecision: rights, createdAt,
  });
  const jsonb = JSON.parse(JSON.stringify(derivative));
  const rehydrated = rehydrateAssetDerivativeV1(jsonb);
  assert.equal(rehydrated.contentHash, derivative.contentHash);
  assert.ok(Object.isFrozen(rehydrated.derivativeAsset));
  const altered = structuredClone(jsonb);
  altered.transformation.width = 1279;
  assert.throws(() => rehydrateAssetDerivativeV1(altered), (error: unknown) => error instanceof DomainError && error.code === "ASSET_DERIVATIVE_INVALID");
  altered.transformation = { kind: "CROP", x: 0, y: 0, width: 1280, height: 720, foreign: true };
  assert.throws(() => rehydrateAssetDerivativeV1(altered), (error: unknown) => error instanceof DomainError && error.code === "ASSET_DERIVATIVE_INVALID");
});

test("blocks a derivative when the parent has no exact ALLOW for the transformation", () => {
  const parent = imageAsset("80000000-0000-4000-8000-000000000030", 1920, 1080);
  const review = parentRightsDecision(parent, "RESIZE", "REVIEW");

  assert.throws(
    () => createAssetDerivativeV1({
      derivativeId: "80000000-0000-4000-8000-000000000031",
      parentAssetVersionId: parentVersionId,
      parentAsset: parent,
      derivativeAsset: imageAsset("80000000-0000-4000-8000-000000000032", 1280, 720),
      transformation: { kind: "RESIZE", width: 1280, height: 720 },
      parentRightsDecision: review,
      createdAt,
    }),
    (error: unknown) =>
      error instanceof DomainError && error.code === "ASSET_DERIVATIVE_NOT_ELIGIBLE",
  );
});

test("rejects cross-Workspace and cyclic direct parentage", () => {
  const parent = imageAsset("80000000-0000-4000-8000-000000000040", 1920, 1080);
  const rights = parentRightsDecision(parent, "RESIZE");
  const sharedInput = {
    derivativeId: "80000000-0000-4000-8000-000000000041",
    parentAssetVersionId: parentVersionId,
    parentAsset: parent,
    transformation: { kind: "RESIZE" as const, width: 1280, height: 720 },
    parentRightsDecision: rights,
    createdAt,
  };

  assert.throws(
    () => createAssetDerivativeV1({ ...sharedInput, derivativeAsset: parent }),
    (error: unknown) =>
      error instanceof DomainError && error.code === "ASSET_DERIVATIVE_INVALID",
  );
  assert.throws(
    () => createAssetDerivativeV1({
      ...sharedInput,
      derivativeAsset: createAsset({
        ...imageAsset("80000000-0000-4000-8000-000000000042", 1280, 720),
        workspaceId: "foreign-workspace",
      }),
    }),
    (error: unknown) =>
      error instanceof DomainError && error.code === "ASSET_DERIVATIVE_INVALID",
  );
});
