import { createHash } from "node:crypto";
import { editorialReviewFailure, parseEditorialReviewSet, verifyEditorialReviewHistory,
  type EditorialReviewDecision, type EditorialReviewSet } from "../editorial-review/editorial-review.js";
import { createRenderPlanV1, type RenderPlanV1 } from "../render-plan/render-plan.js";
import { rehydrateVarietyReportV1, type VarietyFindingV1, type VarietyReportV1 } from "./variety-policy.js";

export interface VarietyEditorialReviewV1 {
  readonly set: EditorialReviewSet;
  readonly history: readonly EditorialReviewDecision[];
}
const reasons=new Set(["EXACT_VISUAL_NEARBY","VISUAL_FAMILY_NEARBY","EXACT_VISUAL_PLAN_LIMIT","VISUAL_FAMILY_PLAN_LIMIT"]);
function canonical(value:unknown):string {
  if(Array.isArray(value))return `[${value.map(canonical).join(",")}]`;
  if(value && typeof value==="object")return `{${Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>`${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value) as string;
}
export function varietyFindingHashV1(finding:VarietyFindingV1):string {
  return createHash("sha256").update(canonical(finding),"utf8").digest("hex");
}
export function createVarietyReviewSetV1(input:Readonly<{id:string;dossierHash:string;storyboardHash:string;storyId:string;renderPlan:RenderPlanV1;varietyReport:VarietyReportV1}>):EditorialReviewSet {
  const report=rehydrateVarietyReportV1(input.varietyReport);
  const scenes=new Map<string,VarietyFindingV1[]>();
  for(const finding of report.findings) if(finding.severity==="BLOCK") {
    if(!reasons.has(finding.reasonCode)) return editorialReviewFailure("EDITORIAL_REVIEW_TARGET_MISMATCH");
    const group=scenes.get(finding.sceneId)??[];group.push(finding);scenes.set(finding.sceneId,group);
  }
  const set=parseEditorialReviewSet({id:input.id,workspaceId:input.renderPlan.workspaceId,channelProfileId:input.renderPlan.channelProfileId,dossierHash:input.dossierHash,storyboardHash:input.storyboardHash,
    variety:{schemaVersion:"variety-editorial-target.v1",storyId:input.storyId,scriptVersionId:input.renderPlan.scriptVersionId,renderPlanContentHash:input.renderPlan.contentHash,varietyReportContentHash:report.contentHash,policyHash:report.policy.policyHash},
    proposals:[...scenes].map(([sceneId,findings],i)=>({id:"variety-"+(i+1),kind:"JUSTIFICATION",title:"Répétitions de la scène "+sceneId,
      detail:findings.map(f=>JSON.stringify(f)).join("\n"),advice:"REVIEW",adviceSource:"Rapport de variété original "+report.contentHash,varietyFindingHashes:findings.map(varietyFindingHashV1)}))});
  assertTarget(set,input.renderPlan,report,input.storyId);
  return set;
}
function assertTarget(set:EditorialReviewSet,plan:RenderPlanV1,report:VarietyReportV1,storyId:string):void {
  const {schemaVersion:_schema,contentHash,...planInput}=plan;
  const target=set.variety;
  if(!target || createRenderPlanV1(planInput).contentHash!==contentHash || set.workspaceId!==plan.workspaceId || set.channelProfileId!==plan.channelProfileId ||
    target.storyId!==storyId || target.scriptVersionId!==plan.scriptVersionId || target.renderPlanContentHash!==contentHash ||
    target.varietyReportContentHash!==report.contentHash || target.policyHash!==report.policy.policyHash || target.policyHash!==plan.varietyPolicy.policyHash ||
    report.renderPlan.contentHash!==contentHash || report.renderPlan.workspaceId!==plan.workspaceId || report.renderPlan.channelProfileId!==plan.channelProfileId) return editorialReviewFailure("EDITORIAL_REVIEW_TARGET_MISMATCH");
}
/** Admission of individually covered findings, never a mutation or replacement of the motor report. */
export function verifyVarietyReviewV1(value:VarietyEditorialReviewV1,plan:RenderPlanV1,rawReport:VarietyReportV1,storyId:string):VarietyEditorialReviewV1 {
  if(!value || Object.keys(value).sort().join(",")!=="history,set") return editorialReviewFailure();
  const set=parseEditorialReviewSet(value.set),history=verifyEditorialReviewHistory(set,value.history),report=rehydrateVarietyReportV1(rawReport);
  assertTarget(set,plan,report,storyId);
  return verifyVarietyReviewReportV1({set,history},report,storyId,plan.scriptVersionId);
}
/** Rehydrate retained approval evidence; callers with a plan additionally verify its canonical identity. */
export function verifyVarietyReviewReportV1(value:VarietyEditorialReviewV1,rawReport:VarietyReportV1,storyId:string,scriptVersionId:string):VarietyEditorialReviewV1 {
  if(!value || Object.keys(value).sort().join(",")!=="history,set") return editorialReviewFailure();
  const set=parseEditorialReviewSet(value.set),history=verifyEditorialReviewHistory(set,value.history),report=rehydrateVarietyReportV1(rawReport);
  const t=set.variety;
  if(!t || t.storyId!==storyId || t.scriptVersionId!==scriptVersionId || set.workspaceId!==report.renderPlan.workspaceId || set.channelProfileId!==report.renderPlan.channelProfileId || t.renderPlanContentHash!==report.renderPlan.contentHash || t.varietyReportContentHash!==report.contentHash || t.policyHash!==report.policy.policyHash) return editorialReviewFailure("EDITORIAL_REVIEW_TARGET_MISMATCH");
  const findings=new Map(report.findings.filter(f=>f.severity==="BLOCK").map(f=>[varietyFindingHashV1(f),f]));
  const covered=new Set<string>();
  for(const p of set.proposals) {
    const latest=history.filter(d=>d.proposalId===p.id).at(-1);
    if(latest?.decision!=="ACCEPT") return editorialReviewFailure("EDITORIAL_REVIEW_TARGET_MISMATCH");
    for(const hash of p.varietyFindingHashes??[]) {
      const f=findings.get(hash);
      if(!f || !reasons.has(f.reasonCode) || covered.has(hash)) return editorialReviewFailure("EDITORIAL_REVIEW_TARGET_MISMATCH");
      covered.add(hash);
    }
  }
  if(!findings.size || covered.size!==findings.size) return editorialReviewFailure("EDITORIAL_REVIEW_TARGET_MISMATCH");
  return Object.freeze({set,history});
}
