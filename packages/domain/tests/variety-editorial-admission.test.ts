import assert from "node:assert/strict";
import test from "node:test";
import * as domain from "../src/index.js";
import type { RenderPlanV1 } from "../src/index.js";
import { pedagogicalFixture as fixture } from "./helpers/variety-editorial-fixture.js";
const id="10000000-0000-4000-8000-000000000001",channel="10000000-0000-4000-8000-000000000002",sha=(s:string)=>s.repeat(64);
test("exact individually traced pedagogical exceptions admit the original BLOCK report without changing thresholds",()=>{
 const f=fixture();const before=structuredClone(f.report);
 const admitted=domain.verifyVarietyReviewV1(f.review,f.plan,f.report,"story");
 assert.equal(admitted.history.length,f.review.set.proposals.length);
 assert.deepEqual(f.report,before);assert.equal(f.report.decision,"BLOCK");
 assert.equal(f.plan.varietyPolicy.thresholds.exactVisualPlanMaximumUses,2);
 const covered=admitted.set.proposals.flatMap(p=>p.varietyFindingHashes??[]);
 assert.equal(new Set(covered).size,f.report.findings.filter(f=>f.severity==="BLOCK").length);
});
test("partial, rejected, revised, tampered and foreign review evidence never admits remaining blocks",()=>{
 const f=fixture();
 assert.throws(()=>domain.verifyVarietyReviewV1({...f.review,history:f.review.history.slice(0,-1)},f.plan,f.report,"story"));
 const last=f.review.set.proposals.at(-1)!;
 const rejection=domain.createEditorialReviewDecision(f.review.set,f.review.history,{commandId:"30000000-0000-4000-8000-000000000001",proposalId:last.id,dossierHash:f.review.set.dossierHash,storyboardHash:f.review.set.storyboardHash,expectedHead:f.review.history.at(-1)!.hash,decision:"REJECT",reason:"Répétition non justifiée"},id,"2026-11-05T00:00:03.000Z");
 assert.throws(()=>domain.verifyVarietyReviewV1({...f.review,history:[...f.review.history,rejection]},f.plan,f.report,"story"));
 for(const change of [{workspaceId:channel},{channelProfileId:id},{contentHash:sha("0")},{scriptVersionId:"other"}]) assert.throws(()=>domain.verifyVarietyReviewV1(f.review,{...f.plan,...change} as RenderPlanV1,f.report,"story"));
 assert.throws(()=>domain.verifyVarietyReviewV1(f.review,f.plan,f.report,"other-story"));
 assert.throws(()=>domain.verifyVarietyReviewV1({...f.review,history:f.review.history.map((d,i)=>i?d:{...d,reason:"falsified"})},f.plan,f.report,"story"));
});

test("reviewed freeze retains original motor report and individual proof, validates QC and still refuses missing rights",()=>{
 const f=fixture(true);
 const input={sourceRenderPlan:f.plan,varietyReport:f.report,sceneSelections:f.selections,historicalRenderPlans:[],assets:f.assets,storyId:"story",frozenAt:"2026-11-05T00:00:03.000Z",varietyReview:f.review};
 const frozen=domain.createRenderPlanFreezeV1(input);
 assert.equal(frozen.varietyReport.decision,"BLOCK");assert.equal(frozen.varietyReport.contentHash,f.report.contentHash);
 assert.equal(frozen.varietyReview?.history.length,2);
 assert.equal(domain.rehydrateRenderPlanFreezeV1(structuredClone(frozen)).freezeContentHash,frozen.freezeContentHash);
 const validation=domain.validateRenderPlanFreezeV1({freeze:frozen,persistedUsageLedgerEntries:frozen.expectedUsageLedgerEntries});
 assert.equal(validation.verdict,"PASS");assert.equal(validation.validatorVersion,"2");assert.equal(domain.rehydrateRenderPlanValidationReportV1(validation).contentHash,validation.contentHash);
 assert.throws(()=>domain.createRenderPlanFreezeV1({...input,assets:[]}));
 assert.throws(()=>domain.createRenderPlanFreezeV1({...input,frozenAt:"2026-11-05T00:00:01.500Z"}),"a freeze cannot predate its OWNER decisions");
 const {varietyReview:_review,...withoutProof}=frozen;
 assert.throws(()=>domain.rehydrateRenderPlanFreezeV1(withoutProof));
});

test("pedagogical admission retains historical penalties as quality warnings",()=>{
 const f=fixture(true),{schemaVersion:_schema,contentHash:_hash,...p}=f.plan;
 const historical=domain.createRenderPlanV1({...p,renderPlanId:"historical",productionRunId:"historical-run",status:"FROZEN",createdAt:"2026-11-04T00:00:00.000Z",validatedAt:"2026-11-04T00:00:01.000Z",frozenAt:"2026-11-04T00:00:02.000Z"});
 const historyPlans=[{renderPlan:historical,sceneSelections:f.selections}];
 const report=domain.evaluateVarietyV1({policy:domain.approvedVarietyPolicyV1,renderPlan:f.plan,sceneSelections:f.selections,historicalRenderPlans:historyPlans});
 assert.ok(report.findings.some(f=>f.severity==="PENALTY"));
 const set=domain.createVarietyReviewSetV1({id:"60000000-0000-4000-8000-000000000001",dossierHash:sha("1"),storyboardHash:sha("2"),storyId:"story",renderPlan:f.plan,varietyReport:report});
 let history:readonly domain.EditorialReviewDecision[]=[];
 for(const [i,p] of set.proposals.entries())history=[...history,domain.createEditorialReviewDecision(set,history,{commandId:`60000000-0000-4000-8000-${String(i+10).padStart(12,"0")}`,proposalId:p.id,dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:history.at(-1)?.hash??null,decision:"ACCEPT",reason:"Pédagogie examinée, pénalités historiques conservées."},id,"2026-11-05T00:00:02.000Z")];
 const frozen=domain.createRenderPlanFreezeV1({sourceRenderPlan:f.plan,varietyReport:report,varietyReview:{set,history},sceneSelections:f.selections,historicalRenderPlans:historyPlans,assets:f.assets,storyId:"story",frozenAt:"2026-11-05T00:00:03.000Z"});
 const validation=domain.validateRenderPlanFreezeV1({freeze:frozen,persistedUsageLedgerEntries:frozen.expectedUsageLedgerEntries});
 assert.equal(validation.verdict,"PASS");assert.ok(validation.findings.some(f=>f.code==="VARIETY_PENALTY"&&f.severity==="WARNING"));
 assert.equal(frozen.varietyReport.contentHash,report.contentHash);
});
