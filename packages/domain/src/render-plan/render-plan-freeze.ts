import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { verifyVarietyReviewV1, type VarietyEditorialReviewV1 } from "../variety/variety-editorial-admission.js";

import {
  createAssetUsageLedgerEntryV1,
  type AssetUsageLedgerEntryV1,
} from "../asset/asset-usage-ledger.js";
import { rehydrateAssetDerivativeV1, type AssetDerivativeV1 } from "../asset/asset-derivative.js";
import type { SceneAssetSelectionV1 } from "../asset/scene-asset-selection.js";
import { DomainError } from "../errors.js";
import { rehydrateRightsDecisionV1, type RightsDecisionV1 } from "../rights/rights-policy.js";
import {
  createRenderPlanV1,
  type CreateRenderPlanV1Input,
  type RenderPlanV1,
} from "./render-plan.js";
import {
  assertVarietyReportMatchesRenderPlanV1,
  rehydrateVarietyReportV1,
  type VarietyComparableRenderPlanV1,
  type VarietyReportV1,
} from "../variety/variety-policy.js";

/** Complete S7-005 derivative proof retained in the immutable freeze. */
export type RenderPlanFreezeDerivativeV1 = AssetDerivativeV1;

export interface RenderPlanFreezeAssetV1 {
  readonly sceneId: string;
  readonly usageSlot: string;
  readonly assetId: string;
  readonly assetVersionId: string;
  readonly assetSha256: string;
  readonly rightsDecision: RightsDecisionV1;
  readonly derivative: RenderPlanFreezeDerivativeV1 | null;
}

export interface CreateRenderPlanFreezeV1Input {
  readonly varietyReview?: VarietyEditorialReviewV1;
  readonly sourceRenderPlan: RenderPlanV1;
  readonly varietyReport: VarietyReportV1;
  readonly sceneSelections: readonly SceneAssetSelectionV1[];
  readonly historicalRenderPlans: readonly VarietyComparableRenderPlanV1[];
  readonly assets: readonly RenderPlanFreezeAssetV1[];
  readonly storyId: string;
  readonly frozenAt: string;
}

export interface RenderPlanFreezeV1 {
  readonly varietyReview?: VarietyEditorialReviewV1;
  readonly schemaVersion: "render-plan-freeze.v1";
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly storyId: string;
  readonly renderPlanId: string;
  readonly productionRunId: string;
  readonly renderPlanVersionNumber: number;
  readonly sourceRenderPlanContentHash: string;
  readonly frozenRenderPlanContentHash: string;
  readonly varietyReportContentHash: string;
  readonly freezeIdentity: string;
  readonly freezeContentHash: string;
  readonly frozenAt: string;
  readonly sourceRenderPlan: RenderPlanV1;
  readonly frozenRenderPlan: RenderPlanV1;
  readonly varietyReport: VarietyReportV1;
  readonly sceneSelections: readonly SceneAssetSelectionV1[];
  /** Canonical, bounded evidence actually considered by the Variety report; never raw caller history. */
  readonly historicalCorpus: VarietyReportV1["historicalCorpus"];
  readonly assets: readonly RenderPlanFreezeAssetV1[];
  readonly expectedUsageLedgerEntries: readonly AssetUsageLedgerEntryV1[];
}

type CanonicalValue = null | boolean | number | string | readonly CanonicalValue[] | { readonly [key: string]: CanonicalValue };

/**
 * JSONB's text rendering can add one whitespace byte after every canonical
 * object/array separator. Its UTF-8 text is therefore bounded by twice the
 * canonical JSON size; half the SQL 1 MiB check is a content-independent
 * proof that every Domain-accepted durable serialization fits PostgreSQL.
 */
export const renderPlanFreezeMaxSnapshotBytesV1 = 524_288;

/** Bound expanded reviewed evidence independently of its unchanged durable cap. */
export const renderPlanFreezeMaxReviewedEvidenceBytesV1 = 4_194_304;

