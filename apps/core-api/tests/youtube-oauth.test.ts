import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { OutgoingHttpHeaders } from "node:http";
import { Writable } from "node:stream";
import test from "node:test";
import { runInNewContext } from "node:vm";

import {
  YoutubeAccessTokenCipher,
  YoutubeRefreshTokenCipher,
  type ApiActorRepository,
  type GoogleLegalGate,
  type WorkspaceRole,
} from "@mediapilot/application";
import Fastify from "fastify";

import { buildApp } from "../src/app.js";
import { registerYoutubeOAuthRoutes } from "../src/modules/youtube/youtube-oauth.routes.js";
import {
  GoogleYoutubeOAuthCodeExchanger,
  YoutubeOAuthError,
  YoutubeOAuthStateCodec,
} from "../src/modules/youtube/youtube-oauth.js";
import {
  EXPECTED_YOUTUBE_CHANNEL_ID_V1,
  YoutubeConnectionCompletion,
  YoutubeConnectionError,
} from "../src/modules/youtube/youtube-connection.js";
import { YoutubeChannelVerificationError } from "../src/modules/youtube/youtube-channel-verifier.js";
import { ApiAccess } from "../src/security/api-access.js";
import {
  YOUTUBE_OAUTH_REDIRECT_URI_V1,
  YOUTUBE_READONLY_SCOPE_V1,
  YOUTUBE_UPLOAD_SCOPE_V1,
  YOUTUBE_METADATA_SCOPE_V1,
  type YoutubeOAuthConfig,
  requestedYoutubeOAuthScopes,
} from "../src/youtube-oauth-config.js";
import { testAuthorization, testBearerToken } from "./fake-api-actor.js";

const actorId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const channelProfileId = "33333333-3333-4333-8333-333333333333";
const legal: GoogleLegalGate = { notice:null, async accept(){}, async require(){}, async withdraw(){} };
const config: YoutubeOAuthConfig = {
  clientId: "synthetic-client-id.apps.googleusercontent.com",
  clientSecret: "synthetic-client-secret-for-routes",
  redirectUri: YOUTUBE_OAUTH_REDIRECT_URI_V1,
};
const correlationCookieName = "__Secure-mediapilot_youtube_oauth";
const correlationCookiePath = "/api/v1/connections/youtube/callback";

function nonceHash(nonce: string): string {
  return createHash("sha256").update(nonce, "utf8").digest("base64url");
}

function cookieHeader(response: { headers: OutgoingHttpHeaders }): string {
  const header = response.headers["set-cookie"];
  if (typeof header !== "string") assert.fail("Expected one Set-Cookie header.");
  return header;
}

function cookiePair(setCookie: string): string {
  return setCookie.split(";", 1)[0]!;
}

function cookieValue(pair: string): string {
  const prefix = `${correlationCookieName}=`;
  assert.equal(pair.startsWith(prefix), true);
  return pair.slice(prefix.length);
}

function issuedState(codec: YoutubeOAuthStateCodec, nonce: string): string {
  return codec.issue({ actorId, workspaceId, channelProfileId }, nonceHash(nonce), requestedYoutubeOAuthScopes(config));
}

class CountingActorRepository implements ApiActorRepository {
  public authenticationCalls = 0;
  public workspaceRoleCalls = 0;
  public channelRoleCalls = 0;
  public constructor(
    private readonly role: WorkspaceRole | null = "OWNER",
    private readonly acceptedChannelProfileId = channelProfileId,
  ) {}
  public async authenticateTokenHash() {
    this.authenticationCalls += 1;
    return { credentialId: "99999999-9999-4999-8999-999999999999", userId: actorId };
  }
  public async findWorkspaceRole() {
    this.workspaceRoleCalls += 1;
    return this.role;
  }
  public async findChannelRole(input: { channelProfileId: string }) {
    this.channelRoleCalls += 1;
    return input.channelProfileId === this.acceptedChannelProfileId ? this.role : null;
  }
}

function appOptions(repository: ApiActorRepository, overrides: Record<string, unknown> = {}) {
  return {
    logger: false,
    apiActorRepository: repository,
    youtubeOAuth: {
      config,
      legal,
      completion: { async complete() {} },
      ...overrides,
    },
  };
}


test("browser connection page is CSP-protected and never embeds a credential", async () => {
  const app = buildApp(appOptions(new CountingActorRepository()));
  const response = await app.inject({ method: "GET", url: "/api/v1/connections/youtube/connect" });
  assert.equal(response.statusCode, 200);
  assert.match(String(response.headers["content-type"]), /^text\/html/u);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.headers["referrer-policy"], "no-referrer");
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  const csp = String(response.headers["content-security-policy"]);
  for (const rule of ["default-src 'none'", "frame-ancestors 'none'", "form-action 'none'", "connect-src 'self'"]) {
    assert.ok(csp.includes(rule));
  }
  const script = /<script>([\s\S]*?)<\/script>/u.exec(response.body)?.[1];
  const style = /<style>([\s\S]*?)<\/style>/u.exec(response.body)?.[1];
  assert.ok(script);
  assert.ok(style);
  const scriptHash = createHash("sha256").update(script).digest("base64");
  const styleHash = createHash("sha256").update(style).digest("base64");
  assert.ok(csp.includes("script-src 'sha256-" + scriptHash + "'"));
  assert.ok(csp.includes("style-src 'sha256-" + styleHash + "'"));
  assert.match(response.body, /id="credential" type="password"/u);
  assert.match(script, /window\.location\.assign\(destination\.href\)/u);
  assert.doesNotMatch(response.body, new RegExp(testBearerToken, "u"));
  await app.close();
});


