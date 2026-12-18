import assert from "node:assert/strict";
import test from "node:test";

import {
  YOUTUBE_RESUMABLE_SESSION_URI_ENVELOPE_V1,
  YoutubeResumableSessionUriCipher,
  YoutubeResumableSessionUriCryptoError,
} from "../../src/youtube/youtube-resumable-session-uri.js";
import { YoutubeAccessTokenCipher } from "../../src/youtube/youtube-access-token.js";
import { YoutubeRefreshTokenCipher } from "../../src/youtube/youtube-refresh-token.js";

const keyV1 = Buffer.alloc(32, 53).toString("base64url");
const keyV2 = Buffer.alloc(32, 71).toString("base64url");
const uri = "https://upload.youtube.com/resumable/session/synthetic-id?upload_id=secret";

test("encrypts session URIs with fresh AES-GCM envelopes", () => {
  const cipher = new YoutubeResumableSessionUriCipher({
    activeKeyVersion: "v1",
    keys: { v1: keyV1 },
  });

  const first = cipher.encrypt(uri);
  const second = cipher.encrypt(uri);

  assert.equal(first.schemaVersion, YOUTUBE_RESUMABLE_SESSION_URI_ENVELOPE_V1);
  assert.equal(first.keyVersion, "v1");
  assert.notEqual(first.ciphertext, uri);
  assert.equal(Buffer.from(first.iv, "base64url").length, 12);
  assert.equal(Buffer.from(first.authTag, "base64url").length, 16);
  assert.notEqual(first.iv, second.iv);
  assert.equal(cipher.decrypt(first), uri);
  assert.equal(cipher.decrypt(second), uri);
});

test("rotates session URI envelopes to the active key", () => {
  const oldCipher = new YoutubeResumableSessionUriCipher({
    activeKeyVersion: "v1",
    keys: { v1: keyV1 },
  });
  const current = new YoutubeResumableSessionUriCipher({
    activeKeyVersion: "v2",
    keys: { v1: keyV1, v2: keyV2 },
  });

  const rotated = current.rotate(oldCipher.encrypt(uri));

  assert.equal(rotated.keyVersion, "v2");
  assert.equal(current.decrypt(rotated), uri);
});

test("fails closed for invalid URI, unavailable key, and tampering", () => {
  const oldCipher = new YoutubeResumableSessionUriCipher({
    activeKeyVersion: "v1",
    keys: { v1: keyV1 },
  });
  const envelope = oldCipher.encrypt(uri);
  const current = new YoutubeResumableSessionUriCipher({
    activeKeyVersion: "v2",
    keys: { v2: keyV2 },
  });

  assert.throws(
    () => current.decrypt(envelope),
    (error: unknown) =>
      error instanceof YoutubeResumableSessionUriCryptoError &&
      error.code === "YOUTUBE_RESUMABLE_SESSION_URI_KEY_UNAVAILABLE",
  );
  assert.throws(() => oldCipher.encrypt("http://upload.youtube.com/session"), /session URI is invalid/u);
  assert.throws(() => oldCipher.encrypt("https://user:pass@upload.youtube.com/session"), /session URI is invalid/u);
  assert.throws(
    () => oldCipher.decrypt({
      ...envelope,
      authTag: Buffer.alloc(16, 9).toString("base64url"),
    }),
    /envelope is invalid/u,
  );
});

test("domain-separates access, refresh, and session URI envelopes", () => {
  const config = { activeKeyVersion: "v1", keys: { v1: keyV1 } } as const;
  const sessionCipher = new YoutubeResumableSessionUriCipher(config);
  const accessCipher = new YoutubeAccessTokenCipher(config);
  const refreshCipher = new YoutubeRefreshTokenCipher(config);
  const session = sessionCipher.encrypt(uri);
  const access = accessCipher.encrypt("synthetic-access-token");
  const refresh = refreshCipher.encrypt("synthetic-refresh-token");

  assert.throws(
    () => sessionCipher.decrypt({
      ...access,
      schemaVersion: YOUTUBE_RESUMABLE_SESSION_URI_ENVELOPE_V1,
    }),
    /envelope is invalid/u,
  );
  assert.throws(
    () => sessionCipher.decrypt({
      ...refresh,
      schemaVersion: YOUTUBE_RESUMABLE_SESSION_URI_ENVELOPE_V1,
    }),
    /envelope is invalid/u,
  );
  assert.throws(
    () => accessCipher.decrypt({
      ...session,
      schemaVersion: "youtube-access-token-envelope.v1",
    }),
    /envelope is invalid/u,
  );
});
