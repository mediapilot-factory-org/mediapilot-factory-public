import {
  evaluateAssetIngestionV1,
  prepareAssetFetchRequestV1,
  secureAssetIngestionPolicyV1,
  type AssetContentInspectionV1,
  type AssetFetchRequestV1,
  type AssetFetchSourceProfileV1,
  type AssetFetchedCandidateV1,
  type AssetIngestionDecisionV1,
  type AssetIngestionPolicyV1,
  type AssetProvenance,
  type SecureFetchAssetTypeV1,
  type RightsDecisionV1,
  type RightsUseContextV1,
} from "@mediapilot/domain";

export const assetFetchFailureClassifications = Object.freeze([
  "TRANSIENT",
  "PERMANENT",
  "UNKNOWN_RESULT",
] as const);

export type AssetFetchFailureClassification =
  (typeof assetFetchFailureClassifications)[number];

export const secureAssetIngestionErrorCodes = Object.freeze([
  "ASSET_INGEST_FETCH_TRANSIENT",
  "ASSET_INGEST_FETCH_PERMANENT",
  "ASSET_INGEST_FETCH_UNKNOWN_RESULT",
  "ASSET_INGEST_FETCH_CONTRACT_VIOLATION",
  "ASSET_INGEST_INSPECTION_FAILED",
  "ASSET_INGEST_PROMOTION_TRANSIENT",
  "ASSET_INGEST_PROMOTION_PERMANENT",
  "ASSET_INGEST_PROMOTION_UNKNOWN_RESULT",
  "ASSET_INGEST_PROMOTED_OBJECT_DIVERGENT",
] as const);

export type SecureAssetIngestionErrorCode =
  (typeof secureAssetIngestionErrorCodes)[number];

export class AssetFetchError extends Error {
  public readonly classification: AssetFetchFailureClassification;
  public readonly retryAfterMs?: number;

  public constructor(input: Readonly<{
    classification: AssetFetchFailureClassification;
    message: string;
    retryAfterMs?: number;
  }>) {
    super(input.message);
    this.name = "AssetFetchError";
    this.classification = input.classification;
    if (input.retryAfterMs !== undefined) {
      this.retryAfterMs = input.retryAfterMs;
    }
  }
}

export class AssetPromotionError extends Error {
  public readonly classification: AssetFetchFailureClassification;

  public constructor(
    classification: AssetFetchFailureClassification,
    message: string,
  ) {
    super(message);
    this.name = "AssetPromotionError";
    this.classification = classification;
  }
}

export class SecureAssetIngestionError extends Error {
  public readonly code: SecureAssetIngestionErrorCode;
  public readonly retryable: boolean;
  public readonly reconcileBeforeReplay: boolean;
  public readonly retryAfterMs?: number;

  public constructor(input: Readonly<{
    code: SecureAssetIngestionErrorCode;
    message: string;
    retryable: boolean;
    reconcileBeforeReplay: boolean;
    retryAfterMs?: number;
  }>) {
    super(input.message);
    this.name = "SecureAssetIngestionError";
    this.code = input.code;
    this.retryable = input.retryable;
    this.reconcileBeforeReplay = input.reconcileBeforeReplay;
    if (input.retryAfterMs !== undefined) {
      this.retryAfterMs = input.retryAfterMs;
    }
  }
}

export interface SecureAssetFetcher {
  /**
   * Implementations run in an isolated adapter. They must resolve and validate
   * every A/AAAA answer before connection, pin the peer, follow redirects
   * manually, stream to private quarantine, and enforce every request budget.
   */
  fetch(input: Readonly<{
    request: AssetFetchRequestV1;
    policy: AssetIngestionPolicyV1;
    sourceProfile: AssetFetchSourceProfileV1;
  }>): Promise<AssetFetchedCandidateV1>;
}

export interface AssetContentInspector {
  /** The inspector must run outside the main business process. */
  inspect(input: Readonly<{
    quarantineObjectKey: string;
    assetType: SecureFetchAssetTypeV1;
    sizeBytes: number;
    sha256: string;
    allowedMimeTypes: readonly string[];
    signatureBudgetBytes: number;
    timeoutMs: number;
  }>): Promise<AssetContentInspectionV1>;
}

export interface AssetPromotionObject {
  readonly objectKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export type AssetPromotionHeadResult =
  | Readonly<{ readonly exists: false }>
  | Readonly<{
      readonly exists: true;
      readonly object: AssetPromotionObject;
    }>;

export interface AssetPromotionStore {
  head(objectKey: string): Promise<AssetPromotionHeadResult>;