test("browser form opens only Google, submits credentials same-origin, and clears the password field", async () => {
  const app = buildApp(appOptions(new CountingActorRepository()));
  const page = await app.inject({ method: "GET", url: "/api/v1/connections/youtube/connect" });
  const script = /<script>([\s\S]*?)<\/script>/u.exec(page.body)?.[1];
  assert.ok(script);

  for (const [authorizationUrl, expectedRedirect] of [
    ["https://accounts.google.com/o/oauth2/v2/auth?state=synthetic-state", true],
    ["https://attacker.example/o/oauth2/v2/auth?state=synthetic-state", false],
  ] as const) {
    let onSubmit: ((event: { preventDefault(): void }) => Promise<void>) | undefined;
    let navigated: string | undefined;
    let observedBody: Record<string, unknown> | undefined;
    let observedOptions: Record<string, unknown> | undefined;
    const fields = {
      "youtube-connect": {
        addEventListener(type: string, callback: (event: { preventDefault(): void }) => Promise<void>) {
          assert.equal(type, "submit");
          onSubmit = callback;
        },
      },
      credential: { value: testBearerToken },
      status: { textContent: "" },
      submit: { disabled: false },
      workspaceId: { value: "" },
      channelProfileId: { value: "" },
    };
    runInNewContext(script, {
      document: { getElementById(id: string) { return fields[id as keyof typeof fields]; } },
      location: { search: `?workspaceId=${workspaceId}&channelProfileId=${channelProfileId}` },
      URL, URLSearchParams,
      window: { location: { assign(url: string) { navigated = url; } } },
      fetch: async (url: string, options: Record<string, unknown>) => {
        assert.equal(url, "/api/v1/connections/youtube/start-browser");
        observedOptions = options;
        observedBody = JSON.parse(String(options.body)) as Record<string, unknown>;
        return { ok: true, async json() { return { authorizationUrl }; } };
      },
    });
    assert.ok(onSubmit);
    assert.equal(fields.workspaceId.value, workspaceId);
    assert.equal(fields.channelProfileId.value, channelProfileId);
    let defaultPrevented = false;
    await onSubmit({ preventDefault() { defaultPrevented = true; } });
    assert.equal(defaultPrevented, true);
    assert.deepEqual(JSON.parse(JSON.stringify(observedBody)), { workspaceId, channelProfileId, bearer: testBearerToken });
    assert.equal(observedOptions?.method, "POST");
    assert.equal(observedOptions?.credentials, "same-origin");
    assert.equal(observedOptions?.redirect, "error");
    assert.equal(observedOptions?.cache, "no-store");
    assert.equal(fields.credential.value, "");
    assert.equal(navigated, expectedRedirect ? authorizationUrl : undefined);
    assert.equal(fields.submit.disabled, expectedRedirect);
    if (!expectedRedirect) assert.match(fields.status.textContent, /Connexion non démarrée/u);
  }
  await app.close();
});

test("browser start issues Google URL and same-browser HttpOnly cookie only for OWNER", async () => {
  const repository = new CountingActorRepository();
  const stateIssuedAt=new Date("2099-01-01T00:00:00Z");
  const codec = new YoutubeOAuthStateCodec(config.clientSecret,()=>stateIssuedAt);
  const app = buildApp(appOptions(repository, { stateCodec: codec }));
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/connections/youtube/start-browser",
    headers: { origin: "https://api.example.invalid", "sec-fetch-site": "same-origin" },
    payload: { workspaceId, channelProfileId, bearer: testBearerToken },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.headers["referrer-policy"], "no-referrer");
  const setCookie = cookieHeader(response);
  assert.match(setCookie, /; HttpOnly; Secure; SameSite=Lax; Max-Age=600/u);
  const nonce = cookieValue(cookiePair(setCookie));
  const destination = new URL(response.json().authorizationUrl);
  assert.equal(destination.origin + destination.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  const transaction = codec.verify(destination.searchParams.get("state")!);
  assert.equal(destination.searchParams.get("code_challenge_method"), "S256");
  assert.equal(destination.searchParams.get("code_challenge") === createHash("sha256").update(transaction.codeVerifier, "ascii").digest("base64url"), true);
  assert.equal((response.body + JSON.stringify(response.headers)).includes(transaction.codeVerifier), false);
  assert.deepEqual(codec.verify(destination.searchParams.get("state")!), {
    actorId, workspaceId, channelProfileId, browserNonceHash: nonceHash(nonce),authorizationStartedAt:stateIssuedAt,
    scopes: requestedYoutubeOAuthScopes(config),
  });
  assert.equal(repository.authenticationCalls, 1);
  assert.equal(repository.channelRoleCalls, 1);
  assert.doesNotMatch(response.body + JSON.stringify(response.headers), new RegExp(testBearerToken, "u"));
  await app.close();
});

