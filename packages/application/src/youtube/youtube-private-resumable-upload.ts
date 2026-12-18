import { assertYoutubeApprovedUploadV2, youtubeUploadMetadataHash, type YoutubeUploadPrivacyStatus } from "./youtube-approved-upload.js";
import {requireYoutubeSyntheticDisclosure} from "./youtube-private-upload-authority.js";
import type { YoutubeQuotaScope } from "./youtube-quota.js";
import type { Readable } from "node:stream";

import type { YoutubeAccessTokenCipher } from "./youtube-access-token.js";
import type {
  YoutubeAccessTokenEnvelopeReader,
  YoutubePrivateUploadAuthority,
  YoutubePrivateUploadAuthorityReader,
} from "./youtube-private-upload-authority.js";
import type { YoutubeResumableSessionUriCipher } from "./youtube-resumable-session-uri.js";
import type {
  YoutubeResumableUploadSession,
  YoutubeResumableUploadSessionRepository,
} from "./youtube-resumable-upload-session.js";
import {
  StepExecutionError,
  StepRetryPolicy,
} from "../workflow/step-retry-policy.js";

export const YOUTUBE_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_ACTIVE_TRANSPORT_ATTEMPTS = 3;
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/u;

export type YoutubeResumableTransferResult =
  | Readonly<{ kind: "INCOMPLETE"; nextByteOffset: number }>
  | Readonly<{ kind: "COMPLETED"; videoId: string }>
  | Readonly<{ kind: "EXPIRED" }>;

export interface YoutubeResumableUploadProvider {
  initialize(input: Readonly<{
    accessToken: string;
    title: string;
    description: string;
    privacyStatus: YoutubeUploadPrivacyStatus;
    containsSyntheticMedia:boolean;
    totalBytes: number;
    signal: AbortSignal;
    quotaScope?: YoutubeQuotaScope | undefined;
  }>): Promise<Readonly<{ kind: "ACTIVE"; sessionUri: string }>>;
  probe(input: Readonly<{
    accessToken: string;
    sessionUri: string;
    totalBytes: number;
    signal: AbortSignal;
    quotaScope?: YoutubeQuotaScope | undefined;
  }>): Promise<YoutubeResumableTransferResult>;
  uploadChunk(input: Readonly<{
    accessToken: string;
    sessionUri: string;
    totalBytes: number;
    startByte: number;
    endByte: number;
    contentLength: number;
    body: Readable;
    signal: AbortSignal;
    quotaScope?: YoutubeQuotaScope | undefined;
  }>): Promise<YoutubeResumableTransferResult>;
}

export interface YoutubePrivateUploadMediaStorage {
  materialize(expected: Readonly<{
    objectKey: string;
    sha256: string;
    totalBytes: number;
  }>): Promise<Readonly<{
    sizeBytes: number;
    sha256: string;
    openRange(startByte: number, endByte: number): Readable;
    cleanup(): Promise<void>;
  }>>;
}

export interface YoutubeResumableUploadProviderErrorInput {
  readonly code:
    | "YOUTUBE_OAUTH_REAUTH_REQUIRED"
    | "YOUTUBE_DATA_ACCESS_BLOCKED"
    | "YOUTUBE_UPLOAD_TRANSIENT"
    | "YOUTUBE_UPLOAD_RESULT_UNKNOWN"
    | "YOUTUBE_UPLOAD_FAILED";
  readonly message: string;
  readonly retryable: boolean;
  readonly resultUnknown: boolean;
  readonly credentialRejected?: boolean;
}

export class YoutubeResumableUploadProviderError extends Error {
  public readonly code: YoutubeResumableUploadProviderErrorInput["code"];
  public readonly retryable: boolean;
  public readonly resultUnknown: boolean;
  public readonly credentialRejected: boolean;

