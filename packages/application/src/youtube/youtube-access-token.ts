import {
  YoutubeTokenCipher,
  type YoutubeTokenEnvelope,
  type YoutubeTokenKeyRingConfig,
} from "./youtube-token-cipher.js";

export const YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1 =
  "youtube-access-token-envelope.v1" as const;

export type YoutubeAccessTokenCryptoErrorCode =
  | "YOUTUBE_ACCESS_TOKEN_CONFIG_INVALID"
  | "YOUTUBE_ACCESS_TOKEN_INVALID"
  | "YOUTUBE_ACCESS_TOKEN_ENVELOPE_INVALID"
  | "YOUTUBE_ACCESS_TOKEN_KEY_UNAVAILABLE";

export class YoutubeAccessTokenCryptoError extends Error {
  public constructor(
    public readonly code: YoutubeAccessTokenCryptoErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "YoutubeAccessTokenCryptoError";
  }
}

export type EncryptedYoutubeAccessTokenV1 = YoutubeTokenEnvelope<
  typeof YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1
>;

export type YoutubeAccessTokenKeyRingConfig = YoutubeTokenKeyRingConfig;

function error(
  code: YoutubeAccessTokenCryptoErrorCode,
  message: string,
): YoutubeAccessTokenCryptoError {
  return new YoutubeAccessTokenCryptoError(code, message);
}

export class YoutubeAccessTokenCipher {
  readonly #cipher: YoutubeTokenCipher<typeof YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1>;

  public constructor(config: YoutubeAccessTokenKeyRingConfig) {
    this.#cipher = new YoutubeTokenCipher({
      schemaVersion: YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1,
      keyRing: config,
      maxTokenLength: 8_192,
      errors: {
        configInvalid: () => error("YOUTUBE_ACCESS_TOKEN_CONFIG_INVALID", "YouTube access-token encryption configuration is invalid."),
        tokenInvalid: () => error("YOUTUBE_ACCESS_TOKEN_INVALID", "YouTube access token is invalid."),
        envelopeInvalid: () => error("YOUTUBE_ACCESS_TOKEN_ENVELOPE_INVALID", "YouTube access-token envelope is invalid."),
        keyUnavailable: () => error("YOUTUBE_ACCESS_TOKEN_KEY_UNAVAILABLE", "YouTube access-token key version is unavailable."),
      },
    });
  }

  public get activeKeyVersion(): string {
    return this.#cipher.activeKeyVersion;
  }

  public encrypt(accessToken: string): EncryptedYoutubeAccessTokenV1 {
    return this.#cipher.encrypt(accessToken);
  }

  public decrypt(envelope: EncryptedYoutubeAccessTokenV1): string {
    return this.#cipher.decrypt(envelope);
  }

  public rotate(envelope: EncryptedYoutubeAccessTokenV1): EncryptedYoutubeAccessTokenV1 {
    return this.#cipher.rotate(envelope);
  }
}
