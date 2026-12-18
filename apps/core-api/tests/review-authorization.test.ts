import {composeThumbnailVariantsV1} from "@mediapilot/domain";
import {S11_PRIVATE_WORKFLOW_DEFINITION_ID,thumbnailObjectKeyV1} from "@mediapilot/application";
import {thumbnailRequest} from "../../../packages/domain/tests/thumbnail-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";

import type {
  HumanProductionReviewAuthority,
  ProductionReviewAuthorityReader,
  ProductionReviewDecisionRepository,
  ProductionReviewDecisionV1,
  ScriptReviewDecisionRepository,
  ScriptReviewDecisionV1,
} from "@mediapilot/application";

import { buildApp } from "../src/app.js";
import {
  FakeApiActorRepository,
  testActorId,
  testAuthorization,
} from "./fake-api-actor.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const scriptVersionId = "22222222-2222-4222-8222-222222222222";
const productionRunId = "33333333-3333-4333-8333-333333333333";
const workflowRunId = "44444444-4444-4444-8444-444444444444";
const correlationId = "55555555-5555-4555-8555-555555555555";

class ScriptDecisions implements ScriptReviewDecisionRepository {
  public decision: ScriptReviewDecisionV1 | null = null;
  public async record(value: ScriptReviewDecisionV1): Promise<ScriptReviewDecisionV1> {
    this.decision = value;
    return value;
  }
}

const productionAuthority = {
  workspaceId,
  storyId: "66666666-6666-4666-8666-666666666666",
  productionRunId,
  workflowRunId,
  finalMediaIdentity: "final-media-authority-v1",
  qualityEvidence: {
    evidenceId: "pre-thumbnail-quality-v1",
    evidenceHash: "a".repeat(64),
  },
  candidates: {
    channelProfileId: "77777777-7777-4777-8777-777777777777",
    variants: [],
  },
  qualityControlInput: {},
} as unknown as HumanProductionReviewAuthority;

class ProductionAuthorities implements ProductionReviewAuthorityReader {
  public async findForHumanDecision() { return productionAuthority; }
  public async findForStep() { return productionAuthority; }
  public async findReviewerRole() { return "REVIEWER" as const; }
}

class ProductionDecisions implements ProductionReviewDecisionRepository {
  public decision: ProductionReviewDecisionV1 | null = null;
  public async recordAndQueue(value: ProductionReviewDecisionV1) {
    this.decision = value;
    return {
      decision: value,
      job: {
        contractVersion: 1 as const,
        jobType: "review.production",
        stepKey: "review.production",
        workspaceId: value.workspaceId,
        workflowRunId: value.workflowRunId,
        stepRunId: "88888888-8888-4888-8888-888888888888",
        resourceId: value.storyId,
        attemptNumber: 1,
        correlationId: value.correlationId,
        idempotencyKey: `workflow:${value.workflowRunId}:step:review.production`,
        jobId: "review-production-job-v1",
      },
    };
  }
  public async find() { return this.decision; }
  public async terminalize() { return "REJECTED" as const; }
}

function appWithRole(role: "REVIEWER" | "VIEWER") {
  const scripts = new ScriptDecisions();
  const productions = new ProductionDecisions();
  const app = buildApp({
    logger: false,
    apiActorRepository: new FakeApiActorRepository(role),
    scriptReviewDecisionRepository: scripts,
    productionReviewAuthorityReader: new ProductionAuthorities(),
    productionReviewDecisionRepository: productions,
  });
  return { app, scripts, productions };
}

test("authenticated REVIEWER identity is bound to review.script and review.production", async (context) => {
  const { app, scripts, productions } = appWithRole("REVIEWER");
  context.after(async () => app.close());

  const script = await app.inject({
    method: "POST",
    url: `/api/v1/scripts/${scriptVersionId}/review`,
    headers: { authorization: testAuthorization, "x-correlation-id": correlationId },
    payload: { workspaceId, decision: "APPROVE", reason: "Editorial review complete." },
  });
  assert.equal(script.statusCode, 200);
  assert.equal(scripts.decision?.reviewerId, testActorId);
  assert.equal(scripts.decision?.correlationId, correlationId);

  const production = await app.inject({
    method: "POST",
    url: `/api/v1/productions/${productionRunId}/review`,
    headers: { authorization: testAuthorization, "x-correlation-id": correlationId },
    payload: { workspaceId, decision: "REJECT", reason: "Final media needs revision." },
  });
  assert.equal(production.statusCode, 200);
  assert.equal(productions.decision?.reviewerId, testActorId);
  assert.equal(productions.decision?.reviewerRole, "REVIEWER");
  assert.equal(productions.decision?.correlationId, correlationId);
});

