import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Script } from "node:vm";

import {
  assertProductionStartDossierV1,
  assertProductionStartReviewV1,
  computeStoryPromptInputIdentityV1,
  dossierContentHash,
  editorialTarget,
  type CockpitRepository,
  type EditorialDossier,
  type EditorialDossierRepository,
  type EditorialReviewRepository,
  type EditorialReviewSnapshot,
  type EditorialProvisioningRepository,
  type PreparedScriptPromptContextV1,
  type StoryRepository,
  type WorkspaceBrowserScope,
} from "@mediapilot/application";
import { createEditorialReviewDecision, editorialReviewHash, type PromptJsonObject } from "@mediapilot/domain";
import { buildApp } from "../src/app.js";
import { cockpitPage } from "../src/modules/cockpit/cockpit.page.js";
import type { EditorialDossierRouteDependencies } from "../src/modules/story/editorial-dossier.routes.js";
import { EditorialBrowserAuth } from "../src/security/editorial-browser-auth.js";
import { FakeApiActorRepository, testAuthorization } from "./fake-api-actor.js";

const workspaceId = "22222222-2222-4222-8222-222222111111";
const channelProfileId = "33333333-3333-4333-8333-333333111111";
const storyId = "44444444-4444-4444-8444-444444111111";
const correlationId = "55555555-5555-4555-8555-555555111111";
const otherId = "66666666-6666-4666-8666-666666111111";
const ownerId = "77777777-7777-4777-8777-777777111111";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const token = "A".repeat(43);
const csrf = hash("cockpit-csrf\0" + token);
const origin = new URL("https://core.example.com");
const scope = { workspaceId };
const headers = { origin: origin.origin, "sec-fetch-site": "same-origin", "x-csrf-token": csrf,
  cookie: "__Host-mpf-cockpit-session=" + token, "x-correlation-id": correlationId };
const auth = new EditorialBrowserAuth<WorkspaceBrowserScope>({
  config: { scope, origin, ownerId, approvalReference: "editorial-fixture", githubUserId: "123",
    clientId: "fixture", clientSecret: "fixture", surface: "cockpit" },
  provider: { async identify() { return assert.fail("GitHub must not be called"); } },
  repository: {
    async createLoginAttempt() { return assert.fail("Login is outside this fixture"); },
    async consumeLoginAttempt() { return assert.fail("Login is outside this fixture"); },
    async createSession() { return assert.fail("Login is outside this fixture"); },
    async revokeSession() { return assert.fail("Logout is outside this fixture"); },
    async auditDenied() {},
    async findSession(digest, binding) {
      return digest === hash(token) ? {
        id: otherId, tokenHash: digest, csrfHash: hash(csrf), binding, createdAt: new Date(0), expiresAt: new Date("2099-01-01"),
      } : null;
    },
  },
});
const storyFields = {
  workspaceId, channelProfileId, title: "Apollo 11", angle: "Le logiciel embarqué", promise: "Expliquer le délestage",
  whyNow: "Contexte", viewerValue: "Compréhension", audience: "Grand public", summary: "Source à vérifier", riskLevel: "LOW",
};

test("the browser OWNER creates only a DRAFT under its session workspace", async (t) => {
  const identities: string[] = [];
  const storyRepository = {
    async create(input, idempotent) {
      assert.equal(idempotent, true);
      identities.push(input.id);
      return { ...input, status: "DRAFT", factsVersion: 1, frozenStrategyVersionId: null, frozenTemplateVersionId: null,
        approvedBy: null, approvedAt: null, createdAt: new Date(0), updatedAt: new Date(0), version: 1 };
    },
  } as StoryRepository;
  const app = buildApp({ logger: false, cockpitBrowserAuth: auth, storyRepository, apiActorRepository: new FakeApiActorRepository() });
  t.after(() => app.close());
  const invoke = (payload = storyFields, credentials = headers) =>
    app.inject({ method: "POST", url: "/api/v1/cockpit/stories", payload, headers: credentials });
  assert.equal((await invoke(storyFields, { ...headers, "x-csrf-token": "bad" })).statusCode, 403);
  assert.equal((await invoke({ ...storyFields, workspaceId: otherId })).statusCode, 403);
  assert.equal((await invoke(storyFields, { ...headers, "sec-fetch-site": "cross-site" })).statusCode, 403);
  const invalidOperation = await invoke(storyFields, { ...headers, "x-correlation-id": "invalid" });
  assert.equal(invalidOperation.statusCode, 422);
  assert.equal(invalidOperation.json().error.code, "API_CORRELATION_ID_REQUIRED");
  assert.deepEqual(identities, []);
  const created = await invoke();
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().status, "DRAFT");
  assert.equal(created.json().approvedBy, null);
  const replay = await invoke();
  assert.equal(replay.statusCode, 201);
  assert.equal(replay.json().id, created.json().id);
  assert.deepEqual(identities, [created.json().id, created.json().id]);

  const editor = buildApp({ logger: false, cockpitBrowserAuth: auth, storyRepository, apiActorRepository: new FakeApiActorRepository("EDITOR") });
  t.after(() => editor.close());
  assert.equal((await editor.inject({ method: "POST", url: "/api/v1/stories", payload: storyFields, headers })).statusCode, 403);
  assert.equal(identities.length, 2);
});

