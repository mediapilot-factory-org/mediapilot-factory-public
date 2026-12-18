import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  createAsset,
  DomainError,
  evaluateAssetRightsV1,
  publishRightsPolicyV1,
  rightsHumanReviewCategories,
  searchAssetsV1,
  selectSceneAssetV1,
  validateRightsSourceProfileV1,
  type Asset,
  type AssetDerivativeV1,
  type AssetIngestionDecisionV1,
  type AssetSearchCandidateV1,
  type RightsDecisionV1,
} from "../src/index.js";

const workspaceId = "search-workspace";
const otherWorkspaceId = "other-workspace";
const evaluatedAt = "2026-08-03T08:00:00.000Z";
const searchContext = {
  platform: "YOUTUBE",
  territory: "EU",
  transformations: [],
  attributionApplied: true,
};

function asset(
  id: string,
  occurredAt = "2026-08-02T08:00:00.000Z",
  workspace = workspaceId,
): Asset {
  return createAsset({
    id,
    workspaceId: workspace,
    assetType: "IMAGE",
    title: `asset-${id}`,
    metadata: {
      objectKey: `workspaces/${workspace}/assets/${id}`,
      mimeType: "image/png",
      sizeBytes: 1024,
      sha256: createHash("sha256").update(id, "utf8").digest("hex"),
      dimensions: { width: 1920, height: 1080 },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Validated library" },
      sourceUrl: { status: "KNOWN", value: "https://assets.example.test/item" },
      sourceIdentifier: { status: "KNOWN", value: `source-${id}` },
      occurredAt: { status: "KNOWN", value: new Date(occurredAt) },
      author: { status: "KNOWN", value: "Example creator" },
    },
    createdAt: new Date("2026-08-02T09:00:00.000Z"),
  });
}

function rightsDecision(
  item: Asset,
  assetVersionId: string,
  channelProfileId: string | null = null,
  usePurpose: "SEARCH" | "RENDER_PLAN_FREEZE" = "SEARCH",
): RightsDecisionV1 {
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId: `profile-${item.workspaceId}`,
    profileVersion: "1.0.0",
    workspaceId: item.workspaceId,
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
    policyId: `policy-${item.workspaceId}`,
    policyVersion: "1.0.0",
    workspaceId: item.workspaceId,
    status: "PUBLISHED",
    sourceProfiles: [profile],
    decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"],
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: "rights-owner",
    publishedAt: "2026-08-02T08:00:00.000Z",
  });
  return evaluateAssetRightsV1({
    decisionId: `rights-${assetVersionId}-${usePurpose.toLowerCase()}`,
    assetVersionId,
    asset: item,
    sourceCategory: "LICENSED_LIBRARY",
    policy,
    workspaceSourceProfileId: profile.profileId,
    channelSourceProfileId: null,
    evidence: [{
      evidenceId: `evidence-${assetVersionId}`,
      assetVersionId,
      evidenceKind: "LICENSE_MANIFEST",
      contentHash: "b".repeat(64),
      evidenceObjectKey: `workspaces/${item.workspaceId}/rights/${assetVersionId}`,
      status: "VERIFIED",
      verifiedAt: "2026-08-01T08:00:00.000Z",
      validFrom: "2026-08-01T08:00:00.000Z",
      validUntil: null,
    }],
    humanDecision: null,
    parentDecisions: [],
    context: {
      workspaceId: item.workspaceId,
      channelProfileId,
      usePurpose,
      useContext: searchContext,
      evaluatedAt,
    },
  });
}