test("browser start blocks cross-origin, extra fields, malformed credentials, and non-OWNER without OAuth effects", async () => {
  const payload = { workspaceId, channelProfileId, bearer: testBearerToken };
  const goodOrigin = { origin: "https://api.example.invalid" };
  const cases = [
    { headers: {}, payload, status: 422 },
    { headers: { origin: "https://attacker.example" }, payload, status: 422 },
    { headers: { ...goodOrigin, "sec-fetch-site": "cross-site" }, payload, status: 422 },
    { headers: goodOrigin, payload: { ...payload, unknown: "data" }, status: 422 },
    { headers: goodOrigin, payload: { ...payload, bearer: "short" }, status: 422 },
    { headers: goodOrigin, payload: { ...payload, bearer: testBearerToken + " " }, status: 422 },
    { headers: goodOrigin, payload: { ...payload, channelProfileId: "invalid" }, status: 422 },
    { headers: goodOrigin, payload, status: 403, role: "VIEWER" },
  ] as const;
  for (const entry of cases) {
    let issuanceCalls = 0;
    const role = "role" in entry ? entry.role : "OWNER";
    const repository = new CountingActorRepository(role);
    const app = buildApp(appOptions(repository, {
      stateCodec: { issue() { issuanceCalls += 1; return "state"; }, verify() { throw Error("unused"); } },
    }));
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/connections/youtube/start-browser",
      headers: entry.headers,
      payload: entry.payload,
    });
    assert.equal(response.statusCode, entry.status);
    assert.equal(issuanceCalls, 0);
    assert.equal(response.headers["set-cookie"], undefined);
    assert.doesNotMatch(response.body, new RegExp(testBearerToken, "u"));
    await app.close();
  }
});

test("browser start suppresses Fastify logs containing the supplied credential", async () => {
  let logs = "";
  const stream = new Writable({ write(chunk, _encoding, callback) { logs += chunk.toString(); callback(); } });
  const app = Fastify({ logger: { stream } });
  registerYoutubeOAuthRoutes(app, {
    access: new ApiAccess(new CountingActorRepository()),
    config,
    legal,
    stateCodec: new YoutubeOAuthStateCodec(config.clientSecret),
    completion: { async complete() {} },
  });
  const secret = "browser-credential-sentinel-" + testBearerToken;
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/connections/youtube/start-browser",
    headers: { origin: "https://api.example.invalid" },
    payload: { workspaceId, channelProfileId, bearer: secret },
  });
  await app.close();
  assert.equal(response.statusCode, 200);
  assert.doesNotMatch(logs + response.body + JSON.stringify(response.headers), /browser-credential-sentinel/u);
});

