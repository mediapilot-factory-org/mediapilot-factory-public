import { validateExactRenderPlanAuthority } from "./build-render-plan-step-handler.js";
import { createHash } from "node:crypto";
import { approvedVarietyPolicyV1, createRenderPlanFreezeV1, DomainError,
  projectRenderVarietyRecoveryV1, rehydrateVarietyReportV1,
  evaluateVarietyV1, verifyVarietyReviewV1, verifyVarietyReviewReportV1, type VarietyEditorialReviewV1,
  type EditorialReviewSet, type RenderPlanV1, type VarietyReportV1 } from "@mediapilot/domain";
import { canonicalizeJsonValue } from "../prompt/prompt-content-hash.js";
import { buildRenderPlanSourceV1, type ReadyRenderPlanBuildAuthority } from "./build-render-plan-source.js";
import type { ResolvedRenderPlanAssetAuthority, RenderPipelineRuntimeAuthority } from "./render-pipeline-authority.js";

export interface AuthorizeRenderVarietyRecoveryInput {
  reviewSetId?: string;
  workspaceId: string; workflowRunId: string; stepRunId: string;
  expectedVersion: number; sourceSnapshotHash: string;
  requestedBy: string; correlationId: string; reason: string; now: Date;
}
export interface RenderVarietyRecoveryEvidenceV1 {
  varietyReview?: VarietyEditorialReviewV1;
  schemaVersion: "render-variety-recovery.v1";
  scope: "S10BIS_019_RENDER_VARIETY_RECOVERY";
  workspaceId: string; workflowRunId: string; productionRunId: string;
  channelProfileId: string; storyId: string; buildStepRunId: string;
  sourceStepRunId: string; sourceSnapshotHash: string;
  scriptVersionId: string; scriptOutputHash: string; correlationId: string;
  originalStepVersion: number; nextAttemptNumber: number; nextManualRetryCount: number;
  approvedBy: string; approvedAt: string; reason: string; requestHash: string;
  sourceResolvedHash: string; projectedResolvedHash: string;
  sourceRenderPlanHash: string; projectedRenderPlanHash: string;
  originalReport: VarietyReportV1; derivedReport: VarietyReportV1;
  downgradedSceneIds: readonly string[];
  expectedFreezeIdentity: string; expectedFreezeHash: string; evidenceHash: string;
}

