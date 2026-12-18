import { Buffer } from "node:buffer";
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

import {
  VoiceProviderError,
  type VoiceProviderErrorClassification,
} from "@mediapilot/application";

export const googleOAuthTokenEndpoint =
  "https://oauth2.googleapis.com/token";
export const googleCloudPlatformScope =
  "https://www.googleapis.com/auth/cloud-platform";

const googleJwtBearerGrantType =
  "urn:ietf:params:oauth:grant-type:jwt-bearer";
const maximumCredentialsBytes = 32 * 1_024;
const maximumTokenResponseBytes = 64 * 1_024;
const defaultRefreshSkewMs = 5 * 60 * 1_000;
const assertionLifetimeSeconds = 60 * 60;

export type GoogleOAuthHttpTransport = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface GoogleAccessTokenProvider {
  getAccessToken(): Promise<string>;
  invalidate(): void;
}

export interface GoogleServiceAccountAccessTokenProviderOptions {
  readonly credentialsFilePath: string;
  readonly transport?: GoogleOAuthHttpTransport;
  readonly now?: () => number;
  readonly refreshSkewMs?: number;
  readonly timeoutMs?: number;
}

type ServiceAccountCredentials = Readonly<{
  clientEmail: string;
  privateKeyId?: string;
  privateKey: ReturnType<typeof createPrivateKey>;
}>;

type CachedAccessToken = Readonly<{
  token: string;
  expiresAtMs: number;
}>;

const defaultTransport: GoogleOAuthHttpTransport =
  async (input, init) => fetch(input, init);

function providerError(
  classification: VoiceProviderErrorClassification,
  code: string,
  message: string,
  details?: Readonly<Record<string, string | number | boolean>>,
): VoiceProviderError {
  return new VoiceProviderError({
    classification,
    code,
    message,
    ...(details === undefined ? {} : { details }),
  });
}

function canonicalCredentialsFilePath(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > 1_024 ||
    !isAbsolute(value) ||
    resolve(value) !== value
  ) {
    throw new Error(
      "Google service-account credentialsFilePath must be one canonical absolute path",
    );
  }
  return value;
}

function parseCredentials(path: string): ServiceAccountCredentials {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size < 1 || stat.size > maximumCredentialsBytes) {
    throw new Error(
      "Google service-account credentials must be one bounded regular file",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  }
  catch {
    throw new Error(
      "Google service-account credentials must contain valid JSON",
    );
  }

  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed)
  ) {
    throw new Error(
      "Google service-account credentials must be a JSON object",
    );
  }

  const record = parsed as Readonly<Record<string, unknown>>;
  if (record["type"] !== "service_account") {
    throw new Error(
      "Google TTS production credentials must be a service_account credential",
    );
  }

  const clientEmail = record["client_email"];
  if (
    typeof clientEmail !== "string" ||
    clientEmail.trim() === "" ||
    clientEmail !== clientEmail.trim() ||
    clientEmail.length > 320 ||
    !/^[^\s@]+@[^\s@]+\.iam\.gserviceaccount\.com$/u.test(clientEmail)
  ) {
    throw new Error(
      "Google service-account client_email is invalid",
    );
  }

  const privateKeyText = record["private_key"];
  if (
    typeof privateKeyText !== "string" ||
    privateKeyText.length < 256 ||
    privateKeyText.length > 16_384 ||
    !privateKeyText.includes("BEGIN PRIVATE KEY")
  ) {
    throw new Error(
      "Google service-account private_key is invalid",
    );
  }

  const tokenUri = record["token_uri"];
  if (
    tokenUri !== undefined &&
    tokenUri !== googleOAuthTokenEndpoint
  ) {
    throw new Error(
      "Google service-account token_uri must use the canonical Google OAuth token endpoint",
    );
  }

  const privateKeyId = record["private_key_id"];
  if (
    privateKeyId !== undefined &&
    (
      typeof privateKeyId !== "string" ||
      privateKeyId.trim() === "" ||
      privateKeyId !== privateKeyId.trim() ||
      privateKeyId.length > 128
    )
  ) {
    throw new Error(
      "Google service-account private_key_id is invalid",
    );
  }

  let privateKey: ReturnType<typeof createPrivateKey>;
  try {
    privateKey = createPrivateKey(privateKeyText);
  }
  catch {
    throw new Error(
      "Google service-account private_key could not be parsed",
    );
  }

  if (
    privateKey.asymmetricKeyType !== "rsa" &&
    privateKey.asymmetricKeyType !== "rsa-pss"
  ) {
    throw new Error(
      "Google service-account private_key must be RSA",
    );
  }

  return Object.freeze({
    clientEmail,
    ...(typeof privateKeyId === "string" ? { privateKeyId } : {}),
    privateKey,
  });
}

function boundedPositiveInteger(
  name: string,
  value: unknown,
  minimum: number,
  maximum: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

function encodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function createAssertion(
  credentials: ServiceAccountCredentials,
  nowMs: number,
): string {
  const issuedAt = Math.floor(nowMs / 1_000);
  const header = {
    alg: "RS256",
    typ: "JWT",
    ...(credentials.privateKeyId === undefined
      ? {}
      : { kid: credentials.privateKeyId }),
  };
  const claims = {
    iss: credentials.clientEmail,
    scope: googleCloudPlatformScope,
    aud: googleOAuthTokenEndpoint,
    iat: issuedAt,
    exp: issuedAt + assertionLifetimeSeconds,
  };
  const unsigned = `${encodeJson(header)}.${encodeJson(claims)}`;
  const signature = sign(
    "RSA-SHA256",
    Buffer.from(unsigned, "utf8"),
    credentials.privateKey,
  ).toString("base64url");
  return `${unsigned}.${signature}`;
}

async function executeTokenRequest(
  transport: GoogleOAuthHttpTransport,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const handle = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await transport(googleOAuthTokenEndpoint, {
      ...init,
      signal: controller.signal,
    });
  }
  catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "name" in error &&
      error.name === "AbortError"
    ) {
      throw providerError(
        "TRANSIENT",
        "GOOGLE_TTS_OAUTH_TIMEOUT",
        "Google OAuth token acquisition timed out.",
      );
    }
    if (error instanceof VoiceProviderError) throw error;
    throw providerError(
      "TRANSIENT",
      "GOOGLE_TTS_OAUTH_NETWORK_ERROR",
      "Google OAuth token acquisition failed before a response was received.",
    );
  }
  finally {
    clearTimeout(handle);
  }
}