test("redirects an authorized OWNER with exact Google parameters and bound state", async () => {
  const repository = new CountingActorRepository();
  const stateIssuedAt=new Date("2099-01-01T00:00:00Z");
  const codec = new YoutubeOAuthStateCodec(config.clientSecret,()=>stateIssuedAt);
  const app = buildApp(appOptions(repository, { stateCodec: codec }));
  const response = await app.inject({
    method: "GET",
    url: `/api/v1/connections/youtube/start?workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`,
    headers: { authorization: testAuthorization },
  });

  assert.equal(response.statusCode, 302);
  assert.equal(response.headers["cache-control"], "no-store");
  const setCookie = cookieHeader(response);
  assert.match(setCookie, new RegExp(`^${correlationCookieName}=[A-Za-z0-9_-]{43};`));
  assert.match(setCookie, new RegExp(`Path=${correlationCookiePath}(?:;|$)`));
  assert.match(setCookie, /; HttpOnly(?:;|$)/u);
  assert.match(setCookie, /; Secure(?:;|$)/u);
  assert.match(setCookie, /; SameSite=Lax(?:;|$)/u);
  assert.match(setCookie, /; Max-Age=600(?:;|$)/u);
  const nonce = cookieValue(cookiePair(setCookie));
  const secondStart = await app.inject({
    method: "GET",
    url: `/api/v1/connections/youtube/start?workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`,
    headers: { authorization: testAuthorization },
  });
  assert.notEqual(cookieValue(cookiePair(cookieHeader(secondStart))), nonce);
  const location = new URL(response.headers.location!);
  assert.equal(location.origin + location.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  const verifiedState=codec.verify(location.searchParams.get("state")!);
  assert.ok(verifiedState.authorizationStartedAt instanceof Date);
  assert.equal(location.searchParams.get("code_challenge_method"), "S256");
  assert.equal(location.searchParams.get("code_challenge") === createHash("sha256").update(verifiedState.codeVerifier, "ascii").digest("base64url"), true);
  assert.equal(location.href.includes(verifiedState.codeVerifier), false);
  assert.equal(setCookie.includes(verifiedState.codeVerifier), false);
  assert.deepEqual(verifiedState, {
    actorId,
    workspaceId,
    channelProfileId,
    browserNonceHash: nonceHash(nonce),
    authorizationStartedAt:stateIssuedAt,
    scopes: requestedYoutubeOAuthScopes(config),
  });
  assert.doesNotMatch(`${response.body}\n${response.headers.location}`, new RegExp(nonce));
  assert.equal(repository.authenticationCalls, 2);
  assert.equal(repository.workspaceRoleCalls, 0);
  assert.equal(repository.channelRoleCalls, 2);
  await app.close();
});

test("start rejects invalid authentication scope and exact-query violations without OAuth effects", async () => {
  const cases = [
    { repository: new CountingActorRepository("VIEWER"), authorization: testAuthorization, query: `workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`, status: 403 },
    { repository: new CountingActorRepository("OWNER", "44444444-4444-4444-8444-444444444444"), authorization: testAuthorization, query: `workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`, status: 403 },
    { repository: new CountingActorRepository(), authorization: undefined, query: `workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`, status: 401 },
    { repository: new CountingActorRepository(), authorization: "Bearer short", query: `workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`, status: 401 },
    { repository: new CountingActorRepository(), authorization: testAuthorization, query: `workspaceId=invalid&channelProfileId=${channelProfileId}`, status: 422 },
    { repository: new CountingActorRepository(), authorization: testAuthorization, query: `workspaceId=${workspaceId}&channelProfileId=${channelProfileId}&extra=x`, status: 422 },
    { repository: new CountingActorRepository(), authorization: testAuthorization, query: `workspaceId=${workspaceId}&workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`, status: 422 },
  ] as const;
  for (const entry of cases) {
    let issues = 0;
    const app = buildApp(appOptions(entry.repository, { stateCodec: { issue() { issues += 1; return "state"; }, verify() { throw new Error(); } } }));
    const response = await app.inject({ method: "GET", url: `/api/v1/connections/youtube/start?${entry.query}`, headers: entry.authorization ? { authorization: entry.authorization } : {} });
    assert.equal(response.statusCode, entry.status);
    assert.equal(issues, 0);
    await app.close();
  }
  assert.throws(() => buildApp({ logger: false, youtubeOAuth: { config } }), /ApiActorRepository/u);
});

test("callback in the initiating browser validates state, passes the code with the authenticated PKCE context, and consumes the cookie", async () => {
  const codec = new YoutubeOAuthStateCodec(config.clientSecret);
  let exchanged = "";
  const app = buildApp(appOptions(new CountingActorRepository(), {
    stateCodec: codec,
    completion: { async complete(_context: unknown, code: string) { exchanged = code; } },
  }));
  const start = await app.inject({
    method: "GET",
    url: `/api/v1/connections/youtube/start?workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`,
    headers: { authorization: testAuthorization },
  });
  const browserCookie = cookiePair(cookieHeader(start));
  const state = new URL(start.headers.location!).searchParams.get("state")!;
  const response = await app.inject({
    method: "GET",
    url: `/api/v1/connections/youtube/callback?state=${encodeURIComponent(state)}&code=synthetic-code`,
    headers: { cookie: browserCookie },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(
    cookieHeader(response),
    `${correlationCookieName}=; Path=${correlationCookiePath}; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
  );
  assert.deepEqual(response.json(), { status: "YOUTUBE_OAUTH_CHANNEL_VERIFIED" });
  assert.equal(exchanged, "synthetic-code");
  assert.doesNotMatch(response.body, /synthetic-code|synthetic-client-secret/u);
  await app.close();
});

test("callback accepts Google's optional issuer and scope without changing the code or context", async () => {
  const codec = new YoutubeOAuthStateCodec(config.clientSecret);
  const exchanged: Array<{ context: unknown; code: string }> = [];
  const app = buildApp(appOptions(new CountingActorRepository(), {
    stateCodec: codec,
    completion: { async complete(context: unknown, code: string) { exchanged.push({ context, code }); } },
  }));
  for (const optional of [
    { iss: "https://accounts.google.com" },
    { scope: `${YOUTUBE_READONLY_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1} ${YOUTUBE_METADATA_SCOPE_V1}` },
    { iss: "https://accounts.google.com", scope: `${YOUTUBE_METADATA_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1} ${YOUTUBE_READONLY_SCOPE_V1}` },
  ]) {
    const start = await app.inject({
      method: "GET",
      url: `/api/v1/connections/youtube/start?workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`,
      headers: { authorization: testAuthorization },
    });
    const state = new URL(start.headers.location!).searchParams.get("state")!;
    const query = new URLSearchParams({ state, code: "synthetic-google-code", ...optional });
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/connections/youtube/callback?${query}`,
      headers: { cookie: cookiePair(cookieHeader(start)) },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { status: "YOUTUBE_OAUTH_CHANNEL_VERIFIED" });
    assert.equal(response.headers["cache-control"], "no-store");
    assert.match(cookieHeader(response), /Max-Age=0/u);
    assert.doesNotMatch(response.body, /synthetic-google-code/u);
    assert.deepEqual(exchanged.at(-1), { context: codec.verify(state), code: "synthetic-google-code" });
  }
  assert.equal(exchanged.length, 3);
  await app.close();
});

test("callback rejects duplicate, unexpected or invalid optional Google parameters before exchange", async () => {
  const codec = new YoutubeOAuthStateCodec(config.clientSecret);
  const nonce = Buffer.alloc(32, 13).toString("base64url");
  const state = issuedState(codec, nonce);
  let exchanges = 0;
  const app = buildApp(appOptions(new CountingActorRepository(), {
    stateCodec: codec,
    completion: { async complete() { exchanges += 1; } },
  }));
  const validScope = `${YOUTUBE_READONLY_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1} ${YOUTUBE_METADATA_SCOPE_V1}`;
  for (const suffix of [
    "&iss=",
    "&iss=https%3A%2F%2Fissuer.invalid",
    "&iss=https%3A%2F%2Faccounts.google.com%2F",
    "&iss=https%3A%2F%2Faccounts.google.com&iss=https%3A%2F%2Faccounts.google.com",
    "&scope=",
    `&scope=${encodeURIComponent(YOUTUBE_READONLY_SCOPE_V1)}`,
    `&scope=${encodeURIComponent(validScope + " https://www.googleapis.com/auth/youtube")}`,
    `&scope=${encodeURIComponent(YOUTUBE_READONLY_SCOPE_V1 + " " + YOUTUBE_UPLOAD_SCOPE_V1)}`,
    `&scope=${encodeURIComponent(YOUTUBE_READONLY_SCOPE_V1 + " " + YOUTUBE_READONLY_SCOPE_V1)}`,
    `&scope=${encodeURIComponent(validScope)}&scope=${encodeURIComponent(validScope)}`,
    `&scope=${encodeURIComponent(" " + validScope)}`,
    `&scope=${encodeURIComponent(validScope.replace(" ", "\t"))}`,
    "&unexpected=value",
  ]) {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/connections/youtube/callback?state=${encodeURIComponent(state)}&code=synthetic-code${suffix}`,
      headers: { cookie: `${correlationCookieName}=${nonce}` },
    });
    assert.equal(response.statusCode, 422, suffix);
    assert.equal(response.json().error.code, "YOUTUBE_OAUTH_REQUEST_INVALID", suffix);
    assert.match(cookieHeader(response), /Max-Age=0/u);
    assert.doesNotMatch(response.body, /synthetic-code|issuer.invalid|force-ssl/u);
  }
  assert.equal(exchanges, 0);
  await app.close();
});

test("callback validates Google's issuer on consent denial and still requires the initiating cookie", async () => {
  const codec = new YoutubeOAuthStateCodec(config.clientSecret);
  const nonce = Buffer.alloc(32, 14).toString("base64url");
  const state = issuedState(codec, nonce);
  let exchanges = 0;
  const app = buildApp(appOptions(new CountingActorRepository(), {
    stateCodec: codec,
    completion: { async complete() { exchanges += 1; } },
  }));
  for (const entry of [
    { issuer: "https://accounts.google.com", cookie: true, status: 400, code: "YOUTUBE_OAUTH_CONSENT_DENIED" },
    { issuer: "https://issuer.invalid", cookie: true, status: 422, code: "YOUTUBE_OAUTH_REQUEST_INVALID" },
    { issuer: "https://accounts.google.com", cookie: false, status: 400, code: "YOUTUBE_OAUTH_STATE_INVALID" },
  ]) {
    const query = new URLSearchParams({ state, error: "access_denied", iss: entry.issuer });
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/connections/youtube/callback?${query}`,
      headers: entry.cookie ? { cookie: `${correlationCookieName}=${nonce}` } : {},
    });
    assert.equal(response.statusCode, entry.status);
    assert.equal(response.json().error.code, entry.code);
    assert.match(cookieHeader(response), /Max-Age=0/u);
  }
  assert.equal(exchanges, 0);
  await app.close();
});

