import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";
import type { RenderPlanV1 } from "../render-plan/render-plan.js";
import type { SceneAssetSelectionV1 } from "../asset/scene-asset-selection.js";

export const varietyReportDecisions = Object.freeze(["PASS", "PENALTY", "BLOCK"] as const);
export const varietyFindingSeverities = Object.freeze(["BLOCK", "PENALTY", "NOT_APPLICABLE"] as const);
export const varietyReasonCodes = Object.freeze([
  "EXACT_VISUAL_NEARBY",
  "VISUAL_FAMILY_NEARBY",
  "EXACT_VISUAL_PLAN_LIMIT",
  "VISUAL_FAMILY_PLAN_LIMIT",
  "EXACT_VISUAL_PREVIOUS_PLAN",
  "VISUAL_FAMILY_HISTORY_FREQUENCY",
  "TEMPLATE_ONLY_NOT_APPLICABLE",
] as const);

export type VarietyReportDecision = (typeof varietyReportDecisions)[number];
export type VarietyFindingSeverity = (typeof varietyFindingSeverities)[number];
export type VarietyReasonCode = (typeof varietyReasonCodes)[number];

export interface VarietyPolicyThresholdsV1 {
  readonly exactVisualNearbySceneDistance: number;
  readonly visualFamilyNearbySceneDistance: number;
  readonly exactVisualPlanMaximumUses: number;
  readonly visualFamilyPlanMaximumUses: number;
  readonly historicalPlanLimit: number;
  readonly visualFamilyHistoryMinimumPlans: number;
}

export interface VarietyPolicyV1 {
  readonly schemaVersion: "variety-policy.v1";
  readonly policyVersion: string;
  readonly thresholds: VarietyPolicyThresholdsV1;
  readonly contentHash: string;
}

export interface VarietyComparableRenderPlanV1 {
  readonly renderPlan: RenderPlanV1;
  readonly sceneSelections: readonly SceneAssetSelectionV1[];
}

export interface EvaluateVarietyV1Input {
  readonly policy: VarietyPolicyV1;
  readonly renderPlan: RenderPlanV1;
  readonly sceneSelections: readonly SceneAssetSelectionV1[];
  readonly historicalRenderPlans: readonly VarietyComparableRenderPlanV1[];
}

export interface VarietyFindingV1 {
  readonly severity: VarietyFindingSeverity;
  readonly reasonCode: VarietyReasonCode;
  readonly sceneId: string;
  readonly scenePosition: number;
  readonly relatedSceneId: string | null;
  readonly relatedScenePosition: number | null;
  readonly distanceScenes: number | null;
  readonly occurrenceCount: number | null;
  readonly assetSha256: string | null;
  readonly visualFamilySha256: string | null;
  readonly derivativeParent: Readonly<{
    readonly parentAssetId: string;
    readonly parentAssetVersionId: string;
    readonly parentAssetSha256: string;
  }> | null;
  readonly historicalRenderPlanIds: readonly string[];
}

/** Bounded, lossless identity evidence for each scene examined by the policy. */
export interface VarietySceneEvidenceV1 {
  readonly sceneId: string;
  readonly scenePosition: number;
  readonly outcome: "ASSET" | "TEMPLATE_ONLY";
  readonly assetSha256: string | null;
  readonly visualFamilySha256: string | null;
  readonly derivativeParent: VarietyFindingV1["derivativeParent"];
}

export interface VarietyReportV1 {
  readonly schemaVersion: "variety-report.v1";
  readonly policy: Readonly<{
    readonly policySchemaVersion: "variety-policy.v1";
    readonly policyVersion: string;
    readonly policyHash: string;
    readonly thresholds: VarietyPolicyThresholdsV1;
  }>;
  readonly renderPlan: Readonly<{
    readonly renderPlanId: string;
    readonly contentHash: string;
    readonly workspaceId: string;
    readonly channelProfileId: string;
    readonly productionRunId: string;
  }>;
  readonly historicalCorpus: readonly Readonly<{
    readonly renderPlanId: string;
    readonly contentHash: string;
    readonly frozenAt: string;
  }>[];
  readonly applicability: "APPLICABLE" | "NOT_APPLICABLE";
  readonly decision: VarietyReportDecision;
  readonly evaluatedScenes: readonly VarietySceneEvidenceV1[];
  readonly findings: readonly VarietyFindingV1[];
  readonly contentHash: string;
}

type JsonRecord = Record<string, unknown>;
type CanonicalValue = null | boolean | number | string | readonly CanonicalValue[] | { readonly [key: string]: CanonicalValue };

interface MaterializedAsset {
  readonly sceneId: string;
  readonly scenePosition: number;
  readonly assetSha256: string;
  readonly visualFamilySha256: string;
  readonly derivativeParent: VarietyFindingV1["derivativeParent"];
}

interface MaterializedPlan {
  readonly assets: readonly MaterializedAsset[];
  readonly templateOnlyScenes: readonly Readonly<{ sceneId: string; scenePosition: number }>[];
  readonly evidence: readonly VarietySceneEvidenceV1[];
}

const MAX_THRESHOLD = 10_000;
const MAX_HISTORICAL_PLANS = 10;
const severityOrder: Readonly<Record<VarietyFindingSeverity, number>> = Object.freeze({
  BLOCK: 0,
  PENALTY: 1,
  NOT_APPLICABLE: 2,
});

function invalid(message: string): never {
  throw new DomainError("VARIETY_INVALID", message);
}

function invalidPolicy(message: string): never {
  throw new DomainError("VARIETY_POLICY_INVALID", message);
}

function object(value: unknown, field: string, policy = false): JsonRecord {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  ) return policy ? invalidPolicy(`${field} must be a plain object.`) : invalid(`${field} must be a plain object.`);
  return value as JsonRecord;
}

function exactKeys(value: JsonRecord, expected: readonly string[], field: string, policy = false): void {
  const actual = Reflect.ownKeys(value);
  if (
    actual.some((key) => typeof key !== "string") ||
    actual.length !== expected.length ||
    actual.some((key) => {
      if (typeof key !== "string" || !expected.includes(key)) return true;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor?.enumerable !== true || !("value" in descriptor);
    })
  ) {
    return policy ? invalidPolicy(`${field} properties are invalid.`) : invalid(`${field} properties are invalid.`);
  }
}

