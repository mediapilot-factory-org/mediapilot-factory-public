import assert from "node:assert/strict";
import test from "node:test";

import {
  YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1,
  YoutubeRefreshTokenCipher,
  YoutubeRefreshTokenCryptoError,
} from "../../src/youtube/youtube-refresh-token.js";

const keyV1 = Buffer.alloc(32, 17).toString("base64url");
const keyV2 = Buffer.alloc(32, 29).toString("base64url");
const token = "synthetic-refresh-token-for-s11-002";

test("encrypts and decrypts a refresh token without exposing plaintext", () => {
  const cipher = new YoutubeRefreshTokenCipher({
    activeKeyVersion: "v1",
    keys: { v1: keyV1 },
  });
  const encrypted = cipher.encrypt(token);

  assert.equal(encrypted.schemaVersion, YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1);
  assert.equal(encrypted.keyVersion, "v1");
  assert.notEqual(encrypted.ciphertext, token);
  assert.equal(Buffer.from(encrypted.iv, "base64url").length, 12);
  assert.equal(Buffer.from(encrypted.authTag, "base64url").length, 16);
  assert.equal(cipher.decrypt(encrypted), token);
});

test("rotates an old envelope to the active key without losing the token", () => {
  const oldCipher = new YoutubeRefreshTokenCipher({
    activeKeyVersion: "v1",
    keys: { v1: keyV1 },
  });
  const oldEnvelope = oldCipher.encrypt(token);

  const rotatingCipher = new YoutubeRefreshTokenCipher({
    activeKeyVersion: "v2",
    keys: { v1: keyV1, v2: keyV2 },
  });
  const rotated = rotatingCipher.rotate(oldEnvelope);

  assert.equal(rotated.keyVersion, "v2");
  assert.notEqual(rotated.ciphertext, oldEnvelope.ciphertext);
  assert.equal(rotatingCipher.decrypt(rotated), token);
});

test("fails closed when an envelope references an unavailable key", () => {
  const oldCipher = new YoutubeRefreshTokenCipher({
    activeKeyVersion: "v1",
    keys: { v1: keyV1 },
  });
  const envelope = oldCipher.encrypt(token);
  const current = new YoutubeRefreshTokenCipher({
    activeKeyVersion: "v2",
    keys: { v2: keyV2 },
  });

  assert.throws(
    () => current.decrypt(envelope),
    (error: unknown) =>
      error instanceof YoutubeRefreshTokenCryptoError &&
      error.code === "YOUTUBE_REFRESH_TOKEN_KEY_UNAVAILABLE",
  );
});

test("rejects invalid keyrings, tokens and tampered envelopes", () => {
  assert.throws(
    () => new YoutubeRefreshTokenCipher({
      activeKeyVersion: "v2",
      keys: { v1: keyV1 },
    }),
    /configuration is invalid/,
  );

  const cipher = new YoutubeRefreshTokenCipher({
    activeKeyVersion: "v1",
    keys: { v1: keyV1 },
  });
  assert.throws(() => cipher.encrypt("  "), /refresh token is invalid/);

  const encrypted = cipher.encrypt(token);
  assert.throws(
    () => cipher.decrypt({
      ...encrypted,
      authTag: Buffer.alloc(16, 3).toString("base64url"),
    }),
    /envelope is invalid/,
  );
});
