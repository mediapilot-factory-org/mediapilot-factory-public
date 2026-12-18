import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";

export const assetGcObjectKinds = Object.freeze([
  "INGESTION_STAGING",
  "DEDUPLICATE_COPY",
  "QUARANTINE",
  "DERIVATIVE",
  "ORIGINAL",
  "RIGHTS_EVIDENCE",
] as const);

export const assetGcObjectStatuses = Object.freeze([
  "ACTIVE",
  "TERMINAL",
  "DELETE_PREPARED",
  "BLOB_DELETED",
  "RECONCILIATION_REQUIRED",
] as const);

export const assetGcDecisions = Object.freeze([
  "ELIGIBLE",
  "PROTECTED",
  "REVIEW",
] as const);

export const assetGcReasonCodes = Object.freeze([
  "GC_ELIGIBLE_AFTER_RETENTION",
  "GC_OBJECT_ACTIVE",
  "GC_OBJECT_ALREADY_DELETED",
  "GC_OBJECT_RECONCILIATION_REQUIRED",
  "GC_DATA_INCOMPLETE",
  "GC_USAGE_LEDGER_PROTECTED",
  "GC_PUBLICATION_PROTECTED",
  "GC_ACTIVE_REFERENCE_PROTECTED",
  "GC_PARENT_REQUIRED_BY_DERIVATIVE",
  "GC_RIGHTS_EVIDENCE_PROTECTED",
  "GC_HOLD_PROTECTED",
  "GC_UNCERTAIN_EFFECT_PROTECTED",
  "GC_RETENTION_NOT_REACHED",
  "GC_DERIVATIVE_NOT_REPRODUCIBLE",
  "GC_ORIGINAL_REVIEW_ONLY",
  "GC_BATCH_BYTES_LIMIT",
] as const);

export type AssetGcObjectKind = (typeof assetGcObjectKinds)[number];
export type AssetGcObjectStatus = (typeof assetGcObjectStatuses)[number];
export type AssetGcDecision = (typeof assetGcDecisions)[number];
export type AssetGcReasonCode = (typeof assetGcReasonCodes)[number];

export interface AssetRetentionRuleV1 {
  readonly retentionMs: number;
  readonly graceMs: number;
  readonly disposition: "AUTO_DELETE" | "REVIEW_ONLY" | "RETAIN_INDEFINITELY";
}

export interface AssetRetentionPolicyV1 {
  readonly schemaVersion: "asset-retention-policy.v1";
  readonly policyId: string;
  readonly policyVersion: string;
  readonly status: "PUBLISHED";
  readonly rules: Readonly<Record<AssetGcObjectKind, AssetRetentionRuleV1>>;
  readonly maxCandidatesPerBatch: 100;
  readonly maxBytesPerBatch: 5_368_709_120;
  readonly maxConcurrentDeletesPerWorkspace: 2;
  readonly dryRunDefault: true;
  readonly applyEnabledByDefault: false;
  readonly hardDeleteBusinessRows: false;
  readonly publishedAt: string;
  readonly publishedBy: string;
  readonly contentHash: string;
}

export interface AssetGcObjectV1 {
  readonly schemaVersion: "asset-gc-object.v1";
  readonly objectId: string;
  readonly workspaceId: string;
  readonly kind: AssetGcObjectKind;
  readonly status: AssetGcObjectStatus;
  readonly assetId: string | null;
  readonly assetVersionId: string | null;
  readonly derivativeId: string | null;
  readonly parentObjectId: string | null;
  readonly canonicalObjectId: string | null;
  readonly objectKey: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly reproducible: boolean;
  readonly registeredAt: string;
  readonly terminalAt: string | null;
  readonly deletedAt: string | null;
  readonly contentHash: string;
}

export interface AssetGcProtectionSnapshotV1 {
  readonly databaseComplete: boolean;
  readonly usageLedgerReferences: number;
  readonly publicationReferences: number;
  readonly activeReferences: number;
  readonly retainedChildReferences: number;
  readonly rightsEvidenceReferences: number;
  readonly activeHolds: number;
  readonly uncertainEffect: boolean;
}

export interface AssetGcObjectSnapshotV1 {
  readonly object: AssetGcObjectV1;
  readonly protection: AssetGcProtectionSnapshotV1;
}

export interface AssetGcReasonV1 {
  readonly code: AssetGcReasonCode;
  readonly explanation: string;
}

