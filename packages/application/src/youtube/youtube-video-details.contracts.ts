import type { YoutubeQuotaScope } from "./youtube-quota.js";
import type { RightsDecisionV1, RightsUseContextV1, ThumbnailSelectionV1, ThumbnailVariantV1 } from "@mediapilot/domain";
import type { YoutubePublicationAuthority } from "./youtube-publication-reconciliation.js";

export interface YoutubeEditorialMetadataV1 {
  readonly title: string;
  /** Exact final description, including any approved chapter lines. */
  readonly description: string;
  readonly tags: readonly string[];
  readonly chapters: readonly Readonly<{ startSeconds: number; title: string }>[];
  /** Null preserves the current remote category; never invent one. */
  readonly categoryId: string | null;
}
export interface YoutubeMetadataApprovalV1 {
  readonly schemaVersion: "youtube-metadata-approval.v1";
  readonly id: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly storyId: string;
  readonly scriptVersionId: string;
  readonly scriptOutputHash: string;
  readonly approvedBy: string;
  readonly approvedAt: string;
  readonly metadata: YoutubeEditorialMetadataV1;
  readonly contentHash: string;
}
export interface YoutubeVideoDetailsCommand {
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly platformConnectionId: string;
  readonly signal: AbortSignal;
}
export interface YoutubeSelectedThumbnailV1 {
  readonly selection: ThumbnailSelectionV1;
  readonly variant: ThumbnailVariantV1;
  readonly objectKey: string;
  readonly publicationRights: RightsDecisionV1;
  readonly useContext: RightsUseContextV1;
}
export interface YoutubeVideoDetailsAuthority extends YoutubePublicationAuthority {
  readonly publicationId: string;
  readonly uploadAttemptId: string;
  readonly videoId: string;
  readonly scriptVersionId: string;
  readonly scriptOutputHash: string;
  readonly durationSeconds: number;
  readonly approval: YoutubeMetadataApprovalV1;
  readonly thumbnail: YoutubeSelectedThumbnailV1;
}
export interface YoutubeVideoDetailsAuthorityReader {
  findForDetails(input: YoutubeVideoDetailsCommand): Promise<YoutubeVideoDetailsAuthority | null>;
}
export interface YoutubeThumbnailPngV1 {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly sourceSha256: string;
  readonly renderer: string;
}
export interface YoutubeSelectedThumbnailMedia {
  materialize(input: Readonly<{ authority: YoutubeVideoDetailsAuthority; signal: AbortSignal }>): Promise<YoutubeThumbnailPngV1>;
}
export interface YoutubeRemoteVideoDetails {
  readonly videoId: string;
  readonly channelId: string;
  readonly privacyStatus: "private";
  readonly etag: string;
  readonly containsSyntheticMedia?:boolean|null;
  readonly snippet: Readonly<{
    title: string; description: string; tags: readonly string[]; categoryId: string;
    defaultLanguage?: string; defaultAudioLanguage?: string;
  }>;
  readonly thumbnailUrls: readonly string[];
}
export interface YoutubeVideoDetailsProvider {
  read(input: Readonly<{ accessToken: string; videoId: string; signal: AbortSignal; quotaScope?: YoutubeQuotaScope | undefined }>): Promise<YoutubeRemoteVideoDetails>;
  updateMetadata(input: Readonly<{ accessToken: string; video: YoutubeRemoteVideoDetails; metadata: YoutubeEditorialMetadataV1; signal: AbortSignal; quotaScope?: YoutubeQuotaScope | undefined }>): Promise<void>;
  setThumbnail(input: Readonly<{ accessToken: string; videoId: string; png: Uint8Array; signal: AbortSignal; quotaScope?: YoutubeQuotaScope | undefined }>): Promise<Readonly<{ urls: readonly string[] }>>;
  /** Successful set receipt plus a bounded decoded CDN image consistency check; never claims remote byte equality. */
  verifyThumbnail(input: Readonly<{ accessToken: string; videoId: string; png: Uint8Array; urls: readonly string[]; signal: AbortSignal; quotaScope?: YoutubeQuotaScope | undefined }>): Promise<void>;
}
export type YoutubeVideoDetailsPhase = "RESERVED" | "METADATA_DISPATCHED" | "METADATA_VERIFIED" | "THUMBNAIL_DISPATCHED" | "CONFIRMED" | "BLOCKED";
export interface YoutubeVideoDetailsCheckpoint {
  readonly phase: YoutubeVideoDetailsPhase;
  readonly operationKey: string;
}
export interface YoutubeVideoDetailsRepository {
  reserve(input: Readonly<{ authority: YoutubeVideoDetailsAuthority; operationKey: string; pngSha256: string; renderer: string; occurredAt: Date }>): Promise<YoutubeVideoDetailsCheckpoint>;
  transition(input: Readonly<{ publicationId: string; operationKey: string; from: YoutubeVideoDetailsPhase; to: YoutubeVideoDetailsPhase; errorCode: string | null; occurredAt: Date }>): Promise<void>;
}
export interface YoutubeVideoDetailsStore {
  withExclusive<T>(authority: YoutubeVideoDetailsAuthority, operation: (repository: YoutubeVideoDetailsRepository, signal: AbortSignal) => Promise<T>): Promise<T>;
}
export interface YoutubeMetadataApprovalRepository {
  /** Checks the exact completed production, approved script and authenticated editorial membership in the same transaction. */
  approve(input: Readonly<{ workspaceId: string; productionRunId: string; scriptVersionId: string; actorId: string; metadata: unknown; occurredAt: Date }>): Promise<YoutubeMetadataApprovalV1>;
}
