import { createHash } from "node:crypto";
import { StepExecutionError } from "../workflow/step-retry-policy.js";

export type YoutubeUploadPrivacyStatus = "private" | "unlisted" | "public";
export interface YoutubeApprovedUploadV2 {
  readonly schemaVersion: "youtube-approved-upload.v2";
  readonly approvalId: string;
  readonly contentHash: string;
  readonly title: string;
  readonly description: string;
  readonly privacyStatus: YoutubeUploadPrivacyStatus;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export function isYoutubeUploadPrivacyStatus(value: unknown): value is YoutubeUploadPrivacyStatus {
  return value === "private" || value === "unlisted" || value === "public";
}
export function assertYoutubeApprovedUploadV2(value: YoutubeApprovedUploadV2 | undefined): YoutubeApprovedUploadV2 {
  if (value === undefined || value === null || value.schemaVersion !== "youtube-approved-upload.v2"
    || !UUID.test(value.approvalId) || !/^[0-9a-f]{64}$/u.test(value.contentHash)
    || !isYoutubeUploadPrivacyStatus(value.privacyStatus)
    || typeof value.title !== "string" || Array.from(value.title).length < 1 || Array.from(value.title).length > 100
    || typeof value.description !== "string" || Buffer.byteLength(value.description, "utf8") > 5000
    || /[\u0000-\u0008\u000b-\u001f\u007f<>]/u.test(value.title + value.description)
    || /[\r\n\t]/u.test(value.title)) {
    throw new StepExecutionError({ code: "YOUTUBE_METADATA_APPROVAL_INVALID", classification: "PERMANENT",
      message: "Exact approved upload metadata and visibility are required." });
  }
  return Object.freeze({ ...value });
}
/** Only MediaPilot approval identity/content and the user's visibility; no Google identifiers. */
export function youtubeUploadMetadataHash(value: YoutubeApprovedUploadV2): string {
  const approved = assertYoutubeApprovedUploadV2(value);
  return createHash("sha256").update(JSON.stringify([approved.approvalId, approved.contentHash, approved.privacyStatus])).digest("hex");
}