test("VIEWER is denied both human review commands before durable mutation", async (context) => {
  const { app, scripts, productions } = appWithRole("VIEWER");
  context.after(async () => app.close());

  for (const request of [
    {
      url: `/api/v1/scripts/${scriptVersionId}/review`,
      payload: { workspaceId, decision: "APPROVE", reason: "Not authorized." },
    },
    {
      url: `/api/v1/productions/${productionRunId}/review`,
      payload: { workspaceId, decision: "REJECT", reason: "Not authorized." },
    },
  ]) {
    const response = await app.inject({
      method: "POST",
      url: request.url,
      headers: { authorization: testAuthorization, "x-correlation-id": correlationId },
      payload: request.payload,
    });
    assert.equal(response.statusCode, 403);
  }
  assert.equal(scripts.decision, null);
  assert.equal(productions.decision, null);
});

test("review commands reject caller-invented actor identity", async (context) => {
  const { app, scripts } = appWithRole("REVIEWER");
  context.after(async () => app.close());
  const response = await app.inject({
    method: "POST",
    url: `/api/v1/scripts/${scriptVersionId}/review`,
    headers: { authorization: testAuthorization, "x-correlation-id": correlationId },
    payload: {
      workspaceId,
      decision: "APPROVE",
      reason: "Editorial review complete.",
      reviewerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    },
  });
  assert.equal(response.statusCode, 422);
  assert.equal(scripts.decision, null);
});

test("Core exposes no operator endpoint for crafting a quality policy authority snapshot", async (context) => {
  const { app } = appWithRole("REVIEWER");
  context.after(async () => app.close());
  const response = await app.inject({
    method: "POST",
    url: `/api/v1/productions/${productionRunId}/quality-policy-authority`,
    headers: { authorization: testAuthorization, "x-correlation-id": correlationId },
    payload: { workspaceId, rights: [], editorial: {}, technical: {} },
  });
  assert.equal(response.statusCode, 404);
});

test("G04 authenticated new S11 approval refuses absent/unresolved/forged disclosure before persistence, then accepts exact human choice",async(context)=>{
 const request=thumbnailRequest({workspaceId,channelProfileId:"77777777-7777-4777-8777-777777777777"}),variants=composeThumbnailVariantsV1(request);
 const authority={...productionAuthority,workspaceId:request.workspaceId,workflowDefinitionId:S11_PRIVATE_WORKFLOW_DEFINITION_ID,
  qualityEvidence:{...productionAuthority.qualityEvidence,finalMediaSha256:"b".repeat(64)},
  candidates:{...productionAuthority.candidates,channelProfileId:request.channelProfileId,
   variants:variants.map(variant=>({variant,objectKey:thumbnailObjectKeyV1(request.workspaceId,request.channelProfileId,variant),sha256:variant.svgSha256,bytes:variant.svgBytes}))},
 };
 const productions=new ProductionDecisions();let verified=0;
 const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository("REVIEWER"),
  scriptReviewDecisionRepository:new ScriptDecisions(),productionReviewDecisionRepository:productions,
  productionReviewAuthorityReader:{async findForHumanDecision(){return authority;},async findForStep(){return authority;},async findReviewerRole(){return "REVIEWER";}},
  productionReviewEvidence:{async scope(){throw Error("unused read");},async metadata(){throw Error("unused read");},async bytes(){throw Error("unused read");},
   async verifyAuthority(){verified++;}},
 });context.after(async()=>app.close());
 const payload={workspaceId:request.workspaceId,decision:"APPROVE",reason:"Human review",selectedVariantId:"thumbnail-b",selectionExplanation:"Explicit selection"};
 const disclosure={decision:"REQUIRED",reasons:["Realistic synthetic scene"],mediaTypes:["VIDEO"],provider:null,model:null,validUntil:null};
 for(const extra of [{},{syntheticDisclosure:{...disclosure,decision:"REVIEW"}},{syntheticDisclosure:{...disclosure,decidedBy:"forged"}},
  {syntheticDisclosure:{...disclosure,decision:"UNKNOWN"}}]){
  const response=await app.inject({method:"POST",url:`/api/v1/productions/${productionRunId}/review`,
   headers:{authorization:testAuthorization,"x-correlation-id":correlationId},payload:{...payload,...extra}});
  assert.equal(response.statusCode,422,response.body);assert.equal(response.json().error.code,"SYNTHETIC_DISCLOSURE_INVALID");assert.equal(productions.decision,null);assert.equal(verified,0);
 }
 const response=await app.inject({method:"POST",url:`/api/v1/productions/${productionRunId}/review`,
  headers:{authorization:testAuthorization,"x-correlation-id":correlationId},payload:{...payload,syntheticDisclosure:disclosure}});
 assert.equal(response.statusCode,200,response.body);assert.equal(verified,1);
 const saved=productions.decision as ProductionReviewDecisionV1|null;
 assert.equal(saved?.syntheticDisclosure?.decidedBy,testActorId);
 assert.equal(saved?.syntheticDisclosure?.workspaceId,request.workspaceId);
 assert.equal(saved?.syntheticDisclosure?.productionReviewDecisionId,saved?.decisionId);
 assert.equal(saved?.syntheticDisclosure?.finalMediaSha256,"b".repeat(64));
 assert.equal(saved?.syntheticDisclosure?.containsSyntheticMedia,true);
});
