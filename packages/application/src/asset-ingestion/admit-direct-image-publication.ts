import { createHash } from "node:crypto";
import {
  DomainError, assertRightsDecisionAllowsUse, canonicalDirectUserUploadRightsEvidenceV1,
  createDirectUserUploadRightsPolicyV1, directImageMaximumBytesV1,
  directUserUploadRightsEvidenceKindV1, evaluateAssetRightsV1,
  normalizeDirectUserUploadRightsDeclarationV1, normalizeRightsUseContextV1,
  recordHumanRightsDecisionV1, type DirectImageCanonicalEvidenceRefV1,
  type DirectUserUploadRightsDeclarationV1, type HumanRightsDecisionV1,
  type RightsDecisionV1, type RightsUseContextV1,
} from "@mediapilot/domain";
import { AssetCatalogIntegrityError, type AssetCatalogVersionV1 } from "../media-production/production-media-authorities.js";
import type { ProductionObjectStorage } from "../object-storage/object-storage.js";
import {
  DirectImageProvisioningError, type DirectImageProvisioningObjectRegistry,
} from "./direct-image-rights-catalog-provisioning.js";
import {
  VerifiedThumbnailDirectImageReader, type ThumbnailAssetCatalog, type VerifiedThumbnailParentV1,
} from "../thumbnail/thumbnail-direct-image-authority.js";
import {
  putThumbnailDocumentV1, readThumbnailDocumentV1, reconcileThumbnailGcV1,
  thumbnailEvidenceGcV1, ThumbnailAuthorityError,
} from "../thumbnail/thumbnail-evidence-storage.js";

export interface AdmitDirectImagePublicationInputV1 {
  readonly workspaceId: string; readonly channelProfileId: string;
  readonly ingestionId: string; readonly provisioningId: string; readonly admissionId: string;
  readonly actorId: string; readonly correlationId: string;
  readonly assetVersionId: string; readonly assetSha256: string; readonly parentEvidenceSha256: string;
  readonly rightsDeclaration: DirectUserUploadRightsDeclarationV1;
  readonly useContext: RightsUseContextV1;
}
export interface AdmitDirectImagePublicationResultV1 {
  readonly outcome: "RECORDED" | "REPLAYED";
  readonly assetVersionId: string; readonly assetSha256: string;
  readonly evidenceId: string; readonly evidenceSha256: string;
  readonly publicationRightsDecisionId: string; readonly publicationRightsDecisionHash: string;
}
export interface RecordDirectImagePublicationAdmissionV1 {
  readonly admissionId: string; readonly actorId: string; readonly correlationId: string;
  readonly requestHash: string; readonly version: AssetCatalogVersionV1;
  readonly decision: RightsDecisionV1; readonly humanDecision: HumanRightsDecisionV1;
  readonly evidence: DirectImageCanonicalEvidenceRefV1; readonly parentEvidence: DirectImageCanonicalEvidenceRefV1;
}
export interface DirectImagePublicationCatalog extends ThumbnailAssetCatalog {
  /** One transaction appends PUBLICATION and its USER audit; never updates the version or old Rights. */
  recordPublicationAdmission(input: RecordDirectImagePublicationAdmissionV1): Promise<"RECORDED" | "REPLAYED">;
}
type Policy = ReturnType<typeof createDirectUserUploadRightsPolicyV1>;
interface PublicationEvidenceV1 {
  readonly schemaVersion: "direct-image-publication-evidence.v1";
  readonly payload: Readonly<{
    workspaceId: string; channelProfileId: string; assetVersionId: string; assetId: string; assetSha256: string;
    ingestionId: string; provisioningId: string; admissionId: string;
    evidenceId: string; decidedBy: string; correlationId: string; legalAt: string; requestHash: string;
    parentEvidence: DirectImageCanonicalEvidenceRefV1;
    rightsDeclaration: DirectUserUploadRightsDeclarationV1; useContext: RightsUseContextV1;
    policy: Policy["policy"]; sourceProfile: Policy["sourceProfile"];
    humanDecision: HumanRightsDecisionV1;
  }>;
  readonly payloadHash: string;
}
const canonical = canonicalDirectUserUploadRightsEvidenceV1;
const digest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
function fail(code: ConstructorParameters<typeof DirectImageProvisioningError>[0], message: string): never {
  throw new DirectImageProvisioningError(code, message);
}
function parseEvidence(value: unknown): PublicationEvidenceV1 {
  const evidence = value as PublicationEvidenceV1;
  if (!evidence || evidence.schemaVersion !== "direct-image-publication-evidence.v1" ||
    !evidence.payload || evidence.payloadHash !== digest(evidence.payload) ||
    Object.keys(evidence).sort().join("|") !== "payload|payloadHash|schemaVersion") {
    return fail("DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT", "PUBLICATION evidence is not a valid immutable envelope.");
  }
  return evidence;
}

