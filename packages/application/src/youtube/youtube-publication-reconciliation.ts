import { youtubeUploadMetadataHash, type YoutubeUploadPrivacyStatus } from "./youtube-approved-upload.js";
import {requireYoutubeSyntheticDisclosure} from "./youtube-private-upload-authority.js";
import type {SyntheticDisclosureDecisionV1} from "@mediapilot/domain";
import type { ActiveYoutubeAccessTokenEnvelope } from "./youtube-private-upload-authority.js";
import type { YoutubeQuotaScope } from "./youtube-quota.js";
import { createHash } from "node:crypto";
import type { YoutubePrivateUploadAuthority, YoutubeAccessTokenEnvelopeReader } from "./youtube-private-upload-authority.js";
import type { YoutubeAccessTokenCipher } from "./youtube-access-token.js";
import type { YoutubePrivateResumableUpload, YoutubePrivateResumableUploadResult } from "./youtube-private-resumable-upload.js";
import { StepExecutionError } from "../workflow/step-retry-policy.js";

export interface YoutubePublicationAuthority extends YoutubePrivateUploadAuthority {
  readonly storyId: string;
  readonly channelProfileId: string;
  readonly externalChannelId: string;
}
export type YoutubePublicationCommand = Parameters<YoutubePrivateResumableUpload["execute"]>[0];
export interface YoutubePublicationAuthorityReader {
  findForPublication(input: YoutubePublicationCommand): Promise<YoutubePublicationAuthority | null>;
}
export interface PublicationAttempt {
  readonly id: string;
  readonly publicationId: string;
  readonly stepRunId: string;
  readonly idempotencyKey: string;
  readonly status: "STARTED" | "UPLOADED" | "CONFIRMED" | "FAILED" | "UNKNOWN";
  readonly externalVideoId: string | null;
  readonly transportScopeVerified: boolean;
  readonly syntheticDisclosureHash?:string|null;
}
export type PublicationBlockingCode =
  | "YOUTUBE_UPLOAD_FAILED" | "YOUTUBE_UPLOAD_RESULT_UNKNOWN" | "YOUTUBE_UPLOAD_SESSION_EXPIRED"
  | "YOUTUBE_OAUTH_REAUTH_REQUIRED" | "YOUTUBE_PUBLICATION_VERIFICATION_FAILED";
export interface PublicationAttemptRepository {
  reserve(input: Readonly<{ authority: YoutubePublicationAuthority; stepRunId: string; idempotencyKey: string; occurredAt: Date; existingOnly?: true }>): Promise<Readonly<{
    outcome: "CREATED" | "EXISTING"; attempt: PublicationAttempt;
  }>>;
  recordUploaded(input: Readonly<{ attemptId: string; videoId: string; occurredAt: Date }>): Promise<void>;
  recordUnknown(input: Readonly<{ attemptId: string; code: PublicationBlockingCode; occurredAt: Date }>): Promise<"FAILED" | "UNKNOWN">;
  confirm(input: Readonly<{ attemptId: string; videoId: string; channelId: string; privacyStatus: YoutubeUploadPrivacyStatus;syntheticDisclosure:SyntheticDisclosureDecisionV1; apiContainsSyntheticMedia: boolean | null; occurredAt: Date }>): Promise<void>;
}
export interface PublicationAttemptStore {
  withExclusive<T>(authority: YoutubePublicationAuthority, operation: (repository: PublicationAttemptRepository, ownershipSignal: AbortSignal) => Promise<T>): Promise<T>;
}
export interface YoutubePrivateVideoVerifier {
  verify(input: Readonly<{ accessToken: string; videoId: string; signal: AbortSignal; quotaScope?: YoutubeQuotaScope | undefined;
    expectedPrivacyStatus?: YoutubeUploadPrivacyStatus; expectedMetadata?: Readonly<{ title: string; description: string }> }>): Promise<Readonly<{
    videoId: string; channelId: string; privacyStatus: YoutubeUploadPrivacyStatus; containsSyntheticMedia?:boolean|null;
    title?: string; description?: string;
  }>>;
}
export function publicationUploadKey(authority: YoutubePublicationAuthority): string {
  return "youtube-upload.v1:" + createHash("sha256").update(JSON.stringify([
    authority.workspaceId, authority.externalChannelId, authority.storyId,
    authority.artifactId, authority.artifactSha256,
  ])).digest("hex");
}
function blocked(code: PublicationBlockingCode): StepExecutionError {
  return new StepExecutionError({ code, classification: "PERMANENT", message: code === "YOUTUBE_UPLOAD_FAILED" ? "YouTube upload certainly failed." : "YouTube publication requires reconciliation." });
}
function blockingCode(error: unknown): PublicationBlockingCode {
  if (error instanceof StepExecutionError && (
    error.code === "YOUTUBE_UPLOAD_SESSION_EXPIRED" || error.code === "YOUTUBE_OAUTH_REAUTH_REQUIRED"
  )) return error.code;
  return "YOUTUBE_UPLOAD_RESULT_UNKNOWN";
}
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/u;

