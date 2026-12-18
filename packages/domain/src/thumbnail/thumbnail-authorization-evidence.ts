import type { Asset } from "../asset/asset.js";
import {
  directUserUploadRightsEvidenceKindV1, rehydrateDirectUserUploadRightsEvidenceV1,
  type DirectImageCanonicalEvidenceRefV1, type DirectUserUploadRightsEvidenceV1,
} from "../asset-ingestion/direct-image-provisioning.js";
import {
  assertRightsDecisionAllowsUse, evaluateAssetRightsV1, normalizeRightsUseContextV1,
  publishRightsPolicyV1, recordHumanRightsDecisionV1, validateRightsSourceProfileV1,
  type HumanRightsDecisionV1, type RightsDecisionV1, type RightsEvidenceV1,
  type RightsPolicyV1, type RightsRestriction, type RightsSourceProfileV1, type RightsUseContextV1,
} from "../rights/rights-policy.js";
import { rehydrateThumbnailPresentationProfileV1, type ThumbnailPresentationProfileV1 } from "./thumbnail-presentation-profile.js";
import {
  canonicalThumbnailAuthorityV1, freezeThumbnailData, hashThumbnailAuthorityV1, invalidThumbnailAuthority,
  thumbnailInstant, thumbnailKey, thumbnailRecord, thumbnailSame, thumbnailSha, thumbnailText,
} from "./thumbnail-authority-json.js";

export interface ThumbnailAuthorizationEvidencePayloadV1 {
  readonly slotId: string;
  readonly evidenceId: string;
  readonly provisioningId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly assetId: string;
  readonly assetVersionId: string;
  readonly assetSha256: string;
  readonly parent: DirectImageCanonicalEvidenceRefV1 & Readonly<{ evidenceId: string; provisionedAt: string }>;
  readonly presentationProfileId: string;
  readonly presentationProfileHash: string;
  readonly useContext: RightsUseContextV1;
  readonly actorId: string;
  readonly correlationId: string;
  readonly acceptance: Readonly<{ usePurpose: "THUMBNAIL_COMPOSITION"; accepted: true; justification: string }>;
  readonly inheritedRestrictions: readonly RightsRestriction[];
  readonly inheritedValidUntil: string | null;
  readonly humanDecision: HumanRightsDecisionV1;
  readonly policy: RightsPolicyV1;
  readonly sourceProfile: RightsSourceProfileV1;
  readonly legalAt: string;
  readonly requestHash: string;
}
export interface ThumbnailAuthorizationEvidenceV1 {
  readonly schemaVersion: "thumbnail-authorization-evidence.v1";
  readonly payload: ThumbnailAuthorizationEvidencePayloadV1;
  readonly payloadHash: string;
}
export interface CreateThumbnailAuthorizationEvidenceV1Input {
  readonly parent: DirectUserUploadRightsEvidenceV1;
  readonly parentObject: DirectImageCanonicalEvidenceRefV1;
  readonly presentation: ThumbnailPresentationProfileV1;
  readonly provisioningId: string;
  readonly actorId: string;
  readonly correlationId: string;
  readonly justification: string;
  readonly legalAt: string;
  readonly policy: RightsPolicyV1;
  readonly sourceProfile: RightsSourceProfileV1;
}

export function thumbnailAuthorizationSlotV1(input: Readonly<{ workspaceId: string; channelProfileId: string; assetVersionId: string; useContext: RightsUseContextV1 }>): string {
  return hashThumbnailAuthorityV1({ workspaceId: thumbnailText(input.workspaceId), channelProfileId: thumbnailText(input.channelProfileId), assetVersionId: thumbnailText(input.assetVersionId), usePurpose: "THUMBNAIL_COMPOSITION", useContext: normalizeRightsUseContextV1(input.useContext) });
}
export const thumbnailAuthorizationEvidenceIdV1 = (slot: string): string => `thumbnail-authorization-v1-${thumbnailSha(slot)}`;
export const thumbnailAuthorizationDecisionIdV1 = (slot: string): string => `thumbnail-rights-v1-${thumbnailSha(slot)}`;
export function thumbnailAuthorizationObjectKeyV1(workspaceId: string, channelProfileId: string, slot: string): string {
  return thumbnailKey(`workspaces/${thumbnailText(workspaceId)}/channels/${thumbnailText(channelProfileId)}/thumbnail-authorizations/v1/${thumbnailSha(slot)}/evidence.json`);
}

