import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { approvedVarietyPolicyV1, createRenderPlanV1, evaluateVarietyV1, type RenderPlanV1, type VarietyReportV1, type SceneAssetSelectionV1 } from '../packages/domain/src/index.js';

// Offline diagnostic only. Actual images/times; synthetic envelope identities are
// explicitly non-authoritative. No Rights admission, audio claim or provider call.
export function evaluateArtDecoVariety(onProjection?:(plan:RenderPlanV1,report:VarietyReportV1,selections:readonly SceneAssetSelectionV1[])=>void) {
 const source=new URL('../docs/fixtures/storyboard/storyboard.v2.json',import.meta.url);
 const bytes=readFileSync(source), storyboard=JSON.parse(bytes.toString('utf8'));
 type Shot={assetId:string;imageSHA256:string;startMs:number;endMs:number;frame:string;cropNormalizedXYWH:number[]};
 const compositions:{unit:string;startMs:number;endMs:number;shots:Shot[]}[]=[];
 for(const unit of storyboard.units){const groups=new Map<string,Shot[]>();for(const shot of unit.shots as Shot[]){const key=shot.startMs+':'+shot.endMs;groups.set(key,[...(groups.get(key)??[]),shot]);}for(const shots of groups.values())compositions.push({unit:unit.unit,startMs:shots[0]!.startMs,endMs:shots[0]!.endMs,shots});}
 const h=(s:string)=>createHash('sha256').update(s).digest('hex');
 const policy=approvedVarietyPolicyV1;
 // Each secondary panel is evaluated as primary in an additional projection;
 // same composition/time/index, never a fake derivative or an extra scene.
 const projections=Array.from({length:Math.max(...compositions.map(c=>c.shots.length))},(_,slot)=>{
  const selections:SceneAssetSelectionV1[]=compositions.map((c,i)=>{const shot=c.shots[Math.min(slot,c.shots.length-1)]!;return {sceneId:'diagnostic-scene-'+(i+1),outcome:'ASSET',reasonCode:null,asset:{assetId:shot.assetId,assetVersionId:'NOT_ADMITTED:'+shot.assetId,assetSha256:shot.imageSHA256,rightsDecisionId:'NOT_ADMITTED',rightsDecisionHash:h('NOT_ADMITTED'),derivativeParent:null}};});
  const plan=createRenderPlanV1({renderPlanId:'diagnostic-art-deco-v2-panel-'+slot,workspaceId:'DIAGNOSTIC',channelProfileId:'DIAGNOSTIC',productionRunId:'NO_PRODUCTION_RUN',versionNumber:1,status:'DRAFT',scriptVersionId:'NOT_IMPORTED',scriptContentHash:storyboard.scriptOutputHash,
   audioMaster:{generationId:'NO_AUDIO_GENERATION',artifactId:'NO_AUDIO_ARTIFACT',artifactSha256:h('NO_AUDIO_ESTIMATED_TIMING_ONLY'),durationMs:storyboard.timing.totalMs},
   narrativeTiming:{timingId:'ESTIMATE_NOT_AUDIO',timingHash:h(JSON.stringify(compositions.map(c=>[c.startMs,c.endMs]))),scriptVersionId:'NOT_IMPORTED',generationId:'NO_AUDIO_GENERATION',artifactId:'NO_AUDIO_ARTIFACT',durationMs:storyboard.timing.totalMs,units:compositions.map((c,i)=>({scriptUnitId:'diagnostic-unit-'+(i+1),position:i+1,startMs:c.startMs,endMs:c.endMs}))},
   templateVersion:{templateVersionId:'DIAGNOSTIC_NOT_A_RUNTIME_TEMPLATE',templateVersion:'1.0.0',contentHash:h('DIAGNOSTIC')},varietyPolicy:{policyVersion:policy.policyVersion,policyHash:policy.contentHash,thresholds:policy.thresholds},
   scenes:compositions.map((c,i)=>({sceneId:selections[i]!.sceneId,position:i+1,startMs:c.startMs,endMs:c.endMs,durationMs:c.endMs-c.startMs,narrativeUnitIds:['diagnostic-unit-'+(i+1)],layoutId:null,assets:c.shots.map((s,j)=>({usageSlot:'panel-'+j,assetVersionId:'NOT_ADMITTED:'+s.assetId,assetSha256:s.imageSHA256,rightsDecisionId:'NOT_ADMITTED',rightsDecisionHash:h('NOT_ADMITTED')})).filter((s,j,a)=>a.findIndex(x=>x.assetVersionId===s.assetVersionId)===j)})),createdAt:'2026-11-05T00:00:00.000Z',validatedAt:null,frozenAt:null,supersededAt:null});
  const report=evaluateVarietyV1({policy,renderPlan:plan,sceneSelections:selections,historicalRenderPlans:[]});
  onProjection?.(plan,report,selections);
  return {panelProjection:slot,renderPlanHash:plan.contentHash,reportHash:report.contentHash,decision:report.decision,
   counts:Object.fromEntries(['PASS','PENALTY','BLOCK'].map(decision=>[decision,compositions.filter((_,i)=>{const f=report.findings.filter(f=>f.scenePosition===i+1);return decision==='BLOCK'?f.some(f=>f.severity==='BLOCK'):decision==='PENALTY'?f.some(f=>f.severity==='PENALTY')&&!f.some(f=>f.severity==='BLOCK'):!f.some(f=>f.severity==='BLOCK'||f.severity==='PENALTY');}).length])),
   scenes:compositions.map((c,i)=>({sceneId:selections[i]!.sceneId,unit:c.unit,startMs:c.startMs,endMs:c.endMs,assetId:selections[i]!.asset!.assetId,imageSHA256:selections[i]!.asset!.assetSha256,findings:report.findings.filter(f=>f.scenePosition===i+1)}))};
 });
 return {schemaVersion:'art-deco-variety-diagnostic.v1',productionAuthority:false,sourceSHA256:h(bytes.toString('utf8')),policy,scope:'126 chronological compositions, unchanged exact image bytes; all simultaneous panel positions projected separately. No audio, Rights admission, cross-video history or work-family lineage claimed.',compositions:compositions.length,panels:compositions.reduce((n,c)=>n+c.shots.length,0),selectedImages:new Set(compositions.flatMap(c=>c.shots.map(s=>s.imageSHA256))).size,projections};
}

if(process.argv[1]?.endsWith('evaluate-art-deco-variety.mts')) process.stdout.write(JSON.stringify(evaluateArtDecoVariety())+'\n');
