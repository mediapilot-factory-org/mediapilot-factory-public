import assert from "node:assert/strict";
import test from "node:test";

import {
  GoogleYoutubeChannelVerifier,
  YoutubeChannelVerificationError,
} from "../src/modules/youtube/youtube-channel-verifier.js";
import {
  GoogleYoutubeOAuthCodeExchanger,
  YoutubeOAuthError,
} from "../src/modules/youtube/youtube-oauth.js";
import {
  YOUTUBE_OAUTH_REDIRECT_URI_V1,
  YOUTUBE_READONLY_SCOPE_V1,
  YOUTUBE_UPLOAD_SCOPE_V1,
  YOUTUBE_METADATA_SCOPE_V1,
  type YoutubeOAuthConfig,
} from "../src/youtube-oauth-config.js";

const config: YoutubeOAuthConfig = {
  clientId: "synthetic-client-id.apps.googleusercontent.com",
  clientSecret: "synthetic-client-secret",
  redirectUri: YOUTUBE_OAUTH_REDIRECT_URI_V1,
};
const codeVerifier = Buffer.alloc(32, 29).toString("base64url");
const expectedChannelId = "UCyeALrKVuzlN_O-sPZV6HjQ";

function tokenResponse(overrides: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({
    access_token: "synthetic-access-token",
    refresh_token: "synthetic-refresh-token",
    expires_in: 3600,
    scope: `${YOUTUBE_READONLY_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1} ${YOUTUBE_METADATA_SCOPE_V1}`,
    token_type: "Bearer",
    ...overrides,
  }), { status: 200 });
}

test("exchanges a code for exact bounded YouTube readonly upload and metadata credentials", async () => {
  let requestedUrl = "";
  let requestedInit: RequestInit | undefined;
  const now = new Date("2026-10-05T10:00:00.000Z");
  const exchanger = new GoogleYoutubeOAuthCodeExchanger(
    config,
    async (input, init) => {
      requestedUrl = String(input);
      requestedInit = init;
      return tokenResponse();
    },
    () => now,
  );

  const result = await exchanger.exchange("synthetic-code", codeVerifier);

  assert.equal(requestedUrl, "https://oauth2.googleapis.com/token");
  assert.equal(requestedInit?.method, "POST");
  assert.equal(new URLSearchParams(String(requestedInit?.body)).get("code_verifier") === codeVerifier, true);
  assert.equal(String(requestedInit?.body).includes("synthetic-code"), true);
  assert.deepEqual(result, {
    accessToken: "synthetic-access-token",
    refreshToken: "synthetic-refresh-token",
    scopes: [YOUTUBE_READONLY_SCOPE_V1, YOUTUBE_UPLOAD_SCOPE_V1, YOUTUBE_METADATA_SCOPE_V1],
    expiresAt: new Date("2026-10-05T11:00:00.000Z"),
  });
});

test("accepts an absent refresh token without inventing one", async () => {
  const exchanger = new GoogleYoutubeOAuthCodeExchanger(
    config,
    async () => tokenResponse({ refresh_token: undefined }),
  );

  const result = await exchanger.exchange("synthetic-code", codeVerifier);

  assert.equal(Object.hasOwn(result, "refreshToken"), false);
});

test("token exchange fails closed for invalid granted credentials", async () => {
  const cases: readonly Record<string, unknown>[] = [
    { access_token: "" },
    { expires_in: 0 },
    { expires_in: "3600" },
    { scope: YOUTUBE_UPLOAD_SCOPE_V1 },
    { scope: `${YOUTUBE_READONLY_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1}` },
    { scope: `${YOUTUBE_READONLY_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1} ${YOUTUBE_METADATA_SCOPE_V1} https://www.googleapis.com/auth/youtube` },
    { scope: undefined },
    { token_type: "MAC" },
    { refresh_token: " " },
  ];
  for (const override of cases) {
    const exchanger = new GoogleYoutubeOAuthCodeExchanger(
      config,
      async () => tokenResponse(override),
    );
    await assert.rejects(
      exchanger.exchange("synthetic-code", codeVerifier),
      (error: unknown) =>
        error instanceof YoutubeOAuthError &&
        error.code === "YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED",
    );
  }
});

test("requests only the current channel id with bearer authentication", async () => {
  let requestedUrl = "";
  let authorization = "";
  const verifier = new GoogleYoutubeChannelVerifier(async (input, init) => {
    requestedUrl = String(input);
    authorization = new Headers(init?.headers).get("authorization") ?? "";
    return new Response(JSON.stringify({
      kind: "youtube#channelListResponse",
      items: [{ kind: "youtube#channel", id: expectedChannelId }],
    }), { status: 200 });
  });

  const channelId = await verifier.verify("synthetic-access-token");

  const url = new URL(requestedUrl);
  assert.equal(url.origin + url.pathname, "https://www.googleapis.com/youtube/v3/channels");
  assert.deepEqual([...url.searchParams.entries()].sort(), [["mine", "true"], ["part", "id"]]);
  assert.equal(authorization, "Bearer synthetic-access-token");
  assert.equal(requestedUrl.includes("synthetic-access-token"), false);
  assert.equal(channelId, expectedChannelId);
});

test("distinguishes unauthorized access from temporary forbidden/quota verification", async () => {
  for (const status of [401, 403]) {
    const verifier = new GoogleYoutubeChannelVerifier(
      async () => new Response("provider detail sentinel", { status }),
    );
    await assert.rejects(
      verifier.verify("synthetic-access-token"),
      (error: unknown) =>
        error instanceof YoutubeChannelVerificationError &&
        error.code === (status===401?"YOUTUBE_OAUTH_REAUTH_REQUIRED":"YOUTUBE_CHANNEL_VERIFICATION_FAILED") &&
        error.retryable===(status===403) &&
        !error.message.includes("sentinel"),
    );
  }
});

test("fails closed for malformed, absent, ambiguous and provider-failed channel results", async () => {
  const responses = [
    new Response("not-json", { status: 200 }),
    new Response(JSON.stringify({ items: [] }), { status: 200 }),
    new Response(JSON.stringify({ items: [{ id: expectedChannelId }, { id: expectedChannelId }] }), { status: 200 }),
    new Response(JSON.stringify({ items: [{ id: "not-a-channel" }] }), { status: 200 }),
    new Response("provider detail sentinel", { status: 500 }),
  ];
  for (const response of responses) {
    const verifier = new GoogleYoutubeChannelVerifier(async () => response);
    await assert.rejects(
      verifier.verify("synthetic-access-token"),
      (error: unknown) =>
        error instanceof YoutubeChannelVerificationError &&
        error.code === "YOUTUBE_CHANNEL_VERIFICATION_FAILED" &&
        !error.message.includes("sentinel"),
    );
  }
});

test("fails closed for network errors and oversized provider responses", async () => {
  const network = new GoogleYoutubeChannelVerifier(async () => {
    throw new Error("network credential sentinel");
  });
  await assert.rejects(
    network.verify("synthetic-access-token"),
    (error: unknown) =>
      error instanceof YoutubeChannelVerificationError &&
      error.code === "YOUTUBE_CHANNEL_VERIFICATION_FAILED" &&
      !error.message.includes("sentinel"),
  );

  const oversized = new GoogleYoutubeChannelVerifier(
    async () => new Response(JSON.stringify({ padding: "x".repeat(70_000) }), { status: 200 }),
  );
  await assert.rejects(
    oversized.verify("synthetic-access-token"),
    (error: unknown) =>
      error instanceof YoutubeChannelVerificationError &&
      error.code === "YOUTUBE_CHANNEL_VERIFICATION_FAILED",
  );
});
