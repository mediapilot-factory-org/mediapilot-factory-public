import {withSyntheticDisclosure} from "../../../domain/tests/synthetic-disclosure-fixture.js";
import { createHash } from "node:crypto";
import { composeThumbnailVariantsV1, selectThumbnailV1, officialThumbnailSelectionPolicyV1, type RightsDecisionV1 } from "@mediapilot/domain";
import { thumbnailRequest } from "../../../domain/tests/thumbnail-fixture.js";
import { canonicalizeJsonValue } from "../../src/prompt/prompt-content-hash.js";
import { youtubeMetadataApprovalHashV1 } from "../../src/youtube/youtube-editorial-metadata.js";
import { thumbnailObjectKeyV1 } from "../../src/thumbnail/generate-thumbnail-variants.js";
import type { YoutubeVideoDetailsAuthority } from "../../src/youtube/youtube-video-details.contracts.js";

export const detailsNow = new Date("2026-10-15T10:00:00.000Z");
export function detailsAuthority(): YoutubeVideoDetailsAuthority {
  const request = thumbnailRequest();
  const variants = composeThumbnailVariantsV1(request);
  const variant = variants[1]!;
  const selection = selectThumbnailV1({ schemaVersion: "thumbnail-selection-request.v1", workspaceId: request.workspaceId, channelProfileId: request.channelProfileId, candidates: variants, selectedVariantId: variant.variantId, reasonCode: "HUMAN_VALIDATED", explanation: "Explicit synthetic editorial review.", policy: officialThumbnailSelectionPolicyV1 });
  // Synthetic independent publication decision retains real immutable Rights structure.
  const { decisionHash: _old, ...base } = request.visual.rightsDecision;
  const payload = { ...base, decisionId: "publication-rights", usePurpose: "PUBLICATION" as const };
  const publicationRights: RightsDecisionV1 = { ...payload, decisionHash: createHash("sha256").update(canonicalizeJsonValue(payload)).digest("hex") };
  const approval = { schemaVersion: "youtube-metadata-approval.v1" as const, id: "approval", workspaceId: request.workspaceId, productionRunId: "production", storyId: "story", scriptVersionId: "script", scriptOutputHash: "a".repeat(64), approvedBy: "editor", approvedAt: detailsNow.toISOString(), metadata: { title: "Titre exact approuvé", description: "Description fidèle au script approuvé.", tags: ["IA"], chapters: [], categoryId: null } };
  return { ...withSyntheticDisclosure({workspaceId:request.workspaceId,productionRunId:"production",artifactSha256:"b".repeat(64),channelProfileId:request.channelProfileId}), workspaceId: request.workspaceId, productionRunId: "production", artifactId: "master", platformConnectionId: "connection", storyTitle: request.title, objectKey: "workspaces/production/master.mp4", artifactSha256: "b".repeat(64), totalBytes: 42, storyId: "story", channelProfileId: request.channelProfileId, externalChannelId: "UC" + "a".repeat(22), publicationId: "publication", uploadAttemptId: "upload-attempt", videoId: "abc123_DEF-", scriptVersionId: "script", scriptOutputHash: "a".repeat(64), durationSeconds: 120, approval: { ...approval, contentHash: youtubeMetadataApprovalHashV1(approval) }, thumbnail: { selection, variant, objectKey: thumbnailObjectKeyV1(request.workspaceId, request.channelProfileId, variant), publicationRights, useContext: request.visual.useContext } };
}
export const testPng = Buffer.alloc(32);
Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(testPng);
testPng.writeUInt32BE(1280, 16); testPng.writeUInt32BE(720, 20);
