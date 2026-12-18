import { createHash } from "node:crypto";

import type { AssetCatalogIngestionDecisionV1 } from "../asset-ingestion/direct-image-provisioning.js";
import { DomainError } from "../errors.js";
import type { RightsDecisionV1, RightsUseContextV1 } from "../rights/rights-policy.js";
import {
  assertRightsDecisionAllowsUse,
  normalizeRightsUseContextV1,
} from "../rights/rights-policy.js";
import type { Asset } from "./asset.js";
import type { AssetDerivativeV1 } from "./asset-derivative.js";

const MAX_LABEL_LENGTH = 128;
const MAX_FILTER_LABELS = 32;
const MAX_PAGE_SIZE = 100;

export interface AssetSearchFreshnessWindowV1 {
  readonly occurredAtFrom: string | null;
  readonly occurredAtUntil: string | null;
}

export interface AssetSearchCandidateV1 {
  readonly asset: Asset;
  readonly assetVersionId: string;
  readonly tags: readonly string[];
  readonly entities: readonly string[];
  /** Provenance completeness is decided by the ingestion workflow, never inferred by search. */
  readonly provenanceComplete: boolean;
  readonly ingestionDecision: AssetCatalogIngestionDecisionV1;
  readonly rightsDecision: RightsDecisionV1 | null;
  /** Exact RENDER_PLAN_FREEZE authority retained separately from SEARCH. */
  readonly renderPlanFreezeRightsDecision: RightsDecisionV1 | null;
  readonly derivative: AssetDerivativeV1 | null;
}

export interface AssetSearchQueryV1 {
  readonly workspaceId: string;
  readonly channelProfileId: string | null;
  readonly rightsUseContext: RightsUseContextV1;
  readonly tags: readonly string[];
  readonly entities: readonly string[];
  readonly assetSha256?: string;
  readonly freshness: AssetSearchFreshnessWindowV1;
  readonly evaluatedAt: string;
  readonly pageSize?: number;
  readonly cursor?: string;
}

export interface AssetSearchResultV1 {
  readonly asset: Asset;
  readonly assetVersionId: string;
  /**
   * This is retained from the exact eligible candidate that produced the
   * result. Consumers must not re-associate a result to an input candidate by
   * AssetVersion id: malformed input can contain duplicate ids.
   */
  readonly rightsDecision: RightsDecisionV1;
  readonly renderPlanFreezeRightsDecision: RightsDecisionV1 | null;
  readonly tags: readonly string[];
  readonly entities: readonly string[];
  readonly occurredAt: string | null;
  readonly derivativeParent: Readonly<{
    readonly parentAssetId: string;
    readonly parentAssetVersionId: string;
    readonly parentAssetSha256: string;
  }> | null;
  readonly ranking: Readonly<{
    readonly matchedTags: number;
    readonly matchedEntities: number;
    readonly occurredAt: string | null;
  }>;
}

export interface AssetSearchPageV1 {
  readonly items: readonly AssetSearchResultV1[];
  readonly nextCursor: string | null;
}

interface NormalizedQuery {
  readonly workspaceId: string;
  readonly channelProfileId: string | null;
  readonly rightsUseContext: RightsUseContextV1;
  readonly tags: readonly string[];
  readonly entities: readonly string[];
  readonly assetSha256?: string;
  readonly freshness: AssetSearchFreshnessWindowV1;
  readonly evaluatedAt: string;
  readonly pageSize: number;
  readonly queryHash: string;
  readonly cursor: Cursor | null;
}

interface Cursor {
  readonly queryHash: string;
  readonly matchedTags: number;
  readonly matchedEntities: number;
  readonly occurredAtMs: number;
  readonly assetVersionId: string;
}

interface RankedResult {
  readonly result: AssetSearchResultV1;
  readonly occurredAtMs: number;
}

function invalid(message: string): never {
  throw new DomainError("ASSET_SEARCH_INVALID_QUERY", message);
}

function text(value: unknown, field: string, maximum = MAX_LABEL_LENGTH): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > maximum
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

function labels(value: readonly string[], field: string): readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_FILTER_LABELS) {
    return invalid(`${field} must contain at most ${MAX_FILTER_LABELS} labels.`);
  }
  const normalized = value.map((item) => text(item, field).toLowerCase()).sort();
  if (normalized.some((item, index) => index > 0 && item === normalized[index - 1])) {
    return invalid(`${field} must not contain duplicate labels.`);
  }
  return Object.freeze(normalized);
}

function queryFingerprint(query: Omit<NormalizedQuery, "queryHash" | "cursor">): string {
  return createHash("sha256").update(JSON.stringify({
    workspaceId: query.workspaceId,
    channelProfileId: query.channelProfileId,
    rightsUseContext: query.rightsUseContext,
    tags: query.tags,
    entities: query.entities,
    assetSha256: query.assetSha256,
    freshness: query.freshness,
    evaluatedAt: query.evaluatedAt,
  }), "utf8").digest("hex");
}

