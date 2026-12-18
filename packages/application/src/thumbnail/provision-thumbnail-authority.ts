import {
  canonicalThumbnailAuthorityV1, createDirectUserUploadRightsPolicyV1, createThumbnailAuthorizationEvidenceV1,
  createThumbnailPresentationProfileV1, evaluateThumbnailAuthorizationV1, normalizeRightsUseContextV1,
  rehydrateThumbnailAuthorizationEvidenceV1, thumbnailAuthorizationEvidenceIdV1, thumbnailAuthorizationObjectKeyV1,
  thumbnailAuthorizationSlotV1, type RightsUseContextV1, type ThumbnailPresentationProfileV1,
} from "@mediapilot/domain";
import type { DirectImageProvisioningObjectRegistry } from "../asset-ingestion/direct-image-rights-catalog-provisioning.js";
import { AssetCatalogIntegrityError } from "../media-production/production-media-authorities.js";
import type { ProductionObjectStorage } from "../object-storage/object-storage.js";
import { VerifiedThumbnailDirectImageReader, type ThumbnailAssetCatalog } from "./thumbnail-direct-image-authority.js";
import { putThumbnailDocumentV1, readThumbnailDocumentV1, reconcileThumbnailGcV1, thumbnailBytesShaV1, thumbnailEvidenceGcV1, thumbnailFailure, thumbnailInfrastructureFailure } from "./thumbnail-evidence-storage.js";

