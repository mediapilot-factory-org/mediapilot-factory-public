import type {
  ArchiveVideoIntervalV1,
  DirectUserUploadRightsBasisV1,
  RightsRestriction,
  RightsUseContextV1,
} from "@mediapilot/domain";

export interface ProvisionDirectImageRightsRequestV1 {
  readonly title: string;
  readonly tags: readonly string[];
  readonly entities: readonly string[];
  readonly author: string;
  readonly rightsDeclaration: Readonly<{
    readonly basis: DirectUserUploadRightsBasisV1;
    readonly rightsHolder: string;
    readonly authorizationReference: string | null;
    readonly accepted: true;
    readonly perpetual: boolean;
    readonly validUntil: string | null;
    readonly restrictions: readonly RightsRestriction[];
  }>;
  readonly useContext: RightsUseContextV1;
  readonly authorizedVideoInterval?: ArchiveVideoIntervalV1;
}

export interface ProvisionDirectImageRightsResponseV1 {
  readonly outcome: "RECORDED" | "REPLAYED";
  readonly assetId: string;
  readonly assetVersionId: string;
  readonly evidenceId: string;
  readonly evidenceSha256: string;
  readonly originalObjectKey: string;
  readonly searchRightsDecisionId: string;
  readonly renderPlanFreezeRightsDecisionId: string;
}

/** Explicit publication claim for an already provisioned image; hashes are expectations, never authority. */
export interface AdmitDirectImagePublicationRequestV1 {
  readonly assetVersionId: string;
  readonly assetSha256: string;
  readonly parentEvidenceSha256: string;
  readonly rightsDeclaration: ProvisionDirectImageRightsRequestV1["rightsDeclaration"];
  readonly useContext: RightsUseContextV1;
}
export interface AdmitDirectImagePublicationResponseV1 {
  readonly outcome: "RECORDED" | "REPLAYED";
  readonly assetVersionId: string; readonly assetSha256: string;
  readonly evidenceId: string; readonly evidenceSha256: string;
  readonly publicationRightsDecisionId: string; readonly publicationRightsDecisionHash: string;
}