function text(value: unknown, field: string, policy = false): string {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim() || value.length > 256) {
    return policy ? invalidPolicy(`${field} must be canonical bounded text.`) : invalid(`${field} must be canonical bounded text.`);
  }
  return value;
}

function sha256(value: unknown, field: string): string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value)
    ? value
    : invalid(`${field} must be a lowercase SHA-256.`);
}

function positive(value: unknown, field: string, policy = false): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_THRESHOLD) {
    return policy ? invalidPolicy(`${field} must be a bounded positive safe integer.`) : invalid(`${field} must be a bounded positive safe integer.`);
  }
  return value;
}

function instant(value: unknown, field: string): string {
  if (typeof value !== "string") return invalid(`${field} must be canonical UTC.`);
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value
    ? invalid(`${field} must be canonical UTC.`)
    : value;
}

/** Stable UTF-16 code-unit comparison; never depends on locale, ICU, or host settings. */
function compareCanonicalText(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonical(value: CanonicalValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : invalid("Canonical numbers must be finite.");
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([left], [right]) => compareCanonicalText(left, right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}

function hash(value: CanonicalValue): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

function canonicalThresholds(value: VarietyPolicyThresholdsV1): CanonicalValue {
  return {
    exactVisualNearbySceneDistance: value.exactVisualNearbySceneDistance,
    visualFamilyNearbySceneDistance: value.visualFamilyNearbySceneDistance,
    exactVisualPlanMaximumUses: value.exactVisualPlanMaximumUses,
    visualFamilyPlanMaximumUses: value.visualFamilyPlanMaximumUses,
    historicalPlanLimit: value.historicalPlanLimit,
    visualFamilyHistoryMinimumPlans: value.visualFamilyHistoryMinimumPlans,
  };
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function normalizeThresholds(value: unknown, policy = false): VarietyPolicyThresholdsV1 {
  const input = object(value, "Variety policy thresholds", policy);
  exactKeys(input, [
    "exactVisualNearbySceneDistance",
    "visualFamilyNearbySceneDistance",
    "exactVisualPlanMaximumUses",
    "visualFamilyPlanMaximumUses",
    "historicalPlanLimit",
    "visualFamilyHistoryMinimumPlans",
  ], "Variety policy thresholds", policy);
  const normalized = {
    exactVisualNearbySceneDistance: positive(input.exactVisualNearbySceneDistance, "Variety policy exactVisualNearbySceneDistance", policy),
    visualFamilyNearbySceneDistance: positive(input.visualFamilyNearbySceneDistance, "Variety policy visualFamilyNearbySceneDistance", policy),
    exactVisualPlanMaximumUses: positive(input.exactVisualPlanMaximumUses, "Variety policy exactVisualPlanMaximumUses", policy),
    visualFamilyPlanMaximumUses: positive(input.visualFamilyPlanMaximumUses, "Variety policy visualFamilyPlanMaximumUses", policy),
    historicalPlanLimit: positive(input.historicalPlanLimit, "Variety policy historicalPlanLimit", policy),
    visualFamilyHistoryMinimumPlans: positive(input.visualFamilyHistoryMinimumPlans, "Variety policy visualFamilyHistoryMinimumPlans", policy),
  };
  if (
    normalized.visualFamilyNearbySceneDistance > normalized.exactVisualNearbySceneDistance ||
    normalized.exactVisualPlanMaximumUses > normalized.visualFamilyPlanMaximumUses ||
    normalized.historicalPlanLimit > MAX_HISTORICAL_PLANS ||
    normalized.visualFamilyHistoryMinimumPlans > normalized.historicalPlanLimit
  ) {
    return policy ? invalidPolicy("Variety policy thresholds are incoherent.") : invalid("Variety policy thresholds are incoherent.");
  }
  return freeze(normalized);
}

export function publishVarietyPolicyV1(input: Omit<VarietyPolicyV1, "contentHash">): VarietyPolicyV1 {
  const raw = object(input, "Variety policy", true);
  exactKeys(raw, ["schemaVersion", "policyVersion", "thresholds"], "Variety policy", true);
  if (raw.schemaVersion !== "variety-policy.v1") return invalidPolicy("Variety policy schemaVersion is invalid.");
  const normalized = {
    schemaVersion: "variety-policy.v1" as const,
    policyVersion: text(raw.policyVersion, "Variety policy policyVersion", true),
    thresholds: normalizeThresholds(raw.thresholds, true),
  };
  return freeze({
    ...normalized,
    contentHash: hash({
      schemaVersion: normalized.schemaVersion,
      policyVersion: normalized.policyVersion,
      thresholds: canonicalThresholds(normalized.thresholds),
    }),
  });
}

export const approvedVarietyPolicyV1 = publishVarietyPolicyV1({
  schemaVersion: "variety-policy.v1",
  policyVersion: "1.0.0",
  thresholds: {
    exactVisualNearbySceneDistance: 8,
    visualFamilyNearbySceneDistance: 4,
    exactVisualPlanMaximumUses: 2,
    visualFamilyPlanMaximumUses: 3,
    historicalPlanLimit: 10,
    visualFamilyHistoryMinimumPlans: 3,
  },
});

function normalizeSelection(value: unknown): SceneAssetSelectionV1 {
  const input = object(value, "Scene asset selection");
  exactKeys(input, ["sceneId", "outcome", "reasonCode", "asset"], "Scene asset selection");
  const sceneId = text(input.sceneId, "Scene asset selection sceneId");
  if (input.outcome === "TEMPLATE_ONLY") {
    if (input.reasonCode !== "NO_ELIGIBLE_ASSET" || input.asset !== null) {
      return invalid("TEMPLATE_ONLY Scene asset selection must retain its approved fallback evidence.");
    }
    return freeze({ sceneId, outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null });
  }
  if (input.outcome !== "ASSET" || input.reasonCode !== null) return invalid("Scene asset selection outcome is invalid.");
  const asset = object(input.asset, "Scene asset selection asset");
  exactKeys(asset, ["assetId", "assetVersionId", "assetSha256", "rightsDecisionId", "rightsDecisionHash", "derivativeParent"], "Scene asset selection asset");
  const derivativeParent = asset.derivativeParent === null ? null : (() => {
    const parent = object(asset.derivativeParent, "Scene asset selection derivativeParent");
    exactKeys(parent, ["parentAssetId", "parentAssetVersionId", "parentAssetSha256"], "Scene asset selection derivativeParent");
    return freeze({
      parentAssetId: text(parent.parentAssetId, "Scene asset selection derivativeParent parentAssetId"),
      parentAssetVersionId: text(parent.parentAssetVersionId, "Scene asset selection derivativeParent parentAssetVersionId"),
      parentAssetSha256: sha256(parent.parentAssetSha256, "Scene asset selection derivativeParent parentAssetSha256"),
    });
  })();
  return freeze({
    sceneId,
    outcome: "ASSET" as const,
    reasonCode: null,
    asset: freeze({
      assetId: text(asset.assetId, "Scene asset selection assetId"),
      assetVersionId: text(asset.assetVersionId, "Scene asset selection assetVersionId"),
      assetSha256: sha256(asset.assetSha256, "Scene asset selection assetSha256"),
      rightsDecisionId: text(asset.rightsDecisionId, "Scene asset selection rightsDecisionId"),
      rightsDecisionHash: sha256(asset.rightsDecisionHash, "Scene asset selection rightsDecisionHash"),
      derivativeParent,
    }),
  });
}

function materializePlan(renderPlan: RenderPlanV1, selections: readonly SceneAssetSelectionV1[]): MaterializedPlan {
  if (!Array.isArray(selections) || selections.length !== renderPlan.scenes.length) {
    return invalid("Variety evaluation requires exactly one SceneAssetSelection per RenderPlan scene.");
  }
  const normalizedSelections = selections.map(normalizeSelection);
  const selectionByScene = new Map(normalizedSelections.map((selection) => [selection.sceneId, selection]));
  if (selectionByScene.size !== normalizedSelections.length) return invalid("Scene asset selections must have unique sceneId values.");
  const assets: MaterializedAsset[] = [];
  const templateOnlyScenes: { sceneId: string; scenePosition: number }[] = [];
  const evidence: VarietySceneEvidenceV1[] = [];
  const hasStoryboard = renderPlan.scenes.some((scene) => scene.storyboard !== undefined);
  const positionOf = (scenePosition: number) => hasStoryboard ? evidence.length + 1 : scenePosition;
  for (const scene of renderPlan.scenes) {
    const selection = selectionByScene.get(scene.sceneId);
    if (selection === undefined) return invalid("Scene asset selections must cover every RenderPlan scene.");
    if (selection.outcome === "TEMPLATE_ONLY") {
      if (scene.assets.length !== 0 || scene.storyboard !== undefined) return invalid("TEMPLATE_ONLY scenes must not contain RenderPlan Asset references or a storyboard.");
      const scenePosition = positionOf(scene.position);
      templateOnlyScenes.push(freeze({ sceneId: scene.sceneId, scenePosition }));
      evidence.push(freeze({ sceneId: scene.sceneId, scenePosition, outcome: "TEMPLATE_ONLY", assetSha256: null, visualFamilySha256: null, derivativeParent: null }));
      continue;
    }
    const selected = selection.asset!;
    const matchingReferences = scene.assets.filter((asset) =>
      (scene.storyboard === undefined || asset.usageSlot === "primary") &&
      asset.assetVersionId === selected.assetVersionId &&
      asset.assetSha256 === selected.assetSha256 &&
      asset.rightsDecisionId === selected.rightsDecisionId &&
      asset.rightsDecisionHash === selected.rightsDecisionHash
    );
    if (matchingReferences.length !== 1) {
      return invalid("Scene asset selection must exactly match one RenderPlan Asset reference.");
    }
    const retain = (sceneId: string, assetSha256: string, derivativeParent: MaterializedAsset["derivativeParent"]) => {
      const item = freeze({ sceneId, scenePosition: positionOf(scene.position), assetSha256,
        visualFamilySha256: derivativeParent?.parentAssetSha256 ?? assetSha256, derivativeParent });
      assets.push(item);
      evidence.push(freeze({ ...item, outcome: "ASSET" as const }));
    };
    if (scene.storyboard === undefined) {
      retain(scene.sceneId, selected.assetSha256, selected.derivativeParent);
      continue;
    }
    if (selected.derivativeParent !== null) return invalid("Storyboard shots require admitted original assets.");
    const references = new Map(scene.assets.map((asset) => [asset.usageSlot, asset]));
    for (const shot of scene.storyboard.shots) {
      const reference = references.get(shot.usageSlot);
      if (reference === undefined) return invalid("Storyboard shot has no matching RenderPlan asset reference.");
      retain(shot.usageSlot === "primary" ? scene.sceneId : scene.sceneId + "~" + shot.usageSlot, reference.assetSha256, null);
    }
  }
  if (new Set(evidence.map(({ sceneId }) => sceneId)).size !== evidence.length) return invalid("Variety shot identities must be unique.");
  return freeze({ assets: freeze(assets), templateOnlyScenes: freeze(templateOnlyScenes), evidence: freeze(evidence) });
}

function assertUniqueHistoricalRenderPlanIds(history: readonly VarietyComparableRenderPlanV1[]): void {
  if (!Array.isArray(history)) return invalid("historicalRenderPlans must be an array.");
  const renderPlanIds = new Set<string>();
  for (const [index, entry] of history.entries()) {
    const comparable = object(entry, `historicalRenderPlans[${index}]`);
    exactKeys(comparable, ["renderPlan", "sceneSelections"], `historicalRenderPlans[${index}]`);
    const plan = object(comparable.renderPlan, `historicalRenderPlans[${index}] renderPlan`);
    const renderPlanId = text(plan.renderPlanId, `historicalRenderPlans[${index}] renderPlanId`);
    if (renderPlanIds.has(renderPlanId)) {
      return invalid("historicalRenderPlans must contain unique renderPlanId values.");
    }
    renderPlanIds.add(renderPlanId);
  }
}

function policyMatchesRenderPlan(policy: VarietyPolicyV1, renderPlan: RenderPlanV1): void {
  const ref = renderPlan.varietyPolicy;
  if (
    ref.policyVersion !== policy.policyVersion ||
    ref.policyHash !== policy.contentHash ||
    ref.thresholds.exactVisualNearbySceneDistance !== policy.thresholds.exactVisualNearbySceneDistance ||
    ref.thresholds.visualFamilyNearbySceneDistance !== policy.thresholds.visualFamilyNearbySceneDistance ||
    ref.thresholds.exactVisualPlanMaximumUses !== policy.thresholds.exactVisualPlanMaximumUses ||
    ref.thresholds.visualFamilyPlanMaximumUses !== policy.thresholds.visualFamilyPlanMaximumUses ||
    ref.thresholds.historicalPlanLimit !== policy.thresholds.historicalPlanLimit ||
    ref.thresholds.visualFamilyHistoryMinimumPlans !== policy.thresholds.visualFamilyHistoryMinimumPlans
  ) return invalid("RenderPlan must retain the exact evaluated VarietyPolicy reference.");
}

function finding(input: VarietyFindingV1): VarietyFindingV1 {
  return freeze({ ...input, historicalRenderPlanIds: freeze([...input.historicalRenderPlanIds].sort(compareCanonicalText)) });
}

/** Findings sort by scene position, then severity (BLOCK, PENALTY, NOT_APPLICABLE), reason code, and stable evidence. */
function sortedFindings(findings: readonly VarietyFindingV1[]): readonly VarietyFindingV1[] {
  return freeze([...findings].sort((left, right) =>
    left.scenePosition - right.scenePosition ||
    severityOrder[left.severity] - severityOrder[right.severity] ||
    compareCanonicalText(left.reasonCode, right.reasonCode) ||
    (left.relatedScenePosition ?? -1) - (right.relatedScenePosition ?? -1) ||
    compareCanonicalText(left.assetSha256 ?? "", right.assetSha256 ?? "") ||
    compareCanonicalText(left.visualFamilySha256 ?? "", right.visualFamilySha256 ?? ""),
  ));
}

function reportContent(input: Omit<VarietyReportV1, "contentHash">): CanonicalValue {
  return {
    schemaVersion: input.schemaVersion,
    policy: {
      policySchemaVersion: input.policy.policySchemaVersion,
      policyVersion: input.policy.policyVersion,
      policyHash: input.policy.policyHash,
      thresholds: canonicalThresholds(input.policy.thresholds),
    },
    renderPlan: {
      renderPlanId: input.renderPlan.renderPlanId,
      contentHash: input.renderPlan.contentHash,
      workspaceId: input.renderPlan.workspaceId,
      channelProfileId: input.renderPlan.channelProfileId,
      productionRunId: input.renderPlan.productionRunId,
    },
    historicalCorpus: input.historicalCorpus.map((item) => ({
      renderPlanId: item.renderPlanId,
      contentHash: item.contentHash,
      frozenAt: item.frozenAt,
    })),
    applicability: input.applicability,
    decision: input.decision,
    evaluatedScenes: input.evaluatedScenes.map((item) => ({
      sceneId: item.sceneId,
      scenePosition: item.scenePosition,
      outcome: item.outcome,
      assetSha256: item.assetSha256,
      visualFamilySha256: item.visualFamilySha256,
      derivativeParent: item.derivativeParent === null ? null : {
        parentAssetId: item.derivativeParent.parentAssetId,
        parentAssetVersionId: item.derivativeParent.parentAssetVersionId,
        parentAssetSha256: item.derivativeParent.parentAssetSha256,
      },
    })),
    findings: input.findings.map((item) => ({
      severity: item.severity,
      reasonCode: item.reasonCode,
      sceneId: item.sceneId,
      scenePosition: item.scenePosition,
      relatedSceneId: item.relatedSceneId,
      relatedScenePosition: item.relatedScenePosition,
      distanceScenes: item.distanceScenes,
      occurrenceCount: item.occurrenceCount,
      assetSha256: item.assetSha256,
      visualFamilySha256: item.visualFamilySha256,
      derivativeParent: item.derivativeParent === null ? null : {
        parentAssetId: item.derivativeParent.parentAssetId,
        parentAssetVersionId: item.derivativeParent.parentAssetVersionId,
        parentAssetSha256: item.derivativeParent.parentAssetSha256,
      },
      historicalRenderPlanIds: [...item.historicalRenderPlanIds],
    })),
  };
}

export function evaluateVarietyV1(input: EvaluateVarietyV1Input): VarietyReportV1 {
  const { contentHash: suppliedPolicyHash, ...policyInput } = input.policy;
  const policy = publishVarietyPolicyV1(policyInput);
  if (policy.contentHash !== suppliedPolicyHash) return invalid("VarietyPolicy contentHash is invalid.");
  policyMatchesRenderPlan(policy, input.renderPlan);
  const current = materializePlan(input.renderPlan, input.sceneSelections);
  assertUniqueHistoricalRenderPlanIds(input.historicalRenderPlans);
  const findings: VarietyFindingV1[] = current.templateOnlyScenes.map((scene) => finding({
    severity: "NOT_APPLICABLE",
    reasonCode: "TEMPLATE_ONLY_NOT_APPLICABLE",
    sceneId: scene.sceneId,
    scenePosition: scene.scenePosition,
    relatedSceneId: null,
    relatedScenePosition: null,
    distanceScenes: null,
    occurrenceCount: null,
    assetSha256: null,
    visualFamilySha256: null,
    derivativeParent: null,
    historicalRenderPlanIds: [],
  }));

  for (const asset of current.assets) {
    for (const prior of current.assets) {
      if (prior.scenePosition >= asset.scenePosition) continue;
      const distanceScenes = asset.scenePosition - prior.scenePosition;
      if (asset.assetSha256 === prior.assetSha256 && distanceScenes < policy.thresholds.exactVisualNearbySceneDistance) {
        findings.push(finding({ severity: "BLOCK", reasonCode: "EXACT_VISUAL_NEARBY", sceneId: asset.sceneId, scenePosition: asset.scenePosition, relatedSceneId: prior.sceneId, relatedScenePosition: prior.scenePosition, distanceScenes, occurrenceCount: null, assetSha256: asset.assetSha256, visualFamilySha256: asset.visualFamilySha256, derivativeParent: asset.derivativeParent, historicalRenderPlanIds: [] }));
      }
      if (asset.visualFamilySha256 === prior.visualFamilySha256 && distanceScenes < policy.thresholds.visualFamilyNearbySceneDistance) {
        findings.push(finding({ severity: "BLOCK", reasonCode: "VISUAL_FAMILY_NEARBY", sceneId: asset.sceneId, scenePosition: asset.scenePosition, relatedSceneId: prior.sceneId, relatedScenePosition: prior.scenePosition, distanceScenes, occurrenceCount: null, assetSha256: asset.assetSha256, visualFamilySha256: asset.visualFamilySha256, derivativeParent: asset.derivativeParent, historicalRenderPlanIds: [] }));
      }
    }
  }

  for (const [identity, grouped] of groupBy(current.assets, (asset) => asset.assetSha256)) {
    if (grouped.length > policy.thresholds.exactVisualPlanMaximumUses) {
      const last = grouped.at(-1)!;
      findings.push(finding({ severity: "BLOCK", reasonCode: "EXACT_VISUAL_PLAN_LIMIT", sceneId: last.sceneId, scenePosition: last.scenePosition, relatedSceneId: null, relatedScenePosition: null, distanceScenes: null, occurrenceCount: grouped.length, assetSha256: identity, visualFamilySha256: last.visualFamilySha256, derivativeParent: last.derivativeParent, historicalRenderPlanIds: [] }));
    }
  }
  for (const [identity, grouped] of groupBy(current.assets, (asset) => asset.visualFamilySha256)) {
    if (grouped.length > policy.thresholds.visualFamilyPlanMaximumUses) {
      const last = grouped.at(-1)!;
      findings.push(finding({ severity: "BLOCK", reasonCode: "VISUAL_FAMILY_PLAN_LIMIT", sceneId: last.sceneId, scenePosition: last.scenePosition, relatedSceneId: null, relatedScenePosition: null, distanceScenes: null, occurrenceCount: grouped.length, assetSha256: last.assetSha256, visualFamilySha256: identity, derivativeParent: last.derivativeParent, historicalRenderPlanIds: [] }));
    }
  }

  const comparable = input.historicalRenderPlans
    .filter((entry) => entry.renderPlan.status === "FROZEN" && entry.renderPlan.frozenAt !== null && entry.renderPlan.workspaceId === input.renderPlan.workspaceId && entry.renderPlan.channelProfileId === input.renderPlan.channelProfileId && entry.renderPlan.renderPlanId !== input.renderPlan.renderPlanId && entry.renderPlan.productionRunId !== input.renderPlan.productionRunId)
    .sort((left, right) => compareCanonicalText(right.renderPlan.frozenAt!, left.renderPlan.frozenAt!) || compareCanonicalText(left.renderPlan.renderPlanId, right.renderPlan.renderPlanId))
    .slice(0, policy.thresholds.historicalPlanLimit)
    .map((entry) => freeze({ renderPlan: entry.renderPlan, materialized: materializePlan(entry.renderPlan, entry.sceneSelections) }));

  const previous = comparable[0];
  if (previous !== undefined) {
    const previousExact = new Set(previous.materialized.assets.map((asset) => asset.assetSha256));
    for (const asset of current.assets) {
      if (previousExact.has(asset.assetSha256)) {
        findings.push(finding({ severity: "PENALTY", reasonCode: "EXACT_VISUAL_PREVIOUS_PLAN", sceneId: asset.sceneId, scenePosition: asset.scenePosition, relatedSceneId: null, relatedScenePosition: null, distanceScenes: null, occurrenceCount: null, assetSha256: asset.assetSha256, visualFamilySha256: asset.visualFamilySha256, derivativeParent: asset.derivativeParent, historicalRenderPlanIds: [previous.renderPlan.renderPlanId] }));
      }
    }
  }
  for (const asset of current.assets) {
    const historyIds = comparable.filter((entry) => entry.materialized.assets.some((candidate) => candidate.visualFamilySha256 === asset.visualFamilySha256)).map((entry) => entry.renderPlan.renderPlanId);
    if (historyIds.length >= policy.thresholds.visualFamilyHistoryMinimumPlans) {
      findings.push(finding({ severity: "PENALTY", reasonCode: "VISUAL_FAMILY_HISTORY_FREQUENCY", sceneId: asset.sceneId, scenePosition: asset.scenePosition, relatedSceneId: null, relatedScenePosition: null, distanceScenes: null, occurrenceCount: historyIds.length, assetSha256: asset.assetSha256, visualFamilySha256: asset.visualFamilySha256, derivativeParent: asset.derivativeParent, historicalRenderPlanIds: historyIds }));
    }
  }

  const normalizedFindings = sortedFindings(findings);
  const decision: VarietyReportDecision = normalizedFindings.some((item) => item.severity === "BLOCK") ? "BLOCK" : normalizedFindings.some((item) => item.severity === "PENALTY") ? "PENALTY" : "PASS";
  const withoutHash = {
    schemaVersion: "variety-report.v1" as const,
    policy: freeze({ policySchemaVersion: policy.schemaVersion, policyVersion: policy.policyVersion, policyHash: policy.contentHash, thresholds: policy.thresholds }),
    renderPlan: freeze({ renderPlanId: input.renderPlan.renderPlanId, contentHash: input.renderPlan.contentHash, workspaceId: input.renderPlan.workspaceId, channelProfileId: input.renderPlan.channelProfileId, productionRunId: input.renderPlan.productionRunId }),
    historicalCorpus: freeze(comparable.map((entry) => freeze({ renderPlanId: entry.renderPlan.renderPlanId, contentHash: entry.renderPlan.contentHash, frozenAt: entry.renderPlan.frozenAt! }))),
    applicability: current.assets.length === 0 ? "NOT_APPLICABLE" as const : "APPLICABLE" as const,
    decision,
    evaluatedScenes: current.evidence,
    findings: normalizedFindings,
  };
  return freeze({ ...withoutHash, contentHash: hash(reportContent(withoutHash)) });
}

/** Verifies immutable report evidence without re-querying its historical corpus. */
export function assertVarietyReportMatchesRenderPlanV1(input: Readonly<{
  report: VarietyReportV1;
  renderPlan: RenderPlanV1;
  sceneSelections: readonly SceneAssetSelectionV1[];
  historicalRenderPlans: readonly VarietyComparableRenderPlanV1[];
  /** Used only to revalidate a durable freeze which retains report corpus, not raw plans. */
  persistedHistoricalCorpus?: VarietyReportV1["historicalCorpus"];
}>): void {
  const { contentHash, ...report } = input.report;
  if (hash(reportContent(report)) !== contentHash) {
    return invalid("VarietyReport contentHash is invalid.");
  }
  const plan = input.renderPlan;
  if (
    report.renderPlan.renderPlanId !== plan.renderPlanId ||
    report.renderPlan.contentHash !== plan.contentHash ||
    report.renderPlan.workspaceId !== plan.workspaceId ||
    report.renderPlan.channelProfileId !== plan.channelProfileId ||
    report.renderPlan.productionRunId !== plan.productionRunId ||
    report.policy.policySchemaVersion !== "variety-policy.v1" ||
    report.policy.policyVersion !== plan.varietyPolicy.policyVersion ||
    report.policy.policyHash !== plan.varietyPolicy.policyHash ||
    canonical(report.policy.thresholds as unknown as CanonicalValue) !== canonical(plan.varietyPolicy.thresholds as unknown as CanonicalValue)
  ) {
    return invalid("VarietyReport does not match the exact source RenderPlan policy evidence.");
  }
  if (!varietyReportDecisions.includes(report.decision)) {
    return invalid("VarietyReport decision is invalid.");
  }
  const materialized = materializePlan(plan, input.sceneSelections);
  if (canonical(report.evaluatedScenes as unknown as CanonicalValue) !== canonical(materialized.evidence as unknown as CanonicalValue)) {
    return invalid("VarietyReport evaluated scenes do not match the exact RenderPlan assets.");
  }
  if (input.persistedHistoricalCorpus !== undefined) {
    if (canonical(input.persistedHistoricalCorpus as unknown as CanonicalValue) !== canonical(report.historicalCorpus as unknown as CanonicalValue)) {
      return invalid("Persisted historical corpus does not match the VarietyReport.");
    }
    return;
  }
  const recomputed = evaluateVarietyV1({
    policy: {
      schemaVersion: "variety-policy.v1",
      policyVersion: plan.varietyPolicy.policyVersion,
      contentHash: plan.varietyPolicy.policyHash,
      thresholds: plan.varietyPolicy.thresholds,
    },
    renderPlan: plan,
    sceneSelections: input.sceneSelections,
    historicalRenderPlans: input.historicalRenderPlans,
  });
  if (recomputed.contentHash !== contentHash) {
    return invalid("VarietyReport is not the deterministic evaluation of the supplied evidence corpus.");
  }
}

function safeReportClone(value: unknown, field: string): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number") return value;
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length) return invalid(`${field} must not be sparse.`);
    return value.map((child, index) => safeReportClone(child, `${field}[${index}]`));
  }
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return invalid(`${field} must be a plain object.`);
  const clone: Record<string, unknown> = {};
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (!("value" in descriptor)) return invalid(`${field}.${key} must not be an accessor.`);
    clone[key] = safeReportClone(descriptor.value, `${field}.${key}`);
  }
  return clone;
}

