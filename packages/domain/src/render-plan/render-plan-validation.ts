import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";
import {
  createAssetUsageLedgerEntryV1,
  type AssetUsageLedgerEntryV1,
} from "../asset/asset-usage-ledger.js";
import {
  rehydrateRenderPlanFreezeV1,
  type RenderPlanFreezeV1,
} from "./render-plan-freeze.js";

export const renderPlanValidationVerdicts = Object.freeze(["PASS", "FAIL"] as const);
export const renderPlanValidationFindingSeverities = Object.freeze(["WARNING", "ERROR"] as const);
export const renderPlanValidationFindingCodes = Object.freeze([
  "FREEZE_EVIDENCE_INVALID",
  "FREEZE_STATUS_INVALID",
  "FREEZE_REFERENCE_DIVERGENT",
  "AUDIO_MASTER_INVALID",
  "NARRATIVE_TIMING_INVALID",
  "NARRATIVE_TIMING_GAP",
  "NARRATIVE_TIMING_OVERLAP",
  "SCENE_COVERAGE_INVALID",
  "SCENE_NARRATIVE_UNITS_INVALID",
  "SCRIPT_OR_TEMPLATE_DIVERGENT",
  "RIGHTS_DECISION_INVALID",
  "RIGHTS_DECISION_NOT_ALLOWED",
  "RIGHTS_DECISION_SCOPE_INVALID",
  "RIGHTS_DECISION_EXPIRED",
  "SELECTION_FALLBACK_INVALID",
  "USAGE_SLOT_INVALID",
  "ASSET_DERIVATIVE_INVALID",
  "ASSET_PARENTAGE_DIVERGENT",
  "VARIETY_BLOCK",
  "PERSISTED_USAGE_LEDGER_INVALID",
  "USAGE_LEDGER_MISSING",
  "USAGE_LEDGER_EXTRA",
  "USAGE_LEDGER_DUPLICATE",
  "USAGE_LEDGER_DIVERGENT",
  "VARIETY_PENALTY",
  "VARIETY_PEDAGOGICAL_REVIEW",
] as const);

export type RenderPlanValidationVerdict = (typeof renderPlanValidationVerdicts)[number];
export type RenderPlanValidationFindingSeverity = (typeof renderPlanValidationFindingSeverities)[number];
export type RenderPlanValidationFindingCode = (typeof renderPlanValidationFindingCodes)[number];

export interface RenderPlanValidationFindingV1 {
  readonly code: RenderPlanValidationFindingCode;
  readonly severity: RenderPlanValidationFindingSeverity;
  readonly path: string;
  readonly message: string;
  readonly identity: string | null;
}

export interface RenderPlanValidationReportV1 {
  readonly schemaVersion: "render-plan-validation-report.v1";
  readonly validatorId: "mediapilot.render-plan-validation";
  readonly validatorVersion: "1" | "2";
  readonly validatorHash: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly storyId: string;
  readonly renderPlanId: string;
  readonly productionRunId: string;
  readonly renderPlanVersionNumber: number;
  readonly freezeIdentity: string;
  readonly freezeContentHash: string;
  readonly sourceRenderPlanContentHash: string;
  readonly frozenRenderPlanContentHash: string;
  readonly varietyReportContentHash: string;
  readonly verdict: RenderPlanValidationVerdict;
  readonly findings: readonly RenderPlanValidationFindingV1[];
  readonly summary: Readonly<{ readonly warnings: number; readonly errors: number }>;
  readonly contentHash: string;
}

type CanonicalValue = null | boolean | number | string | readonly CanonicalValue[] | { readonly [key: string]: CanonicalValue };
type RecordValue = Record<string, unknown>;

const reviewedValidatorHash = createHash("sha256").update("mediapilot.render-plan-validation.v2", "utf8").digest("hex");
const validatorHash = createHash("sha256").update("mediapilot.render-plan-validation.v1", "utf8").digest("hex");

function invalid(message: string): never {
  throw new DomainError("RENDER_PLAN_VALIDATION_INVALID", message);
}

