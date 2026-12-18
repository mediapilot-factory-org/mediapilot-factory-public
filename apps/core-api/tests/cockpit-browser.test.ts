import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { runInNewContext } from "node:vm";

import type { EditorialBrowserAuthRepository, EditorialBrowserLoginAttempt, EditorialBrowserSession, WorkspaceBrowserScope } from "@mediapilot/application";
import { EditorialBrowserAuth } from "../src/security/editorial-browser-auth.js";
import { buildApp } from "../src/app.js";
import { loadCockpitBrowserAuthConfig } from "../src/security/editorial-browser-auth-config.js";
import type { EditorialDossierRouteDependencies } from "../src/modules/story/editorial-dossier.routes.js";
import { cockpitPage } from "../src/modules/cockpit/cockpit.page.js";

test("the public studio and administrator entry share the visual identity and the current authentication", async (t) => {
  const app = buildApp({ logger: false });
  t.after(() => app.close());
  const home = await app.inject({ url: "/" });
  const cockpit = await app.inject({ url: "/admin/cockpit" });
  assert.match(home.body, /Produisez vos documentaires/u);
  assert.match(home.body, /href="\/admin">Accès administrateur/u);
  assert.match(cockpit.body, /Accès administrateur sécurisé/u);
  assert.match(cockpit.body, /Aller au contenu/u);
  assert.match(cockpit.body, /aria-label="Navigation principale"/u);
  for (const response of [home, cockpit]) {
    assert.match(response.body, /color-scheme:\s*dark/u);
    assert.match(String(response.headers["content-security-policy"]), /default-src 'none'/u);
    assert.match(String(response.headers["content-security-policy"]), /frame-ancestors 'none'/u);
    assert.doesNotMatch(String(response.headers["content-security-policy"]), /unsafe-inline/u);
  }
});

test("the production screen submits only the reconciliation attempt selected by Core", async () => {
  class Element {
    public readonly children: Element[] = [];
    public readonly dataset = {};
    public readonly classList = { add() {} };
    public readonly listeners = new Map<string, (event: { preventDefault(): void }) => Promise<void>>();
    public textContent = "";
    public value = "";
    public constructor(public readonly name: string) {}
    public append(...children: Element[]) { this.children.push(...children); }
    public setAttribute() {}
    public addEventListener(name: string, handler: (event: { preventDefault(): void }) => Promise<void>) {
      this.listeners.set(name, handler);
    }
    public createTHead() { return new Element("thead"); }
    public createTBody() { return new Element("tbody"); }
    public insertRow() { return new Element("tr"); }
    public insertCell() { return new Element("td"); }
    public descendants(): Element[] { return this.children.flatMap((child) => [child, ...child.descendants()]); }
  }
  const content = new Element("main");
  let voiceStatus: "BLOCKED" | "RUNNING" = "BLOCKED";
  const writes: { path: string; method: string; headers: Record<string, string>; body: string;
    credentials: string; cache: string }[] = [];
  const script = /<script>([\s\S]+)<\/script>/u.exec(cockpitPage(true).html)?.[1];
  assert.ok(script);
  assert.ok(script.endsWith("openSession();\n"));
  const render = runInNewContext(
    script.replace(/openSession\(\);\n$/u, 'session={csrfToken:"fixture-csrf"}; workspaceId="workspace"; production;'),
    {
      document: { querySelector: () => content, createElement: (name: string) => new Element(name) },
      location: { pathname: "/admin/cockpit", reload() {} },
      URLSearchParams, Node: Element, Option: Element,
      fetch: async (path: string, options: Omit<(typeof writes)[number], "path">) => {
        if (options.body) {
          writes.push({ path, ...options, headers: { ...options.headers } });
          return { ok: true, json: async () => ({}) };
        }
        return { ok: true, json: async () => ({
          title: "Production de test", status: voiceStatus, stage: "media.generate_voice",
          workflowId: "workflow", workflowCorrelationId: "correlation",
          steps: [
            { id: "voice-step", key: "media.generate_voice", status: voiceStatus, reconciliationAttemptId: "candidate",
              attemptCount: 1, maxAttempts: 1, attempts: [{ id: "candidate", status: voiceStatus === "RUNNING" ? "ACTIVE" : "FAILED", number: 1 }] },
            { id: "upload-step", key: "platform.upload", status: "RUNNING", reconciliationAttemptId: null,
              attemptCount: 1, maxAttempts: 1, attempts: [{ id: "upload-attempt", status: "RUNNING", number: 1 }] },
          ],
        }) };
      },
    },
  ) as (id: string) => Promise<void>;
  await render("production");
  assert.equal(writes.length, 0);
  const forms = content.descendants().filter((element) => element.name === "form");
  assert.equal(forms.length, 1);
  const form = forms[0]!;
  const reason = form.descendants().find((element) => element.name === "textarea");
  const submit = form.listeners.get("submit");
  assert.ok(reason && submit);
  reason.value = "Vérifier la tentative vocale.";
  await submit({ preventDefault() {} });
  assert.deepEqual(writes, [{
    path: "/api/v1/cockpit/workflows/workflow/steps/voice-step/attempts/candidate/reconcile",
    method: "POST",
    headers: { "content-type": "application/json", "x-csrf-token": "fixture-csrf", "x-correlation-id": "correlation" },
    body: '{"workspaceId":"workspace","reason":"Vérifier la tentative vocale."}',
    credentials: "same-origin", cache: "no-store",
  }]);

  content.children.splice(0);
  voiceStatus = "RUNNING";
  await render("production");
  const activeContents = content.descendants();
  assert.ok(activeContents.some((element) => element.textContent === "Le résultat de la narration doit être vérifié."));
  assert.equal(activeContents.filter((element) => element.name === "form").length, 1);
  assert.equal(writes.length, 1);
});

