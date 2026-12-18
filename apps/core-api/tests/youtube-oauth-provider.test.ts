import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";

import {
  buildGoogleYoutubeAuthorizationUrl,
  createYoutubePkceChallenge,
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
  clientSecret: "synthetic-client-secret-for-tests",
  redirectUri: YOUTUBE_OAUTH_REDIRECT_URI_V1,
};

// Public RFC 7636 Appendix B fixture, never a live verifier.
const pkceVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const pkceChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

test("builds the exact Google YouTube authorization URL with PKCE S256", () => {
  const url = buildGoogleYoutubeAuthorizationUrl(config, "synthetic-authenticated-state", pkceChallenge);
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    code_challenge: pkceChallenge,
    code_challenge_method: "S256",
    access_type: "offline",
    client_id: config.clientId,
    prompt: "consent",
    redirect_uri: YOUTUBE_OAUTH_REDIRECT_URI_V1,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.force-ssl",
    state: "synthetic-authenticated-state",
  });
  assert.equal(url.searchParams.has("code_verifier"), false);
  assert.equal(url.href.includes(pkceVerifier), false);
  assert.equal(createYoutubePkceChallenge(pkceVerifier), pkceChallenge);
});

test("exchanges one code with the exact form and returns credentials only in memory", async () => {
  let observedUrl = "";
  let observedInit: RequestInit | undefined;
  const fakeFetch: typeof fetch = async (input, init) => {
    observedUrl = String(input);
    observedInit = init;
    return new Response(JSON.stringify({
      access_token: "synthetic-access-credential",
      refresh_token: "synthetic-refresh-credential",
      expires_in: 3600,
      scope: `${YOUTUBE_READONLY_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1} ${YOUTUBE_METADATA_SCOPE_V1}`,
      token_type: "Bearer",
    }), { status: 200 });
  };

  const result = await new GoogleYoutubeOAuthCodeExchanger(config, fakeFetch).exchange("synthetic-authorization-code", pkceVerifier);
  assert.deepEqual(result, {
    accessToken: "synthetic-access-credential",
    refreshToken: "synthetic-refresh-credential",
    scopes: [YOUTUBE_READONLY_SCOPE_V1, YOUTUBE_UPLOAD_SCOPE_V1, YOUTUBE_METADATA_SCOPE_V1],
    expiresAt: result.expiresAt,
  });
  assert.equal(result.expiresAt.getTime() > Date.now(), true);
  assert.equal(observedUrl, "https://oauth2.googleapis.com/token");
  assert.equal(observedInit?.method, "POST");
  assert.equal(observedInit?.headers instanceof Headers, true);
  assert.equal((observedInit?.headers as Headers).get("content-type"), "application/x-www-form-urlencoded");
  assert.ok(observedInit?.signal instanceof AbortSignal);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(observedInit?.body))), {
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code: "synthetic-authorization-code",
    code_verifier: pkceVerifier,
    grant_type: "authorization_code",
    redirect_uri: config.redirectUri,
  });
});

test("accepts the exact granted scopes in either order and returns canonical order", async () => {
  const fakeFetch: typeof fetch = async () => new Response(JSON.stringify({
    access_token: "synthetic-access-credential",
    expires_in: 3600,
    scope: `${YOUTUBE_METADATA_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1} ${YOUTUBE_READONLY_SCOPE_V1}`,
    token_type: "Bearer",
  }), { status: 200 });

  const result = await new GoogleYoutubeOAuthCodeExchanger(config, fakeFetch).exchange("synthetic-code", pkceVerifier);

  assert.deepEqual(result.scopes, [YOUTUBE_READONLY_SCOPE_V1, YOUTUBE_UPLOAD_SCOPE_V1, YOUTUBE_METADATA_SCOPE_V1]);
});

