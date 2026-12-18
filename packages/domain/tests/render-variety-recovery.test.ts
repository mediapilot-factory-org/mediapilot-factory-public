import assert from "node:assert/strict";
import test from "node:test";

import {
  approvedVarietyPolicyV1,
  createRenderPlanV1,
  DomainError,
  evaluateVarietyV1,
  publishVarietyPolicyV1,
  rehydrateVarietyReportV1,
  type RenderPlanStatus,
  type SceneAssetSelectionV1,
  type VarietyPolicyV1,
} from "../src/index.js";

const basePolicy = approvedVarietyPolicyV1;
const workspaceId = "workspace-variety";
const channelProfileId = "channel-variety";

type AssetFixture = Readonly<{ sha256: string; parent?: Readonly<{ id: string; versionId: string; sha256: string }>; templateOnly?: boolean }>;

function sha256(seed: string): string {
  return seed.repeat(64).slice(0, 64);
}

function asset(seed: string, parent?: AssetFixture["parent"]): AssetFixture {
  return parent === undefined ? { sha256: sha256(seed) } : { sha256: sha256(seed), parent };
}

function templateOnly(): AssetFixture {
  return { sha256: sha256("f"), templateOnly: true };
}

function selection(sceneId: string, position: number, fixture: AssetFixture): SceneAssetSelectionV1 {
  if (fixture.templateOnly) {
    return { sceneId, outcome: "TEMPLATE_ONLY", reasonCode: "NO_ELIGIBLE_ASSET", asset: null };
  }
  return {
    sceneId,
    outcome: "ASSET",
    reasonCode: null,
    asset: {
      assetId: `asset-${position}`,
      assetVersionId: `version-${position}-${fixture.sha256.slice(0, 4)}`,
      assetSha256: fixture.sha256,
      rightsDecisionId: `rights-${position}`,
      rightsDecisionHash: sha256(String((position % 9) + 1)),
      derivativeParent: fixture.parent === undefined ? null : {
        parentAssetId: fixture.parent.id,
        parentAssetVersionId: fixture.parent.versionId,
        parentAssetSha256: fixture.parent.sha256,
      },
    },
  };
}

function renderPlan(
  fixtures: readonly AssetFixture[],
  options: Partial<{
    renderPlanId: string;
    productionRunId: string;
    workspaceId: string;
    channelProfileId: string;
    status: RenderPlanStatus;
    frozenAt: string | null;
    policy: VarietyPolicyV1;
    varietyPolicyReference: Readonly<{
      policyVersion: string;
      policyHash: string;
      thresholds: VarietyPolicyV1["thresholds"];
    }>;
  }> = {},
) {
  const status = options.status ?? "VALIDATED";
  const policy = options.policy ?? basePolicy;
  const selections = fixtures.map((item, index) => selection(`scene-v1-${String(index + 1).padStart(6, "0")}`, index + 1, item));
  const durationMs = fixtures.length * 1_000;
  const plan = createRenderPlanV1({
    renderPlanId: options.renderPlanId ?? "plan-current",
    workspaceId: options.workspaceId ?? workspaceId,
    channelProfileId: options.channelProfileId ?? channelProfileId,
    productionRunId: options.productionRunId ?? "run-current",
    versionNumber: 1,
    status,
    scriptVersionId: "script-variety",
    scriptContentHash: sha256("a"),
    audioMaster: { generationId: "generation-variety", artifactId: "artifact-variety", artifactSha256: sha256("b"), durationMs },
    narrativeTiming: {
      timingId: "timing-variety",
      timingHash: sha256("c"),
      scriptVersionId: "script-variety",
      generationId: "generation-variety",
      artifactId: "artifact-variety",
      durationMs,
      units: fixtures.map((_, index) => ({ scriptUnitId: `unit-${index + 1}`, position: index + 1, startMs: index * 1_000, endMs: (index + 1) * 1_000 })),
    },
    templateVersion: { templateVersionId: "template-variety", templateVersion: "1.0.0", contentHash: sha256("d") },
    varietyPolicy: options.varietyPolicyReference ?? { policyVersion: policy.policyVersion, policyHash: policy.contentHash, thresholds: policy.thresholds },
    scenes: selections.map((item, index) => ({
      sceneId: item.sceneId,
      position: index + 1,
      startMs: index * 1_000,
      endMs: (index + 1) * 1_000,
      durationMs: 1_000,
      narrativeUnitIds: [`unit-${index + 1}`],
      layoutId: null,
      assets: item.asset === null ? [] : [{
        usageSlot: "primary",
        assetVersionId: item.asset.assetVersionId,
        assetSha256: item.asset.assetSha256,
        rightsDecisionId: item.asset.rightsDecisionId,
        rightsDecisionHash: item.asset.rightsDecisionHash,
      }],
    })),
    createdAt: "2026-08-04T08:00:00.000Z",
    validatedAt: status === "DRAFT" ? null : "2026-08-04T08:00:01.000Z",
    frozenAt: status === "FROZEN" ? options.frozenAt ?? "2026-08-04T08:00:02.000Z" : null,
    supersededAt: null,
  });
  return { plan, selections };
}


import * as domain from "../src/index.js";