const env = {
  MEDIAPILOT_COCKPIT_BROWSER_AUTH_ENABLED: "true",
  MEDIAPILOT_EDITORIAL_BROWSER_ORIGIN: "https://core.example.com",
  MEDIAPILOT_EDITORIAL_GITHUB_CLIENT_ID: "fixture-client",
  MEDIAPILOT_EDITORIAL_GITHUB_CLIENT_SECRET: "fixture-client-secret",
  MEDIAPILOT_EDITORIAL_BROWSER_GITHUB_ID: "123",
  MEDIAPILOT_EDITORIAL_BROWSER_APPROVAL_REFERENCE: "fixture-approved-binding",
  MEDIAPILOT_EDITORIAL_BROWSER_OWNER_ID: "10000000-0000-4000-8000-000000000001",
  MEDIAPILOT_EDITORIAL_BROWSER_WORKSPACE_ID: "10000000-0000-4000-8000-000000000002",
};

test("the cockpit uses workspace OWNER identity with no channel or editorial review prerequisite", () => {
  const config = loadCockpitBrowserAuthConfig(env);
  assert.deepEqual(config?.scope, { workspaceId: env.MEDIAPILOT_EDITORIAL_BROWSER_WORKSPACE_ID });
  assert.equal(config?.origin.origin, env.MEDIAPILOT_EDITORIAL_BROWSER_ORIGIN);
  assert.equal(loadCockpitBrowserAuthConfig({}), undefined);
});

