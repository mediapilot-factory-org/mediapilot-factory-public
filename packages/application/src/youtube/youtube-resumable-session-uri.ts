import {
  YoutubeTokenCipher,
  type YoutubeTokenEnvelope,
  type YoutubeTokenKeyRingConfig,
} from "./youtube-token-cipher.js";

export const YOUTUBE_RESUMABLE_SESSION_URI_ENVELOPE_V1 =
  "youtube-resumable-session-uri-envelope.v1" as const;

export type YoutubeResumableSessionUriCryptoErrorCode =
  | "YOUTUBE_RESUMABLE_SESSION_URI_CONFIG_INVALID"
  | "YOUTUBE_RESUMABLE_SESSION_URI_INVALID"
  | "YOUTUBE_RESUMABLE_SESSION_URI_ENVELOPE_INVALID"
  | "YOUTUBE_RESUMABLE_SESSION_URI_KEY_UNAVAILABLE";

export class YoutubeResumableSessionUriCryptoError extends Error {
  public constructor(
    public readonly code: YoutubeResumableSessionUriCryptoErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "YoutubeResumableSessionUriCryptoError";
  }
}

export type EncryptedYoutubeResumableSessionUriV1 = YoutubeTokenEnvelope<
  typeof YOUTUBE_RESUMABLE_SESSION_URI_ENVELOPE_V1
>;

export type YoutubeResumableSessionUriKeyRingConfig = YoutubeTokenKeyRingConfig;

const MAX_URI_LENGTH = 16_384;
const ALLOWED_HOSTS = new Set(["www.googleapis.com", "upload.youtube.com"]);

function error(
  code: YoutubeResumableSessionUriCryptoErrorCode,
  message: string,
): YoutubeResumableSessionUriCryptoError {
  return new YoutubeResumableSessionUriCryptoError(code, message);
}

function assertSessionUri(value: string): void {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_URI_LENGTH ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw error("YOUTUBE_RESUMABLE_SESSION_URI_INVALID", "YouTube resumable session URI is invalid.");
  }

  try {
    const parsed = new URL(value);
    if (
      parsed.protocol !== "https:" ||
      !ALLOWED_HOSTS.has(parsed.hostname) ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.hash !== ""
    ) {
      throw new Error("invalid");
    }
  } catch {
    throw error("YOUTUBE_RESUMABLE_SESSION_URI_INVALID", "YouTube resumable session URI is invalid.");
  }
}

export class YoutubeResumableSessionUriCipher {
  readonly #cipher: YoutubeTokenCipher<typeof YOUTUBE_RESUMABLE_SESSION_URI_ENVELOPE_V1>;

  public constructor(config: YoutubeResumableSessionUriKeyRingConfig) {
    this.#cipher = new YoutubeTokenCipher({
      schemaVersion: YOUTUBE_RESUMABLE_SESSION_URI_ENVELOPE_V1,
      keyRing: config,
      maxTokenLength: MAX_URI_LENGTH,
      errors: {
        configInvalid: () => error("YOUTUBE_RESUMABLE_SESSION_URI_CONFIG_INVALID", "YouTube resumable session URI encryption configuration is invalid."),
        tokenInvalid: () => error("YOUTUBE_RESUMABLE_SESSION_URI_INVALID", "YouTube resumable session URI is invalid."),
        envelopeInvalid: () => error("YOUTUBE_RESUMABLE_SESSION_URI_ENVELOPE_INVALID", "YouTube resumable session URI envelope is invalid."),
        keyUnavailable: () => error("YOUTUBE_RESUMABLE_SESSION_URI_KEY_UNAVAILABLE", "YouTube resumable session URI key version is unavailable."),
      },
    });
  }

  public get activeKeyVersion(): string {
    return this.#cipher.activeKeyVersion;
  }

  public encrypt(sessionUri: string): EncryptedYoutubeResumableSessionUriV1 {
    assertSessionUri(sessionUri);
    return this.#cipher.encrypt(sessionUri);
  }

  public decrypt(envelope: EncryptedYoutubeResumableSessionUriV1): string {
    const value = this.#cipher.decrypt(envelope);
    assertSessionUri(value);
    return value;
  }

  public rotate(
    envelope: EncryptedYoutubeResumableSessionUriV1,
  ): EncryptedYoutubeResumableSessionUriV1 {
    return this.encrypt(this.decrypt(envelope));
  }
}