test("recovery preserves 18-scene source and removes only the proven 16/18 duplicate", () => {
  const fixtures=Array.from({length:18},(_,i)=>i===15||i===17?asset("a"):templateOnly());
  const {plan,selections}=renderPlan(fixtures);
  const input={sourceRenderPlan:plan,sceneSelections:selections,historicalRenderPlans:[]};
  const before=JSON.stringify(input);
  const original=evaluateVarietyV1({policy:basePolicy,renderPlan:plan,sceneSelections:selections,historicalRenderPlans:[]});
  assert.equal(original.decision,"BLOCK");
  assert.equal(typeof domain.projectRenderVarietyRecoveryV1,"function","Explicit projection is missing");
  const result=domain.projectRenderVarietyRecoveryV1(input);
  assert.equal(result.originalReport.contentHash,original.contentHash);
  assert.equal(result.derivedReport.decision,"PASS");
  assert.deepEqual(result.downgradedSceneIds,["scene-v1-000018"]);
  assert.deepEqual(result.sceneSelections[15],selections[15]);
  assert.equal(result.sceneSelections[17]?.outcome,"TEMPLATE_ONLY");
  assert.deepEqual(result.renderPlan.scenes.slice(0,17),plan.scenes.slice(0,17));
  assert.equal(result.renderPlan.scenes[17]?.startMs,plan.scenes[17]?.startMs);
  assert.deepEqual(result.renderPlan.scenes[17]?.assets,[]);
  assert.equal(JSON.stringify(input),before);
  assert.equal(result.renderPlan.varietyPolicy.policyHash,basePolicy.contentHash);
  assert.deepEqual(domain.projectRenderVarietyRecoveryV1(input),result);
  assert.ok(Object.isFrozen(result));
});

test("recovery refuses already compliant input and an altered policy reference", () => {
  const {plan,selections}=renderPlan([asset("a"),templateOnly()]);
  assert.throws(()=>domain.projectRenderVarietyRecoveryV1({sourceRenderPlan:plan,sceneSelections:selections,historicalRenderPlans:[]}),/requires a BLOCK/u);
  assert.throws(()=>domain.projectRenderVarietyRecoveryV1({sourceRenderPlan:{...plan,varietyPolicy:{...plan.varietyPolicy,policyHash:"0".repeat(64)}},sceneSelections:selections,historicalRenderPlans:[]}),/policy|contentHash/u);
});

test("projection keeps earliest admissible uses, respects exact boundaries and removes no unrelated scene",()=>{
  const fixtures=Array.from({length:20},()=>templateOnly());
  for(const i of [0,2,8,16]) fixtures[i]=asset("a");
  fixtures[19]=asset("b");
  const {plan,selections}=renderPlan(fixtures);
  const result=domain.projectRenderVarietyRecoveryV1({sourceRenderPlan:plan,sceneSelections:selections,historicalRenderPlans:[]});
  assert.deepEqual(result.downgradedSceneIds,["scene-v1-000003","scene-v1-000017"]);
  assert.equal(result.derivedReport.decision,"PASS");
  for(const position of [1,9,20]) assert.deepEqual(result.sceneSelections[position-1],selections[position-1]);
});
test("derivatives retain family protection and unrelated historical penalties survive recovery",()=>{
  const parent={id:"parent",versionId:"parent-v1",sha256:"c".repeat(64)};
  const current=renderPlan([asset("a",parent),templateOnly(),asset("b",parent),asset("d")]);
  const history=renderPlan([asset("d")],{renderPlanId:"previous",productionRunId:"previous-run",status:"FROZEN"});
  const result=domain.projectRenderVarietyRecoveryV1({sourceRenderPlan:current.plan,sceneSelections:current.selections,
    historicalRenderPlans:[{renderPlan:history.plan,sceneSelections:history.selections}]});
  assert.deepEqual(result.downgradedSceneIds,["scene-v1-000003"]);
  assert.equal(result.derivedReport.decision,"PENALTY");
  assert.ok(result.derivedReport.findings.some(f=>f.reasonCode==="EXACT_VISUAL_PREVIOUS_PLAN"));
  assert.deepEqual(result.sceneSelections[0],current.selections[0]);
  assert.deepEqual(result.sceneSelections[3],current.selections[3]);
});

test("recovery refuses to remove unrelated secondary assets from an offending scene",()=>{
  const fixtures=Array.from({length:18},(_,i)=>i===15||i===17?asset("a"):templateOnly());
  const {plan,selections}=renderPlan(fixtures);
  const {schemaVersion:_schema,contentHash:_hash,...base}=plan;
  const source=createRenderPlanV1({...base,scenes:plan.scenes.map(scene=>scene.position!==18?scene:{...scene,assets:[...scene.assets,{
    usageSlot:"secondary",assetVersionId:"unrelated-version",assetSha256:"b".repeat(64),
    rightsDecisionId:"unrelated-rights",rightsDecisionHash:"c".repeat(64)}]})});
  assert.throws(()=>domain.projectRenderVarietyRecoveryV1({sourceRenderPlan:source,sceneSelections:selections,historicalRenderPlans:[]}),/single selected asset/u);
});