function normalizeDerivativeParent(value: unknown, field: string): VarietyFindingV1["derivativeParent"] {
  if (value === null) return null;
  const parent = object(value, field);
  exactKeys(parent, ["parentAssetId", "parentAssetVersionId", "parentAssetSha256"], field);
  return freeze({
    parentAssetId: text(parent.parentAssetId, `${field} parentAssetId`),
    parentAssetVersionId: text(parent.parentAssetVersionId, `${field} parentAssetVersionId`),
    parentAssetSha256: sha256(parent.parentAssetSha256, `${field} parentAssetSha256`),
  });
}

function sameDerivativeParent(
  left: VarietyFindingV1["derivativeParent"],
  right: VarietyFindingV1["derivativeParent"],
): boolean {
  return left === right || (
    left !== null && right !== null &&
    left.parentAssetId === right.parentAssetId &&
    left.parentAssetVersionId === right.parentAssetVersionId &&
    left.parentAssetSha256 === right.parentAssetSha256
  );
}

/** A finding is durable proof, not merely a hash-bearing diagnostic payload. */
function assertFindingContract(
  candidate: VarietyFindingV1,
  source: VarietySceneEvidenceV1,
  related: VarietySceneEvidenceV1 | undefined,
  policy: VarietyPolicyThresholdsV1,
): void {
  const sourceIsAsset = source.outcome === "ASSET";
  const matchesSourceEvidence = () =>
    sourceIsAsset &&
    candidate.assetSha256 === source.assetSha256 &&
    candidate.visualFamilySha256 === source.visualFamilySha256 &&
    sameDerivativeParent(candidate.derivativeParent, source.derivativeParent);
  const noRelated = candidate.relatedSceneId === null && candidate.relatedScenePosition === null;
  const noHistory = candidate.historicalRenderPlanIds.length === 0;

  switch (candidate.reasonCode) {
    case "TEMPLATE_ONLY_NOT_APPLICABLE":
      if (
        candidate.severity !== "NOT_APPLICABLE" || source.outcome !== "TEMPLATE_ONLY" ||
        !noRelated || candidate.distanceScenes !== null || candidate.occurrenceCount !== null ||
        candidate.assetSha256 !== null || candidate.visualFamilySha256 !== null ||
        candidate.derivativeParent !== null || !noHistory
      ) return invalid("TEMPLATE_ONLY finding is not exact proof.");
      return;
    case "EXACT_VISUAL_NEARBY":
    case "VISUAL_FAMILY_NEARBY": {
      if (
        candidate.severity !== "BLOCK" || !sourceIsAsset || related?.outcome !== "ASSET" ||
        !matchesSourceEvidence() || candidate.distanceScenes === null || candidate.occurrenceCount !== null || !noHistory ||
        candidate.distanceScenes !== Math.abs(source.scenePosition - related.scenePosition)
      ) return invalid("Nearby variety finding is not exact proof.");
      const proofMatches = candidate.reasonCode === "EXACT_VISUAL_NEARBY"
        ? source.assetSha256 === related.assetSha256
        : source.visualFamilySha256 === related.visualFamilySha256;
      if (!proofMatches) return invalid("Nearby variety finding does not prove the required identity.");
      return;
    }
    case "EXACT_VISUAL_PLAN_LIMIT":
      if (
        candidate.severity !== "BLOCK" || !noRelated || candidate.distanceScenes !== null || !noHistory ||
        candidate.occurrenceCount === null || candidate.occurrenceCount <= policy.exactVisualPlanMaximumUses ||
        !matchesSourceEvidence()
      ) return invalid("Exact plan-limit finding is not exact proof.");
      return;
    case "VISUAL_FAMILY_PLAN_LIMIT":
      if (
        candidate.severity !== "BLOCK" || !noRelated || candidate.distanceScenes !== null || !noHistory ||
        candidate.occurrenceCount === null || candidate.occurrenceCount <= policy.visualFamilyPlanMaximumUses ||
        !matchesSourceEvidence()
      ) return invalid("Visual-family plan-limit finding is not exact proof.");
      return;
    case "EXACT_VISUAL_PREVIOUS_PLAN":
      if (
        candidate.severity !== "PENALTY" || !noRelated || candidate.distanceScenes !== null ||
        candidate.occurrenceCount !== null || candidate.historicalRenderPlanIds.length !== 1 || !matchesSourceEvidence()
      ) return invalid("Previous-plan finding is not exact proof.");
      return;
    case "VISUAL_FAMILY_HISTORY_FREQUENCY":
      if (
        candidate.severity !== "PENALTY" || !noRelated || candidate.distanceScenes !== null ||
        candidate.occurrenceCount === null ||
        candidate.historicalRenderPlanIds.length < policy.visualFamilyHistoryMinimumPlans ||
        candidate.occurrenceCount !== candidate.historicalRenderPlanIds.length || !matchesSourceEvidence()
      ) return invalid("Historical-family finding is not exact proof.");
      return;
  }
}