test("an OWNER browser validates exact Story versions before dossier preparation", async (t) => {
  const calls: string[] = [];
  const draft = { ...storyFields, id:storyId, topicCandidateId:null, version:3, factsVersion:2, status:"RESEARCHING",
    editorialOpportunityRef:null, differentiationStatement:null,
    frozenStrategyVersionId:null, frozenTemplateVersionId:null, approvedBy:null, approvedAt:null,
    createdAt:new Date(0), updatedAt:new Date(0), riskLevel:"LOW" } as const;
  const storyRepository = {
    async create() { return assert.fail("This fixture must use the existing Story"); },
    async findById(workspace, id) { return workspace === workspaceId && id === storyId ? { ...draft,version:4,status:"READY_FOR_REVIEW" } : null; },
    async getApprovalEvidence() { return { hasVerifiedPrimarySource:true, verifiedFactCount:1, unresolvedFactCount:0 }; },
    async approve(input) {
      assert.equal(input.approvedBy,ownerId);
      assert.equal(input.expectedVersion,4);
      calls.push("approve");
      return { ...draft, status:"APPROVED", version:5, approvedBy:ownerId };
    },
  } as StoryRepository;
  const editorialProvisioningRepository = {
    async startStoryResearch(input) {
      assert.equal(input.actorId,ownerId);
      assert.equal(input.expectedStoryVersion,2);
      calls.push("start-research");
      return draft;
    },
    async markStoryReadyForReview(input) {
      assert.equal(input.actorId,ownerId);
      assert.equal(input.expectedStoryVersion,3);
      calls.push("ready-for-review");
      return { ...draft, status:"READY_FOR_REVIEW", version:4 };
    },
  } as EditorialProvisioningRepository;
  const app = buildApp({ logger:false, cockpitBrowserAuth:auth, storyRepository, editorialProvisioningRepository,
    apiActorRepository:new FakeApiActorRepository() });
  t.after(() => app.close());
  const call = (action: string, payload: object, credentials = headers) => app.inject({
    method:"POST", url:"/api/v1/cockpit/stories/" + storyId + "/" + action, payload, headers:credentials,
  });
  assert.equal((await call("start-research",{workspaceId,expectedStoryVersion:2},{...headers,"x-csrf-token":"bad"})).statusCode,403);
  assert.equal((await call("approve",{workspaceId:otherId,expectedVersion:4})).statusCode,403);
  assert.deepEqual(calls,[]);
  assert.equal((await call("start-research",{workspaceId,expectedStoryVersion:2})).json().status,"RESEARCHING");
  assert.equal((await call("ready-for-review",{workspaceId,expectedStoryVersion:3})).json().status,"READY_FOR_REVIEW");
  assert.equal((await call("approve",{workspaceId,expectedVersion:4})).json().status,"APPROVED");
  assert.deepEqual(calls,["start-research","ready-for-review","approve"]);
});

