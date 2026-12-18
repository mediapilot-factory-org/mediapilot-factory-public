import { createHash } from "node:crypto";

import type { Asset, AssetProvenance } from "../asset/asset.js";
import { DomainError } from "../errors.js";
import { archiveVideoIntervalContainsV1, archiveVideoProbeDurationMsV1, normalizeArchiveVideoIntervalV1, type ArchiveVideoIntervalV1 } from "./archive-video-interval.js";
import {
  createAssetBinaryIdentityV1,
  rehydrateAssetIngestionDecisionV1,
  type AssetIngestionDecisionStatus,
  type AssetIngestionDecisionV1,
  type AssetIngestionReason,
  type AssetIngestionReasonCode,
} from "./asset-ingestion-policy.js";
import {
  rehydrateDirectAssetAcquisitionReceiptV1,
  rehydrateDirectImageInspectionReportV1,
  type DirectAssetAcquisitionReceiptV1,
  type DirectImageInspectionReportV1,
  type DirectImageObjectRefV1,
} from "./direct-image-acquisition.js";
import {
  assertRightsDecisionAllowsUse,
  normalizeRightsUseContextV1,
  publishRightsPolicyV1,
  recordHumanRightsDecisionV1,
  rightsHumanReviewCategories,
  validateRightsSourceProfileV1,
  type HumanRightsDecisionV1,
  type RightsDecisionV1,
  type RightsPolicyV1,
  type RightsRestriction,
  type RightsSourceProfileV1,
  type RightsUseContextV1,
} from "../rights/rights-policy.js";

type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

const sha256Pattern = /^[0-9a-f]{64}$/u;
const keySegmentPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const directPolicyPublishedAtV1 = "2026-08-30T00:00:00.000Z";
const directPolicyVersionV1 = "1.0.0";
const directPolicyAuthorityV1 = "mediapilot-direct-user-upload-policy-v1";

export const directUserUploadRightsEvidenceKindV1 =
  "USER_UPLOAD_RIGHTS_DECLARATION_V1" as const;

export const directUserUploadRightsBasesV1 = Object.freeze([
  "UPLOADER_IS_RIGHTSHOLDER",
  "AUTHORIZED_BY_RIGHTSHOLDER",
  "LICENSE_COVERS_DECLARED_USE",
] as const);

export type DirectUserUploadRightsBasisV1 =
  (typeof directUserUploadRightsBasesV1)[number];

export interface DirectUserUploadRightsDeclarationV1 {
  readonly basis: DirectUserUploadRightsBasisV1;
  readonly rightsHolder: string;
  readonly authorizationReference: string | null;
  readonly accepted: true;
  readonly perpetual: boolean;
  readonly validUntil: string | null;
  readonly restrictions: readonly RightsRestriction[];
}

export interface DirectImageCanonicalEvidenceRefV1 {
  readonly objectKey: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly contentHash: string;
}

export interface DirectUserUploadProvenanceEvidenceV1 {
  readonly source: Readonly<{ status: "KNOWN"; value: "USER_UPLOAD" }>;
  readonly sourceUrl: Readonly<{ status: "NOT_APPLICABLE"; value: null }>;
  readonly sourceIdentifier: Readonly<{ status: "KNOWN"; value: string }>;
  readonly occurredAt: Readonly<{ status: "KNOWN"; value: string }>;
  readonly author: Readonly<{ status: "KNOWN"; value: string }>;
}

export interface DirectUserUploadRightsEvidencePayloadV1 {
  readonly provisioningId: string;
  readonly evidenceId: string;
  readonly evidenceObjectKey: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly ingestionId: string;
  readonly assetId: string;
  readonly assetVersionId: string;
  readonly assetSha256: string;
  readonly sourceCategory: "USER_UPLOAD";
  readonly acquisitionReceipt: DirectImageCanonicalEvidenceRefV1;
  readonly inspectionReport: DirectImageCanonicalEvidenceRefV1;
  readonly quarantineObject: DirectImageObjectRefV1;
  readonly provenance: DirectUserUploadProvenanceEvidenceV1;
  readonly rightsDeclaration: DirectUserUploadRightsDeclarationV1;
  readonly decidedBy: string;
  readonly useContext: RightsUseContextV1;
  readonly policy: RightsPolicyV1;
  readonly sourceProfile: RightsSourceProfileV1;
  readonly humanDecisions: Readonly<{
    readonly search: HumanRightsDecisionV1;
    readonly renderPlanFreeze: HumanRightsDecisionV1;
  }>;
  readonly title: string;
  readonly tags: readonly string[];
  readonly entities: readonly string[];
  readonly authorizedVideoInterval?: ArchiveVideoIntervalV1;
  readonly provisioningRequestHash: string;
  readonly provisionedAt: string;
}

export interface DirectUserUploadRightsEvidenceV1 {
  readonly schemaVersion: "direct-user-upload-rights-evidence.v1";
  readonly payload: DirectUserUploadRightsEvidencePayloadV1;
  readonly payloadHash: string;
}

export interface DirectImageAssetIngestionDecisionV1 {
  readonly schemaVersion: "direct-image-asset-ingestion-decision.v1";
  readonly ingestionId: string;
  readonly assetVersionId: string;
  readonly workspaceId: string;
  readonly assetType: "IMAGE";
  readonly status: AssetIngestionDecisionStatus;
  readonly usable: boolean;
  readonly reasons: readonly AssetIngestionReason[];
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly detectedMimeType: string;
  readonly quarantineObjectKey: string;
  readonly destinationObjectKey: string | null;
  readonly binaryIdentity: string;
  readonly acquisitionReceiptRef: DirectImageCanonicalEvidenceRefV1;
  readonly inspectionReportRef: DirectImageCanonicalEvidenceRefV1;
  readonly inspectorVersion: string;
  readonly rightsDecisionId: string | null;
  readonly evaluatedAt: string;
  readonly decisionHash: string;
}

export interface DirectVideoAssetIngestionDecisionV1 extends Omit<DirectImageAssetIngestionDecisionV1,
  "schemaVersion" | "assetType" | "status" | "usable" | "destinationObjectKey" | "detectedMimeType" | "rightsDecisionId"> {
  readonly schemaVersion: "direct-video-asset-ingestion-decision.v1";
  readonly assetType: "VIDEO_CLIP";
  readonly status: "APPROVED";
  readonly usable: true;
  readonly destinationObjectKey: string;
  readonly detectedMimeType: "video/mp4";
  readonly rightsDecisionId: string;
  readonly renderPlanFreezeRightsDecisionId: string;
  readonly rightsEvidenceSha256: string;
  readonly authorizedVideoInterval: ArchiveVideoIntervalV1;
}