/** Each source's transformation allow-list is checked separately: union must not widen it. */
export function assertThumbnailRestrictionsV1(restrictions: readonly RightsRestriction[], context: RightsUseContextV1): void {
  const allowed = restrictions.filter((item) => item.key === "TRANSFORMATION_ALLOWED").map((item) => item.value);
  if (restrictions.some((item) => {
    switch (item.key) {
      case "PLATFORM": return item.value !== context.platform;
      case "TERRITORY": return item.value !== context.territory;
      case "ATTRIBUTION_REQUIRED": return !context.attributionApplied;
      case "TRANSFORMATION_ALLOWED": return false;
      default: return true;
    }
  }) || (allowed.length > 0 && context.transformations.some((item) => !allowed.includes(item)))) invalidThumbnailAuthority("Thumbnail context does not satisfy inherited/source restrictions.");
}

function requestIdentity(payload: Omit<ThumbnailAuthorizationEvidencePayloadV1, "requestHash"> | ThumbnailAuthorizationEvidencePayloadV1): unknown {
  // Transport retries may have new provisioning/correlation ids. Neither can mint another slot.
  const { provisioningId: _p, correlationId: _c, policy: _policy, sourceProfile: _source, humanDecision: _human, legalAt: _time, ...rest } = payload;
  const { requestHash: _hash, ...semantic } = rest as typeof rest & { requestHash?: string };
  return semantic;
}

function inherited(parent: DirectUserUploadRightsEvidenceV1): Readonly<{ restrictions: readonly RightsRestriction[]; validUntil: string | null }> {
  const p = parent.payload;
  const restrictions = recordHumanRightsDecisionV1({ ...p.humanDecisions.search, restrictions: [...p.rightsDeclaration.restrictions, ...p.sourceProfile.restrictions, ...p.humanDecisions.search.restrictions, ...p.humanDecisions.renderPlanFreeze.restrictions].filter((item, index, all) => all.findIndex((other) => thumbnailSame(item, other)) === index) }).restrictions;
  const ceilings = [p.rightsDeclaration.validUntil, p.sourceProfile.validUntil, p.humanDecisions.search.validUntil, p.humanDecisions.renderPlanFreeze.validUntil].filter((time): time is string => time !== null).sort();
  return { restrictions, validUntil: ceilings[0] ?? null };
}

export function createThumbnailAuthorizationEvidenceV1(input: CreateThumbnailAuthorizationEvidenceV1Input): ThumbnailAuthorizationEvidenceV1 {
  const parent = rehydrateDirectUserUploadRightsEvidenceV1(JSON.parse(canonicalThumbnailAuthorityV1(input.parent)));
  const p = parent.payload;
  const presentation = rehydrateThumbnailPresentationProfileV1(JSON.parse(canonicalThumbnailAuthorityV1(input.presentation)));
  const useContext = normalizeRightsUseContextV1(p.useContext);
  if (presentation.workspaceId !== p.workspaceId || presentation.channelProfileId !== p.channelProfileId || !thumbnailSame(presentation.rightsUseContext, useContext)) invalidThumbnailAuthority("Thumbnail profile and B2 context/scope diverge.");
  if (input.parentObject.contentHash !== parent.payloadHash || input.parentObject.objectKey !== p.evidenceObjectKey) invalidThumbnailAuthority("Thumbnail parent content reference diverges.");
  const inheritedAuthority = inherited(parent);
  // Check the original groups separately as well as the canonical stored union.
  for (const group of [p.rightsDeclaration.restrictions, p.sourceProfile.restrictions, p.humanDecisions.search.restrictions, p.humanDecisions.renderPlanFreeze.restrictions]) assertThumbnailRestrictionsV1(group, useContext);
  const legalAt = thumbnailInstant(input.legalAt);
  if (legalAt < p.provisionedAt || legalAt < presentation.publishedAt || (inheritedAuthority.validUntil !== null && legalAt >= inheritedAuthority.validUntil)) invalidThumbnailAuthority("New thumbnail authorization exceeds parent/profile validity.");
  const slotId = thumbnailAuthorizationSlotV1({ ...p, useContext });
  const evidenceId = thumbnailAuthorizationEvidenceIdV1(slotId);
  const actorId = thumbnailText(input.actorId);
  const humanDecision = recordHumanRightsDecisionV1({ schemaVersion: "human-rights-decision.v1", decisionId: `thumbnail-human-v1-${slotId}`, decisionVersion: "1.0.0", assetVersionId: p.assetVersionId, workspaceId: p.workspaceId, channelProfileId: p.channelProfileId, usePurpose: "THUMBNAIL_COMPOSITION", useContext, decision: "ALLOW", evidenceIds: [p.evidenceId, evidenceId], restrictions: inheritedAuthority.restrictions, decidedBy: actorId, decidedAt: legalAt, validFrom: legalAt, validUntil: inheritedAuthority.validUntil });
  const payload = { slotId, evidenceId, provisioningId: thumbnailText(input.provisioningId), workspaceId: p.workspaceId, channelProfileId: p.channelProfileId, assetId: p.assetId, assetVersionId: p.assetVersionId, assetSha256: p.assetSha256, parent: { ...input.parentObject, evidenceId: p.evidenceId, provisionedAt: p.provisionedAt }, presentationProfileId: presentation.profileId, presentationProfileHash: presentation.contentHash, useContext, actorId, correlationId: thumbnailText(input.correlationId), acceptance: { usePurpose: "THUMBNAIL_COMPOSITION" as const, accepted: true as const, justification: thumbnailText(input.justification, 1024) }, inheritedRestrictions: inheritedAuthority.restrictions, inheritedValidUntil: inheritedAuthority.validUntil, humanDecision, policy: input.policy, sourceProfile: input.sourceProfile, legalAt };
  const result = { schemaVersion: "thumbnail-authorization-evidence.v1" as const, payload: { ...payload, requestHash: hashThumbnailAuthorityV1(requestIdentity(payload)) }, payloadHash: "" };
  return rehydrateThumbnailAuthorizationEvidenceV1({ ...result, payloadHash: hashThumbnailAuthorityV1(result.payload) });
}

