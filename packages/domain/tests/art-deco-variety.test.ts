import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateArtDecoVariety } from '../../../scripts/evaluate-art-deco-variety.mjs';
test('real corrected Art deco storyboard runs the actual variety engine without invented image variants or Rights approvals',()=>{
 const report=evaluateArtDecoVariety();assert.equal(report.productionAuthority,false);assert.equal(report.compositions,126);assert.equal(report.panels,133);assert.equal(report.selectedImages,10);assert.equal(report.policy.policyVersion,'1.0.0');
 assert.ok(report.projections.every(p=>p.decision==='BLOCK'));assert.ok(report.projections.every(p=>p.scenes.length===126));assert.ok(report.projections[0]!.scenes.some(s=>s.findings.some(f=>f.reasonCode==='EXACT_VISUAL_PLAN_LIMIT')));
 assert.deepEqual(evaluateArtDecoVariety(),report);
});

import { createRenderPlanV1,createVarietyReviewSetV1,createEditorialReviewDecision,evaluateVarietyV1,verifyVarietyReviewV1,approvedVarietyPolicyV1,type RenderPlanV1,type SceneAssetSelectionV1,type EditorialReviewDecision } from '../src/index.js';
test('actual Art deco diagnostic repetitions have complete individually traced group coverage in a simulation, without production approval',()=>{
 const projected:{plan:RenderPlanV1;selections:readonly SceneAssetSelectionV1[]}[]=[];
 const diagnostic=evaluateArtDecoVariety((plan,_report,selections)=>projected.push({plan,selections}));
 assert.equal(projected.length,3);
 const counts:number[]=[];
 for(const [i,input] of projected.entries()){
  const {schemaVersion:_schema,contentHash:_hash,...source}=input.plan;
  const plan=createRenderPlanV1({...source,workspaceId:'10000000-0000-4000-8000-000000000001',channelProfileId:'10000000-0000-4000-8000-000000000002'});
  const report=evaluateVarietyV1({policy:approvedVarietyPolicyV1,renderPlan:plan,sceneSelections:input.selections,historicalRenderPlans:[]});
  const set=createVarietyReviewSetV1({id:`20000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`,dossierHash:'1'.repeat(64),storyboardHash:diagnostic.sourceSHA256,storyId:'TEST_ONLY_NOT_IMPORTED',renderPlan:plan,varietyReport:report});
  let history:readonly EditorialReviewDecision[]=[];
  for(const [j,p] of set.proposals.entries())history=[...history,createEditorialReviewDecision(set,history,{commandId:`30000000-0000-4000-8000-${String(i*1000+j+1).padStart(12,'0')}`,proposalId:p.id,dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:history.at(-1)?.hash??null,decision:'ACCEPT',reason:'SIMULATION ONLY: exact pedagogical comparisons, no actual OWNER decision.'},'40000000-0000-4000-8000-000000000001','2026-11-05T00:00:02.000Z')];
  const review=verifyVarietyReviewV1({set,history},plan,report,'TEST_ONLY_NOT_IMPORTED');
  assert.equal(new Set(review.set.proposals.flatMap(p=>p.varietyFindingHashes!)).size,report.findings.filter(f=>f.severity==='BLOCK').length);
  assert.equal(report.decision,'BLOCK');assert.equal(plan.status,'DRAFT');assert.equal(plan.varietyPolicy.thresholds.exactVisualPlanMaximumUses,2);
  counts.push(set.proposals.length);
 }
 assert.deepEqual(counts,[94,93,92]);assert.equal(diagnostic.productionAuthority,false);
});

import * as domain from '../src/index.js';
import { artDecoFreezeFixtures } from './helpers/art-deco-freeze-fixture.js';
test('complete 126-scene Art deco freeze with test-only Rights retains exact findings and all 94/93/92 individual reviews through durable roundtrip and real QC',()=>{
 for(const [i,input] of artDecoFreezeFixtures().entries()) {
  const frozen=domain.createRenderPlanFreezeV1(input);
  const durable=domain.serializeRenderPlanFreezeV1(frozen);
  const persisted=JSON.parse(JSON.stringify(durable));
  assert.ok(Buffer.byteLength(JSON.stringify(durable))<=524_288);
  console.log(JSON.stringify({projection:i,expandedBytes:Buffer.byteLength(JSON.stringify(frozen)),durableBytes:Buffer.byteLength(JSON.stringify(durable))}));
  const restored=domain.rehydrateRenderPlanFreezeV1(persisted);
  assert.deepEqual(restored.varietyReport,input.varietyReport);
  assert.deepEqual(restored.varietyReview,input.varietyReview);
  assert.equal(restored.sourceRenderPlan.scenes.length,126);
  // The diagnostic retains 133 panels and deduplicates two repeated image slots within a composition.
  assert.equal(restored.assets.length,131);
  assert.equal(restored.varietyReview!.history.length,[94,93,92][i]);
  assert.equal(domain.validateRenderPlanFreezeV1({freeze:restored,persistedUsageLedgerEntries:restored.expectedUsageLedgerEntries}).verdict,'PASS');
 }
});
