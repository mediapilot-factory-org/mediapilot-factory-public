import * as domain from '../../src/index.js';
import { evaluateArtDecoVariety } from '../../../../scripts/evaluate-art-deco-variety.mjs';

// Synthetic licenses and actors exist only in this offline test. Images, scenes,
// timing, panels and default Variety policy are taken unchanged from the dossier.
export function artDecoFreezeFixtures() {
 const workspaceId='10000000-0000-4000-8000-000000000001',channelProfileId='10000000-0000-4000-8000-000000000002';
 const at='2026-11-05T00:00:00.000Z';
 const profile=domain.validateRightsSourceProfileV1({schemaVersion:'rights-source-profile.v1',profileId:'TEST_ONLY_LICENSE',profileVersion:'1.0.0',workspaceId,scope:'WORKSPACE',channelProfileId:null,sourceCategory:'LICENSED_LIBRARY',status:'VALIDATED',defaultDecision:'ALLOW',requiredEvidenceKinds:['LICENSE_MANIFEST'],requiredProvenanceFields:['source'],restrictions:[],validatedBy:'TEST_ONLY_OWNER',validatedAt:at,validFrom:at,validUntil:null});
 const policy=domain.publishRightsPolicyV1({schemaVersion:'rights-policy.v1',policyId:'TEST_ONLY_POLICY',policyVersion:'1.0.0',workspaceId,status:'PUBLISHED',sourceProfiles:[profile],decisionPriority:['EXPLICIT_BLOCK','HUMAN_ASSET_VERSION','CHANNEL','WORKSPACE'],humanReviewCategories:domain.rightsHumanReviewCategories,publishedBy:'TEST_ONLY_OWNER',publishedAt:at});
 const projected:{plan:domain.RenderPlanV1;selections:readonly domain.SceneAssetSelectionV1[]}[]=[];
 const diagnostic=evaluateArtDecoVariety((plan,_report,selections)=>projected.push({plan,selections}));
 return projected.map((input,i)=>{
  const rights=new Map<string,domain.RightsDecisionV1>();
  const assetIds=new Map(input.selections.map(s=>[s.asset!.assetVersionId,s.asset!.assetId]));
  for(const planAsset of input.plan.scenes.flatMap(s=>s.assets)) {
   if(rights.has(planAsset.assetVersionId))continue;
   const assetId=assetIds.get(planAsset.assetVersionId)??planAsset.assetVersionId.slice('NOT_ADMITTED:'.length);
   const asset=domain.createAsset({id:assetId,workspaceId,assetType:'IMAGE',title:'TEST ONLY licensed original',metadata:{objectKey:`workspaces/${workspaceId}/assets/${assetId}`,mimeType:'image/png',sizeBytes:1024,sha256:planAsset.assetSha256,dimensions:{width:1920,height:1080},durationMs:null},provenance:{source:{status:'KNOWN',value:'TEST ONLY LICENSE'},sourceUrl:{status:'KNOWN',value:'https://example.test/license'},sourceIdentifier:{status:'KNOWN',value:assetId},occurredAt:{status:'KNOWN',value:new Date(at)},author:{status:'KNOWN',value:'TEST ONLY AUTHOR'}},createdAt:new Date(at)});
   const decision=domain.evaluateAssetRightsV1({decisionId:'TEST_ONLY_RIGHTS:'+assetId,assetVersionId:planAsset.assetVersionId,asset,sourceCategory:'LICENSED_LIBRARY',policy,workspaceSourceProfileId:profile.profileId,channelSourceProfileId:null,evidence:[{evidenceId:'TEST_ONLY_LICENSE:'+assetId,assetVersionId:planAsset.assetVersionId,evidenceKind:'LICENSE_MANIFEST',contentHash:'9'.repeat(64),evidenceObjectKey:`workspaces/${workspaceId}/rights/${assetId}`,status:'VERIFIED',verifiedAt:at,validFrom:at,validUntil:null}],humanDecision:null,parentDecisions:[],context:{workspaceId,channelProfileId,usePurpose:'RENDER_PLAN_FREEZE',useContext:{platform:'YOUTUBE',territory:'EU',transformations:[],attributionApplied:true},evaluatedAt:at}});
   rights.set(planAsset.assetVersionId,decision);
  }
  const {schemaVersion:_schema,contentHash:_hash,...source}=input.plan;
  const plan=domain.createRenderPlanV1({...source,workspaceId,channelProfileId,status:'VALIDATED',validatedAt:'2026-11-05T00:00:01.000Z',scenes:input.plan.scenes.map(s=>({...s,assets:s.assets.map(a=>({...a,rightsDecisionId:rights.get(a.assetVersionId)!.decisionId,rightsDecisionHash:rights.get(a.assetVersionId)!.decisionHash}))}))});
  const selections=input.selections.map(s=>({...s,asset:{...s.asset!,rightsDecisionId:rights.get(s.asset!.assetVersionId)!.decisionId,rightsDecisionHash:rights.get(s.asset!.assetVersionId)!.decisionHash}}));
  const assets=plan.scenes.flatMap(s=>s.assets.map(a=>({sceneId:s.sceneId,usageSlot:a.usageSlot,assetId:rights.get(a.assetVersionId)!.assetId,assetVersionId:a.assetVersionId,assetSha256:a.assetSha256,rightsDecision:rights.get(a.assetVersionId)!,derivative:null})));
  const report=domain.evaluateVarietyV1({policy:domain.approvedVarietyPolicyV1,renderPlan:plan,sceneSelections:selections,historicalRenderPlans:[]});
  const set=domain.createVarietyReviewSetV1({id:`20000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`,dossierHash:'1'.repeat(64),storyboardHash:diagnostic.sourceSHA256,storyId:'TEST_ONLY_NOT_IMPORTED',renderPlan:plan,varietyReport:report});
  let history:readonly domain.EditorialReviewDecision[]=[];
  for(const [j,p] of set.proposals.entries())history=[...history,domain.createEditorialReviewDecision(set,history,{commandId:`30000000-0000-4000-8000-${String(i*1000+j+1).padStart(12,'0')}`,proposalId:p.id,dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:history.at(-1)?.hash??null,decision:'ACCEPT',reason:'SIMULATION ONLY: exact pedagogical comparison, no actual OWNER decision.'},'40000000-0000-4000-8000-000000000001','2026-11-05T00:00:02.000Z')];
  return {sourceRenderPlan:plan,varietyReport:report,sceneSelections:selections,historicalRenderPlans:[],assets,storyId:'TEST_ONLY_NOT_IMPORTED',frozenAt:'2026-11-05T00:00:03.000Z',varietyReview:{set,history}};
 });
}
