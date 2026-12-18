import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";
import {
  assertRightsDecisionAllowsUse,
  type RightsDecisionV1,
} from "../rights/rights-policy.js";

export const assetUsageKinds = Object.freeze([
  "SCENE",
  "RENDER_PLAN",
  "PUBLICATION",
] as const);

export type AssetUsageKind = (typeof assetUsageKinds)[number];

export interface AssetUsageDerivativeRefV1 {
  readonly derivativeId: string;
  readonly derivativeIdentity: string;
  readonly derivativeContentHash: string;
}

export interface AssetUsageContextV1 {
  readonly storyId: string | null;
  readonly sceneId: string | null;
  readonly usageSlot: string;
  readonly renderPlanId: string | null;
  readonly renderPlanVersion: string | null;
  readonly renderPlanHash: string | null;
  readonly productionRunId: string | null;
  readonly publicationId: string | null;
  readonly publicationVersion: string | null;
  readonly publicationHash: string | null;
}

export interface AssetUsageLedgerEntryV1 {
  readonly schemaVersion: "asset-usage-ledger-entry.v1";
  readonly workspaceId: string;
  readonly usageIdentity: string;
  readonly contentHash: string;
  readonly channelProfileId: string;
  readonly usageKind: AssetUsageKind;
  readonly assetId: string;
  readonly assetVersionId: string;
  readonly assetSha256: string;
  readonly derivative: AssetUsageDerivativeRefV1 | null;
  readonly context: AssetUsageContextV1;
  readonly rightsDecision: RightsDecisionV1;
  readonly occurredAt: string;
}

export interface CreateAssetUsageLedgerEntryV1Input {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly usageKind: AssetUsageKind;
  readonly assetId: string;
  readonly assetVersionId: string;
  readonly assetSha256: string;
  readonly derivative: AssetUsageDerivativeRefV1 | null;
  readonly context: AssetUsageContextV1;
  readonly rightsDecision: RightsDecisionV1;
  readonly occurredAt: string;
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
  throw new DomainError("ASSET_USAGE_LEDGER_INVALID", message);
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

function optionalText(value: unknown, field: string): string | null {
  return value === null ? null : text(value, field);
}

function sha256(value: unknown, field: string): string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value)
    ? value
    : invalid(`${field} must be a lowercase SHA-256.`);
}

function optionalSha256(value: unknown, field: string): string | null {
  return value === null ? null : sha256(value, field);
}

function instant(value: unknown, field: string): string {
  if (typeof value !== "string") return invalid(`${field} must be canonical UTC.`);
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value
    ? invalid(`${field} must be canonical UTC.`)
    : value;
}

function canonical(value: CanonicalValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "string" || typeof value === "number") {
    return JSON.stringify(value);
  }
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

function normalizeDerivative(value: AssetUsageDerivativeRefV1 | null): AssetUsageDerivativeRefV1 | null {
  if (value === null) return null;
  return freeze({
    derivativeId: text(value.derivativeId, "derivativeId"),
    derivativeIdentity: text(value.derivativeIdentity, "derivativeIdentity"),
    derivativeContentHash: sha256(value.derivativeContentHash, "derivativeContentHash"),
  });
}

function normalizeContext(value: AssetUsageContextV1, usageKind: AssetUsageKind): AssetUsageContextV1 {
  const normalized = freeze({
    storyId: optionalText(value.storyId, "storyId"),
    sceneId: optionalText(value.sceneId, "sceneId"),
    usageSlot: text(value.usageSlot, "usageSlot"),
    renderPlanId: optionalText(value.renderPlanId, "renderPlanId"),
    renderPlanVersion: optionalText(value.renderPlanVersion, "renderPlanVersion"),
    renderPlanHash: optionalSha256(value.renderPlanHash, "renderPlanHash"),
    productionRunId: optionalText(value.productionRunId, "productionRunId"),
    publicationId: optionalText(value.publicationId, "publicationId"),
    publicationVersion: optionalText(value.publicationVersion, "publicationVersion"),
    publicationHash: optionalSha256(value.publicationHash, "publicationHash"),
  });
  const renderPlanValues = [normalized.renderPlanId, normalized.renderPlanVersion, normalized.renderPlanHash];
  const publicationValues = [normalized.publicationId, normalized.publicationVersion, normalized.publicationHash];
  if (renderPlanValues.some((item) => item === null) && renderPlanValues.some((item) => item !== null)) {
    return invalid("RenderPlan reference fields must be supplied together.");
  }
  if (publicationValues.some((item) => item === null) && publicationValues.some((item) => item !== null)) {
    return invalid("Publication reference fields must be supplied together.");
  }
  if (normalized.productionRunId !== null && normalized.storyId === null) {
    return invalid("A ProductionRun usage must retain its Story reference.");
  }
  if (usageKind === "SCENE" && normalized.sceneId === null) {
    return invalid("A SCENE usage requires sceneId.");
  }
  if (usageKind === "RENDER_PLAN" && normalized.renderPlanId === null) {
    return invalid("A RENDER_PLAN usage requires a complete RenderPlan reference.");
  }
  if (usageKind === "PUBLICATION" && normalized.publicationId === null) {
    return invalid("A PUBLICATION usage requires a complete Publication reference.");
  }
  return normalized;
}