test("fails closed for missing duplicate additional empty or non-canonical granted scopes", async () => {
  const invalidScopes = [
    YOUTUBE_READONLY_SCOPE_V1,
    YOUTUBE_UPLOAD_SCOPE_V1,
    `${YOUTUBE_READONLY_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1}`,
    `${YOUTUBE_READONLY_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1} ${YOUTUBE_METADATA_SCOPE_V1} https://www.googleapis.com/auth/youtube`,
    `${YOUTUBE_READONLY_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1}`,
    "",
    `${YOUTUBE_READONLY_SCOPE_V1}  ${YOUTUBE_UPLOAD_SCOPE_V1}`,
    ` ${YOUTUBE_READONLY_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1}`,
    `${YOUTUBE_READONLY_SCOPE_V1} ${YOUTUBE_UPLOAD_SCOPE_V1} `,
  ] as const;

  for (const scope of invalidScopes) {
    const fakeFetch: typeof fetch = async () => new Response(JSON.stringify({
      access_token: "synthetic-access-credential",
      expires_in: 3600,
      scope,
      token_type: "Bearer",
    }), { status: 200 });
    await assert.rejects(
      new GoogleYoutubeOAuthCodeExchanger(config, fakeFetch).exchange("synthetic-code", pkceVerifier),
      (error: unknown) =>
        error instanceof YoutubeOAuthError &&
        error.code === "YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED",
    );
  }
});

test("collapses every exchange failure to one safe stable error", async () => {
  const sentinel = "sentinel-provider-secret-body";
  const cases: readonly (typeof fetch)[] = [
    async () => { throw new Error(sentinel); },
    async () => new Response(sentinel, { status: 400 }),
    async () => new Response("x".repeat(65_537), { status: 200 }),
    async () => new Response("not-json", { status: 200 }),
    async () => new Response("null", { status: 200 }),
    async () => new Response("[]", { status: 200 }),
    async () => new Response("{}", { status: 200 }),
    async () => new Response('{"access_token":" "}', { status: 200 }),
  ];

  for (const fakeFetch of cases) {
    await assert.rejects(
      new GoogleYoutubeOAuthCodeExchanger(config, fakeFetch).exchange("synthetic-code", pkceVerifier),
      (error: unknown) => {
        assert.ok(error instanceof YoutubeOAuthError);
        assert.equal(error.code, "YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED");
        assert.equal(error.message, "YouTube OAuth token exchange failed.");
        assert.doesNotMatch(error.message, new RegExp(sentinel));
        return true;
      },
    );
  }
});

test("explicit Analytics consent delivers the exact combined Data and basic Analytics grant",async()=>{
 const scopes=[YOUTUBE_READONLY_SCOPE_V1,YOUTUBE_UPLOAD_SCOPE_V1,YOUTUBE_METADATA_SCOPE_V1,"https://www.googleapis.com/auth/yt-analytics.readonly"];
 const analyticsConfig={...config,enableAnalytics:true};
 assert.deepEqual(buildGoogleYoutubeAuthorizationUrl(analyticsConfig,"synthetic-state",pkceChallenge).searchParams.get("scope")?.split(" "),scopes);
 const fakeFetch:typeof fetch=async()=>new Response(JSON.stringify({access_token:"synthetic-combined-access",token_type:"Bearer",expires_in:3600,scope:scopes.join(" ")}),{status:200});
 assert.deepEqual((await new GoogleYoutubeOAuthCodeExchanger(analyticsConfig,fakeFetch).exchange("synthetic-code", pkceVerifier)).scopes,scopes);
 await assert.rejects(new GoogleYoutubeOAuthCodeExchanger(config,fakeFetch).exchange("synthetic-code", pkceVerifier));
 const partial:typeof fetch=async()=>new Response(JSON.stringify({access_token:"synthetic-partial-access",token_type:"Bearer",expires_in:3600,scope:scopes.slice(0,3).join(" ")}),{status:200});
 await assert.rejects(new GoogleYoutubeOAuthCodeExchanger(analyticsConfig,partial).exchange("synthetic-code", pkceVerifier));
});