/** Strict immutable parser for serialized VarietyReport evidence. */
export function rehydrateVarietyReportV1(value: unknown): VarietyReportV1 {
  const root = object(safeReportClone(value, "VarietyReport"), "VarietyReport");
  exactKeys(root, ["schemaVersion", "policy", "renderPlan", "historicalCorpus", "applicability", "decision", "evaluatedScenes", "findings", "contentHash"], "VarietyReport");
  if (root.schemaVersion !== "variety-report.v1") return invalid("VarietyReport schemaVersion is invalid.");
  const rawPolicy = object(root.policy, "VarietyReport policy");
  exactKeys(rawPolicy, ["policySchemaVersion", "policyVersion", "policyHash", "thresholds"], "VarietyReport policy");
  if (rawPolicy.policySchemaVersion !== "variety-policy.v1") return invalid("VarietyReport policy schemaVersion is invalid.");
  const policy = freeze({ policySchemaVersion: "variety-policy.v1" as const, policyVersion: text(rawPolicy.policyVersion, "VarietyReport policyVersion"), policyHash: sha256(rawPolicy.policyHash, "VarietyReport policyHash"), thresholds: normalizeThresholds(rawPolicy.thresholds) });
  const rawPlan = object(root.renderPlan, "VarietyReport renderPlan");
  exactKeys(rawPlan, ["renderPlanId", "contentHash", "workspaceId", "channelProfileId", "productionRunId"], "VarietyReport renderPlan");
  const renderPlan = freeze({ renderPlanId: text(rawPlan.renderPlanId, "VarietyReport renderPlanId"), contentHash: sha256(rawPlan.contentHash, "VarietyReport RenderPlan hash"), workspaceId: text(rawPlan.workspaceId, "VarietyReport workspaceId"), channelProfileId: text(rawPlan.channelProfileId, "VarietyReport channelProfileId"), productionRunId: text(rawPlan.productionRunId, "VarietyReport productionRunId") });
  if (!Array.isArray(root.historicalCorpus) || root.historicalCorpus.length > MAX_HISTORICAL_PLANS || Object.keys(root.historicalCorpus).length !== root.historicalCorpus.length) return invalid("VarietyReport historicalCorpus is invalid.");
  const historicalCorpus = root.historicalCorpus.map((item, index) => { const raw = object(item, `VarietyReport historicalCorpus[${index}]`); exactKeys(raw, ["renderPlanId", "contentHash", "frozenAt"], `VarietyReport historicalCorpus[${index}]`); return freeze({ renderPlanId: text(raw.renderPlanId, "VarietyReport historical renderPlanId"), contentHash: sha256(raw.contentHash, "VarietyReport historical hash"), frozenAt: instant(raw.frozenAt, "VarietyReport historical frozenAt") }); });
  if (new Set(historicalCorpus.map((item) => item.renderPlanId)).size !== historicalCorpus.length) return invalid("VarietyReport historicalCorpus contains duplicates.");
  for (let index = 1; index < historicalCorpus.length; index += 1) if (historicalCorpus[index - 1]!.frozenAt < historicalCorpus[index]!.frozenAt || (historicalCorpus[index - 1]!.frozenAt === historicalCorpus[index]!.frozenAt && compareCanonicalText(historicalCorpus[index - 1]!.renderPlanId, historicalCorpus[index]!.renderPlanId) > 0)) return invalid("VarietyReport historicalCorpus is not canonically ordered.");
  if (!Array.isArray(root.evaluatedScenes) || Object.keys(root.evaluatedScenes).length !== root.evaluatedScenes.length) return invalid("VarietyReport evaluatedScenes is invalid.");
  const evaluatedScenes: VarietySceneEvidenceV1[] = root.evaluatedScenes.map((item, index) => { const raw = object(item, `VarietyReport evaluatedScenes[${index}]`); exactKeys(raw, ["sceneId", "scenePosition", "outcome", "assetSha256", "visualFamilySha256", "derivativeParent"], `VarietyReport evaluatedScenes[${index}]`); const outcome: VarietySceneEvidenceV1["outcome"] = raw.outcome === "ASSET" || raw.outcome === "TEMPLATE_ONLY" ? raw.outcome : invalid("VarietyReport scene outcome is invalid."); const assetSha256 = raw.assetSha256 === null ? null : sha256(raw.assetSha256, "VarietyReport assetSha256"); const visualFamilySha256 = raw.visualFamilySha256 === null ? null : sha256(raw.visualFamilySha256, "VarietyReport visualFamilySha256"); const derivativeParent = normalizeDerivativeParent(raw.derivativeParent, "VarietyReport derivativeParent"); if (outcome === "TEMPLATE_ONLY" && (assetSha256 !== null || visualFamilySha256 !== null || derivativeParent !== null)) return invalid("VarietyReport TEMPLATE_ONLY scene evidence is incoherent."); if (outcome === "ASSET" && (assetSha256 === null || visualFamilySha256 === null || (derivativeParent === null ? visualFamilySha256 !== assetSha256 : visualFamilySha256 !== derivativeParent.parentAssetSha256))) return invalid("VarietyReport ASSET scene evidence is incoherent."); return freeze({ sceneId: text(raw.sceneId, "VarietyReport sceneId"), scenePosition: positive(raw.scenePosition, "VarietyReport scenePosition"), outcome, assetSha256, visualFamilySha256, derivativeParent }); });
  for (let index = 1; index < evaluatedScenes.length; index += 1) if (evaluatedScenes[index - 1]!.scenePosition >= evaluatedScenes[index]!.scenePosition) return invalid("VarietyReport evaluatedScenes is not canonically ordered.");
  if (!Array.isArray(root.findings) || Object.keys(root.findings).length !== root.findings.length) return invalid("VarietyReport findings is invalid.");
  const corpusIds = new Set(historicalCorpus.map((item) => item.renderPlanId));
  const sceneByPosition = new Map(evaluatedScenes.map((scene) => [scene.scenePosition, scene]));
  if (new Set(evaluatedScenes.map((scene) => scene.sceneId)).size !== evaluatedScenes.length) return invalid("VarietyReport scene ids must be unique.");
  const findings = root.findings.map((item, index) => { const raw = object(item, `VarietyReport findings[${index}]`); exactKeys(raw, ["severity", "reasonCode", "sceneId", "scenePosition", "relatedSceneId", "relatedScenePosition", "distanceScenes", "occurrenceCount", "assetSha256", "visualFamilySha256", "derivativeParent", "historicalRenderPlanIds"], `VarietyReport findings[${index}]`); if (!varietyFindingSeverities.includes(raw.severity as VarietyFindingSeverity) || !varietyReasonCodes.includes(raw.reasonCode as VarietyReasonCode) || !Array.isArray(raw.historicalRenderPlanIds) || raw.historicalRenderPlanIds.length > MAX_HISTORICAL_PLANS) return invalid("VarietyReport finding is invalid."); const ids = raw.historicalRenderPlanIds.map((id) => text(id, "VarietyReport historicalRenderPlanId")); if (new Set(ids).size !== ids.length || ids.some((id, i) => i > 0 && compareCanonicalText(ids[i - 1]!, id) > 0) || ids.some((id) => !corpusIds.has(id))) return invalid("VarietyReport finding history is invalid."); const scenePosition = positive(raw.scenePosition, "VarietyReport finding scenePosition"); const sceneId = text(raw.sceneId, "VarietyReport finding sceneId"); const source = sceneByPosition.get(scenePosition); if (source?.sceneId !== sceneId) return invalid("VarietyReport finding scene reference is invalid."); const relatedScenePosition = raw.relatedScenePosition === null ? null : positive(raw.relatedScenePosition, "VarietyReport relatedScenePosition"); const relatedSceneId = raw.relatedSceneId === null ? null : text(raw.relatedSceneId, "VarietyReport relatedSceneId"); const related = relatedScenePosition === null ? undefined : sceneByPosition.get(relatedScenePosition); if ((relatedSceneId === null) !== (relatedScenePosition === null) || (relatedScenePosition !== null && related?.sceneId !== relatedSceneId)) return invalid("VarietyReport related scene reference is invalid."); const candidate = finding({ severity: raw.severity as VarietyFindingSeverity, reasonCode: raw.reasonCode as VarietyReasonCode, sceneId, scenePosition, relatedSceneId, relatedScenePosition, distanceScenes: raw.distanceScenes === null ? null : positive(raw.distanceScenes, "VarietyReport distanceScenes"), occurrenceCount: raw.occurrenceCount === null ? null : positive(raw.occurrenceCount, "VarietyReport occurrenceCount"), assetSha256: raw.assetSha256 === null ? null : sha256(raw.assetSha256, "VarietyReport finding assetSha256"), visualFamilySha256: raw.visualFamilySha256 === null ? null : sha256(raw.visualFamilySha256, "VarietyReport finding visualFamilySha256"), derivativeParent: normalizeDerivativeParent(raw.derivativeParent, "VarietyReport finding derivativeParent"), historicalRenderPlanIds: ids }); assertFindingContract(candidate, source, related, policy.thresholds); return candidate; });
  if (canonical(sortedFindings(findings) as unknown as CanonicalValue) !== canonical(findings as unknown as CanonicalValue)) return invalid("VarietyReport findings are not canonically ordered.");
  const computedDecision: VarietyReportDecision = findings.some((item) => item.severity === "BLOCK") ? "BLOCK" : findings.some((item) => item.severity === "PENALTY") ? "PENALTY" : "PASS";
  const applicability: VarietyReportV1["applicability"] = root.applicability === "APPLICABLE" || root.applicability === "NOT_APPLICABLE" ? root.applicability : invalid("VarietyReport applicability is invalid.");
  if (root.decision !== computedDecision || (applicability === "NOT_APPLICABLE") !== evaluatedScenes.every((item) => item.outcome === "TEMPLATE_ONLY")) return invalid("VarietyReport decision or applicability is incoherent.");
  const withoutHash = { schemaVersion: "variety-report.v1" as const, policy, renderPlan, historicalCorpus: freeze(historicalCorpus), applicability, decision: computedDecision, evaluatedScenes: freeze(evaluatedScenes), findings: freeze(findings) };
  const contentHash = sha256(root.contentHash, "VarietyReport contentHash");
  if (hash(reportContent(withoutHash)) !== contentHash) return invalid("VarietyReport contentHash is invalid.");
  return freeze({ ...withoutHash, contentHash });
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): ReadonlyMap<string, readonly T[]> {
  const grouped = new Map<string, T[]>();
  for (const item of items) {
    const identity = key(item);
    const current = grouped.get(identity);
    if (current === undefined) grouped.set(identity, [item]);
    else current.push(item);
  }
  return grouped;
}