function assertRightsDecision(
  decision: RightsDecisionV1,
  input: Readonly<{
    workspaceId: string;
    channelProfileId: string;
    usageKind: AssetUsageKind;
    assetId: string;
    assetVersionId: string;
    assetSha256: string;
    occurredAt: string;
  }>,
): void {
  const expectedPurpose = input.usageKind === "PUBLICATION"
    ? "PUBLICATION"
    : input.usageKind === "RENDER_PLAN" || input.usageKind === "SCENE"
      ? "RENDER_PLAN_FREEZE"
      : invalid("Asset usage kind is invalid.");
  if (
    decision.workspaceId !== input.workspaceId ||
    decision.channelProfileId !== input.channelProfileId ||
    decision.assetId !== input.assetId ||
    decision.assetVersionId !== input.assetVersionId ||
    decision.assetSha256 !== input.assetSha256 ||
    decision.usePurpose !== expectedPurpose ||
    decision.decision !== "ALLOW"
  ) {
    return invalid("The exact valid ALLOW RightsDecision must cover this Asset usage.");
  }
  try {
    assertRightsDecisionAllowsUse({
      decision,
      assetVersionId: input.assetVersionId,
      workspaceId: input.workspaceId,
      channelProfileId: input.channelProfileId,
      usePurpose: expectedPurpose,
      useContext: decision.useContext,
      at: input.occurredAt,
    });
  } catch {
    return invalid("The RightsDecision integrity or exact usage authorization is invalid.");
  }
}

export function createAssetUsageLedgerEntryV1(
  input: CreateAssetUsageLedgerEntryV1Input,
): AssetUsageLedgerEntryV1 {
  if (!assetUsageKinds.includes(input.usageKind)) {
    return invalid("Asset usage kind is invalid.");
  }
  const workspaceId = text(input.workspaceId, "workspaceId");
  const channelProfileId = text(input.channelProfileId, "channelProfileId");
  const assetId = text(input.assetId, "assetId");
  const assetVersionId = text(input.assetVersionId, "assetVersionId");
  const assetSha256 = sha256(input.assetSha256, "assetSha256");
  const derivative = normalizeDerivative(input.derivative);
  const context = normalizeContext(input.context, input.usageKind);
  const occurredAt = instant(input.occurredAt, "occurredAt");
  assertRightsDecision(input.rightsDecision, {
    workspaceId,
    channelProfileId,
    usageKind: input.usageKind,
    assetId,
    assetVersionId,
    assetSha256,
    occurredAt,
  });
  const identityPayload = {
    workspaceId,
    channelProfileId,
    usageKind: input.usageKind,
    assetId,
    assetVersionId,
    derivativeIdentity: derivative?.derivativeIdentity ?? null,
    context,
  } as const;
  const withoutHash = {
    schemaVersion: "asset-usage-ledger-entry.v1" as const,
    workspaceId,
    usageIdentity: hash(identityPayload as unknown as CanonicalValue),
    channelProfileId,
    usageKind: input.usageKind,
    assetId,
    assetVersionId,
    assetSha256,
    derivative,
    context,
    rightsDecision: input.rightsDecision,
    occurredAt,
  };
  return freeze({
    ...withoutHash,
    contentHash: hash(withoutHash as unknown as CanonicalValue),
  });
}