function throwTokenHttpFailure(response: Response): never {
  const details = Object.freeze({ httpStatus: response.status });
  if (response.status === 429 || response.status >= 500) {
    throw providerError(
      "TRANSIENT",
      "GOOGLE_TTS_OAUTH_UNAVAILABLE",
      "Google OAuth temporarily rejected token acquisition.",
      details,
    );
  }
  if (
    response.status === 400 ||
    response.status === 401 ||
    response.status === 403
  ) {
    throw providerError(
      "AUTH",
      "GOOGLE_TTS_OAUTH_AUTH_FAILED",
      "Google OAuth rejected the configured service-account authority.",
      details,
    );
  }
  throw providerError(
    "PERMANENT",
    "GOOGLE_TTS_OAUTH_HTTP_ERROR",
    "Google OAuth rejected token acquisition with a permanent HTTP failure.",
    details,
  );
}

function parseTokenResponse(
  body: string,
  nowMs: number,
): CachedAccessToken {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  }
  catch {
    throw providerError(
      "AUTH",
      "GOOGLE_TTS_OAUTH_RESPONSE_INVALID",
      "Google OAuth returned an invalid token response.",
    );
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed)
  ) {
    throw providerError(
      "AUTH",
      "GOOGLE_TTS_OAUTH_RESPONSE_INVALID",
      "Google OAuth returned an invalid token response.",
    );
  }
  const record = parsed as Readonly<Record<string, unknown>>;
  const token = record["access_token"];
  const tokenType = record["token_type"];
  const expiresIn = record["expires_in"];
  if (
    typeof token !== "string" ||
    token.trim() === "" ||
    token !== token.trim() ||
    token.length > 8_192 ||
    tokenType !== "Bearer" ||
    typeof expiresIn !== "number" ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn < 60 ||
    expiresIn > assertionLifetimeSeconds
  ) {
    throw providerError(
      "AUTH",
      "GOOGLE_TTS_OAUTH_RESPONSE_INVALID",
      "Google OAuth returned incomplete token authority.",
    );
  }
  return Object.freeze({
    token,
    expiresAtMs: nowMs + expiresIn * 1_000,
  });
}

export class GoogleServiceAccountAccessTokenProvider
implements GoogleAccessTokenProvider {
  private readonly credentials: ServiceAccountCredentials;
  private readonly transport: GoogleOAuthHttpTransport;
  private readonly now: () => number;
  private readonly refreshSkewMs: number;
  private readonly timeoutMs: number;
  private cached: CachedAccessToken | undefined;
  private refreshPromise: Promise<CachedAccessToken> | undefined;

  public constructor(options: GoogleServiceAccountAccessTokenProviderOptions) {
    const credentialsFilePath = canonicalCredentialsFilePath(
      options.credentialsFilePath,
    );
    this.credentials = parseCredentials(credentialsFilePath);
    this.transport = options.transport ?? defaultTransport;
    this.now = options.now ?? Date.now;
    this.refreshSkewMs = boundedPositiveInteger(
      "refreshSkewMs",
      options.refreshSkewMs ?? defaultRefreshSkewMs,
      1_000,
      30 * 60 * 1_000,
    );
    this.timeoutMs = boundedPositiveInteger(
      "timeoutMs",
      options.timeoutMs ?? 5_000,
      1,
      30_000,
    );
  }

  public invalidate(): void {
    this.cached = undefined;
  }

  public async getAccessToken(): Promise<string> {
    const nowMs = this.now();
    if (!Number.isFinite(nowMs) || nowMs < 0) {
      throw new Error("Google OAuth clock must return finite epoch milliseconds");
    }
    if (
      this.cached !== undefined &&
      this.cached.expiresAtMs - nowMs > this.refreshSkewMs
    ) {
      return this.cached.token;
    }

    if (this.refreshPromise === undefined) {
      const refresh = this.refresh(nowMs);
      this.refreshPromise = refresh;
      void refresh.finally(() => {
        if (this.refreshPromise === refresh) this.refreshPromise = undefined;
      }).catch(() => undefined);
    }

    const value = await this.refreshPromise;
    this.cached = value;
    return value.token;
  }

  private async refresh(nowMs: number): Promise<CachedAccessToken> {
    const assertion = createAssertion(this.credentials, nowMs);
    const body = new URLSearchParams({
      grant_type: googleJwtBearerGrantType,
      assertion,
    }).toString();
    const response = await executeTokenRequest(
      this.transport,
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body,
      },
      this.timeoutMs,
    );
    const responseText = await response.text();
    if (
      Buffer.byteLength(responseText, "utf8") >
      maximumTokenResponseBytes
    ) {
      throw providerError(
        "AUTH",
        "GOOGLE_TTS_OAUTH_RESPONSE_TOO_LARGE",
        "Google OAuth returned an oversized token response.",
      );
    }
    if (!response.ok) throwTokenHttpFailure(response);
    return parseTokenResponse(responseText, nowMs);
  }
}