  public constructor(input: YoutubeResumableUploadProviderErrorInput) {
    super(input.message);
    this.name = "YoutubeResumableUploadProviderError";
    this.code = input.code;
    this.retryable = input.retryable;
    this.resultUnknown = input.resultUnknown;
    this.credentialRejected = input.credentialRejected ?? (input.code==="YOUTUBE_OAUTH_REAUTH_REQUIRED");
  }
}

class UploadReauthenticationError extends StepExecutionError {
  public constructor(public readonly credentialRejected:boolean) {
    super({code:"YOUTUBE_OAUTH_REAUTH_REQUIRED",classification:"PERMANENT",message:"YouTube OAuth reauthentication is required."});
  }
}

export type YoutubePrivateResumableUploadResult = Readonly<{
  status: "COMPLETED";
  videoId: string;
}>;

export interface YoutubePrivateResumableUploadOptions {
  readonly now?: () => Date;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly retryPolicy?: StepRetryPolicy;
}

function failure(
  code: string,
  message: string,
  classification: "PERMANENT" | "TRANSIENT" = "PERMANENT",
): StepExecutionError {
  return new StepExecutionError({ classification, code, message });
}

function completed(videoId: string): YoutubePrivateResumableUploadResult {
  if (!VIDEO_ID_PATTERN.test(videoId)) {
    throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "YouTube upload result is unknown.");
  }
  return Object.freeze({ status: "COMPLETED", videoId });
}

function assertCommand(input: Readonly<{
  stepRunId: string;
  workspaceId: string;
  productionRunId: string;
  platformConnectionId: string;
  signal: AbortSignal;
}>): void {
  if (
    [input.stepRunId, input.workspaceId, input.productionRunId, input.platformConnectionId]
      .some((value) => typeof value !== "string" || value.trim() === "")
  ) throw failure("YOUTUBE_UPLOAD_INPUT_INVALID", "YouTube upload input is invalid.");
  if (input.signal.aborted) {
    throw failure("YOUTUBE_UPLOAD_ABORTED", "YouTube upload was aborted.", "TRANSIENT");
  }
}

export interface YoutubePrivateUploadInput {
  readonly stepRunId: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly platformConnectionId: string;
  readonly signal: AbortSignal;
  readonly quotaScope?: YoutubeQuotaScope | undefined;
  readonly expectedExternalChannelId?: string;
  readonly probeOnly?: boolean;
  readonly recoverUndispatchedInitialization?: true;
  readonly beforeProviderCall?: () => Promise<void>;
}

export class YoutubePrivateResumableUpload {
  private readonly now: () => Date;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly retryPolicy: StepRetryPolicy;

  public constructor(
    private readonly authorities: YoutubePrivateUploadAuthorityReader,
    private readonly tokens: YoutubeAccessTokenEnvelopeReader,
    private readonly accessTokenCipher: YoutubeAccessTokenCipher,
    private readonly sessionUriCipher: YoutubeResumableSessionUriCipher,
    private readonly sessions: YoutubeResumableUploadSessionRepository,
    private readonly provider: YoutubeResumableUploadProvider,
    private readonly media: YoutubePrivateUploadMediaStorage,
    options: YoutubePrivateResumableUploadOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.retryPolicy = options.retryPolicy ?? new StepRetryPolicy({
      baseDelayMs: 250,
      maxDelayMs: 1_000,
      jitterRatio: 0,
      random: () => 0,
    });
  }

  public execute(input: YoutubePrivateUploadInput): Promise<YoutubePrivateResumableUploadResult> {
    return this.run(input, false);
  }

  public reconcile(input: YoutubePrivateUploadInput): Promise<YoutubePrivateResumableUploadResult> {
    return this.run(input, true);
  }

