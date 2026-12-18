import assert from "node:assert/strict";
import test from "node:test";

import {
  YoutubeAccessTokenCipher,
  YoutubeRefreshTokenCipher,
} from "@mediapilot/application";

import {
  EXPECTED_YOUTUBE_CHANNEL_ID_V1,
  YoutubeConnectionCompletion,
  YoutubeConnectionError,
} from "../src/modules/youtube/youtube-connection.js";
import {
  YOUTUBE_READONLY_SCOPE_V1,
  YOUTUBE_UPLOAD_SCOPE_V1,
  YOUTUBE_METADATA_SCOPE_V1,
} from "../src/youtube-oauth-config.js";

const codeVerifier = Buffer.alloc(32, 27).toString("base64url");
const context = {
  codeVerifier,
  scopes: [YOUTUBE_READONLY_SCOPE_V1, YOUTUBE_UPLOAD_SCOPE_V1, YOUTUBE_METADATA_SCOPE_V1],
  actorId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  channelProfileId: "33333333-3333-4333-8333-333333333333",
};
const now = new Date("2026-10-05T10:00:00.000Z");
const expiresAt = new Date("2026-10-05T11:00:00.000Z");
const key = Buffer.alloc(32, 71).toString("base64url");
const keyRing = { activeKeyVersion: "v1", keys: { v1: key } } as const;

function credentials(refresh = true) {
  return {
    accessToken: "synthetic-access-token",
    ...(refresh ? { refreshToken: "synthetic-refresh-token" } : {}),
    scopes: [YOUTUBE_READONLY_SCOPE_V1, YOUTUBE_UPLOAD_SCOPE_V1, YOUTUBE_METADATA_SCOPE_V1] as const,
    expiresAt,
  };
}

test("orders exchange, exact channel verification, encryption and atomic persistence", async () => {
  const calls: string[] = [];
  let persisted: Record<string, unknown> | undefined;
  const completion = new YoutubeConnectionCompletion({
    exchanger: { async exchange(code, verifier) { assert.equal(verifier === codeVerifier, true); calls.push(`exchange:${code}`); return credentials(); } },
    verifier: { async verify(token) { calls.push(`verify:${token}`); return EXPECTED_YOUTUBE_CHANNEL_ID_V1; } },
    accessTokenCipher: new YoutubeAccessTokenCipher(keyRing),
    refreshTokenCipher: new YoutubeRefreshTokenCipher(keyRing),
    repository: {
      async createVerified(input) {
        calls.push("persist");
        persisted = input as unknown as Record<string, unknown>;
        return { connectionId: "44444444-4444-4444-8444-444444444444", capabilityId: "55555555-5555-4555-8555-555555555555" };
      },
    },
    now: () => now,
  });

  await completion.complete(context, "synthetic-code");

  assert.deepEqual(calls, [
    "exchange:synthetic-code",
    "verify:synthetic-access-token",
    "persist",
  ]);
  assert.ok(persisted);
  assert.equal(persisted.externalChannelId, EXPECTED_YOUTUBE_CHANNEL_ID_V1);
  assert.deepEqual(persisted.scopes, [YOUTUBE_READONLY_SCOPE_V1, YOUTUBE_UPLOAD_SCOPE_V1, YOUTUBE_METADATA_SCOPE_V1]);
  assert.equal(persisted.tokenExpiresAt, expiresAt);
  assert.equal(persisted.verifiedAt, now);
  assert.equal(JSON.stringify(persisted).includes("synthetic-access-token"), false);
  assert.equal(JSON.stringify(persisted).includes("synthetic-refresh-token"), false);
  assert.equal(JSON.stringify(persisted).includes(codeVerifier), false);
  assert.equal(Object.hasOwn(persisted, "codeVerifier"), false);
});

test("mismatch fails before encryption and persistence", async () => {
  let encryptions = 0;
  let writes = 0;
  const completion = new YoutubeConnectionCompletion({
    exchanger: { async exchange() { return credentials(); } },
    verifier: { async verify() { return "UCaaaaaaaaaaaaaaaaaaaaaa"; } },
    accessTokenCipher: { encrypt() { encryptions += 1; throw new Error("must not run"); } },
    refreshTokenCipher: { encrypt() { encryptions += 1; throw new Error("must not run"); } },
    repository: { async createVerified() { writes += 1; throw new Error("must not run"); } },
    now: () => now,
  });

  await assert.rejects(
    completion.complete(context, "synthetic-code"),
    (error: unknown) =>
      error instanceof YoutubeConnectionError &&
      error.code === "YOUTUBE_CHANNEL_MISMATCH",
  );
  assert.equal(encryptions, 0);
  assert.equal(writes, 0);
});

test("does not manufacture a refresh credential when Google omits it", async () => {
  let refreshEncryptions = 0;
  let persisted: Record<string, unknown> | undefined;
  const completion = new YoutubeConnectionCompletion({
    exchanger: { async exchange() { return credentials(false); } },
    verifier: { async verify() { return EXPECTED_YOUTUBE_CHANNEL_ID_V1; } },
    accessTokenCipher: new YoutubeAccessTokenCipher(keyRing),
    refreshTokenCipher: { encrypt() { refreshEncryptions += 1; throw new Error("must not run"); } },
    repository: {
      async createVerified(input) {
        persisted = input as unknown as Record<string, unknown>;
        return { connectionId: "44444444-4444-4444-8444-444444444444", capabilityId: "55555555-5555-4555-8555-555555555555" };
      },
    },
    now: () => now,
  });

  await completion.complete(context, "synthetic-code");

  assert.equal(refreshEncryptions, 0);
  assert.equal(Object.hasOwn(persisted!, "encryptedRefreshToken"), false);
});

test("maps repository failures to a safe stable error", async () => {
  const completion = new YoutubeConnectionCompletion({
    exchanger: { async exchange() { return credentials(); } },
    verifier: { async verify() { return EXPECTED_YOUTUBE_CHANNEL_ID_V1; } },
    accessTokenCipher: new YoutubeAccessTokenCipher(keyRing),
    refreshTokenCipher: new YoutubeRefreshTokenCipher(keyRing),
    repository: { async createVerified() { throw new Error("database credential sentinel"); } },
    now: () => now,
  });

  await assert.rejects(
    completion.complete(context, "synthetic-code"),
    (error: unknown) =>
      error instanceof YoutubeConnectionError &&
      error.code === "YOUTUBE_CONNECTION_PERSISTENCE_FAILED" &&
      !error.message.includes("sentinel"),
  );
});

test("a token grant differing from the authenticated transaction is rejected before persistence", async () => {
  let writes = 0, verifications = 0;
  const completion = new YoutubeConnectionCompletion({
    exchanger: { async exchange() { return credentials(); } },
    verifier: { async verify() { verifications++; return EXPECTED_YOUTUBE_CHANNEL_ID_V1; } },
    accessTokenCipher: new YoutubeAccessTokenCipher(keyRing),
    refreshTokenCipher: new YoutubeRefreshTokenCipher(keyRing),
    repository: { async createVerified() { writes++; throw Error("must not persist"); } },
    now: () => now,
  });
  await assert.rejects(completion.complete({ ...context,
    scopes: [...context.scopes, "https://www.googleapis.com/auth/yt-analytics.readonly"] }, "synthetic-code"),
    { code: "YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED" });
  assert.equal(writes, 0); assert.equal(verifications, 0);
});
