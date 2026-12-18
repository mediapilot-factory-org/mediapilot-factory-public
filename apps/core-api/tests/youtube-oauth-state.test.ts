import assert from "node:assert/strict";
import { createCipheriv, createHash, hkdfSync } from "node:crypto";
import test from "node:test";

import {
  YoutubeOAuthError,
  YoutubeOAuthStateCodec,
  type YoutubeOAuthContext,
} from "../src/modules/youtube/youtube-oauth.js";

const clientSecret = "synthetic-state-secret-for-tests";
const nowMilliseconds = Date.parse("2026-09-30T12:00:00.000Z");
const context: YoutubeOAuthContext = {
  actorId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  channelProfileId: "33333333-3333-4333-8333-333333333333",
};
const scopes = ["https://www.googleapis.com/auth/youtube.readonly", "https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.force-ssl"];
const syntheticVerifier = Buffer.alloc(32, 17).toString("base64url");
const browserNonceHash = createHash("sha256")
  .update("synthetic-browser-nonce", "utf8")
  .digest("base64url");

function expectCode(action: () => unknown, code: string): void {
  assert.throws(action, (error: unknown) => error instanceof YoutubeOAuthError && error.code === code);
}

function forgeAuthenticatedState(payload: unknown, version = "v2"): string {
  const key = Buffer.from(hkdfSync(
    "sha256",
    Buffer.from(clientSecret, "utf8"),
    Buffer.from("mediapilot.youtube.oauth.state.salt." + version, "utf8"),
    Buffer.from("mediapilot.youtube.oauth.state." + version, "utf8"),
    32,
  ));
  const iv = Buffer.alloc(12, 7);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(version, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return [version, iv.toString("base64url"), ciphertext.toString("base64url"), cipher.getAuthTag().toString("base64url")].join(".");
}

function validPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...context,
    browserNonceHash,
    codeVerifier: syntheticVerifier,
    scopes,
    issuedAt: nowMilliseconds,
    expiresAt: nowMilliseconds + 600_000,
    ...overrides,
  };
}

test("round-trips only the authorized context in a unique v2 state", () => {
  const codec = new YoutubeOAuthStateCodec(clientSecret, () => new Date(nowMilliseconds));
  const first = codec.issue(context, browserNonceHash, scopes);
  const second = codec.issue(context, browserNonceHash, scopes);
  const expected = { ...context, browserNonceHash, scopes, authorizationStartedAt:new Date(nowMilliseconds) };

  assert.notEqual(first, second);
  assert.deepEqual(codec.verify(first), expected);
  assert.deepEqual(codec.verify(second), expected);
  for (const state of [first, second]) {
    const [version, iv, ciphertext, tag] = state.split(".");
    assert.equal(version, "v2");
    assert.equal(Buffer.from(iv!, "base64url").length, 12);
    assert.ok(Buffer.from(ciphertext!, "base64url").length > 0);
    assert.equal(Buffer.from(tag!, "base64url").length, 16);
    assert.equal(state.split("=").length, 1);
  }
});

test("rejects invalid context and malformed or tampered envelopes", () => {
  const codec = new YoutubeOAuthStateCodec(clientSecret, () => new Date(nowMilliseconds));
  for (const field of ["actorId", "workspaceId", "channelProfileId"] as const) {
    expectCode(() => codec.issue({ ...context, [field]: "not-a-uuid" }, browserNonceHash, scopes), "YOUTUBE_OAUTH_REQUEST_INVALID");
    expectCode(() => codec.issue({ ...context, [field]: "11111111-1111-0111-8111-111111111111" }, browserNonceHash, scopes), "YOUTUBE_OAUTH_REQUEST_INVALID");
  }
  for (const invalidHash of ["", "not-base64url!", "a".repeat(42), "a".repeat(44)]) {
    expectCode(() => codec.issue(context, invalidHash, scopes), "YOUTUBE_OAUTH_REQUEST_INVALID");
  }

  const valid = codec.issue(context, browserNonceHash, scopes);
  const parts = valid.split(".");
  for (const state of [
    "",
    "v2.a.b.c",
    "v2.only.two",
    `${valid}.extra`,
    `v2.${"a".repeat(17)}.${parts[2]}.${parts[3]}`,
    `v2.${parts[1]}.${parts[2]}.${"a".repeat(21)}`,
    `v2.${parts[1]}=.${parts[2]}.${parts[3]}`,
    "x".repeat(4097),
  ]) expectCode(() => codec.verify(state), "YOUTUBE_OAUTH_STATE_INVALID");

  const tamperedCiphertext = [...parts];
  tamperedCiphertext[2] = `${parts[2]!.slice(0, -1)}${parts[2]!.endsWith("A") ? "B" : "A"}`;
  expectCode(() => codec.verify(tamperedCiphertext.join(".")), "YOUTUBE_OAUTH_STATE_INVALID");
  const tamperedTag = [...parts];
  tamperedTag[3] = `${parts[3]!.slice(0, -1)}${parts[3]!.endsWith("A") ? "B" : "A"}`;
  expectCode(() => codec.verify(tamperedTag.join(".")), "YOUTUBE_OAUTH_STATE_INVALID");
});