/** Confirms only exact private upload existence; never activates a production workflow. */
export class YoutubePublicationReconciliation {
  public constructor(
    private readonly authorities: YoutubePublicationAuthorityReader,
    private readonly attempts: PublicationAttemptStore,
    private readonly upload: Pick<YoutubePrivateResumableUpload, "execute" | "reconcile">,
    private readonly tokens: YoutubeAccessTokenEnvelopeReader,
    private readonly cipher: YoutubeAccessTokenCipher,
    private readonly verifier: YoutubePrivateVideoVerifier,
    private readonly now: () => Date = () => new Date(),
  ) {}
  public async execute(input: YoutubePublicationCommand): Promise<YoutubePrivateResumableUploadResult> {
    const authority = await this.authorities.findForPublication(input);
    if (authority === null || authority.workspaceId !== input.workspaceId
      || authority.productionRunId !== input.productionRunId
      || authority.platformConnectionId !== input.platformConnectionId) {
      throw new StepExecutionError({ code: "YOUTUBE_UPLOAD_QC_AUTHORITY_INVALID", classification: "PERMANENT", message: "YouTube publication authority is unavailable." });
    }
    const disclosure=requireYoutubeSyntheticDisclosure(authority,this.now());
    const metadataHash = authority.uploadMetadata === undefined ? null : youtubeUploadMetadataHash(authority.uploadMetadata);
    const expectedPrivacy = authority.uploadMetadata?.privacyStatus ?? "private";
    if(disclosure.channelProfileId!==authority.channelProfileId)throw blocked("YOUTUBE_PUBLICATION_VERIFICATION_FAILED");
    if (input.signal.aborted || (input.recoverUndispatchedInitialization && (!authority.uploadMetadata || expectedPrivacy !== "private"))) {
      throw blocked("YOUTUBE_UPLOAD_RESULT_UNKNOWN");
    }
    return this.attempts.withExclusive(authority, async (repository, ownershipSignal) => {

      const reservation = await repository.reserve({
        authority, stepRunId: input.stepRunId,
        idempotencyKey: publicationUploadKey(authority), occurredAt: this.now(),
        ...(input.recoverUndispatchedInitialization ? {existingOnly:true as const} : {}),
      });
      const attempt = reservation.attempt;
      if (attempt.status === "CONFIRMED" && attempt.syntheticDisclosureHash===disclosure.contentHash && attempt.externalVideoId !== null && VIDEO_ID.test(attempt.externalVideoId)) {
        return { status: "COMPLETED", videoId: attempt.externalVideoId };
      }
      if (attempt.status === "FAILED") throw blocked("YOUTUBE_UPLOAD_FAILED");
      const beforeProviderCall = async () => {
        const current = await this.authorities.findForPublication(input);
        if (current === null || requireYoutubeSyntheticDisclosure(current,this.now()).contentHash!==disclosure.contentHash || current.channelProfileId!==authority.channelProfileId || publicationUploadKey(current) !== attempt.idempotencyKey
          || current.platformConnectionId !== authority.platformConnectionId
          || current.productionRunId !== authority.productionRunId
          || current.objectKey !== authority.objectKey || current.totalBytes !== authority.totalBytes
          || current.storyTitle !== authority.storyTitle
          || (current.uploadMetadata === undefined ? null : youtubeUploadMetadataHash(current.uploadMetadata)) !== metadataHash
          || current.uploadMetadata?.title !== authority.uploadMetadata?.title
          || current.uploadMetadata?.description !== authority.uploadMetadata?.description) {
          throw new StepExecutionError({code:"YOUTUBE_UPLOAD_QC_AUTHORITY_INVALID",classification:"PERMANENT",
            message:"YouTube publication authority changed."});
        }
      };
      const guardedInput = {
        ...input, signal: AbortSignal.any([input.signal, ownershipSignal]),
        expectedExternalChannelId: authority.externalChannelId,
        quotaScope: {workspaceId:authority.workspaceId,channelProfileId:authority.channelProfileId,platformConnectionId:authority.platformConnectionId},
        probeOnly: !attempt.transportScopeVerified, beforeProviderCall,
      };
      const wasAlreadyUploaded = attempt.externalVideoId !== null && attempt.transportScopeVerified && expectedPrivacy === "private" && authority.uploadMetadata !== undefined;
      let videoId = attempt.externalVideoId;
      if (videoId === null) {
        try {
          const result = !input.recoverUndispatchedInitialization && reservation.outcome === "CREATED" && attempt.status === "STARTED"
            ? await this.upload.execute(guardedInput) : await this.upload.reconcile(guardedInput);
          if (!VIDEO_ID.test(result.videoId)) throw blocked("YOUTUBE_UPLOAD_RESULT_UNKNOWN");
          videoId = result.videoId;
          // Persist before lookup; a crash resumes lookup, never videos.insert.
          await repository.recordUploaded({ attemptId: attempt.id, videoId, occurredAt: this.now() });
        } catch (error) {
          const code = blockingCode(error);
          const state = await repository.recordUnknown({ attemptId: attempt.id, code, occurredAt: this.now() });
          throw blocked(state === "FAILED" ? "YOUTUBE_UPLOAD_FAILED" : code);
        }
      }
      let verificationToken:ActiveYoutubeAccessTokenEnvelope|null=null;
      try {
        if (!VIDEO_ID.test(videoId)) throw blocked("YOUTUBE_PUBLICATION_VERIFICATION_FAILED");
        const token = verificationToken = await this.tokens.findActive({
          workspaceId: authority.workspaceId, platformConnectionId: authority.platformConnectionId, occurredAt: this.now(), expectedExternalChannelId: authority.externalChannelId,
        });
        if (token === null) throw blocked("YOUTUBE_OAUTH_REAUTH_REQUIRED");
        await beforeProviderCall();
        const proof = await this.verifier.verify({
          accessToken: this.cipher.decrypt(token.encryptedAccessToken), videoId, signal: guardedInput.signal, quotaScope: guardedInput.quotaScope,
          expectedPrivacyStatus: expectedPrivacy,
          ...(authority.uploadMetadata === undefined ? {} : {expectedMetadata:{title:authority.uploadMetadata.title,description:authority.uploadMetadata.description}}),
        });
        const apiContainsSyntheticMedia = proof.containsSyntheticMedia ?? null;
        const disclosureMatches = apiContainsSyntheticMedia === disclosure.containsSyntheticMedia ||
          (apiContainsSyntheticMedia === null && wasAlreadyUploaded);
        if (proof.videoId !== videoId || proof.channelId !== authority.externalChannelId || proof.privacyStatus !== expectedPrivacy || !disclosureMatches
          || authority.uploadMetadata !== undefined && (proof.title !== authority.uploadMetadata.title || proof.description !== authority.uploadMetadata.description)) {
          throw blocked("YOUTUBE_PUBLICATION_VERIFICATION_FAILED");
        }
        await beforeProviderCall();
        await repository.confirm({
          attemptId: attempt.id, videoId, channelId: proof.channelId, privacyStatus: proof.privacyStatus,
          syntheticDisclosure: disclosure, apiContainsSyntheticMedia, occurredAt: this.now(),
        });
        return { status: "COMPLETED", videoId };
      } catch (error) {
        const code = error instanceof StepExecutionError && error.code === "YOUTUBE_OAUTH_REAUTH_REQUIRED"
          ? "YOUTUBE_OAUTH_REAUTH_REQUIRED" : "YOUTUBE_PUBLICATION_VERIFICATION_FAILED";
        if(code==="YOUTUBE_OAUTH_REAUTH_REQUIRED" && verificationToken!==null)
          await this.tokens.markReauthRequired?.({workspaceId:authority.workspaceId,platformConnectionId:authority.platformConnectionId,
            encryptedAccessToken:verificationToken.encryptedAccessToken,occurredAt:this.now()});
        if(attempt.status!=="CONFIRMED")await repository.recordUnknown({ attemptId: attempt.id, code, occurredAt: this.now() });
        throw blocked(code);
      }
    });
  }
}
