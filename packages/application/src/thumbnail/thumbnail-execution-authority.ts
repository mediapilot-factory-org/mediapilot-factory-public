import {
  canonicalThumbnailAuthorityV1, createThumbnailExecutionFreezeV1, rehydrateThumbnailAuthorizationEvidenceV1,
  rehydrateThumbnailExecutionFreezeV1, thumbnailAuthorizationEvidenceIdV1, thumbnailAuthorizationObjectKeyV1,
  thumbnailAuthorizationSlotV1, thumbnailAuthorizationDecisionIdV1, thumbnailExecutionFreezeIdV1, thumbnailExecutionFreezeKeyV1,
  directUserUploadRightsEvidenceKindV1,
  type ThumbnailExecutionInputsV1, type ThumbnailExecutionFreezeV1, type ThumbnailRuntimeScopeV1,
} from "@mediapilot/domain";
import type { DirectImageProvisioningObjectRegistry } from "../asset-ingestion/direct-image-rights-catalog-provisioning.js";
import type { ProductionObjectStorage } from "../object-storage/object-storage.js";
import { putThumbnailDocumentV1, readThumbnailDocumentV1, reconcileThumbnailGcV1, thumbnailEvidenceGcV1, thumbnailFailure } from "./thumbnail-evidence-storage.js";

const same = (a: unknown, b: unknown) => canonicalThumbnailAuthorityV1(a) === canonicalThumbnailAuthorityV1(b);
export class ThumbnailExecutionAuthorityV1 {
  public constructor(private readonly storage: ProductionObjectStorage, private readonly registry: DirectImageProvisioningObjectRegistry) {}
  public async find(scope: ThumbnailRuntimeScopeV1, repairGc = true): Promise<ThumbnailExecutionFreezeV1 | null> {
    const id = thumbnailExecutionFreezeIdV1(scope);
    const loaded = await readThumbnailDocumentV1(this.storage, thumbnailExecutionFreezeKeyV1(scope), id, rehydrateThumbnailExecutionFreezeV1);
    if (!loaded) {
      if (await this.registry.findRegisteredObject({ workspaceId: scope.workspaceId, objectId: id })) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Retained thumbnail execution evidence is physically missing.");
      return null;
    }
    const freeze = loaded.value;
    for (const key of ["workspaceId", "channelProfileId", "productionRunId", "workflowRunId", "stepRunId", "storyId"] as const) if (freeze.inputs[key] !== scope[key]) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail execution freeze belongs to another runtime.");
    await this.verifyLegal(freeze.inputs);
    await reconcileThumbnailGcV1(this.registry, thumbnailEvidenceGcV1({ ...scope, assetId: freeze.inputs.asset?.assetId ?? null, assetVersionId: freeze.inputs.asset?.assetVersionId ?? null, id, object: loaded.object, registeredAt: freeze.frozenAt }), repairGc);
    return freeze;
  }
  public async record(inputs: ThumbnailExecutionInputsV1, frozenAt: string): Promise<ThumbnailExecutionFreezeV1> {
    const existing = await this.find(inputs);
    if (existing) return existing;
    await this.verifyLegal(inputs);
    const candidate = createThumbnailExecutionFreezeV1(inputs, frozenAt);
    await putThumbnailDocumentV1(this.storage, thumbnailExecutionFreezeKeyV1(inputs), candidate.freezeId, candidate, rehydrateThumbnailExecutionFreezeV1);
    const winner = await this.find(inputs);
    if (!winner) return thumbnailFailure("THUMBNAIL_RECONCILIATION_REQUIRED", "Thumbnail freeze has no durable winner.");
    // First valid freeze wins, including in a race with a newly approved title.
    await this.verifyLegal(winner.inputs);
    return winner;
  }
  private async verifyLegal(inputs: ThumbnailExecutionInputsV1): Promise<void> {
    if (inputs.asset === null) return;
    const slot = thumbnailAuthorizationSlotV1({ ...inputs, assetVersionId: inputs.asset.assetVersionId });
    const id = thumbnailAuthorizationEvidenceIdV1(slot);
    const loaded = await readThumbnailDocumentV1(this.storage, thumbnailAuthorizationObjectKeyV1(inputs.workspaceId, inputs.channelProfileId, slot), id, rehydrateThumbnailAuthorizationEvidenceV1);
    if (!loaded) return thumbnailFailure("THUMBNAIL_AUTHORITY_ABSENT", "Thumbnail legal authorization is absent.");
    const p = loaded.value.payload;
    const decision = inputs.asset.rightsDecision;
    const ceiling = [p.inheritedValidUntil, p.sourceProfile.validUntil].filter((value): value is string => value !== null).sort()[0] ?? null;
    const expectedEvidence = [
      { evidenceId: p.parent.evidenceId, evidenceKind: directUserUploadRightsEvidenceKindV1, contentHash: p.parent.sha256, status: "VERIFIED", verifiedAt: p.parent.provisionedAt, validFrom: p.parent.provisionedAt, validUntil: p.inheritedValidUntil },
      { evidenceId: id, evidenceKind: "THUMBNAIL_AUTHORIZATION_V1", contentHash: loaded.object.sha256, status: "VERIFIED", verifiedAt: p.legalAt, validFrom: p.legalAt, validUntil: p.inheritedValidUntil },
    ].sort((a, b) => a.evidenceId < b.evidenceId ? -1 : a.evidenceId > b.evidenceId ? 1 : 0);
    // A self-consistently rehashed catalog row still cannot extend the durable
    // human/source ceiling or discard inherited restrictions and provenance refs.
    if (decision.decisionId !== thumbnailAuthorizationDecisionIdV1(slot) || decision.validFrom !== p.legalAt || decision.validUntil !== ceiling || decision.decidedByType !== "HUMAN" || decision.decidedById !== p.actorId || decision.policyId !== p.policy.policyId || decision.policyVersion !== p.policy.policyVersion || decision.humanDecisionRef?.decisionVersion !== p.humanDecision.decisionVersion || decision.parentDecisionRefs.length !== 0 || !same(decision.evidenceRefs, expectedEvidence) || !same(decision.sourceProfileRefs, [{ profileId: p.sourceProfile.profileId, profileVersion: p.sourceProfile.profileVersion, profileHash: p.sourceProfile.contentHash, scope: p.sourceProfile.scope }]) || [...p.inheritedRestrictions, ...p.sourceProfile.restrictions].some((restriction) => !decision.restrictions.some((item) => same(item, restriction)))) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Frozen Rights alter their durable legal ceiling or source authority.");
    const evidence = decision.evidenceRefs.find((item) => item.evidenceId === id);
    if (p.assetId !== inputs.asset.assetId || p.assetVersionId !== inputs.asset.assetVersionId || p.assetSha256 !== inputs.asset.assetSha256 || p.presentationProfileId !== inputs.presentation.profileId || p.presentationProfileHash !== inputs.presentation.contentHash || !same(p.useContext, inputs.useContext) || decision.humanDecisionRef?.decisionHash !== p.humanDecision.contentHash || decision.humanDecisionRef.decisionId !== p.humanDecision.decisionId || decision.policyHash !== p.policy.contentHash || decision.evaluatedAt !== p.legalAt || evidence?.contentHash !== loaded.object.sha256 || evidence.status !== "VERIFIED") return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail Rights do not bind the complete durable human authorization.");
    await reconcileThumbnailGcV1(this.registry, thumbnailEvidenceGcV1({ ...p, id, object: loaded.object, registeredAt: p.legalAt }), false);
  }
}