test("callback rejects an absent or mismatched browser cookie as invalid state", async () => {
  const codec = new YoutubeOAuthStateCodec(config.clientSecret);
  let exchanges = 0;
  const app = buildApp(appOptions(new CountingActorRepository(), {
    stateCodec: codec,
    completion: { async complete() { exchanges += 1; } },
  }));
  const start = await app.inject({
    method: "GET",
    url: `/api/v1/connections/youtube/start?workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`,
    headers: { authorization: testAuthorization },
  });
  const state = new URL(start.headers.location!).searchParams.get("state")!;
  const callbacks = [
    {},
    { cookie: `${correlationCookieName}=${Buffer.alloc(32, 9).toString("base64url")}` },
  ];
  for (const headers of callbacks) {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/connections/youtube/callback?state=${encodeURIComponent(state)}&code=synthetic-code`,
      headers,
    });
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error.code, "YOUTUBE_OAUTH_STATE_INVALID");
    assert.match(cookieHeader(response), /Max-Age=0/u);
  }
  assert.equal(exchanges, 0);
  await app.close();
});

test("callback maps stable errors and invalid state wins before provider result", async () => {
  const now = Date.parse("2026-09-30T12:00:00.000Z");
  const issuer = new YoutubeOAuthStateCodec(config.clientSecret, () => new Date(now));
  const nonce = Buffer.alloc(32, 7).toString("base64url");
  const validState = issuedState(issuer, nonce);
  const browserCookie = `${correlationCookieName}=${nonce}`;
  const expiredCodec = new YoutubeOAuthStateCodec(config.clientSecret, () => new Date(now + 600_000));
  const cases = [
    { url: "?error=access_denied", codec: issuer, status: 400, code: "YOUTUBE_OAUTH_STATE_INVALID" },
    { url: "?state=bad&error=access_denied", codec: issuer, status: 400, code: "YOUTUBE_OAUTH_STATE_INVALID" },
    { url: `?state=${validState}&state=${validState}&code=x`, codec: issuer, status: 400, code: "YOUTUBE_OAUTH_STATE_INVALID" },
    { url: `?state=${validState}&code=x`, codec: expiredCodec, status: 410, code: "YOUTUBE_OAUTH_STATE_EXPIRED" },
    { url: `?state=${validState}&error=access_denied`, codec: issuer, status: 400, code: "YOUTUBE_OAUTH_CONSENT_DENIED" },
    { url: `?state=${validState}&error=server_error`, codec: issuer, status: 502, code: "YOUTUBE_OAUTH_PROVIDER_ERROR" },
    { url: `?state=${validState}`, codec: issuer, status: 422, code: "YOUTUBE_OAUTH_REQUEST_INVALID" },
    { url: `?state=${validState}&code=a&code=b`, codec: issuer, status: 422, code: "YOUTUBE_OAUTH_REQUEST_INVALID" },
  ] as const;
  for (const entry of cases) {
    const app = buildApp(appOptions(new CountingActorRepository(), { stateCodec: entry.codec }));
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/connections/youtube/callback${entry.url}`,
      headers: entry.code === "YOUTUBE_OAUTH_STATE_EXPIRED" ? {} : { cookie: browserCookie },
    });
    assert.equal(response.statusCode, entry.status);
    assert.equal(response.json().error.code, entry.code);
    if (entry.code === "YOUTUBE_OAUTH_CONSENT_DENIED") {
      assert.match(cookieHeader(response), /Max-Age=0/u);
    }
    await app.close();
  }

  const app = buildApp(appOptions(new CountingActorRepository(), {
    stateCodec: issuer,
    completion: { async complete() { throw new YoutubeOAuthError("YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED", "safe"); } },
  }));
  const response = await app.inject({
    method: "GET",
    url: `/api/v1/connections/youtube/callback?state=${validState}&code=synthetic-code`,
    headers: { cookie: browserCookie },
  });
  assert.equal(response.statusCode, 502);
  assert.equal(response.json().error.code, "YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED");
  await app.close();
});