export interface AssetGcCandidateV1 {
  readonly schemaVersion: "asset-gc-candidate.v1";
  readonly candidateIdentity: string;
  readonly workspaceId: string;
  readonly objectId: string;
  readonly objectContentHash: string;
  readonly kind: AssetGcObjectKind;
  readonly decision: AssetGcDecision;
  readonly reasons: readonly AssetGcReasonV1[];
  readonly sizeBytes: number;
  readonly earliestActionAt: string | null;
  readonly evaluatedAt: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly policyHash: string;
  readonly contentHash: string;
}

export interface AssetGcDryRunV1 {
  readonly schemaVersion: "asset-gc-dry-run.v1";
  readonly runId: string;
  readonly workspaceId: string;
  readonly mode: "DRY_RUN";
  readonly policyId: string;
  readonly policyVersion: string;
  readonly policyHash: string;
  readonly cutoffAt: string;
  readonly candidates: readonly AssetGcCandidateV1[];
  readonly counts: Readonly<Record<AssetGcDecision, number>>;
  readonly eligibleBytes: number;
  readonly reportHash: string;
}

type CanonicalValue = null | boolean | number | string | readonly CanonicalValue[] | {
  readonly [key: string]: CanonicalValue;
};

const DAY_MS = 86_400_000;
const MAX_TEXT = 256;
const MAX_KEY = 1_024;
const sha256Pattern = /^[0-9a-f]{64}$/u;

const explanationByCode: Readonly<Record<AssetGcReasonCode, string>> = Object.freeze({
  GC_ELIGIBLE_AFTER_RETENTION: "The object completed its retention and grace periods with no durable blocker.",
  GC_OBJECT_ACTIVE: "An active object is never a garbage-collection candidate.",
  GC_OBJECT_ALREADY_DELETED: "The object already has an auditable blob-deleted tombstone.",
  GC_OBJECT_RECONCILIATION_REQUIRED: "An externally uncertain effect must be reconciled before retry.",
  GC_DATA_INCOMPLETE: "Incomplete durable data fails closed and cannot authorize deletion.",
  GC_USAGE_LEDGER_PROTECTED: "Any Asset Usage Ledger reference protects the object indefinitely.",
  GC_PUBLICATION_PROTECTED: "Any publication reference protects the object indefinitely.",
  GC_ACTIVE_REFERENCE_PROTECTED: "An active business or job reference protects the object.",
  GC_PARENT_REQUIRED_BY_DERIVATIVE: "A retained derivative protects its original parent.",
  GC_RIGHTS_EVIDENCE_PROTECTED: "Rights and provenance evidence is retained indefinitely at MVP.",
  GC_HOLD_PROTECTED: "An active human, incident, or legal hold suspends garbage collection.",
  GC_UNCERTAIN_EFFECT_PROTECTED: "An uncertain copy, promotion, or deletion effect must be reconciled.",
  GC_RETENTION_NOT_REACHED: "The retention and grace periods have not both elapsed.",
  GC_DERIVATIVE_NOT_REPRODUCIBLE: "A non-reproducible derivative is not automatically deletable.",
  GC_ORIGINAL_REVIEW_ONLY: "An original is REVIEW_ONLY and is never automatically deleted at MVP.",
  GC_BATCH_BYTES_LIMIT: "The approved five-GiB batch limit would be exceeded.",
});

function invalid(message: string): never {
  throw new DomainError("ASSET_RETENTION_INVALID", message);
}

function canonical(value: CanonicalValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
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

function text(value: unknown, field: string, maximum = MAX_TEXT): string {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim() || value.length > maximum) {
    return invalid(`${field} must be canonical bounded text.`);
  }
  return value;
}

function optionalText(value: unknown, field: string): string | null {
  return value === null ? null : text(value, field);
}

function instant(value: unknown, field: string): string {
  if (typeof value !== "string") return invalid(`${field} must be canonical UTC.`);
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value
    ? invalid(`${field} must be canonical UTC.`)
    : value;
}

function optionalInstant(value: unknown, field: string): string | null {
  return value === null ? null : instant(value, field);
}

function nonNegativeInteger(value: unknown, field: string): number {
  return Number.isSafeInteger(value) && (value as number) >= 0
    ? value as number
    : invalid(`${field} must be a non-negative safe integer.`);
}