function compare(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonical(value: CanonicalValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : invalid("Report canonical values must be finite.");
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([left], [right]) => compare(left, right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}

function hash(value: CanonicalValue): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Rejects getters, symbols, non-plain objects and sparse arrays before any contract reads them. */
function assertSafeJson(value: unknown, field: string): void {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return;
  if (typeof value !== "object") invalid(`${field} must be JSON data.`);
  // Asset is an in-memory Domain object. Its two temporal fields are Date
  // instances until JSONB serialisation. Dates are accepted only as inert,
  // native Date leaves; every other foreign prototype remains forbidden.
  if (Object.getPrototypeOf(value) === Date.prototype) {
    if (Reflect.ownKeys(value).length !== 0) invalid(`${field} must be a native Date leaf.`);
    let time: number;
    try {
      time = Date.prototype.getTime.call(value);
    } catch {
      invalid(`${field} must be a native Date leaf.`);
    }
    if (!Number.isFinite(time)) invalid(`${field} must be a native Date leaf.`);
    return;
  }
  if (Array.isArray(value)) {
    const keys = Reflect.ownKeys(value);
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const lengthDescriptor = descriptors["length"] as PropertyDescriptor | undefined;
    if (lengthDescriptor === undefined || !("value" in lengthDescriptor) || !Number.isSafeInteger(lengthDescriptor.value) || lengthDescriptor.value < 0 || lengthDescriptor.enumerable || lengthDescriptor.configurable) invalid(`${field} has an invalid length descriptor.`);
    const length = lengthDescriptor.value as number;
    if (keys.length !== length + 1) invalid(`${field} must not contain additional or sparse properties.`);
    for (const key of keys) {
      if (key === "length") continue;
      if (typeof key !== "string" || !/^(?:0|[1-9]\d*)$/u.test(key) || Number(key) >= length) invalid(`${field} must not contain symbols or non-canonical indices.`);
      const descriptor = descriptors[key];
      if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) invalid(`${field}.${key} must be a canonical data property.`);
    }
    for (let index = 0; index < length; index += 1) {
      const descriptor = descriptors[String(index)];
      if (descriptor === undefined || !("value" in descriptor)) invalid(`${field}[${index}] must be a canonical data property.`);
      assertSafeJson(descriptor.value, `${field}[${index}]`);
    }
    return;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) invalid(`${field} must be a plain object.`);
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) invalid(`${field} must not contain symbols.`);
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (!("value" in descriptor) || "get" in descriptor || "set" in descriptor) invalid(`${field}.${key} must not be an accessor.`);
    assertSafeJson(descriptor.value, `${field}.${key}`);
  }
}

function object(value: unknown): RecordValue | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : null;
}

function array(value: unknown): readonly unknown[] | null {
  return Array.isArray(value) ? value : null;
}