export function rehydrateThumbnailAuthorizationEvidenceV1(value: unknown): ThumbnailAuthorizationEvidenceV1 {
  const envelope = thumbnailRecord(value, ["schemaVersion", "payload", "payloadHash"]);
  const raw = thumbnailRecord(envelope.payload, ["slotId", "evidenceId", "provisioningId", "workspaceId", "channelProfileId", "assetId", "assetVersionId", "assetSha256", "parent", "presentationProfileId", "presentationProfileHash", "useContext", "actorId", "correlationId", "acceptance", "inheritedRestrictions", "inheritedValidUntil", "humanDecision", "policy", "sourceProfile", "legalAt", "requestHash"]);
  if (envelope.schemaVersion !== "thumbnail-authorization-evidence.v1" || envelope.payloadHash !== hashThumbnailAuthorityV1(raw)) invalidThumbnailAuthority("Thumbnail authorization envelope hash/schema is invalid.");
  const p = raw as unknown as ThumbnailAuthorizationEvidencePayloadV1;
  for (const id of [p.provisioningId, p.workspaceId, p.channelProfileId, p.assetId, p.assetVersionId, p.presentationProfileId, p.actorId, p.correlationId]) thumbnailText(id);
  thumbnailSha(p.assetSha256); thumbnailSha(p.presentationProfileHash); thumbnailInstant(p.legalAt);
  const context = normalizeRightsUseContextV1(p.useContext);
  if (!thumbnailSame(context, p.useContext) || p.slotId !== thumbnailAuthorizationSlotV1(p) || p.evidenceId !== thumbnailAuthorizationEvidenceIdV1(p.slotId)) invalidThumbnailAuthority("Thumbnail authorization slot/context is invalid.");
  thumbnailRecord(p.parent, ["objectKey", "sha256", "sizeBytes", "contentHash", "evidenceId", "provisionedAt"]);
  thumbnailKey(p.parent.objectKey); thumbnailSha(p.parent.sha256); thumbnailSha(p.parent.contentHash); thumbnailText(p.parent.evidenceId); thumbnailInstant(p.parent.provisionedAt);
  if (!Number.isSafeInteger(p.parent.sizeBytes) || p.parent.sizeBytes < 1 || p.parent.sizeBytes > 262144 || p.legalAt < p.parent.provisionedAt) invalidThumbnailAuthority("Thumbnail parent reference is invalid.");
  thumbnailRecord(p.acceptance, ["usePurpose", "accepted", "justification"]);
  if (p.acceptance.usePurpose !== "THUMBNAIL_COMPOSITION" || p.acceptance.accepted !== true) invalidThumbnailAuthority("Explicit thumbnail acceptance is required.");
  thumbnailText(p.acceptance.justification, 1024);
  if (p.inheritedValidUntil !== null && (thumbnailInstant(p.inheritedValidUntil) <= p.legalAt)) invalidThumbnailAuthority("Thumbnail authorization exceeds its validity ceiling.");
  const expectedHuman = recordHumanRightsDecisionV1({ schemaVersion: "human-rights-decision.v1", decisionId: `thumbnail-human-v1-${p.slotId}`, decisionVersion: "1.0.0", assetVersionId: p.assetVersionId, workspaceId: p.workspaceId, channelProfileId: p.channelProfileId, usePurpose: "THUMBNAIL_COMPOSITION", useContext: context, decision: "ALLOW", evidenceIds: [p.parent.evidenceId, p.evidenceId], restrictions: p.inheritedRestrictions, decidedBy: p.actorId, decidedAt: p.legalAt, validFrom: p.legalAt, validUntil: p.inheritedValidUntil });
  if (!thumbnailSame(expectedHuman, p.humanDecision) || !thumbnailSame(expectedHuman.restrictions, p.inheritedRestrictions)) invalidThumbnailAuthority("Complete thumbnail human authority is invalid.");
  const policy = publishRightsPolicyV1(p.policy);
  const source = validateRightsSourceProfileV1(p.sourceProfile);
  if (!thumbnailSame(policy, p.policy) || !thumbnailSame(source, p.sourceProfile) || policy.workspaceId !== p.workspaceId || source.workspaceId !== p.workspaceId || source.scope !== "WORKSPACE" || source.channelProfileId !== null || source.sourceCategory !== "USER_UPLOAD" || !policy.sourceProfiles.some((item) => thumbnailSame(item, source)) || !policy.humanReviewCategories.includes("USER_UPLOAD") || policy.publishedAt > p.legalAt) invalidThumbnailAuthority("Thumbnail policy/source authority is invalid.");
  assertThumbnailRestrictionsV1(p.inheritedRestrictions, context);
  assertThumbnailRestrictionsV1(source.restrictions, context);
  if (p.requestHash !== hashThumbnailAuthorityV1(requestIdentity(p))) invalidThumbnailAuthority("Thumbnail semantic request hash is invalid.");
  if (Buffer.byteLength(canonicalThumbnailAuthorityV1(value), "utf8") > 262144) invalidThumbnailAuthority("Thumbnail legal authority exceeds its bound.");
  return freezeThumbnailData({ schemaVersion: "thumbnail-authorization-evidence.v1", payload: p, payloadHash: thumbnailSha(envelope.payloadHash) });
}