const snapshotHeaderKeys = [
  "schemaVersion", "workspaceId", "channelProfileId", "storyId", "renderPlanId", "productionRunId",
  "renderPlanVersionNumber", "sourceRenderPlanContentHash", "frozenRenderPlanContentHash",
  "varietyReportContentHash", "freezeIdentity", "freezeContentHash", "frozenAt",
] as const;

/** Only new ADR-032 reviewed freezes use this lossless durable representation. */
export type ReviewedRenderPlanFreezeSnapshotV1 = Readonly<Pick<RenderPlanFreezeV1, typeof snapshotHeaderKeys[number]> & {
  evidenceEncoding: "deflate-raw-json.v1";
  evidenceBytes: number;
  evidenceHash: string;
  evidence: string;
}>;
export type RenderPlanFreezeSnapshotV1 = RenderPlanFreezeV1 | ReviewedRenderPlanFreezeSnapshotV1;

function durableSnapshot(snapshot: RenderPlanFreezeV1): RenderPlanFreezeSnapshotV1 {
  // Existing snapshots retain their exact historical representation and byte bound.
  if (snapshot.varietyReview === undefined) return snapshot;
  const evidence = Buffer.from(canonical(JSON.parse(JSON.stringify(snapshot)) as CanonicalValue), "utf8");
  if (evidence.length > renderPlanFreezeMaxReviewedEvidenceBytesV1) return invalid("Reviewed freeze expanded evidence exceeds its 4194304-byte bound.");
  const header = Object.fromEntries(snapshotHeaderKeys.map(key => [key, snapshot[key]])) as Pick<RenderPlanFreezeV1, typeof snapshotHeaderKeys[number]>;
  return freeze({ ...header, evidenceEncoding: "deflate-raw-json.v1", evidenceBytes: evidence.length,
    evidenceHash: createHash("sha256").update(evidence).digest("hex"), evidence: deflateRawSync(evidence).toString("base64") });
}

/** Validate first, then encode the exact complete proof for JSONB persistence. */
export function serializeRenderPlanFreezeV1(snapshot: RenderPlanFreezeV1): RenderPlanFreezeSnapshotV1 {
  return durableSnapshot(rehydrateRenderPlanFreezeV1(snapshot));
}

function expandReviewedSnapshot(value: Record<string, unknown>): Record<string, unknown> {
  exactKeys(value, [...snapshotHeaderKeys, "evidenceEncoding", "evidenceBytes", "evidenceHash", "evidence"], "Reviewed freeze durable snapshot");
  if (value.evidenceEncoding !== "deflate-raw-json.v1" ||
      !Number.isSafeInteger(value.evidenceBytes) || (value.evidenceBytes as number) < 1 || (value.evidenceBytes as number) > renderPlanFreezeMaxReviewedEvidenceBytesV1) return invalid("Reviewed freeze evidence encoding or expanded byte bound is invalid.");
  if (Buffer.byteLength(canonical(value as unknown as CanonicalValue), "utf8") > renderPlanFreezeMaxSnapshotBytesV1) return invalid("Reviewed freeze durable snapshot exceeds the 524288-byte bound.");
  sha256(value.evidenceHash, "Reviewed freeze evidenceHash");
  if (typeof value.evidence !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value.evidence) || value.evidence.length === 0) return invalid("Reviewed freeze evidence must be canonical base64.");
  let bytes: Buffer;
  try {
    const compressed = Buffer.from(value.evidence, "base64");
    if (compressed.toString("base64") !== value.evidence) return invalid("Reviewed freeze base64 padding bits are not canonical.");
    // Node returns its engine with info:true; @types/node only declares the Buffer overload.
    const result = inflateRawSync(compressed, { maxOutputLength: value.evidenceBytes as number, info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    if (result.engine.bytesWritten !== compressed.length) return invalid("Reviewed freeze evidence contains trailing compressed data.");
    bytes = result.buffer;
  } catch {
    return invalid("Reviewed freeze compressed evidence is invalid or exceeds its expansion bound.");
  }
  if (bytes.length !== value.evidenceBytes || createHash("sha256").update(bytes).digest("hex") !== value.evidenceHash) return invalid("Reviewed freeze expanded evidence hash or size is invalid.");
  let expanded: Record<string, unknown>;
  try { expanded = plainRecord(JSON.parse(bytes.toString("utf8")), "Reviewed freeze expanded evidence"); }
  catch { return invalid("Reviewed freeze expanded evidence must be canonical JSON."); }
  if (canonical(expanded as unknown as CanonicalValue) !== bytes.toString("utf8") ||
      !Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes) || !Object.hasOwn(expanded, "varietyReview")) return invalid("Reviewed freeze evidence must retain canonical complete review proof.");
  for (const key of snapshotHeaderKeys) if (value[key] !== expanded[key]) return invalid("Reviewed freeze durable header diverges from its complete proof.");
  return expanded;
}