  /** Copy-if-absent only. The quarantine object must not be deleted here. */
  promoteIfAbsent(input: Readonly<{
    quarantineObjectKey: string;
    destinationObjectKey: string;
    sizeBytes: number;
    sha256: string;
  }>): Promise<Readonly<{
    outcome: "PROMOTED" | "ALREADY_EXISTS";
    object: AssetPromotionObject;
  }>>;
}

export interface SecureAssetIngestionInput {
  readonly ingestionId: string;
  readonly assetVersionId: string;
  readonly workspaceId: string;
  readonly assetType: SecureFetchAssetTypeV1;
  readonly sourceUrl: string;
  readonly sourceProfile: AssetFetchSourceProfileV1;
  readonly expectedSha256?: string | null;
  readonly provenance: AssetProvenance;
  readonly rightsDecision: RightsDecisionV1 | null;
  readonly rightsContext: Readonly<{
    channelProfileId: string | null;
    useContext: RightsUseContextV1;
    evaluatedAt: string;
  }>;
}

export interface SecureAssetIngestionResult {
  readonly disposition:
    | "PROMOTED"
    | "REUSED"
    | "REVIEW"
    | "QUARANTINED"
    | "REJECTED";
  readonly decision: AssetIngestionDecisionV1;
  readonly object: AssetPromotionObject | null;
}

function provenanceIsComplete(provenance: AssetProvenance): boolean {
  return [
    provenance.source,
    provenance.sourceUrl,
    provenance.sourceIdentifier,
    provenance.occurredAt,
    provenance.author,
  ].every((value) => value?.status === "KNOWN");
}

function fetchFailure(error: AssetFetchError): SecureAssetIngestionError {
  const classification = error.classification;
  return new SecureAssetIngestionError({
    code:
      classification === "TRANSIENT"
        ? "ASSET_INGEST_FETCH_TRANSIENT"
        : classification === "UNKNOWN_RESULT"
          ? "ASSET_INGEST_FETCH_UNKNOWN_RESULT"
          : "ASSET_INGEST_FETCH_PERMANENT",
    message:
      classification === "UNKNOWN_RESULT"
        ? "Asset fetch result is uncertain and must be reconciled before replay."
        : "The isolated Asset fetch failed.",
    retryable: classification === "TRANSIENT",
    reconcileBeforeReplay: classification === "UNKNOWN_RESULT",
    ...(error.retryAfterMs !== undefined
      ? { retryAfterMs: error.retryAfterMs }
      : {}),
  });
}

function promotionFailure(
  error: AssetPromotionError,
): SecureAssetIngestionError {
  return new SecureAssetIngestionError({
    code:
      error.classification === "TRANSIENT"
        ? "ASSET_INGEST_PROMOTION_TRANSIENT"
        : error.classification === "UNKNOWN_RESULT"
          ? "ASSET_INGEST_PROMOTION_UNKNOWN_RESULT"
          : "ASSET_INGEST_PROMOTION_PERMANENT",
    message:
      error.classification === "UNKNOWN_RESULT"
        ? "Asset promotion result is uncertain and must be reconciled before replay."
        : "Asset promotion failed.",
    retryable: error.classification === "TRANSIENT",
    reconcileBeforeReplay: error.classification === "UNKNOWN_RESULT",
  });
}

function assertObjectMatches(
  object: AssetPromotionObject,
  decision: AssetIngestionDecisionV1,
): void {
  if (
    object.objectKey !== decision.destinationObjectKey ||
    object.sizeBytes !== decision.sizeBytes ||
    object.sha256 !== decision.sha256
  ) {
    throw new SecureAssetIngestionError({
      code: "ASSET_INGEST_PROMOTED_OBJECT_DIVERGENT",
      message: "The promoted Asset object diverges from the approved evidence.",
      retryable: false,
      reconcileBeforeReplay: false,
    });
  }
}

export class SecureAssetIngestion {
  public constructor(
    private readonly fetcher: SecureAssetFetcher,
    private readonly inspector: AssetContentInspector,
    private readonly promotionStore: AssetPromotionStore,
    private readonly policy: AssetIngestionPolicyV1 =
      secureAssetIngestionPolicyV1,
  ) {}

