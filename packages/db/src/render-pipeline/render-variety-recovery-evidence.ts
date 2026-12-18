import { rehydrateRenderVarietyRecoveryEvidenceV1, type RenderPipelineRuntimeAuthority,
  type ResolvedAssetsOutputV1, type RenderVarietyRecoveryEvidenceV1 } from "@mediapilot/application";
import { DomainError } from "@mediapilot/domain";
import type { Pool } from "pg";

export interface StoredRenderVarietyRecovery {
  evidence:Readonly<RenderVarietyRecoveryEvidenceV1>;
  buildStatus:string; attemptCount:number; manualRetryCount:number; reconciledReplayCount:number;
}
export async function readRenderVarietyRecovery(pool:Pick<Pool,"query">,workflowRunId:string):Promise<StoredRenderVarietyRecovery|null> {
  const result=await pool.query(`SELECT r.*,s.status AS build_status,s.attempt_count,s.manual_retry_count,s.reconciled_replay_count
    FROM render_variety_recoveries r JOIN step_runs s ON s.id=r.build_step_run_id
    WHERE r.workflow_run_id=$1`,[workflowRunId]);
  if(result.rowCount===0) return null;
  if(result.rowCount!==1) throw new DomainError("RENDER_VARIETY_RECOVERY_INVALID","Recovery authority is ambiguous.");
  const row=result.rows[0];
  const evidence=rehydrateRenderVarietyRecoveryEvidenceV1(row.evidence);
  if(row.build_step_run_id!==evidence.buildStepRunId || row.source_step_run_id!==evidence.sourceStepRunId ||
    row.workspace_id!==evidence.workspaceId || row.workflow_run_id!==evidence.workflowRunId ||
    row.production_run_id!==evidence.productionRunId || row.source_snapshot_hash!==evidence.sourceSnapshotHash ||
    row.evidence_hash!==evidence.evidenceHash || row.approved_by!==evidence.approvedBy ||
    new Date(row.approved_at).toISOString()!==evidence.approvedAt) {
    throw new DomainError("RENDER_VARIETY_RECOVERY_INVALID","Recovery SQL envelope diverges.");
  }
  return {evidence,buildStatus:row.build_status,attemptCount:row.attempt_count,
    manualRetryCount:row.manual_retry_count,reconciledReplayCount:row.reconciled_replay_count};
}

export function assertRenderVarietyRecoveryUse(stored:StoredRenderVarietyRecovery,
  runtime:RenderPipelineRuntimeAuthority,snapshot:ResolvedAssetsOutputV1):void {
  const e=stored.evidence;
  if(e.workspaceId!==runtime.workspaceId || e.workflowRunId!==runtime.workflowRunId ||
    e.productionRunId!==runtime.productionRunId || e.channelProfileId!==runtime.channelProfileId ||
    e.storyId!==runtime.storyId || e.correlationId!==runtime.correlationId ||
    e.sourceStepRunId!==snapshot.stepRunId || e.sourceSnapshotHash!==snapshot.contentHash ||
    e.scriptVersionId!==snapshot.scriptVersionId || e.scriptOutputHash!==snapshot.scriptOutputHash ||
    stored.attemptCount!==e.nextAttemptNumber || stored.manualRetryCount!==e.nextManualRetryCount ||
    stored.reconciledReplayCount!==0 ||
    (runtime.stepKey==="render.build_plan" && (runtime.stepRunId!==e.buildStepRunId || stored.buildStatus!=="RUNNING")) ||
    (runtime.stepKey==="render.video" && stored.buildStatus!=="SUCCEEDED")) {
    throw new DomainError("RENDER_VARIETY_RECOVERY_INVALID","Recovery does not authorize this exact snapshot and retry.");
  }
}