function positiveInteger(value: unknown, field: string): number {
  return Number.isSafeInteger(value) && (value as number) > 0
    ? value as number
    : invalid(`${field} must be a positive safe integer.`);
}

function addMs(value: string, milliseconds: number): string {
  return new Date(new Date(value).getTime() + milliseconds).toISOString();
}

function reason(code: AssetGcReasonCode): AssetGcReasonV1 {
  return Object.freeze({ code, explanation: explanationByCode[code] });
}

function policyPayload(policy: Omit<AssetRetentionPolicyV1, "contentHash">): CanonicalValue {
  return policy as unknown as CanonicalValue;
}

export function publishAssetRetentionPolicyV1(
  input: Omit<AssetRetentionPolicyV1, "contentHash">,
): AssetRetentionPolicyV1 {
  if (input.schemaVersion !== "asset-retention-policy.v1" || input.status !== "PUBLISHED") {
    return invalid("Asset retention policy schema or status is invalid.");
  }
  if (
    input.maxCandidatesPerBatch !== 100 ||
    input.maxBytesPerBatch !== 5_368_709_120 ||
    input.maxConcurrentDeletesPerWorkspace !== 2 ||
    input.dryRunDefault !== true ||
    input.applyEnabledByDefault !== false ||
    input.hardDeleteBusinessRows !== false
  ) return invalid("Asset retention policy must preserve the human-approved MVP bounds.");
  const expected: Readonly<Record<AssetGcObjectKind, AssetRetentionRuleV1>> = {
    INGESTION_STAGING: { retentionMs: DAY_MS, graceMs: DAY_MS, disposition: "AUTO_DELETE" },
    DEDUPLICATE_COPY: { retentionMs: DAY_MS, graceMs: DAY_MS, disposition: "AUTO_DELETE" },
    QUARANTINE: { retentionMs: 30 * DAY_MS, graceMs: 14 * DAY_MS, disposition: "AUTO_DELETE" },
    DERIVATIVE: { retentionMs: 90 * DAY_MS, graceMs: 30 * DAY_MS, disposition: "AUTO_DELETE" },
    ORIGINAL: { retentionMs: 365 * DAY_MS, graceMs: 0, disposition: "REVIEW_ONLY" },
    RIGHTS_EVIDENCE: { retentionMs: 0, graceMs: 0, disposition: "RETAIN_INDEFINITELY" },
  };
  for (const kind of assetGcObjectKinds) {
    const actual = input.rules[kind];
    const approved = expected[kind];
    if (actual === undefined || actual.retentionMs !== approved.retentionMs || actual.graceMs !== approved.graceMs || actual.disposition !== approved.disposition) {
      return invalid(`Asset retention rule for ${kind} differs from the approved gate.`);
    }
  }
  const normalized = freeze({
    ...input,
    policyId: text(input.policyId, "Asset retention policy id"),
    policyVersion: text(input.policyVersion, "Asset retention policy version"),
    publishedAt: instant(input.publishedAt, "Asset retention policy publishedAt"),
    publishedBy: text(input.publishedBy, "Asset retention policy publishedBy"),
    rules: freeze(Object.fromEntries(assetGcObjectKinds.map((kind) => [kind, freeze({ ...input.rules[kind] })])) as unknown as Readonly<Record<AssetGcObjectKind, AssetRetentionRuleV1>>),
  });
  return freeze({ ...normalized, contentHash: hash(policyPayload(normalized)) });
}

export const assetRetentionPolicyV1 = publishAssetRetentionPolicyV1({
  schemaVersion: "asset-retention-policy.v1",
  policyId: "asset-retention-mvp",
  policyVersion: "1.0.0",
  status: "PUBLISHED",
  rules: {
    INGESTION_STAGING: { retentionMs: DAY_MS, graceMs: DAY_MS, disposition: "AUTO_DELETE" },
    DEDUPLICATE_COPY: { retentionMs: DAY_MS, graceMs: DAY_MS, disposition: "AUTO_DELETE" },
    QUARANTINE: { retentionMs: 30 * DAY_MS, graceMs: 14 * DAY_MS, disposition: "AUTO_DELETE" },
    DERIVATIVE: { retentionMs: 90 * DAY_MS, graceMs: 30 * DAY_MS, disposition: "AUTO_DELETE" },
    ORIGINAL: { retentionMs: 365 * DAY_MS, graceMs: 0, disposition: "REVIEW_ONLY" },
    RIGHTS_EVIDENCE: { retentionMs: 0, graceMs: 0, disposition: "RETAIN_INDEFINITELY" },
  },
  maxCandidatesPerBatch: 100,
  maxBytesPerBatch: 5_368_709_120,
  maxConcurrentDeletesPerWorkspace: 2,
  dryRunDefault: true,
  applyEnabledByDefault: false,
  hardDeleteBusinessRows: false,
  publishedAt: "2026-08-03T11:23:05.000Z",
  publishedBy: "public-project-maintainer",
});