test("callback exposes only stable channel, reauth and persistence errors", async () => {
  const codec = new YoutubeOAuthStateCodec(config.clientSecret);
  const nonce = Buffer.alloc(32, 19).toString("base64url");
  const state = issuedState(codec, nonce);
  const cases = [
    {
      error: new YoutubeChannelVerificationError(
        "YOUTUBE_OAUTH_REAUTH_REQUIRED",
        "provider credential sentinel",
      ),
      status: 401,
      code: "YOUTUBE_OAUTH_REAUTH_REQUIRED",
    },
    {
      error: new YoutubeChannelVerificationError(
        "YOUTUBE_CHANNEL_VERIFICATION_FAILED",
        "provider response sentinel",
      ),
      status: 502,
      code: "YOUTUBE_CHANNEL_VERIFICATION_FAILED",
    },
    {
      error: new YoutubeConnectionError(
        "YOUTUBE_CHANNEL_MISMATCH",
        "provider channel sentinel",
      ),
      status: 409,
      code: "YOUTUBE_CHANNEL_MISMATCH",
    },
    {
      error: new YoutubeConnectionError(
        "YOUTUBE_CONNECTION_PERSISTENCE_FAILED",
        "database credential sentinel",
      ),
      status: 503,
      code: "YOUTUBE_CONNECTION_PERSISTENCE_FAILED",
    },
  ] as const;
  for (const entry of cases) {
    const app = buildApp(appOptions(new CountingActorRepository(), {
      stateCodec: codec,
      completion: { async complete() { throw entry.error; } },
    }));
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/connections/youtube/callback?state=${encodeURIComponent(state)}&code=synthetic-code`,
      headers: { cookie: `${correlationCookieName}=${nonce}` },
    });
    assert.equal(response.statusCode, entry.status);
    assert.equal(response.json().error.code, entry.code);
    assert.match(cookieHeader(response), /Max-Age=0/u);
    assert.doesNotMatch(response.body, /sentinel/u);
    await app.close();
  }
});

test("callback route suppresses request logging and credential sentinels", async () => {
  let logs = "";
  const stream = new Writable({ write(chunk, _encoding, callback) { logs += chunk.toString(); callback(); } });
  const app = Fastify({ logger: { stream } });
  const repository = new CountingActorRepository();
  const logConfig = { ...config, clientSecret: "client-secret-log-sentinel" };
  const exchanger = new GoogleYoutubeOAuthCodeExchanger(logConfig, async () => new Response(JSON.stringify({
    access_token: "access-token-log-sentinel",
    refresh_token: "refresh-token-log-sentinel",
    expires_in: 3600,
    scope: `${YOUTUBE_READONLY_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1} ${YOUTUBE_METADATA_SCOPE_V1}`,
    token_type: "Bearer",
  }), { status: 200 }));
  const keyRing = {
    activeKeyVersion: "v1",
    keys: { v1: Buffer.alloc(32, 83).toString("base64url") },
  } as const;
  const completion = new YoutubeConnectionCompletion({
    exchanger,
    verifier: { async verify() { return EXPECTED_YOUTUBE_CHANNEL_ID_V1; } },
    accessTokenCipher: new YoutubeAccessTokenCipher(keyRing),
    refreshTokenCipher: new YoutubeRefreshTokenCipher(keyRing),
    repository: {
      async createVerified() {
        return {
          connectionId: "44444444-4444-4444-8444-444444444444",
          capabilityId: "55555555-5555-4555-8555-555555555555",
        };
      },
    },
  });
  const browserNonce = Buffer.alloc(32, 11).toString("base64url");
  registerYoutubeOAuthRoutes(app, {
    access: new ApiAccess(repository),
    config: logConfig,
    legal,
    stateCodec: {
      issue: () => "unused",
      verify: () => ({ actorId, workspaceId, channelProfileId, browserNonceHash: nonceHash(browserNonce),
        codeVerifier: Buffer.alloc(32, 23).toString("base64url"), scopes: requestedYoutubeOAuthScopes(logConfig) }),
    },
    completion,
  });
  const startResponse = await app.inject({
    method: "GET",
    url: `/api/v1/connections/youtube/start?workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`,
    headers: { authorization: testAuthorization },
  });
  const startNonce = cookieValue(cookiePair(cookieHeader(startResponse)));
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/connections/youtube/callback?state=state-log-sentinel&code=code-log-sentinel",
    headers: { cookie: `${correlationCookieName}=${browserNonce}` },
  });
  await app.close();
  assert.equal(response.statusCode, 200);
  assert.doesNotMatch(`${logs}\n${startResponse.body}\n${startResponse.headers.location}`, new RegExp(startNonce));
  for (const sentinel of [Buffer.alloc(32, 23).toString("base64url"), "state-log-sentinel", "code-log-sentinel", browserNonce, "client-secret-log-sentinel", "access-token-log-sentinel", "refresh-token-log-sentinel"]) {
    assert.doesNotMatch(`${logs}\n${response.body}\n${JSON.stringify(response.headers)}`, new RegExp(sentinel));
  }
  assert.equal(testBearerToken.includes("sentinel"), false);
});

test("explicit credential renewal is OWNER/channel scoped and returns no credential", async () => {
  let calls = 0;
  const renewal = { async execute(input:Record<string,unknown>) {
    calls += 1; assert.equal(input.workspaceId,workspaceId); assert.equal(input.channelProfileId,channelProfileId);
    return {status:"ACTIVE",oauthState:"READY"};
  }};
  for (const role of ["OWNER","VIEWER"] as const) {
    const app=buildApp(appOptions(new CountingActorRepository(role),{renewal}));
    const response=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",
      headers:{authorization:testAuthorization},
      payload:{workspaceId,channelProfileId,platformConnectionId:"44444444-4444-4444-8444-444444444444"}});
    assert.equal(response.statusCode,role==="OWNER"?200:403);
    assert.doesNotMatch(response.body,/accessToken|refreshToken|clientSecret/);
    await app.close();
  }
  assert.equal(calls,1);
});

test("renewal refuses malformed scope, foreign channel and absent authorization before any credential effect",async()=>{
 let calls=0;
 const renewal={async execute(){calls++;return {status:"ACTIVE" as const,oauthState:"READY" as const,refreshed:false};}};
 const app=buildApp(appOptions(new CountingActorRepository(),{renewal}));
 const valid={workspaceId,channelProfileId,platformConnectionId:"44444444-4444-4444-8444-444444444444"};
 for(const entry of [
  {body:{...valid,extra:true},auth:testAuthorization,status:422},
  {body:{...valid,platformConnectionId:"invalid"},auth:testAuthorization,status:422},
  {body:{...valid,channelProfileId:"99999999-9999-4999-8999-999999999999"},auth:testAuthorization,status:403},
  {body:valid,auth:undefined,status:401},
 ]){
  const r=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",
   headers:entry.auth?{authorization:entry.auth}:{},payload:entry.body});
  assert.equal(r.statusCode,entry.status);
 }
 assert.equal(calls,0);await app.close();
});
test("renewal serializes only safe status and suppresses credential and provider error logs",async()=>{
 const logs:string[]=[];const stream=new Writable({write(chunk,_encoding,callback){logs.push(String(chunk));callback();}});
 const app=Fastify({logger:{stream}});
 registerYoutubeOAuthRoutes(app,{access:new ApiAccess(new CountingActorRepository()),config,legal,
  stateCodec:new YoutubeOAuthStateCodec(config.clientSecret),completion:{async complete(){}},
  renewal:{async execute(){throw Error("synthetic-sensitive-provider-credential");}}});
 const r=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",
  headers:{authorization:testAuthorization},payload:{workspaceId,channelProfileId,platformConnectionId:"44444444-4444-4444-8444-444444444444"}});
 assert.equal(r.statusCode,503);assert.equal(r.json().error.code,"YOUTUBE_CONNECTION_PERSISTENCE_FAILED");
 await app.close();
 assert.doesNotMatch(r.body+logs.join(""),/synthetic-sensitive-provider-credential/);
 assert.equal(logs.join("").includes(testBearerToken),false);
});

test("callback accepts the combined grant only for explicit Analytics OAuth configuration",async()=>{
 const combined=[YOUTUBE_READONLY_SCOPE_V1,YOUTUBE_UPLOAD_SCOPE_V1,YOUTUBE_METADATA_SCOPE_V1,"https://www.googleapis.com/auth/yt-analytics.readonly"].join(" ");
 for(const enableAnalytics of [false,true]){
  let calls=0;
  const app=buildApp(appOptions(new CountingActorRepository(),{config:{...config,enableAnalytics},
   completion:{async complete(){calls++;}}}));
  const start=await app.inject({method:"GET",url:`/api/v1/connections/youtube/start?workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`,
   headers:{authorization:testAuthorization}});
  const url=new URL(start.headers.location!);
  assert.equal(url.searchParams.get("scope")?.split(" ").length,enableAnalytics?4:3);
  const query=new URLSearchParams({state:url.searchParams.get("state")!,code:"synthetic-code",scope:combined});
  const response=await app.inject({method:"GET",url:"/api/v1/connections/youtube/callback?"+query,
   headers:{cookie:cookiePair(cookieHeader(start))}});
  assert.equal(response.statusCode,enableAnalytics?200:422);assert.equal(calls,enableAnalytics?1:0);await app.close();
 }
});

test("callback refuses a scope-profile change and an overwritten browser cookie before exchange", async () => {
  const codec = new YoutubeOAuthStateCodec(config.clientSecret);
  const nonce = Buffer.alloc(32, 31).toString("base64url");
  let calls = 0;
  for (const enableAnalytics of [false, true]) {
    const previousConfig = { ...config, enableAnalytics: !enableAnalytics };
    const state = codec.issue({ actorId, workspaceId, channelProfileId }, nonceHash(nonce),
      requestedYoutubeOAuthScopes(previousConfig));
    const app = buildApp(appOptions(new CountingActorRepository(), {
      config: { ...config, enableAnalytics }, stateCodec: codec,
      completion: { async complete() { calls++; } },
    }));
    try {
      const response = await app.inject({ method: "GET",
        url: "/api/v1/connections/youtube/callback?" + new URLSearchParams({ state, code: "synthetic-code" }),
        headers: { cookie: correlationCookieName + "=" + nonce } });
      assert.equal(response.statusCode, 400);
      assert.equal(response.json().error.code, "YOUTUBE_OAUTH_STATE_INVALID");
    } finally { await app.close(); }
  }
  const app = buildApp(appOptions(new CountingActorRepository(), { stateCodec: codec,
    completion: { async complete() { calls++; } } }));
  try {
    const starts = [];
    for (let i = 0; i < 2; i++) starts.push(await app.inject({ method: "GET",
      url: `/api/v1/connections/youtube/start?workspaceId=${workspaceId}&channelProfileId=${channelProfileId}`,
      headers: { authorization: testAuthorization } }));
    const oldState = new URL(starts[0]!.headers.location!).searchParams.get("state")!;
    const response = await app.inject({ method: "GET",
      url: "/api/v1/connections/youtube/callback?" + new URLSearchParams({ state: oldState, code: "synthetic-code" }),
      headers: { cookie: cookiePair(cookieHeader(starts[1]!)) } });
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error.code, "YOUTUBE_OAUTH_STATE_INVALID");
    for (const code of ["", " ", "a\u0000b"]) {
      const invalidResponse: { readonly statusCode: number } = await app.inject({ method: "GET",
        url: "/api/v1/connections/youtube/callback?" + new URLSearchParams({ state: oldState, code }),
        headers: { cookie: cookiePair(cookieHeader(starts[0]!)) } });
      assert.equal(invalidResponse.statusCode, 422);
    }
  } finally { await app.close(); }
  assert.equal(calls, 0);
});