test("the cockpit exposes the editorial forms in the existing Videos view", () => {
  const script = /<script>([\s\S]+)<\/script>/u.exec(cockpitPage(true).html)?.[1];
  assert.ok(script);
  assert.doesNotThrow(() => new Script(script));
  assert.match(script, /const creating = params\.get\("nouveau"\) === "1"/u);
  assert.match(script, /else if \(creating && \(view === "videos" \|\| view === "channels"\)\) \{[^}]+view === "videos" \? await newStory\(\) : newDraft\(\)/u);
  assert.match(script, /"Enregistrer le brouillon"/u);
  assert.match(script, /"Préparer le contexte Codex"/u);
  assert.match(script, /"Importer pour revue"/u);
  assert.match(script, /"Approuver le sujet"/u);
  assert.match(script, /"Revue du script et du storyboard"/u);
  assert.match(script, /const startLabel = successor \? "Autoriser une nouvelle qualification Piper"\s*:\s*voiceQualification && !supertonicSelected \? "Autoriser la qualification Piper" : "Lancer la production";\s*formSubmit\(form,startLabel,async\(\)=>/u);
  assert.match(script, /request\(api\+"\/stories\/"\+encodeURIComponent\(data\.id\)\+"\/start-production",\{/u);
});

test("the browser carries the exact approved context, dossier and storyboard through review and authorization", async (t) => {
  const promptAsset = async (path: string) => JSON.parse(await readFile(
    new URL("../../../packages/db/prompts/v1/" + path, import.meta.url), "utf8",
  )) as PromptJsonObject;
  const facts = [{ id: "fact-1", statement: "Fait vérifié", sourceIds: ["source-1"] }];
  const promptPayload = {
    angle: "Angle", promise: "Promesse", whyNow: "Contexte", viewerValue: "Compréhension", audience: "Grand public",
    approvedFacts: [{ id: "fact-1", statement: "Fait vérifié" }], targetDurationMinutes: 7,
  };
  const draft = {
    version: 1 as const, kind: "SCRIPT" as const, snapshot: {
      version: 1 as const, workspaceId, story: { id: storyId, channelProfileId, version: 2, factsVersion: 3,
        angle: promptPayload.angle, promise: promptPayload.promise, whyNow: promptPayload.whyNow, viewerValue: promptPayload.viewerValue,
        editorialOpportunityRef: null, differentiationStatement: null, audience: promptPayload.audience },
      channelProfile: { id: channelProfileId, language: "fr-FR", version: 1 }, facts, authorizedSources: ["source-1"],
    }, payload: promptPayload, promptKey: "script.youtube-long.fr", promptVersionId: "prompt-1", systemInstruction: "Instruction système",
    developerInstruction: "Instruction développeur", outputSchema: await promptAsset("schemas/script-output.v1.json"),
    modelPolicy: { ...await promptAsset("policies/glm-5.2-structured.v1.json"), providerFamily: "scripted", model: "scripted-v1" },
    language: "fr-FR", facts, targetDurationMinutes: 7, maxTokens: 8000, estimatedTokens: 100, storyVersion: 2, factsVersion: 3,
  };
  const context = { ...draft, ...computeStoryPromptInputIdentityV1(draft) } satisfies PreparedScriptPromptContextV1;
  const sources = [{ sourceItemId: "source-1", url: "https://example.org/source", title: "Source", factIds: ["fact-1"] }];
  let imports = 0;
  let importedDossier: EditorialDossier | undefined;
  let kickoff = true;
  const repository = {
    async initialKickoffCorrelation(input) {
      assert.deepEqual(input, { workspaceId, channelProfileId, storyId, storyVersion: 2, factsVersion: 3 });
      return kickoff ? correlationId : null;
    },
    async sources() { return sources; },
    async put(dossier, actorId) {
      assert.equal(actorId, ownerId);
      assert.equal(dossier.target.correlationId, correlationId);
      imports++;
      importedDossier=dossier;
      return "CREATED";
    },
  } satisfies Partial<EditorialDossierRepository>;
  const editorialDossier = {
    repository, stories: { async findById() {
      return { id: storyId, channelProfileId, status: "APPROVED", version: 2, factsVersion: 3,
        frozenStrategyVersionId: "strategy", frozenTemplateVersionId: "template" };
    } },
    authorities: { async resolve() { return {}; } },
    context: { async execute() { return context; } },
  } as unknown as Omit<EditorialDossierRouteDependencies, "access">;
  const thumbnailProfile = {profileId:"fixture-thumbnail",profileVersion:"1",contentHash:hash("thumbnail")};
  const cockpitRepository = {
    async overview() {return {};}, async videos() {return [];}, async productions() {return [];}, async channels() {return [];},
    async production() {return null;}, async video() {return null;}, async setPaused() {return null;},
    async editorialInputs(workspace,story,digest) {
      return workspace===workspaceId && story===storyId && importedDossier?.contentHash===digest
        ? {dossier:importedDossier,thumbnailProfiles:[thumbnailProfile]} : null;
    },
  } satisfies CockpitRepository;
  let snapshot:EditorialReviewSnapshot|undefined;
  const editorialReviewRepository:EditorialReviewRepository={
    async prepare(set,actor) {
      assert.equal(actor.actorId,ownerId);
      assert.equal(set.dossierHash,importedDossier?.contentHash);
      snapshot={set,setHash:editorialReviewHash(set),history:[],head:null,count:0};
      return "CREATED";
    },
    async read(scope) { return scope.workspaceId===workspaceId && scope.channelProfileId===channelProfileId && scope.reviewSetId===snapshot?.set.id ? snapshot : null; },
    async decide(scope,command,actor) {
      assert.ok(snapshot && scope.reviewSetId===snapshot.set.id);
      const decision=createEditorialReviewDecision(snapshot.set,snapshot.history,command,actor.actorId,new Date(0).toISOString());
      snapshot={...snapshot,history:[...snapshot.history,decision],head:decision.hash,count:snapshot.count+1};
      return decision;
    },
  };
  let authorizations=0;
  const app = buildApp({ logger:false,cockpitBrowserAuth:auth,editorialDossier,cockpitRepository,editorialReviewRepository,
    apiActorRepository:new FakeApiActorRepository(), productionStartRepository:{async authorize(command,actor) {
      assert.ok(snapshot && importedDossier);
      assertProductionStartReviewV1(command,snapshot);
      assertProductionStartDossierV1(command,importedDossier);
      assert.equal(actor.actorId,ownerId);
      assert.deepEqual(command.thumbnailPresentationProfile,thumbnailProfile);
      authorizations++;
      return {status:"AUTHORIZED",commandId:command.commandId,kickoffReceiptId:correlationId,runtimeCreatedByCommand:false};
    }},
  });
  t.after(() => app.close());
  const call = (action: string, extra: object, corr = correlationId) => app.inject({
    method: "POST", url: "/api/v1/cockpit/editorial-dossiers/" + action, payload: { workspaceId, channelProfileId, storyId, ...extra },
    headers: { ...headers, "x-correlation-id": corr },
  });
  const reply = await call("context", { initial: true }, otherId);
  assert.equal(reply.statusCode, 200);
  assert.equal(reply.json().target.correlationId, correlationId);
  const payload = {
    schemaVersion: "editorial-dossier.v1", target: editorialTarget(context, correlationId), editorialId: "editorial-1", revision: 1,
    subject: "Sujet", angle: context.payload.angle, audience: context.payload.audience, language: context.language, sources, script: {
      titleCandidate: "Titre original", hook: "Ouverture", sections: [{ heading: "Partie factuelle",
        narration: Array.from({ length: 898 }, (_, index) => "mot" + index).join(" "),
        factIds: ["fact-1"], visualIntent: "Illustration abstraite originale" }], conclusion: "Conclusion",
      metadata: { wordCount: 900, estimatedDurationSeconds: 420 }, warnings: [],
    },
    youtube: { titles: ["Titre"], description: "Description", thumbnailIdeas: ["Objet et lignes"] },
    provenance: { origin: "CODEX", model: null, reference: "fixture" }, validationStatus: "PENDING_REVIEW",
  };
  const dossier = { ...payload, contentHash: dossierContentHash(payload) };
  assert.equal((await call("import", { dossier }, otherId)).statusCode, 422);
  kickoff = false;
  assert.equal((await call("context", { initial: true })).statusCode, 422);
  assert.equal((await call("import", { dossier })).statusCode, 422);
  assert.equal(imports, 0);
  kickoff = true;
  const imported = await call("import", { dossier });
  assert.equal(imported.statusCode, 201);
  assert.deepEqual(imported.json(), { status: "CREATED", validationStatus: "PENDING_REVIEW", executionStarted: false });
  assert.equal(imports, 1);

  const reviewSetId=randomUUID();
  const storyboardJson=JSON.stringify({dossierHash:dossier.contentHash,assets:[{id:"fixture",imageSHA256:hash("image")}],
    units:[{startMs:0,endMs:1000,layout:"SUCCESSIVE_SHOTS",manufactureDisclaimer:null,narration:"Une phrase.",
      shots:[{startMs:0,endMs:1000,durationMs:1000,assetId:"fixture",imageSHA256:hash("image"),
        cropNormalizedXYWH:[0,0,1,1],scaleLabel:null}]}]});
  const root="/api/v1/cockpit/videos/"+storyId;
  const prepare={channelProfileId,dossierHash:dossier.contentHash,reviewSetId,storyboardJson};
  assert.equal((await app.inject({method:"POST",url:root+"/editorial-review",payload:prepare,headers:{...headers,"x-csrf-token":"bad"}})).statusCode,403);
  assert.equal((await app.inject({method:"POST",url:root+"/editorial-review",payload:{...prepare,dossierHash:hash("foreign")},headers})).statusCode,422);
  assert.equal((await app.inject({method:"POST",url:root+"/editorial-review",payload:prepare,headers})).statusCode,201);
  const review="/api/v1/cockpit/editorial-review-sets/"+reviewSetId;
  const query=new URLSearchParams({workspaceId,channelProfileId});
  const load=()=>app.inject({url:review+"?"+query,headers});
  assert.equal((await app.inject({url:review+"?"+query,headers:{authorization:testAuthorization}})).statusCode,401);
  assert.equal((await app.inject({url:review+"?"+query,headers:{...headers,"sec-fetch-site":"cross-site"}})).statusCode,403);
  assert.equal((await app.inject({url:review+"?"+new URLSearchParams({workspaceId:otherId,channelProfileId}),headers})).statusCode,403);
  const initial=(await load()).json() as EditorialReviewSnapshot;
  assert.equal(initial.history.length,0);
  assert.deepEqual(initial.set.proposals.map(item=>item.id),["script-1","storyboard-1"]);
  let expectedHead:string|null=null;
  for(const proposal of initial.set.proposals) {
    const decision:{statusCode:number;json():{hash:string}}=await app.inject({method:"POST",url:review+"/decisions",headers,
      payload:{workspaceId,channelProfileId,command:{commandId:randomUUID(),proposalId:proposal.id,dossierHash:dossier.contentHash,
        storyboardHash:hash(storyboardJson),expectedHead,decision:"ACCEPT",reason:"Contrôlé dans la fixture"}}});
    assert.equal(decision.statusCode,201);
    expectedHead=decision.json().hash;
  }
  const inputs=await app.inject({url:root+"/editorial-inputs?dossier="+dossier.contentHash,headers});
  assert.equal(inputs.statusCode,200);
  assert.deepEqual(inputs.json().thumbnailProfiles,[thumbnailProfile]);
  const final=(await load()).json() as EditorialReviewSnapshot;
  const command={workspaceId,channelProfileId,commandId:randomUUID(),expectedStoryVersion:2,expectedFactsVersion:3,reviewSetId,
    expectedReviewHead:final.head,expectedSetHash:final.setHash,dossierHash:dossier.contentHash,storyboardHash:hash(storyboardJson),
    storyboardJson,editorialDossierContentHash:dossier.contentHash,sourceDossier:inputs.json().dossier,
    thumbnailPresentationProfile:thumbnailProfile,maximumMinor:15,currency:"USD",reason:"Autorisation de la fixture"};
  const authorize=(request=command,credentials=headers)=>app.inject({method:"POST",
    url:"/api/v1/cockpit/stories/"+storyId+"/start-production",headers:credentials,payload:request});
  assert.equal((await authorize({...command,storyboardJson:storyboardJson+" "})).statusCode,422);
  assert.equal((await authorize(command,{...headers,"x-csrf-token":"bad"})).statusCode,403);
  assert.equal(authorizations,0);
  const authorized=await authorize();
  assert.equal(authorized.statusCode,201);
  assert.equal(authorized.json().runtimeCreatedByCommand,false);
  assert.equal(authorizations,1);
});