function candidate(
  id: string,
  options: Partial<{
    tags: readonly string[];
    entities: readonly string[];
    occurredAt: string;
    workspaceId: string;
    provenanceComplete: boolean;
    approved: boolean;
    rights: RightsDecisionV1 | null;
    derivative: AssetDerivativeV1 | null;
  }> = {},
): AssetSearchCandidateV1 {
  const item = asset(id, options.occurredAt, options.workspaceId);
  const assetVersionId = `version-${id}`;
  const approved = options.approved ?? true;
  return {
    asset: item,
    assetVersionId,
    tags: options.tags ?? ["news"],
    entities: options.entities ?? ["mediapilot"],
    provenanceComplete: options.provenanceComplete ?? true,
    ingestionDecision: {
      workspaceId: item.workspaceId,
      assetVersionId,
      assetType: item.assetType,
      sha256: item.metadata.sha256,
      status: approved ? "APPROVED" : "QUARANTINED",
      usable: approved,
    } as AssetIngestionDecisionV1,
    rightsDecision: options.rights === undefined ? rightsDecision(item, assetVersionId) : options.rights,
    renderPlanFreezeRightsDecision:
      rightsDecision(item, assetVersionId, null, "RENDER_PLAN_FREEZE"),
    derivative: options.derivative ?? null,
  };
}

function query(overrides: Partial<Parameters<typeof searchAssetsV1>[1]> = {}) {
  return {
    workspaceId,
    channelProfileId: null,
    rightsUseContext: searchContext,
    tags: ["news"],
    entities: [],
    freshness: { occurredAtFrom: null, occurredAtUntil: null },
    evaluatedAt,
    ...overrides,
  };
}

test("searches bounded tags, entities and freshness with explicit deterministic ranking", () => {
  const result = searchAssetsV1([
    candidate("asset-c", { tags: ["news", "video"], entities: ["mediapilot"], occurredAt: "2026-08-01T08:00:00.000Z" }),
    candidate("asset-b", { tags: ["news", "video"], entities: ["mediapilot"], occurredAt: "2026-08-02T08:00:00.000Z" }),
    candidate("asset-a", { tags: ["news"], entities: ["mediapilot"], occurredAt: "2026-08-02T08:00:00.000Z" }),
  ], query({ tags: ["news", "video"], entities: ["mediapilot"], freshness: {
    occurredAtFrom: "2026-08-01T00:00:00.000Z", occurredAtUntil: "2026-08-02T23:59:59.000Z",
  } }));

  assert.deepEqual(result.items.map((item) => item.asset.id), ["asset-b", "asset-c", "asset-a"]);
  assert.deepEqual(result.items[0]?.ranking, { matchedTags: 2, matchedEntities: 1, occurredAt: "2026-08-02T08:00:00.000Z" });
});

test("excludes candidates without complete provenance, ALLOW rights, or approved ingestion", () => {
  const blockedAsset = asset("blocked");
  const blockedRights = rightsDecision(blockedAsset, "version-blocked", "other-channel");
  const result = searchAssetsV1([
    candidate("missing-provenance", { provenanceComplete: false }),
    candidate("quarantined", { approved: false }),
    candidate("blocked", { rights: blockedRights }),
    candidate("eligible"),
  ], query());

  assert.deepEqual(result.items.map((item) => item.asset.id), ["eligible"]);
});

test("selects one deterministic scene asset or the approved TEMPLATE_ONLY fallback", () => {
  const selected = selectSceneAssetV1({ sceneId: "scene-v1-000001", candidates: [candidate("asset-b"), candidate("asset-a")], query: query() });
  assert.equal(selected.outcome, "ASSET");
  assert.equal(selected.asset?.assetVersionId, "version-asset-a");
  assert.deepEqual(selected, selectSceneAssetV1({ sceneId: "scene-v1-000001", candidates: [candidate("asset-b"), candidate("asset-a")], query: query() }));

  const fallback = selectSceneAssetV1({ sceneId: "scene-v1-000002", candidates: [candidate("quarantined", { approved: false })], query: query() });
  assert.deepEqual(fallback, { sceneId: "scene-v1-000002", outcome: "TEMPLATE_ONLY", reasonCode: "NO_ELIGIBLE_ASSET", asset: null });
});

