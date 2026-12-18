import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import type { EditorialDossierRouteDependencies } from "../src/modules/story/editorial-dossier.routes.js";
import { FakeApiActorRepository, testAuthorization } from "./fake-api-actor.js";
const workspaceId="22222222-2222-4222-8222-222222111111",channelProfileId="33333333-3333-4333-8333-333333111111",storyId="44444444-4444-4444-8444-444444111111";
test("editorial import, context and fallback authorization enforce OWNER and channel isolation",async()=>{
  for(const action of ["import","import-revision","context","authorize-fallback"]){
    let calls=0;
    const dependency={repository:{async put(){calls++;},async authorizeFallback(){calls++;}},
      stories:{async findById(){calls++;return {channelProfileId:"foreign-channel"};}},authorities:{},context:{}} as unknown as Omit<EditorialDossierRouteDependencies,"access">;
    for(const role of ["OWNER","EDITOR"] as const){
      const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository(role),editorialDossier:dependency});
      const payload={workspaceId,channelProfileId,storyId,...((action==="import"||action==="import-revision")?{dossier:{},...(action==="import-revision"?{parentContentHash:"a".repeat(64)}:{})}:action==="authorize-fallback"?{maximumMinor:50,currency:"EUR"}:{})};
      const headers={authorization:testAuthorization,"x-correlation-id":"55555555-5555-4555-8555-555555111111"};
      const unauthorized=await app.inject({method:"POST",url:`/api/v1/editorial-dossiers/${action}`,payload});
      assert.equal(unauthorized.statusCode,401);
      const response=await app.inject({method:"POST",url:`/api/v1/editorial-dossiers/${action}`,headers,payload});
      assert.equal(response.statusCode,role==="OWNER"?422:403);
      await app.close();
    }
    assert.equal(calls,1,"only the authorized OWNER may read the Story; no import or grant crosses channel");
  }
});

test("the OWNER cannot persist an API fallback grant for a documentary", async (t) => {
  let grants = 0;
  const deps = {
    repository: { async authorizeFallback() { grants++; } },
    stories: { async findById() {
      return { channelProfileId, frozenStrategyVersionId: "strategy", frozenTemplateVersionId: "template" };
    } },
    authorities: { async resolve() {
      return { template: { content: { duration: { formatClass: "DOCUMENTARY_LAUNCH" } } } };
    } },
    context: { async execute() { throw new Error("A documentary grant must fail before building the prompt"); } },
  } as unknown as Omit<EditorialDossierRouteDependencies, "access">;
  const app = buildApp({
    logger: false, apiActorRepository: new FakeApiActorRepository("OWNER"), editorialDossier: deps,
  });
  t.after(() => app.close());
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/editorial-dossiers/authorize-fallback",
    headers: { authorization: testAuthorization, "x-correlation-id": "55555555-5555-4555-8555-555555111111" },
    payload: { workspaceId, channelProfileId, storyId, maximumMinor: 10, currency: "USD" },
  });
  assert.equal(response.statusCode, 422);
  assert.equal(response.json().error.code, "EDITORIAL_FALLBACK_NOT_AUTHORIZED");
  assert.equal(grants, 0);
});