/** Extends the existing B2 Rights path; no acquisition, promotion, profile publication or upload. */
export class AdmitDirectImagePublicationV1 {
  constructor(
    private readonly storage: ProductionObjectStorage,
    private readonly registry: DirectImageProvisioningObjectRegistry,
    private readonly catalog: DirectImagePublicationCatalog,
    private readonly now: () => Date = () => new Date(),
    private readonly currentPolicy: (workspaceId: string) => Policy = createDirectUserUploadRightsPolicyV1,
  ) {}

  async execute(input: AdmitDirectImagePublicationInputV1): Promise<AdmitDirectImagePublicationResultV1> {
    try { return await this.admit(input); }
    catch (error) {
      if (error instanceof DirectImageProvisioningError) throw error;
      if (error instanceof AssetCatalogIntegrityError) return fail("DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT", "PUBLICATION catalogue or audit conflicts with immutable authority.");
      if (error instanceof ThumbnailAuthorityError) {
        const code = error.code === "THUMBNAIL_AUTHORITY_ABSENT" ? "DIRECT_IMAGE_PROVISIONING_AUTHORITY_ABSENT"
          : error.code === "THUMBNAIL_INTEGRITY_CONFLICT" ? "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT"
          : error.code === "THUMBNAIL_INVALID" ? "DIRECT_IMAGE_PROVISIONING_INVALID"
          : "DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED";
        return fail(code, "The existing direct IMAGE authority is absent, invalid or uncertain.");
      }
      if (error instanceof DomainError) return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "PUBLICATION rights or validity do not allow the exact declared use.");
      // Do not classify an opaque storage/SQL error as a permanent legal refusal.
      return fail("DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", "PUBLICATION admission must be reconciled before retry.");
    }
  }

  private async admit(input: AdmitDirectImagePublicationInputV1): Promise<AdmitDirectImagePublicationResultV1> {
    for (const key of ["workspaceId", "channelProfileId", "ingestionId", "provisioningId", "admissionId", "actorId", "correlationId", "assetVersionId"] as const) {
      const value = input[key];
      if (typeof value !== "string" || !value || value !== value.trim() || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) {
        return fail("DIRECT_IMAGE_PROVISIONING_INVALID", "PUBLICATION identities must be canonical bounded text.");
      }
    }
    for (const value of [input.assetSha256, input.parentEvidenceSha256]) {
      if (!/^[0-9a-f]{64}$/u.test(value)) return fail("DIRECT_IMAGE_PROVISIONING_INVALID", "An exact image and parent evidence SHA-256 are required.");
    }
    let declaration: DirectUserUploadRightsDeclarationV1;
    let useContext: RightsUseContextV1;
    try {
      declaration = normalizeDirectUserUploadRightsDeclarationV1(input.rightsDeclaration);
      useContext = normalizeRightsUseContextV1(input.useContext);
    } catch { return fail("DIRECT_IMAGE_PROVISIONING_INVALID", "A new explicit PUBLICATION declaration and exact use context are required."); }
    if (declaration.authorizationReference === null) return fail("DIRECT_IMAGE_PROVISIONING_INVALID", "PUBLICATION requires an explicit reference covering the declared use.");
    const currentTime = this.now().toISOString();
    const parent = await new VerifiedThumbnailDirectImageReader(this.storage, this.registry, this.catalog, directImageMaximumBytesV1).load(input);
    const p = parent.parent.payload;
    if (input.assetSha256 !== parent.version.asset.metadata.sha256 || input.parentEvidenceSha256 !== parent.parentObject.sha256) {
      return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "The requested image or parent evidence SHA differs from the verified existing authority.");
    }
    if (useContext.platform !== p.useContext.platform || (p.rightsDeclaration.validUntil !== null &&
      (declaration.validUntil === null || declaration.validUntil > p.rightsDeclaration.validUntil))) {
      return fail("DIRECT_IMAGE_PROVISIONING_INVALID", "PUBLICATION cannot change the platform or outlive its retained source proof.");
    }
    // The old territory/transformations are not copied. A fresh, accepted OWNER
    // declaration explicitly covers this publication context and is preserved separately.
    // Bind the workspace-wide command ID before any permanent context-specific
    // effect. A mistaken/concurrent ID reuse cannot poison another media/context.
    const requestIdentity = digest({ workspaceId: input.workspaceId, admissionId: input.admissionId });
    const evidenceId = `direct-image-publication-evidence-v1-${requestIdentity}`;
    const key = `workspaces/${input.workspaceId}/rights/publication/${input.admissionId}.v1.json`;
    let loaded = await readThumbnailDocumentV1(this.storage, key, evidenceId, parseEvidence);
    const make = (policy: Policy, legalAt: string, correlationId: string): PublicationEvidenceV1 => {
      if (legalAt < p.provisionedAt || legalAt > currentTime) return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "PUBLICATION timestamp must follow its source authority and cannot be in the future.");
      const requestHash = digest({
        workspaceId: input.workspaceId, channelProfileId: input.channelProfileId, ingestionId: input.ingestionId,
        provisioningId: input.provisioningId, admissionId: input.admissionId, actorId: input.actorId,
        assetVersionId: input.assetVersionId, assetSha256: input.assetSha256,
        parentEvidence: parent.parentObject, rightsDeclaration: declaration, useContext,
        policyHash: policy.policy.contentHash, sourceProfileHash: policy.sourceProfile.contentHash,
      });
      const humanDecision = recordHumanRightsDecisionV1({
        schemaVersion: "human-rights-decision.v1", decisionId: `direct-image-publication-human-v1-${requestIdentity}`,
        decisionVersion: "1.0.0", assetVersionId: input.assetVersionId, workspaceId: input.workspaceId,
        channelProfileId: input.channelProfileId, usePurpose: "PUBLICATION", useContext, decision: "ALLOW",
        evidenceIds: [evidenceId], restrictions: declaration.restrictions, decidedBy: input.actorId,
        decidedAt: legalAt, validFrom: legalAt, validUntil: declaration.validUntil,
      });
      const payload: PublicationEvidenceV1["payload"] = {
        workspaceId: input.workspaceId, channelProfileId: input.channelProfileId, assetVersionId: input.assetVersionId,
        assetId: parent.version.asset.id, assetSha256: input.assetSha256, ingestionId: input.ingestionId,
        provisioningId: input.provisioningId, admissionId: input.admissionId, decidedBy: input.actorId,
        evidenceId, correlationId, legalAt, requestHash, parentEvidence: parent.parentObject,
        rightsDeclaration: declaration, useContext, policy: policy.policy, sourceProfile: policy.sourceProfile, humanDecision,
      };
      return { schemaVersion: "direct-image-publication-evidence.v1", payload, payloadHash: digest(payload) };
    };
    if (!loaded) {
      const candidate = make(this.currentPolicy(input.workspaceId), currentTime, input.correlationId);
      // Eligibility is pure: a policy BLOCK, expired proof or unallowed transform
      // cannot leave a new S3/GC/catalogue admission.
      this.evaluate(parent, candidate, createHash("sha256").update(canonical(candidate)).digest("hex"), key, currentTime);
      loaded = await putThumbnailDocumentV1(this.storage, key, evidenceId, candidate, parseEvidence);
    }
    const winning = loaded.value.payload;
    const expected = make({ policy: winning.policy, sourceProfile: winning.sourceProfile }, winning.legalAt, winning.correlationId);
    if (!same(loaded.value, expected)) return fail("DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT", "This admission ID is bound to a divergent publication request.");
    const decision = this.evaluate(parent, loaded.value, loaded.object.sha256, key, currentTime);
    await reconcileThumbnailGcV1(this.registry, thumbnailEvidenceGcV1({
      workspaceId: input.workspaceId, assetId: parent.version.asset.id, assetVersionId: input.assetVersionId,
      id: evidenceId, object: loaded.object, registeredAt: winning.legalAt,
    }), true);
    const evidence = { objectKey: key, sha256: loaded.object.sha256, sizeBytes: loaded.object.sizeBytes, contentHash: loaded.value.payloadHash };
    const outcome = await this.catalog.recordPublicationAdmission({
      admissionId: winning.admissionId, actorId: winning.decidedBy, correlationId: winning.correlationId,
      requestHash: winning.requestHash, version: parent.version, decision,
      humanDecision: winning.humanDecision, evidence, parentEvidence: parent.parentObject,
    });
    return {
      outcome, assetVersionId: input.assetVersionId, assetSha256: input.assetSha256,
      evidenceId, evidenceSha256: loaded.object.sha256,
      publicationRightsDecisionId: decision.decisionId, publicationRightsDecisionHash: decision.decisionHash,
    };
  }

  private evaluate(parent: VerifiedThumbnailParentV1, evidence: PublicationEvidenceV1, sha256: string, key: string, at: string): RightsDecisionV1 {
    const p = evidence.payload;
    if (!p.policy.sourceProfiles.some(profile => same(profile, p.sourceProfile))) return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "PUBLICATION policy and SourceProfile must share the same validated authority.");
    const decision = evaluateAssetRightsV1({
      decisionId: `direct-image-publication-rights-v1-${digest({ workspaceId: p.workspaceId, channelProfileId: p.channelProfileId, assetVersionId: p.assetVersionId, useContext: p.useContext })}`,
      assetVersionId: p.assetVersionId, asset: parent.version.asset, sourceCategory: "USER_UPLOAD",
      policy: p.policy, workspaceSourceProfileId: p.sourceProfile.profileId, channelSourceProfileId: null,
      evidence: [{ evidenceId: p.evidenceId, assetVersionId: p.assetVersionId, evidenceKind: directUserUploadRightsEvidenceKindV1,
        contentHash: sha256, evidenceObjectKey: key, status: "VERIFIED", verifiedAt: p.legalAt,
        validFrom: p.legalAt, validUntil: p.rightsDeclaration.validUntil }],
      humanDecision: p.humanDecision, parentDecisions: [],
      context: { workspaceId: p.workspaceId, channelProfileId: p.channelProfileId,
        usePurpose: "PUBLICATION", useContext: p.useContext, evaluatedAt: p.legalAt },
    });
    if (decision.decision !== "ALLOW") return fail("DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", "PUBLICATION requires explicit scoped ALLOW; unresolved rights stay NEXT.");
    assertRightsDecisionAllowsUse({ decision, assetVersionId: p.assetVersionId, workspaceId: p.workspaceId,
      channelProfileId: p.channelProfileId, usePurpose: "PUBLICATION", useContext: p.useContext, at });
    return decision;
  }
}
