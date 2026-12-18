import {requireYoutubeSyntheticDisclosure} from "./youtube-private-upload-authority.js";
import type { ActiveYoutubeAccessTokenEnvelope } from "./youtube-private-upload-authority.js";
import { createHash } from "node:crypto";
import { assertRightsDecisionAllowsUse, rehydrateRightsDecisionV1, rehydrateThumbnailSelectionV1, rehydrateThumbnailVariantV1 } from "@mediapilot/domain";
import { canonicalizeJsonValue } from "../prompt/prompt-content-hash.js";
import { StepExecutionError } from "../workflow/step-retry-policy.js";
import { thumbnailObjectKeyV1 } from "../thumbnail/generate-thumbnail-variants.js";
import type { YoutubeAccessTokenCipher } from "./youtube-access-token.js";
import type { YoutubeAccessTokenEnvelopeReader } from "./youtube-private-upload-authority.js";
import { rehydrateYoutubeMetadataApprovalV1 } from "./youtube-editorial-metadata.js";
import type { YoutubeRemoteVideoDetails, YoutubeSelectedThumbnailMedia, YoutubeThumbnailPngV1, YoutubeVideoDetailsAuthority, YoutubeVideoDetailsAuthorityReader, YoutubeVideoDetailsCommand, YoutubeVideoDetailsPhase, YoutubeVideoDetailsProvider, YoutubeVideoDetailsStore } from "./youtube-video-details.contracts.js";