function parseCursor(value: string, queryHash: string): Cursor {
  try {
    const decoded = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as unknown;
    if (!Array.isArray(decoded) || decoded.length !== 5 || decoded.some((part) => typeof part !== "string" && typeof part !== "number")) {
      return invalid("Asset search cursor is invalid.");
    }
    const [cursorQueryHash, matchedTags, matchedEntities, occurredAtMs, assetVersionId] = decoded;
    if (
      cursorQueryHash !== queryHash ||
      !Number.isSafeInteger(matchedTags) ||
      !Number.isSafeInteger(matchedEntities) ||
      !Number.isSafeInteger(occurredAtMs) ||
      typeof assetVersionId !== "string" || assetVersionId.trim() === ""
    ) {
      return invalid("Asset search cursor does not match this query.");
    }
    return { queryHash: cursorQueryHash, matchedTags, matchedEntities, occurredAtMs, assetVersionId };
  } catch {
    return invalid("Asset search cursor is invalid.");
  }
}

function normalizeQuery(input: AssetSearchQueryV1): NormalizedQuery {
  const workspaceId = text(input.workspaceId, "workspaceId", 256);
  const channelProfileId = input.channelProfileId === null
    ? null
    : text(input.channelProfileId, "channelProfileId", 256);
  const tags = labels(input.tags, "tags");
  const entities = labels(input.entities, "entities");
  const assetSha256 = input.assetSha256;
  if (assetSha256 !== undefined && (typeof assetSha256 !== "string" || !/^[0-9a-f]{64}$/u.test(assetSha256))) {
    return invalid("Asset search digest must be a lowercase SHA-256.");
  }
  const occurredAtFrom = input.freshness.occurredAtFrom === null
    ? null
    : instant(input.freshness.occurredAtFrom, "freshness occurredAtFrom");
  const occurredAtUntil = input.freshness.occurredAtUntil === null
    ? null
    : instant(input.freshness.occurredAtUntil, "freshness occurredAtUntil");
  if (occurredAtFrom !== null && occurredAtUntil !== null && occurredAtFrom > occurredAtUntil) {
    return invalid("Asset search freshness bounds are inconsistent.");
  }
  if (assetSha256 === undefined && tags.length === 0 && entities.length === 0 && occurredAtFrom === null && occurredAtUntil === null) {
    return invalid("Asset search requires a tag, entity, or freshness bound.");
  }
  const pageSize = input.pageSize ?? 50;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    return invalid(`Asset search pageSize must be between 1 and ${MAX_PAGE_SIZE}.`);
  }
  const base = {
    workspaceId,
    channelProfileId,
    rightsUseContext: normalizeRightsUseContextV1(input.rightsUseContext),
    tags,
    entities,
    ...(assetSha256 === undefined ? {} : { assetSha256 }),
    freshness: Object.freeze({ occurredAtFrom, occurredAtUntil }),
    evaluatedAt: instant(input.evaluatedAt, "evaluatedAt"),
    pageSize,
  };
  const queryHash = queryFingerprint(base);
  return Object.freeze({
    ...base,
    queryHash,
    cursor: input.cursor === undefined ? null : parseCursor(input.cursor, queryHash),
  });
}

function occurredAt(asset: Asset): string | null {
  return asset.provenance.occurredAt.status === "KNOWN" || asset.provenance.occurredAt.status === "UNVERIFIED"
    ? asset.provenance.occurredAt.value?.toISOString() ?? null
    : null;
}

function overlaps(required: readonly string[], candidate: readonly string[]): number {
  return required.filter((item) => candidate.includes(item)).length;
}

function isEligible(candidate: AssetSearchCandidateV1, query: NormalizedQuery): boolean {
  const { asset, ingestionDecision, rightsDecision } = candidate;
  if (
    asset.workspaceId !== query.workspaceId ||
    !candidate.provenanceComplete ||
    ingestionDecision.workspaceId !== asset.workspaceId ||
    ingestionDecision.assetVersionId !== candidate.assetVersionId ||
    ingestionDecision.assetType !== asset.assetType ||
    ingestionDecision.sha256 !== asset.metadata.sha256 ||
    ingestionDecision.status !== "APPROVED" ||
    !ingestionDecision.usable ||
    rightsDecision === null ||
    rightsDecision.assetId !== asset.id ||
    rightsDecision.assetVersionId !== candidate.assetVersionId ||
    rightsDecision.assetSha256 !== asset.metadata.sha256
  ) return false;
  if (candidate.derivative !== null) {
    const derivative = candidate.derivative;
    if (
      derivative.workspaceId !== asset.workspaceId ||
      derivative.derivativeAsset.id !== asset.id ||
      derivative.derivativeAsset.metadata.sha256 !== asset.metadata.sha256 ||
      derivative.parentAssetId === asset.id
    ) return false;
  }
  try {
    assertRightsDecisionAllowsUse({
      decision: rightsDecision,
      assetVersionId: candidate.assetVersionId,
      workspaceId: query.workspaceId,
      channelProfileId: query.channelProfileId,
      usePurpose: "SEARCH",
      useContext: query.rightsUseContext,
      at: query.evaluatedAt,
    });
    return true;
  } catch (error) {
    if (error instanceof DomainError && error.code === "RIGHTS_NOT_ELIGIBLE") return false;
    throw error;
  }
}