export function createAssetGcObjectV1(
  input: Omit<AssetGcObjectV1, "contentHash">,
): AssetGcObjectV1 {
  if (!assetGcObjectKinds.includes(input.kind) || !assetGcObjectStatuses.includes(input.status)) {
    return invalid("Asset GC object kind or status is invalid.");
  }
  const workspaceId = text(input.workspaceId, "Asset GC workspaceId");
  const objectKey = text(input.objectKey, "Asset GC objectKey", MAX_KEY);
  if (objectKey.includes("://") || objectKey.includes("?") || objectKey.includes("#") || !objectKey.startsWith(`workspaces/${workspaceId}/`)) {
    return invalid("Asset GC objectKey must be a stable key inside the exact Workspace prefix.");
  }
  const terminalAt = optionalInstant(input.terminalAt, "Asset GC terminalAt");
  const deletedAt = optionalInstant(input.deletedAt, "Asset GC deletedAt");
  if (input.status === "ACTIVE" && (terminalAt !== null || deletedAt !== null)) return invalid("An active Asset GC object cannot be terminal or deleted.");
  if (input.status !== "ACTIVE" && terminalAt === null) return invalid("A non-active Asset GC object requires terminalAt.");
  if ((input.status === "BLOB_DELETED") !== (deletedAt !== null)) return invalid("Only BLOB_DELETED objects require deletedAt.");
  if (terminalAt !== null && deletedAt !== null && deletedAt < terminalAt) return invalid("Asset GC deletedAt cannot precede terminalAt.");
  const derivativeId = optionalText(input.derivativeId, "Asset GC derivativeId");
  const parentObjectId = optionalText(input.parentObjectId, "Asset GC parentObjectId");
  const canonicalObjectId = optionalText(input.canonicalObjectId, "Asset GC canonicalObjectId");
  if (input.kind === "DERIVATIVE" && (derivativeId === null || parentObjectId === null)) return invalid("A derivative GC object requires derivative and parent identities.");
  if (input.kind === "DEDUPLICATE_COPY" && canonicalObjectId === null) return invalid("A duplicate copy requires its canonical object identity.");
  if ((input.kind === "ORIGINAL" || input.kind === "DERIVATIVE") && (input.assetId === null || input.assetVersionId === null)) return invalid("Original and derivative objects require Asset identities.");
  if (typeof input.reproducible !== "boolean") return invalid("Asset GC reproducible must be boolean.");
  const registeredAt = instant(input.registeredAt, "Asset GC registeredAt");
  if (terminalAt !== null && terminalAt < registeredAt) return invalid("Asset GC terminalAt cannot precede registration.");
  const normalized: Omit<AssetGcObjectV1, "contentHash"> = {
    schemaVersion: "asset-gc-object.v1",
    objectId: text(input.objectId, "Asset GC objectId"),
    workspaceId,
    kind: input.kind,
    status: input.status,
    assetId: optionalText(input.assetId, "Asset GC assetId"),
    assetVersionId: optionalText(input.assetVersionId, "Asset GC assetVersionId"),
    derivativeId,
    parentObjectId,
    canonicalObjectId,
    objectKey,
    sha256: typeof input.sha256 === "string" && sha256Pattern.test(input.sha256) ? input.sha256 : invalid("Asset GC sha256 must be lowercase SHA-256."),
    sizeBytes: positiveInteger(input.sizeBytes, "Asset GC sizeBytes"),
    reproducible: input.reproducible,
    registeredAt,
    terminalAt,
    deletedAt,
  };
  const immutableEvidence = {
    schemaVersion: normalized.schemaVersion,
    objectId: normalized.objectId,
    workspaceId: normalized.workspaceId,
    kind: normalized.kind,
    assetId: normalized.assetId,
    assetVersionId: normalized.assetVersionId,
    derivativeId: normalized.derivativeId,
    parentObjectId: normalized.parentObjectId,
    canonicalObjectId: normalized.canonicalObjectId,
    objectKey: normalized.objectKey,
    sha256: normalized.sha256,
    sizeBytes: normalized.sizeBytes,
    reproducible: normalized.reproducible,
    registeredAt: normalized.registeredAt,
  };
  return freeze({ ...normalized, contentHash: hash(immutableEvidence as unknown as CanonicalValue) });
}