test("fails closed for future expired or structurally invalid authenticated payloads", () => {
  const codec = new YoutubeOAuthStateCodec(clientSecret, () => new Date(nowMilliseconds));

  expectCode(() => codec.verify(forgeAuthenticatedState(validPayload({ issuedAt: nowMilliseconds + 1, expiresAt: nowMilliseconds + 600_001 }))), "YOUTUBE_OAUTH_STATE_INVALID");
  expectCode(() => codec.verify(forgeAuthenticatedState(validPayload({ issuedAt: nowMilliseconds - 600_000, expiresAt: nowMilliseconds }))), "YOUTUBE_OAUTH_STATE_EXPIRED");
  expectCode(() => new YoutubeOAuthStateCodec(clientSecret, () => new Date(nowMilliseconds + 600_001)).verify(forgeAuthenticatedState(validPayload())), "YOUTUBE_OAUTH_STATE_EXPIRED");

  const invalidPayloads: unknown[] = [
    null,
    [],
    { ...validPayload(), extra: true },
    Object.fromEntries(Object.entries(validPayload()).filter(([key]) => key !== "actorId")),
    validPayload({ actorId: "invalid" }),
    validPayload({ workspaceId: "invalid" }),
    validPayload({ channelProfileId: "invalid" }),
    ...[undefined, null, "", "a".repeat(42), "a".repeat(43), syntheticVerifier + "="].map(codeVerifier => validPayload({ codeVerifier })),
    ...[undefined, null, [], [scopes[0]], scopes.slice(0, 2), [scopes[0], "https://www.googleapis.com/auth/yt-analytics.readonly"], [...scopes, scopes[0]], [...scopes, "unknown"], "invalid"].map(scopes => validPayload({ scopes })),
    validPayload({ browserNonceHash: "invalid!" }),
    validPayload({ browserNonceHash: "a".repeat(42) }),
    Object.fromEntries(Object.entries(validPayload()).filter(([key]) => key !== "browserNonceHash")),
    validPayload({ issuedAt: 1.5 }),
    validPayload({ expiresAt: nowMilliseconds + 599_999 }),
    validPayload({ expiresAt: nowMilliseconds }),
  ];
  for (const payload of invalidPayloads) {
    expectCode(() => codec.verify(forgeAuthenticatedState(payload)), "YOUTUBE_OAUTH_STATE_INVALID");
  }
});

test("v2 verifier uses 32 random bytes per transaction and is hidden by ordinary serialization", () => {
  const requested: number[] = [];
  const injected = new YoutubeOAuthStateCodec(clientSecret, () => new Date(nowMilliseconds), size => {
    requested.push(size); return Buffer.alloc(size, 17);
  });
  const deterministic = injected.verify(injected.issue(context, browserNonceHash, scopes));
  assert.deepEqual(requested, [12, 32]);
  assert.equal(deterministic.codeVerifier === syntheticVerifier, true);
  const codec = new YoutubeOAuthStateCodec(clientSecret);
  const verifiers = new Set<string>();
  for (let index = 0; index < 256; index++) {
    const state = codec.issue(context, browserNonceHash, scopes);
    const transaction = codec.verify(state);
    const verifier = transaction.codeVerifier;
    assert.equal(/^[A-Za-z0-9_-]{43}$/u.test(verifier), true);
    assert.equal(Buffer.from(verifier, "base64url").length, 32);
    assert.equal(Buffer.from(verifier, "base64url").toString("base64url") === verifier, true);
    assert.equal(state.includes(verifier), false);
    assert.equal(JSON.stringify(transaction).includes(verifier), false);
    assert.equal(Object.isFrozen(transaction.scopes), true);
    assert.equal(Object.isFrozen(transaction), true);
    verifiers.add(verifier);
  }
  assert.equal(verifiers.size, 256);
});

test("old authenticated v1 states and missing verifier cannot fall back to non-PKCE", () => {
  const codec = new YoutubeOAuthStateCodec(clientSecret, () => new Date(nowMilliseconds));
  const old = { ...context, browserNonceHash, issuedAt: nowMilliseconds, expiresAt: nowMilliseconds + 600_000 };
  expectCode(() => codec.verify(forgeAuthenticatedState(old, "v1")), "YOUTUBE_OAUTH_STATE_INVALID");
  expectCode(() => codec.verify(forgeAuthenticatedState(old)), "YOUTUBE_OAUTH_STATE_INVALID");
  expectCode(() => codec.issue(context, browserNonceHash, []), "YOUTUBE_OAUTH_REQUEST_INVALID");
  for (const size of [12, 32]) {
    const broken = new YoutubeOAuthStateCodec(clientSecret, () => new Date(nowMilliseconds),
      requested => Buffer.alloc(requested === size ? requested - 1 : requested));
    expectCode(() => broken.issue(context, browserNonceHash, scopes), "YOUTUBE_OAUTH_REQUEST_INVALID");
  }
});

test("encrypted state retains the exact three or four scopes and ignores subsequent caller mutation", () => {
  const codec = new YoutubeOAuthStateCodec(clientSecret);
  for (const grant of [scopes, [...scopes, "https://www.googleapis.com/auth/yt-analytics.readonly"]]) {
    const mutable = [...grant];
    const state = codec.issue(context, browserNonceHash, mutable);
    mutable.length = 0;
    assert.deepEqual(codec.verify(state).scopes, grant);
  }
});