function invalid(message: string): never {
  throw new DomainError("RENDER_PLAN_FREEZE_INVALID", message);
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim() || value.length > 256) {
    return invalid(`${field} must be canonical bounded text.`);
  }
  return value;
}

function sha256(value: unknown, field: string): string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value)
    ? value
    : invalid(`${field} must be a lowercase SHA-256.`);
}

function instant(value: unknown, field: string): string {
  if (typeof value !== "string") return invalid(`${field} must be canonical UTC.`);
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value
    ? invalid(`${field} must be canonical UTC.`)
    : value;
}

function canonical(value: CanonicalValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : invalid("Freeze canonical values must be finite.");
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => compareCanonicalText(a, b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}

function compareCanonicalText(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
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

function plainRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return invalid(`${field} must be a plain object.`);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("get" in descriptor || "set" in descriptor) return invalid(`${field} must not contain accessors.`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], field: string): void {
  const actual = Object.keys(value).sort(compareCanonicalText);
  const expected = [...keys].sort(compareCanonicalText);
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) invalid(`${field} contains unknown or missing properties.`);
}

function normalisedSelections(source: RenderPlanV1, selections: readonly SceneAssetSelectionV1[]): readonly SceneAssetSelectionV1[] {
  if (!Array.isArray(selections) || selections.length !== source.scenes.length || Object.keys(selections).length !== selections.length) return invalid("Freeze requires one non-sparse SceneAssetSelection per source scene.");
  const byScene = new Map<string, SceneAssetSelectionV1>();
  for (const raw of selections) {
    const selection = plainRecord(raw, "Freeze SceneAssetSelection");
    exactKeys(selection, ["sceneId", "outcome", "reasonCode", "asset"], "Freeze SceneAssetSelection");
    const sceneId = text(selection.sceneId, "Freeze SceneAssetSelection sceneId");
    if (byScene.has(sceneId)) invalid("Freeze SceneAssetSelections must be unique.");
    if (selection.outcome === "TEMPLATE_ONLY") {
      if (selection.reasonCode !== "NO_ELIGIBLE_ASSET" || selection.asset !== null) return invalid("TEMPLATE_ONLY selection is invalid.");
      byScene.set(sceneId, freeze({ sceneId, outcome: "TEMPLATE_ONLY", reasonCode: "NO_ELIGIBLE_ASSET", asset: null }));
      continue;
    }
    if (selection.outcome !== "ASSET" || selection.reasonCode !== null) return invalid("ASSET selection is invalid.");
    const asset = plainRecord(selection.asset, "Freeze SceneAssetSelection asset");
    exactKeys(asset, ["assetId", "assetVersionId", "assetSha256", "rightsDecisionId", "rightsDecisionHash", "derivativeParent"], "Freeze SceneAssetSelection asset");
    let derivativeParent: SceneAssetSelectionV1["asset"] extends infer T ? T : never = null;
    if (asset.derivativeParent !== null) {
      const parent = plainRecord(asset.derivativeParent, "Freeze SceneAssetSelection derivativeParent");
      exactKeys(parent, ["parentAssetId", "parentAssetVersionId", "parentAssetSha256"], "Freeze SceneAssetSelection derivativeParent");
      derivativeParent = freeze({ parentAssetId: text(parent.parentAssetId, "Derivative parentAssetId"), parentAssetVersionId: text(parent.parentAssetVersionId, "Derivative parentAssetVersionId"), parentAssetSha256: sha256(parent.parentAssetSha256, "Derivative parentAssetSha256") }) as never;
    }
    byScene.set(sceneId, freeze({ sceneId, outcome: "ASSET", reasonCode: null, asset: freeze({ assetId: text(asset.assetId, "Freeze assetId"), assetVersionId: text(asset.assetVersionId, "Freeze assetVersionId"), assetSha256: sha256(asset.assetSha256, "Freeze assetSha256"), rightsDecisionId: text(asset.rightsDecisionId, "Freeze rightsDecisionId"), rightsDecisionHash: sha256(asset.rightsDecisionHash, "Freeze rightsDecisionHash"), derivativeParent }) }));
  }
  return freeze(source.scenes.map((scene) => {
    const selection = byScene.get(scene.sceneId);
    if (selection === undefined) return invalid("Freeze SceneAssetSelections must cover every source scene.");
    return selection;
  }));
}