/** Re-evaluation uses only the embedded versioned policy/time, never today's policy. */
export function evaluateThumbnailAuthorizationV1(asset: Asset, value: ThumbnailAuthorizationEvidenceV1, physicalSha: string): RightsDecisionV1 {
  const p = rehydrateThumbnailAuthorizationEvidenceV1(value).payload;
  if (asset.id !== p.assetId || asset.workspaceId !== p.workspaceId || asset.metadata.sha256 !== p.assetSha256 || asset.assetType !== "IMAGE") invalidThumbnailAuthority("Thumbnail asset differs from legal authority.");
  const evidence: RightsEvidenceV1[] = [
    { evidenceId: p.parent.evidenceId, assetVersionId: p.assetVersionId, evidenceKind: directUserUploadRightsEvidenceKindV1, contentHash: p.parent.sha256, evidenceObjectKey: p.parent.objectKey, status: "VERIFIED", verifiedAt: p.parent.provisionedAt, validFrom: p.parent.provisionedAt, validUntil: p.inheritedValidUntil },
    { evidenceId: p.evidenceId, assetVersionId: p.assetVersionId, evidenceKind: "THUMBNAIL_AUTHORIZATION_V1", contentHash: thumbnailSha(physicalSha), evidenceObjectKey: thumbnailAuthorizationObjectKeyV1(p.workspaceId, p.channelProfileId, p.slotId), status: "VERIFIED", verifiedAt: p.legalAt, validFrom: p.legalAt, validUntil: p.inheritedValidUntil },
  ];
  const decision = evaluateAssetRightsV1({ decisionId: thumbnailAuthorizationDecisionIdV1(p.slotId), assetVersionId: p.assetVersionId, asset, sourceCategory: "USER_UPLOAD", policy: p.policy, workspaceSourceProfileId: p.sourceProfile.profileId, channelSourceProfileId: null, evidence, humanDecision: p.humanDecision, parentDecisions: [], context: { workspaceId: p.workspaceId, channelProfileId: p.channelProfileId, usePurpose: "THUMBNAIL_COMPOSITION", useContext: p.useContext, evaluatedAt: p.legalAt } });
  assertRightsDecisionAllowsUse({ decision, assetVersionId: p.assetVersionId, workspaceId: p.workspaceId, channelProfileId: p.channelProfileId, usePurpose: "THUMBNAIL_COMPOSITION", useContext: p.useContext, at: p.legalAt });
  return decision;
}