test("explicit refresh uses one bounded token request and preserves an omitted replacement refresh credential", async () => {
  let calls=0; let observed:RequestInit|undefined;
  const now=()=>new Date("2099-01-01T00:00:00Z");
  const scopes=[YOUTUBE_READONLY_SCOPE_V1,YOUTUBE_UPLOAD_SCOPE_V1,YOUTUBE_METADATA_SCOPE_V1];
  const exchanger=new GoogleYoutubeOAuthCodeExchanger(config,async(url,init)=>{
    calls++; observed=init; assert.equal(String(url),"https://oauth2.googleapis.com/token");
    return new Response(JSON.stringify({access_token:"synthetic-renewed-access",token_type:"Bearer",
      expires_in:3600,scope:scopes.join(" ")}),{status:200});
  },now);
  const result=await exchanger.refresh("synthetic-existing-refresh",scopes);
  assert.equal(calls,1); assert.equal(result.refreshToken,undefined);
  assert.equal(result.expiresAt.toISOString(),"2099-01-01T01:00:00.000Z");
  assert.equal(observed?.redirect,"error");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(observed?.body))),{
    client_id:config.clientId,client_secret:config.clientSecret,grant_type:"refresh_token",refresh_token:"synthetic-existing-refresh",scope:scopes.join(" ")});
});
test("refresh rejects revoked, partial, excessive, explicitly invalid or malformed grants without retry or secret leakage",async()=>{
  const scopes=[YOUTUBE_READONLY_SCOPE_V1,YOUTUBE_UPLOAD_SCOPE_V1,YOUTUBE_METADATA_SCOPE_V1];
  const valid={access_token:"synthetic-returned-access",token_type:"Bearer",expires_in:3600,scope:scopes.join(" ")};
  const cases=[
    {status:400,body:{error:"invalid_grant",error_description:"synthetic-provider-secret"}},
    {status:401,body:{error:"synthetic-provider-secret"}},
    {status:200,body:{...valid,scope:scopes.slice(0,2).join(" ")}},
    {status:200,body:{...valid,scope:scopes.join(" ")+" https://www.googleapis.com/auth/youtube"}},
    {status:200,body:{...valid,scope:null}},
    {status:200,body:{...valid,scope:""}},
    {status:200,body:{...valid,scope:[]}},
    {status:200,body:{...valid,scope:123}},
    {status:200,body:{...valid,scope:scopes.join(" ")+" "+scopes[0]}},
    {status:200,body:{...valid,expires_in:0}},
    {status:200,body:{...valid,refresh_token:" "}},
  ];
  for(const entry of cases){
    let calls=0;
    const exchanger=new GoogleYoutubeOAuthCodeExchanger(config,async()=>{calls++;
      return new Response(JSON.stringify(entry.body),{status:entry.status});});
    await assert.rejects(exchanger.refresh("synthetic-existing-refresh",scopes),(error:unknown)=>{
      assert.ok(error instanceof Error); assert.doesNotMatch(error.message,/synthetic/);return true;});
    assert.equal(calls,1);
  }
  const network=new GoogleYoutubeOAuthCodeExchanger(config,async()=>{throw Error("synthetic-provider-secret");});
  await assert.rejects(network.refresh("synthetic-existing-refresh",scopes),e=>e instanceof Error&&!e.message.includes("synthetic"));
});

test("OAuth provider configuration stays private under ordinary object serialization",()=>{
 const exchanger=new GoogleYoutubeOAuthCodeExchanger(config,async()=>{throw Error("must not fetch");});
 assert.equal(JSON.stringify(exchanger),"{}");
});

test("P2-2 refresh inherits only its known grant when scope is absent, independently of desired configuration",async()=>{
 const profiles=[
  {scopes:[YOUTUBE_READONLY_SCOPE_V1,YOUTUBE_UPLOAD_SCOPE_V1,YOUTUBE_METADATA_SCOPE_V1],enableAnalytics:true},
  {scopes:[YOUTUBE_READONLY_SCOPE_V1,YOUTUBE_UPLOAD_SCOPE_V1,YOUTUBE_METADATA_SCOPE_V1,"https://www.googleapis.com/auth/yt-analytics.readonly"],enableAnalytics:false},
 ];
 for(const profile of profiles){
  let calls=0;
  const exchanger=new GoogleYoutubeOAuthCodeExchanger({...config,enableAnalytics:profile.enableAnalytics},async(_url,init)=>{
   if(new URLSearchParams(String(init?.body)).get("grant_type")==="refresh_token")
    assert.equal(new URLSearchParams(String(init?.body)).get("scope"),profile.scopes.join(" "));
   calls++;return Response.json({access_token:"synthetic-inherited-access",token_type:"Bearer",expires_in:3600});
  });
  const result=await exchanger.refresh("synthetic-known-refresh",profile.scopes);
  assert.deepEqual(result.scopes,profile.scopes);assert.equal(calls,1);
  await assert.rejects(exchanger.exchange("synthetic-code", pkceVerifier),{code:"YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED"});
 }
});