function planInput(plan: RenderPlanV1): CreateRenderPlanV1Input {
  return {
    renderPlanId: plan.renderPlanId,
    workspaceId: plan.workspaceId,
    channelProfileId: plan.channelProfileId,
    productionRunId: plan.productionRunId,
    versionNumber: plan.versionNumber,
    status: plan.status,
    scriptVersionId: plan.scriptVersionId,
    scriptContentHash: plan.scriptContentHash,
    audioMaster: plan.audioMaster,
    narrativeTiming: plan.narrativeTiming,
    templateVersion: plan.templateVersion,
    varietyPolicy: plan.varietyPolicy,
    scenes: plan.scenes,
    createdAt: plan.createdAt,
    validatedAt: plan.validatedAt,
    frozenAt: plan.frozenAt,
    supersededAt: plan.supersededAt,
  };
}

function normalizedSource(plan: RenderPlanV1): RenderPlanV1 {
  const normalized = createRenderPlanV1(planInput(plan));
  if (normalized.contentHash !== plan.contentHash) return invalid("Source RenderPlan contentHash is invalid.");
  if (normalized.status !== "VALIDATED") return invalid("Only a VALIDATED RenderPlan may transition to FROZEN.");
  return normalized;
}

function normalizedDerivative(value: RenderPlanFreezeDerivativeV1 | null): RenderPlanFreezeDerivativeV1 | null {
  return value === null ? null : rehydrateAssetDerivativeV1(value);
}

function canonicalAssets(assets: readonly RenderPlanFreezeAssetV1[]): readonly RenderPlanFreezeAssetV1[] {
  if (!Array.isArray(assets)) return invalid("Freeze assets must be an array.");
  if (Object.keys(assets).length !== assets.length) return invalid("Freeze assets must not be sparse.");
  const normalized = assets.map((raw) => {
    const asset = plainRecord(raw, "Freeze asset");
    exactKeys(asset, ["sceneId", "usageSlot", "assetId", "assetVersionId", "assetSha256", "rightsDecision", "derivative"], "Freeze asset");
    return freeze({
    sceneId: text(asset.sceneId, "Freeze asset sceneId"),
    usageSlot: text(asset.usageSlot, "Freeze asset usageSlot"),
    assetId: text(asset.assetId, "Freeze asset assetId"),
    assetVersionId: text(asset.assetVersionId, "Freeze asset assetVersionId"),
    assetSha256: sha256(asset.assetSha256, "Freeze asset assetSha256"),
    rightsDecision: rehydrateRightsDecisionV1(asset.rightsDecision),
    derivative: normalizedDerivative(asset.derivative as RenderPlanFreezeDerivativeV1 | null),
    });
  });
  normalized.sort((left, right) => compareCanonicalText(left.sceneId, right.sceneId) || compareCanonicalText(left.usageSlot, right.usageSlot));
  if (new Set(normalized.map((item) => `${item.sceneId}\u0000${item.usageSlot}`)).size !== normalized.length) {
    return invalid("Freeze assets must uniquely identify a scene and usageSlot.");
  }
  return freeze(normalized);
}

