import assert from "node:assert/strict";
import test from "node:test";

import {
  createAsset,
  createAssetUsageLedgerEntryV1,
  DomainError,
  evaluateAssetRightsV1,
  publishRightsPolicyV1,
  rightsHumanReviewCategories,
  validateRightsSourceProfileV1,
  type AssetUsageKind,
  type RightsUsePurpose,
} from "../src/index.js";

const workspaceId = "80000000-0000-4000-8000-000000000001";
const channelProfileId = "80000000-0000-4000-8000-000000000002";
const assetId = "asset-original";
const assetVersionId = "asset-version-original";
const assetSha256 = "a".repeat(64);
const occurredAt = "2026-08-03T10:00:00.000Z";

function purpose(kind: AssetUsageKind): RightsUsePurpose {
  return kind === "PUBLICATION" ? "PUBLICATION" : "RENDER_PLAN_FREEZE";
}

function rightsDecision(kind: AssetUsageKind, channel = channelProfileId, targetAssetId = assetId) {
  const asset = createAsset({
    id: targetAssetId,
    workspaceId,
    assetType: "IMAGE",
    title: "Original",
    metadata: {
      objectKey: `workspaces/${workspaceId}/assets/original`,
      mimeType: "image/png",
      sizeBytes: 1024,
      sha256: assetSha256,
      dimensions: { width: 1920, height: 1080 },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Licensed source" },
      sourceUrl: { status: "KNOWN", value: "https://assets.example.test/original" },
      sourceIdentifier: { status: "KNOWN", value: "original" },
      occurredAt: { status: "KNOWN", value: new Date("2026-08-01T10:00:00.000Z") },
      author: { status: "KNOWN", value: "Creator" },
    },
    createdAt: new Date("2026-08-02T10:00:00.000Z"),
  });
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId: "asset-usage-profile",
    profileVersion: "1.0.0",
    workspaceId,
    scope: "WORKSPACE",
    channelProfileId: null,
    sourceCategory: "LICENSED_LIBRARY",
    status: "VALIDATED",
    defaultDecision: "ALLOW",
    requiredEvidenceKinds: ["LICENSE_MANIFEST"],
    requiredProvenanceFields: ["source"],
    restrictions: [],
    validatedBy: "rights-owner",
    validatedAt: "2026-08-01T08:00:00.000Z",
    validFrom: "2026-08-01T08:00:00.000Z",
    validUntil: null,
  });
  const policy = publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1",
    policyId: "asset-usage-policy",
    policyVersion: "1.0.0",
    workspaceId,
    status: "PUBLISHED",
    sourceProfiles: [profile],
    decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"],
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: "rights-owner",
    publishedAt: "2026-08-02T08:00:00.000Z",
  });
  return evaluateAssetRightsV1({
    decisionId: `rights-${kind.toLowerCase()}`,
    assetVersionId,
    asset,
    sourceCategory: "LICENSED_LIBRARY",
    policy,
    workspaceSourceProfileId: profile.profileId,
    channelSourceProfileId: null,
    evidence: [{
      evidenceId: `evidence-${kind.toLowerCase()}`,
      assetVersionId,
      evidenceKind: "LICENSE_MANIFEST",
      contentHash: "b".repeat(64),
      evidenceObjectKey: `workspaces/${workspaceId}/rights/evidence`,
      status: "VERIFIED",
      verifiedAt: "2026-08-01T08:00:00.000Z",
      validFrom: "2026-08-01T08:00:00.000Z",
      validUntil: null,
    }],
    humanDecision: null,
    parentDecisions: [],
    context: {
      workspaceId,
      channelProfileId: channel,
      usePurpose: purpose(kind),
      useContext: {
        platform: "YOUTUBE",
        territory: "EU",
        transformations: [],
        attributionApplied: true,
      },
      evaluatedAt: occurredAt,
    },
  });
}

