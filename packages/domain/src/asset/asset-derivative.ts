import { createHash } from "node:crypto";

import type { RightsDecisionV1 } from "../rights/rights-policy.js";
import { assertRightsDecisionAllowsUse } from "../rights/rights-policy.js";
import { DomainError } from "../errors.js";
import { createAsset, type Asset, type AssetDimensions } from "./asset.js";

export const assetDerivativeTransformationKinds = Object.freeze([
  "RESIZE",
  "CROP",
] as const);

export type AssetDerivativeTransformationKind =
  (typeof assetDerivativeTransformationKinds)[number];

export interface AssetResizeTransformationV1 {
  readonly kind: "RESIZE";
  readonly width: number;
  readonly height: number;
}

export interface AssetCropTransformationV1 {
  readonly kind: "CROP";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type AssetDerivativeTransformationV1 =
  | AssetResizeTransformationV1
  | AssetCropTransformationV1;

export interface AssetDerivativeV1 {
  readonly schemaVersion: "asset-derivative.v1";
  readonly derivativeId: string;
  readonly derivativeIdentity: string;
  readonly workspaceId: string;
  readonly parentAssetId: string;
  readonly parentAssetVersionId: string;
  readonly parentAssetSha256: string;
  readonly derivativeAsset: Asset;
  readonly transformation: AssetDerivativeTransformationV1;
  readonly parentRightsDecisionRef: Readonly<{
    readonly decisionId: string;
    readonly decisionHash: string;
    readonly policyId: string;
    readonly policyVersion: string;
    readonly policyHash: string;
  }>;
  readonly createdAt: string;
  readonly contentHash: string;
}

export interface CreateAssetDerivativeV1Input {
  readonly derivativeId: string;
  readonly parentAssetVersionId: string;
  readonly parentAsset: Asset;
  readonly derivativeAsset: Asset;
  readonly transformation: AssetDerivativeTransformationV1;
  readonly parentRightsDecision: RightsDecisionV1;
  readonly createdAt: string;
}

type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

const MAX_TEXT_LENGTH = 256;

function compareCanonicalText(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

function invalid(message: string): never {
  throw new DomainError("ASSET_DERIVATIVE_INVALID", message);
}

function notEligible(message: string): never {
  throw new DomainError("ASSET_DERIVATIVE_NOT_ELIGIBLE", message);
}

function text(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > MAX_TEXT_LENGTH
  ) {
    return invalid(`${field} must be canonical bounded text.`);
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

function positiveInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    return invalid(`${field} must be a positive safe integer.`);
  }
  return value as number;
}

function nonNegativeInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    return invalid(`${field} must be a non-negative safe integer.`);
  }
  return value as number;
}