  private async run(input: YoutubePrivateUploadInput, reconcileUnknown: boolean): Promise<YoutubePrivateResumableUploadResult> {
    assertCommand(input);
    const authority = await this.authorities.findForUpload({
      workspaceId: input.workspaceId,
      productionRunId: input.productionRunId,
      platformConnectionId: input.platformConnectionId, stepRunId: input.stepRunId,
    });
    if (authority === null) {
      throw failure("YOUTUBE_UPLOAD_QC_AUTHORITY_INVALID", "YouTube upload quality authority is unavailable.");
    }

    const disclosure=requireYoutubeSyntheticDisclosure(authority,this.now());
    const metadataHash = authority.uploadMetadata === undefined ? null : youtubeUploadMetadataHash(authority.uploadMetadata);
    const beforeProviderCall=async()=>{
      const current=await this.authorities.findForUpload({
        workspaceId:input.workspaceId,productionRunId:input.productionRunId,platformConnectionId:input.platformConnectionId,stepRunId:input.stepRunId,
      });
      if(current===null||requireYoutubeSyntheticDisclosure(current,this.now()).contentHash!==disclosure.contentHash
        ||current.workspaceId!==authority.workspaceId||current.productionRunId!==authority.productionRunId
        ||current.platformConnectionId!==authority.platformConnectionId||current.artifactId!==authority.artifactId
        ||current.objectKey!==authority.objectKey||current.artifactSha256!==authority.artifactSha256
        ||current.totalBytes!==authority.totalBytes||current.storyTitle!==authority.storyTitle
        || (current.uploadMetadata === undefined ? null : youtubeUploadMetadataHash(current.uploadMetadata)) !== metadataHash
        || current.uploadMetadata?.title !== authority.uploadMetadata?.title
        || current.uploadMetadata?.description !== authority.uploadMetadata?.description)
        throw failure("YOUTUBE_SYNTHETIC_DISCLOSURE_REQUIRED","YouTube disclosure or media authority changed.");
      await input.beforeProviderCall?.();
    };

    const previous = await this.sessions.findByStepRun({ workspaceId: input.workspaceId, stepRunId: input.stepRunId });
    if (reconcileUnknown && previous === null) throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "YouTube upload result is unknown.");
    // Existing transport evidence may be reconciled; a legacy receipt never authorizes a new insertion.
    if (previous === null) assertYoutubeApprovedUploadV2(authority.uploadMetadata);
    const reservedMetadataHash = previous === null ? metadataHash : previous.uploadMetadataHash ?? null;
    if (reservedMetadataHash !== null && reservedMetadataHash !== metadataHash)
      throw failure("YOUTUBE_METADATA_APPROVAL_CONFLICT", "Upload metadata differs from the reserved operation.");

    const reservation = await this.sessions.reserve({
      stepRunId: input.stepRunId,
      workspaceId: authority.workspaceId,
      productionRunId: authority.productionRunId,
      artifactId: authority.artifactId,
      platformConnectionId: authority.platformConnectionId,
      objectKey: authority.objectKey,
      artifactSha256: authority.artifactSha256,
      totalBytes: authority.totalBytes,
      uploadMetadataHash: reservedMetadataHash,
      occurredAt: this.now(),
    });