test("searches one explicit storyboard digest while retaining ingestion and independent Rights gates", () => {
  const exact = candidate("exact-storyboard");
  const unrelated = candidate("other-storyboard");
  const q = query({ tags: [], entities: [], assetSha256: exact.asset.metadata.sha256 });
  assert.deepEqual(searchAssetsV1([unrelated, exact], q).items.map((result) => result.assetVersionId), [exact.assetVersionId]);
  assert.equal(searchAssetsV1([{ ...exact, rightsDecision: null }], q).items.length, 0);
  assert.equal(selectSceneAssetV1({
    sceneId: "scene-v1-000001",
    candidates: [{ ...exact, renderPlanFreezeRightsDecision: null }],
    query: q,
  }).outcome, "TEMPLATE_ONLY");
  assert.throws(() => searchAssetsV1([exact], { ...q, assetSha256: "not-a-digest" }), /digest/u);
});

test("keeps SEARCH ranking separate from exact RENDER_PLAN_FREEZE selection authority", () => {
  const item = candidate("dual-rights");
  const search = searchAssetsV1([item], query());
  assert.equal(search.items.length, 1);
  assert.equal(search.items[0]?.rightsDecision.usePurpose, "SEARCH");
  assert.equal(
    search.items[0]?.renderPlanFreezeRightsDecision?.usePurpose,
    "RENDER_PLAN_FREEZE",
  );
  const selected = selectSceneAssetV1({
    sceneId: "scene-v1-000010",
    candidates: [item],
    query: query(),
  });
  assert.equal(
    selected.asset?.rightsDecisionId,
    item.renderPlanFreezeRightsDecision?.decisionId,
  );
  assert.notEqual(
    selected.asset?.rightsDecisionId,
    item.rightsDecision?.decisionId,
  );

  const searchOnly = { ...item, renderPlanFreezeRightsDecision: null };
  assert.equal(searchAssetsV1([searchOnly], query()).items.length, 1);
  assert.equal(
    selectSceneAssetV1({
      sceneId: "scene-v1-000011",
      candidates: [searchOnly],
      query: query(),
    }).outcome,
    "TEMPLATE_ONLY",
  );
});

test("keeps an exact eligible candidate with its RightsDecision and complete derivative parentage", () => {
  const derivativeAsset = asset("selection-derivative");
  const derivative = {
    schemaVersion: "asset-derivative.v1",
    derivativeId: "selection-derivative-record",
    derivativeIdentity: "asset-derivative.v1:selection-identity",
    workspaceId,
    parentAssetId: "selection-parent-asset",
    parentAssetVersionId: "selection-parent-version",
    parentAssetSha256: "a".repeat(64),
    derivativeAsset,
    transformation: { kind: "RESIZE", width: 1280, height: 720 },
    parentRightsDecisionRef: { decisionId: "selection-parent-rights", decisionHash: "b".repeat(64), policyId: "policy", policyVersion: "1.0.0", policyHash: "c".repeat(64) },
    createdAt: evaluatedAt,
    contentHash: "d".repeat(64),
  } as AssetDerivativeV1;
  const selectedCandidate = candidate("selection-derivative", { derivative });
  const ineligibleDuplicate: AssetSearchCandidateV1 = {
    ...candidate("ineligible-duplicate"),
    assetVersionId: selectedCandidate.assetVersionId,
    rightsDecision: null,
  };

  const selection = selectSceneAssetV1({
    sceneId: "scene-v1-000003",
    candidates: [ineligibleDuplicate, selectedCandidate],
    query: query(),
  });

  assert.deepEqual(selection.asset, {
    assetId: selectedCandidate.asset.id,
    assetVersionId: selectedCandidate.assetVersionId,
    assetSha256: selectedCandidate.asset.metadata.sha256,
    rightsDecisionId:
      selectedCandidate.renderPlanFreezeRightsDecision!.decisionId,
    rightsDecisionHash:
      selectedCandidate.renderPlanFreezeRightsDecision!.decisionHash,
    derivativeParent: {
      parentAssetId: "selection-parent-asset",
      parentAssetVersionId: "selection-parent-version",
      parentAssetSha256: "a".repeat(64),
    },
  });
});

