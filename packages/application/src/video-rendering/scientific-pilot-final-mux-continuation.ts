import { DomainError } from "@mediapilot/domain";

export const scientificPilotFinalMuxContinuationAuthorityV1 = Object.freeze({
  workspaceId:"ac6d24a5-31d7-5a66-825c-6e9e8524b2a2",
  channelProfileId:"cc7deab2-22d3-5dc8-acab-33809a79dfd0",
  productionRunId:"3d891c59-797f-560c-917d-8a81f542a9a2",
  workflowRunId:"308d10af-e388-5632-b56d-1a443e3fcfaa",
  stepRunId:"05e425dc-b1c6-50b5-b098-5a3d97c171ee",
  scriptVersionId:"1fe85820-15a2-5f35-817b-de1b9d1f0396",
  scriptHash:"277a552f414deb497ad1cd4eec55c3d7ed616ebbb0f0fbc13afa7f2ee28005ef",
  requiredFixRevision:"74f95bc5deb85efed8a2b2e347e3a93a066ae77b",
  receiptId:"39a34ea9-ab60-54ad-9d1e-d60d5e1c2d5d",
  expectedVersion:7, canonicalDurationMs:289210, maxUses:1,
});
export interface ScientificPilotFinalMuxContinuationInput {
  workspaceId:string; workflowRunId:string; stepRunId:string; expectedVersion:number;
  requestedBy:string; correlationId:string; reason:string;
  sourceRevision:string; deploymentRevision:string; now:Date;
}
export interface ScientificPilotFinalMuxContinuationResult {
  schemaVersion:"scientific-pilot-final-mux-continuation.v1";
  workspaceId:string; workflowRunId:string; stepRunId:string;
  receiptId:string; evidenceHash:string; jobId:string; nextAttemptNumber:3; maxUses:1; approvedAt:string;
}
export interface ScientificPilotFinalMuxContinuationRepository {
  admit(input:ScientificPilotFinalMuxContinuationInput):Promise<Readonly<ScientificPilotFinalMuxContinuationResult>>;
}
export function assertScientificPilotFinalMuxContinuationRequestV1(input:ScientificPilotFinalMuxContinuationInput):void {
  const a=scientificPilotFinalMuxContinuationAuthorityV1;
  const invalid=():never=>{throw new DomainError("RENDER_VIDEO_CONTINUATION_INVALID","Exact scientific pilot continuation authority is required.");};
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
  for(const value of [input.workspaceId,input.workflowRunId,input.stepRunId,input.requestedBy,input.correlationId])
    if(typeof value!=="string" || !uuid.test(value))invalid();
  if(input.workspaceId!==a.workspaceId || input.workflowRunId!==a.workflowRunId || input.stepRunId!==a.stepRunId
    || input.expectedVersion!==a.expectedVersion || input.sourceRevision!==a.requiredFixRevision
    || typeof input.deploymentRevision!=="string" || !/^[0-9a-f]{40}$/u.test(input.deploymentRevision)
    || typeof input.reason!=="string" || input.reason.trim()!==input.reason || input.reason.length<1 || input.reason.length>1024
    || !(input.now instanceof Date) || !Number.isFinite(input.now.getTime()))invalid();
}
