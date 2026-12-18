import { isYoutubeGrant, isYoutubeChannelProvisioningBinding, sameYoutubeScopes, YOUTUBE_DATA_SCOPES, YOUTUBE_COMBINED_SCOPES, type YoutubeChannelProvisioningBinding } from "@mediapilot/application";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";

import {
  requestedYoutubeOAuthScopes,
  type YoutubeOAuthConfig,
} from "../../youtube-oauth-config.js";

export type YoutubeOAuthErrorCode =
  | "YOUTUBE_OAUTH_REQUEST_INVALID"
  | "YOUTUBE_OAUTH_STATE_INVALID"
  | "YOUTUBE_OAUTH_STATE_EXPIRED"
  | "YOUTUBE_OAUTH_CONSENT_DENIED"
  | "YOUTUBE_OAUTH_PROVIDER_ERROR"
  | "YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED";

export class YoutubeOAuthError extends Error {
  public constructor(public readonly code: YoutubeOAuthErrorCode, message: string) {
    super(message);
    this.name = "YoutubeOAuthError";
  }
}

export interface YoutubeOAuthContext {
  readonly actorId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly authorizationStartedAt?: Date;
  readonly cockpit?: YoutubeChannelProvisioningBinding;
}

export interface YoutubeOAuthTransactionContext extends YoutubeOAuthContext {
  readonly codeVerifier: string;
  readonly scopes: readonly string[];
}

export interface YoutubeOAuthStateContext extends YoutubeOAuthTransactionContext {
  readonly browserNonceHash: string;
}

const STATE_VERSION = "v2";
const PKCE_VERIFIER_BYTES = 32;
const STATE_TTL_MILLISECONDS = 600_000;
const STATE_MAX_LENGTH = 4096;
const STATE_IV_BYTES = 12;
const STATE_TAG_BYTES = 16;
const STATE_KEY_BYTES = 32;
const STATE_SALT = "mediapilot.youtube.oauth.state.salt.v2";
const STATE_INFO = "mediapilot.youtube.oauth.state.v2";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/u;
const SHA256_BASE64URL_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
const PAYLOAD_KEYS = ["actorId", "browserNonceHash", "channelProfileId", "codeVerifier", "expiresAt", "issuedAt", "scopes", "workspaceId"] as const;

