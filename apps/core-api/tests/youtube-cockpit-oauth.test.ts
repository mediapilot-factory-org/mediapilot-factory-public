import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { runInNewContext } from "node:vm";

import {
  YOUTUBE_DATA_SCOPES,
  createAiTechChannelDraftInput,
  type YoutubeChannelProvisioningBinding,
  YoutubeAccessTokenCipher,
  YoutubeRefreshTokenCipher,
} from "@mediapilot/application";

import Fastify from "fastify";
import { registerYoutubeOAuthRoutes } from "../src/modules/youtube/youtube-oauth.routes.js";
import { ApiAccess, ApiAccessError } from "../src/security/api-access.js";
import { YOUTUBE_OAUTH_REDIRECT_URI_V1 } from "../src/youtube-oauth-config.js";
import { FakeApiActorRepository } from "./fake-api-actor.js";

import { YoutubeConnectionCompletion } from "../src/modules/youtube/youtube-connection.js";
import { YoutubeOAuthStateCodec } from "../src/modules/youtube/youtube-oauth.js";
import { YoutubeCockpitReturn } from "../src/modules/youtube/youtube-cockpit-return.js";

const scope = {
  workspaceId: "76000000-0000-4000-8000-000000000001",
  actorId: "76000000-0000-4000-8000-000000000002",
  channelProfileId: "76000000-0000-4000-8000-000000000003",
};
const owned = "UC1111111111111111111111";
const other = "UC2222222222222222222222";
const setup: YoutubeChannelProvisioningBinding = { profileVersion: 3, proposedHandle: "@fixture-channel", expectedYoutubeChannelId: null };
const now = new Date("2026-12-02T10:00:00.000Z");
const keyRing = { activeKeyVersion: "fixture", keys: { fixture: Buffer.alloc(32, 7).toString("base64url") } };

test("cockpit OAuth state binds the public handle, saved revision and exact workspace without exporting PKCE", () => {
  const codec = new YoutubeOAuthStateCodec("opaque-fixture-state", () => now);
  const nonce = createHash("sha256").update("fixture nonce").digest("base64url");
  const encoded = codec.issue({ ...scope, cockpit: setup }, nonce, YOUTUBE_DATA_SCOPES);
  const state = codec.verify(encoded);
  assert.deepEqual(state.cockpit, setup);
  assert.equal(state.workspaceId, scope.workspaceId);
  assert.ok(state.codeVerifier);
  assert.doesNotMatch(JSON.stringify(state), /codeVerifier/);
  const legacy = codec.verify(codec.issue(scope, nonce, YOUTUBE_DATA_SCOPES));
  assert.equal(legacy.cockpit, undefined);
});

test("multi-profile connection persists only when the owner's OAuth channel matches the saved public handle", async () => {
  let resolved = other;
  const stored: unknown[] = [];
  const completion = new YoutubeConnectionCompletion({
    exchanger: {
      async exchange(_code, _verifier, scopes) {
        assert.deepEqual(scopes, YOUTUBE_DATA_SCOPES);
        return {
          accessToken: "fixture-access", refreshToken: "fixture-refresh",
          expiresAt: new Date("2026-12-02T11:00:00.000Z"), scopes: YOUTUBE_DATA_SCOPES,
        };
      },
    },
    verifier: {
      async verify(_token, target) {
        assert.deepEqual(target, { workspaceId: scope.workspaceId, channelProfileId: scope.channelProfileId });
        return owned;
      },
      async verifyByHandle(_token, handle) {
        assert.equal(handle, setup.proposedHandle);
        return resolved;
      },
    },
    accessTokenCipher: new YoutubeAccessTokenCipher(keyRing),
    refreshTokenCipher: new YoutubeRefreshTokenCipher(keyRing),
    repository: {
      async createVerified(input) {
        stored.push(input);
        return { connectionId: "connection", capabilityId: "capability" };
      },
    },
    now: () => now,
  });
  const context = { ...scope, cockpit: setup, codeVerifier: "fixture", scopes: YOUTUBE_DATA_SCOPES };
  await assert.rejects(completion.complete(context, "fixture-code"), { code: "YOUTUBE_CHANNEL_MISMATCH" });
  assert.equal(stored.length, 0);
  resolved = owned;
  await completion.complete(context, "fixture-code");
  assert.equal(stored.length, 1);
  assert.deepEqual((stored[0] as { cockpit: unknown }).cockpit, setup);
  assert.equal((stored[0] as { externalChannelId: string }).externalChannelId, owned);
  assert.doesNotMatch(JSON.stringify(stored), /fixture-access|fixture-refresh/);
});

