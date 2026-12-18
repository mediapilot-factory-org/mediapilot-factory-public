import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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
  rehydrateRenderPlanValidationReportV1,
  rightsHumanReviewCategories,
  validateRenderPlanFreezeV1,
  validateRightsSourceProfileV1,
  type Asset,
} from "../src/index.js";

function canonicalAdversarialHash(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Adversarial report values must be finite.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalAdversarialHash).join(",")}]`;
  if (typeof value !== "object") throw new Error("Adversarial report values must be JSON.");
  return `{${Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([key, child]) => `${JSON.stringify(key)}:${canonicalAdversarialHash(child)}`).join(",")}}`;
}

function withAdversarialContentHash(field: string, value: unknown): Record<string, unknown> {
  const report = JSON.parse(JSON.stringify(validateRenderPlanFreezeV1({ freeze: fixture(), persistedUsageLedgerEntries: [] }))) as Record<string, unknown>;
  report[field] = value;
  const { contentHash: _contentHash, ...withoutHash } = report;
  report.contentHash = createHash("sha256").update(canonicalAdversarialHash(withoutHash), "utf8").digest("hex");
  return report;
}

export function fixture() {
  const sourceRenderPlan = createRenderPlanV1({
    renderPlanId: "validation-plan", workspaceId: "validation-workspace", channelProfileId: "validation-channel", productionRunId: "validation-run", versionNumber: 1, status: "VALIDATED",
    scriptVersionId: "validation-script", scriptContentHash: "a".repeat(64),
    audioMaster: { generationId: "validation-generation", artifactId: "validation-artifact", artifactSha256: "b".repeat(64), durationMs: 1000 },
    narrativeTiming: { timingId: "validation-timing", timingHash: "c".repeat(64), scriptVersionId: "validation-script", generationId: "validation-generation", artifactId: "validation-artifact", durationMs: 1000, units: [{ scriptUnitId: "validation-unit", position: 1, startMs: 0, endMs: 1000 }] },
    templateVersion: { templateVersionId: "validation-template", templateVersion: "1.0.0", contentHash: "d".repeat(64) },
    varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
    scenes: [{ sceneId: "validation-scene", position: 1, startMs: 0, endMs: 1000, durationMs: 1000, narrativeUnitIds: ["validation-unit"], layoutId: null, assets: [] }],
    createdAt: "2026-08-04T10:00:00.000Z", validatedAt: "2026-08-04T10:00:01.000Z", frozenAt: null, supersededAt: null,
  });
  const sceneSelections = [{ sceneId: "validation-scene", outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null }];
  return createRenderPlanFreezeV1({ sourceRenderPlan, sceneSelections, varietyReport: evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] }), historicalRenderPlans: [], assets: [], storyId: "validation-story", frozenAt: "2026-08-04T10:00:02.000Z" });
}

export function multiSlotFixture() {
  const workspaceId = "validation-multi-workspace";
  const channelProfileId = "validation-multi-channel";
  const asset = (id: string, sha256: string, width: number, height: number): Asset => createAsset({
    id, workspaceId, assetType: "IMAGE", title: id,
    metadata: { objectKey: `workspaces/${workspaceId}/assets/${id}`, mimeType: "image/png", sizeBytes: 1024, sha256, dimensions: { width, height }, durationMs: null },
    provenance: { source: { status: "KNOWN", value: "Licensed" }, sourceUrl: { status: "KNOWN", value: "https://assets.example.test/validation" }, sourceIdentifier: { status: "KNOWN", value: id }, occurredAt: { status: "KNOWN", value: new Date("2026-08-01T00:00:00.000Z") }, author: { status: "KNOWN", value: "Author" } },
    createdAt: new Date("2026-08-01T00:00:00.000Z"),
  });
  const original = asset("validation-original", "5".repeat(64), 1920, 1080);
  const derivativeAsset = asset("validation-derivative", "6".repeat(64), 1280, 720);
  const rights = (source: Asset, version: string, id: string, transformations: readonly string[] = []) => {
    const profile = validateRightsSourceProfileV1({ schemaVersion: "rights-source-profile.v1", profileId: `${id}-profile`, profileVersion: "1.0.0", workspaceId, scope: "WORKSPACE", channelProfileId: null, sourceCategory: "LICENSED_LIBRARY", status: "VALIDATED", defaultDecision: "ALLOW", requiredEvidenceKinds: ["LICENSE_MANIFEST"], requiredProvenanceFields: ["source"], restrictions: [], validatedBy: "owner", validatedAt: "2026-08-01T00:00:00.000Z", validFrom: "2026-08-01T00:00:00.000Z", validUntil: null });
    const policy = publishRightsPolicyV1({ schemaVersion: "rights-policy.v1", policyId: `${id}-policy`, policyVersion: "1.0.0", workspaceId, status: "PUBLISHED", sourceProfiles: [profile], decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"], humanReviewCategories: rightsHumanReviewCategories, publishedBy: "owner", publishedAt: "2026-08-01T00:00:00.000Z" });
    return evaluateAssetRightsV1({ decisionId: id, assetVersionId: version, asset: source, sourceCategory: "LICENSED_LIBRARY", policy, workspaceSourceProfileId: profile.profileId, channelSourceProfileId: null, evidence: [{ evidenceId: `${id}-evidence`, assetVersionId: version, evidenceKind: "LICENSE_MANIFEST", contentHash: "9".repeat(64), evidenceObjectKey: `workspaces/${workspaceId}/rights/${id}`, status: "VERIFIED", verifiedAt: "2026-08-01T00:00:00.000Z", validFrom: "2026-08-01T00:00:00.000Z", validUntil: null }], humanDecision: null, parentDecisions: [], context: { workspaceId, channelProfileId, usePurpose: "RENDER_PLAN_FREEZE", useContext: { platform: "YOUTUBE", territory: "EU", transformations, attributionApplied: true }, evaluatedAt: "2026-08-04T10:00:01.000Z" } });
  };
  const originalDecision = rights(original, "validation-original-version", "validation-original-rights", ["RESIZE"]);
  const derivative = createAssetDerivativeV1({ derivativeId: "validation-derivative-proof", parentAssetVersionId: "validation-original-version", parentAsset: original, derivativeAsset, transformation: { kind: "RESIZE", width: 1280, height: 720 }, parentRightsDecision: originalDecision, createdAt: "2026-08-04T10:00:01.000Z" });
  const derivativeDecision = rights(derivativeAsset, "validation-derivative-version", "validation-derivative-rights");
  const sourceRenderPlan = createRenderPlanV1({
    renderPlanId: "validation-multi-plan", workspaceId, channelProfileId, productionRunId: "validation-multi-run", versionNumber: 1, status: "VALIDATED", scriptVersionId: "validation-multi-script", scriptContentHash: "1".repeat(64),
    audioMaster: { generationId: "validation-multi-generation", artifactId: "validation-multi-artifact", artifactSha256: "2".repeat(64), durationMs: 2000 },
    narrativeTiming: { timingId: "validation-multi-timing", timingHash: "3".repeat(64), scriptVersionId: "validation-multi-script", generationId: "validation-multi-generation", artifactId: "validation-multi-artifact", durationMs: 2000, units: [{ scriptUnitId: "validation-multi-unit-1", position: 1, startMs: 0, endMs: 1000 }, { scriptUnitId: "validation-multi-unit-2", position: 2, startMs: 1000, endMs: 2000 }] },
    templateVersion: { templateVersionId: "validation-multi-template", templateVersion: "1.0.0", contentHash: "4".repeat(64) }, varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
    scenes: [{ sceneId: "validation-multi-scene-1", position: 1, startMs: 0, endMs: 1000, durationMs: 1000, narrativeUnitIds: ["validation-multi-unit-1"], layoutId: null, assets: [{ usageSlot: "background", assetVersionId: "validation-original-version", assetSha256: original.metadata.sha256, rightsDecisionId: originalDecision.decisionId, rightsDecisionHash: originalDecision.decisionHash }, { usageSlot: "primary", assetVersionId: "validation-derivative-version", assetSha256: derivativeAsset.metadata.sha256, rightsDecisionId: derivativeDecision.decisionId, rightsDecisionHash: derivativeDecision.decisionHash }] }, { sceneId: "validation-multi-scene-2", position: 2, startMs: 1000, endMs: 2000, durationMs: 1000, narrativeUnitIds: ["validation-multi-unit-2"], layoutId: null, assets: [] }],
    createdAt: "2026-08-04T10:00:00.000Z", validatedAt: "2026-08-04T10:00:01.000Z", frozenAt: null, supersededAt: null,
  });
  const sceneSelections = [{ sceneId: "validation-multi-scene-1", outcome: "ASSET" as const, reasonCode: null, asset: { assetId: derivativeAsset.id, assetVersionId: "validation-derivative-version", assetSha256: derivativeAsset.metadata.sha256, rightsDecisionId: derivativeDecision.decisionId, rightsDecisionHash: derivativeDecision.decisionHash, derivativeParent: { parentAssetId: original.id, parentAssetVersionId: "validation-original-version", parentAssetSha256: original.metadata.sha256 } } }, { sceneId: "validation-multi-scene-2", outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null }];
  const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] });
  const freeze = createRenderPlanFreezeV1({ sourceRenderPlan, varietyReport, sceneSelections, historicalRenderPlans: [], assets: [{ sceneId: "validation-multi-scene-1", usageSlot: "background", assetId: original.id, assetVersionId: "validation-original-version", assetSha256: original.metadata.sha256, rightsDecision: originalDecision, derivative: null }, { sceneId: "validation-multi-scene-1", usageSlot: "primary", assetId: derivativeAsset.id, assetVersionId: "validation-derivative-version", assetSha256: derivativeAsset.metadata.sha256, rightsDecision: derivativeDecision, derivative }], storyId: "validation-multi-story", frozenAt: "2026-08-04T10:00:02.000Z" });
  return freeze;
}

test("validates the exact TEMPLATE_ONLY durable evidence deterministically", () => {
  const freeze = fixture();
  const first = validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: [] });
  const second = validateRenderPlanFreezeV1({ freeze: structuredClone(freeze), persistedUsageLedgerEntries: [] });
  assert.equal(first.verdict, "PASS");
  assert.equal(first.contentHash, second.contentHash);
  assert.deepEqual(first, second);
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.findings));
});

test("accepts complete original-plus-derivative multi-slot evidence in memory and JSONB without mutation", () => {
  const freeze = multiSlotFixture();
  const before = structuredClone(freeze);
  const memory = validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: freeze.expectedUsageLedgerEntries });
  const jsonb = validateRenderPlanFreezeV1({ freeze: JSON.parse(JSON.stringify(freeze)), persistedUsageLedgerEntries: JSON.parse(JSON.stringify(freeze.expectedUsageLedgerEntries)) });
  assert.equal(memory.verdict, "PASS");
  assert.deepEqual(memory, jsonb);
  assert.deepEqual(freeze, before);
});

test("turns identifiable pre-render inconsistencies into stable ordered FAIL findings", () => {
  const freeze = multiSlotFixture();
  const invalid = structuredClone(freeze) as any;
  invalid.sourceRenderPlan.narrativeTiming.units[1].startMs = 1200;
  invalid.sourceRenderPlan.scenes[1].startMs = 1200;
  invalid.assets[1].rightsDecision.decision = "REVIEW";
  invalid.assets[1].derivative.derivativeAsset.id = "wrong-derivative";
  invalid.sceneSelections[1].outcome = "ASSET";
  invalid.varietyReport.decision = "BLOCK";
  const first = validateRenderPlanFreezeV1({ freeze: invalid, persistedUsageLedgerEntries: [] });
  const second = validateRenderPlanFreezeV1({ freeze: structuredClone(invalid), persistedUsageLedgerEntries: [] });
  assert.equal(first.verdict, "FAIL");
  assert.deepEqual(first, second);
  assert.ok(first.findings.some((item) => item.code === "NARRATIVE_TIMING_GAP"));
  assert.ok(first.findings.some((item) => item.code === "RIGHTS_DECISION_NOT_ALLOWED"));
  assert.ok(first.findings.some((item) => item.code === "ASSET_DERIVATIVE_INVALID"));
  assert.ok(first.findings.some((item) => item.code === "SELECTION_FALLBACK_INVALID"));
  assert.ok(first.findings.some((item) => item.code === "VARIETY_BLOCK"));
});

test("reports missing, extra, duplicate, and divergent full Usage Ledger evidence", () => {
  const freeze = multiSlotFixture();
  const [first, second] = freeze.expectedUsageLedgerEntries;
  const variants = [
    [] as readonly unknown[],
    [...freeze.expectedUsageLedgerEntries, first!] as readonly unknown[],
    [...freeze.expectedUsageLedgerEntries, { ...first!, contentHash: "0".repeat(64) }] as readonly unknown[],
    [...freeze.expectedUsageLedgerEntries, { ...first!, usageIdentity: "foreign-ledger" }] as readonly unknown[],
  ];
  for (const entries of variants) {
    const report = validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: entries as never });
    assert.equal(report.verdict, "FAIL");
  }
  assert.ok(second);
});

test("rehydrates only the canonical validation report", () => {
  const report = validateRenderPlanFreezeV1({ freeze: fixture(), persistedUsageLedgerEntries: [] });
  assert.deepEqual(rehydrateRenderPlanValidationReportV1(JSON.parse(JSON.stringify(report))), report);
  assert.throws(() => rehydrateRenderPlanValidationReportV1({ ...report, contentHash: "0".repeat(64) }));
  assert.throws(() => rehydrateRenderPlanValidationReportV1({ ...report, foreign: true }));
});

test("rejects runtime-invalid report evidence even when an adversarial content hash matches", () => {
  const invalid = (field: string, value: unknown) => assert.throws(
    () => rehydrateRenderPlanValidationReportV1(withAdversarialContentHash(field, value)),
    (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_VALIDATION_INVALID",
  );
  invalid("workspaceId", 42);
  invalid("freezeContentHash", { forged: true });
  invalid("renderPlanVersionNumber", 1.5);
});

test("rehydrates each committed official validation report without changes", async () => {
  const evidenceDirectory = join(dirname(fileURLToPath(import.meta.url)), "../../../docs/evidence/s8-007");
  for (const name of ["01-multi-slot-pass.report.json", "02-template-only-pass.report.json", "03-invalid-fail.report.json"]) {
    const report = JSON.parse(await readFile(join(evidenceDirectory, name), "utf8"));
    assert.deepEqual(rehydrateRenderPlanValidationReportV1(report), report);
  }
});

test("turns unreadable durable evidence into an ordered FAIL report", () => {
  const report = validateRenderPlanFreezeV1({ freeze: fixture(), persistedUsageLedgerEntries: [{}] as never });
  assert.equal(report.verdict, "FAIL");
  assert.deepEqual(report.summary, { warnings: 0, errors: 1 });
  assert.deepEqual(report.findings.map((item) => item.code), ["PERSISTED_USAGE_LEDGER_INVALID"]);
});

test("rejects array accessors, symbols, sparse and non-canonical properties before any value read", () => {
  const freeze = fixture();
  const accessor = Object.create(Object.prototype, { freezeIdentity: { enumerable: true, get: () => freeze.freezeIdentity } });
  assert.throws(() => validateRenderPlanFreezeV1({ freeze: accessor, persistedUsageLedgerEntries: [] }));
  const sparse: unknown[] = [];
  sparse[1] = {};
  assert.throws(() => validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: sparse as never }));
  let getterCalls = 0;
  const getterArray: unknown[] = [];
  Object.defineProperty(getterArray, "0", { enumerable: true, configurable: true, get: () => { getterCalls += 1; throw new Error("must not execute"); } });
  assert.throws(() => validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: getterArray as never }), (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_VALIDATION_INVALID");
  assert.equal(getterCalls, 0);
  const symbolic: unknown[] = [];
  Object.defineProperty(symbolic, Symbol("forbidden"), { enumerable: true, configurable: true, writable: true, value: null });
  assert.throws(() => validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: symbolic as never }), (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_VALIDATION_INVALID");
  const nonCanonical: unknown[] = [];
  Object.defineProperty(nonCanonical, "01", { enumerable: true, configurable: true, writable: true, value: null });
  assert.throws(() => validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: nonCanonical as never }), (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_VALIDATION_INVALID");
});

test("rejects forged and subclassed Dates without executing user methods", () => {
  const freeze = fixture();
  let subclassCalls = 0;
  class ForgedDate extends Date {
    public override getTime(): number { subclassCalls += 1; throw new Error("must not execute"); }
  }
  const subclassed = { ...freeze, forbiddenDate: new ForgedDate() };
  assert.throws(() => validateRenderPlanFreezeV1({ freeze: subclassed as never, persistedUsageLedgerEntries: [] }), (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_VALIDATION_INVALID");
  assert.equal(subclassCalls, 0);
  let forgedCalls = 0;
  const forged = Object.create(Date.prototype) as Date & { getTime: () => number };
  forged.getTime = () => { forgedCalls += 1; throw new Error("must not execute"); };
  assert.throws(() => validateRenderPlanFreezeV1({ freeze: { ...freeze, forbiddenDate: forged } as never, persistedUsageLedgerEntries: [] }), (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_VALIDATION_INVALID");
  assert.equal(forgedCalls, 0);
});

test("rejects malformed report collections and summaries with the stable DomainError", () => {
  const report = validateRenderPlanFreezeV1({ freeze: fixture(), persistedUsageLedgerEntries: [] });
  const invalid = (value: unknown) => assert.throws(() => rehydrateRenderPlanValidationReportV1(value), (error: unknown) => error instanceof DomainError && error.code === "RENDER_PLAN_VALIDATION_INVALID");
  invalid({ ...report, findings: {} });
  invalid({ ...report, findings: null });
  const { summary: _summary, ...withoutSummary } = report;
  invalid(withoutSummary);
  invalid({ ...report, summary: { warnings: 0, errors: 0, foreign: true } });
  invalid({ ...report, summary: { warnings: -1, errors: 0 } });
  invalid({ ...report, summary: { warnings: 0.5, errors: 0 } });
  invalid({ ...report, summary: Object.create(Object.prototype, { warnings: { enumerable: true, get: () => 0 }, errors: { enumerable: true, value: 0 } }) });
  invalid({ ...report, summary: { warnings: 0, errors: 0, [Symbol("forbidden")]: true } });
});