function canonical(value: CanonicalValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value)
    .sort(([left], [right]) => compareCanonicalText(left, right))
    .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
    .join(",")}}`;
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

function visualDimensions(asset: Asset, field: string): AssetDimensions {
  if (asset.assetType === "MUSIC" || asset.assetType === "VIDEO_CLIP" || asset.metadata.dimensions === null) {
    return invalid(`${field} must be a visual Asset with dimensions.`);
  }
  return asset.metadata.dimensions;
}

function normalizeTransformation(
  value: AssetDerivativeTransformationV1,
  parent: Asset,
  derivative: Asset,
): AssetDerivativeTransformationV1 {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return invalid("Asset derivative transformation must be an object.");
  }
  const parentDimensions = visualDimensions(parent, "Asset derivative parent");
  const derivativeDimensions = visualDimensions(
    derivative,
    "Asset derivative output",
  );

  if (value.kind === "RESIZE") {
    const width = positiveInteger(value.width, "Asset derivative resize width");
    const height = positiveInteger(value.height, "Asset derivative resize height");
    if (
      derivativeDimensions.width !== width ||
      derivativeDimensions.height !== height ||
      (width === parentDimensions.width && height === parentDimensions.height)
    ) {
      return invalid("Asset derivative resize dimensions must describe a changed output.");
    }
    return freeze({ kind: "RESIZE" as const, width, height });
  }

  if (value.kind === "CROP") {
    const x = nonNegativeInteger(value.x, "Asset derivative crop x");
    const y = nonNegativeInteger(value.y, "Asset derivative crop y");
    const width = positiveInteger(value.width, "Asset derivative crop width");
    const height = positiveInteger(value.height, "Asset derivative crop height");
    if (
      x + width > parentDimensions.width ||
      y + height > parentDimensions.height ||
      derivativeDimensions.width !== width ||
      derivativeDimensions.height !== height ||
      (x === 0 && y === 0 && width === parentDimensions.width && height === parentDimensions.height)
    ) {
      return invalid("Asset derivative crop must be within and differ from the parent dimensions.");
    }
    return freeze({ kind: "CROP" as const, x, y, width, height });
  }

  return invalid("Asset derivative transformation kind is unsupported.");
}

function derivativeIdentity(
  parentAssetVersionId: string,
  parentAssetSha256: string,
  transformation: AssetDerivativeTransformationV1,
): string {
  return `asset-derivative.v1:${hash({
    parentAssetVersionId,
    parentAssetSha256,
    transformation: transformation as unknown as CanonicalValue,
  })}`;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], field: string): void {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) invalid(`${field} contains unknown or missing properties.`);
}

function record(value: unknown, field: string, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return invalid(`${field} must be a plain object.`);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) if (!("value" in descriptor)) return invalid(`${field} must not contain accessors.`);
  exactKeys(value as Record<string, unknown>, keys, field);
  return value as Record<string, unknown>;
}

function rehydrateDerivativeAsset(value: unknown): Asset {
  const raw = record(value, "Asset derivativeAsset", ["id", "workspaceId", "assetType", "title", "metadata", "provenance", "createdAt"]);
  const provenance = record(raw.provenance, "Asset derivativeAsset provenance", ["source", "sourceUrl", "sourceIdentifier", "occurredAt", "author"]);
  const dateValue = record(provenance.occurredAt, "Asset derivativeAsset provenance occurredAt", ["status", "value"]);
  const serializedInstant = (entry: unknown, field: string): string => {
    if (entry instanceof Date) {
      if (!Number.isFinite(entry.getTime())) return invalid(`${field} must be canonical UTC.`);
      return entry.toISOString();
    }
    return instant(entry, field);
  };
  const occurredAt = dateValue.value === null ? null : new Date(serializedInstant(dateValue.value, "Asset derivativeAsset provenance occurredAt value"));
  const createdAt = new Date(serializedInstant(raw.createdAt, "Asset derivativeAsset createdAt"));
  return createAsset({ ...raw, provenance: { ...provenance, occurredAt: { ...dateValue, value: occurredAt } }, createdAt } as unknown as Asset);
}

/** Strict immutable parser for JSONB-persisted derivative evidence. */
export function rehydrateAssetDerivativeV1(value: unknown): AssetDerivativeV1 {
  const raw = record(value, "Asset derivative", ["schemaVersion", "derivativeId", "derivativeIdentity", "workspaceId", "parentAssetId", "parentAssetVersionId", "parentAssetSha256", "derivativeAsset", "transformation", "parentRightsDecisionRef", "createdAt", "contentHash"]);
  if (raw.schemaVersion !== "asset-derivative.v1") return invalid("Asset derivative schemaVersion is invalid.");
  const derivativeAsset = rehydrateDerivativeAsset(raw.derivativeAsset);
  const transformationRaw = raw.transformation as Record<string, unknown>;
  if (transformationRaw === null || typeof transformationRaw !== "object" || Array.isArray(transformationRaw) || Object.getPrototypeOf(transformationRaw) !== Object.prototype) return invalid("Asset derivative transformation must be a plain object.");
  const transformation = transformationRaw.kind === "RESIZE"
    ? record(transformationRaw, "Asset derivative resize", ["kind", "width", "height"])
    : transformationRaw.kind === "CROP"
      ? record(transformationRaw, "Asset derivative crop", ["kind", "x", "y", "width", "height"])
      : invalid("Asset derivative transformation kind is unsupported.");
  const derivativeDimensions = visualDimensions(derivativeAsset, "Asset derivative output");
  const normalizedTransformation: AssetDerivativeTransformationV1 = transformation.kind === "RESIZE"
    ? freeze({ kind: "RESIZE", width: positiveInteger(transformation.width, "Asset derivative resize width"), height: positiveInteger(transformation.height, "Asset derivative resize height") })
    : freeze({ kind: "CROP", x: nonNegativeInteger(transformation.x, "Asset derivative crop x"), y: nonNegativeInteger(transformation.y, "Asset derivative crop y"), width: positiveInteger(transformation.width, "Asset derivative crop width"), height: positiveInteger(transformation.height, "Asset derivative crop height") });
  if (derivativeDimensions.width !== normalizedTransformation.width || derivativeDimensions.height !== normalizedTransformation.height) return invalid("Asset derivative transformation dimensions must match derivativeAsset.");
  const parentRightsDecisionRef = record(raw.parentRightsDecisionRef, "Asset derivative parentRightsDecisionRef", ["decisionId", "decisionHash", "policyId", "policyVersion", "policyHash"]);
  const normalized: Omit<AssetDerivativeV1, "contentHash"> = {
    schemaVersion: "asset-derivative.v1", derivativeId: text(raw.derivativeId, "Asset derivative id"), derivativeIdentity: text(raw.derivativeIdentity, "Asset derivative identity"), workspaceId: text(raw.workspaceId, "Asset derivative workspaceId"), parentAssetId: text(raw.parentAssetId, "Asset derivative parentAssetId"), parentAssetVersionId: text(raw.parentAssetVersionId, "Asset derivative parentAssetVersionId"), parentAssetSha256: typeof raw.parentAssetSha256 === "string" && /^[0-9a-f]{64}$/u.test(raw.parentAssetSha256) ? raw.parentAssetSha256 : invalid("Asset derivative parentAssetSha256 must be a lowercase SHA-256."), derivativeAsset, transformation: normalizedTransformation, parentRightsDecisionRef: freeze({ decisionId: text(parentRightsDecisionRef.decisionId, "Asset derivative parent decisionId"), decisionHash: typeof parentRightsDecisionRef.decisionHash === "string" && /^[0-9a-f]{64}$/u.test(parentRightsDecisionRef.decisionHash) ? parentRightsDecisionRef.decisionHash : invalid("Asset derivative parent decisionHash is invalid."), policyId: text(parentRightsDecisionRef.policyId, "Asset derivative parent policyId"), policyVersion: text(parentRightsDecisionRef.policyVersion, "Asset derivative parent policyVersion"), policyHash: typeof parentRightsDecisionRef.policyHash === "string" && /^[0-9a-f]{64}$/u.test(parentRightsDecisionRef.policyHash) ? parentRightsDecisionRef.policyHash : invalid("Asset derivative parent policyHash is invalid.") }), createdAt: instant(raw.createdAt, "Asset derivative createdAt"),
  };
  if (normalized.derivativeAsset.workspaceId !== normalized.workspaceId || normalized.derivativeAsset.id === normalized.parentAssetId || normalized.derivativeIdentity !== derivativeIdentity(normalized.parentAssetVersionId, normalized.parentAssetSha256, normalized.transformation)) return invalid("Asset derivative identity or Workspace is incoherent.");
  const contentHash = typeof raw.contentHash === "string" && /^[0-9a-f]{64}$/u.test(raw.contentHash) ? raw.contentHash : invalid("Asset derivative contentHash must be a lowercase SHA-256.");
  if (hash(normalized as unknown as CanonicalValue) !== contentHash) return invalid("Asset derivative contentHash is invalid.");
  return freeze({ ...normalized, contentHash });
}

export function createAssetDerivativeV1(
  input: CreateAssetDerivativeV1Input,
): AssetDerivativeV1 {
  const derivativeId = text(input.derivativeId, "Asset derivative id");
  const parentAssetVersionId = text(
    input.parentAssetVersionId,
    "Asset derivative parentAssetVersionId",
  );
  const parent = input.parentAsset;
  const derivative = input.derivativeAsset;

  if (
    parent.workspaceId !== derivative.workspaceId ||
    parent.assetType !== derivative.assetType ||
    parent.id === derivative.id ||
    parent.metadata.objectKey === derivative.metadata.objectKey
  ) {
    return invalid("Asset derivative parent and output must be distinct compatible Assets in one Workspace.");
  }

  const transformation = normalizeTransformation(
    input.transformation,
    parent,
    derivative,
  );
  const decision = input.parentRightsDecision;
  if (
    decision.assetId !== parent.id ||
    decision.assetVersionId !== parentAssetVersionId ||
    decision.assetSha256 !== parent.metadata.sha256 ||
    decision.workspaceId !== parent.workspaceId ||
    decision.usePurpose !== "RENDER_PLAN_FREEZE" ||
    decision.useContext.transformations.length !== 1 ||
    decision.useContext.transformations[0] !== transformation.kind
  ) {
    return notEligible("The parent RightsDecision must cover this exact transformation.");
  }

  const createdAt = instant(input.createdAt, "Asset derivative createdAt");
  try {
    assertRightsDecisionAllowsUse({
      decision,
      assetVersionId: parentAssetVersionId,
      workspaceId: parent.workspaceId,
      channelProfileId: decision.channelProfileId,
      usePurpose: "RENDER_PLAN_FREEZE",
      useContext: decision.useContext,
      at: createdAt,
    });
  } catch (error) {
    if (error instanceof DomainError && error.code === "RIGHTS_NOT_ELIGIBLE") {
      return notEligible(error.message);
    }
    throw error;
  }

  const normalized: Omit<AssetDerivativeV1, "contentHash"> = {
    schemaVersion: "asset-derivative.v1",
    derivativeId,
    derivativeIdentity: derivativeIdentity(
      parentAssetVersionId,
      parent.metadata.sha256,
      transformation,
    ),
    workspaceId: parent.workspaceId,
    parentAssetId: parent.id,
    parentAssetVersionId,
    parentAssetSha256: parent.metadata.sha256,
    derivativeAsset: derivative,
    transformation,
    parentRightsDecisionRef: freeze({
      decisionId: decision.decisionId,
      decisionHash: decision.decisionHash,
      policyId: decision.policyId,
      policyVersion: decision.policyVersion,
      policyHash: decision.policyHash,
    }),
    createdAt,
  };
  return freeze({
    ...normalized,
    contentHash: hash(normalized as unknown as CanonicalValue),
  });
}