export interface ThumbnailPresentationProfileRepository {
  findExactlyOne(input: Readonly<{ workspaceId: string; channelProfileId: string; profileId?: string; profileVersion?: string }>): Promise<ThumbnailPresentationProfileV1 | null>;
  provision(candidate: ThumbnailPresentationProfileV1): Promise<ThumbnailPresentationProfileV1>;
}
export interface ProvisionThumbnailAuthorityInputV1 {
  readonly workspaceId: string; readonly channelProfileId: string; readonly assetVersionId: string; readonly provisioningId: string;
  readonly actorId: string; readonly correlationId: string;
  readonly schemaVersion: "thumbnail-provisioning-request.v1";
  readonly parentDirectImageProvision: Readonly<{ ingestionId: string; provisioningId: string }>;
  readonly presentation: Readonly<{ profileId: string; profileVersion: string; foreground: string; background: string }>;
  readonly authorization: Readonly<{ usePurpose: "THUMBNAIL_COMPOSITION"; accepted: true; justification: string }>;
}
export interface ProvisionThumbnailAuthorityResultV1 {
  readonly schemaVersion: "thumbnail-provisioning-response.v1";
  readonly outcome: "RECORDED" | "REPLAYED";
  readonly assetVersionId: string; readonly slotId: string; readonly evidenceId: string; readonly evidenceSha256: string;
  readonly rightsDecisionId: string; readonly rightsDecisionHash: string;
  readonly presentationProfileId: string; readonly presentationProfileHash: string;
}
export function sameThumbnailProfileInputsV1(a: ThumbnailPresentationProfileV1, b: ThumbnailPresentationProfileV1): boolean {
  const { publishedAt: _a, contentHash: _ah, ...left } = a;
  const { publishedAt: _b, contentHash: _bh, ...right } = b;
  return canonicalThumbnailAuthorityV1(left) === canonicalThumbnailAuthorityV1(right);
}
export class ProvisionThumbnailAuthorityV1 {
  public constructor(private readonly storage: ProductionObjectStorage, private readonly registry: DirectImageProvisioningObjectRegistry, private readonly catalog: ThumbnailAssetCatalog, private readonly profiles: ThumbnailPresentationProfileRepository, private readonly expectedUseContext: RightsUseContextV1, private readonly now: () => Date = () => new Date(), private readonly currentPolicy = createDirectUserUploadRightsPolicyV1) {}
  public async execute(input: ProvisionThumbnailAuthorityInputV1): Promise<ProvisionThumbnailAuthorityResultV1> {
    try { return await this.provision(input); }
    catch (error) {
      if (error instanceof AssetCatalogIntegrityError) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail catalog has conflicting immutable evidence.");
      return thumbnailInfrastructureFailure(error, "Thumbnail provisioning");
    }
  }
  private async provision(input: ProvisionThumbnailAuthorityInputV1): Promise<ProvisionThumbnailAuthorityResultV1> {
    if (input.schemaVersion !== "thumbnail-provisioning-request.v1" || input.authorization.accepted !== true || input.authorization.usePurpose !== "THUMBNAIL_COMPOSITION") return thumbnailFailure("THUMBNAIL_INVALID", "Explicit thumbnail authorization is required.");
    const parent = await new VerifiedThumbnailDirectImageReader(this.storage, this.registry, this.catalog).load({ workspaceId: input.workspaceId, channelProfileId: input.channelProfileId, assetVersionId: input.assetVersionId, ...input.parentDirectImageProvision });
    const useContext = normalizeRightsUseContextV1(parent.parent.payload.useContext);
    let presentation = await this.profiles.findExactlyOne({ workspaceId: input.workspaceId, channelProfileId: input.channelProfileId, profileId: input.presentation.profileId, profileVersion: input.presentation.profileVersion });
    const candidate = createThumbnailPresentationProfileV1({ ...input.presentation, workspaceId: input.workspaceId, channelProfileId: input.channelProfileId, status: "PUBLISHED", rightsUseContext: useContext, titleSource: "APPROVED_STORY_TITLE", publishedAt: presentation?.publishedAt ?? this.now().toISOString() });
    // Validate contrast before any profile write (same sRGB rule as the fixed template).
    const luminance = (colour: string) => [1, 3, 5].map((offset) => Number.parseInt(colour.slice(offset, offset + 2), 16) / 255).map((c) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((sum, c, index) => sum + c * [.2126, .7152, .0722][index]!, 0);
    const lights = [luminance(candidate.foreground), luminance(candidate.background)].sort((a, b) => b - a);
    if ((lights[0]! + .05) / (lights[1]! + .05) < 4.5) return thumbnailFailure("THUMBNAIL_INVALID", "Thumbnail contrast is below 4.5:1.");
    if (presentation && !sameThumbnailProfileInputsV1(presentation, candidate)) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Published thumbnail profile is divergent.");
    if (!presentation) {
      if (canonicalThumbnailAuthorityV1(useContext) !== canonicalThumbnailAuthorityV1(normalizeRightsUseContextV1(this.expectedUseContext))) return thumbnailFailure("THUMBNAIL_INVALID", "New thumbnail profile differs from production context.");
      // Pure parent-bound validation before the first profile effect. No current
      // policy is selected here; existing legal-slot replay still loads C first.
      createThumbnailAuthorizationEvidenceV1({ parent: parent.parent, parentObject: parent.parentObject, presentation: candidate, provisioningId: input.provisioningId, actorId: input.actorId, correlationId: input.correlationId, justification: input.authorization.justification, legalAt: candidate.publishedAt, policy: parent.parent.payload.policy, sourceProfile: parent.parent.payload.sourceProfile });
    }
    presentation = presentation ?? await this.profiles.provision(candidate);
    if (!sameThumbnailProfileInputsV1(presentation, candidate)) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Published thumbnail profile winner is divergent.");
    const slotId = thumbnailAuthorizationSlotV1({ ...input, useContext });
    const id = thumbnailAuthorizationEvidenceIdV1(slotId);
    const key = thumbnailAuthorizationObjectKeyV1(input.workspaceId, input.channelProfileId, slotId);
    let loaded = await readThumbnailDocumentV1(this.storage, key, id, rehydrateThumbnailAuthorizationEvidenceV1);
    let created = false;
    const make = (policy: ReturnType<typeof createDirectUserUploadRightsPolicyV1>, legalAt: string) => createThumbnailAuthorizationEvidenceV1({ parent: parent.parent, parentObject: parent.parentObject, presentation: presentation!, provisioningId: input.provisioningId, actorId: input.actorId, correlationId: input.correlationId, justification: input.authorization.justification, legalAt, ...policy });
    if (!loaded) {
      if (canonicalThumbnailAuthorityV1(useContext) !== canonicalThumbnailAuthorityV1(normalizeRightsUseContextV1(this.expectedUseContext))) return thumbnailFailure("THUMBNAIL_INVALID", "New thumbnail authorization does not match production resolve-assets context.");
      if (parent.version.rightsDecisions.some((decision) => decision.usePurpose === "THUMBNAIL_COMPOSITION")) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail catalogue authority exists without its expected legal slot document.");
      const evidence = make(this.currentPolicy(input.workspaceId), this.now().toISOString());
      evaluateThumbnailAuthorizationV1(parent.version.asset, evidence, thumbnailBytesShaV1(Buffer.from(canonicalThumbnailAuthorityV1(evidence))));
      const winner = await putThumbnailDocumentV1(this.storage, key, id, evidence, rehydrateThumbnailAuthorizationEvidenceV1);
      loaded = winner;
      created = winner.created;
    }
    const p = loaded.value.payload;
    const expected = make({ policy: p.policy, sourceProfile: p.sourceProfile }, p.legalAt);
    if (expected.payload.requestHash !== p.requestHash || p.slotId !== slotId) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail semantic authorization slot is occupied by a divergent request.");
    const decision = evaluateThumbnailAuthorizationV1(parent.version.asset, loaded.value, loaded.object.sha256);
    if (parent.version.rightsDecisions.some((existing) => existing.usePurpose === "THUMBNAIL_COMPOSITION" && canonicalThumbnailAuthorityV1(existing) !== canonicalThumbnailAuthorityV1(decision))) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Competing thumbnail Rights authority already exists.");
    await reconcileThumbnailGcV1(this.registry, thumbnailEvidenceGcV1({ ...p, id, object: loaded.object, registeredAt: p.legalAt }), true);
    let persistenceError: unknown;
    try { await this.catalog.recordKnownVersion({ ...parent.version, rightsDecisions: [decision] }); }
    catch (error) { if (error instanceof AssetCatalogIntegrityError) throw error; persistenceError = error; }
    const final = await this.catalog.findExactProvisionedVersion({ ...input, useContext });
    const finalDecisions = final?.rightsDecisions.filter((item) => item.usePurpose === "THUMBNAIL_COMPOSITION") ?? [];
    if (finalDecisions.length !== 1 || canonicalThumbnailAuthorityV1(finalDecisions[0]) !== canonicalThumbnailAuthorityV1(decision)) {
      if (persistenceError !== undefined || finalDecisions.length === 0) return thumbnailFailure("THUMBNAIL_RECONCILIATION_REQUIRED", "Thumbnail catalog append has no confirmed exact winner.");
      return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail catalog winner is divergent.");
    }
    const finalProfile = await this.profiles.findExactlyOne({ workspaceId: input.workspaceId, channelProfileId: input.channelProfileId, profileId: input.presentation.profileId, profileVersion: input.presentation.profileVersion });
    const finalLegal = await readThumbnailDocumentV1(this.storage, key, id, rehydrateThumbnailAuthorizationEvidenceV1);
    if (finalProfile?.contentHash !== presentation.contentHash || finalLegal?.object.sha256 !== loaded.object.sha256) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Final thumbnail authorities disappeared or diverged.");
    return { schemaVersion: "thumbnail-provisioning-response.v1", outcome: created ? "RECORDED" : "REPLAYED", assetVersionId: input.assetVersionId, slotId, evidenceId: id, evidenceSha256: loaded.object.sha256, rightsDecisionId: decision.decisionId, rightsDecisionHash: decision.decisionHash, presentationProfileId: presentation.profileId, presentationProfileHash: presentation.contentHash };
  }
}