export type AssetCatalogIngestionDecisionV1 =
  | AssetIngestionDecisionV1
  | DirectImageAssetIngestionDecisionV1
  | DirectVideoAssetIngestionDecisionV1;

function invalid(message: string): never {
  throw new DomainError("ASSET_INGESTION_INVALID", message);
}

function canonical(value: CanonicalValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value)
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
    .join(",")}}`;
}

function hash(value: CanonicalValue): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

export function canonicalDirectUserUploadRightsEvidenceV1(value: unknown): string {
  return canonical(value as CanonicalValue);
}

export function hashDirectUserUploadRightsEvidenceV1(value: unknown): string {
  return hash(value as CanonicalValue);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function exactObject(value: unknown, keys: readonly string[], field: string): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).sort().join("|") !== [...keys].sort().join("|")
  ) {
    return invalid(`${field} properties are invalid.`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, maximum = 256): string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > maximum ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) return invalid(`${field} must be canonical bounded text.`);
  return value;
}

function sha256(value: unknown, field: string): string {
  return typeof value === "string" && sha256Pattern.test(value)
    ? value
    : invalid(`${field} must be a lowercase SHA-256.`);
}

function positiveInteger(value: unknown, field: string): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : invalid(`${field} must be a positive safe integer.`);
}

function instant(value: unknown, field: string): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    return invalid(`${field} must be canonical UTC.`);
  }
  return value;
}

function objectKey(value: unknown, field: string): string {
  const key = text(value, field, 1_024);
  if (
    key.startsWith("/") || key.endsWith("/") || key.includes("\\") || key.includes("//") ||
    key.split("/").some((segment) => segment === "." || segment === ".." || !keySegmentPattern.test(segment))
  ) return invalid(`${field} must be a canonical private object key.`);
  return key;
}

function sameCanonical(left: unknown, right: unknown): boolean {
  return canonical(left as CanonicalValue) === canonical(right as CanonicalValue);
}

export function normalizeDirectImageCatalogLabelsV1(
  value: readonly string[],
  field = "labels",
): readonly string[] {
  if (!Array.isArray(value) || value.length > 32) return invalid(`${field} must contain at most 32 labels.`);
  const normalized = value.map((item) => text(item, field, 128).toLocaleLowerCase("fr-FR")).sort();
  if (new Set(normalized).size !== normalized.length) return invalid(`${field} must contain unique labels.`);
  return Object.freeze(normalized);
}

function identityHash(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("\u0000"), "utf8").digest("hex").slice(0, 32);
}

export function createDirectImageAssetIdV1(input: Readonly<{
  workspaceId: string;
  ingestionId: string;
  assetVersionId: string;
  receiptContentHash: string;
}>): string {
  return `direct-image-asset-v1-${identityHash([
    text(input.workspaceId, "workspaceId"),
    text(input.ingestionId, "ingestionId"),
    text(input.assetVersionId, "assetVersionId"),
    sha256(input.receiptContentHash, "receiptContentHash"),
  ])}`;
}

export function createDirectUserUploadEvidenceIdV1(input: Readonly<{
  workspaceId: string;
  channelProfileId: string;
  ingestionId: string;
  assetVersionId: string;
  provisioningId: string;
}>): string {
  return `direct-user-upload-rights-v1-${identityHash([
    text(input.workspaceId, "workspaceId"),
    text(input.channelProfileId, "channelProfileId"),
    text(input.ingestionId, "ingestionId"),
    text(input.assetVersionId, "assetVersionId"),
    text(input.provisioningId, "provisioningId"),
  ])}`;
}

export function directUserUploadRightsEvidenceObjectKeyV1(input: Readonly<{
  workspaceId: string;
  assetId: string;
  assetVersionId: string;
  evidenceId: string;
}>): string {
  const workspaceId = text(input.workspaceId, "workspaceId");
  const assetId = text(input.assetId, "assetId");
  const assetVersionId = text(input.assetVersionId, "assetVersionId");
  const evidenceId = text(input.evidenceId, "evidenceId");
  return objectKey(
    `workspaces/${workspaceId}/assets/${assetId}/${assetVersionId}/rights-evidence/${evidenceId}.json`,
    "Rights evidence objectKey",
  );
}

export function directImageOriginalObjectKeyV1(input: Readonly<{
  workspaceId: string;
  assetId: string;
  assetVersionId: string;
}>): string {
  return objectKey(
    `workspaces/${text(input.workspaceId, "workspaceId")}/assets/${text(input.assetId, "assetId")}/versions/${text(input.assetVersionId, "assetVersionId")}/original`,
    "Direct IMAGE ORIGINAL objectKey",
  );
}

export function createDirectUserUploadProvenanceV1(input: Readonly<{
  ingestionId: string;
  receiptContentHash: string;
  completedAt: string;
  author: string;
}>): AssetProvenance {
  const ingestionId = text(input.ingestionId, "ingestionId");
  const receiptContentHash = sha256(input.receiptContentHash, "receiptContentHash");
  return Object.freeze({
    source: Object.freeze({ status: "KNOWN", value: "USER_UPLOAD" }),
    sourceUrl: Object.freeze({ status: "NOT_APPLICABLE", value: null }),
    sourceIdentifier: Object.freeze({
      status: "KNOWN",
      value: `direct-image-acquisition-v1:${ingestionId}:${receiptContentHash}`,
    }),
    occurredAt: Object.freeze({ status: "KNOWN", value: new Date(instant(input.completedAt, "completedAt")) }),
    author: Object.freeze({ status: "KNOWN", value: text(input.author, "author", 1_024) }),
  });
}

export function isDirectUserUploadProvenanceCompleteV1(provenance: AssetProvenance): boolean {
  return provenance.source.status === "KNOWN" && provenance.source.value === "USER_UPLOAD" &&
    provenance.sourceUrl.status === "NOT_APPLICABLE" && provenance.sourceUrl.value === null &&
    provenance.sourceIdentifier.status === "KNOWN" && provenance.sourceIdentifier.value !== null &&
    provenance.occurredAt.status === "KNOWN" && provenance.occurredAt.value instanceof Date &&
    Number.isFinite(provenance.occurredAt.value.getTime()) &&
    provenance.author.status === "KNOWN" && provenance.author.value !== null;
}

export function directUserUploadProvenanceEvidenceV1(
  provenance: AssetProvenance,
): DirectUserUploadProvenanceEvidenceV1 {
  if (!isDirectUserUploadProvenanceCompleteV1(provenance)) {
    return invalid("Direct USER_UPLOAD provenance is incomplete.");
  }
  return deepFreeze({
    source: { status: "KNOWN", value: "USER_UPLOAD" },
    sourceUrl: { status: "NOT_APPLICABLE", value: null },
    sourceIdentifier: { status: "KNOWN", value: provenance.sourceIdentifier.value! },
    occurredAt: { status: "KNOWN", value: provenance.occurredAt.value!.toISOString() },
    author: { status: "KNOWN", value: provenance.author.value! },
  });
}

export function createDirectUserUploadRightsPolicyV1(
  workspaceIdInput: string,
): Readonly<{ policy: RightsPolicyV1; sourceProfile: RightsSourceProfileV1 }> {
  const workspaceId = text(workspaceIdInput, "workspaceId");
  const workspaceIdentity = identityHash([workspaceId]);
  const sourceProfile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId: `direct-user-upload-source-profile-v1-${workspaceIdentity}`,
    profileVersion: directPolicyVersionV1,
    workspaceId,
    scope: "WORKSPACE",
    channelProfileId: null,
    sourceCategory: "USER_UPLOAD",
    status: "VALIDATED",
    defaultDecision: "REVIEW",
    requiredEvidenceKinds: [directUserUploadRightsEvidenceKindV1],
    requiredProvenanceFields: ["source", "sourceIdentifier", "occurredAt", "author"],
    restrictions: [],
    validatedBy: directPolicyAuthorityV1,
    validatedAt: directPolicyPublishedAtV1,
    validFrom: directPolicyPublishedAtV1,
    validUntil: null,
  });
  const policy = publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1",
    policyId: `direct-user-upload-rights-policy-v1-${workspaceIdentity}`,
    policyVersion: directPolicyVersionV1,
    workspaceId,
    status: "PUBLISHED",
    sourceProfiles: [sourceProfile],
    decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"],
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: directPolicyAuthorityV1,
    publishedAt: directPolicyPublishedAtV1,
  });
  return Object.freeze({ policy, sourceProfile });
}

export function createDirectUserUploadHumanDecisionIdV1(
  evidenceIdInput: string,
  purpose: "SEARCH" | "RENDER_PLAN_FREEZE",
): string {
  const evidenceId = text(evidenceIdInput, "evidenceId");
  return `direct-user-upload-human-${purpose.toLowerCase().replaceAll("_", "-")}-v1-${identityHash([evidenceId, purpose])}`;
}

export function createDirectUserUploadRightsDecisionIdV1(
  evidenceIdInput: string,
  purpose: "SEARCH" | "RENDER_PLAN_FREEZE",
): string {
  const evidenceId = text(evidenceIdInput, "evidenceId");
  return `direct-user-upload-rights-${purpose.toLowerCase().replaceAll("_", "-")}-v1-${identityHash([evidenceId, purpose])}`;
}

export function createDirectUserUploadProvisioningRequestHashV1(
  value: unknown,
): string {
  return hash(value as CanonicalValue);
}

function canonicalEvidenceRef(value: unknown, field: string): DirectImageCanonicalEvidenceRefV1 {
  const ref = exactObject(value, ["objectKey", "sha256", "sizeBytes", "contentHash"], field);
  return Object.freeze({
    objectKey: objectKey(ref.objectKey, `${field}.objectKey`),
    sha256: sha256(ref.sha256, `${field}.sha256`),
    sizeBytes: positiveInteger(ref.sizeBytes, `${field}.sizeBytes`),
    contentHash: sha256(ref.contentHash, `${field}.contentHash`),
  });
}

function quarantineRef(value: unknown, workspaceId: string): DirectImageObjectRefV1 {
  const ref = exactObject(value, ["objectKey", "sha256", "sizeBytes"], "quarantineObject");
  const key = objectKey(ref.objectKey, "quarantineObject.objectKey");
  if (!key.startsWith(`workspaces/${workspaceId}/quarantine/`)) {
    return invalid("quarantineObject escapes its Workspace namespace.");
  }
  return Object.freeze({
    objectKey: key,
    sha256: sha256(ref.sha256, "quarantineObject.sha256"),
    sizeBytes: positiveInteger(ref.sizeBytes, "quarantineObject.sizeBytes"),
  });
}

function normalizePolicy(policyInput: RightsPolicyV1): RightsPolicyV1 {
  const { contentHash, ...payload } = policyInput;
  const policy = publishRightsPolicyV1(payload);
  if (policy.contentHash !== contentHash) return invalid("Rights policy hash mismatch.");
  return policy;
}

function normalizeSourceProfile(profileInput: RightsSourceProfileV1): RightsSourceProfileV1 {
  const { contentHash, ...payload } = profileInput;
  const profile = validateRightsSourceProfileV1(payload);
  if (profile.contentHash !== contentHash) return invalid("Rights SourceProfile hash mismatch.");
  return profile;
}

function normalizeHumanDecision(decisionInput: HumanRightsDecisionV1): HumanRightsDecisionV1 {
  const { contentHash, ...payload } = decisionInput;
  const decision = recordHumanRightsDecisionV1(payload);
  if (decision.contentHash !== contentHash) return invalid("Human RightsDecision hash mismatch.");
  return decision;
}

export function normalizeDirectUserUploadRightsDeclarationV1(value: unknown): DirectUserUploadRightsDeclarationV1 {
  const declaration = exactObject(
    value,
    ["basis", "rightsHolder", "authorizationReference", "accepted", "perpetual", "validUntil", "restrictions"],
    "rightsDeclaration",
  );
  if (!directUserUploadRightsBasesV1.includes(declaration.basis as DirectUserUploadRightsBasisV1)) {
    return invalid("rightsDeclaration basis is invalid.");
  }
  if (declaration.accepted !== true || typeof declaration.perpetual !== "boolean") {
    return invalid("rightsDeclaration must be explicitly accepted and state its validity mode.");
  }
  const validUntil = declaration.validUntil === null ? null : instant(declaration.validUntil, "rightsDeclaration.validUntil");
  if ((declaration.perpetual && validUntil !== null) || (!declaration.perpetual && validUntil === null)) {
    return invalid("rightsDeclaration validity mode is inconsistent.");
  }
  if (!Array.isArray(declaration.restrictions)) return invalid("rightsDeclaration restrictions are invalid.");
  const authorizationReference = declaration.authorizationReference === null
    ? null
    : text(declaration.authorizationReference, "rightsDeclaration.authorizationReference", 1_024);
  if (declaration.basis !== "UPLOADER_IS_RIGHTSHOLDER" && authorizationReference === null) {
    return invalid("An authorization or license reference is required for this Rights basis.");
  }
  const normalizedRestrictions = recordHumanRightsDecisionV1({
    schemaVersion: "human-rights-decision.v1",
    decisionId: "direct-user-upload-declaration-validation",
    decisionVersion: "1.0.0",
    assetVersionId: "direct-user-upload-declaration-validation",
    workspaceId: "direct-user-upload-declaration-validation",
    channelProfileId: null,
    usePurpose: "SEARCH",
    useContext: { platform: "YOUTUBE", territory: "GLOBAL", transformations: [], attributionApplied: false },
    decision: "REVIEW",
    evidenceIds: [],
    restrictions: declaration.restrictions as readonly RightsRestriction[],
    decidedBy: directPolicyAuthorityV1,
    decidedAt: directPolicyPublishedAtV1,
    validFrom: directPolicyPublishedAtV1,
    validUntil,
  }).restrictions;
  return deepFreeze({
    basis: declaration.basis as DirectUserUploadRightsBasisV1,
    rightsHolder: text(declaration.rightsHolder, "rightsDeclaration.rightsHolder", 1_024),
    authorizationReference,
    accepted: true,
    perpetual: declaration.perpetual,
    validUntil,
    restrictions: normalizedRestrictions,
  });
}

function normalizeProvenanceEvidence(
  value: unknown,
  ingestionId: string,
  receiptContentHash: string,
): DirectUserUploadProvenanceEvidenceV1 {
  const provenance = exactObject(value, ["source", "sourceUrl", "sourceIdentifier", "occurredAt", "author"], "provenance");
  const source = exactObject(provenance.source, ["status", "value"], "provenance.source");
  const sourceUrl = exactObject(provenance.sourceUrl, ["status", "value"], "provenance.sourceUrl");
  const sourceIdentifier = exactObject(provenance.sourceIdentifier, ["status", "value"], "provenance.sourceIdentifier");
  const occurredAt = exactObject(provenance.occurredAt, ["status", "value"], "provenance.occurredAt");
  const author = exactObject(provenance.author, ["status", "value"], "provenance.author");
  const expectedIdentifier = `direct-image-acquisition-v1:${ingestionId}:${receiptContentHash}`;
  if (
    source.status !== "KNOWN" || source.value !== "USER_UPLOAD" ||
    sourceUrl.status !== "NOT_APPLICABLE" || sourceUrl.value !== null ||
    sourceIdentifier.status !== "KNOWN" || sourceIdentifier.value !== expectedIdentifier ||
    occurredAt.status !== "KNOWN" || author.status !== "KNOWN"
  ) return invalid("Direct USER_UPLOAD provenance evidence is invalid.");
  return deepFreeze({
    source: { status: "KNOWN", value: "USER_UPLOAD" },
    sourceUrl: { status: "NOT_APPLICABLE", value: null },
    sourceIdentifier: { status: "KNOWN", value: expectedIdentifier },
    occurredAt: { status: "KNOWN", value: instant(occurredAt.value, "provenance.occurredAt.value") },
    author: { status: "KNOWN", value: text(author.value, "provenance.author.value", 1_024) },
  });
}

function normalizeEvidencePayload(value: unknown): DirectUserUploadRightsEvidencePayloadV1 {
  const hasVideo = value !== null && typeof value === "object" && Object.hasOwn(value, "authorizedVideoInterval");
  const payload = exactObject(value, [
    "provisioningId", "evidenceId", "evidenceObjectKey", "workspaceId", "channelProfileId", "ingestionId",
    "assetId", "assetVersionId", "assetSha256", "sourceCategory", "acquisitionReceipt", "inspectionReport",
    "quarantineObject", "provenance", "rightsDeclaration", "decidedBy", "useContext", "policy", "sourceProfile",
    "humanDecisions", "title", "tags", "entities", "provisioningRequestHash", "provisionedAt",
    ...(hasVideo ? ["authorizedVideoInterval"] : []),
  ], "Direct USER_UPLOAD Rights evidence payload");
  const workspaceId = text(payload.workspaceId, "workspaceId");
  const channelProfileId = text(payload.channelProfileId, "channelProfileId");
  const ingestionId = text(payload.ingestionId, "ingestionId");
  const assetId = text(payload.assetId, "assetId");
  const assetVersionId = text(payload.assetVersionId, "assetVersionId");
  const provisioningId = text(payload.provisioningId, "provisioningId");
  const evidenceId = text(payload.evidenceId, "evidenceId");
  const acquisitionReceipt = canonicalEvidenceRef(payload.acquisitionReceipt, "acquisitionReceipt");
  const inspectionReport = canonicalEvidenceRef(payload.inspectionReport, "inspectionReport");
  const policy = normalizePolicy(payload.policy as RightsPolicyV1);
  const sourceProfile = normalizeSourceProfile(payload.sourceProfile as RightsSourceProfileV1);
  const human = exactObject(payload.humanDecisions, ["search", "renderPlanFreeze"], "humanDecisions");
  const search = normalizeHumanDecision(human.search as HumanRightsDecisionV1);
  const renderPlanFreeze = normalizeHumanDecision(human.renderPlanFreeze as HumanRightsDecisionV1);
  const useContext = normalizeRightsUseContextV1(payload.useContext as RightsUseContextV1);
  const rightsDeclaration = normalizeDirectUserUploadRightsDeclarationV1(payload.rightsDeclaration);
  const decidedBy = text(payload.decidedBy, "decidedBy");
  const provisionedAt = instant(payload.provisionedAt, "provisionedAt");
  const evidenceObjectKey = objectKey(payload.evidenceObjectKey, "evidenceObjectKey");
  const expectedEvidenceId = createDirectUserUploadEvidenceIdV1({
    workspaceId, channelProfileId, ingestionId, assetVersionId, provisioningId,
  });
  const expectedObjectKey = directUserUploadRightsEvidenceObjectKeyV1({ workspaceId, assetId, assetVersionId, evidenceId });
  if (
    payload.sourceCategory !== "USER_UPLOAD" ||
    evidenceId !== expectedEvidenceId ||
    evidenceObjectKey !== expectedObjectKey ||
    policy.workspaceId !== workspaceId ||
    sourceProfile.workspaceId !== workspaceId ||
    sourceProfile.sourceCategory !== "USER_UPLOAD" ||
    !policy.sourceProfiles.some((candidate) => candidate.contentHash === sourceProfile.contentHash)
  ) return invalid("Rights evidence policy or identity is inconsistent.");
  const decisions = [search, renderPlanFreeze] as const;
  for (const decision of decisions) {
    if (
      decision.assetVersionId !== assetVersionId || decision.workspaceId !== workspaceId ||
      decision.channelProfileId !== channelProfileId || decision.decision !== "ALLOW" ||
      decision.decidedBy !== decidedBy || decision.decidedAt !== provisionedAt || decision.validFrom !== provisionedAt ||
      decision.evidenceIds.length !== 1 || decision.evidenceIds[0] !== evidenceId ||
      !sameCanonical(decision.useContext, useContext) ||
      decision.validUntil !== rightsDeclaration.validUntil ||
      !sameCanonical(decision.restrictions, rightsDeclaration.restrictions)
    ) return invalid("Human RightsDecision is inconsistent with its canonical evidence.");
  }
  if (search.usePurpose !== "SEARCH" || renderPlanFreeze.usePurpose !== "RENDER_PLAN_FREEZE") {
    return invalid("Both exact human Rights purposes are required.");
  }
  const provenance = normalizeProvenanceEvidence(payload.provenance, ingestionId, acquisitionReceipt.contentHash);
  const quarantineObject = quarantineRef(payload.quarantineObject, workspaceId);
  if (
    payload.assetSha256 !== quarantineObject.sha256 ||
    assetId !== createDirectImageAssetIdV1({ workspaceId, ingestionId, assetVersionId, receiptContentHash: acquisitionReceipt.contentHash }) ||
    quarantineObject.objectKey !== `workspaces/${workspaceId}/quarantine/${ingestionId}/image` ||
    acquisitionReceipt.objectKey !== `workspaces/${workspaceId}/quarantine/${ingestionId}/acquisition-receipt.v1.json` ||
    inspectionReport.objectKey !== `workspaces/${workspaceId}/quarantine/${ingestionId}/inspection-report.v1.json` ||
    search.decisionId !== createDirectUserUploadHumanDecisionIdV1(evidenceId, "SEARCH") ||
    renderPlanFreeze.decisionId !== createDirectUserUploadHumanDecisionIdV1(evidenceId, "RENDER_PLAN_FREEZE")
  ) return invalid("Rights evidence direct identities are inconsistent.");
  if (provenance.occurredAt.value > provisionedAt || rightsDeclaration.validUntil !== null && rightsDeclaration.validUntil <= provisionedAt) {
    return invalid("Rights evidence timestamps are inconsistent.");
  }
  return deepFreeze({
    provisioningId, evidenceId, evidenceObjectKey, workspaceId, channelProfileId, ingestionId, assetId, assetVersionId,
    assetSha256: sha256(payload.assetSha256, "assetSha256"), sourceCategory: "USER_UPLOAD",
    acquisitionReceipt, inspectionReport, quarantineObject, provenance, rightsDeclaration, decidedBy, useContext,
    policy, sourceProfile, humanDecisions: { search, renderPlanFreeze },
    title: text(payload.title, "title", 256),
    tags: normalizeDirectImageCatalogLabelsV1(payload.tags as readonly string[], "tags"),
    entities: normalizeDirectImageCatalogLabelsV1(payload.entities as readonly string[], "entities"),
    ...(hasVideo ? { authorizedVideoInterval: normalizeArchiveVideoIntervalV1(payload.authorizedVideoInterval) } : {}),
    provisioningRequestHash: sha256(payload.provisioningRequestHash, "provisioningRequestHash"),
    provisionedAt,
  });
}

export function createDirectUserUploadRightsEvidenceV1(
  input: DirectUserUploadRightsEvidencePayloadV1,
): DirectUserUploadRightsEvidenceV1 {
  const payload = normalizeEvidencePayload(input);
  return deepFreeze({
    schemaVersion: "direct-user-upload-rights-evidence.v1",
    payload,
    payloadHash: hash(payload as unknown as CanonicalValue),
  });
}

export function rehydrateDirectUserUploadRightsEvidenceV1(
  input: DirectUserUploadRightsEvidenceV1,
): DirectUserUploadRightsEvidenceV1 {
  exactObject(input, ["schemaVersion", "payload", "payloadHash"], "Direct USER_UPLOAD Rights evidence");
  if (input.schemaVersion !== "direct-user-upload-rights-evidence.v1") {
    return invalid("Direct USER_UPLOAD Rights evidence schema is invalid.");
  }
  const normalized = createDirectUserUploadRightsEvidenceV1(input.payload);
  if (normalized.payloadHash !== input.payloadHash) return invalid("Direct USER_UPLOAD Rights evidence payload hash mismatch.");
  return normalized;
}

const directReasonExplanations: Readonly<Partial<Record<AssetIngestionReasonCode, string>>> = Object.freeze({
  ASSET_INGEST_ALLOWED: "The verified direct acquisition, content inspection, provenance and exact rights gate all passed.",
  ASSET_INGEST_PROVENANCE_REQUIRED: "Complete provenance is required before an Asset becomes usable.",
  ASSET_INGEST_RIGHTS_NOT_ELIGIBLE: "A current exact RightsDecision ALLOW is required before use.",
});

function directReason(code: keyof typeof directReasonExplanations): AssetIngestionReason {
  return Object.freeze({ code, explanation: directReasonExplanations[code]! });
}

function decisionRef(value: DirectImageCanonicalEvidenceRefV1, field: string): DirectImageCanonicalEvidenceRefV1 {
  return canonicalEvidenceRef(value, field);
}

function decisionPayload(
  decision: Omit<DirectImageAssetIngestionDecisionV1 | DirectVideoAssetIngestionDecisionV1, "decisionHash">,
): CanonicalValue {
  return decision as unknown as CanonicalValue;
}

export function evaluateDirectImageAssetIngestionV1(input: Readonly<{
  receipt: DirectAssetAcquisitionReceiptV1;
  acquisitionReceiptObject: DirectImageCanonicalEvidenceRefV1;
  report: DirectImageInspectionReportV1;
  inspectionReportObject: DirectImageCanonicalEvidenceRefV1;
  asset: Asset;
  assetVersionId: string;
  destinationObjectKey: string;
  provenanceComplete: boolean;
  rightsDecision: RightsDecisionV1 | null;
  rightsContext: Readonly<{
    channelProfileId: string;
    useContext: RightsUseContextV1;
    evaluatedAt: string;
  }>;
}>): DirectImageAssetIngestionDecisionV1 {
  const receipt = rehydrateDirectAssetAcquisitionReceiptV1(input.receipt);
  const report = rehydrateDirectImageInspectionReportV1(input.report);
  const receiptRef = decisionRef(input.acquisitionReceiptObject, "acquisitionReceiptRef");
  const reportRef = decisionRef(input.inspectionReportObject, "inspectionReportRef");
  const evaluatedAt = instant(input.rightsContext.evaluatedAt, "evaluatedAt");
  const useContext = normalizeRightsUseContextV1(input.rightsContext.useContext);
  const assetVersionId = text(input.assetVersionId, "assetVersionId");
  const destinationObjectKey = objectKey(input.destinationObjectKey, "destinationObjectKey");
  if (
    receipt.acquisitionKind !== "USER_UPLOAD" || report.status !== "PASSED" || report.parserStatus !== "VALID" ||
    report.malware.status !== "CLEAN" || report.detectedMimeType === null || report.dimensions === null ||
    Object.values(report.flags).some((flag) => flag) || report.reasons.length !== 0 ||
    receipt.workspaceId !== report.workspaceId || receipt.ingestionId !== report.ingestionId ||
    receipt.assetVersionId !== report.assetVersionId || receipt.assetVersionId !== assetVersionId ||
    !sameCanonical(receipt.quarantineObject, report.quarantineObject) ||
    report.inspectedAt < receipt.completedAt || report.inspectedAt > evaluatedAt ||
    receiptRef.objectKey !== `workspaces/${receipt.workspaceId}/quarantine/${receipt.ingestionId}/acquisition-receipt.v1.json` ||
    reportRef.objectKey !== `workspaces/${receipt.workspaceId}/quarantine/${receipt.ingestionId}/inspection-report.v1.json` ||
    receiptRef.contentHash !== receipt.contentHash || reportRef.contentHash !== report.contentHash ||
    input.asset.workspaceId !== receipt.workspaceId || input.asset.assetType !== "IMAGE" ||
    input.asset.metadata.sha256 !== receipt.quarantineObject.sha256 ||
    input.asset.metadata.sizeBytes !== receipt.quarantineObject.sizeBytes ||
    input.asset.metadata.mimeType !== report.detectedMimeType ||
    !sameCanonical(input.asset.metadata.dimensions, report.dimensions) || input.asset.metadata.durationMs !== null ||
    input.asset.metadata.objectKey !== destinationObjectKey ||
    !destinationObjectKey.startsWith(`workspaces/${receipt.workspaceId}/assets/${input.asset.id}/`)
  ) return invalid("Direct IMAGE authority cannot produce an ingestion decision for this AssetVersion.");

  let status: AssetIngestionDecisionStatus = "APPROVED";
  const reasons: AssetIngestionReason[] = [];
  if (!input.provenanceComplete || !isDirectUserUploadProvenanceCompleteV1(input.asset.provenance)) {
    status = "REVIEW";
    reasons.push(directReason("ASSET_INGEST_PROVENANCE_REQUIRED"));
  }
  if (input.rightsDecision === null) {
    status = "REVIEW";
    reasons.push(directReason("ASSET_INGEST_RIGHTS_NOT_ELIGIBLE"));
  } else if (
    input.rightsDecision.assetId !== input.asset.id ||
    input.rightsDecision.assetVersionId !== assetVersionId ||
    input.rightsDecision.assetSha256 !== receipt.quarantineObject.sha256
  ) {
    return invalid("SEARCH RightsDecision does not bind the direct AssetVersion exactly.");
  } else {
    try {
      assertRightsDecisionAllowsUse({
        decision: input.rightsDecision,
        assetVersionId,
        workspaceId: receipt.workspaceId,
        channelProfileId: text(input.rightsContext.channelProfileId, "channelProfileId"),
        usePurpose: "SEARCH",
        useContext,
        at: evaluatedAt,
      });
    } catch (error) {
      if (error instanceof DomainError && error.code === "RIGHTS_NOT_ELIGIBLE") {
        status = "REVIEW";
        reasons.push(directReason("ASSET_INGEST_RIGHTS_NOT_ELIGIBLE"));
      } else throw error;
    }
  }
  if (status === "APPROVED") reasons.push(directReason("ASSET_INGEST_ALLOWED"));
  const payload: Omit<DirectImageAssetIngestionDecisionV1, "decisionHash"> = {
    schemaVersion: "direct-image-asset-ingestion-decision.v1",
    ingestionId: receipt.ingestionId,
    assetVersionId,
    workspaceId: receipt.workspaceId,
    assetType: "IMAGE",
    status,
    usable: status === "APPROVED",
    reasons: Object.freeze(reasons),
    sha256: receipt.quarantineObject.sha256,
    sizeBytes: receipt.quarantineObject.sizeBytes,
    detectedMimeType: report.detectedMimeType,
    quarantineObjectKey: receipt.quarantineObject.objectKey,
    destinationObjectKey: status === "APPROVED" ? destinationObjectKey : null,
    binaryIdentity: createAssetBinaryIdentityV1(receipt.workspaceId, receipt.quarantineObject.sha256),
    acquisitionReceiptRef: receiptRef,
    inspectionReportRef: reportRef,
    inspectorVersion: report.inspectorVersion,
    rightsDecisionId: input.rightsDecision?.decisionId ?? null,
    evaluatedAt,
  };
  return deepFreeze({ ...payload, decisionHash: hash(decisionPayload(payload)) });
}

export function rehydrateDirectImageAssetIngestionDecisionV1(
  input: DirectImageAssetIngestionDecisionV1,
): DirectImageAssetIngestionDecisionV1 {
  const root = exactObject(input, [
    "schemaVersion", "ingestionId", "assetVersionId", "workspaceId", "assetType", "status", "usable", "reasons",
    "sha256", "sizeBytes", "detectedMimeType", "quarantineObjectKey", "destinationObjectKey", "binaryIdentity",
    "acquisitionReceiptRef", "inspectionReportRef", "inspectorVersion", "rightsDecisionId", "evaluatedAt", "decisionHash",
  ], "Direct IMAGE ingestion decision");
  if (
    root.schemaVersion !== "direct-image-asset-ingestion-decision.v1" || root.assetType !== "IMAGE" ||
    !["APPROVED", "REVIEW", "QUARANTINED", "REJECTED"].includes(root.status as string) ||
    typeof root.usable !== "boolean" || !Array.isArray(root.reasons)
  ) return invalid("Direct IMAGE ingestion decision enums are invalid.");
  const workspaceId = text(root.workspaceId, "workspaceId");
  const status = root.status as AssetIngestionDecisionStatus;
  const usable = root.usable as boolean;
  const destinationObjectKey = root.destinationObjectKey === null ? null : objectKey(root.destinationObjectKey, "destinationObjectKey");
  if ((status === "APPROVED") !== usable || (status === "APPROVED") !== (destinationObjectKey !== null)) {
    return invalid("Direct IMAGE ingestion usability is inconsistent.");
  }
  const reasons = Object.freeze((root.reasons as unknown[]).map((entry) => {
    const reason = exactObject(entry, ["code", "explanation"], "Direct IMAGE ingestion reason");
    const explanation = directReasonExplanations[reason.code as AssetIngestionReasonCode];
    if (explanation === undefined || reason.explanation !== explanation) return invalid("Direct IMAGE ingestion reason is invalid.");
    return Object.freeze({ code: reason.code as AssetIngestionReasonCode, explanation });
  }));
  const payload: Omit<DirectImageAssetIngestionDecisionV1, "decisionHash"> = {
    schemaVersion: "direct-image-asset-ingestion-decision.v1",
    ingestionId: text(root.ingestionId, "ingestionId"),
    assetVersionId: text(root.assetVersionId, "assetVersionId"),
    workspaceId,
    assetType: "IMAGE",
    status,
    usable,
    reasons,
    sha256: sha256(root.sha256, "sha256"),
    sizeBytes: positiveInteger(root.sizeBytes, "sizeBytes"),
    detectedMimeType: text(root.detectedMimeType, "detectedMimeType", 255),
    quarantineObjectKey: objectKey(root.quarantineObjectKey, "quarantineObjectKey"),
    destinationObjectKey,
    binaryIdentity: text(root.binaryIdentity, "binaryIdentity"),
    acquisitionReceiptRef: canonicalEvidenceRef(root.acquisitionReceiptRef, "acquisitionReceiptRef"),
    inspectionReportRef: canonicalEvidenceRef(root.inspectionReportRef, "inspectionReportRef"),
    inspectorVersion: text(root.inspectorVersion, "inspectorVersion", 128),
    rightsDecisionId: root.rightsDecisionId === null ? null : text(root.rightsDecisionId, "rightsDecisionId"),
    evaluatedAt: instant(root.evaluatedAt, "evaluatedAt"),
  };
  if (payload.binaryIdentity !== createAssetBinaryIdentityV1(workspaceId, payload.sha256)) {
    return invalid("Direct IMAGE binary identity is invalid.");
  }
  if (
    !["image/png", "image/jpeg", "image/webp"].includes(payload.detectedMimeType) ||
    payload.quarantineObjectKey !== `workspaces/${workspaceId}/quarantine/${payload.ingestionId}/image` ||
    payload.acquisitionReceiptRef.objectKey !== `workspaces/${workspaceId}/quarantine/${payload.ingestionId}/acquisition-receipt.v1.json` ||
    payload.inspectionReportRef.objectKey !== `workspaces/${workspaceId}/quarantine/${payload.ingestionId}/inspection-report.v1.json` ||
    (destinationObjectKey !== null && !destinationObjectKey.startsWith(`workspaces/${workspaceId}/assets/`)) ||
    (status === "APPROVED" && (payload.rightsDecisionId === null || reasons.length !== 1 || reasons[0]?.code !== "ASSET_INGEST_ALLOWED")) ||
    (status !== "APPROVED" && (reasons.length === 0 || reasons.some((reason) => reason.code === "ASSET_INGEST_ALLOWED")))
  ) return invalid("Direct IMAGE ingestion approval or immutable references are inconsistent.");
  const decisionHash = sha256(root.decisionHash, "decisionHash");
  if (hash(decisionPayload(payload)) !== decisionHash) return invalid("Direct IMAGE ingestion decision hash mismatch.");
  return deepFreeze({ ...payload, decisionHash });
}

export function evaluateDirectVideoAssetIngestionV1(input: Readonly<{
  receipt: DirectAssetAcquisitionReceiptV1;
  report: DirectImageInspectionReportV1;
  evidence: DirectUserUploadRightsEvidenceV1;
  asset: Asset;
  searchRights: RightsDecisionV1;
  renderPlanFreezeRights: RightsDecisionV1;
}>): DirectVideoAssetIngestionDecisionV1 {
  const receipt = rehydrateDirectAssetAcquisitionReceiptV1(input.receipt);
  const report = rehydrateDirectImageInspectionReportV1(input.report);
  const evidence = rehydrateDirectUserUploadRightsEvidenceV1(input.evidence);
  const { authorizedVideoInterval: interval, ...authority } = evidence.payload;
  const probe = report.videoProbe;
  const { asset } = input;
  if (receipt.acquisitionKind !== "USER_UPLOAD" || probe === undefined || interval === undefined ||
    report.status !== "FAILED" || report.parserStatus !== "INVALID" || report.malware.status !== "CLEAN" ||
    report.reasons.length !== 1 || report.reasons[0] !== "UNSUPPORTED_IMAGE_FORMAT" ||
    report.workspaceId !== receipt.workspaceId || report.ingestionId !== receipt.ingestionId ||
    report.assetVersionId !== receipt.assetVersionId || !sameCanonical(report.quarantineObject, receipt.quarantineObject) ||
    report.inspectedAt < receipt.completedAt || report.inspectedAt > authority.provisionedAt ||
    authority.workspaceId !== receipt.workspaceId || authority.ingestionId !== receipt.ingestionId ||
    authority.assetVersionId !== receipt.assetVersionId || authority.assetId !== asset.id ||
    !sameCanonical(authority.quarantineObject, receipt.quarantineObject) ||
    authority.acquisitionReceipt.contentHash !== receipt.contentHash || authority.inspectionReport.contentHash !== report.contentHash ||
    asset.assetType !== "VIDEO_CLIP" || asset.workspaceId !== receipt.workspaceId ||
    asset.metadata.objectKey !== directImageOriginalObjectKeyV1({ workspaceId: receipt.workspaceId, assetId: asset.id, assetVersionId: receipt.assetVersionId }) ||
    asset.metadata.sha256 !== receipt.quarantineObject.sha256 || asset.metadata.sizeBytes !== receipt.quarantineObject.sizeBytes ||
    asset.metadata.mimeType !== probe.mimeType || asset.metadata.durationMs !== archiveVideoProbeDurationMsV1(probe) ||
    !sameCanonical(asset.metadata.dimensions, { width: probe.width, height: probe.height }) ||
    interval.endMs > asset.metadata.durationMs || !isDirectUserUploadProvenanceCompleteV1(asset.provenance) ||
    !sameCanonical(authority.provenance, directUserUploadProvenanceEvidenceV1(asset.provenance)) || !authority.useContext.attributionApplied) {
    return invalid("Archive video admission requires the exact CLEAN B1 observation, bounded rights interval, and catalogued source.");
  }
  const rightsEvidenceSha256 = hash(evidence as unknown as CanonicalValue);
  for (const [purpose, decision] of [["SEARCH", input.searchRights], ["RENDER_PLAN_FREEZE", input.renderPlanFreezeRights]] as const) {
    if (decision.assetId !== asset.id || decision.assetSha256 !== asset.metadata.sha256 ||
      decision.decisionId !== createDirectUserUploadRightsDecisionIdV1(authority.evidenceId, purpose) ||
      !decision.evidenceRefs.some((entry) => entry.evidenceId === authority.evidenceId &&
        entry.contentHash === rightsEvidenceSha256 && entry.status === "VERIFIED")) {
      return invalid("Archive video rights do not bind the exact interval evidence and source checksum.");
    }
    assertRightsDecisionAllowsUse({ decision, assetVersionId: receipt.assetVersionId, workspaceId: receipt.workspaceId,
      channelProfileId: authority.channelProfileId, usePurpose: purpose, useContext: authority.useContext, at: authority.provisionedAt });
  }
  const payload = {
    schemaVersion: "direct-video-asset-ingestion-decision.v1" as const,
    ingestionId: receipt.ingestionId, assetVersionId: receipt.assetVersionId, workspaceId: receipt.workspaceId,
    assetType: "VIDEO_CLIP" as const, status: "APPROVED" as const, usable: true as const,
    reasons: [directReason("ASSET_INGEST_ALLOWED")], sha256: asset.metadata.sha256, sizeBytes: asset.metadata.sizeBytes,
    detectedMimeType: "video/mp4" as const, quarantineObjectKey: receipt.quarantineObject.objectKey,
    destinationObjectKey: asset.metadata.objectKey, binaryIdentity: createAssetBinaryIdentityV1(receipt.workspaceId, asset.metadata.sha256),
    acquisitionReceiptRef: authority.acquisitionReceipt, inspectionReportRef: authority.inspectionReport,
    inspectorVersion: report.inspectorVersion, rightsDecisionId: input.searchRights.decisionId,
    renderPlanFreezeRightsDecisionId: input.renderPlanFreezeRights.decisionId, rightsEvidenceSha256,
    authorizedVideoInterval: interval, evaluatedAt: authority.provisionedAt,
  };
  return deepFreeze({ ...payload, decisionHash: hash(decisionPayload(payload)) });
}

export function archiveVideoAdmissionAllowsUseV1(
  decision: AssetCatalogIngestionDecisionV1 | null,
  rights: RightsDecisionV1 | null,
  interval: ArchiveVideoIntervalV1,
): boolean {
  if (decision?.schemaVersion !== "direct-video-asset-ingestion-decision.v1" || rights === null || rights.decision !== "ALLOW" ||
    rights.workspaceId !== decision.workspaceId || rights.assetVersionId !== decision.assetVersionId || rights.assetSha256 !== decision.sha256 ||
    !archiveVideoIntervalContainsV1(decision.authorizedVideoInterval, interval)) return false;
  const expected = rights.usePurpose === "SEARCH" ? decision.rightsDecisionId :
    rights.usePurpose === "RENDER_PLAN_FREEZE" ? decision.renderPlanFreezeRightsDecisionId : null;
  return rights.decisionId === expected && rights.evidenceRefs.some((entry) =>
    entry.contentHash === decision.rightsEvidenceSha256 && entry.status === "VERIFIED");
}

function rehydrateDirectVideoAssetIngestionDecisionV1(input: DirectVideoAssetIngestionDecisionV1): DirectVideoAssetIngestionDecisionV1 {
  const source = exactObject(input, ["schemaVersion", "ingestionId", "assetVersionId", "workspaceId", "assetType", "status", "usable", "reasons",
    "sha256", "sizeBytes", "detectedMimeType", "quarantineObjectKey", "destinationObjectKey", "binaryIdentity", "acquisitionReceiptRef",
    "inspectionReportRef", "inspectorVersion", "rightsDecisionId", "renderPlanFreezeRightsDecisionId", "rightsEvidenceSha256",
    "authorizedVideoInterval", "evaluatedAt", "decisionHash"], "Direct archive video ingestion decision");
  const workspaceId = text(source.workspaceId, "workspaceId");
  const ingestionId = text(source.ingestionId, "ingestionId");
  const binarySha256 = sha256(source.sha256, "sha256");
  const payload = {
    schemaVersion: "direct-video-asset-ingestion-decision.v1" as const,
    ingestionId, assetVersionId: text(source.assetVersionId, "assetVersionId"), workspaceId,
    assetType: "VIDEO_CLIP" as const, status: "APPROVED" as const, usable: true as const,
    reasons: [directReason("ASSET_INGEST_ALLOWED")], sha256: binarySha256, sizeBytes: positiveInteger(source.sizeBytes, "sizeBytes"),
    detectedMimeType: "video/mp4" as const, quarantineObjectKey: objectKey(source.quarantineObjectKey, "quarantineObjectKey"),
    destinationObjectKey: objectKey(source.destinationObjectKey, "destinationObjectKey"), binaryIdentity: createAssetBinaryIdentityV1(workspaceId, binarySha256),
    acquisitionReceiptRef: canonicalEvidenceRef(source.acquisitionReceiptRef, "acquisitionReceiptRef"),
    inspectionReportRef: canonicalEvidenceRef(source.inspectionReportRef, "inspectionReportRef"),
    inspectorVersion: text(source.inspectorVersion, "inspectorVersion", 128), rightsDecisionId: text(source.rightsDecisionId, "rightsDecisionId"),
    renderPlanFreezeRightsDecisionId: text(source.renderPlanFreezeRightsDecisionId, "renderPlanFreezeRightsDecisionId"),
    rightsEvidenceSha256: sha256(source.rightsEvidenceSha256, "rightsEvidenceSha256"),
    authorizedVideoInterval: normalizeArchiveVideoIntervalV1(source.authorizedVideoInterval), evaluatedAt: instant(source.evaluatedAt, "evaluatedAt"),
  };
  const decisionHash = hash(decisionPayload(payload));
  if (!sameCanonical(input, { ...payload, decisionHash }) ||
    payload.quarantineObjectKey !== `workspaces/${workspaceId}/quarantine/${ingestionId}/image` ||
    payload.acquisitionReceiptRef.objectKey !== `workspaces/${workspaceId}/quarantine/${ingestionId}/acquisition-receipt.v1.json` ||
    payload.inspectionReportRef.objectKey !== `workspaces/${workspaceId}/quarantine/${ingestionId}/inspection-report.v1.json` ||
    !payload.destinationObjectKey.startsWith(`workspaces/${workspaceId}/assets/`)) return invalid("Archive video ingestion decision evidence is inconsistent.");
  return deepFreeze({ ...payload, decisionHash });
}

export function rehydrateAssetCatalogIngestionDecisionV1(
  input: AssetCatalogIngestionDecisionV1,
): AssetCatalogIngestionDecisionV1 {
  if (input.schemaVersion === "direct-image-asset-ingestion-decision.v1") {
    return rehydrateDirectImageAssetIngestionDecisionV1(input);
  }
  if (input.schemaVersion === "direct-video-asset-ingestion-decision.v1") return rehydrateDirectVideoAssetIngestionDecisionV1(input);
  return rehydrateAssetIngestionDecisionV1(input);
}