function string(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function instant(value: unknown): string | null {
  const candidate = string(value);
  if (candidate === null) return null;
  const parsed = new Date(candidate);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString() !== candidate ? null : candidate;
}

function rawEvidence(value: unknown): ReportEvidence {
  const candidate = object(value);
  if (candidate === null) invalid("RenderPlan freeze evidence is not identifiable.");
  const required = [
    "workspaceId", "channelProfileId", "storyId", "renderPlanId", "productionRunId",
    "freezeIdentity", "freezeContentHash", "sourceRenderPlanContentHash",
    "frozenRenderPlanContentHash", "varietyReportContentHash",
  ] as const;
  const values = required.map((key) => string(candidate[key]));
  const version = number(candidate.renderPlanVersionNumber);
  if (values.some((item) => item === null) || version === null) {
    invalid("RenderPlan freeze evidence lacks the identifiers required for a validation report.");
  }
  return {
    workspaceId: values[0]!, channelProfileId: values[1]!, storyId: values[2]!,
    renderPlanId: values[3]!, productionRunId: values[4]!, renderPlanVersionNumber: version,
    freezeIdentity: values[5]!, freezeContentHash: values[6]!,
    sourceRenderPlanContentHash: values[7]!, frozenRenderPlanContentHash: values[8]!,
    varietyReportContentHash: values[9]!,
  };
}

function add(findings: RenderPlanValidationFindingV1[], code: RenderPlanValidationFindingCode, path: string, message: string, identity: string | null = null, severity: RenderPlanValidationFindingSeverity = "ERROR"): void {
  findings.push(finding(code, severity, path, message, identity));
}

function inspectTimeline(plan: RecordValue, path: string, findings: RenderPlanValidationFindingV1[]): void {
  const audio = object(plan.audioMaster);
  const timing = object(plan.narrativeTiming);
  if (audio === null || timing === null || number(audio.durationMs) === null || string(audio.artifactSha256) === null) {
    add(findings, "AUDIO_MASTER_INVALID", `${path}.audioMaster`, "Audio Master evidence is incomplete.");
    return;
  }
  const audioDuration = number(audio.durationMs)!;
  const units = array(timing.units);
  if (units === null || units.length === 0 || timing.durationMs !== audioDuration || timing.generationId !== audio.generationId || timing.artifactId !== audio.artifactId || timing.scriptVersionId !== plan.scriptVersionId) {
    add(findings, "NARRATIVE_TIMING_INVALID", `${path}.narrativeTiming`, "Narrative Timing does not match the ScriptVersion and Audio Master.");
  } else {
    let previousEnd = 0;
    const seen = new Set<string>();
    for (const [index, raw] of units.entries()) {
      const unit = object(raw);
      if (unit === null || number(unit.position) !== index + 1 || string(unit.scriptUnitId) === null || seen.has(string(unit.scriptUnitId)!)) {
        add(findings, "NARRATIVE_TIMING_INVALID", `${path}.narrativeTiming.units[${index}]`, "Narrative Timing units must have unique consecutive positions.");
        continue;
      }
      seen.add(string(unit.scriptUnitId)!);
      const start = number(unit.startMs);
      const end = number(unit.endMs);
      if (start === null || end === null || end <= start) {
        add(findings, "NARRATIVE_TIMING_INVALID", `${path}.narrativeTiming.units[${index}]`, "Narrative Timing unit duration is invalid.", string(unit.scriptUnitId));
        continue;
      }
      if (start > previousEnd) add(findings, "NARRATIVE_TIMING_GAP", `${path}.narrativeTiming.units[${index}]`, "Narrative Timing contains a gap.", string(unit.scriptUnitId));
      if (start < previousEnd) add(findings, "NARRATIVE_TIMING_OVERLAP", `${path}.narrativeTiming.units[${index}]`, "Narrative Timing contains an overlap.", string(unit.scriptUnitId));
      previousEnd = end;
    }
    if (previousEnd !== audioDuration) add(findings, "NARRATIVE_TIMING_INVALID", `${path}.narrativeTiming`, "Narrative Timing must exactly cover the Audio Master duration.");
  }

  const scenes = array(plan.scenes);
  if (scenes === null || scenes.length === 0) {
    add(findings, "SCENE_COVERAGE_INVALID", `${path}.scenes`, "RenderPlan must contain scenes covering the Audio Master.");
    return;
  }
  let previousEnd = 0;
  const timingUnitIds = new Set((array(timing?.units) ?? []).map((raw) => string(object(raw)?.scriptUnitId)).filter((item): item is string => item !== null));
  const covered = new Set<string>();
  for (const [index, raw] of scenes.entries()) {
    const scene = object(raw);
    if (scene === null) { add(findings, "SCENE_COVERAGE_INVALID", `${path}.scenes[${index}]`, "Scene is not identifiable."); continue; }
    const start = number(scene.startMs);
    const end = number(scene.endMs);
    if (number(scene.position) !== index + 1 || start === null || end === null || end <= start || number(scene.durationMs) !== end - start) {
      add(findings, "SCENE_COVERAGE_INVALID", `${path}.scenes[${index}]`, "Scene position or duration is invalid.", string(scene.sceneId));
    } else {
      if (start !== previousEnd) add(findings, "SCENE_COVERAGE_INVALID", `${path}.scenes[${index}]`, "Scenes must be contiguous from zero.", string(scene.sceneId));
      previousEnd = end;
    }
    const narrativeUnitIds = array(scene.narrativeUnitIds);
    if (narrativeUnitIds === null || narrativeUnitIds.length === 0 || narrativeUnitIds.some((item) => string(item) === null || covered.has(string(item)!))) {
      add(findings, "SCENE_NARRATIVE_UNITS_INVALID", `${path}.scenes[${index}].narrativeUnitIds`, "Scene Narrative Units are missing, duplicated, or invalid.", string(scene.sceneId));
    } else for (const unit of narrativeUnitIds) covered.add(string(unit)!);
  }
  if (previousEnd !== audioDuration) add(findings, "SCENE_COVERAGE_INVALID", `${path}.scenes`, "Scenes must exactly cover the Audio Master duration.");
  if (covered.size !== timingUnitIds.size || [...covered].some((unit) => !timingUnitIds.has(unit))) add(findings, "SCENE_NARRATIVE_UNITS_INVALID", `${path}.scenes`, "Scenes must cover each Narrative Unit exactly once.");
}

function inspectFreeze(value: unknown, findings: RenderPlanValidationFindingV1[]): void {
  const freeze = object(value);
  if (freeze === null) return;
  const source = object(freeze.sourceRenderPlan);
  const frozen = object(freeze.frozenRenderPlan);
  if (source === null || frozen === null) {
    add(findings, "FREEZE_EVIDENCE_INVALID", "freeze", "Source and frozen RenderPlan evidence is incomplete.");
    return;
  }
  if (source.status !== "VALIDATED" || frozen.status !== "FROZEN" || instant(freeze.frozenAt) === null || frozen.frozenAt !== freeze.frozenAt) {
    add(findings, "FREEZE_STATUS_INVALID", "freeze", "Freeze requires a VALIDATED source, a FROZEN snapshot, and a canonical frozenAt.");
  }
  if (source.renderPlanId !== freeze.renderPlanId || frozen.renderPlanId !== freeze.renderPlanId || source.workspaceId !== freeze.workspaceId || frozen.workspaceId !== freeze.workspaceId || source.channelProfileId !== freeze.channelProfileId || frozen.channelProfileId !== freeze.channelProfileId || source.productionRunId !== freeze.productionRunId || frozen.productionRunId !== freeze.productionRunId || source.versionNumber !== freeze.renderPlanVersionNumber || frozen.versionNumber !== freeze.renderPlanVersionNumber || source.contentHash !== freeze.sourceRenderPlanContentHash || frozen.contentHash !== freeze.frozenRenderPlanContentHash) {
    add(findings, "FREEZE_REFERENCE_DIVERGENT", "freeze", "Freeze references diverge from the retained RenderPlans.");
  }
  if (source.scriptVersionId !== frozen.scriptVersionId || source.scriptContentHash !== frozen.scriptContentHash || JSON.stringify(source.templateVersion) !== JSON.stringify(frozen.templateVersion) || JSON.stringify(source.varietyPolicy) !== JSON.stringify(frozen.varietyPolicy)) {
    add(findings, "SCRIPT_OR_TEMPLATE_DIVERGENT", "freeze", "ScriptVersion, TemplateVersion, hashes, or policy versions diverge across the freeze.");
  }
  inspectTimeline(source, "freeze.sourceRenderPlan", findings);
  inspectTimeline(frozen, "freeze.frozenRenderPlan", findings);

  const selections = array(freeze.sceneSelections) ?? [];
  const assets = array(freeze.assets) ?? [];
  const scenes = array(source.scenes) ?? [];
  const expectedSlots = new Map<string, RecordValue>();
  for (const sceneRaw of scenes) {
    const scene = object(sceneRaw);
    if (scene === null) continue;
    for (const assetRaw of array(scene.assets) ?? []) {
      const asset = object(assetRaw);
      const key = `${string(scene.sceneId) ?? "?"}:${string(asset?.usageSlot) ?? "?"}`;
      if (expectedSlots.has(key)) add(findings, "USAGE_SLOT_INVALID", "freeze.sourceRenderPlan.scenes", "RenderPlan contains duplicate usageSlots.", key);
      else if (asset !== null) expectedSlots.set(key, asset);
    }
  }
  const actualSlots = new Set<string>();
  for (const [index, assetRaw] of assets.entries()) {
    const asset = object(assetRaw);
    if (asset === null) { add(findings, "USAGE_SLOT_INVALID", `freeze.assets[${index}]`, "Asset proof is not identifiable."); continue; }
    const key = `${string(asset.sceneId) ?? "?"}:${string(asset.usageSlot) ?? "?"}`;
    if (actualSlots.has(key) || !expectedSlots.has(key)) add(findings, "USAGE_SLOT_INVALID", `freeze.assets[${index}]`, "Asset proof has a duplicate or unexpected usageSlot.", key);
    actualSlots.add(key);
    const expected = expectedSlots.get(key);
    if (expected !== undefined && (asset.assetVersionId !== expected.assetVersionId || asset.assetSha256 !== expected.assetSha256 || object(asset.rightsDecision)?.decisionId !== expected.rightsDecisionId || object(asset.rightsDecision)?.decisionHash !== expected.rightsDecisionHash)) add(findings, "USAGE_SLOT_INVALID", `freeze.assets[${index}]`, "Asset proof diverges from the RenderPlan usageSlot.", key);
    const rights = object(asset.rightsDecision);
    const frozenAt = instant(freeze.frozenAt);
    if (rights === null || rights.schemaVersion !== "rights-decision.v1") add(findings, "RIGHTS_DECISION_INVALID", `freeze.assets[${index}].rightsDecision`, "RightsDecision evidence is invalid.", key);
    else {
      if (rights.decision !== "ALLOW") add(findings, "RIGHTS_DECISION_NOT_ALLOWED", `freeze.assets[${index}].rightsDecision`, "Only an ALLOW RightsDecision authorizes a frozen RenderPlan.", string(rights.decisionId));
      if (rights.workspaceId !== freeze.workspaceId || (rights.channelProfileId !== null && rights.channelProfileId !== freeze.channelProfileId) || rights.assetId !== asset.assetId || rights.assetVersionId !== asset.assetVersionId || rights.assetSha256 !== asset.assetSha256 || rights.usePurpose !== "RENDER_PLAN_FREEZE") add(findings, "RIGHTS_DECISION_SCOPE_INVALID", `freeze.assets[${index}].rightsDecision`, "RightsDecision scope does not cover the frozen asset usage.", string(rights.decisionId));
      if (frozenAt !== null && (instant(rights.validFrom) === null || (rights.validFrom as string) > frozenAt || (rights.validUntil !== null && (instant(rights.validUntil) === null || (rights.validUntil as string) < frozenAt)))) add(findings, "RIGHTS_DECISION_EXPIRED", `freeze.assets[${index}].rightsDecision`, "RightsDecision is not valid at frozenAt.", string(rights.decisionId));
    }
    const derivative = object(asset.derivative);
    if (derivative !== null) {
      const derivativeAsset = object(derivative.derivativeAsset);
      if (derivative.schemaVersion !== "asset-derivative.v1" || derivative.workspaceId !== freeze.workspaceId || derivativeAsset?.id !== asset.assetId || derivativeAsset?.workspaceId !== freeze.workspaceId || derivative.parentAssetVersionId === asset.assetVersionId || object(derivative.transformation) === null) add(findings, "ASSET_DERIVATIVE_INVALID", `freeze.assets[${index}].derivative`, "AssetDerivative evidence is incomplete or incoherent.", string(derivative.derivativeId));
    }
  }
  for (const key of expectedSlots.keys()) if (!actualSlots.has(key)) add(findings, "USAGE_SLOT_INVALID", "freeze.assets", "RenderPlan usageSlot has no Asset proof.", key);

  const selectionIds = new Set<string>();
  for (const [index, selectionRaw] of selections.entries()) {
    const selection = object(selectionRaw);
    const sceneId = string(selection?.sceneId);
    const matchingScene = scenes.map(object).find((scene) => scene?.sceneId === sceneId) ?? null;
    if (selection === null || sceneId === null || selectionIds.has(sceneId) || matchingScene === null || ((array(matchingScene.assets) ?? []).length === 0 && selection.outcome !== "TEMPLATE_ONLY") || ((array(matchingScene.assets) ?? []).length > 0 && selection.outcome !== "ASSET")) add(findings, "SELECTION_FALLBACK_INVALID", `freeze.sceneSelections[${index}]`, "ASSET/TEMPLATE_ONLY selection or fallback is contradictory.", sceneId);
    if (sceneId !== null) selectionIds.add(sceneId);
    const selected = object(selection?.asset);
    if (selected !== null && object(selected.derivativeParent) !== null) {
      const proof = assets.map(object).find((asset) => asset?.sceneId === sceneId && asset.assetVersionId === selected.assetVersionId) ?? null;
      const derivative = object(proof?.derivative);
      const parent = object(selected.derivativeParent);
      if (derivative === null || parent === null || derivative.parentAssetId !== parent.parentAssetId || derivative.parentAssetVersionId !== parent.parentAssetVersionId || derivative.parentAssetSha256 !== parent.parentAssetSha256) add(findings, "ASSET_PARENTAGE_DIVERGENT", `freeze.sceneSelections[${index}].asset.derivativeParent`, "Derivative parentage diverges from frozen AssetDerivative proof.", sceneId);
    }
  }
  if (selectionIds.size !== scenes.length) add(findings, "SELECTION_FALLBACK_INVALID", "freeze.sceneSelections", "Every RenderPlan scene requires exactly one selection.");
  const variety = object(freeze.varietyReport);
  const varietyPolicy = object(variety?.policy);
  const sourcePolicy = object(source.varietyPolicy);
  if (variety === null || variety.contentHash !== freeze.varietyReportContentHash || varietyPolicy === null || sourcePolicy === null || varietyPolicy.policyVersion !== sourcePolicy.policyVersion || varietyPolicy.policyHash !== sourcePolicy.policyHash || JSON.stringify(varietyPolicy.thresholds) !== JSON.stringify(sourcePolicy.thresholds)) add(findings, "FREEZE_REFERENCE_DIVERGENT", "freeze.varietyReport", "Variety report does not match frozen policy evidence.");
  else if (variety.decision === "BLOCK" && freeze.varietyReview===undefined) add(findings, "VARIETY_BLOCK", "freeze.varietyReport", "Variety policy blocks the RenderPlan.", string(variety.contentHash));
  else if (variety.decision === "BLOCK") add(findings, "VARIETY_PEDAGOGICAL_REVIEW", "freeze.varietyReview", "Exact pedagogical findings admitted by durable individual OWNER decisions; original motor BLOCK retained.", string(variety.contentHash), "WARNING");
  if (variety!==null && (variety.decision === "PENALTY" || (freeze.varietyReview!==undefined && (array(variety.findings)??[]).some(f=>object(f)?.severity==="PENALTY")))) add(findings, "VARIETY_PENALTY", "varietyReport", "Variety policy accepted the plan with a penalty.", string(variety.contentHash), "WARNING");
}

function finding(code: RenderPlanValidationFindingCode, severity: RenderPlanValidationFindingSeverity, path: string, message: string, identity: string | null): RenderPlanValidationFindingV1 {
  return freeze({ code, severity, path, message, identity });
}

function orderFindings(findings: readonly RenderPlanValidationFindingV1[]): readonly RenderPlanValidationFindingV1[] {
  const rank: Readonly<Record<RenderPlanValidationFindingSeverity, number>> = { ERROR: 0, WARNING: 1 };
  return freeze([...findings].sort((left, right) => rank[left.severity] - rank[right.severity] || compare(left.code, right.code) || compare(left.path, right.path) || compare(left.identity ?? "", right.identity ?? "")));
}

type ReportEvidence = Pick<RenderPlanFreezeV1, "workspaceId" | "channelProfileId" | "storyId" | "renderPlanId" | "productionRunId" | "renderPlanVersionNumber" | "freezeIdentity" | "freezeContentHash" | "sourceRenderPlanContentHash" | "frozenRenderPlanContentHash" | "varietyReportContentHash">;

function report(freezeEvidence: ReportEvidence, inputFindings: readonly RenderPlanValidationFindingV1[], version: "1"|"2"="1"): RenderPlanValidationReportV1 {
  const findings = orderFindings(inputFindings);
  const errors = findings.filter((item) => item.severity === "ERROR").length;
  const warnings = findings.length - errors;
  const withoutHash = {
    schemaVersion: "render-plan-validation-report.v1" as const,
    validatorId: "mediapilot.render-plan-validation" as const,
    validatorVersion: version,
    validatorHash:version==="2"?reviewedValidatorHash:validatorHash,
    workspaceId: freezeEvidence.workspaceId,
    channelProfileId: freezeEvidence.channelProfileId,
    storyId: freezeEvidence.storyId,
    renderPlanId: freezeEvidence.renderPlanId,
    productionRunId: freezeEvidence.productionRunId,
    renderPlanVersionNumber: freezeEvidence.renderPlanVersionNumber,
    freezeIdentity: freezeEvidence.freezeIdentity,
    freezeContentHash: freezeEvidence.freezeContentHash,
    sourceRenderPlanContentHash: freezeEvidence.sourceRenderPlanContentHash,
    frozenRenderPlanContentHash: freezeEvidence.frozenRenderPlanContentHash,
    varietyReportContentHash: freezeEvidence.varietyReportContentHash,
    verdict: errors === 0 ? "PASS" as const : "FAIL" as const,
    findings,
    summary: freeze({ warnings, errors }),
  };
  return freeze({ ...withoutHash, contentHash: hash(withoutHash as unknown as CanonicalValue) });
}

export function validateRenderPlanFreezeV1(input: Readonly<{ freeze: RenderPlanFreezeV1; persistedUsageLedgerEntries: readonly AssetUsageLedgerEntryV1[] }>): RenderPlanValidationReportV1 {
  assertSafeJson(input.freeze, "freeze");
  assertSafeJson(input.persistedUsageLedgerEntries, "persistedUsageLedgerEntries");
  const findings: RenderPlanValidationFindingV1[] = [];
  let freezeEvidence: RenderPlanFreezeV1;
  try {
    freezeEvidence = rehydrateRenderPlanFreezeV1(input.freeze);
  } catch {
    inspectFreeze(input.freeze, findings);
    add(findings, "FREEZE_EVIDENCE_INVALID", "freeze", "Freeze evidence failed immutable S8-006 revalidation.");
    return report(rawEvidence(input.freeze), findings);
  }
  inspectFreeze(freezeEvidence, findings);
  if (!Array.isArray(input.persistedUsageLedgerEntries)) invalid("persistedUsageLedgerEntries must be an array.");
  const persisted = new Map<string, AssetUsageLedgerEntryV1>();
  for (const [index, raw] of input.persistedUsageLedgerEntries.entries()) {
    let entry: AssetUsageLedgerEntryV1;
    try {
      entry = createAssetUsageLedgerEntryV1(raw);
      if (entry.usageIdentity !== raw.usageIdentity || entry.contentHash !== raw.contentHash) throw new Error("hash mismatch");
    } catch {
      findings.push(finding("PERSISTED_USAGE_LEDGER_INVALID", "ERROR", `persistedUsageLedgerEntries[${index}]`, "Persisted Usage Ledger entry is not canonical evidence.", null));
      continue;
    }
    if (persisted.has(entry.usageIdentity)) {
      findings.push(finding("USAGE_LEDGER_DUPLICATE", "ERROR", `persistedUsageLedgerEntries[${index}]`, "Persisted Usage Ledger contains a duplicate usageIdentity.", entry.usageIdentity));
      continue;
    }
    persisted.set(entry.usageIdentity, entry);
  }
  const expected = new Map(freezeEvidence.expectedUsageLedgerEntries.map((entry) => [entry.usageIdentity, entry]));
  for (const [identity, expectedEntry] of expected) {
    const actual = persisted.get(identity);
    if (actual === undefined) findings.push(finding("USAGE_LEDGER_MISSING", "ERROR", "expectedUsageLedgerEntries", "Expected Usage Ledger evidence is missing.", identity));
    else if (actual.contentHash !== expectedEntry.contentHash) findings.push(finding("USAGE_LEDGER_DIVERGENT", "ERROR", "persistedUsageLedgerEntries", "Persisted Usage Ledger evidence diverges from the frozen evidence.", identity));
  }
  for (const identity of persisted.keys()) {
    if (!expected.has(identity)) findings.push(finding("USAGE_LEDGER_EXTRA", "ERROR", "persistedUsageLedgerEntries", "Persisted Usage Ledger contains unexpected evidence.", identity));
  }
  return report(freezeEvidence, findings,freezeEvidence.varietyReview===undefined?"1":"2");
}

export function rehydrateRenderPlanValidationReportV1(value: unknown): RenderPlanValidationReportV1 {
  assertSafeJson(value, "RenderPlan validation report");
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid("RenderPlan validation report must be an object.");
  const expected = ["schemaVersion", "validatorId", "validatorVersion", "validatorHash", "workspaceId", "channelProfileId", "storyId", "renderPlanId", "productionRunId", "renderPlanVersionNumber", "freezeIdentity", "freezeContentHash", "sourceRenderPlanContentHash", "frozenRenderPlanContentHash", "varietyReportContentHash", "verdict", "findings", "summary", "contentHash"];
  const actual = Object.keys(value as RecordValue).sort(compare);
  if (actual.length !== expected.length || actual.some((key, index) => key !== [...expected].sort(compare)[index])) invalid("RenderPlan validation report properties are invalid.");
  const candidate = value as RenderPlanValidationReportV1;
  if (candidate.schemaVersion !== "render-plan-validation-report.v1" || candidate.validatorId !== "mediapilot.render-plan-validation" || !["1","2"].includes(candidate.validatorVersion) || candidate.validatorHash !== (candidate.validatorVersion==="2"?reviewedValidatorHash:validatorHash) || !renderPlanValidationVerdicts.includes(candidate.verdict)) invalid("RenderPlan validation report header is invalid.");
  if (!Array.isArray(candidate.findings)) invalid("RenderPlan validation report findings must be an array.");
  const summary = candidate.summary;
  if (summary === null || typeof summary !== "object" || Array.isArray(summary) || Object.getPrototypeOf(summary) !== Object.prototype) invalid("RenderPlan validation report summary must be a plain object.");
  const summaryKeys = Reflect.ownKeys(summary).sort((left, right) => compare(String(left), String(right)));
  if (summaryKeys.length !== 2 || summaryKeys[0] !== "errors" || summaryKeys[1] !== "warnings") invalid("RenderPlan validation report summary properties are invalid.");
  const summaryDescriptors = Object.getOwnPropertyDescriptors(summary);
  for (const key of ["warnings", "errors"] as const) {
    const descriptor = summaryDescriptors[key];
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable || !Number.isSafeInteger(descriptor.value) || descriptor.value < 0) invalid("RenderPlan validation report summary values are invalid.");
  }
  const findings = candidate.findings.map((item) => {
    if (!renderPlanValidationFindingCodes.includes(item.code) || !renderPlanValidationFindingSeverities.includes(item.severity) || typeof item.path !== "string" || typeof item.message !== "string" || (item.identity !== null && typeof item.identity !== "string")) invalid("RenderPlan validation finding is invalid.");
    return finding(item.code, item.severity, item.path, item.message, item.identity);
  });
  const reconstructed = report(rawEvidence(candidate), findings,candidate.validatorVersion);
  // The report builder only needs the identifiers from the candidate. Compare all canonical bytes to detect any mismatch.
  if (canonical(reconstructed as unknown as CanonicalValue) !== canonical(candidate as unknown as CanonicalValue)) invalid("RenderPlan validation report is not canonical.");
  return reconstructed;
}
