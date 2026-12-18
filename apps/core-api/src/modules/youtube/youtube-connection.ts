import { randomUUID } from "node:crypto";
import { sameYoutubeScopes, YOUTUBE_COMBINED_SCOPES, YOUTUBE_DATA_SCOPES, type YoutubeCredentialRenewalRepository, type YoutubeCredentialRenewalCommand, type YoutubeCredentialRenewalResult } from "@mediapilot/application";
import { YoutubeOAuthError, YoutubeOAuthRefreshError, type YoutubeOAuthTokenRefresher } from "./youtube-oauth.js";
import type {
  EncryptedYoutubeAccessTokenV1,
  EncryptedYoutubeRefreshTokenV1,
  YoutubeAccessTokenCipher,
  YoutubeRefreshTokenCipher,
  YoutubeChannelProvisioningBinding,
} from "@mediapilot/application";

import type {
  YoutubeOAuthCodeExchanger,
  YoutubeOAuthTransactionContext,
} from "./youtube-oauth.js";
import { YoutubeChannelVerificationError, type YoutubeChannelVerifier } from "./youtube-channel-verifier.js";


export const EXPECTED_YOUTUBE_CHANNEL_ID_V1 =
  "UCyeALrKVuzlN_O-sPZV6HjQ" as const;

export type YoutubeConnectionErrorCode =
  | "YOUTUBE_CHANNEL_MISMATCH"
  | "YOUTUBE_CONNECTION_PERSISTENCE_FAILED";

export class YoutubeConnectionError extends Error {
  public constructor(
    public readonly code: YoutubeConnectionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "YoutubeConnectionError";
  }
}

export interface YoutubeConnectionRepository {
  createVerified(input: Readonly<{
    workspaceId: string;
    channelProfileId: string;
    actorId: string;
    externalChannelId: string;
    cockpit?: YoutubeChannelProvisioningBinding;
    encryptedAccessToken: EncryptedYoutubeAccessTokenV1;
    encryptedRefreshToken?: EncryptedYoutubeRefreshTokenV1;
    scopes: readonly string[];
    authorizationStartedAt?: Date;
    tokenExpiresAt: Date;
    verifiedAt: Date;
  }>): Promise<Readonly<{ connectionId: string; capabilityId: string }>>;
}

export interface YoutubeOAuthConnectionCompletion {
  complete(context: YoutubeOAuthTransactionContext, code: string): Promise<void>;
}

export class YoutubeConnectionCompletion implements YoutubeOAuthConnectionCompletion {
  readonly #exchanger: YoutubeOAuthCodeExchanger;
  readonly #verifier: YoutubeChannelVerifier;
  readonly #accessTokenCipher: Pick<YoutubeAccessTokenCipher, "encrypt">;
  readonly #refreshTokenCipher: Pick<YoutubeRefreshTokenCipher, "encrypt">;
  readonly #repository: YoutubeConnectionRepository;
  readonly #now: () => Date;

  public constructor(input: Readonly<{
    exchanger: YoutubeOAuthCodeExchanger;
    verifier: YoutubeChannelVerifier;
    accessTokenCipher: Pick<YoutubeAccessTokenCipher, "encrypt">;
    refreshTokenCipher: Pick<YoutubeRefreshTokenCipher, "encrypt">;
    repository: YoutubeConnectionRepository;
    now?: () => Date;
  }>) {
    this.#exchanger = input.exchanger;
    this.#verifier = input.verifier;
    this.#accessTokenCipher = input.accessTokenCipher;
    this.#refreshTokenCipher = input.refreshTokenCipher;
    this.#repository = input.repository;
    this.#now = input.now ?? (() => new Date());
  }