function normalizeProtection(input: AssetGcProtectionSnapshotV1): AssetGcProtectionSnapshotV1 {
  if (typeof input.databaseComplete !== "boolean" || typeof input.uncertainEffect !== "boolean") return invalid("Asset GC protection flags must be boolean.");
  return freeze({
    databaseComplete: input.databaseComplete,
    usageLedgerReferences: nonNegativeInteger(input.usageLedgerReferences, "usageLedgerReferences"),
    publicationReferences: nonNegativeInteger(input.publicationReferences, "publicationReferences"),
    activeReferences: nonNegativeInteger(input.activeReferences, "activeReferences"),
    retainedChildReferences: nonNegativeInteger(input.retainedChildReferences, "retainedChildReferences"),
    rightsEvidenceReferences: nonNegativeInteger(input.rightsEvidenceReferences, "rightsEvidenceReferences"),
    activeHolds: nonNegativeInteger(input.activeHolds, "activeHolds"),
    uncertainEffect: input.uncertainEffect,
  });
}

function candidateFrom(
  object: AssetGcObjectV1,
  policy: AssetRetentionPolicyV1,
  evaluatedAt: string,
  decision: AssetGcDecision,
  codes: readonly AssetGcReasonCode[],
  earliestActionAt: string | null,
): AssetGcCandidateV1 {
  const base = {
    schemaVersion: "asset-gc-candidate.v1" as const,
    candidateIdentity: hash({ workspaceId: object.workspaceId, objectId: object.objectId, objectContentHash: object.contentHash, policyHash: policy.contentHash, evaluatedAt }),
    workspaceId: object.workspaceId,
    objectId: object.objectId,
    objectContentHash: object.contentHash,
    kind: object.kind,
    decision,
    reasons: freeze(codes.map(reason)),
    sizeBytes: object.sizeBytes,
    earliestActionAt,
    evaluatedAt,
    policyId: policy.policyId,
    policyVersion: policy.policyVersion,
    policyHash: policy.contentHash,
  };
  return freeze({ ...base, contentHash: hash(base as unknown as CanonicalValue) });
}

export function evaluateAssetGcCandidateV1(
  snapshot: AssetGcObjectSnapshotV1,
  evaluatedAtInput: string,
  policy = assetRetentionPolicyV1,
): AssetGcCandidateV1 {
  const evaluatedAt = instant(evaluatedAtInput, "Asset GC evaluatedAt");
  const object = createAssetGcObjectV1(snapshot.object);
  if (object.contentHash !== snapshot.object.contentHash) return invalid("Asset GC object content hash is invalid.");
  const { contentHash: policyHash, ...policyPayloadWithoutHash } = policy;
  if (policyHash !== publishAssetRetentionPolicyV1(policyPayloadWithoutHash).contentHash) return invalid("Asset retention policy content hash is invalid.");
  const protection = normalizeProtection(snapshot.protection);
  if (object.status === "BLOB_DELETED") return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_OBJECT_ALREADY_DELETED"], null);
  if (!protection.databaseComplete) return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_DATA_INCOMPLETE"], null);
  if (object.status === "ACTIVE") return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_OBJECT_ACTIVE"], null);
  if (object.status === "DELETE_PREPARED" || object.status === "RECONCILIATION_REQUIRED") return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_OBJECT_RECONCILIATION_REQUIRED"], null);
  if (protection.uncertainEffect) return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_UNCERTAIN_EFFECT_PROTECTED"], null);
  if (protection.activeHolds > 0) return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_HOLD_PROTECTED"], null);
  if (protection.usageLedgerReferences > 0) return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_USAGE_LEDGER_PROTECTED"], null);
  if (protection.publicationReferences > 0) return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_PUBLICATION_PROTECTED"], null);
  if (protection.activeReferences > 0) return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_ACTIVE_REFERENCE_PROTECTED"], null);
  if (protection.retainedChildReferences > 0) return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_PARENT_REQUIRED_BY_DERIVATIVE"], null);
  if (object.kind === "RIGHTS_EVIDENCE" || protection.rightsEvidenceReferences > 0) return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_RIGHTS_EVIDENCE_PROTECTED"], null);
  if (object.kind === "DERIVATIVE" && !object.reproducible) return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_DERIVATIVE_NOT_REPRODUCIBLE"], null);
  const terminalAt = object.terminalAt;
  if (terminalAt === null) return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_DATA_INCOMPLETE"], null);
  const rule = policy.rules[object.kind];
  const earliestActionAt = addMs(terminalAt, rule.retentionMs + rule.graceMs);
  if (evaluatedAt < earliestActionAt) return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_RETENTION_NOT_REACHED"], earliestActionAt);
  if (rule.disposition === "REVIEW_ONLY") return candidateFrom(object, policy, evaluatedAt, "REVIEW", ["GC_ORIGINAL_REVIEW_ONLY"], earliestActionAt);
  if (rule.disposition === "RETAIN_INDEFINITELY") return candidateFrom(object, policy, evaluatedAt, "PROTECTED", ["GC_RIGHTS_EVIDENCE_PROTECTED"], null);
  return candidateFrom(object, policy, evaluatedAt, "ELIGIBLE", ["GC_ELIGIBLE_AFTER_RETENTION"], earliestActionAt);
}