export interface PrepareVarietyReviewInput extends AuthorizeRenderVarietyRecoveryInput {
  reviewSetId: string; dossierHash: string; storyboardHash: string;
}
export interface RenderVarietyRecoveryRepository {
  prepareReview?(input:PrepareVarietyReviewInput):Promise<{status:"CREATED"|"EXISTING";set:EditorialReviewSet}>;
  authorize(input: AuthorizeRenderVarietyRecoveryInput): Promise<Readonly<RenderVarietyRecoveryEvidenceV1>>;
}
export function hashRenderRecoveryValueV1(value: unknown): string {
  return createHash("sha256").update(canonicalizeJsonValue(value),"utf8").digest("hex");
}
function invalid(message: string): never {
  throw new DomainError("RENDER_VARIETY_RECOVERY_INVALID",message);
}
export function assertRenderVarietyRecoveryRequestV1(input: AuthorizeRenderVarietyRecoveryInput): void {
  for(const value of [input.workspaceId,input.workflowRunId,input.stepRunId,input.requestedBy,input.correlationId]) {
    if(typeof value!=="string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value)) invalid("Recovery IDs must be canonical UUIDs.");
  }
  if(input.reviewSetId!==undefined && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(input.reviewSetId)) invalid("Review set ID must be a canonical UUID.");
  if(!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<1 ||
    typeof input.sourceSnapshotHash!=="string" || !/^[0-9a-f]{64}$/u.test(input.sourceSnapshotHash) || typeof input.reason!=="string" ||
    input.reason.trim()!==input.reason || input.reason.length<1 || input.reason.length>1024 ||
    !(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) invalid("Recovery request is invalid.");
}
export function renderVarietyRecoveryRequestHashV1(input: AuthorizeRenderVarietyRecoveryInput): string {
  assertRenderVarietyRecoveryRequestV1(input);
  const {now:_now,...body}=input;
  return hashRenderRecoveryValueV1(body);
}
function projectedAssets(raw: ResolvedRenderPlanAssetAuthority, projection: ReturnType<typeof projectRenderVarietyRecoveryV1>): ResolvedRenderPlanAssetAuthority {
  const removed=new Set(projection.downgradedSceneIds);
  return Object.freeze({resolvedAt:raw.resolvedAt,scenes:projection.renderPlan.scenes,
    sceneSelections:projection.sceneSelections,assets:Object.freeze(raw.assets.filter(asset=>!removed.has(asset.sceneId)))});
}
export function createRenderVarietyRecoveryEvidenceV1(input: AuthorizeRenderVarietyRecoveryInput,
  authority: ReadyRenderPlanBuildAuthority, sourceStepRunId: string, suppliedReview?:VarietyEditorialReviewV1): Readonly<RenderVarietyRecoveryEvidenceV1> {
  validateExactRenderPlanAuthority(authority);
  const requestHash=renderVarietyRecoveryRequestHashV1(input);
  const source=buildRenderPlanSourceV1(authority);
  const report=evaluateVarietyV1({policy:approvedVarietyPolicyV1,renderPlan:source,sceneSelections:authority.resolvedAssets.sceneSelections,historicalRenderPlans:authority.historicalRenderPlans});
  const varietyReview=suppliedReview===undefined?undefined:verifyVarietyReviewV1(suppliedReview,source,report,authority.runtime.storyId);
  if((input.reviewSetId!==undefined)!==(varietyReview!==undefined) || (varietyReview && input.reviewSetId!==varietyReview.set.id)) invalid("Recovery requires the exact requested durable review.");
  const projection=varietyReview===undefined?projectRenderVarietyRecoveryV1({sourceRenderPlan:source,
    sceneSelections:authority.resolvedAssets.sceneSelections,historicalRenderPlans:authority.historicalRenderPlans}):
    {renderPlan:source,sceneSelections:authority.resolvedAssets.sceneSelections,originalReport:report,derivedReport:report,downgradedSceneIds:[]};
  const resolved=varietyReview===undefined?projectedAssets(authority.resolvedAssets,projection):authority.resolvedAssets;
  const freeze=createRenderPlanFreezeV1({sourceRenderPlan:projection.renderPlan,varietyReport:projection.derivedReport,
    ...(varietyReview===undefined?{}:{varietyReview}),
    sceneSelections:resolved.sceneSelections,historicalRenderPlans:authority.historicalRenderPlans,
    assets:resolved.assets,storyId:authority.runtime.storyId,frozenAt:varietyReview===undefined?resolved.resolvedAt:input.now.toISOString()});
  const r=authority.runtime;
  if(r.workspaceId!==input.workspaceId || r.workflowRunId!==input.workflowRunId ||
    r.stepRunId!==input.stepRunId || r.correlationId!==input.correlationId) invalid("Recovery runtime scope mismatch.");
  const body={schemaVersion:"render-variety-recovery.v1" as const,scope:"S10BIS_019_RENDER_VARIETY_RECOVERY" as const,
    ...(varietyReview===undefined?{}:{varietyReview}),
    workspaceId:r.workspaceId,workflowRunId:r.workflowRunId,productionRunId:r.productionRunId,
    channelProfileId:r.channelProfileId,storyId:r.storyId,buildStepRunId:r.stepRunId,
    sourceStepRunId,sourceSnapshotHash:input.sourceSnapshotHash,scriptVersionId:authority.script.id,
    scriptOutputHash:authority.script.outputHash,correlationId:r.correlationId,
    originalStepVersion:input.expectedVersion,nextAttemptNumber:2,nextManualRetryCount:1,
    approvedBy:input.requestedBy,approvedAt:input.now.toISOString(),reason:input.reason,requestHash,
    sourceResolvedHash:hashRenderRecoveryValueV1(authority.resolvedAssets),projectedResolvedHash:hashRenderRecoveryValueV1(resolved),
    sourceRenderPlanHash:source.contentHash,projectedRenderPlanHash:projection.renderPlan.contentHash,
    originalReport:projection.originalReport,derivedReport:projection.derivedReport,downgradedSceneIds:projection.downgradedSceneIds,
    expectedFreezeIdentity:freeze.freezeIdentity,expectedFreezeHash:freeze.freezeContentHash};
  return Object.freeze({...body,evidenceHash:hashRenderRecoveryValueV1(body)});
}
const evidenceKeys = ["schemaVersion","scope","workspaceId","workflowRunId","productionRunId","channelProfileId",
  "storyId","buildStepRunId","sourceStepRunId","sourceSnapshotHash","scriptVersionId","scriptOutputHash","correlationId",
  "originalStepVersion","nextAttemptNumber","nextManualRetryCount","approvedBy","approvedAt","reason","requestHash",
  "sourceResolvedHash","projectedResolvedHash","sourceRenderPlanHash","projectedRenderPlanHash","originalReport",
  "derivedReport","downgradedSceneIds","expectedFreezeIdentity","expectedFreezeHash","evidenceHash"].sort();
export function rehydrateRenderVarietyRecoveryEvidenceV1(value: unknown): Readonly<RenderVarietyRecoveryEvidenceV1> {
  if(value===null || typeof value!=="object" || Array.isArray(value)) invalid("Recovery evidence must be an object.");
  const raw=value as Record<string,unknown>;
  if(canonicalizeJsonValue(Object.keys(raw).sort())!==canonicalizeJsonValue([...evidenceKeys,...(Object.hasOwn(raw,"varietyReview")?["varietyReview"]:[])].sort())) invalid("Recovery evidence fields are invalid.");
  const {evidenceHash,...body}=raw;
  if(evidenceHash!==hashRenderRecoveryValueV1(body)) invalid("Recovery evidence hash diverges.");
  const e=raw as unknown as RenderVarietyRecoveryEvidenceV1;
  if(e.schemaVersion!=="render-variety-recovery.v1"||e.scope!=="S10BIS_019_RENDER_VARIETY_RECOVERY"||
    e.nextAttemptNumber!==2||e.nextManualRetryCount!==1) invalid("Recovery evidence scope is invalid.");
  assertRenderVarietyRecoveryRequestV1({workspaceId:e.workspaceId,workflowRunId:e.workflowRunId,stepRunId:e.buildStepRunId,
    ...(e.varietyReview===undefined?{}:{reviewSetId:e.varietyReview.set.id}),
    expectedVersion:e.originalStepVersion,sourceSnapshotHash:e.sourceSnapshotHash,requestedBy:e.approvedBy,
    correlationId:e.correlationId,reason:e.reason,now:new Date(e.approvedAt)});
  if(new Date(e.approvedAt).toISOString()!==e.approvedAt) invalid("Recovery approval time is not canonical.");
  if(renderVarietyRecoveryRequestHashV1({workspaceId:e.workspaceId,workflowRunId:e.workflowRunId,stepRunId:e.buildStepRunId,
    ...(e.varietyReview===undefined?{}:{reviewSetId:e.varietyReview.set.id}),
    expectedVersion:e.originalStepVersion,sourceSnapshotHash:e.sourceSnapshotHash,requestedBy:e.approvedBy,
    correlationId:e.correlationId,reason:e.reason,now:new Date(e.approvedAt)})!==e.requestHash) {
    invalid("Recovery request hash diverges from the retained approval.");
  }

  const original=rehydrateVarietyReportV1(e.originalReport),derived=rehydrateVarietyReportV1(e.derivedReport);
  if(original.decision!=="BLOCK"||(e.varietyReview===undefined && derived.decision==="BLOCK")||original.policy.policyHash!==approvedVarietyPolicyV1.contentHash||
    derived.policy.policyHash!==approvedVarietyPolicyV1.contentHash || original.renderPlan.contentHash!==e.sourceRenderPlanHash ||
    derived.renderPlan.contentHash!==e.projectedRenderPlanHash ||
    canonicalizeJsonValue(original.historicalCorpus)!==canonicalizeJsonValue(derived.historicalCorpus)) invalid("Recovery report authority is invalid.");
  if(!Array.isArray(e.downgradedSceneIds)||(e.varietyReview===undefined?e.downgradedSceneIds.length===0:e.downgradedSceneIds.length!==0) ||
    new Set(e.downgradedSceneIds).size!==e.downgradedSceneIds.length) invalid("Recovery downgrade list is invalid.");
  for(const key of ["requestHash","sourceResolvedHash","projectedResolvedHash","sourceRenderPlanHash","projectedRenderPlanHash","expectedFreezeIdentity","expectedFreezeHash"]) {
    if(typeof raw[key]!=="string"||!/^[0-9a-f]{64}$/u.test(raw[key] as string)) invalid("Recovery evidence contains an invalid hash.");
  }
  if(e.varietyReview!==undefined) {
    verifyVarietyReviewReportV1(e.varietyReview,original,e.storyId,e.scriptVersionId);
    if(original.contentHash!==derived.contentHash || e.sourceResolvedHash!==e.projectedResolvedHash || e.sourceRenderPlanHash!==e.projectedRenderPlanHash) invalid("Pedagogical admission cannot replace the original report or images.");
  }
  return Object.freeze({...e,originalReport:original,derivedReport:derived,downgradedSceneIds:Object.freeze([...e.downgradedSceneIds])});
}

export function applyRecordedRenderVarietyRecoveryV1(evidence: RenderVarietyRecoveryEvidenceV1,
  source: RenderPlanV1, raw: ResolvedRenderPlanAssetAuthority): ResolvedRenderPlanAssetAuthority {
  const e=rehydrateRenderVarietyRecoveryEvidenceV1(evidence);
  if(source.contentHash!==e.sourceRenderPlanHash || hashRenderRecoveryValueV1(raw)!==e.sourceResolvedHash ||
    source.workspaceId!==e.workspaceId || source.productionRunId!==e.productionRunId ||
    source.channelProfileId!==e.channelProfileId || source.scriptVersionId!==e.scriptVersionId ||
    source.scriptContentHash!==e.scriptOutputHash) invalid("Recovery source graph diverges.");
  if(e.varietyReview!==undefined) {
    verifyVarietyReviewV1(e.varietyReview,source,e.originalReport,e.storyId);
    return raw;
  }
  // Local blocking rules do not depend on history. Historical penalties remain in the
  // retained reports and ordinary build/freeze validation; they are never discarded.
  const projection=projectRenderVarietyRecoveryV1({sourceRenderPlan:source,sceneSelections:raw.sceneSelections,historicalRenderPlans:[]});
  const localBlocks=(report:VarietyReportV1)=>report.findings.filter(finding=>finding.severity==="BLOCK");
  const projected=projectedAssets(raw,projection);
  if(canonicalizeJsonValue(projection.downgradedSceneIds)!==canonicalizeJsonValue(e.downgradedSceneIds)||
    projection.renderPlan.contentHash!==e.projectedRenderPlanHash || hashRenderRecoveryValueV1(projected)!==e.projectedResolvedHash ||
    canonicalizeJsonValue(localBlocks(projection.originalReport))!==canonicalizeJsonValue(localBlocks(e.originalReport)) ||
    canonicalizeJsonValue(projection.originalReport.evaluatedScenes)!==canonicalizeJsonValue(e.originalReport.evaluatedScenes) ||
    canonicalizeJsonValue(projection.derivedReport.evaluatedScenes)!==canonicalizeJsonValue(e.derivedReport.evaluatedScenes)) {
    invalid("Recovery projection is not the exact approved minimal duplicate correction.");
  }
  return projected;
}