test("the public admin start leaves the OWNER quota untouched until GitHub verifies the OWNER", async (t) => {
  const config = loadCockpitBrowserAuthConfig({ ...env,
    MEDIAPILOT_COCKPIT_ADMIN_ORIGIN: "https://example.com",
  })!;
  let now = new Date("2026-12-03T08:00:00Z");
  let githubUserId = "999";
  const attempts = new Map<string, EditorialBrowserLoginAttempt<WorkspaceBrowserScope>>();
  let providerCalls = 0;
  let sessions = 0;
  let session: EditorialBrowserSession<WorkspaceBrowserScope> | undefined;
  const auth = new EditorialBrowserAuth({ config, now: () => now,
    repository: {
      async createLoginAttempt(value) {
        if (attempts.has(value.stateHash)) return false;
        attempts.set(value.stateHash, value);
        return true;
      },
      async consumeLoginAttempt(stateHash, browserHash) {
        const attempt = attempts.get(stateHash);
        return attempt?.browserHash === browserHash ? attempt.scope : null;
      },
      async createSession(value) { session = value; ++sessions; return true; },
      async findSession(tokenHash, _, at) {
        return session?.tokenHash === tokenHash && session.expiresAt > at ? session : null;
      },
      async revokeSession() { session = undefined; },
      async auditDenied() {},
    },
    provider: { async identify(_code, _verifier, admin) {
      assert.equal(admin, true);
      ++providerCalls;
      return { githubUserId, twoFactorEnabled: true };
    } },
  });
  const app = buildApp({ logger: false, cockpitBrowserAuth: auth });
  t.after(() => app.close());
  const host = { host: "example.com" };
  const shell = await app.inject({ url: "/admin/cockpit", headers: host });
  assert.equal(shell.statusCode, 200);
  assert.match(shell.body, /data-youtube-origin="https:\/\/core\.example\.com"/u);
  assert.equal((await app.inject({ url: "/cockpit/auth/github/start",
    headers: { host: "other.example.com", "sec-fetch-site": "same-origin" },
  })).statusCode, 403);
  const starts = await Promise.all(Array.from({ length: 22 }, () => app.inject({
    url: "/cockpit/auth/github/start", headers: { ...host, "sec-fetch-site": "same-origin" },
  })));
  assert.ok(starts.every(response => response.statusCode === 303));
  assert.equal(attempts.size, 0);
  assert.equal(providerCalls, 0);
  const first = starts[0]!;
  const redirect = new URL(String(first.headers.location));
  assert.equal(redirect.searchParams.get("redirect_uri"), "https://example.com/cockpit/auth/github/callback");
  const state = redirect.searchParams.get("state");
  const cookie = String(first.headers["set-cookie"]).split(";")[0]!;
  const callback = "/cockpit/auth/github/callback?code=fixture&state=" + state;
  assert.equal((await app.inject({ url: callback, headers: { ...host, cookie: cookie + "x" } })).statusCode, 403);
  assert.equal(providerCalls, 0);
  assert.equal((await app.inject({ url: callback, headers: { ...host, cookie } })).statusCode, 403);
  assert.equal(providerCalls, 1);
  assert.equal(attempts.size, 0);
  githubUserId = "123";
  const connected = await app.inject({ url: callback, headers: { ...host, cookie } });
  assert.equal(connected.statusCode, 303);
  assert.equal(connected.headers.location, "/admin/cockpit");
  assert.equal(sessions, 1);
  assert.equal(attempts.size, 1);
  const sessionCookie = (connected.headers["set-cookie"] as string[])
    .find(value => value.startsWith("__Host-mpf-cockpit-session="))!.split(";")[0]!;
  const authenticatedHeaders = { ...host, "sec-fetch-site": "same-origin", cookie: sessionCookie };
  const actualSession = await app.inject({ url: "/cockpit/auth/session", headers: authenticatedHeaders });
  assert.equal(actualSession.statusCode, 200);
  const shutdown = await app.inject({ method: "POST", url: "/cockpit/auth/logout", payload: {},
    headers: { ...authenticatedHeaders, origin: "https://example.com", "x-csrf-token": actualSession.json().csrfToken },
  });
  assert.equal(shutdown.statusCode, 200);
  assert.equal((await app.inject({ url: "/cockpit/auth/session", headers: authenticatedHeaders })).statusCode, 401);
  assert.notEqual((await app.inject({ url: callback, headers: { ...host, cookie } })).statusCode, 303);
  assert.equal(sessions, 1);
  now = new Date("2026-12-03T08:06:00Z");
  const callsBefore = providerCalls;
  assert.equal((await app.inject({ url: callback, headers: { ...host, cookie } })).statusCode, 403);
  assert.equal(providerCalls, callsBefore);
});