function replaceBatchLimited(candidate: AssetGcCandidateV1): AssetGcCandidateV1 {
  const base = { ...candidate, decision: "REVIEW" as const, reasons: freeze([reason("GC_BATCH_BYTES_LIMIT")]) };
  const { contentHash: _ignored, ...withoutHash } = base;
  return freeze({ ...withoutHash, contentHash: hash(withoutHash as unknown as CanonicalValue) });
}

export function createAssetGcDryRunV1(input: Readonly<{
  workspaceId: string;
  cutoffAt: string;
  snapshots: readonly AssetGcObjectSnapshotV1[];
  policy?: AssetRetentionPolicyV1;
}>): AssetGcDryRunV1 {
  const workspaceId = text(input.workspaceId, "Asset GC dry-run workspaceId");
  const cutoffAt = instant(input.cutoffAt, "Asset GC dry-run cutoffAt");
  const policy = input.policy ?? assetRetentionPolicyV1;
  if (!Array.isArray(input.snapshots) || input.snapshots.length > policy.maxCandidatesPerBatch) return invalid("Asset GC dry-run exceeds 100 candidates.");
  const objectIds = new Set<string>();
  const ordered = input.snapshots.map((snapshot) => {
    if (snapshot.object.workspaceId !== workspaceId || objectIds.has(snapshot.object.objectId)) return invalid("Asset GC dry-run objects must be unique and Workspace-scoped.");
    objectIds.add(snapshot.object.objectId);
    return evaluateAssetGcCandidateV1(snapshot, cutoffAt, policy);
  }).sort((left, right) =>
    (left.earliestActionAt ?? "9999").localeCompare(right.earliestActionAt ?? "9999") ||
    left.kind.localeCompare(right.kind) ||
    left.objectId.localeCompare(right.objectId));
  let selectedBytes = 0;
  const candidates = freeze(ordered.map((candidate) => {
    if (candidate.decision !== "ELIGIBLE") return candidate;
    if (selectedBytes + candidate.sizeBytes > policy.maxBytesPerBatch) return replaceBatchLimited(candidate);
    selectedBytes += candidate.sizeBytes;
    return candidate;
  }));
  const counts: Record<AssetGcDecision, number> = { ELIGIBLE: 0, PROTECTED: 0, REVIEW: 0 };
  for (const candidate of candidates) counts[candidate.decision] += 1;
  const payload = {
    schemaVersion: "asset-gc-dry-run.v1" as const,
    workspaceId,
    mode: "DRY_RUN" as const,
    policyId: policy.policyId,
    policyVersion: policy.policyVersion,
    policyHash: policy.contentHash,
    cutoffAt,
    candidates,
    counts: freeze(counts),
    eligibleBytes: selectedBytes,
  };
  const reportHash = hash(payload as unknown as CanonicalValue);
  return freeze({ ...payload, runId: `asset-gc-run.v1:${reportHash}`, reportHash });
}
