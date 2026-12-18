import {
  rehydrateThumbnailVariantV1,
  selectThumbnailV1,
  type PolicyVersionV1,
  type ThumbnailSelectionReasonCodeV1,
  type ThumbnailSelectionV1,
} from "@mediapilot/domain";

import {
  thumbnailObjectKeyV1,
  type GeneratedThumbnailVariantV1,
} from "./generate-thumbnail-variants.js";

export const thumbnailSelectionErrorCodes = Object.freeze([
  "THUMBNAIL_SELECTION_CANDIDATE_INVALID",
  "THUMBNAIL_SELECTION_RECEIPT_INVALID",
] as const);
export type ThumbnailSelectionErrorCode = (typeof thumbnailSelectionErrorCodes)[number];

export class ThumbnailSelectionError extends Error {
  public constructor(public readonly code: ThumbnailSelectionErrorCode, message: string, public readonly cause?: unknown) { super(message); }
}

export interface SelectThumbnailInputV1 {
  readonly schemaVersion: "thumbnail-selection-request.v1";
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly candidates: readonly GeneratedThumbnailVariantV1[];
  readonly selectedVariantId: "thumbnail-a" | "thumbnail-b" | "thumbnail-c";
  readonly reasonCode: ThumbnailSelectionReasonCodeV1;
  readonly explanation: string;
  readonly policy: PolicyVersionV1;
}

function failure(code: ThumbnailSelectionErrorCode, message: string, cause?: unknown): never { throw new ThumbnailSelectionError(code, message, cause); }

/** Validates S10-005 renderer receipts before delegating immutable decision authority to the Domain. */
export class SelectThumbnail {
  public execute(input: SelectThumbnailInputV1): ThumbnailSelectionV1 {
    const variants = input.candidates.map((candidate) => {
      let variant;
      try { variant = rehydrateThumbnailVariantV1(candidate.variant); }
      catch (error) { return failure("THUMBNAIL_SELECTION_CANDIDATE_INVALID", "Thumbnail selection received an invalid S10-005 candidate.", error); }
      const objectKey = thumbnailObjectKeyV1(input.workspaceId, input.channelProfileId, variant);
      if (candidate.objectKey !== objectKey || candidate.sha256 !== variant.svgSha256 || candidate.bytes !== variant.svgBytes) return failure("THUMBNAIL_SELECTION_RECEIPT_INVALID", "Thumbnail selection receipt does not bind the exact workspace, channel, variant SVG, SHA-256, and byte length.");
      return variant;
    });
    return selectThumbnailV1({ schemaVersion: input.schemaVersion, workspaceId: input.workspaceId, channelProfileId: input.channelProfileId, candidates: variants, selectedVariantId: input.selectedVariantId, reasonCode: input.reasonCode, explanation: input.explanation, policy: input.policy });
  }
}