test("Core serves the cockpit entry point and refuses anonymous session access", async (t) => {
  const app = buildApp({ logger: false });
  t.after(() => app.close());

  const home = await app.inject("/");
  assert.equal(home.statusCode, 200);
  assert.match(home.body, /href="\/admin"/u);
  assert.match(home.body, /href="\/privacy"/u);
  assert.doesNotMatch(home.body, /<script|github\/start/u);
  assert.match(String(home.headers["content-security-policy"]), /default-src 'none'/u);

  const admin = await app.inject("/admin");
  assert.equal(admin.statusCode, 303);
  assert.equal(admin.headers.location, "/admin/cockpit");
  const shell = await app.inject("/admin/cockpit");
  assert.equal(shell.statusCode, 200);
  assert.match(shell.body, /MediaPilot Factory/u);
  assert.equal(shell.headers["cache-control"], "no-store");

  const page = await app.inject("/cockpit");
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /MediaPilot Factory/u);
  assert.equal(page.headers["cache-control"], "no-store");

  const session = await app.inject("/cockpit/auth/session");
  assert.equal(session.statusCode, 503);
  assert.equal(session.json().error.code, "EDITORIAL_BROWSER_AUTH_UNAVAILABLE");
});

test("workspace session is isolated from editorial login, expires and requires CSRF for logout", async (t) => {
  const config = loadCockpitBrowserAuthConfig(env)!;
  let now = new Date("2026-12-01T22:00:00Z");
  let attempt: EditorialBrowserLoginAttempt<WorkspaceBrowserScope> | undefined;
  let session: EditorialBrowserSession<WorkspaceBrowserScope> | undefined;
  const repository: EditorialBrowserAuthRepository<WorkspaceBrowserScope> = {
    async createLoginAttempt(value) { attempt = value; return true; },
    async consumeLoginAttempt(stateHash, browserHash) {
      if (attempt?.stateHash !== stateHash || attempt.browserHash !== browserHash) return null;
      const result = attempt.scope;
      attempt = undefined;
      return result;
    },
    async createSession(value) { session = value; return true; },
    async findSession(tokenHash, _, at) {
      return session?.tokenHash === tokenHash && session.expiresAt > at ? session : null;
    },
    async revokeSession() { session = undefined; },
    async auditDenied() {},
  };
  const auth = new EditorialBrowserAuth({
    config, repository, now: () => now,
    provider: { async identify() { return { githubUserId: "123", twoFactorEnabled: true }; } },
  });

  const calls: unknown[] = [];
  const row = { id: "10000000-0000-4000-8000-000000000003", status: "ACTIVE", version: 1 };
  const reviewScope = { workspaceId: config.scope.workspaceId, channelProfileId: row.id, productionRunId: row.id };
  const master = { objectKey: "workspaces/" + reviewScope.workspaceId + "/fixture.mp4",
    sha256: "a".repeat(64), sizeBytes: 4, generationKey: "fixture-generation" };
  let correctionScopeChecks = 0;
  const retryCalls:unknown[] = [];
  const app = buildApp({
    logger: false, cockpitBrowserAuth: auth,
    apiActorRepository: {
      async authenticateTokenHash() { return null; },
      async findWorkspaceRole() { return "OWNER"; },
      async findChannelRole() { return "OWNER"; },
    },
    cockpitRepository: {
      async overview() { return {}; },
      async videos(workspace, filter) { calls.push({ workspace,filter }); return [row,row]; },
      async video() { return null; },
      async productions() { return []; },
      async production() { return null; },
      async agentWork(workspace, filter) {
        calls.push({ workspace, filter });
        const evidence={productionId:row.id,channelId:row.id,channelName:"Fixture",title:"Apollo",stepId:row.id,stepKey:"render.video",stepStatus:"SUCCEEDED",attemptId:row.id,attemptNumber:1,attemptStatus:"SUCCEEDED"};
        return [evidence,evidence];
      },
      async productionMaster(workspaceId, productionRunId) {
        calls.push({ workspaceId, productionRunId });
        return { ...master, channelProfileId: row.id };
      },
      async channels() { return [row]; },
      async setPaused(input) { calls.push(input); return {...row,status:"PAUSED",version:2}; },
    },
    cockpitMasterStorage: {
      async downloadVerified(expected) {
        assert.deepEqual(expected,{...master,mimeType:"video/mp4",artifactId:"final-media-video-v1"});
        return Readable.from([Buffer.from("test")]);
      },
    },
    editorialDossier: {
      repository: {}, stories: { async findById() { correctionScopeChecks += 1; return null; } },
      authorities: {}, context: {},
    } as unknown as Omit<EditorialDossierRouteDependencies,"access">,
    workflowDeadLetterRepository: {
      async list() { return { items:[],nextCursor:null }; },
      async retry(input) { retryCalls.push(input); return { outcome:"RETRY_NOT_ALLOWED" }; },
    },
    productionReviewEvidence: {
      async scope(input) { calls.push(input); return reviewScope; },
      async metadata(scope) {
        return { schemaVersion: "production-review-evidence.v1", ...scope, workflowRunId: row.id,
          storyId: row.id, finalMediaIdentity: "qualification-only",
          quality: { evidenceId: "fixture", evidenceHash: "fixture" },
          thumbnail: { title: "Qualification", presentationProfileId: "fixture", presentationProfileHash: "fixture",
            templateHash: "fixture", physicalIntegrity: "VERIFIED", variants: [] }, decision: null };
      },
      async bytes() { return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'); },
      async verifyAuthority() {},
    },
  });
  t.after(() => app.close());
  const browserHeaders = { "sec-fetch-site": "same-origin", host: config.origin.host };
  assert.equal((await app.inject({ url: "/cockpit/auth/session", headers: browserHeaders })).statusCode, 401);

  const shell = await app.inject({ url: "/admin/cockpit", headers: { host: config.origin.host } });
  assert.equal(shell.statusCode, 200);
  assert.match(shell.body, /location\.pathname === "\/admin\/cockpit"/u);
  assert.match(shell.body, /href="\/cockpit\/auth\/github\/start"/u);

  const apex = await app.inject({
    url: "/admin/cockpit?next=https://untrusted.example",
    headers: { host: "public.example", "x-forwarded-host": config.origin.host },
  });
  assert.equal(apex.statusCode, 303);
  assert.equal(apex.headers.location, config.origin.origin + "/admin/cockpit");
  assert.equal(apex.headers["set-cookie"], undefined);
  const admin = await app.inject({ url: "/admin", headers: { host: config.origin.host } });
  assert.equal(admin.headers.location, "/admin/cockpit");
  assert.equal((await app.inject("/admin/cockpit/auth/github/start")).statusCode, 404);
  assert.equal((await app.inject({ method: "HEAD", url: "/cockpit/auth/github/start", headers: browserHeaders })).statusCode, 404);
  assert.equal((await app.inject({ url: "/cockpit/auth/github/start", headers: { ...browserHeaders, host: "public.example" } })).statusCode, 403);
  assert.equal(attempt, undefined);

  const start = await app.inject({ url: "/cockpit/auth/github/start", headers: browserHeaders });
  assert.equal(start.statusCode, 303);
  const github = new URL(String(start.headers.location));
  assert.equal(github.searchParams.get("redirect_uri"), "https://core.example.com/cockpit/auth/github/callback");
  const loginCookie = String(start.headers["set-cookie"]).split(";")[0]!;
  assert.match(loginCookie, /^__Host-mpf-cockpit-login=/u);
  const query = new URLSearchParams({ code: "fixture-code", state: github.searchParams.get("state")! });
  const callbackUrl = "/cockpit/auth/github/callback?" + query;
  assert.equal((await app.inject({ method: "HEAD", url: callbackUrl, headers: { cookie: loginCookie } })).statusCode, 404);
  assert.ok(attempt);
  const wrongHostCallback = await app.inject({ url: callbackUrl, headers: { host: "public.example", cookie: loginCookie } });
  assert.equal(wrongHostCallback.statusCode, 403);
  assert.equal(wrongHostCallback.headers["set-cookie"], undefined);
  assert.ok(attempt);
  const callback = await app.inject({ url: callbackUrl, headers: { host: config.origin.host, cookie: loginCookie } });
  assert.equal(callback.statusCode, 303);
  assert.equal(callback.headers.location, "/cockpit");
  const cookies = callback.headers["set-cookie"] as string[];
  assert.equal(cookies.length, 2);
  assert.ok(cookies.some((value) => value.startsWith("__Host-mpf-cockpit-login=;")));
  const cookie = cookies.find((value) => value.startsWith("__Host-mpf-cockpit-session="))?.split(";")[0] ?? "";
  assert.match(cookie, /^__Host-mpf-cockpit-session=/u);
  const headers = { ...browserHeaders, cookie };
  const connected = await app.inject({ url: "/cockpit/auth/session", headers });

  assert.equal(connected.json().authenticated, true);
  assert.equal(connected.json().workspaceId, config.scope.workspaceId);
  assert.equal((await app.inject("/api/v1/cockpit/videos?limit=1")).statusCode, 401);
  assert.equal((await app.inject({url:"/api/v1/cockpit/videos?workspaceId=" + row.id,headers})).statusCode, 422);
  const videos = await app.inject({url:"/api/v1/cockpit/videos?limit=1&status=REVIEW",headers});
  assert.deepEqual(videos.json(),{items:[row],nextOffset:1});
  assert.deepEqual(calls.shift(),{workspace:config.scope.workspaceId,filter:{limit:2,offset:0,status:"REVIEW"}});
  assert.equal((await app.inject({url:"/api/v1/cockpit/videos?status=READY&q=Apollo%2011&channelId=" + row.id,headers})).statusCode,200);
  assert.deepEqual(calls.shift(),{workspace:config.scope.workspaceId,filter:{limit:26,offset:0,status:"READY",q:"Apollo 11",channelId:row.id}});
  assert.equal((await app.inject({url:"/api/v1/cockpit/videos?channelId=not-a-profile",headers})).statusCode,422);
  assert.equal((await app.inject({url:"/api/v1/cockpit/channels?q=Apollo",headers})).statusCode,422);
  assert.equal((await app.inject({url:"/api/v1/cockpit/videos/" + row.id,headers})).statusCode, 404);
  assert.equal((await app.inject("/api/v1/cockpit/agents")).statusCode,401);
  assert.equal((await app.inject({url:"/api/v1/cockpit/agents?workspaceId=" + row.id,headers})).statusCode,422);
  assert.equal((await app.inject({url:"/api/v1/cockpit/agents?channelId=invalid",headers})).statusCode,422);
  const agentPage=await app.inject({url:"/api/v1/cockpit/agents?limit=1&channelId="+row.id,headers});
  assert.equal(agentPage.statusCode,200);
  assert.equal(agentPage.headers["cache-control"],"no-store");
  assert.equal(agentPage.json().mandates.length,13);
  assert.equal(agentPage.json().specialistExecution,"UNATTESTED");
  assert.equal(agentPage.json().items.length,1);
  assert.equal(agentPage.json().items[0].proposedRole,"HEPHAISTOS");
  assert.equal(agentPage.json().items[0].specialistExecution,"UNATTESTED");
  assert.equal(agentPage.json().nextOffset,1);
  assert.deepEqual(calls.shift(),{workspace:config.scope.workspaceId,filter:{limit:2,offset:0,channelId:row.id}});
  assert.equal((await app.inject({url:"/api/v1/cockpit/agents",method:"POST",headers})).statusCode,404);
  const pause = "/api/v1/cockpit/channels/" + row.id + "/pause";
  const security = {
    ...headers, origin:config.origin.origin, "x-correlation-id":row.id,
    "x-csrf-token":connected.json().csrfToken as string,
  };
  assert.equal((await app.inject({method:"POST",url:pause,headers:{...security,"x-csrf-token":"wrong"},payload:{paused:true,expectedVersion:1}})).statusCode,403);
  const result = await app.inject({method:"POST",url:pause,headers:security,payload:{paused:true,expectedVersion:1}});
  assert.equal(result.json().status,"PAUSED");
  assert.deepEqual(calls.shift(),{workspaceId:config.scope.workspaceId,actorId:config.ownerId,channelId:row.id,
    correlationId:row.id,expectedVersion:1,paused:true});
  const productionPath = "/api/v1/productions/" + row.id;
  const evidence = productionPath + "/review-evidence?workspaceId=";
  assert.equal((await app.inject(evidence + reviewScope.workspaceId)).statusCode, 401);
  assert.equal((await app.inject({url:evidence + row.id,headers})).statusCode, 403);
  assert.deepEqual(calls, []);
  const reviewed = await app.inject({url:evidence + reviewScope.workspaceId,headers});
  assert.equal(reviewed.statusCode, 200);
  assert.equal(reviewed.json().finalMediaIdentity, "qualification-only");
  assert.deepEqual(calls.shift(), {workspaceId:reviewScope.workspaceId,productionRunId:row.id});
  const thumbnail = await app.inject({url:productionPath + "/thumbnail-candidates/thumbnail-a?workspaceId=" + reviewScope.workspaceId,headers});
  assert.equal(thumbnail.statusCode, 200);
  assert.match(String(thumbnail.headers["content-type"]), /^image\/svg\+xml/u);
  assert.equal(thumbnail.headers["cache-control"], "private, no-store");
  calls.length = 0;
  const masterUrl = "/api/v1/cockpit/productions/" + row.id + "/master";
  assert.equal((await app.inject(masterUrl)).statusCode, 401);
  assert.deepEqual(calls, []);
  const preview = await app.inject({url:masterUrl,headers});
  assert.equal(preview.statusCode, 200);
  assert.equal(preview.headers["content-type"], "video/mp4");
  assert.equal(preview.headers["cache-control"], "no-store");
  assert.equal(preview.body, "test");
  const correction = {workspaceId:reviewScope.workspaceId,channelProfileId:row.id,storyId:row.id,
    parentContentHash:"b".repeat(64),dossier:{}};
  const correctionUrl = "/api/v1/editorial-dossiers/import-revision";
  assert.equal((await app.inject({method:"POST",url:correctionUrl,headers,payload:correction})).statusCode,403);
  assert.equal((await app.inject({method:"POST",url:correctionUrl,headers:security,payload:{...correction,workspaceId:row.id}})).statusCode,403);
  assert.equal(correctionScopeChecks,0);
  const missingStory = await app.inject({method:"POST",url:correctionUrl,headers:security,payload:correction});
  assert.equal(missingStory.statusCode,422);
  assert.equal(missingStory.json().error.code,"EDITORIAL_DOSSIER_TARGET_MISMATCH");
  const fallback = await app.inject({method:"POST",url:"/api/v1/editorial-dossiers/authorize-fallback",headers:security,
    payload:{workspaceId:reviewScope.workspaceId,channelProfileId:row.id,storyId:row.id,maximumMinor:10,currency:"USD"}});
  assert.equal(fallback.statusCode,401);
  assert.equal(correctionScopeChecks,1);
  const retryUrl = "/api/v1/workflows/" + row.id + "/steps/" + row.id + "/retry";
  const retryPayload = {workspaceId:reviewScope.workspaceId,expectedVersion:2,reason:"Qualification"};
  assert.equal((await app.inject({method:"POST",url:retryUrl,headers,payload:retryPayload})).statusCode,403);
  assert.equal((await app.inject({method:"POST",url:retryUrl,headers:security,payload:{...retryPayload,workspaceId:row.id}})).statusCode,403);
  assert.deepEqual(retryCalls, []);
  assert.equal((await app.inject({method:"POST",url:retryUrl,headers:security,payload:retryPayload})).statusCode,409);
  assert.deepEqual(retryCalls,[{...retryPayload,workflowRunId:row.id,stepRunId:row.id,
    requestedBy:config.ownerId,correlationId:row.id}]);
  assert.equal((await app.inject({ url: "/cockpit/auth/session", headers: {
    ...headers, cookie: cookie.replace("mpf-cockpit-session", "mpf-editorial-session"),
  } })).statusCode, 401);
  assert.equal((await app.inject({ url: "/cockpit/auth/session", headers: { ...headers, authorization: "Bearer example" } })).statusCode, 403);

  const logoutHeaders = { ...headers, origin: config.origin.origin };
  assert.equal((await app.inject({ method: "POST", url: "/cockpit/auth/logout", headers: logoutHeaders, payload: {} })).statusCode, 403);
  now = new Date("2026-12-01T22:30:00Z");
  assert.equal((await app.inject({ url: "/cockpit/auth/session", headers })).statusCode, 401);
  now = new Date("2026-12-01T22:01:00Z");
  assert.equal((await app.inject({ method: "POST", url: "/cockpit/auth/logout", headers: {
    ...logoutHeaders, "x-csrf-token": connected.json().csrfToken,
  }, payload: {} })).statusCode, 200);
  assert.equal((await app.inject({ url: "/cockpit/auth/session", headers })).statusCode, 401);
});