function afterCursor(item: RankedResult, cursor: Cursor | null): boolean {
  if (cursor === null) return true;
  const rank = item.result.ranking;
  if (rank.matchedTags !== cursor.matchedTags) return rank.matchedTags < cursor.matchedTags;
  if (rank.matchedEntities !== cursor.matchedEntities) return rank.matchedEntities < cursor.matchedEntities;
  if (item.occurredAtMs !== cursor.occurredAtMs) return item.occurredAtMs < cursor.occurredAtMs;
  return item.result.assetVersionId > cursor.assetVersionId;
}

function encodeCursor(item: RankedResult, queryHash: string): string {
  const rank = item.result.ranking;
  return Buffer.from(JSON.stringify([
    queryHash,
    rank.matchedTags,
    rank.matchedEntities,
    item.occurredAtMs,
    item.result.assetVersionId,
  ])).toString("base64url");
}

/**
 * Deterministic ranking is intentionally narrow: matched tags, then matched
 * entities, then newest known provenance date, then AssetVersion id.
 */
export function searchAssetsV1(
  candidates: readonly AssetSearchCandidateV1[],
  input: AssetSearchQueryV1,
): AssetSearchPageV1 {
  const query = normalizeQuery(input);
  const ordered = candidates.flatMap((candidate): RankedResult[] => {
    if (query.assetSha256 !== undefined && query.assetSha256 !== candidate.asset.metadata.sha256) return [];
    const tags = labels(candidate.tags, "candidate tags");
    const entities = labels(candidate.entities, "candidate entities");
    const matchedTags = overlaps(query.tags, tags);
    const matchedEntities = overlaps(query.entities, entities);
    if ((query.tags.length > 0 && matchedTags === 0) || (query.entities.length > 0 && matchedEntities === 0) || !isEligible(candidate, query)) return [];
    const candidateOccurredAt = occurredAt(candidate.asset);
    if (
      (query.freshness.occurredAtFrom !== null && (candidateOccurredAt === null || candidateOccurredAt < query.freshness.occurredAtFrom)) ||
      (query.freshness.occurredAtUntil !== null && (candidateOccurredAt === null || candidateOccurredAt > query.freshness.occurredAtUntil))
    ) return [];
    const derivativeParent = candidate.derivative === null ? null : Object.freeze({
      parentAssetId: candidate.derivative.parentAssetId,
      parentAssetVersionId: candidate.derivative.parentAssetVersionId,
      parentAssetSha256: candidate.derivative.parentAssetSha256,
    });
    // isEligible verifies this before a result is materialized. Keep the
    // defensive guard here so the selected result always carries the decision
    // from its own candidate rather than requiring a later ambiguous lookup.
    if (candidate.rightsDecision === null) return [];
    const result = Object.freeze({
      asset: candidate.asset,
      assetVersionId: text(candidate.assetVersionId, "candidate assetVersionId", 256),
      rightsDecision: candidate.rightsDecision,
      renderPlanFreezeRightsDecision:
        candidate.renderPlanFreezeRightsDecision,
      tags,
      entities,
      occurredAt: candidateOccurredAt,
      derivativeParent,
      ranking: Object.freeze({ matchedTags, matchedEntities, occurredAt: candidateOccurredAt }),
    });
    return [{ result, occurredAtMs: candidateOccurredAt === null ? Number.MIN_SAFE_INTEGER : new Date(candidateOccurredAt).getTime() }];
  }).sort((left, right) =>
    right.result.ranking.matchedTags - left.result.ranking.matchedTags ||
    right.result.ranking.matchedEntities - left.result.ranking.matchedEntities ||
    right.occurredAtMs - left.occurredAtMs ||
    left.result.assetVersionId.localeCompare(right.result.assetVersionId),
  );
  const seenAssetVersions = new Set<string>();
  const ranked = ordered.filter((item) => {
    if (seenAssetVersions.has(item.result.assetVersionId)) return false;
    seenAssetVersions.add(item.result.assetVersionId);
    return afterCursor(item, query.cursor);
  });
  const page = ranked.slice(0, query.pageSize);
  return Object.freeze({
    items: Object.freeze(page.map((item) => item.result)),
    nextCursor: ranked.length > page.length ? encodeCursor(page.at(-1)!, query.queryHash) : null,
  });
}