function invalidState(): YoutubeOAuthError {
  return new YoutubeOAuthError("YOUTUBE_OAUTH_STATE_INVALID", "YouTube OAuth state is invalid.");
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function isSha256Base64url(value: unknown): value is string {
  if (typeof value !== "string" || !SHA256_BASE64URL_PATTERN.test(value)) return false;
  const decoded = Buffer.from(value, "base64url");
  return decoded.length === 32 && decoded.toString("base64url") === value;
}

function isTransactionGrant(value: unknown): value is readonly string[] {
  return isYoutubeGrant(value) &&
    (sameYoutubeScopes(value, YOUTUBE_DATA_SCOPES) || sameYoutubeScopes(value, YOUTUBE_COMBINED_SCOPES));
}

/** Verifiers generated here are canonical base64url encodings of 32 random bytes. */
export function createYoutubePkceChallenge(codeVerifier: string): string {
  if (!isSha256Base64url(codeVerifier)) {
    throw new YoutubeOAuthError("YOUTUBE_OAUTH_REQUEST_INVALID", "YouTube OAuth request is invalid.");
  }
  return createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
}

function decodeCanonicalBase64url(value: string): Buffer {
  if (!BASE64URL_PATTERN.test(value)) throw invalidState();
  const decoded = Buffer.from(value, "base64url");
  if (decoded.length === 0 || decoded.toString("base64url") !== value) throw invalidState();
  return decoded;
}

function hasExactPayloadKeys(value: Record<string, unknown>): boolean {
  const expected = Object.hasOwn(value, "cockpit") ? [...PAYLOAD_KEYS, "cockpit"].sort() : PAYLOAD_KEYS;
  const keys = Object.keys(value).sort();
  return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}

export class YoutubeOAuthStateCodec {
  readonly #key: Buffer;
  readonly #now: () => Date;
  readonly #random: (size: number) => Buffer;

  public constructor(
    clientSecret: string,
    now: () => Date = () => new Date(),
    random: (size: number) => Buffer = randomBytes,
  ) {
    if (typeof clientSecret !== "string" || clientSecret.length === 0) {
      throw new YoutubeOAuthError("YOUTUBE_OAUTH_REQUEST_INVALID", "YouTube OAuth configuration is invalid.");
    }
    this.#key = Buffer.from(hkdfSync(
      "sha256",
      Buffer.from(clientSecret, "utf8"),
      Buffer.from(STATE_SALT, "utf8"),
      Buffer.from(STATE_INFO, "utf8"),
      STATE_KEY_BYTES,
    ));
    this.#now = now;
    this.#random = random;
  }

  public issue(context: YoutubeOAuthContext, browserNonceHash: string, scopes: readonly string[]): string {
    if (
      !isUuid(context.actorId) ||
      !isUuid(context.workspaceId) ||
      !isUuid(context.channelProfileId) ||
      !isSha256Base64url(browserNonceHash) ||
      !isTransactionGrant(scopes) || (context.cockpit !== undefined &&
        (!isYoutubeChannelProvisioningBinding(context.cockpit) || !sameYoutubeScopes(scopes, YOUTUBE_DATA_SCOPES)))
    ) {
      throw new YoutubeOAuthError("YOUTUBE_OAUTH_REQUEST_INVALID", "YouTube OAuth request is invalid.");
    }
    const issuedAt = this.#now().getTime();
    if (!Number.isSafeInteger(issuedAt)) {
      throw new YoutubeOAuthError("YOUTUBE_OAUTH_REQUEST_INVALID", "YouTube OAuth request is invalid.");
    }
    const iv = this.#random(STATE_IV_BYTES);
    if (!Buffer.isBuffer(iv) || iv.length !== STATE_IV_BYTES) {
      throw new YoutubeOAuthError("YOUTUBE_OAUTH_REQUEST_INVALID", "YouTube OAuth request is invalid.");
    }
    const verifierBytes = this.#random(PKCE_VERIFIER_BYTES);
    if (!Buffer.isBuffer(verifierBytes) || verifierBytes.length !== PKCE_VERIFIER_BYTES) {
      throw new YoutubeOAuthError("YOUTUBE_OAUTH_REQUEST_INVALID", "YouTube OAuth request is invalid.");
    }
    const payload = JSON.stringify({
      actorId: context.actorId,
      workspaceId: context.workspaceId,
      channelProfileId: context.channelProfileId,
      browserNonceHash,
      codeVerifier: verifierBytes.toString("base64url"),
      scopes,
      issuedAt,
      expiresAt: issuedAt + STATE_TTL_MILLISECONDS,
      ...(context.cockpit === undefined ? {} : { cockpit: context.cockpit }),
    });
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(Buffer.from(STATE_VERSION, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [STATE_VERSION, iv.toString("base64url"), ciphertext.toString("base64url"), tag.toString("base64url")].join(".");
  }

  public verify(state: string): YoutubeOAuthStateContext {
    try {
      if (typeof state !== "string" || state.length === 0 || state.length > STATE_MAX_LENGTH) throw invalidState();
      const segments = state.split(".");
      if (segments.length !== 4 || segments[0] !== STATE_VERSION) throw invalidState();
      const iv = decodeCanonicalBase64url(segments[1]!);
      const ciphertext = decodeCanonicalBase64url(segments[2]!);
      const tag = decodeCanonicalBase64url(segments[3]!);
      if (iv.length !== STATE_IV_BYTES || tag.length !== STATE_TAG_BYTES) throw invalidState();

      const decipher = createDecipheriv("aes-256-gcm", this.#key, iv);
      decipher.setAAD(Buffer.from(STATE_VERSION, "utf8"));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
      const parsed: unknown = JSON.parse(plaintext);
      if (parsed === null || Array.isArray(parsed) || typeof parsed !== "object") throw invalidState();
      const payload = parsed as Record<string, unknown>;
      if (!hasExactPayloadKeys(payload)) throw invalidState();
      if (!isUuid(payload.actorId) || !isUuid(payload.workspaceId) || !isUuid(payload.channelProfileId)) throw invalidState();
      if (!isSha256Base64url(payload.browserNonceHash) || !isSha256Base64url(payload.codeVerifier) ||
          !isTransactionGrant(payload.scopes)) throw invalidState();
      const cockpit = payload.cockpit;
      if (Object.hasOwn(payload, "cockpit") && (!isYoutubeChannelProvisioningBinding(cockpit)
        || !sameYoutubeScopes(payload.scopes, YOUTUBE_DATA_SCOPES))) throw invalidState();
      if (!Number.isSafeInteger(payload.issuedAt) || !Number.isSafeInteger(payload.expiresAt)) throw invalidState();
      const issuedAt = payload.issuedAt as number;
      const expiresAt = payload.expiresAt as number;
      const now = this.#now().getTime();
      if (!Number.isSafeInteger(now) || expiresAt - issuedAt !== STATE_TTL_MILLISECONDS || issuedAt > now) throw invalidState();
      if (now >= expiresAt) {
        throw new YoutubeOAuthError("YOUTUBE_OAUTH_STATE_EXPIRED", "YouTube OAuth state has expired.");
      }
      // Keep the verifier out of ordinary object/log/JSON serialization.
      return Object.freeze(Object.defineProperty({
        actorId: payload.actorId,
        workspaceId: payload.workspaceId,
        channelProfileId: payload.channelProfileId,
        browserNonceHash: payload.browserNonceHash,
        codeVerifier: payload.codeVerifier,
        scopes: Object.freeze([...payload.scopes]),
        authorizationStartedAt: new Date(issuedAt),
        ...(isYoutubeChannelProvisioningBinding(cockpit) ? { cockpit: Object.freeze({ ...cockpit }) } : {}),
      }, "codeVerifier", { enumerable: false }));
    } catch (error: unknown) {
      if (error instanceof YoutubeOAuthError) throw error;
      throw invalidState();
    }
  }
}

const GOOGLE_AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const TOKEN_RESPONSE_MAX_BYTES = 65_536;
const ACCESS_TOKEN_MAX_LENGTH = 8192;
const AUTHORIZATION_CODE_MAX_LENGTH = 4096;

export function buildGoogleYoutubeAuthorizationUrl(
  config: YoutubeOAuthConfig, state: string, codeChallenge: string, scopes = requestedYoutubeOAuthScopes(config),
): URL {
  if (!isSha256Base64url(codeChallenge) || !isTransactionGrant(scopes)) {
    throw new YoutubeOAuthError("YOUTUBE_OAUTH_REQUEST_INVALID", "YouTube OAuth request is invalid.");
  }
  const url = new URL(GOOGLE_AUTHORIZATION_ENDPOINT);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", scopes.join(" "));
  url.searchParams.set("state", state);
  return url;
}

export interface YoutubeOAuthCodeExchanger {
  exchange(code: string, codeVerifier: string, scopes?: readonly string[]): Promise<YoutubeOAuthTokenResult>;
}

export interface YoutubeOAuthTokenResult {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly scopes: readonly string[];
  readonly expiresAt: Date;
}

async function readBoundedResponse(response: Response): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    size += result.value.byteLength;
    if (size > TOKEN_RESPONSE_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error("response too large");
    }
    chunks.push(result.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function tokenExchangeFailed(): YoutubeOAuthError {
  return new YoutubeOAuthError(
    "YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED",
    "YouTube OAuth token exchange failed.",
  );
}

export class YoutubeOAuthRefreshError extends Error {
  public constructor(public readonly reason:"REVOKED"|"ERROR"|"TEMPORARY"|"UNKNOWN") {
    super("YouTube OAuth credential renewal is unavailable.");
    this.name="YoutubeOAuthRefreshError";
  }
}
export interface YoutubeOAuthRefreshResult {
  readonly accessToken:string; readonly refreshToken?:string; readonly scopes:readonly string[]; readonly expiresAt:Date;
}
export interface YoutubeOAuthTokenRefresher {
  refresh(refreshToken:string,scopes:readonly string[]):Promise<YoutubeOAuthRefreshResult>;
}
function canonicalCredential(value:unknown,max:number):value is string {
  return typeof value==="string" && value.length>0 && value.length<=max && !/[\u0000-\u0020\u007f]/u.test(value);
}
export class GoogleYoutubeOAuthCodeExchanger implements YoutubeOAuthCodeExchanger,YoutubeOAuthTokenRefresher {
  readonly #config:YoutubeOAuthConfig;
  readonly #fetchImplementation:typeof fetch;
  readonly #now:()=>Date;
  public constructor(config:YoutubeOAuthConfig,fetchImplementation:typeof fetch=fetch,now:()=>Date=()=>new Date()) {
    this.#config=config;this.#fetchImplementation=fetchImplementation;this.#now=now;
  }
  public async exchange(
    code: string, codeVerifier: string, scopes: readonly string[] = requestedYoutubeOAuthScopes(this.#config),
  ): Promise<YoutubeOAuthTokenResult> {
    try {
      if (!canonicalCredential(code, AUTHORIZATION_CODE_MAX_LENGTH) || !isSha256Base64url(codeVerifier)
        || !isTransactionGrant(scopes)) throw tokenExchangeFailed();
      const result=await this.request(new URLSearchParams({code,code_verifier:codeVerifier,client_id:this.#config.clientId,
        client_secret:this.#config.clientSecret,redirect_uri:this.#config.redirectUri,grant_type:"authorization_code"}),scopes);
      return Object.freeze({...result,scopes});
    } catch { throw tokenExchangeFailed(); }
  }
  public async refresh(refreshToken:string,scopes:readonly string[]):Promise<YoutubeOAuthRefreshResult> {
    try {
      if(!canonicalCredential(refreshToken,16384)||!isYoutubeGrant(scopes))throw new YoutubeOAuthRefreshError("ERROR");
      return await this.request(new URLSearchParams({client_id:this.#config.clientId,client_secret:this.#config.clientSecret,
        refresh_token:refreshToken,grant_type:"refresh_token",scope:scopes.join(" ")}),scopes,true);
    } catch(error) {
      throw error instanceof YoutubeOAuthRefreshError ? error : new YoutubeOAuthRefreshError("ERROR");
    }
  }
  private async request(body:URLSearchParams,scopes:readonly string[],inheritStoredScopes=false):Promise<YoutubeOAuthRefreshResult> {
    let response:Response;
    try {
      response=await this.#fetchImplementation(GOOGLE_TOKEN_ENDPOINT,{method:"POST",redirect:"error",
        headers:new Headers({"content-type":"application/x-www-form-urlencoded"}),body,signal:AbortSignal.timeout(10000)});
    } catch { throw new YoutubeOAuthRefreshError("UNKNOWN"); }
    // No automatic retry: even a lost response may have rotated the refresh token.
    if(response.status===429||response.status>=500)throw new YoutubeOAuthRefreshError("TEMPORARY");
    let text:string;
    try { text=await readBoundedResponse(response); }
    catch { throw new YoutubeOAuthRefreshError("UNKNOWN"); }
    let parsed:unknown;
    try { parsed=JSON.parse(text); }
    catch { throw new YoutubeOAuthRefreshError(response.ok?"UNKNOWN":"ERROR"); }
    if(parsed===null||Array.isArray(parsed)||typeof parsed!=="object")throw new YoutubeOAuthRefreshError("ERROR");
    const token=parsed as Record<string,unknown>;
    if(!response.ok)throw new YoutubeOAuthRefreshError(response.status===400&&token.error==="invalid_grant"?"REVOKED":"ERROR");
    // RFC 6749 §§5.1/6: only a refresh request pins the previously verified
    // stored scopes. Configuration and authorization-code requests cannot supply this fallback.
    const granted=!Object.hasOwn(token,"scope")&&inheritStoredScopes ? scopes
      : typeof token.scope==="string"?token.scope.split(" "):[];
    if(!sameYoutubeScopes(granted,scopes)||token.token_type!=="Bearer"||!canonicalCredential(token.access_token,ACCESS_TOKEN_MAX_LENGTH)
      ||(token.refresh_token!==undefined&&!canonicalCredential(token.refresh_token,16384))
      ||!Number.isSafeInteger(token.expires_in)||(token.expires_in as number)<=0||(token.expires_in as number)>604800)
      throw new YoutubeOAuthRefreshError("ERROR");
    const now=this.#now().getTime(),expiresAt=now+(token.expires_in as number)*1000;
    if(!Number.isSafeInteger(now)||!Number.isSafeInteger(expiresAt))throw new YoutubeOAuthRefreshError("ERROR");
    return Object.freeze({accessToken:token.access_token,
      ...(token.refresh_token===undefined?{}:{refreshToken:token.refresh_token as string}),
      scopes:Object.freeze([...scopes]),expiresAt:new Date(expiresAt)});
  }
}