function blocked(code = "YOUTUBE_DETAILS_AUTHORITY_INVALID"): never {
  throw new StepExecutionError({ code, classification: "PERMANENT", message: "YouTube private video details are blocked; inspect the durable authority or reconcile the dispatched operation." });
}
function digest(value: unknown): string { return createHash("sha256").update(canonicalizeJsonValue(value)).digest("hex"); }
function assertAuthority(a: YoutubeVideoDetailsAuthority, input: YoutubeVideoDetailsCommand, at: Date): void {
  if (a.workspaceId !== input.workspaceId || a.productionRunId !== input.productionRunId || a.platformConnectionId !== input.platformConnectionId
    || !/^[A-Za-z0-9_-]{11}$/u.test(a.videoId) || !/^UC[A-Za-z0-9_-]{22}$/u.test(a.externalChannelId)) blocked();
  const disclosure=requireYoutubeSyntheticDisclosure(a,at);
  if(disclosure.channelProfileId!==a.channelProfileId)blocked();
  const approval = rehydrateYoutubeMetadataApprovalV1(a.approval, a.durationSeconds);
  if (approval.workspaceId !== a.workspaceId || approval.productionRunId !== a.productionRunId || approval.storyId !== a.storyId
    || approval.scriptVersionId !== a.scriptVersionId || approval.scriptOutputHash !== a.scriptOutputHash || Date.parse(approval.approvedAt) > at.getTime()) blocked();
  try {
    const selection = rehydrateThumbnailSelectionV1(a.thumbnail.selection);
    const variant = rehydrateThumbnailVariantV1(a.thumbnail.variant);
    if (selection.workspaceId !== a.workspaceId || selection.channelProfileId !== a.channelProfileId
      || selection.selectedVariantIdentity !== variant.variantIdentity || selection.selectedSvgSha256 !== variant.svgSha256
      || a.thumbnail.objectKey !== thumbnailObjectKeyV1(a.workspaceId, a.channelProfileId, variant)) blocked();
    const provenance = variant.provenance;
    if (!("assetVersionId" in provenance)) blocked("YOUTUBE_THUMBNAIL_PUBLICATION_RIGHTS_REQUIRED");
    const rights = rehydrateRightsDecisionV1(a.thumbnail.publicationRights);
    if (rights.assetId !== provenance.assetId || rights.assetSha256 !== provenance.assetSha256) blocked();
    assertRightsDecisionAllowsUse({ decision: rights, assetVersionId: provenance.assetVersionId, workspaceId: a.workspaceId, channelProfileId: a.channelProfileId, usePurpose: "PUBLICATION", useContext: a.thumbnail.useContext, at: at.toISOString() });
  } catch { blocked("YOUTUBE_THUMBNAIL_AUTHORITY_INVALID"); }
}
function assertPng(png: YoutubeThumbnailPngV1, authority: YoutubeVideoDetailsAuthority): void {
  const bytes = Buffer.from(png.bytes);
  if (bytes.length < 24 || bytes.length > 2_097_152 || bytes.subarray(0, 16).toString("hex") !== "89504e470d0a1a0a0000000d49484452"
    || bytes.readUInt32BE(16) !== 1280 || bytes.readUInt32BE(20) !== 720
    || createHash("sha256").update(bytes).digest("hex") !== png.sha256
    || png.sourceSha256 !== authority.thumbnail.selection.selectedSvgSha256 || !/^[A-Za-z0-9._:+-]{1,256}$/u.test(png.renderer)) blocked("YOUTUBE_THUMBNAIL_INVALID");
}
function assertVideo(video: YoutubeRemoteVideoDetails, authority: YoutubeVideoDetailsAuthority, metadata: boolean): void {
  if (video.videoId !== authority.videoId || video.channelId !== authority.externalChannelId || video.privacyStatus !== "private" || video.containsSyntheticMedia!==authority.syntheticDisclosure?.containsSyntheticMedia) blocked("YOUTUBE_DETAILS_VERIFICATION_FAILED");
  if (metadata) {
    const expected = authority.approval.metadata;
    if (video.snippet.title !== expected.title || video.snippet.description !== expected.description
      || canonicalizeJsonValue(video.snippet.tags) !== canonicalizeJsonValue(expected.tags)
      || (expected.categoryId !== null && video.snippet.categoryId !== expected.categoryId)) blocked("YOUTUBE_METADATA_VERIFICATION_FAILED");
  }
}
/** No workflow activation; confirmed upload authority is the sole admission source. */
export class YoutubeVideoDetails {
  public constructor(
    private readonly authorities: YoutubeVideoDetailsAuthorityReader,
    private readonly store: YoutubeVideoDetailsStore,
    private readonly tokens: YoutubeAccessTokenEnvelopeReader,
    private readonly cipher: Pick<YoutubeAccessTokenCipher, "decrypt">,
    private readonly media: YoutubeSelectedThumbnailMedia,
    private readonly provider: YoutubeVideoDetailsProvider,
    private readonly now: () => Date = () => new Date(),
  ) {}
  public async execute(input: YoutubeVideoDetailsCommand): Promise<Readonly<{ status: "COMPLETED"; videoId: string }>> {
    const authority = await this.authorities.findForDetails(input);
    if (authority === null) blocked();
    assertAuthority(authority, input, this.now());
    const identity = digest(authority);
    return this.store.withExclusive(authority, async (repository, ownershipSignal) => {
      const signal = AbortSignal.any([input.signal, ownershipSignal]);
      const usedToken:{current:ActiveYoutubeAccessTokenEnvelope|null}={current:null};
      const guard = async (): Promise<string> => {
        if (signal.aborted) blocked("YOUTUBE_DETAILS_RESULT_UNKNOWN");
        const current = await this.authorities.findForDetails(input);
        if (current === null) blocked();
        assertAuthority(current, input, this.now());
        if (digest(current) !== identity) blocked();
        const token = await this.tokens.findActive({ workspaceId: authority.workspaceId, platformConnectionId: authority.platformConnectionId, expectedExternalChannelId: authority.externalChannelId, occurredAt: this.now() });
        if (token === null || token.platformConnectionId !== authority.platformConnectionId || token.tokenExpiresAt.getTime() <= this.now().getTime()) blocked("YOUTUBE_OAUTH_REAUTH_REQUIRED");
        usedToken.current=token;
        try { return this.cipher.decrypt(token.encryptedAccessToken); } catch { return blocked("YOUTUBE_OAUTH_REAUTH_REQUIRED"); }
      };
      await guard();
      let png: YoutubeThumbnailPngV1;
      try { png = await this.media.materialize({ authority, signal }); assertPng(png, authority); }
      catch { return blocked("YOUTUBE_THUMBNAIL_INVALID"); }
      const operationKey = "youtube-video-details.v1:" + digest([identity, png.sha256, png.sourceSha256, png.renderer]);
      const checkpoint = await repository.reserve({ authority, operationKey, pngSha256: png.sha256, renderer: png.renderer, occurredAt: this.now() });
      if (checkpoint.operationKey !== operationKey) blocked("YOUTUBE_DETAILS_IDENTITY_CONFLICT");
      let phase = checkpoint.phase;
      if (phase === "CONFIRMED") return { status: "COMPLETED", videoId: authority.videoId };
      const transition = async (to: YoutubeVideoDetailsPhase, errorCode: string | null = null) => {
        await repository.transition({ publicationId: authority.publicationId, operationKey, from: phase, to, errorCode, occurredAt: this.now() });
        phase = to;
      };
      if (phase === "METADATA_DISPATCHED" || phase === "THUMBNAIL_DISPATCHED" || phase === "BLOCKED") {
        if (phase !== "BLOCKED") await transition("BLOCKED", "YOUTUBE_DETAILS_RESULT_UNKNOWN");
        return blocked("YOUTUBE_DETAILS_RECONCILIATION_REQUIRED");
      }
      const quotaScope={workspaceId:authority.workspaceId,channelProfileId:authority.channelProfileId,platformConnectionId:authority.platformConnectionId};
      try {
        let token = await guard();
        let video = await this.provider.read({ accessToken: token, videoId: authority.videoId, signal, quotaScope });
        assertVideo(video, authority, phase === "METADATA_VERIFIED");
        if (phase === "RESERVED") {
          token = await guard();
          // Both inputs must still be physically valid before the first mutation.
          const currentPng = await this.media.materialize({ authority, signal });
          assertPng(currentPng, authority);
          if (currentPng.sha256 !== png.sha256 || currentPng.renderer !== png.renderer) blocked("YOUTUBE_THUMBNAIL_INVALID");
          token = await guard();
          const preservedSnippet = video.snippet;
          await transition("METADATA_DISPATCHED");
          await this.provider.updateMetadata({ accessToken: token, video, metadata: authority.approval.metadata, signal, quotaScope });
          token = await guard();
          video = await this.provider.read({ accessToken: token, videoId: authority.videoId, signal, quotaScope });
          assertVideo(video, authority, true);
          if (video.snippet.categoryId !== (authority.approval.metadata.categoryId ?? preservedSnippet.categoryId)
            || video.snippet.defaultLanguage !== preservedSnippet.defaultLanguage
            || video.snippet.defaultAudioLanguage !== preservedSnippet.defaultAudioLanguage) blocked("YOUTUBE_METADATA_VERIFICATION_FAILED");
          await transition("METADATA_VERIFIED");
        }
        token = await guard();
        const currentPng = await this.media.materialize({ authority, signal });
        assertPng(currentPng, authority);
        if (currentPng.sha256 !== png.sha256 || currentPng.renderer !== png.renderer) blocked("YOUTUBE_THUMBNAIL_INVALID");
        video = await this.provider.read({ accessToken: token, videoId: authority.videoId, signal, quotaScope });
        assertVideo(video, authority, true);
        token = await guard();
        await transition("THUMBNAIL_DISPATCHED");
        const receipt = await this.provider.setThumbnail({ accessToken: token, videoId: authority.videoId, png: currentPng.bytes, signal, quotaScope });
        token = await guard();
        const verified = await this.provider.read({ accessToken: token, videoId: authority.videoId, signal, quotaScope });
        assertVideo(verified, authority, true);
        if (receipt.urls.length === 0 || !receipt.urls.some(url => verified.thumbnailUrls.includes(url))) blocked("YOUTUBE_THUMBNAIL_VERIFICATION_FAILED");
        await this.provider.verifyThumbnail({ accessToken: token, videoId: authority.videoId, png: currentPng.bytes,
          urls: receipt.urls.filter(url => verified.thumbnailUrls.includes(url)), signal, quotaScope });
        // Image delivery can take time: recheck the business authority and privacy after it.
        token = await guard();
        assertVideo(await this.provider.read({ accessToken: token, videoId: authority.videoId, signal, quotaScope }), authority, true);
        await transition("CONFIRMED");
        return { status: "COMPLETED", videoId: authority.videoId };
      } catch (error) {
        const code = error instanceof StepExecutionError ? error.code : "YOUTUBE_DETAILS_RESULT_UNKNOWN";
        if(code==="YOUTUBE_OAUTH_REAUTH_REQUIRED" && usedToken.current!==null)
          await this.tokens.markReauthRequired?.({workspaceId:authority.workspaceId,platformConnectionId:authority.platformConnectionId,
            encryptedAccessToken:usedToken.current.encryptedAccessToken,occurredAt:this.now()});
        // If recording the outcome itself is uncertain, the persisted dispatch marker still fences replay.
        await transition("BLOCKED", code).catch(() => undefined);
        return blocked(code);
      }
    });
  }
}