function verifyAssets(
  source: RenderPlanV1,
  selections: readonly SceneAssetSelectionV1[],
  assets: readonly RenderPlanFreezeAssetV1[],
  storyId: string,
  frozen: RenderPlanV1,
  frozenAt: string,
): readonly AssetUsageLedgerEntryV1[] {
  if (!Array.isArray(selections) || selections.length !== source.scenes.length) {
    return invalid("Freeze requires exactly one SceneAssetSelection per source scene.");
  }
  const selectionByScene = new Map(selections.map((selection) => [selection.sceneId, selection]));
  const assetsByIdentity = new Map(assets.map((asset) => [`${asset.sceneId}\u0000${asset.usageSlot}`, asset]));
  const ledgers: AssetUsageLedgerEntryV1[] = [];
  for (const scene of source.scenes) {
    const selection = selectionByScene.get(scene.sceneId);
    if (selection === undefined) return invalid("Freeze SceneAssetSelections must cover every source scene.");
    if (selection.outcome === "TEMPLATE_ONLY") {
      if (scene.assets.length !== 0 || assets.some((asset) => asset.sceneId === scene.sceneId)) return invalid("TEMPLATE_ONLY scenes must have neither assets nor Ledger evidence.");
      continue;
    }
    const selected = selection.asset;
    if (selected === null || scene.assets.length === 0) return invalid("Every real scene requires a selected asset and complete freeze evidence.");
    let selectedMatched = false;
    for (const planAsset of scene.assets) {
      const asset = assetsByIdentity.get(`${scene.sceneId}\u0000${planAsset.usageSlot}`);
      if (asset === undefined || planAsset.assetVersionId !== asset.assetVersionId || planAsset.assetSha256 !== asset.assetSha256 || planAsset.rightsDecisionId !== asset.rightsDecision.decisionId || planAsset.rightsDecisionHash !== asset.rightsDecision.decisionHash) return invalid("Freeze asset evidence must exactly match every RenderPlan asset and RightsDecision.");
      if (asset.derivative !== null && (
        asset.derivative.workspaceId !== source.workspaceId ||
        asset.derivative.derivativeAsset.id !== asset.assetId ||
        asset.derivative.derivativeAsset.metadata.sha256 !== asset.assetSha256
      )) return invalid("Freeze derivative proof must match the asset, Workspace, and RightsDecision.");
      if (selected.assetVersionId === asset.assetVersionId && selected.assetSha256 === asset.assetSha256 && selected.rightsDecisionId === asset.rightsDecision.decisionId && selected.rightsDecisionHash === asset.rightsDecision.decisionHash) {
        selectedMatched = true;
        const selectedParent = selected.derivativeParent;
        if ((selectedParent === null) !== (asset.derivative === null) || (selectedParent !== null && (selectedParent.parentAssetId !== asset.derivative!.parentAssetId || selectedParent.parentAssetVersionId !== asset.derivative!.parentAssetVersionId || selectedParent.parentAssetSha256 !== asset.derivative!.parentAssetSha256))) return invalid("Freeze derivative evidence must preserve the exact SceneAssetSelection parentage.");
      }
      const ledger = createAssetUsageLedgerEntryV1({
      workspaceId: source.workspaceId,
      channelProfileId: source.channelProfileId,
      usageKind: "RENDER_PLAN",
      assetId: asset.assetId,
      assetVersionId: asset.assetVersionId,
      assetSha256: asset.assetSha256,
      derivative: asset.derivative === null ? null : {
        derivativeId: asset.derivative.derivativeId,
        derivativeIdentity: asset.derivative.derivativeIdentity,
        derivativeContentHash: asset.derivative.contentHash,
      },
      context: {
        storyId,
        sceneId: scene.sceneId,
        usageSlot: asset.usageSlot,
        renderPlanId: frozen.renderPlanId,
        renderPlanVersion: String(frozen.versionNumber),
        renderPlanHash: frozen.contentHash,
        productionRunId: frozen.productionRunId,
        publicationId: null,
        publicationVersion: null,
        publicationHash: null,
      },
      rightsDecision: asset.rightsDecision,
      occurredAt: frozenAt,
      });
      ledgers.push(ledger);
    }
    if (!selectedMatched) return invalid("SceneAssetSelection must match one RenderPlan asset proof.");
  }
  if (assetsByIdentity.size !== source.scenes.reduce((total, scene) => total + scene.assets.length, 0)) {
    return invalid("Freeze assets must not contain evidence for unknown or TEMPLATE_ONLY scenes.");
  }
  return freeze(ledgers.sort((left, right) => compareCanonicalText(left.usageIdentity, right.usageIdentity)));
}