test("a refresh cannot infer an unestablished or invalid grant from desired scopes",async()=>{
 for(const scopes of [[],["https://www.googleapis.com/auth/youtube.upload"],["unknown"],null]){
  let calls=0;
  const exchanger=new GoogleYoutubeOAuthCodeExchanger({...config,enableAnalytics:true},async()=>{
   calls++;return Response.json({access_token:"synthetic-access",token_type:"Bearer",expires_in:3600});});
  await assert.rejects(exchanger.refresh("synthetic-refresh",scopes as never));assert.equal(calls,0);
 }
});
test("refresh transport, malformed success and provider failure preserve sanitized outcome classification",async()=>{
 const scopes=[YOUTUBE_READONLY_SCOPE_V1,YOUTUBE_UPLOAD_SCOPE_V1,YOUTUBE_METADATA_SCOPE_V1];
 const cases:readonly {fetch:typeof fetch;reason:string}[]=[
  {fetch:async()=>{throw new TypeError("synthetic-lost-response");},reason:"UNKNOWN"},
  {fetch:async()=>new Response("synthetic-not-json",{status:200}),reason:"UNKNOWN"},
  {fetch:async()=>new Response(new ReadableStream({start(controller){controller.error(new TypeError("synthetic-broken-body"));}}),{status:200}),reason:"UNKNOWN"},
  {fetch:async()=>new Response(new ReadableStream({start(controller){controller.error(new TypeError("synthetic-broken-error-body"));}}),{status:400}),reason:"UNKNOWN"},
  {fetch:async()=>new Response("synthetic-provider",{status:503}),reason:"TEMPORARY"},
  {fetch:async()=>new Response("synthetic-provider",{status:429}),reason:"TEMPORARY"},
 ];
 for(const entry of cases){
  let calls=0;
  const exchanger=new GoogleYoutubeOAuthCodeExchanger(config,async(...args)=>{calls++;return entry.fetch(...args);});
  await assert.rejects(exchanger.refresh("synthetic-refresh",scopes),(error:unknown)=>{
   assert.ok(error instanceof Error);assert.equal((error as Error&{reason:string}).reason,entry.reason);
   assert.doesNotMatch(JSON.stringify(error)+error.message,/synthetic/);return true;});
  assert.equal(calls,1);
 }
});

test("rejects absent or malformed PKCE material before any HTTP exchange or authorization fallback", async () => {
  let calls = 0;
  const exchanger = new GoogleYoutubeOAuthCodeExchanger(config, async () => {
    calls++; throw Error("must not fetch");
  });
  for (const invalid of [undefined, null, "", "a".repeat(42), "a".repeat(44), "a".repeat(43), pkceVerifier + "=", "!" + pkceVerifier.slice(1)]) {
    await assert.rejects(exchanger.exchange("synthetic-code", invalid as never),
      { code: "YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED" });
    assert.throws(() => buildGoogleYoutubeAuthorizationUrl(config, "synthetic-state", invalid as never),
      { code: "YOUTUBE_OAUTH_REQUEST_INVALID" });
    assert.throws(() => createYoutubePkceChallenge(invalid as never),
      { code: "YOUTUBE_OAUTH_REQUEST_INVALID" });
  }
  await assert.rejects(exchanger.exchange(" ", pkceVerifier), { code: "YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED" });
  assert.equal(calls, 0);
});

test("provider rejection of a wrong verifier or missing registered challenge is safe and never retried", async () => {
  for (const challenge of [pkceChallenge, undefined]) {
    let calls = 0;
    const submittedVerifier = challenge === undefined ? pkceVerifier : Buffer.alloc(32, 4).toString("base64url");
    const exchanger = new GoogleYoutubeOAuthCodeExchanger(config, async (_url, init) => {
      calls++;
      const submitted = new URLSearchParams(String(init?.body)).get("code_verifier");
      const actual = createHash("sha256").update(submitted ?? "", "ascii").digest("base64url");
      if (challenge === undefined || actual !== challenge) {
        return Response.json({ error: "invalid_grant", error_description: "synthetic-sensitive-provider " + submitted }, { status: 400 });
      }
      throw Error("incorrect verifier was accepted");
    });
    await assert.rejects(exchanger.exchange("synthetic-code", submittedVerifier), error => {
      assert.ok(error instanceof YoutubeOAuthError);
      assert.equal(error.code, "YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED");
      assert.equal(error.message.includes("synthetic"), false);
      assert.equal((error.message + JSON.stringify(error)).includes(submittedVerifier), false);
      return true;
    });
    assert.equal(calls, 1);
  }
});