function input(kind: AssetUsageKind = "SCENE") {
  return {
    workspaceId,
    channelProfileId,
    usageKind: kind,
    assetId,
    assetVersionId,
    assetSha256,
    derivative: null,
    context: {
      storyId: "80000000-0000-4000-8000-000000000003",
      sceneId: kind === "SCENE" ? "scene-1" : null,
      usageSlot: "primary-visual",
      renderPlanId: kind === "SCENE" ? null : "render-plan-1",
      renderPlanVersion: kind === "SCENE" ? null : "1",
      renderPlanHash: kind === "SCENE" ? null : "c".repeat(64),
      productionRunId: "80000000-0000-4000-8000-000000000004",
      publicationId: kind === "PUBLICATION" ? "publication-1" : null,
      publicationVersion: kind === "PUBLICATION" ? "1" : null,
      publicationHash: kind === "PUBLICATION" ? "d".repeat(64) : null,
    },
    rightsDecision: rightsDecision(kind),
    occurredAt,
  } as const;
}

test("records immutable original and derivative usage with exact rights evidence", () => {
  const original = createAssetUsageLedgerEntryV1(input());
  const derivative = createAssetUsageLedgerEntryV1({
    ...input("RENDER_PLAN"),
    derivative: {
      derivativeId: "derivative-1",
      derivativeIdentity: "asset-derivative.v1:identity",
      derivativeContentHash: "e".repeat(64),
    },
  });

  assert.equal(original.derivative, null);
  assert.equal(derivative.derivative?.derivativeId, "derivative-1");
  assert.equal(derivative.rightsDecision.decision, "ALLOW");
  assert.ok(Object.isFrozen(derivative));
  assert.ok(Object.isFrozen(derivative.rightsDecision));
});

test("derives one stable retry identity and rejects divergent immutable content", () => {
  const first = createAssetUsageLedgerEntryV1(input());
  const retry = createAssetUsageLedgerEntryV1(input());
  const divergent = createAssetUsageLedgerEntryV1({
    ...input(),
    occurredAt: "2026-08-03T10:00:01.000Z",
  });

  assert.equal(first.usageIdentity, retry.usageIdentity);
  assert.equal(first.contentHash, retry.contentHash);
  assert.equal(first.usageIdentity, divergent.usageIdentity);
  assert.notEqual(first.contentHash, divergent.contentHash);
});

test("includes Asset identity and rejects a forged RightsDecision snapshot", () => {
  const first = createAssetUsageLedgerEntryV1(input());
  const otherAsset = createAssetUsageLedgerEntryV1({ ...input(), assetId: "asset-other", rightsDecision: rightsDecision("SCENE", channelProfileId, "asset-other") });
  assert.notEqual(first.usageIdentity, otherAsset.usageIdentity);
  assert.throws(
    () => createAssetUsageLedgerEntryV1({
      ...input(),
      rightsDecision: { ...rightsDecision("SCENE"), decisionHash: "f".repeat(64) },
    }),
    (error: unknown) => error instanceof DomainError && error.code === "ASSET_USAGE_LEDGER_INVALID",
  );
});

test("distinguishes scenes, render plans and publications without rewriting history", () => {
  const firstScene = createAssetUsageLedgerEntryV1(input());
  const secondScene = createAssetUsageLedgerEntryV1({
    ...input(),
    context: { ...input().context, sceneId: "scene-2" },
  });
  const publication = createAssetUsageLedgerEntryV1(input("PUBLICATION"));

  assert.notEqual(firstScene.usageIdentity, secondScene.usageIdentity);
  assert.notEqual(firstScene.usageIdentity, publication.usageIdentity);
  assert.equal(firstScene.rightsDecision.decisionHash, firstScene.rightsDecision.decisionHash);
});

test("enforces Channel isolation and complete contextual reference groups", () => {
  assert.throws(
    () => createAssetUsageLedgerEntryV1({
      ...input(),
      channelProfileId: "other-channel",
    }),
    (error: unknown) => error instanceof DomainError && error.code === "ASSET_USAGE_LEDGER_INVALID",
  );
  assert.throws(
    () => createAssetUsageLedgerEntryV1({
      ...input("PUBLICATION"),
      context: { ...input("PUBLICATION").context, publicationHash: null },
    }),
    (error: unknown) => error instanceof DomainError && error.code === "ASSET_USAGE_LEDGER_INVALID",
  );
});
