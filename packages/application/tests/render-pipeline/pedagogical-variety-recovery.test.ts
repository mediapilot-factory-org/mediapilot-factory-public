import assert from "node:assert/strict";
import test from "node:test";
import { createEditorialReviewDecision, createVarietyReviewSetV1, evaluateVarietyV1, approvedVarietyPolicyV1, createNarrativeTiming, computeNarrativeTimingContentHashV1, createTemplateVersionV1, type EditorialReviewDecision } from "@mediapilot/domain";
import { buildRenderPlanSourceV1, createRenderVarietyRecoveryEvidenceV1, applyRecordedRenderVarietyRecoveryV1, rehydrateRenderVarietyRecoveryEvidenceV1, type ReadyRenderPlanBuildAuthority } from "../../src/index.js";
import { createCanonicalSubtitleBurnInput } from "../subtitle-burning-fixture.js";
import { pedagogicalFixture } from "../../../domain/tests/helpers/variety-editorial-fixture.js";

function fixture() {
 const f=pedagogicalFixture(true),old=createCanonicalSubtitleBurnInput();
 const {schemaVersion:_schema,contentHash:_hash,...templateInput}=old.templateVersion;
 const template=createTemplateVersionV1({...templateInput,workspaceId:f.plan.workspaceId,channelProfileId:f.plan.channelProfileId});
 const timingBase={...old.narrativeTiming,workspaceId:f.plan.workspaceId,scriptVersionId:f.plan.scriptVersionId,generationId:f.plan.audioMaster.generationId,artifactId:f.plan.audioMaster.artifactId,audioDurationMs:3000,units:old.narrativeTiming.units.map((u,i)=>({...u,scriptUnitId:"unit"+i,startMs:i*1000,endMs:(i+1)*1000,durationMs:1000}))};
 const timing=createNarrativeTiming({...timingBase,timingHash:computeNarrativeTimingContentHashV1(timingBase)});
 const runtime={workspaceId:f.plan.workspaceId,channelProfileId:f.plan.channelProfileId,storyId:"story",workflowRunId:"40000000-0000-4000-8000-000000000001",productionRunId:"40000000-0000-4000-8000-000000000002",stepRunId:"40000000-0000-4000-8000-000000000003",stepKey:"render.build_plan" as const,correlationId:"40000000-0000-4000-8000-000000000004",frozenStrategyVersionId:"strategy",frozenTemplateVersionId:template.templateVersionId,productionCreatedAt:"2026-11-05T00:00:00.000Z",workflowStatus:"RUNNING" as const,productionStatus:"RUNNING" as const};
 const authority:ReadyRenderPlanBuildAuthority={outcome:"READY_TO_BUILD",runtime,script:{id:f.plan.scriptVersionId,workspaceId:runtime.workspaceId,storyId:"story",status:"APPROVED",outputHash:f.plan.scriptContentHash,units:timing.units.map(u=>({id:u.scriptUnitId,position:u.position}))},audioMaster:{status:"READY",workspaceId:runtime.workspaceId,productionRunId:runtime.productionRunId,workflowRunId:runtime.workflowRunId,scriptVersionId:f.plan.scriptVersionId,generationId:timing.generationId,artifactId:timing.artifactId,artifactSha256:f.plan.audioMaster.artifactSha256,artifactObjectKey:"workspaces/audio.wav",artifactSizeBytes:100,durationMs:3000,voiceConfigVersion:"voice"},narrativeTiming:timing,template,resolvedAssets:{resolvedAt:"2026-11-05T00:00:01.000Z",scenes:f.plan.scenes,sceneSelections:f.selections,assets:f.assets},historicalRenderPlans:[]};
 const source=buildRenderPlanSourceV1(authority),report=evaluateVarietyV1({policy:approvedVarietyPolicyV1,renderPlan:source,sceneSelections:f.selections,historicalRenderPlans:[]});
 const set=createVarietyReviewSetV1({id:"50000000-0000-4000-8000-000000000001",dossierHash:"1".repeat(64),storyboardHash:"2".repeat(64),storyId:"story",renderPlan:source,varietyReport:report});
 let history:readonly EditorialReviewDecision[]=[];
 for(const [i,p] of set.proposals.entries())history=[...history,createEditorialReviewDecision(set,history,{commandId:`50000000-0000-4000-8000-${String(i+10).padStart(12,"0")}`,proposalId:p.id,dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:history.at(-1)?.hash??null,decision:"ACCEPT",reason:"Comparaison pédagogique examinée en groupe"},runtime.workspaceId,"2026-11-05T00:00:02.000Z")];
 const input={workspaceId:runtime.workspaceId,workflowRunId:runtime.workflowRunId,stepRunId:runtime.stepRunId,expectedVersion:2,sourceSnapshotHash:"3".repeat(64),requestedBy:runtime.workspaceId,correlationId:runtime.correlationId,reason:"Reprise avec les exceptions exactement approuvées",now:new Date("2026-11-05T00:00:04.000Z"),reviewSetId:set.id};
 return {authority,source,report,review:{set,history},input};
}
test("reviewed variety recovery retains every image and the original BLOCK report, with exact idempotent evidence",()=>{
 const f=fixture();
 const evidence=createRenderVarietyRecoveryEvidenceV1(f.input,f.authority,"40000000-0000-4000-8000-000000000005",f.review);
 assert.deepEqual(evidence.downgradedSceneIds,[]);
 assert.equal(evidence.originalReport.contentHash,f.report.contentHash);
 assert.equal(evidence.derivedReport.contentHash,f.report.contentHash);
 assert.equal(evidence.projectedRenderPlanHash,f.source.contentHash);
 assert.equal(rehydrateRenderVarietyRecoveryEvidenceV1(structuredClone(evidence)).evidenceHash,evidence.evidenceHash);
 assert.deepEqual(applyRecordedRenderVarietyRecoveryV1(evidence,f.source,f.authority.resolvedAssets),f.authority.resolvedAssets);
 assert.throws(()=>applyRecordedRenderVarietyRecoveryV1(evidence,{...f.source,contentHash:"0".repeat(64)},f.authority.resolvedAssets));
});
test("a pending pedagogical review never falls back silently to removing images",()=>{
 const f=fixture();
 assert.throws(()=>createRenderVarietyRecoveryEvidenceV1(f.input,f.authority,"40000000-0000-4000-8000-000000000005",{...f.review,history:[]}));
});