  public async complete(
    context: YoutubeOAuthTransactionContext,
    code: string,
  ): Promise<void> {
    const credentials = context.cockpit === undefined
      ? await this.#exchanger.exchange(code, context.codeVerifier)
      : await this.#exchanger.exchange(code, context.codeVerifier, context.scopes);
    if(!sameYoutubeScopes(credentials.scopes,context.scopes) || (!sameYoutubeScopes(credentials.scopes,YOUTUBE_COMBINED_SCOPES) && !sameYoutubeScopes(credentials.scopes,YOUTUBE_DATA_SCOPES))
      || !Number.isFinite(credentials.expiresAt.getTime()) || credentials.expiresAt<=this.#now())
      throw new YoutubeOAuthError("YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED","YouTube OAuth token exchange failed.");
    const scope = { workspaceId: context.workspaceId, channelProfileId: context.channelProfileId };
    const channelId = await this.#verifier.verify(credentials.accessToken, scope);
    const resolvedId = context.cockpit === undefined ? EXPECTED_YOUTUBE_CHANNEL_ID_V1
      : await this.#verifier.verifyByHandle?.(credentials.accessToken, context.cockpit.proposedHandle, scope);
    if (resolvedId !== channelId || (context.cockpit?.expectedYoutubeChannelId != null
      && context.cockpit.expectedYoutubeChannelId !== channelId)) {
      throw new YoutubeConnectionError(
        "YOUTUBE_CHANNEL_MISMATCH",
        "The connected YouTube channel does not match the expected channel.",
      );
    }

    try {
      const encryptedAccessToken = this.#accessTokenCipher.encrypt(
        credentials.accessToken,
      );
      const encryptedRefreshToken = credentials.refreshToken === undefined
        ? undefined
        : this.#refreshTokenCipher.encrypt(credentials.refreshToken);
      await this.#repository.createVerified({
        workspaceId: context.workspaceId,
        channelProfileId: context.channelProfileId,
        actorId: context.actorId,
        externalChannelId: channelId,
        ...(context.cockpit === undefined ? {} : { cockpit: context.cockpit }),
        encryptedAccessToken,
        ...(encryptedRefreshToken === undefined ? {} : { encryptedRefreshToken }),
        scopes: credentials.scopes,
        tokenExpiresAt: credentials.expiresAt,
        verifiedAt: this.#now(),
        ...(context.authorizationStartedAt===undefined?{}:{authorizationStartedAt:context.authorizationStartedAt}),
      });
    } catch {
      throw new YoutubeConnectionError(
        "YOUTUBE_CONNECTION_PERSISTENCE_FAILED",
        "YouTube connection persistence failed.",
      );
    }
  }
}

/** Explicit OWNER-authorized renewal; never invoked by an upload or an Analytics job. */
type YoutubeConnectionRenewalDependencies=Readonly<{
  exchanger:YoutubeOAuthTokenRefresher; verifier:YoutubeChannelVerifier;
  accessTokenCipher:Pick<YoutubeAccessTokenCipher,"encrypt">;
  refreshTokenCipher:Pick<YoutubeRefreshTokenCipher,"encrypt"|"decrypt">;
  repository:YoutubeCredentialRenewalRepository; now?:()=>Date;
}>;
export class YoutubeConnectionRenewal {
  readonly #dependencies:YoutubeConnectionRenewalDependencies;
  public constructor(dependencies:YoutubeConnectionRenewalDependencies) {this.#dependencies=dependencies;}
  public async execute(input:YoutubeCredentialRenewalCommand):Promise<YoutubeCredentialRenewalResult> {
    const now=this.#dependencies.now??(()=>new Date());
    try {
      return await this.#dependencies.repository.renewVerified({...input,correlationId:randomUUID(),occurredAt:now()},async credential=>{
        try {
          if(credential.externalChannelId!==EXPECTED_YOUTUBE_CHANNEL_ID_V1)throw new YoutubeOAuthRefreshError("ERROR");
          const tokens=await this.#dependencies.exchanger.refresh(
            this.#dependencies.refreshTokenCipher.decrypt(credential.encryptedRefreshToken),credential.scopes);
          if(!sameYoutubeScopes(tokens.scopes,credential.scopes)||!Number.isFinite(tokens.expiresAt.getTime())||tokens.expiresAt<=now())throw new YoutubeOAuthRefreshError("ERROR");
          const encryptedRefreshToken=tokens.refreshToken===undefined?undefined:this.#dependencies.refreshTokenCipher.encrypt(tokens.refreshToken);
          let external:string;
          try {
            external=await this.#dependencies.verifier.verify(tokens.accessToken,{workspaceId:input.workspaceId,channelProfileId:input.channelProfileId});
          } catch(error) {
            if(error instanceof YoutubeChannelVerificationError&&error.retryable) {
              // A validated refresh rotation must replace the old token even while
              // Channel ID verification is temporarily unavailable. Access remains blocked.
              return {kind:"DEFERRED",outcome:"TEMPORARY",
                ...(encryptedRefreshToken===undefined?{}:{encryptedRefreshToken})};
            }
            throw error;
          }
          if(external!==credential.externalChannelId || external!==EXPECTED_YOUTUBE_CHANNEL_ID_V1 || tokens.expiresAt<=now())
            throw new YoutubeOAuthRefreshError("ERROR");
          return {kind:"REFRESHED",encryptedAccessToken:this.#dependencies.accessTokenCipher.encrypt(tokens.accessToken),
            ...(encryptedRefreshToken===undefined?{}:{encryptedRefreshToken}),
            tokenExpiresAt:tokens.expiresAt,verifiedAt:now()};
        } catch(error) {
          if(error instanceof YoutubeOAuthRefreshError&&(error.reason==="TEMPORARY"||error.reason==="UNKNOWN"))
            return {kind:"DEFERRED",outcome:error.reason};
          return {kind:"REAUTH_REQUIRED",status:error instanceof YoutubeOAuthRefreshError&&error.reason==="REVOKED"?"REVOKED":"ERROR"};
        }
      });
    } catch {
      throw new YoutubeConnectionError("YOUTUBE_CONNECTION_PERSISTENCE_FAILED","YouTube connection persistence failed.");
    }
  }
}
