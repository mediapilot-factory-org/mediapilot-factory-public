import {
  VoiceProviderError,
  type VoiceProvider,
  type VoiceSynthesisRequest,
  type VoiceSynthesisResult,
} from "@mediapilot/application";

import {
  GoogleVoiceProvider,
  type GoogleVoiceProviderOptions,
} from "./google-voice-provider.js";
import {
  GoogleServiceAccountAccessTokenProvider,
  type GoogleOAuthHttpTransport,
} from "./google-service-account-access-token.js";

export interface GoogleServiceAccountVoiceProviderOptions
extends Omit<GoogleVoiceProviderOptions, "accessToken"> {
  readonly credentialsFilePath: string;
  readonly oauthTransport?: GoogleOAuthHttpTransport;
  readonly oauthNow?: () => number;
  readonly oauthRefreshSkewMs?: number;
  readonly oauthTimeoutMs?: number;
}

export class GoogleServiceAccountVoiceProvider implements VoiceProvider {
  private readonly tokenProvider: GoogleServiceAccountAccessTokenProvider;
  private readonly voiceOptions: Omit<
    GoogleVoiceProviderOptions,
    "accessToken"
  >;

  public constructor(options: GoogleServiceAccountVoiceProviderOptions) {
    this.tokenProvider = new GoogleServiceAccountAccessTokenProvider({
      credentialsFilePath: options.credentialsFilePath,
      ...(options.oauthTransport === undefined
        ? {}
        : { transport: options.oauthTransport }),
      ...(options.oauthNow === undefined
        ? {}
        : { now: options.oauthNow }),
      ...(options.oauthRefreshSkewMs === undefined
        ? {}
        : { refreshSkewMs: options.oauthRefreshSkewMs }),
      ...(options.oauthTimeoutMs === undefined
        ? {}
        : { timeoutMs: options.oauthTimeoutMs }),
    });
    this.voiceOptions = Object.freeze({
      voiceNameByProfileKey: options.voiceNameByProfileKey,
      ...(options.quotaProjectId === undefined
        ? {}
        : { quotaProjectId: options.quotaProjectId }),
      ...(options.endpoint === undefined
        ? {}
        : { endpoint: options.endpoint }),
      ...(options.maximumResponseBytes === undefined
        ? {}
        : { maximumResponseBytes: options.maximumResponseBytes }),
      ...(options.allowedEndpointHosts === undefined
        ? {}
        : { allowedEndpointHosts: options.allowedEndpointHosts }),
      ...(options.transport === undefined
        ? {}
        : { transport: options.transport }),
    });
  }

  public async checkReadiness(timeoutMs = 5_000): Promise<void> {
    const provider = await this.authorizedProvider();
    try {
      await provider.checkReadiness(timeoutMs);
    }
    catch (error) {
      this.invalidateRejectedToken(error);
      throw error;
    }
  }

  public async synthesize(
    request: VoiceSynthesisRequest,
  ): Promise<VoiceSynthesisResult> {
    const provider = await this.authorizedProvider();
    try {
      return await provider.synthesize(request);
    }
    catch (error) {
      this.invalidateRejectedToken(error);
      throw error;
    }
  }

  private invalidateRejectedToken(error: unknown): void {
    if (
      error instanceof VoiceProviderError &&
      error.classification === "AUTH"
    ) {
      this.tokenProvider.invalidate();
    }
  }

  private async authorizedProvider(): Promise<GoogleVoiceProvider> {
    const accessToken = await this.tokenProvider.getAccessToken();
    return new GoogleVoiceProvider({
      ...this.voiceOptions,
      accessToken,
    });
  }
}
