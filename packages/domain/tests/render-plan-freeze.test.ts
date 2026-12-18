import assert from "node:assert/strict";
import test from "node:test";

import {
  approvedVarietyPolicyV1,
  createAsset,
  createAssetDerivativeV1,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  DomainError,
  evaluateAssetRightsV1,
  evaluateVarietyV1,
  publishRightsPolicyV1,
  rehydrateRenderPlanFreezeV1,
  renderPlanFreezeMaxSnapshotBytesV1,
  rightsHumanReviewCategories,
  transitionRenderPlanToFrozenV1,
  validateRightsSourceProfileV1,
  type Asset,
  type RenderPlanStatus,
  type RightsDecisionValue,
} from "../src/index.js";

const sourceHash = "a".repeat(64);

type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };

function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(",")}}`;
}

function canonicalFreezeBytes(value: unknown): number {
  return Buffer.byteLength(canonicalJson(JSON.parse(JSON.stringify(value)) as JsonValue), "utf8");
}

test("keeps the canonical Domain size at no more than half of PostgreSQL jsonb::text capacity", () => {
  assert.equal(renderPlanFreezeMaxSnapshotBytesV1 * 2, 1_048_576);
});

test("accepts exactly 524287 and 524288 canonical UTF-8 bytes and rejects 524289", () => {
  const maximum = exactSizedFreeze(renderPlanFreezeMaxSnapshotBytesV1);
  assert.equal(canonicalFreezeBytes(maximum.freeze), 524_288);
  const below = createRenderPlanFreezeV1({ ...maximum.input, storyId: "y".repeat(maximum.storyLength - 1) });
  assert.equal(canonicalFreezeBytes(below), 524_287);
  assert.throws(
    () => createRenderPlanFreezeV1({ ...maximum.input, storyId: "y".repeat(maximum.storyLength + 1) }),
    (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_FREEZE_INVALID" && /524288-byte/.test(error.message),
  );
});

function plan(status: "DRAFT" | "VALIDATED" = "VALIDATED", withAsset = false) {
  return createRenderPlanV1({
    renderPlanId: "freeze-plan-1",
    workspaceId: "freeze-workspace-1",
    channelProfileId: "freeze-channel-1",
    productionRunId: "freeze-run-1",
    versionNumber: 1,
    status,
    scriptVersionId: "freeze-script-1",
    scriptContentHash: sourceHash,
    audioMaster: { generationId: "freeze-generation-1", artifactId: "freeze-artifact-1", artifactSha256: "b".repeat(64), durationMs: 1_000 },
    narrativeTiming: {
      timingId: "freeze-timing-1", timingHash: "c".repeat(64), scriptVersionId: "freeze-script-1",
      generationId: "freeze-generation-1", artifactId: "freeze-artifact-1", durationMs: 1_000,
      units: [{ scriptUnitId: "freeze-unit-1", position: 1, startMs: 0, endMs: 1_000 }],
    },
    templateVersion: { templateVersionId: "freeze-template-1", templateVersion: "1.0.0", contentHash: "d".repeat(64) },
    varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
    scenes: [{
      sceneId: "freeze-scene-1", position: 1, startMs: 0, endMs: 1_000, durationMs: 1_000,
      narrativeUnitIds: ["freeze-unit-1"], layoutId: null,
      assets: withAsset ? [{ usageSlot: "primary", assetVersionId: "freeze-asset-version-1", assetSha256: "e".repeat(64), rightsDecisionId: "freeze-rights-1", rightsDecisionHash: "f".repeat(64) }] : [],
    }],
    createdAt: "2026-08-04T10:00:00.000Z",
    validatedAt: status === "VALIDATED" ? "2026-08-04T10:00:01.000Z" : null,
    frozenAt: null,
    supersededAt: null,
  });
}

function selection(withAsset = false) {
  return withAsset
    ? [{ sceneId: "freeze-scene-1", outcome: "ASSET" as const, reasonCode: null, asset: { assetId: "freeze-asset-1", assetVersionId: "freeze-asset-version-1", assetSha256: "e".repeat(64), rightsDecisionId: "freeze-rights-1", rightsDecisionHash: "f".repeat(64), derivativeParent: null } }]
    : [{ sceneId: "freeze-scene-1", outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null }];
}

function report(source = plan(), selections = selection()) {
  return evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: source, sceneSelections: selections, historicalRenderPlans: [] });
}

function templateOnlyFreezeInput(sceneCount: number, storyLength: number, scriptLength: number) {
  const scriptVersionId = "s".repeat(scriptLength);
  const units = Array.from({ length: sceneCount }, (_, index) => ({
    scriptUnitId: `u${index}`,
    position: index + 1,
    startMs: index,
    endMs: index + 1,
  }));
  const scenes = units.map((unit, index) => ({
    sceneId: `z${index}`,
    position: index + 1,
    startMs: index,
    endMs: index + 1,
    durationMs: 1,
    narrativeUnitIds: [unit.scriptUnitId],
    layoutId: null,
    assets: [],
  }));
  const sourceRenderPlan = createRenderPlanV1({
    renderPlanId: "size-plan", workspaceId: "size-workspace", channelProfileId: "size-channel", productionRunId: "size-run",
    versionNumber: 1, status: "VALIDATED", scriptVersionId, scriptContentHash: "1".repeat(64),
    audioMaster: { generationId: "size-generation", artifactId: "size-artifact", artifactSha256: "2".repeat(64), durationMs: sceneCount },
    narrativeTiming: { timingId: "size-timing", timingHash: "3".repeat(64), scriptVersionId, generationId: "size-generation", artifactId: "size-artifact", durationMs: sceneCount, units },
    templateVersion: { templateVersionId: "size-template", templateVersion: "1.0.0", contentHash: "4".repeat(64) },
    varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
    scenes, createdAt: "2026-08-04T10:00:00.000Z", validatedAt: "2026-08-04T10:00:01.000Z", frozenAt: null, supersededAt: null,
  });
  const sceneSelections = scenes.map((scene) => ({ sceneId: scene.sceneId, outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null }));
  const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] });
  return { sourceRenderPlan, varietyReport, sceneSelections, historicalRenderPlans: [], assets: [], storyId: "y".repeat(storyLength), frozenAt: "2026-08-04T10:00:02.000Z" };
}

function exactSizedFreeze(targetBytes: number) {
  let lower = 1;
  let upper = 1_000;
  while (lower < upper) {
    const middle = Math.ceil((lower + upper) / 2);
    try {
      createRenderPlanFreezeV1(templateOnlyFreezeInput(middle, 1, 1));
      lower = middle;
    } catch {
      upper = middle - 1;
    }
  }
  for (let sceneCount = lower; sceneCount >= Math.max(1, lower - 8); sceneCount -= 1) {
    const baseInput = templateOnlyFreezeInput(sceneCount, 1, 1);
    const base = createRenderPlanFreezeV1(baseInput);
    const baseBytes = canonicalFreezeBytes(base);
    const scriptStep = canonicalFreezeBytes(createRenderPlanFreezeV1(templateOnlyFreezeInput(sceneCount, 1, 2))) - baseBytes;
    for (let scriptLength = 1; scriptLength <= 256; scriptLength += 1) {
      const storyLength = targetBytes - baseBytes - ((scriptLength - 1) * scriptStep) + 1;
      if (storyLength < 2 || storyLength > 255) continue;
      const input = templateOnlyFreezeInput(sceneCount, storyLength, scriptLength);
      const freeze = createRenderPlanFreezeV1(input);
      if (canonicalFreezeBytes(freeze) === targetBytes) return { input, freeze, storyLength };
    }
  }
  throw new Error(`Unable to construct an exact ${targetBytes}-byte RenderPlan freeze fixture.`);
}

const fullWorkspaceId = "freeze-workspace-full";
const fullChannelId = "freeze-channel-full";
const fullFrozenAt = "2026-08-04T10:00:02.000Z";

function fullAsset(id: string, sha: string, width: number, height: number, workspaceId = fullWorkspaceId): Asset {
  return createAsset({
    id, workspaceId, assetType: "IMAGE", title: `Freeze ${id}`,
    metadata: { objectKey: `workspaces/${workspaceId}/assets/${id}`, mimeType: "image/png", sizeBytes: 1_024, sha256: sha, dimensions: { width, height }, durationMs: null },
    provenance: { source: { status: "KNOWN", value: "Licensed" }, sourceUrl: { status: "KNOWN", value: "https://assets.example.test/freeze" }, sourceIdentifier: { status: "KNOWN", value: id }, occurredAt: { status: "KNOWN", value: new Date("2026-08-01T00:00:00.000Z") }, author: { status: "KNOWN", value: "Author" } },
    createdAt: new Date("2026-08-01T00:00:00.000Z"),
  });
}

function fullDecision(input: Readonly<{
  asset: Asset;
  assetVersionId: string;
  decisionId: string;
  decision?: RightsDecisionValue;
  transformations?: readonly string[];
  validUntil?: string | null;
  channelProfileId?: string;
}>) {
  const decision = input.decision ?? "ALLOW";
  const channelProfileId = input.channelProfileId ?? fullChannelId;
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1", profileId: `${input.decisionId}-profile`, profileVersion: "1.0.0", workspaceId: input.asset.workspaceId,
    scope: "WORKSPACE", channelProfileId: null, sourceCategory: "LICENSED_LIBRARY", status: "VALIDATED", defaultDecision: decision,
    requiredEvidenceKinds: decision === "BLOCK" ? [] : ["LICENSE_MANIFEST"], requiredProvenanceFields: ["source"], restrictions: [], validatedBy: "owner",
    validatedAt: "2026-08-01T00:00:00.000Z", validFrom: "2026-08-01T00:00:00.000Z", validUntil: input.validUntil ?? null,
  });
  const policy = publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1", policyId: `${input.decisionId}-policy`, policyVersion: "1.0.0", workspaceId: input.asset.workspaceId, status: "PUBLISHED",
    sourceProfiles: [profile], decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"], humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: "owner", publishedAt: "2026-08-01T00:00:00.000Z",
  });
  return evaluateAssetRightsV1({
    decisionId: input.decisionId, assetVersionId: input.assetVersionId, asset: input.asset, sourceCategory: "LICENSED_LIBRARY", policy,
    workspaceSourceProfileId: profile.profileId, channelSourceProfileId: null,
    evidence: decision === "BLOCK" ? [] : [{ evidenceId: `${input.decisionId}-evidence`, assetVersionId: input.assetVersionId, evidenceKind: "LICENSE_MANIFEST", contentHash: "9".repeat(64), evidenceObjectKey: `workspaces/${input.asset.workspaceId}/rights/${input.decisionId}`, status: "VERIFIED", verifiedAt: "2026-08-01T00:00:00.000Z", validFrom: "2026-08-01T00:00:00.000Z", validUntil: input.validUntil ?? null }],
    humanDecision: null, parentDecisions: [], context: { workspaceId: input.asset.workspaceId, channelProfileId, usePurpose: "RENDER_PLAN_FREEZE", useContext: { platform: "YOUTUBE", territory: "EU", transformations: input.transformations ?? [], attributionApplied: true }, evaluatedAt: "2026-08-04T10:00:01.000Z" },
  });
}

function fullPlan(
  derivativeDecision: ReturnType<typeof fullDecision>,
  originalDecision: ReturnType<typeof fullDecision>,
  status: RenderPlanStatus = "VALIDATED",
  renderPlanId = "freeze-plan-full",
  productionRunId = "freeze-run-full",
  duplicateSecondScene = false,
) {
  const lifecycle = status === "DRAFT"
    ? { validatedAt: null, frozenAt: null, supersededAt: null }
    : status === "VALIDATED"
      ? { validatedAt: "2026-08-04T10:00:01.000Z", frozenAt: null, supersededAt: null }
      : status === "FROZEN"
        ? { validatedAt: "2026-08-04T10:00:01.000Z", frozenAt: fullFrozenAt, supersededAt: null }
        : { validatedAt: "2026-08-04T10:00:01.000Z", frozenAt: fullFrozenAt, supersededAt: "2026-08-04T10:00:03.000Z" };
  return createRenderPlanV1({
    renderPlanId, workspaceId: fullWorkspaceId, channelProfileId: fullChannelId, productionRunId, versionNumber: 1, status,
    scriptVersionId: "freeze-script-full", scriptContentHash: "1".repeat(64),
    audioMaster: { generationId: "freeze-generation-full", artifactId: "freeze-artifact-full", artifactSha256: "2".repeat(64), durationMs: 2_000 },
    narrativeTiming: { timingId: "freeze-timing-full", timingHash: "3".repeat(64), scriptVersionId: "freeze-script-full", generationId: "freeze-generation-full", artifactId: "freeze-artifact-full", durationMs: 2_000, units: [{ scriptUnitId: "freeze-unit-full-1", position: 1, startMs: 0, endMs: 1_000 }, { scriptUnitId: "freeze-unit-full-2", position: 2, startMs: 1_000, endMs: 2_000 }] },
    templateVersion: { templateVersionId: "freeze-template-full", templateVersion: "1.0.0", contentHash: "4".repeat(64) },
    varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
    scenes: [
      { sceneId: "freeze-scene-full-1", position: 1, startMs: 0, endMs: 1_000, durationMs: 1_000, narrativeUnitIds: ["freeze-unit-full-1"], layoutId: null, assets: [
        { usageSlot: "primary", assetVersionId: "freeze-derivative-version", assetSha256: "6".repeat(64), rightsDecisionId: derivativeDecision.decisionId, rightsDecisionHash: derivativeDecision.decisionHash },
        { usageSlot: "background", assetVersionId: "freeze-original-version", assetSha256: "5".repeat(64), rightsDecisionId: originalDecision.decisionId, rightsDecisionHash: originalDecision.decisionHash },
      ] },
      { sceneId: "freeze-scene-full-2", position: 2, startMs: 1_000, endMs: 2_000, durationMs: 1_000, narrativeUnitIds: ["freeze-unit-full-2"], layoutId: null, assets: duplicateSecondScene ? [{ usageSlot: "primary", assetVersionId: "freeze-derivative-version", assetSha256: "6".repeat(64), rightsDecisionId: derivativeDecision.decisionId, rightsDecisionHash: derivativeDecision.decisionHash }] : [] },
    ],
    createdAt: "2026-08-04T10:00:00.000Z", ...lifecycle,
  });
}

function fullFixture(options: Readonly<{ derivativeDecision?: RightsDecisionValue; validUntil?: string | null }> = {}) {
  const original = fullAsset("freeze-original", "5".repeat(64), 1_920, 1_080);
  const derivativeAsset = fullAsset("freeze-derivative", "6".repeat(64), 1_280, 720);
  const originalDecision = fullDecision({ asset: original, assetVersionId: "freeze-original-version", decisionId: "freeze-original-rights", transformations: ["RESIZE"] });
  const derivative = createAssetDerivativeV1({ derivativeId: "freeze-derivative-proof", parentAssetVersionId: "freeze-original-version", parentAsset: original, derivativeAsset, transformation: { kind: "RESIZE", width: 1_280, height: 720 }, parentRightsDecision: originalDecision, createdAt: "2026-08-04T10:00:01.000Z" });
  const derivativeDecision = fullDecision({
    asset: derivativeAsset,
    assetVersionId: "freeze-derivative-version",
    decisionId: "freeze-derivative-rights",
    ...(options.derivativeDecision === undefined ? {} : { decision: options.derivativeDecision }),
    ...(options.validUntil === undefined ? {} : { validUntil: options.validUntil }),
  });
  const sourceRenderPlan = fullPlan(derivativeDecision, originalDecision);
  const sceneSelections = [
    { sceneId: "freeze-scene-full-1", outcome: "ASSET" as const, reasonCode: null, asset: { assetId: derivativeAsset.id, assetVersionId: "freeze-derivative-version", assetSha256: derivativeAsset.metadata.sha256, rightsDecisionId: derivativeDecision.decisionId, rightsDecisionHash: derivativeDecision.decisionHash, derivativeParent: { parentAssetId: original.id, parentAssetVersionId: "freeze-original-version", parentAssetSha256: original.metadata.sha256 } } },
    { sceneId: "freeze-scene-full-2", outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null },
  ];
  const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] });
  const assets = [
    { sceneId: "freeze-scene-full-1", usageSlot: "background", assetId: original.id, assetVersionId: "freeze-original-version", assetSha256: original.metadata.sha256, rightsDecision: originalDecision, derivative: null },
    { sceneId: "freeze-scene-full-1", usageSlot: "primary", assetId: derivativeAsset.id, assetVersionId: "freeze-derivative-version", assetSha256: derivativeAsset.metadata.sha256, rightsDecision: derivativeDecision, derivative },
  ];
  return { original, derivativeAsset, originalDecision, derivativeDecision, derivative, sourceRenderPlan, sceneSelections, varietyReport, assets, input: { sourceRenderPlan, varietyReport, sceneSelections, historicalRenderPlans: [], assets, storyId: "freeze-story-full", frozenAt: fullFrozenAt } };
}

test("transitions only a validated plan and creates a distinct immutable frozen hash", () => {
  const source = plan();
  const frozen = transitionRenderPlanToFrozenV1({ sourceRenderPlan: source, frozenAt: "2026-08-04T10:00:02.000Z" });
  assert.equal(source.status, "VALIDATED");
  assert.equal(frozen.status, "FROZEN");
  assert.notEqual(source.contentHash, frozen.contentHash);
  assert.ok(Object.isFrozen(frozen));
  assert.throws(
    () => transitionRenderPlanToFrozenV1({ sourceRenderPlan: plan("DRAFT"), frozenAt: "2026-08-04T10:00:02.000Z" }),
    (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_FREEZE_INVALID",
  );
});

test("freezes a TEMPLATE_ONLY plan without inventing Ledger evidence", () => {
  const source = plan();
  const freeze = createRenderPlanFreezeV1({
    sourceRenderPlan: source, varietyReport: report(source), sceneSelections: selection(), historicalRenderPlans: [], assets: [],
    storyId: "freeze-story-1", frozenAt: "2026-08-04T10:00:02.000Z",
  });
  assert.equal(freeze.sourceRenderPlanContentHash, source.contentHash);
  assert.equal(freeze.varietyReportContentHash, freeze.varietyReport.contentHash);
  assert.equal(freeze.expectedUsageLedgerEntries.length, 0);
  assert.ok(Object.isFrozen(freeze));
  assert.ok(Object.isFrozen(freeze.frozenRenderPlan));
});

test("rehydrates only an exact immutable durable snapshot", () => {
  const source = plan();
  const freeze = createRenderPlanFreezeV1({ sourceRenderPlan: source, varietyReport: report(source), sceneSelections: selection(), historicalRenderPlans: [], assets: [], storyId: "freeze-story-1", frozenAt: "2026-08-04T10:00:02.000Z" });
  assert.equal(rehydrateRenderPlanFreezeV1(structuredClone(freeze)).freezeContentHash, freeze.freezeContentHash);
  assert.throws(() => rehydrateRenderPlanFreezeV1({ ...freeze, freezeIdentity: "0".repeat(64) }), (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_FREEZE_INVALID");
});

test("rejects absent exact RightsDecision evidence for a real asset", () => {
  const source = plan("VALIDATED", true);
  assert.throws(
    () => createRenderPlanFreezeV1({
      sourceRenderPlan: source, varietyReport: report(source, selection(true)), sceneSelections: selection(true), historicalRenderPlans: [], assets: [],
      storyId: "freeze-story-1", frozenAt: "2026-08-04T10:00:02.000Z",
    }),
    (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_FREEZE_INVALID",
  );
});

test("rejects an altered VarietyReport before freeze", () => {
  const source = plan();
  const valid = report(source);
  assert.throws(
    () => createRenderPlanFreezeV1({
      sourceRenderPlan: source, varietyReport: { ...valid, contentHash: "0".repeat(64) }, sceneSelections: selection(), historicalRenderPlans: [], assets: [],
      storyId: "freeze-story-1", frozenAt: "2026-08-04T10:00:02.000Z",
    }),
    (error: unknown) => error instanceof DomainError && error.code === "VARIETY_INVALID",
  );
});

test("composes a PASS freeze with two slots, one full derivative, and exactly two immutable Ledgers", () => {
  const fixture = fullFixture();
  const before = structuredClone(fixture);
  const frozen = createRenderPlanFreezeV1(fixture.input);
  assert.equal(frozen.varietyReport.decision, "PASS");
  assert.equal(frozen.assets.length, 2);
  assert.equal(frozen.expectedUsageLedgerEntries.length, 2);
  assert.deepEqual(frozen.assets.map((item) => item.usageSlot), ["background", "primary"]);
  assert.equal(frozen.assets.find((item) => item.usageSlot === "primary")?.derivative?.contentHash, fixture.derivative.contentHash);
  assert.deepEqual(fixture, before);
  const assertDeepFrozen = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    assert.ok(Object.isFrozen(value));
    for (const child of Object.values(value)) assertDeepFrozen(child);
  };
  assertDeepFrozen(frozen);
});

test("accepts PENALTY, rejects BLOCK, and refuses every non-VALIDATED source transition", () => {
  const fixture = fullFixture();
  const history = fullPlan(fixture.derivativeDecision, fixture.originalDecision, "FROZEN", "freeze-history-full", "freeze-history-run");
  const historicalRenderPlans = [{ renderPlan: history, sceneSelections: fixture.sceneSelections }];
  const penaltyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: fixture.sourceRenderPlan, sceneSelections: fixture.sceneSelections, historicalRenderPlans });
  assert.equal(penaltyReport.decision, "PENALTY");
  assert.equal(createRenderPlanFreezeV1({ ...fixture.input, varietyReport: penaltyReport, historicalRenderPlans }).varietyReport.decision, "PENALTY");

  const blockedPlan = fullPlan(fixture.derivativeDecision, fixture.originalDecision, "VALIDATED", "freeze-blocked-full", "freeze-blocked-run", true);
  const blockedSelections = fixture.sceneSelections.map((item) => item.sceneId === "freeze-scene-full-2" ? { ...fixture.sceneSelections[0]!, sceneId: "freeze-scene-full-2" } : item);
  const blockedReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: blockedPlan, sceneSelections: blockedSelections, historicalRenderPlans: [] });
  assert.equal(blockedReport.decision, "BLOCK");
  assert.throws(() => createRenderPlanFreezeV1({ ...fixture.input, sourceRenderPlan: blockedPlan, sceneSelections: blockedSelections, varietyReport: blockedReport, assets: [] }), (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_FREEZE_INVALID");

  for (const status of ["DRAFT", "FROZEN", "SUPERSEDED"] as const) {
    const sourceRenderPlan = fullPlan(fixture.derivativeDecision, fixture.originalDecision, status);
    assert.throws(() => createRenderPlanFreezeV1({ ...fixture.input, sourceRenderPlan }), (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_FREEZE_INVALID");
  }
});

test("rejects non-ALLOW, expired, missing, additional, duplicate, and divergent freeze evidence", () => {
  for (const options of [{ derivativeDecision: "REVIEW" as const }, { derivativeDecision: "BLOCK" as const }, { validUntil: "2026-08-04T10:00:01.500Z" }]) {
    const fixture = fullFixture(options);
    assert.throws(() => createRenderPlanFreezeV1(fixture.input), (error: unknown) => error instanceof DomainError);
  }

  const fixture = fullFixture();
  const corruptions: readonly ((input: any) => void)[] = [
    (input) => { input.assets.pop(); },
    (input) => { input.assets.push({ ...input.assets[0], usageSlot: "foreign" }); },
    (input) => { input.assets.push(structuredClone(input.assets[0])); },
    (input) => { input.assets[0].assetVersionId = "foreign-version"; },
    (input) => { input.assets[0].assetSha256 = "0".repeat(64); },
    (input) => { input.assets[0].rightsDecision.workspaceId = "foreign-workspace"; },
    (input) => { input.assets[0].rightsDecision.channelProfileId = "foreign-channel"; },
    (input) => { input.assets[1].assetId = "foreign-asset"; },
    (input) => { input.assets[1].derivative.derivativeIdentity = "asset-derivative.v1:" + "0".repeat(64); },
    (input) => { input.assets[1].derivative.contentHash = "0".repeat(64); },
    (input) => { input.assets[1].derivative.transformation.width = 1_279; },
    (input) => { input.assets[1].derivative.parentRightsDecisionRef.decisionHash = "0".repeat(64); },
    (input) => { input.assets[0].rightsDecision.decisionHash = "0".repeat(64); },
    (input) => { input.varietyReport.contentHash = "0".repeat(64); },
  ];
  for (const corrupt of corruptions) {
    const altered = structuredClone(fixture.input);
    corrupt(altered);
    assert.throws(() => createRenderPlanFreezeV1(altered), (error: unknown) => error instanceof DomainError);
  }
});

test("canonicalizes selections and history and rehydrates the complete freeze without mutation", () => {
  const fixture = fullFixture();
  const reorderedSelections = [...fixture.sceneSelections].reverse();
  const reorderedReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: fixture.sourceRenderPlan, sceneSelections: reorderedSelections, historicalRenderPlans: [] });
  const first = createRenderPlanFreezeV1(fixture.input);
  const second = createRenderPlanFreezeV1({ ...fixture.input, sceneSelections: reorderedSelections, varietyReport: reorderedReport, assets: [...fixture.assets].reverse() });
  assert.equal(second.freezeIdentity, first.freezeIdentity);
  assert.equal(second.freezeContentHash, first.freezeContentHash);
  assert.deepEqual(rehydrateRenderPlanFreezeV1(structuredClone(first)), first);
  assert.deepEqual(rehydrateRenderPlanFreezeV1(JSON.parse(JSON.stringify(first))), first);

  const recent = fullPlan(fixture.derivativeDecision, fixture.originalDecision, "FROZEN", "freeze-history-recent", "freeze-history-run-recent");
  const older = fullPlan(fixture.derivativeDecision, fixture.originalDecision, "FROZEN", "freeze-history-older", "freeze-history-run-older");
  const histories = [{ renderPlan: recent, sceneSelections: fixture.sceneSelections }, { renderPlan: older, sceneSelections: fixture.sceneSelections }];
  const reportA = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: fixture.sourceRenderPlan, sceneSelections: fixture.sceneSelections, historicalRenderPlans: histories });
  const reportB = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: fixture.sourceRenderPlan, sceneSelections: fixture.sceneSelections, historicalRenderPlans: [...histories].reverse() });
  assert.deepEqual(reportA, reportB);
  assert.equal(createRenderPlanFreezeV1({ ...fixture.input, varietyReport: reportA, historicalRenderPlans: histories }).freezeContentHash, createRenderPlanFreezeV1({ ...fixture.input, varietyReport: reportB, historicalRenderPlans: [...histories].reverse() }).freezeContentHash);

  const nonComparable = fullPlan(fixture.derivativeDecision, fixture.originalDecision, "FROZEN", "freeze-history-same-run", fixture.sourceRenderPlan.productionRunId);
  const ignoredReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: fixture.sourceRenderPlan, sceneSelections: fixture.sceneSelections, historicalRenderPlans: [{ renderPlan: nonComparable, sceneSelections: fixture.sceneSelections }] });
  assert.equal(ignoredReport.contentHash, fixture.varietyReport.contentHash);
});
