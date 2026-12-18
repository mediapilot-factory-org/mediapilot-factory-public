import assert from "node:assert/strict";
import test from "node:test";

import {
  YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1,
  YoutubeAccessTokenCipher,
  YoutubeAccessTokenCryptoError,
} from "../../src/youtube/youtube-access-token.js";
import { YoutubeRefreshTokenCipher } from "../../src/youtube/youtube-refresh-token.js";

const keyV1 = Buffer.alloc(32, 31).toString("base64url");
const keyV2 = Buffer.alloc(32, 47).toString("base64url");
const token = "synthetic-access-token-for-s11-003";

test("encrypts access tokens with fresh AES-GCM envelopes", () => {
  const cipher = new YoutubeAccessTokenCipher({
    activeKeyVersion: "v1",
    keys: { v1: keyV1 },
  });

  const first = cipher.encrypt(token);
  const second = cipher.encrypt(token);

  assert.equal(first.schemaVersion, YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1);
  assert.equal(first.keyVersion, "v1");
  assert.notEqual(first.ciphertext, token);
  assert.equal(Buffer.from(first.iv, "base64url").length, 12);
  assert.equal(Buffer.from(first.authTag, "base64url").length, 16);
  assert.notEqual(second.iv, first.iv);
  assert.equal(cipher.decrypt(first), token);
  assert.equal(cipher.decrypt(second), token);
});

test("rotates access tokens to the active key", () => {
  const oldCipher = new YoutubeAccessTokenCipher({
    activeKeyVersion: "v1",
    keys: { v1: keyV1 },
  });
  const oldEnvelope = oldCipher.encrypt(token);
  const rotatingCipher = new YoutubeAccessTokenCipher({
    activeKeyVersion: "v2",
    keys: { v1: keyV1, v2: keyV2 },
  });

  const rotated = rotatingCipher.rotate(oldEnvelope);

  assert.equal(rotated.keyVersion, "v2");
  assert.notEqual(rotated.ciphertext, oldEnvelope.ciphertext);
  assert.equal(rotatingCipher.decrypt(rotated), token);
});

test("fails closed for unavailable keys, invalid tokens and tampering", () => {
  const oldCipher = new YoutubeAccessTokenCipher({
    activeKeyVersion: "v1",
    keys: { v1: keyV1 },
  });
  const envelope = oldCipher.encrypt(token);
  const current = new YoutubeAccessTokenCipher({
    activeKeyVersion: "v2",
    keys: { v2: keyV2 },
  });

  assert.throws(
    () => current.decrypt(envelope),
    (error: unknown) =>
      error instanceof YoutubeAccessTokenCryptoError &&
      error.code === "YOUTUBE_ACCESS_TOKEN_KEY_UNAVAILABLE",
  );
  assert.throws(() => oldCipher.encrypt("  "), /access token is invalid/u);
  assert.throws(
    () => oldCipher.decrypt({
      ...envelope,
      authTag: Buffer.alloc(16, 5).toString("base64url"),
    }),
    /envelope is invalid/u,
  );
  assert.throws(
    () => oldCipher.decrypt(null as never),
    /envelope is invalid/u,
  );
});

test("domain-separates access and refresh token envelopes with one key ring", () => {
  const config = { activeKeyVersion: "v1", keys: { v1: keyV1 } } as const;
  const accessCipher = new YoutubeAccessTokenCipher(config);
  const refreshCipher = new YoutubeRefreshTokenCipher(config);
  const access = accessCipher.encrypt(token);
  const refresh = refreshCipher.encrypt("synthetic-refresh-token");

  assert.throws(
    () => refreshCipher.decrypt({
      ...access,
      schemaVersion: "youtube-refresh-token-envelope.v1",
    }),
    /envelope is invalid/u,
  );
  assert.throws(
    () => accessCipher.decrypt({
      ...refresh,
      schemaVersion: YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1,
    }),
    /envelope is invalid/u,
  );
});
