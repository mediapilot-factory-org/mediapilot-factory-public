import {
  YoutubeTokenCipher,
  type YoutubeTokenEnvelope,
  type YoutubeTokenKeyRingConfig,
} from "./youtube-token-cipher.js";

export const YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1 =
  "youtube-refresh-token-envelope.v1" as const;

export type YoutubeRefreshTokenCryptoErrorCode =
  | "YOUTUBE_REFRESH_TOKEN_CONFIG_INVALID"
  | "YOUTUBE_REFRESH_TOKEN_INVALID"
  | "YOUTUBE_REFRESH_TOKEN_ENVELOPE_INVALID"
  | "YOUTUBE_REFRESH_TOKEN_KEY_UNAVAILABLE";

export class YoutubeRefreshTokenCryptoError extends Error {
  public constructor(
    public readonly code: YoutubeRefreshTokenCryptoErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "YoutubeRefreshTokenCryptoError";
  }
}

export type EncryptedYoutubeRefreshTokenV1 = YoutubeTokenEnvelope<
  typeof YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1
>;

export type YoutubeRefreshTokenKeyRingConfig = YoutubeTokenKeyRingConfig;

function error(
  code: YoutubeRefreshTokenCryptoErrorCode,
  message: string,
): YoutubeRefreshTokenCryptoError {
  return new YoutubeRefreshTokenCryptoError(code, message);
}

export class YoutubeRefreshTokenCipher {
  readonly #cipher: YoutubeTokenCipher<typeof YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1>;

  public constructor(config: YoutubeRefreshTokenKeyRingConfig) {
    this.#cipher = new YoutubeTokenCipher({
      schemaVersion: YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1,
      keyRing: config,
      maxTokenLength: 16_384,
      errors: {
        configInvalid: () => error("YOUTUBE_REFRESH_TOKEN_CONFIG_INVALID", "YouTube refresh-token encryption configuration is invalid."),
        tokenInvalid: () => error("YOUTUBE_REFRESH_TOKEN_INVALID", "YouTube refresh token is invalid."),
        envelopeInvalid: () => error("YOUTUBE_REFRESH_TOKEN_ENVELOPE_INVALID", "YouTube refresh-token envelope is invalid."),
        keyUnavailable: () => error("YOUTUBE_REFRESH_TOKEN_KEY_UNAVAILABLE", "YouTube refresh-token key version is unavailable."),
      },
    });
  }

  public get activeKeyVersion(): string {
    return this.#cipher.activeKeyVersion;
  }

  public encrypt(refreshToken: string): EncryptedYoutubeRefreshTokenV1 {
    return this.#cipher.encrypt(refreshToken);
  }

  public decrypt(envelope: EncryptedYoutubeRefreshTokenV1): string {
    return this.#cipher.decrypt(envelope);
  }

  public rotate(envelope: EncryptedYoutubeRefreshTokenV1): EncryptedYoutubeRefreshTokenV1 {
    return this.#cipher.rotate(envelope);
  }
}
