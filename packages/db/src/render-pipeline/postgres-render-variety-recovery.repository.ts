import { assertRenderVarietyRecoveryRequestV1, createRenderVarietyRecoveryEvidenceV1,
  renderVarietyRecoveryRequestHashV1, type PrepareVarietyReviewInput, type AuthorizeRenderVarietyRecoveryInput,
  type RenderVarietyRecoveryRepository, type RenderVarietyRecoveryEvidenceV1 } from "@mediapilot/application";
import { createVarietyReviewSetV1, evaluateVarietyV1, approvedVarietyPolicyV1, DomainError } from "@mediapilot/domain";
import { buildRenderPlanSourceV1 } from "@mediapilot/application";
import { PostgresEditorialReviewRepository, assertDurableVarietyReview } from "../editorial/postgres-editorial-review.repository.js";
import type { Pool } from "pg";
import { PostgresRenderPipelineAuthorityReader } from "./postgres-render-pipeline-authority.reader.js";
import { readRenderVarietyRecovery } from "./render-variety-recovery-evidence.js";

export class PostgresRenderVarietyRecoveryRepository implements RenderVarietyRecoveryRepository {
  public constructor(private readonly pool:Pool) {}
  public async prepareReview(input:PrepareVarietyReviewInput) {
    assertRenderVarietyRecoveryRequestV1(input);
    const actor=await this.pool.query(`SELECT 1 FROM workspace_memberships m JOIN users u ON u.id=m.user_id
      WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.role='OWNER' AND u.status='ACTIVE'`,[input.workspaceId,input.requestedBy]);
    if(actor.rowCount!==1) throw new DomainError("RENDER_VARIETY_RECOVERY_NOT_ALLOWED","An active OWNER is required.");
    const selected=await this.pool.query(`SELECT target.version,source.asset_resolution_content_hash AS source_hash
      FROM step_runs target JOIN workflow_runs w ON w.id=target.workflow_run_id
      JOIN step_runs source ON source.workflow_run_id=w.id AND source.step_key='media.resolve_assets'
      WHERE target.id=$1 AND w.id=$2 AND w.workspace_id=$3 AND w.correlation_id=$4
      AND target.status='BLOCKED' AND target.attempt_count=1 AND source.status='SUCCEEDED'`,[input.stepRunId,input.workflowRunId,input.workspaceId,input.correlationId]);
    if(selected.rowCount!==1 || selected.rows[0].version!==input.expectedVersion || selected.rows[0].source_hash!==input.sourceSnapshotHash) throw new DomainError("RENDER_VARIETY_RECOVERY_CONFLICT","Exact source changed.");
    const authority=await new PostgresRenderPipelineAuthorityReader(this.pool).findForVarietyRecovery({workflowRunId:input.workflowRunId,stepRunId:input.stepRunId});
    if(!authority || authority.outcome!=="READY_TO_BUILD") throw new DomainError("RENDER_VARIETY_RECOVERY_CONFLICT","Exact blocked build source is unavailable.");
    const source=buildRenderPlanSourceV1(authority);
    const report=evaluateVarietyV1({policy:approvedVarietyPolicyV1,renderPlan:source,sceneSelections:authority.resolvedAssets.sceneSelections,historicalRenderPlans:authority.historicalRenderPlans});
    const set=createVarietyReviewSetV1({id:input.reviewSetId,dossierHash:input.dossierHash,storyboardHash:input.storyboardHash,storyId:authority.runtime.storyId,renderPlan:source,varietyReport:report});
    const status=await new PostgresEditorialReviewRepository(this.pool).prepare(set,{actorId:input.requestedBy,correlationId:input.correlationId});
    return {status,set};
  }
  public async authorize(input:AuthorizeRenderVarietyRecoveryInput):Promise<Readonly<RenderVarietyRecoveryEvidenceV1>> {
    assertRenderVarietyRecoveryRequestV1(input);
    const requestHash=renderVarietyRecoveryRequestHashV1(input);
    const client=await this.pool.connect();
    try {
      await client.query("BEGIN");
      const actor=await client.query(`SELECT 1 FROM workspace_memberships m JOIN users u ON u.id=m.user_id
        WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.role IN ('OWNER','OPERATOR') AND ($3::boolean=false OR m.role='OWNER') AND u.status='ACTIVE'`,
        [input.workspaceId,input.requestedBy,input.reviewSetId!==undefined]);
      if(actor.rowCount!==1) throw new DomainError("RENDER_VARIETY_RECOVERY_NOT_ALLOWED","An active workspace operator is required.");
      const selected=await client.query(`SELECT target.id,target.status,target.version,target.attempt_count,target.max_attempts,
        target.manual_retry_count,target.max_manual_retries,target.reconciled_replay_count,target.error_code,target.error_details,
        source.id AS source_step_id,source.asset_resolution_content_hash AS source_hash,
        workflow.correlation_id,workflow.status AS workflow_status,production.status AS production_status
        FROM step_runs target JOIN workflow_runs workflow ON workflow.id=target.workflow_run_id
        JOIN production_runs production ON production.id=workflow.production_run_id
          AND production.workflow_run_id=workflow.id AND production.workspace_id=workflow.workspace_id
        JOIN step_runs source ON source.workflow_run_id=workflow.id AND source.step_key='media.resolve_assets'
        WHERE target.id=$1 AND target.step_key='render.build_plan' AND workflow.id=$2 AND workflow.workspace_id=$3
          AND source.status='SUCCEEDED' AND source.asset_resolution_snapshot IS NOT NULL
        FOR UPDATE OF target,source,workflow,production`,[input.stepRunId,input.workflowRunId,input.workspaceId]);
      const row=selected.rows[0];
      if(selected.rowCount!==1 || !row || row.correlation_id!==input.correlationId || row.source_hash!==input.sourceSnapshotHash) {
        throw new DomainError("RENDER_VARIETY_RECOVERY_CONFLICT","The exact recovery source scope is unavailable or changed.");
      }
      const existing=await readRenderVarietyRecovery(client,input.workflowRunId);
      if(existing!==null) {
        if(existing.evidence.requestHash!==requestHash) throw new DomainError("RENDER_VARIETY_RECOVERY_CONFLICT","A different immutable recovery already exists.");
        await client.query("COMMIT");
        return existing.evidence;
      }
      if(row.version!==input.expectedVersion || row.status!=="BLOCKED" || row.attempt_count!==1 || row.max_attempts!==1 ||
        row.manual_retry_count!==0 || row.max_manual_retries<1 || row.reconciled_replay_count!==0 ||
        row.workflow_status!=="RUNNING" || row.production_status!=="RUNNING" || row.error_code!=="RENDER_PLAN_FREEZE_INVALID" ||
        row.error_details?.message!=="A BLOCK VarietyReport prevents RenderPlan freeze." || row.error_details?.retryable!==false) {
        throw new DomainError("RENDER_VARIETY_RECOVERY_CONFLICT","The build step is not the exact first blocked Variety attempt.");
      }
      // Immutable source/timing/template/catalog evidence is read by the ordinary adapter.
      // Row locks above prevent concurrent retry or source scope changes during approval.
      const authority=await new PostgresRenderPipelineAuthorityReader(this.pool).findForVarietyRecovery({
        workflowRunId:input.workflowRunId,stepRunId:input.stepRunId});
      if(!authority || authority.outcome!=="READY_TO_BUILD") {
        throw new DomainError("RENDER_VARIETY_RECOVERY_CONFLICT","A complete unfrozen production authority graph is required.");
      }
      let review;
      if(input.reviewSetId!==undefined) {
        await client.query("SELECT review_set_id FROM editorial_review_heads WHERE review_set_id=$1 FOR SHARE",[input.reviewSetId]);
        const snapshot=await new PostgresEditorialReviewRepository(this.pool).readWithClient(client,{workspaceId:authority.runtime.workspaceId,channelProfileId:authority.runtime.channelProfileId,reviewSetId:input.reviewSetId});
        if(!snapshot) throw new DomainError("RENDER_VARIETY_RECOVERY_CONFLICT","Durable review is unavailable.");
        review={set:snapshot.set,history:snapshot.history};
        await assertDurableVarietyReview(client,review);
      }
      const evidence=createRenderVarietyRecoveryEvidenceV1(input,authority,row.source_step_id,review);
      await client.query(`INSERT INTO render_variety_recoveries(build_step_run_id,workspace_id,workflow_run_id,
        production_run_id,source_step_run_id,source_snapshot_hash,approved_by,approved_at,evidence_hash,evidence)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[evidence.buildStepRunId,evidence.workspaceId,evidence.workflowRunId,
        evidence.productionRunId,evidence.sourceStepRunId,evidence.sourceSnapshotHash,evidence.approvedBy,evidence.approvedAt,
        evidence.evidenceHash,evidence]);
      await client.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,
        correlation_id,before_summary,after_summary) VALUES(gen_random_uuid(),$1,'USER',$2,
        'RENDER_VARIETY_RECOVERY_AUTHORIZED','STEP_RUN',$3,$4,$5,$6)`,[input.workspaceId,input.requestedBy,
        input.stepRunId,input.correlationId,{sourceSnapshotHash:input.sourceSnapshotHash,decision:"BLOCK"},
        {evidenceHash:evidence.evidenceHash,downgradedSceneIds:evidence.downgradedSceneIds,
          derivedDecision:evidence.derivedReport.decision,retryTriggered:false}]);
      await client.query("COMMIT");
      return evidence;
    } catch(error) {
      try {await client.query("ROLLBACK");} catch { /* Retain the original failure. */ }
      throw error;
    } finally {client.release();}
  }
}