    if ((reservation.session.uploadMetadataHash ?? null) !== reservedMetadataHash)
      throw failure("YOUTUBE_METADATA_APPROVAL_CONFLICT", "Upload reservation metadata conflicts.");
    if (reservation.session.status === "COMPLETED") {
      return completed(reservation.session.externalVideoId ?? "");
    }
    if (reservation.session.status === "RESULT_UNKNOWN" && !reconcileUnknown) {
      throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "YouTube upload result is unknown.");
    }
    if (reservation.session.status === "EXPIRED") {
      throw failure("YOUTUBE_UPLOAD_SESSION_EXPIRED", "YouTube resumable upload session expired.");
    }
    if (reservation.session.status === "FAILED") {
      throw failure("YOUTUBE_UPLOAD_FAILED", "YouTube upload previously failed.");
    }
    if (reservation.outcome === "EXISTING" && reservation.session.status === "RESERVED") {
      await this.sessions.markResultUnknown({
        sessionId: reservation.session.id,
        expectedVersion: reservation.session.version,
        occurredAt: this.now(),
      });
      throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "YouTube upload result is unknown.");
    }

    const access = await this.tokens.findActive({
      workspaceId: input.workspaceId,
      platformConnectionId: input.platformConnectionId,
      occurredAt: this.now(),
      ...(input.expectedExternalChannelId === undefined ? {} : { expectedExternalChannelId: input.expectedExternalChannelId }),
    });
    if (access === null) {
      throw failure("YOUTUBE_OAUTH_REAUTH_REQUIRED", "YouTube OAuth reauthentication is required.");
    }
    let accessToken: string;
    try {
      accessToken = this.accessTokenCipher.decrypt(access.encryptedAccessToken);
    } catch {
      throw failure("YOUTUBE_OAUTH_REAUTH_REQUIRED", "YouTube OAuth reauthentication is required.");
    }

    try {
    let active = reservation.session;
    let freshlyActivated = false;
    if (reconcileUnknown && input.recoverUndispatchedInitialization && !input.probeOnly
      && active.status === "RESULT_UNKNOWN" && active.encryptedSessionUri === null) {
      const approved = assertYoutubeApprovedUploadV2(authority.uploadMetadata);
      if (approved.privacyStatus !== "private" || active.uploadMetadataHash !== metadataHash) {
        throw failure("YOUTUBE_METADATA_APPROVAL_CONFLICT", "Private recovery requires the original approved metadata.");
      }
      await beforeProviderCall();
      const reconciled = await this.sessions.claimUndispatchedInitialization?.({
        sessionId:active.id, expectedVersion:active.version, occurredAt:this.now(),
      });
      if (!reconciled) throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "No positive pre-dispatch evidence is available.");
      active = reconciled;
    }
    if (active.status === "RESERVED") {
      active = await this.initialize(active, authority, accessToken, input.signal, beforeProviderCall, input.quotaScope);
      freshlyActivated = true;
    }
    if ((active.status !== "ACTIVE" && !(reconcileUnknown && active.status === "RESULT_UNKNOWN")) || active.encryptedSessionUri === null) {
      throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "YouTube upload result is unknown.");
    }

    let sessionUri: string;
    try {
      sessionUri = this.sessionUriCipher.decrypt(active.encryptedSessionUri);
    } catch {
      await this.sessions.fail({
        sessionId: active.id,
        expectedVersion: active.version,
        occurredAt: this.now(),
      });
      throw failure("YOUTUBE_UPLOAD_FAILED", "YouTube resumable upload session is invalid.");
    }

    if (!freshlyActivated) {
      const probe = await this.probe(active, sessionUri, accessToken, input.signal, beforeProviderCall, input.quotaScope);
      if (probe.result !== null) return probe.result;
      active = probe.session;
    }

    if (input.probeOnly) {
      if (active.status !== "RESULT_UNKNOWN") await this.sessions.markResultUnknown({
        sessionId: active.id, expectedVersion: active.version, occurredAt: this.now(),
      });
      throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "Legacy upload channel scope is unproven.");
    }

    const materialized = await this.media.materialize({
      objectKey: authority.objectKey,
      sha256: authority.artifactSha256,
      totalBytes: authority.totalBytes,
    });
    try {
      if (
        materialized.sizeBytes !== authority.totalBytes ||
        materialized.sha256 !== authority.artifactSha256
      ) {
        await this.sessions.fail({ sessionId: active.id, expectedVersion: active.version, occurredAt: this.now() });
        throw failure("YOUTUBE_UPLOAD_MEDIA_INVALID", "YouTube upload media diverges from durable authority.");
      }

      return await this.transfer(active, sessionUri, accessToken, materialized, input.signal, beforeProviderCall, input.quotaScope);
    } finally {
      await materialized.cleanup();
    }
    } catch(error) {
      if(error instanceof StepExecutionError && error.code==="YOUTUBE_OAUTH_REAUTH_REQUIRED"
        && !(error instanceof UploadReauthenticationError && !error.credentialRejected))
        await this.tokens.markReauthRequired?.({workspaceId:input.workspaceId,platformConnectionId:input.platformConnectionId,
          encryptedAccessToken:access.encryptedAccessToken,occurredAt:this.now()});
      throw error;
    }
  }

  private async initialize(
    reserved: YoutubeResumableUploadSession,
    authority: YoutubePrivateUploadAuthority,
    accessToken: string,
    signal: AbortSignal,
    beforeProviderCall?: () => Promise<void>,
    quotaScope?: YoutubeQuotaScope,
  ): Promise<YoutubeResumableUploadSession> {
    const approved = assertYoutubeApprovedUploadV2(authority.uploadMetadata);
    if (reserved.uploadMetadataHash !== youtubeUploadMetadataHash(approved))
      throw failure("YOUTUBE_METADATA_APPROVAL_CONFLICT", "Upload initialization requires the exact reserved approval.");
    try {
      await beforeProviderCall?.();
      const initialized = await this.provider.initialize({
        accessToken,
        title: approved.title,
        description: approved.description,
        privacyStatus: approved.privacyStatus,
        containsSyntheticMedia:requireYoutubeSyntheticDisclosure(authority,this.now()).containsSyntheticMedia as boolean,
        totalBytes: authority.totalBytes,
        signal,
        quotaScope,
      });
      const encryptedSessionUri = this.sessionUriCipher.encrypt(initialized.sessionUri);
      return await this.sessions.activate({
        sessionId: reserved.id,
        expectedVersion: reserved.version,
        encryptedSessionUri,
        occurredAt: this.now(),
      });
    } catch (error) {
      if (error instanceof YoutubeResumableUploadProviderError && error.code === "YOUTUBE_DATA_ACCESS_BLOCKED") {
        await this.sessions.markResultUnknown({sessionId:reserved.id,expectedVersion:reserved.version,occurredAt:this.now(),g03BlockedBeforeDispatch:true});
        throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "G03 prevented upload initialization.");
      }
      if (error instanceof YoutubeResumableUploadProviderError && error.code === "YOUTUBE_OAUTH_REAUTH_REQUIRED") {
        await this.sessions.fail({ sessionId: reserved.id, expectedVersion: reserved.version, occurredAt: this.now() });
        throw new UploadReauthenticationError(error.credentialRejected);
      }
      if (error instanceof YoutubeResumableUploadProviderError && !error.resultUnknown) {
        await this.sessions.fail({ sessionId: reserved.id, expectedVersion: reserved.version, occurredAt: this.now() });
        throw failure(error.code, error.message, error.retryable ? "TRANSIENT" : "PERMANENT");
      }
      await this.sessions.markResultUnknown({
        sessionId: reserved.id,
        expectedVersion: reserved.version,
        occurredAt: this.now(),
      });
      throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "YouTube upload result is unknown.");
    }
  }

  private async probe(
    active: YoutubeResumableUploadSession,
    sessionUri: string,
    accessToken: string,
    signal: AbortSignal,
    beforeProviderCall?: () => Promise<void>,
    quotaScope?: YoutubeQuotaScope,
  ): Promise<Readonly<{ session: YoutubeResumableUploadSession; result: YoutubePrivateResumableUploadResult | null }>> {
    let lastError: YoutubeResumableUploadProviderError | null = null;
    for (let attempt = 1; attempt <= MAX_ACTIVE_TRANSPORT_ATTEMPTS; attempt += 1) {
      try {
        await beforeProviderCall?.();
        const response = await this.provider.probe({
          accessToken,
          sessionUri,
          totalBytes: active.totalBytes,
          signal,
          quotaScope,
        });
        return this.applyTransferResponse(active, response);
      } catch (error) {
        if (!(error instanceof YoutubeResumableUploadProviderError)) {
          lastError = new YoutubeResumableUploadProviderError({
            code: "YOUTUBE_UPLOAD_RESULT_UNKNOWN",
            message: "YouTube upload result is unknown.",
            retryable: false,
            resultUnknown: true,
          });
          break;
        }
        if (error.code === "YOUTUBE_OAUTH_REAUTH_REQUIRED") throw new UploadReauthenticationError(error.credentialRejected);
        lastError = error;
        if (!error.retryable || attempt === MAX_ACTIVE_TRANSPORT_ATTEMPTS) break;
        await this.backoff(attempt);
      }
    }
    if (lastError?.resultUnknown === false) {
      await this.sessions.fail({ sessionId: active.id, expectedVersion: active.version, occurredAt: this.now() });
      throw failure(lastError.code, lastError.message, lastError.retryable ? "TRANSIENT" : "PERMANENT");
    }
    if (active.status !== "RESULT_UNKNOWN") await this.sessions.markResultUnknown({ sessionId: active.id, expectedVersion: active.version, occurredAt: this.now() });
    throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "YouTube upload result is unknown.");
  }

  private async applyTransferResponse(
    active: YoutubeResumableUploadSession,
    response: YoutubeResumableTransferResult,
  ): Promise<Readonly<{ session: YoutubeResumableUploadSession; result: YoutubePrivateResumableUploadResult | null }>> {
    if (response.kind === "EXPIRED") {
      await this.sessions.expire({ sessionId: active.id, expectedVersion: active.version, occurredAt: this.now() });
      throw failure("YOUTUBE_UPLOAD_SESSION_EXPIRED", "YouTube resumable upload session expired.");
    }
    if (response.kind === "COMPLETED") {
      if (!VIDEO_ID_PATTERN.test(response.videoId)) {
        if (active.status !== "RESULT_UNKNOWN") await this.sessions.markResultUnknown({ sessionId: active.id, expectedVersion: active.version, occurredAt: this.now() });
        throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "YouTube upload result is unknown.");
      }
      const done = await this.sessions.complete({
        sessionId: active.id,
        expectedVersion: active.version,
        externalVideoId: response.videoId,
        occurredAt: this.now(),
      });
      return Object.freeze({ session: done, result: completed(response.videoId) });
    }
    try {
      this.assertConfirmedOffset(response.nextByteOffset, active.totalBytes);
    } catch (error) {
      if (active.status !== "RESULT_UNKNOWN") await this.sessions.markResultUnknown({
        sessionId: active.id, expectedVersion: active.version, occurredAt: this.now(),
      });
      throw error;
    }
    if (response.nextByteOffset < active.nextByteOffset) {
      throw failure("YOUTUBE_UPLOAD_RANGE_INVALID", "YouTube upload confirmed an incoherent byte range.");
    }
    if (response.nextByteOffset === active.totalBytes) {
      if (active.status !== "RESULT_UNKNOWN") await this.sessions.markResultUnknown({ sessionId: active.id, expectedVersion: active.version, occurredAt: this.now() });
      throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "YouTube upload result is unknown.");
    }
    if (response.nextByteOffset === active.nextByteOffset && active.status === "ACTIVE") {
      return Object.freeze({ session: active, result: null });
    }
    const confirmed = await this.sessions.confirmOffset({
      sessionId: active.id,
      expectedVersion: active.version,
      nextByteOffset: response.nextByteOffset,
      occurredAt: this.now(),
    });
    return Object.freeze({ session: confirmed, result: null });
  }

  private async transfer(
    initial: YoutubeResumableUploadSession,
    sessionUri: string,
    accessToken: string,
    media: Awaited<ReturnType<YoutubePrivateUploadMediaStorage["materialize"]>>,
    signal: AbortSignal,
    beforeProviderCall?: () => Promise<void>,
    quotaScope?: YoutubeQuotaScope,
  ): Promise<YoutubePrivateResumableUploadResult> {
    let active = initial;
    while (active.nextByteOffset < active.totalBytes) {
      if (signal.aborted) throw failure("YOUTUBE_UPLOAD_ABORTED", "YouTube upload was aborted.", "TRANSIENT");
      const startByte = active.nextByteOffset;
      const endByte = Math.min(startByte + YOUTUBE_UPLOAD_CHUNK_BYTES, active.totalBytes) - 1;
      let shouldRetry = true;
      for (let attempt = 1; attempt <= MAX_ACTIVE_TRANSPORT_ATTEMPTS && shouldRetry; attempt += 1) {
        shouldRetry = false;
        try {
          await beforeProviderCall?.();
          const response = await this.provider.uploadChunk({
            accessToken,
            sessionUri,
            totalBytes: active.totalBytes,
            startByte,
            endByte,
            contentLength: endByte - startByte + 1,
            body: media.openRange(startByte, endByte),
            signal,
            quotaScope,
          });
          if (response.kind === "INCOMPLETE" && (
            response.nextByteOffset <= startByte ||
            response.nextByteOffset > endByte + 1
          )) {
            throw new YoutubeResumableUploadProviderError({
              code: "YOUTUBE_UPLOAD_RESULT_UNKNOWN",
              message: "YouTube upload result is unknown.",
              retryable: false,
              resultUnknown: true,
            });
          }
          const applied = await this.applyTransferResponse(active, response);
          if (applied.result !== null) return applied.result;
          active = applied.session;
        } catch (error) {
          if (error instanceof StepExecutionError) throw error;
          if (!(error instanceof YoutubeResumableUploadProviderError)) {
            if (active.status !== "RESULT_UNKNOWN") await this.sessions.markResultUnknown({ sessionId: active.id, expectedVersion: active.version, occurredAt: this.now() });
            throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "YouTube upload result is unknown.");
          }
          if (error.code === "YOUTUBE_OAUTH_REAUTH_REQUIRED") throw new UploadReauthenticationError(error.credentialRejected);
          if (!error.resultUnknown) {
            await this.sessions.fail({ sessionId: active.id, expectedVersion: active.version, occurredAt: this.now() });
            throw failure(error.code, error.message, error.retryable ? "TRANSIENT" : "PERMANENT");
          }
          const probed = await this.probe(active, sessionUri, accessToken, signal, beforeProviderCall, quotaScope);
          if (probed.result !== null) return probed.result;
          active = probed.session;
          if (active.nextByteOffset !== startByte) break;
          if (!error.retryable || attempt === MAX_ACTIVE_TRANSPORT_ATTEMPTS) {
            if (active.status !== "RESULT_UNKNOWN") await this.sessions.markResultUnknown({ sessionId: active.id, expectedVersion: active.version, occurredAt: this.now() });
            throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "YouTube upload result is unknown.");
          }
          await this.backoff(attempt);
          shouldRetry = true;
        }
      }
    }
    if (active.status !== "RESULT_UNKNOWN") await this.sessions.markResultUnknown({ sessionId: active.id, expectedVersion: active.version, occurredAt: this.now() });
    throw failure("YOUTUBE_UPLOAD_RESULT_UNKNOWN", "YouTube upload result is unknown.");
  }

  private assertConfirmedOffset(offset: number, totalBytes: number): void {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > totalBytes ||
      (offset < totalBytes && offset % (256 * 1024) !== 0)
    ) throw failure("YOUTUBE_UPLOAD_RANGE_INVALID", "YouTube upload confirmed an incoherent byte range.");
  }

  private async backoff(attemptNumber: number): Promise<void> {
    const decision = this.retryPolicy.decide({
      attemptNumber,
      maxAttempts: MAX_ACTIVE_TRANSPORT_ATTEMPTS,
      failure: {
        classification: "TRANSIENT",
        code: "YOUTUBE_UPLOAD_TRANSIENT",
        message: "YouTube upload transport is temporarily unavailable.",
      },
    });
    if (decision.outcome === "RETRY") await this.sleep(decision.delayMs);
  }
}
