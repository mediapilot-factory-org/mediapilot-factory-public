import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";

export interface YoutubeTokenKeyRingConfig {
  readonly activeKeyVersion: string;
  readonly keys: Readonly<Record<string, string>>;
}

export interface YoutubeTokenEnvelope<TSchema extends string> {
  readonly schemaVersion: TSchema;
  readonly keyVersion: string;
  readonly iv: string;
  readonly ciphertext: string;
  readonly authTag: string;
}

interface YoutubeTokenCipherErrors {
  readonly configInvalid: () => Error;
  readonly tokenInvalid: () => Error;
  readonly envelopeInvalid: () => Error;
  readonly keyUnavailable: () => Error;
}

const KEY_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/u;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_CIPHERTEXT_LENGTH = 32_768;

function decodeCanonical(
  value: string,
  invalid: () => Error,
  expectedBytes?: number,
): Buffer {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_CIPHERTEXT_LENGTH ||
    !BASE64URL_PATTERN.test(value)
  ) {
    throw invalid();
  }
  const decoded = Buffer.from(value, "base64url");
  if (
    decoded.length === 0 ||
    decoded.toString("base64url") !== value ||
    (expectedBytes !== undefined && decoded.length !== expectedBytes)
  ) {
    throw invalid();
  }
  return decoded;
}

function assertKeyVersion(value: string, invalid: () => Error): void {
  if (!KEY_VERSION_PATTERN.test(value)) throw invalid();
}

export class YoutubeTokenCipher<TSchema extends string> {
  readonly #schemaVersion: TSchema;
  readonly #activeKeyVersion: string;
  readonly #keys: ReadonlyMap<string, Buffer>;
  readonly #maxTokenLength: number;
  readonly #errors: YoutubeTokenCipherErrors;

  public constructor(input: Readonly<{
    schemaVersion: TSchema;
    keyRing: YoutubeTokenKeyRingConfig;
    maxTokenLength: number;
    errors: YoutubeTokenCipherErrors;
  }>) {
    this.#schemaVersion = input.schemaVersion;
    this.#maxTokenLength = input.maxTokenLength;
    this.#errors = input.errors;
    assertKeyVersion(input.keyRing.activeKeyVersion, input.errors.configInvalid);
    const entries = Object.entries(input.keyRing.keys);
    if (entries.length === 0 || entries.length > 8) {
      throw input.errors.configInvalid();
    }

    const keys = new Map<string, Buffer>();
    for (const [version, encoded] of entries) {
      assertKeyVersion(version, input.errors.configInvalid);
      if (keys.has(version)) throw input.errors.configInvalid();
      keys.set(
        version,
        decodeCanonical(encoded, input.errors.configInvalid, KEY_BYTES),
      );
    }
    if (!keys.has(input.keyRing.activeKeyVersion)) {
      throw input.errors.configInvalid();
    }
    this.#activeKeyVersion = input.keyRing.activeKeyVersion;
    this.#keys = keys;
  }

  public get activeKeyVersion(): string {
    return this.#activeKeyVersion;
  }

  public encrypt(token: string): YoutubeTokenEnvelope<TSchema> {
    this.#assertToken(token);
    const key = this.#keys.get(this.#activeKeyVersion);
    if (key === undefined) throw this.#errors.configInvalid();
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(this.#aad(this.#activeKeyVersion));
    const ciphertext = Buffer.concat([
      cipher.update(token, "utf8"),
      cipher.final(),
    ]);
    return Object.freeze({
      schemaVersion: this.#schemaVersion,
      keyVersion: this.#activeKeyVersion,
      iv: iv.toString("base64url"),
      ciphertext: ciphertext.toString("base64url"),
      authTag: cipher.getAuthTag().toString("base64url"),
    });
  }

  public decrypt(envelope: YoutubeTokenEnvelope<TSchema>): string {
    if (
      envelope === null ||
      typeof envelope !== "object" ||
      envelope.schemaVersion !== this.#schemaVersion ||
      !KEY_VERSION_PATTERN.test(envelope.keyVersion)
    ) {
      throw this.#errors.envelopeInvalid();
    }
    const key = this.#keys.get(envelope.keyVersion);
    if (key === undefined) throw this.#errors.keyUnavailable();

    try {
      const iv = decodeCanonical(envelope.iv, this.#errors.envelopeInvalid, IV_BYTES);
      const ciphertext = decodeCanonical(envelope.ciphertext, this.#errors.envelopeInvalid);
      const authTag = decodeCanonical(envelope.authTag, this.#errors.envelopeInvalid, TAG_BYTES);
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(this.#aad(envelope.keyVersion));
      decipher.setAuthTag(authTag);
      const plaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString("utf8");
      this.#assertToken(plaintext);
      return plaintext;
    } catch {
      throw this.#errors.envelopeInvalid();
    }
  }

  public rotate(
    envelope: YoutubeTokenEnvelope<TSchema>,
  ): YoutubeTokenEnvelope<TSchema> {
    return this.encrypt(this.decrypt(envelope));
  }

  #aad(keyVersion: string): Buffer {
    return Buffer.from(`${this.#schemaVersion}:${keyVersion}`, "utf8");
  }

  #assertToken(token: string): void {
    if (
      typeof token !== "string" ||
      token.length === 0 ||
      token.length > this.#maxTokenLength ||
      token.trim() !== token ||
      /[\u0000-\u001f\u007f]/u.test(token)
    ) {
      throw this.#errors.tokenInvalid();
    }
  }
}