test("browser authorization separates cockpit DATA grant from S11 Analytics and rejects a replaced draft", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const stateCodec = new YoutubeOAuthStateCodec("opaque-fixture-state", () => now);
  const completed: YoutubeChannelProvisioningBinding[] = [];
  let version = setup.profileVersion;
  registerYoutubeOAuthRoutes(app, {
    access: new ApiAccess(new FakeApiActorRepository()),
    stateCodec,
    config: {
      clientId: "synthetic-client-id.apps.googleusercontent.com",
      clientSecret: "opaque-fixture-state",
      redirectUri: YOUTUBE_OAUTH_REDIRECT_URI_V1,
      enableAnalytics: true,
    },
    legal: {
      notice: null,
      async accept(authority) { assert.deepEqual(authority.scopes, YOUTUBE_DATA_SCOPES); },
      async require(authority) { assert.deepEqual(authority.scopes, YOUTUBE_DATA_SCOPES); },
      async withdraw() { assert.fail("No withdrawal expected"); },
    },
    completion: {
      async complete(context, code) {
        assert.equal(code, "fixture-auth-code");
        assert.ok(context.cockpit);
        completed.push(context.cockpit);
      },
    },
    cockpit: {
      async authenticate(request, write) {
        if (!request.headers.cookie?.includes("cockpit-owner=fixture")) {
          throw new ApiAccessError("API_AUTHENTICATION_REQUIRED", "Cockpit OWNER required");
        }
        if (write && request.headers["x-csrf-token"] !== "fixture-csrf") {
          throw new ApiAccessError("API_AUTHORIZATION_DENIED", "CSRF required");
        }
        return scope;
      },
      repository: {
        async get(requested) {
          assert.deepEqual(requested, scope);
          return {
            ...createAiTechChannelDraftInput({ name: "Fixture channel", slug: "fixture-channel" }),
            ...scope, status: "DRAFT", version, proposedHandle: setup.proposedHandle,
          };
        },
      },
    },
  });
  const origin = new URL(YOUTUBE_OAUTH_REDIRECT_URI_V1).origin;
  const start = (requestOrigin = origin) => app.inject({
    method: "POST",
    url: "/api/v1/cockpit/channels/drafts/" + scope.channelProfileId + "/youtube/start",
    headers: { cookie: "cockpit-owner=fixture", "x-csrf-token": "fixture-csrf", origin:requestOrigin, "sec-fetch-site":"same-origin" },
    payload: { accepted: true, privacyVersion: "r6", termsVersion: "r3" },
  });
  const callbackPath = "/api/v1/connections/youtube/callback";
  const wrongOrigin = await start("https://mediapilotpro.com");
  assert.equal(wrongOrigin.statusCode, 409);
  assert.equal(wrongOrigin.headers["set-cookie"], undefined);
  const authCode = "fixture-auth-code";
  const strictOwner = "cockpit-owner=fixture";
  async function crossSiteReturn(afterStart: Awaited<ReturnType<typeof start>>) {
    assert.equal(afterStart.statusCode, 200);
    const auth = new URL(afterStart.json<{ authorizationUrl: string }>().authorizationUrl);
    const cookie = afterStart.headers["set-cookie"];
    assert.equal(typeof cookie, "string");
    assert.match(String(cookie), /HttpOnly; Secure; SameSite=Lax/u);
    assert.deepEqual(auth.searchParams.get("scope")?.split(" "), YOUTUBE_DATA_SCOPES);

    // From Google, only the Lax nonce accompanies the top-level GET.
    const nonce = String(cookie).split(";", 1)[0]!;
    const opaqueState = auth.searchParams.get("state")!;
    const query = new URLSearchParams({ state: opaqueState, code: authCode });
    const page = await app.inject({
      method: "GET", url: callbackPath + "?" + query,
      headers: { cookie: nonce, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
    });
    assert.equal(page.statusCode, 200);
    assert.match(String(page.headers["content-type"]), /^text\/html/u);
    assert.equal(page.headers["referrer-policy"], "no-referrer");
    assert.equal(page.headers["cache-control"], "no-store");
    assert.match(String(page.headers["content-security-policy"]), /script-src 'sha256-/u);
    assert.equal(page.headers.location, undefined);
    assert.equal(page.body.includes(authCode), false);
    assert.equal(page.body.includes(opaqueState), false);
    const claims = page.headers["set-cookie"];
    assert.ok(Array.isArray(claims) && claims.length >= 1);
    for (const claim of claims) {
      assert.match(claim, /Path=\/api\/v1\/connections\/youtube\/callback\/resume; HttpOnly; Secure; SameSite=Strict; Max-Age=120/u);
      assert.equal(claim.includes(authCode), false);
    }
    return { nonce, resume: claims.map((claim) => claim.split(";", 1)[0]).join("; "), html: page.body };
  }
  const continueInCore = (returned: { nonce: string; resume: string }, {
    owner = true, csrf = true, fetchSite = "same-origin", replay = false,
  } = {}) => app.inject({
    method: "POST",
    url: callbackPath + "/resume",
    headers: {
      origin, "sec-fetch-site": fetchSite,
      cookie: [owner ? strictOwner : "", replay ? "" : returned.nonce, replay ? "" : returned.resume].filter(Boolean).join("; "),
      ...(csrf ? { "x-csrf-token": "fixture-csrf" } : {}),
    },
    payload: {},
  });

  const stale = await crossSiteReturn(await start());
  assert.equal((await app.inject({ method: "HEAD", url: callbackPath })).statusCode, 404);
  version++;
  assert.equal((await continueInCore(stale)).statusCode, 400);
  assert.equal(completed.length, 0);
  const current = await crossSiteReturn(await start());
  assert.equal((await continueInCore(current, { owner: false })).statusCode, 401);
  assert.equal((await continueInCore(current, { csrf: false })).statusCode, 403);
  assert.equal((await continueInCore(current, { fetchSite: "cross-site" })).statusCode, 422);
  const unrelated = await start();
  assert.equal((await continueInCore({
    ...current, nonce: String(unrelated.headers["set-cookie"]).split(";", 1)[0]!,
  })).statusCode, 400);
  assert.equal(completed.length, 0);

  const pageScript = /<script>([\s\S]+)<\/script>/u.exec(current.html)?.[1];
  assert.ok(pageScript);
  let scrubbed = false;
  let continued = "";
  const status = { textContent: "" };
  await runInNewContext(pageScript, {
    URL,
    document: { getElementById: () => status },
    history: {
      replaceState(_state: unknown, _unused: string, path: string) {
        assert.equal(path, callbackPath);
        scrubbed = true;
      },
    },
    location: { origin, replace(url: string) { continued = url; } },
    async fetch(path: string, options: { credentials: string; method?: string; headers?: Record<string, string>; body?: string }) {
      assert.equal(scrubbed, true);
      assert.equal(options.credentials, "same-origin");
      if (path === "/cockpit/auth/session") {
        return { ok: true, json: async () => ({ csrfToken: "fixture-csrf" }) };
      }
      assert.equal(path, callbackPath + "/resume");
      assert.equal(options.method, "POST");
      assert.equal(options.headers?.["x-csrf-token"], "fixture-csrf");
      assert.equal(options.body, "{}");
      const resumed = await continueInCore(current);
      assert.equal(resumed.statusCode, 200);
      const cleared = resumed.headers["set-cookie"];
      assert.ok(Array.isArray(cleared) && cleared.length >= 2 && cleared.every((cookie) => /Max-Age=0/u.test(cookie)));
      return { ok: true, json: async () => resumed.json() };
    },
  });
  assert.equal(status.textContent, "");
  assert.equal(continued, origin + "/cockpit?vue=channels&brouillon=" + scope.channelProfileId);
  assert.equal(completed[0]?.profileVersion, version);
  // Applying the deletion response in the browser fences a refresh or retry of the local POST.
  assert.equal((await continueInCore(current, { replay: true })).statusCode, 400);
  assert.equal(completed.length, 1);
});

test("the sealed browser handoff bounds a long code, rejects a swapped state, and expires locally", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  let clock = now.getTime();
  const handoff = new YoutubeCockpitReturn("test-fixture-key", () => clock);
  const authorizationCode = "a".repeat(4096);
  app.get("/fixture", (_request, reply) => handoff.stage(reply, "opaque-state", authorizationCode));
  const result = await app.inject("/fixture");
  const headers = result.headers["set-cookie"];
  assert.ok(Array.isArray(headers) && headers.length === 3);
  assert.ok(headers.every((value) => value.length < 4096 && !value.includes(authorizationCode)));
  const cookies = headers.map((value) => value.split(";", 1)[0]).join("; ");
  assert.deepEqual(handoff.read(cookies), { state: "opaque-state", code: authorizationCode });
  assert.throws(() => handoff.read(cookies.replace("opaque-state", "different-state")), { code: "YOUTUBE_OAUTH_STATE_INVALID" });
  clock += 120_000;
  assert.throws(() => handoff.read(cookies), { code: "YOUTUBE_OAUTH_STATE_EXPIRED" });
});
