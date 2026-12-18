import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import type { YoutubePrivateVideoVerifier } from "../youtube/youtube-publication-reconciliation.js";
import type { YoutubeResumableUploadProvider } from "../youtube/youtube-private-resumable-upload.js";
import type { ChannelProvisioningScope } from "./channel-provisioning.repository.js";

export type ChannelPrivateTestStatus = "AUTHORIZED" | "RUNNING" | "CONFIRMED" | "FAILED" | "UNKNOWN";
export type ChannelPrivateTestOutcome =
  | Readonly<{ status: "FAILED" }>
  | Readonly<{ status: "UNKNOWN"; videoIdentityHash?: string }>
  | Readonly<{ status: "CONFIRMED"; videoIdentityHash: string; observedAt: Date; visibility: "private" }>;

export interface ChannelPrivateTestReceipt {
  readonly testId: string;
  readonly profileVersion: number;
  readonly status: ChannelPrivateTestStatus;
}

export interface ChannelPrivateTestTarget {
  readonly testId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly platformConnectionId: string;
  readonly externalChannelId: string;
  readonly fixtureHash: string;
}

export type ChannelPrivateTestAvailability = "UNCONNECTED" | "INSUFFICIENT_PERMISSIONS" | "RECONNECT_REQUIRED"
  | "AUTHORITIES_REQUIRED" | "AVAILABLE" | "PROOF_REQUIRED" | "ACTIVATED";

export interface ChannelPrivateTestDetails {
  readonly availability: ChannelPrivateTestAvailability;
  readonly receipt: ChannelPrivateTestReceipt | null;
}

export interface ChannelPrivateTestRepository {
  inspect(scope: ChannelProvisioningScope): Promise<ChannelPrivateTestDetails>;
  admit(scope: ChannelProvisioningScope, expectedVersion: number): Promise<ChannelPrivateTestReceipt>;
  activate(scope: ChannelProvisioningScope, expectedVersion: number): Promise<void>;
  claim(): Promise<ChannelPrivateTestTarget | null>;
  recordUploadIdentity(testId: string, videoIdentityHash: string): Promise<void>;
  finish(testId: string, outcome: ChannelPrivateTestOutcome): Promise<void>;
}

export class ExecuteChannelPrivateTest {
  public constructor(private readonly deps: Readonly<{
    repository: Pick<ChannelPrivateTestRepository, "claim" | "recordUploadIdentity" | "finish">;
    media: Uint8Array;
    readToken(target: ChannelPrivateTestTarget): Promise<string | null>;
    upload: Pick<YoutubeResumableUploadProvider, "initialize" | "uploadChunk">;
    verifier: YoutubePrivateVideoVerifier;
  }>) {}

  /** One claim, one initialization and one chunk. An uncertain attempt is never dispatched again. */
  public async runOnce(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    const target = await this.deps.repository.claim();
    if (target === null) return false;
    let outcome: ChannelPrivateTestOutcome = { status: "FAILED" };
    try {
      const media = Buffer.from(this.deps.media);
      if (media.length === 0 || media.length > 64 * 1024 ||
        createHash("sha256").update(media).digest("hex") !== target.fixtureHash) return true;
      const accessToken = await this.deps.readToken(target);
      if (accessToken === null || signal.aborted) return true;
      const quotaScope = {
        workspaceId: target.workspaceId,
        channelProfileId: target.channelProfileId,
        platformConnectionId: target.platformConnectionId,
        channelPrivateTestId: target.testId,
      };
      outcome = { status: "UNKNOWN" };
      const metadata = {
        title: "Test privé MediaPilot — " + target.testId,
        description: "Média de qualification technique, sans contenu tiers.",
      };
      const session = await this.deps.upload.initialize({
        accessToken,
        ...metadata,
        privacyStatus: "private",
        containsSyntheticMedia: false,
        totalBytes: media.length,
        signal,
        quotaScope,
      });
      const result = await this.deps.upload.uploadChunk({
        accessToken,
        sessionUri: session.sessionUri,
        totalBytes: media.length,
        startByte: 0,
        endByte: media.length - 1,
        contentLength: media.length,
        body: Readable.from([media]),
        signal,
        quotaScope,
      });
      if (result.kind !== "COMPLETED" || !/^[A-Za-z0-9_-]{11}$/u.test(result.videoId)) return true;
      // Bind even a known but unverified provider ID to this exact execution without retaining raw Google data.
      const videoIdentityHash = createHash("sha256").update(JSON.stringify([
        "s12-private-video.v1", target.testId, target.workspaceId, target.channelProfileId,
        target.platformConnectionId, target.externalChannelId, target.fixtureHash, result.videoId,
      ])).digest("hex");
      outcome = { status: "UNKNOWN", videoIdentityHash };
      await this.deps.repository.recordUploadIdentity(target.testId, videoIdentityHash);
      const verified = await this.deps.verifier.verify({
        accessToken, videoId: result.videoId, signal, quotaScope,
        expectedPrivacyStatus: "private", expectedMetadata: metadata,
      });
      if (verified.videoId === result.videoId && verified.channelId === target.externalChannelId
        && verified.privacyStatus === "private" && verified.containsSyntheticMedia !== true) {
        outcome = { status: "CONFIRMED", videoIdentityHash, observedAt: new Date(), visibility: "private" };
      }
    } catch {
      // The persisted claim remains authoritative even if transport or readback failed.
    } finally {
      // Store the exact readback commitment; raw identifiers, session URIs and response bodies are not retained.
      await this.deps.repository.finish(target.testId, outcome);
    }
    return true;
  }
}
