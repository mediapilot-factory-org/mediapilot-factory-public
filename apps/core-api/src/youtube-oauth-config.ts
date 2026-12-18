import { YOUTUBE_COMBINED_SCOPES, YOUTUBE_DATA_SCOPES } from "@mediapilot/application";
export const YOUTUBE_OAUTH_REDIRECT_URI_V1 =
  "https://api.example.invalid/api/v1/connections/youtube/callback";

export const YOUTUBE_READONLY_SCOPE_V1 =
  "https://www.googleapis.com/auth/youtube.readonly";

export const YOUTUBE_UPLOAD_SCOPE_V1 =
  "https://www.googleapis.com/auth/youtube.upload";

export const YOUTUBE_METADATA_SCOPE_V1 =
  "https://www.googleapis.com/auth/youtube.force-ssl";

export const YOUTUBE_ANALYTICS_SCOPE_V1 = "https://www.googleapis.com/auth/yt-analytics.readonly";
export const YOUTUBE_OAUTH_SCOPES_V1 = YOUTUBE_DATA_SCOPES;
export function requestedYoutubeOAuthScopes(config:YoutubeOAuthConfig):readonly string[] {
  return config.enableAnalytics===true ? YOUTUBE_COMBINED_SCOPES : YOUTUBE_DATA_SCOPES;
}

export interface YoutubeOAuthConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly enableAnalytics?: boolean;
  readonly redirectUri: typeof YOUTUBE_OAUTH_REDIRECT_URI_V1;
}

const MAX_OAUTH_CONFIG_VALUE_LENGTH = 2048;
const MAX_TOKEN_KEY_RING_LENGTH = 8192;
const KEY_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/u;
const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isKeyVersion(value: string): boolean {
  return KEY_VERSION_PATTERN.test(value) && !UNSAFE_OBJECT_KEYS.has(value);
}

function requireCanonicalValue(
  environment: Readonly<Record<string, string | undefined>>,
  key: string,
): string {
  const value = environment[key];
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_OAUTH_CONFIG_VALUE_LENGTH ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new Error(`Invalid required runtime configuration: ${key}`);
  }
  return value;
}

export function loadYoutubeOAuthConfig(
  environment: Readonly<Record<string, string | undefined>>,
): YoutubeOAuthConfig {
  const clientId = requireCanonicalValue(environment, "MEDIAPILOT_YOUTUBE_OAUTH_CLIENT_ID");
  const clientSecret = requireCanonicalValue(environment, "MEDIAPILOT_YOUTUBE_OAUTH_CLIENT_SECRET");
  const redirectUri = requireCanonicalValue(environment, "MEDIAPILOT_YOUTUBE_OAUTH_REDIRECT_URI");

  if (redirectUri !== YOUTUBE_OAUTH_REDIRECT_URI_V1) {
    throw new Error("Invalid required runtime configuration: MEDIAPILOT_YOUTUBE_OAUTH_REDIRECT_URI");
  }

  const analytics=environment.MEDIAPILOT_YOUTUBE_OAUTH_ANALYTICS_ENABLED;
  if(analytics!==undefined && analytics!=="true" && analytics!=="false")
    throw new Error("Invalid required runtime configuration: MEDIAPILOT_YOUTUBE_OAUTH_ANALYTICS_ENABLED");
  return Object.freeze({ clientId, clientSecret, redirectUri,...(analytics==="true"?{enableAnalytics:true}:{}) });
}

function tokenConfigInvalid(key: string): Error {
  return new Error(`Invalid required runtime configuration: ${key}`);
}

export function loadYoutubeTokenKeyRingConfig(
  environment: Readonly<Record<string, string | undefined>>,
): YoutubeAccessTokenKeyRingConfig {
  const activeKeyVersion = environment.MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION;
  if (
    typeof activeKeyVersion !== "string" ||
    !isKeyVersion(activeKeyVersion)
  ) {
    throw tokenConfigInvalid("MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION");
  }
  const rawKeys = environment.MEDIAPILOT_YOUTUBE_TOKEN_KEYS;
  if (
    typeof rawKeys !== "string" ||
    rawKeys.length === 0 ||
    rawKeys.length > MAX_TOKEN_KEY_RING_LENGTH ||
    rawKeys.trim() !== rawKeys
  ) {
    throw tokenConfigInvalid("MEDIAPILOT_YOUTUBE_TOKEN_KEYS");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawKeys);
  } catch {
    throw tokenConfigInvalid("MEDIAPILOT_YOUTUBE_TOKEN_KEYS");
  }
  if (
    parsed === null ||
    Array.isArray(parsed) ||
    typeof parsed !== "object" ||
    Object.getPrototypeOf(parsed) !== Object.prototype
  ) {
    throw tokenConfigInvalid("MEDIAPILOT_YOUTUBE_TOKEN_KEYS");
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 8) {
    throw tokenConfigInvalid("MEDIAPILOT_YOUTUBE_TOKEN_KEYS");
  }
  const keys: Record<string, string> = {};
  for (const [version, encoded] of entries) {
    if (
      !isKeyVersion(version) ||
      typeof encoded !== "string" ||
      !BASE64URL_PATTERN.test(encoded)
    ) {
      throw tokenConfigInvalid("MEDIAPILOT_YOUTUBE_TOKEN_KEYS");
    }
    const decoded = Buffer.from(encoded, "base64url");
    if (decoded.length !== 32 || decoded.toString("base64url") !== encoded) {
      throw tokenConfigInvalid("MEDIAPILOT_YOUTUBE_TOKEN_KEYS");
    }
    keys[version] = encoded;
  }
  if (keys[activeKeyVersion] === undefined) {
    throw tokenConfigInvalid("MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION");
  }
  return Object.freeze({
    activeKeyVersion,
    keys: Object.freeze(keys),
  });
}
import type { YoutubeAccessTokenKeyRingConfig } from "@mediapilot/application";