export function transitionRenderPlanToFrozenV1(input: Readonly<{ sourceRenderPlan: RenderPlanV1; frozenAt: string }>): RenderPlanV1 {
  const source = normalizedSource(input.sourceRenderPlan);
  const frozenAt = instant(input.frozenAt, "frozenAt");
  if (frozenAt < source.validatedAt!) return invalid("frozenAt must be at or after validatedAt.");
  return createRenderPlanV1({ ...planInput(source), status: "FROZEN", frozenAt });
}

function buildFreeze(input: CreateRenderPlanFreezeV1Input, persistedHistoricalCorpus?: VarietyReportV1["historicalCorpus"]): RenderPlanFreezeV1 {
  const source = normalizedSource(input.sourceRenderPlan);
  const frozenAt = instant(input.frozenAt, "frozenAt");
  const storyId = text(input.storyId, "storyId");
  const frozen = transitionRenderPlanToFrozenV1({ sourceRenderPlan: source, frozenAt });
  const sceneSelections = normalisedSelections(source, input.sceneSelections);
  const historicalRenderPlans = structuredClone(input.historicalRenderPlans);
  const varietyReport = rehydrateVarietyReportV1(input.varietyReport);
  assertVarietyReportMatchesRenderPlanV1({
    report: varietyReport,
    renderPlan: source,
    sceneSelections,
    historicalRenderPlans,
    ...(persistedHistoricalCorpus === undefined ? {} : { persistedHistoricalCorpus }),
  });
  const varietyReview=input.varietyReview===undefined?undefined:verifyVarietyReviewV1(input.varietyReview,source,varietyReport,storyId);
  if(varietyReview?.history.some(d=>d.decidedAt>frozenAt)) return invalid("Freeze cannot predate its pedagogical decisions.");
  if (varietyReport.decision === "BLOCK" && varietyReview===undefined) return invalid("A BLOCK VarietyReport prevents RenderPlan freeze.");
  const assets = canonicalAssets(input.assets);
  const ledgers = verifyAssets(source, sceneSelections, assets, storyId, frozen, frozenAt);
  const freezeIdentity = hash({
    schemaVersion: "render-plan-freeze.v1",
    ...(varietyReview===undefined?{}:{varietyReview}),
    workspaceId: source.workspaceId,
    renderPlanId: source.renderPlanId,
    sourceRenderPlanContentHash: source.contentHash,
    varietyReportContentHash: varietyReport.contentHash,
    frozenAt,
    assets: assets.map((asset) => ({ sceneId: asset.sceneId, usageSlot: asset.usageSlot, assetId: asset.assetId, assetVersionId: asset.assetVersionId, assetSha256: asset.assetSha256, rightsDecisionId: asset.rightsDecision.decisionId, rightsDecisionHash: asset.rightsDecision.decisionHash, derivative: asset.derivative })),
  } as unknown as CanonicalValue);
  const withoutContentHash = {
    schemaVersion: "render-plan-freeze.v1" as const,
    ...(varietyReview===undefined?{}:{varietyReview}),
    workspaceId: source.workspaceId,
    channelProfileId: source.channelProfileId,
    storyId,
    renderPlanId: source.renderPlanId,
    productionRunId: source.productionRunId,
    renderPlanVersionNumber: source.versionNumber,
    sourceRenderPlanContentHash: source.contentHash,
    frozenRenderPlanContentHash: frozen.contentHash,
    varietyReportContentHash: varietyReport.contentHash,
    freezeIdentity,
    frozenAt,
    sourceRenderPlan: source,
    frozenRenderPlan: frozen,
    varietyReport,
    sceneSelections,
    historicalCorpus: freeze(structuredClone(varietyReport.historicalCorpus)),
    assets,
    expectedUsageLedgerEntries: ledgers,
  };
  const snapshot = { ...withoutContentHash, freezeContentHash: hash(withoutContentHash as unknown as CanonicalValue) };
  if (Buffer.byteLength(canonical(durableSnapshot(snapshot) as unknown as CanonicalValue), "utf8") > renderPlanFreezeMaxSnapshotBytesV1) {
    return invalid("RenderPlan freeze snapshot exceeds the 524288-byte Domain durable contract.");
  }
  return freeze(snapshot);
}