  public async execute(
    input: SecureAssetIngestionInput,
  ): Promise<SecureAssetIngestionResult> {
    // This pure validation is deliberately completed before fetcher access.
    const request = prepareAssetFetchRequestV1({
      ingestionId: input.ingestionId,
      assetVersionId: input.assetVersionId,
      workspaceId: input.workspaceId,
      assetType: input.assetType,
      sourceUrl: input.sourceUrl,
      sourceProfile: input.sourceProfile,
      policy: this.policy,
      ...(input.expectedSha256 !== undefined
        ? { expectedSha256: input.expectedSha256 }
        : {}),
    });

    let fetched: AssetFetchedCandidateV1;
    try {
      fetched = await this.fetcher.fetch({
        request,
        policy: this.policy,
        sourceProfile: input.sourceProfile,
      });
    } catch (error) {
      if (error instanceof AssetFetchError) {
        throw fetchFailure(error);
      }
      throw new SecureAssetIngestionError({
        code: "ASSET_INGEST_FETCH_PERMANENT",
        message: "The isolated Asset fetch failed with an unclassified error.",
        retryable: false,
        reconcileBeforeReplay: false,
      });
    }

    if (
      !Number.isSafeInteger(fetched.sizeBytes) ||
      fetched.sizeBytes < 1 ||
      fetched.sizeBytes > request.maximumBytes
    ) {
      throw new SecureAssetIngestionError({
        code: "ASSET_INGEST_FETCH_CONTRACT_VIOLATION",
        message: "The isolated fetcher returned bytes outside the approved budget.",
        retryable: false,
        reconcileBeforeReplay: false,
      });
    }

    let inspection: AssetContentInspectionV1;
    try {
      inspection = await this.inspector.inspect({
        quarantineObjectKey: fetched.quarantineObjectKey,
        assetType: input.assetType,
        sizeBytes: fetched.sizeBytes,
        sha256: fetched.sha256,
        allowedMimeTypes:
          this.policy.allowedMimeTypesByAssetType[input.assetType],
        signatureBudgetBytes: this.policy.signatureBudgetBytes,
        timeoutMs: this.policy.totalTimeoutMs,
      });
    } catch {
      throw new SecureAssetIngestionError({
        code: "ASSET_INGEST_INSPECTION_FAILED",
        message: "The isolated content inspector failed.",
        retryable: false,
        reconcileBeforeReplay: false,
      });
    }

    const decision = evaluateAssetIngestionV1({
      policy: this.policy,
      sourceProfile: input.sourceProfile,
      request,
      fetched,
      inspection,
      provenanceComplete: provenanceIsComplete(input.provenance),
      rightsDecision: input.rightsDecision,
      rightsContext: input.rightsContext,
    });

    if (!decision.usable) {
      if (decision.status === "APPROVED") {
        throw new SecureAssetIngestionError({
          code: "ASSET_INGEST_FETCH_CONTRACT_VIOLATION",
          message: "Asset ingestion produced an inconsistent approval.",
          retryable: false,
          reconcileBeforeReplay: false,
        });
      }
      return Object.freeze({
        disposition: decision.status,
        decision,
        object: null,
      });
    }

    if (decision.destinationObjectKey === null) {
      throw new SecureAssetIngestionError({
        code: "ASSET_INGEST_FETCH_CONTRACT_VIOLATION",
        message: "Approved Asset ingestion is missing its destination object key.",
        retryable: false,
        reconcileBeforeReplay: false,
      });
    }

    const existing = await this.promotionStore.head(
      decision.destinationObjectKey,
    );
    if (existing.exists) {
      assertObjectMatches(existing.object, decision);
      return Object.freeze({
        disposition: "REUSED",
        decision,
        object: Object.freeze({ ...existing.object }),
      });
    }

    let promoted: Readonly<{
      outcome: "PROMOTED" | "ALREADY_EXISTS";
      object: AssetPromotionObject;
    }>;
    try {
      promoted = await this.promotionStore.promoteIfAbsent({
        quarantineObjectKey: decision.quarantineObjectKey,
        destinationObjectKey: decision.destinationObjectKey,
        sizeBytes: decision.sizeBytes,
        sha256: decision.sha256,
      });
    } catch (error) {
      if (
        error instanceof AssetPromotionError &&
        error.classification === "UNKNOWN_RESULT"
      ) {
        const reconciled = await this.promotionStore.head(
          decision.destinationObjectKey,
        );
        if (reconciled.exists) {
          assertObjectMatches(reconciled.object, decision);
          return Object.freeze({
            disposition: "REUSED",
            decision,
            object: Object.freeze({ ...reconciled.object }),
          });
        }
      }
      if (error instanceof AssetPromotionError) {
        throw promotionFailure(error);
      }
      throw new SecureAssetIngestionError({
        code: "ASSET_INGEST_PROMOTION_PERMANENT",
        message: "Asset promotion failed with an unclassified error.",
        retryable: false,
        reconcileBeforeReplay: false,
      });
    }
    assertObjectMatches(promoted.object, decision);
    return Object.freeze({
      disposition:
        promoted.outcome === "PROMOTED"
          ? "PROMOTED"
          : "REUSED",
      decision,
      object: Object.freeze({ ...promoted.object }),
    });
  }
}
