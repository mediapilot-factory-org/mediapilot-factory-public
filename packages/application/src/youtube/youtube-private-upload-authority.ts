import type { YoutubeApprovedUploadV2 } from "./youtube-approved-upload.js";
import {assertSyntheticDisclosureDecisionV1,type SyntheticDisclosureDecisionV1} from "@mediapilot/domain";
import {StepExecutionError} from "../workflow/step-retry-policy.js";
import type { EncryptedYoutubeAccessTokenV1 } from "./youtube-access-token.js";

export interface YoutubePrivateUploadAuthority {
  readonly uploadMetadata?: YoutubeApprovedUploadV2;
  readonly channelProfileId?:string;
  readonly syntheticDisclosure?:SyntheticDisclosureDecisionV1;
  readonly productionReviewDecisionId?:string;
  readonly finalMediaIdentity?:string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly artifactId: string;
  readonly platformConnectionId: string;
  readonly storyTitle: string;
  readonly objectKey: string;
  readonly artifactSha256: string;
  readonly totalBytes: number;
}

export interface YoutubePrivateUploadAuthorityReader {
  findForUpload(input: Readonly<{
    workspaceId: string;
    productionRunId: string;
    platformConnectionId: string;
    stepRunId?: string;
  }>): Promise<YoutubePrivateUploadAuthority | null>;
}

export interface ActiveYoutubeAccessTokenEnvelope {
  readonly platformConnectionId: string;
  readonly encryptedAccessToken: EncryptedYoutubeAccessTokenV1;
  readonly tokenExpiresAt: Date;
}

export interface YoutubeAccessTokenEnvelopeReader {
  markReauthRequired?(input: Readonly<{
    workspaceId:string; platformConnectionId:string; encryptedAccessToken:EncryptedYoutubeAccessTokenV1; occurredAt:Date;
  }>):Promise<void>;
  findActive(input: Readonly<{
    workspaceId: string;
    platformConnectionId: string;
    occurredAt: Date;
    expectedExternalChannelId?: string;
  }>): Promise<ActiveYoutubeAccessTokenEnvelope | null>;
}

/** A hash is checked against exact authority fields; the durable reader owns human authorization. */
export function requireYoutubeSyntheticDisclosure(authority:YoutubePrivateUploadAuthority,at:Date):SyntheticDisclosureDecisionV1 {
 try {
  const d=authority.syntheticDisclosure;
  if(!d||!authority.channelProfileId||!authority.productionReviewDecisionId||!authority.finalMediaIdentity)throw Error("absent");
  return assertSyntheticDisclosureDecisionV1(d,{
   workspaceId:authority.workspaceId,channelProfileId:authority.channelProfileId,productionRunId:authority.productionRunId,
   finalMediaIdentity:authority.finalMediaIdentity,finalMediaSha256:authority.artifactSha256,
   productionReviewDecisionId:authority.productionReviewDecisionId,decidedBy:d.decidedBy,
  },at);
 } catch {throw new StepExecutionError({code:"YOUTUBE_SYNTHETIC_DISCLOSURE_REQUIRED",classification:"PERMANENT",
  message:"Exact resolved human synthetic disclosure authority is required before external effects."});}
}