/** Creates a new durable freeze and always recomputes Variety from raw comparable history. */
export function createRenderPlanFreezeV1(input: CreateRenderPlanFreezeV1Input): RenderPlanFreezeV1 {
  return buildFreeze(input);
}

/** Revalidates an already-persisted snapshot without accepting its shape through the creation API. */
export function rehydrateRenderPlanFreezeV1(snapshot: unknown): RenderPlanFreezeV1 {
  const record = plainRecord(snapshot, "Persisted RenderPlan freeze snapshot");
  const value = Object.hasOwn(record, "evidenceEncoding") ? expandReviewedSnapshot(record) : record;
  exactKeys(value, [
    "schemaVersion", "workspaceId", "channelProfileId", "storyId", "renderPlanId", "productionRunId",
    "renderPlanVersionNumber", "sourceRenderPlanContentHash", "frozenRenderPlanContentHash",
    "varietyReportContentHash", "freezeIdentity", "freezeContentHash", "frozenAt", "sourceRenderPlan",
    "frozenRenderPlan", "varietyReport", "sceneSelections", "historicalCorpus", "assets", "expectedUsageLedgerEntries",
    ...(Object.hasOwn(value,"varietyReview")?["varietyReview"]:[]),
  ], "Persisted RenderPlan freeze snapshot");
  if (value.schemaVersion !== "render-plan-freeze.v1") return invalid("Persisted RenderPlan freeze schemaVersion is invalid.");
  const rehydrated = buildFreeze({
    ...(Object.hasOwn(value,"varietyReview")?{varietyReview:value.varietyReview as VarietyEditorialReviewV1}:{}),
    sourceRenderPlan: value.sourceRenderPlan as RenderPlanV1,
    varietyReport: value.varietyReport as VarietyReportV1,
    sceneSelections: value.sceneSelections as readonly SceneAssetSelectionV1[],
    historicalRenderPlans: [],
    assets: value.assets as readonly RenderPlanFreezeAssetV1[],
    storyId: value.storyId as string,
    frozenAt: value.frozenAt as string,
  }, value.historicalCorpus as VarietyReportV1["historicalCorpus"]);
  const serializedRehydrated = JSON.parse(JSON.stringify(rehydrated)) as CanonicalValue;
  const serializedSnapshot = JSON.parse(JSON.stringify(value)) as CanonicalValue;
  if (canonical(serializedRehydrated) !== canonical(serializedSnapshot)) return invalid("Persisted RenderPlan freeze snapshot is not canonical.");
  return rehydrated;
}
