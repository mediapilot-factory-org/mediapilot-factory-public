import type { EncryptedYoutubeAccessTokenV1 } from "./youtube-access-token.js";
import type { EncryptedYoutubeRefreshTokenV1 } from "./youtube-refresh-token.js";

export const YOUTUBE_READ_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
export const YOUTUBE_UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
export const YOUTUBE_METADATA_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";
export const YOUTUBE_ANALYTICS_SCOPE = "https://www.googleapis.com/auth/yt-analytics.readonly";
export const YOUTUBE_DATA_SCOPES = Object.freeze([YOUTUBE_READ_SCOPE,YOUTUBE_UPLOAD_SCOPE,YOUTUBE_METADATA_SCOPE] as const);
export const YOUTUBE_COMBINED_SCOPES = Object.freeze([...YOUTUBE_DATA_SCOPES,YOUTUBE_ANALYTICS_SCOPE] as const);

/** Closed grant policy: historical upload pair, Data triple, read-only Analytics, or combined. */
export function isYoutubeGrant(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.some(s=>typeof s!=="string") || new Set(value).size!==value.length) return false;
  return [
    [YOUTUBE_READ_SCOPE,YOUTUBE_UPLOAD_SCOPE],YOUTUBE_DATA_SCOPES,
    [YOUTUBE_READ_SCOPE,YOUTUBE_ANALYTICS_SCOPE],YOUTUBE_COMBINED_SCOPES,
  ].some(allowed=>allowed.length===value.length && allowed.every(s=>value.includes(s)));
}
export function sameYoutubeScopes(left:readonly string[],right:readonly string[]):boolean {
  return isYoutubeGrant(left) && isYoutubeGrant(right) && left.length===right.length && left.every(s=>right.includes(s));
}
export type YoutubeCredentialStatus = "ACTIVE" | "EXPIRED" | "REVOKED" | "ERROR";
export interface YoutubeCredentialRenewalResult {
  readonly status:YoutubeCredentialStatus;
  readonly oauthState:"READY"|"NEEDS_REAUTH"|"RETRY_LATER"|"REFRESH_UNCERTAIN";
  readonly refreshed:boolean;
}
export interface YoutubeCredentialRenewalCommand {
  readonly workspaceId:string; readonly channelProfileId:string;
  readonly platformConnectionId:string; readonly actorId:string;
}
export interface YoutubeCredentialRenewalInput extends YoutubeCredentialRenewalCommand {
  readonly correlationId:string; readonly occurredAt:Date;
}
export type YoutubeCredentialMutation = Readonly<{
  kind:"REFRESHED"; encryptedAccessToken:EncryptedYoutubeAccessTokenV1;
  encryptedRefreshToken?:EncryptedYoutubeRefreshTokenV1; tokenExpiresAt:Date; verifiedAt:Date;
}> | Readonly<{kind:"REAUTH_REQUIRED";status:"REVOKED"|"ERROR"}>
  | Readonly<{kind:"DEFERRED";outcome:"TEMPORARY"|"UNKNOWN";encryptedRefreshToken?:EncryptedYoutubeRefreshTokenV1}>;
export interface YoutubeCredentialRenewalRepository {
  renewVerified(input:YoutubeCredentialRenewalInput,renew:(credential:Readonly<{
    externalChannelId:string; scopes:readonly string[]; encryptedRefreshToken:EncryptedYoutubeRefreshTokenV1;
  }>)=>Promise<YoutubeCredentialMutation>):Promise<YoutubeCredentialRenewalResult>;
}