test("rejects non-canonical ScenePlan identifiers and keeps fallback free of synthetic assets", () => {
  for (const sceneId of ["", " scene-v1-000001", "scene-v1-000001 ", "scene-1", "scene-v1-1"]) {
    assert.throws(
      () => selectSceneAssetV1({ sceneId, candidates: [], query: query() }),
      (error: unknown) => error instanceof DomainError && error.code === "SCENE_ASSET_SELECTION_INVALID",
    );
  }
  const noEligible = selectSceneAssetV1({
    sceneId: "scene-v1-000004",
    candidates: [candidate("quarantined-only", { approved: false }), candidate("wrong-workspace", { workspaceId: otherWorkspaceId })],
    query: query(),
  });
  assert.deepEqual(noEligible, { sceneId: "scene-v1-000004", outcome: "TEMPLATE_ONLY", reasonCode: "NO_ELIGIBLE_ASSET", asset: null });
});

test("scene asset selection is deterministic when candidate order changes", () => {
  const first = candidate("deterministic-a");
  const second = candidate("deterministic-b");
  const input = { sceneId: "scene-v1-000005", query: query() };
  assert.deepEqual(
    selectSceneAssetV1({ ...input, candidates: [first, second] }),
    selectSceneAssetV1({ ...input, candidates: [second, first] }),
  );
});

test("uses a stable cursor without duplicates or omissions", () => {
  const candidates = [candidate("asset-a"), candidate("asset-a"), candidate("asset-b"), candidate("asset-c")];
  const first = searchAssetsV1(candidates, query({ pageSize: 2 }));
  assert.ok(first.nextCursor !== null);
  const cursor = first.nextCursor;
  const second = searchAssetsV1(candidates, query({ pageSize: 2, cursor }));

  assert.equal(first.nextCursor !== null, true);
  assert.deepEqual([...first.items, ...second.items].map((item) => item.assetVersionId), ["version-asset-a", "version-asset-b", "version-asset-c"]);
  assert.equal(second.nextCursor, null);
  assert.throws(
    () => searchAssetsV1(candidates, query({ entities: ["other"], cursor })),
    (error: unknown) => error instanceof DomainError && error.code === "ASSET_SEARCH_INVALID_QUERY",
  );
});

test("keeps eligible derivatives linked to their immutable parent and isolates Workspace and Channel", () => {
  const item = asset("derivative");
  const derivative = {
    schemaVersion: "asset-derivative.v1",
    derivativeId: "derivative-record",
    derivativeIdentity: "asset-derivative.v1:identity",
    workspaceId,
    parentAssetId: "parent-asset",
    parentAssetVersionId: "parent-version",
    parentAssetSha256: "c".repeat(64),
    derivativeAsset: item,
    transformation: { kind: "RESIZE", width: 1280, height: 720 },
    parentRightsDecisionRef: { decisionId: "parent-rights", decisionHash: "d".repeat(64), policyId: "policy", policyVersion: "1.0.0", policyHash: "e".repeat(64) },
    createdAt: evaluatedAt,
    contentHash: "f".repeat(64),
  } as AssetDerivativeV1;
  const visible = candidate("derivative", { derivative });
  const foreign = candidate("foreign", { workspaceId: otherWorkspaceId });
  const channelAsset = asset("channel");
  const channelCandidate = candidate("channel", { rights: rightsDecision(channelAsset, "version-channel", "channel-a") });

  const result = searchAssetsV1([visible, foreign, channelCandidate], query());
  assert.deepEqual(result.items.map((item) => item.asset.id), ["derivative"]);
  assert.deepEqual(result.items[0]?.derivativeParent, {
    parentAssetId: "parent-asset", parentAssetVersionId: "parent-version", parentAssetSha256: "c".repeat(64),
  });
});

test("rejects unbounded queries and malformed pagination input", () => {
  assert.throws(
    () => searchAssetsV1([], query({ tags: [], entities: [], freshness: { occurredAtFrom: null, occurredAtUntil: null } })),
    (error: unknown) => error instanceof DomainError && error.code === "ASSET_SEARCH_INVALID_QUERY",
  );
  assert.throws(
    () => searchAssetsV1([], query({ cursor: "not-a-cursor" })),
    (error: unknown) => error instanceof DomainError && error.code === "ASSET_SEARCH_INVALID_QUERY",
  );
});
