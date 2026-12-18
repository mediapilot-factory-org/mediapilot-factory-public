import {
  canonicalizeJsonValue,
  type DurableDagQueuedJobV1,
  type ProductionReviewDecisionRepository,
  type ProductionReviewDecisionV1,
} from "@mediapilot/application";
import { JobIdentityV1 } from "@mediapilot/domain";
import type { Pool, PoolClient, QueryResultRow } from "pg";

interface DecisionRow extends QueryResultRow { decision_snapshot: ProductionReviewDecisionV1; quality_control_report?: unknown | null; }
interface RuntimeRow extends QueryResultRow { workspace_id: string; workflow_run_id: string; story_id: string; correlation_id: string; step_run_id: string; step_status: string; attempt_count: number; production_status: string; }
interface JobRow extends QueryResultRow { job_id: string; job_payload: DurableDagQueuedJobV1; }

const same = (left: unknown, right: unknown): boolean => canonicalizeJsonValue(left) === canonicalizeJsonValue(right);

export class PostgresProductionReviewDecisionRepository implements ProductionReviewDecisionRepository {
  public constructor(private readonly pool: Pool, private readonly queueName = "mediapilot-steps") {}

  public async find(input: Readonly<{ readonly workspaceId: string; readonly productionRunId: string }>): Promise<ProductionReviewDecisionV1 | null> {
    const result = await this.pool.query<DecisionRow>("SELECT decision_snapshot FROM production_review_decisions WHERE workspace_id = $1 AND production_run_id = $2", [input.workspaceId, input.productionRunId]);
    return result.rows[0]?.decision_snapshot ?? null;
  }

  public async recordAndQueue(decision: ProductionReviewDecisionV1): Promise<Readonly<{ readonly decision: ProductionReviewDecisionV1; readonly job: DurableDagQueuedJobV1 }>> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const runtime = await this.waitingRuntime(client, decision);
      const insertedDecision = await client.query(`INSERT INTO production_review_decisions (id, workspace_id, production_run_id, workflow_run_id, reviewer_id, decision, decision_snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb) ON CONFLICT (production_run_id) DO NOTHING RETURNING id`, [decision.decisionId, decision.workspaceId, decision.productionRunId, decision.workflowRunId, decision.reviewerId, decision.decision, JSON.stringify(decision)]);
      const persisted = await this.findWithClient(client, decision.workspaceId, decision.productionRunId);
      if (persisted === null || !same(persisted, decision)) throw new Error("Production review decision idempotency conflict.");
      const job = this.job(runtime, decision);
      if (insertedDecision.rowCount === 1) {
        await client.query(`INSERT INTO audit_logs (id, workspace_id, actor_type, actor_id, action, resource_type, resource_id, correlation_id, after_summary) VALUES (gen_random_uuid(), $1, 'USER', $2, 'PRODUCTION_REVIEW_DECISION_RECORDED', 'PRODUCTION_RUN', $3, $4, $5::jsonb)`, [decision.workspaceId, decision.reviewerId, decision.productionRunId, runtime.correlation_id, JSON.stringify({ decision: decision.decision, decisionId: decision.decisionId, reviewerRole: decision.reviewerRole, preThumbnailQualityEvidenceId: decision.preThumbnailQualityEvidenceId, thumbnailSelectionHash: decision.thumbnailSelection?.selectionHash ?? null, qualityControlInputHash: decision.qualityControlInputHash })]);
      }
      if(insertedDecision.rowCount===1&&decision.syntheticDisclosure!==undefined){
        const d=decision.syntheticDisclosure;
        await client.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
          VALUES(gen_random_uuid(),$1,'USER',$2,'SYNTHETIC_DISCLOSURE_DECIDED','PRODUCTION_RUN',$3,$4,$5::jsonb)`,
          [decision.workspaceId,decision.reviewerId,decision.productionRunId,runtime.correlation_id,JSON.stringify({
            productionReviewDecisionId:decision.decisionId,decisionHash:d.contentHash,ruleVersion:d.ruleVersion,
            decision:d.decision,containsSyntheticMedia:d.containsSyntheticMedia,validUntil:d.validUntil,
          })]);
      }
      const queued = await client.query("UPDATE step_runs SET status = 'QUEUED', version = version + 1 WHERE id = $1 AND status = 'BLOCKED' AND attempt_count = 0 RETURNING id", [runtime.step_run_id]);
      if (queued.rowCount === 1) {
        const resumed = await client.query("UPDATE workflow_runs SET status = 'RUNNING', current_stage = 'review.production' WHERE id = $1 AND status = 'WAITING_REVIEW' RETURNING id", [decision.workflowRunId]);
        if (resumed.rowCount !== 1) throw new Error("Production review decision could not resume the waiting WorkflowRun.");
        const attempt = await client.query("INSERT INTO job_attempts (id, step_run_id, job_id, queue_name, attempt_number, status, recovery_policy, job_payload) VALUES (gen_random_uuid(),$1,$2,$3,1,'QUEUED','AUTOMATIC',$4::jsonb) ON CONFLICT (job_id) DO NOTHING RETURNING id", [runtime.step_run_id, job.jobId, this.queueName, JSON.stringify(job)]);
        if (attempt.rowCount !== 1) throw new Error("Production review JobAttempt conflicts with existing durable work.");
      } else {
        const existing = await client.query<JobRow>("SELECT job_id, job_payload FROM job_attempts WHERE step_run_id = $1 AND attempt_number = 1 AND status IN ('QUEUED','ACTIVE','COMPLETED')", [runtime.step_run_id]);
        if (existing.rowCount !== 1 || existing.rows[0] === undefined || existing.rows[0].job_id !== job.jobId || !same(existing.rows[0].job_payload, job)) throw new Error("Production review queue state is contradictory.");
      }
      await client.query("COMMIT");
      return Object.freeze({ decision: persisted, job });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  public async terminalize(input: Readonly<{ readonly decision: ProductionReviewDecisionV1; readonly qcReport: unknown | null }>): Promise<"COMPLETED" | "REJECTED"> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const decisionResult = await client.query<DecisionRow>("SELECT decision_snapshot, quality_control_report FROM production_review_decisions WHERE workspace_id = $1 AND production_run_id = $2 FOR UPDATE", [input.decision.workspaceId, input.decision.productionRunId]);
      const decisionRow = decisionResult.rows[0];
      if (decisionResult.rowCount !== 1 || decisionRow === undefined || !same(decisionRow.decision_snapshot, input.decision)) throw new Error("Production review decision disappeared or diverged.");
      const production = await client.query<{ status: string }>("SELECT status FROM production_runs WHERE workspace_id = $1 AND id = $2 FOR UPDATE", [input.decision.workspaceId, input.decision.productionRunId]);
      const initialStatus = production.rows[0]?.status;
      if (input.decision.decision === "APPROVE") {
        if (input.qcReport === null) throw new Error("Approval requires complete QualityControlReportV1 evidence.");
        if (decisionRow.quality_control_report === null) {
          const stored = await client.query("UPDATE production_review_decisions SET quality_control_report = $2::jsonb WHERE production_run_id = $1 AND quality_control_report IS NULL RETURNING id", [input.decision.productionRunId, JSON.stringify(input.qcReport)]);
          if (stored.rowCount !== 1) throw new Error("Approval QC report could not be persisted exactly once.");
        } else if (!same(decisionRow.quality_control_report, input.qcReport)) throw new Error("Persisted approval QC report diverges from the exact frozen authority.");
        if (initialStatus === "READY_FOR_REVIEW") {
          const approved = await client.query("UPDATE production_runs SET status = 'APPROVED', updated_at = now(), version = version + 1 WHERE id = $1 AND status = 'READY_FOR_REVIEW' RETURNING id", [input.decision.productionRunId]);
          if (approved.rowCount !== 1) throw new Error("ProductionRun could not enter its exact approved state.");
          const completed = await client.query("UPDATE production_runs SET status = 'COMPLETED', updated_at = now(), version = version + 1 WHERE id = $1 AND status = 'APPROVED' RETURNING id", [input.decision.productionRunId]);
          if (completed.rowCount !== 1) throw new Error("Approved ProductionRun could not complete.");
        } else if (initialStatus !== "COMPLETED") throw new Error("ProductionRun approval reconciliation found a contradictory state.");
        const status = await client.query<{ status: string }>("SELECT status FROM production_runs WHERE id = $1", [input.decision.productionRunId]);
        if (status.rows[0]?.status !== "COMPLETED") throw new Error("ProductionRun approval terminalization is contradictory.");
        await client.query("COMMIT"); return "COMPLETED";
      }
      if (input.qcReport !== null) throw new Error("Rejection must not persist approval-only QC aggregate.");
      if (decisionRow.quality_control_report !== null) throw new Error("Rejected ProductionRun cannot retain an approval-only QC aggregate.");
      if (initialStatus === "READY_FOR_REVIEW") {
        const rejected = await client.query("UPDATE production_runs SET status = 'REJECTED', updated_at = now(), version = version + 1 WHERE id = $1 AND status = 'READY_FOR_REVIEW' RETURNING id", [input.decision.productionRunId]);
        if (rejected.rowCount !== 1) throw new Error("ProductionRun could not enter its exact rejected state.");
      } else if (initialStatus !== "REJECTED") throw new Error("ProductionRun rejection reconciliation found a contradictory state.");
      const status = await client.query<{ status: string }>("SELECT status FROM production_runs WHERE id = $1", [input.decision.productionRunId]);
      if (status.rows[0]?.status !== "REJECTED") throw new Error("ProductionRun rejection terminalization is contradictory.");
      await client.query("COMMIT"); return "REJECTED";
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; } finally { client.release(); }
  }

  private async findWithClient(client: PoolClient, workspaceId: string, productionRunId: string): Promise<ProductionReviewDecisionV1 | null> {
    const result = await client.query<DecisionRow>("SELECT decision_snapshot FROM production_review_decisions WHERE workspace_id = $1 AND production_run_id = $2 FOR SHARE", [workspaceId, productionRunId]);
    return result.rows[0]?.decision_snapshot ?? null;
  }

  private async waitingRuntime(client: PoolClient, decision: ProductionReviewDecisionV1): Promise<RuntimeRow> {
    const result = await client.query<RuntimeRow>(`SELECT production.workspace_id, workflow.id AS workflow_run_id, production.story_id, workflow.correlation_id, step.id AS step_run_id, step.status AS step_status, step.attempt_count, production.status AS production_status FROM production_runs AS production JOIN workflow_runs AS workflow ON workflow.id = production.workflow_run_id JOIN step_runs AS step ON step.workflow_run_id = workflow.id AND step.step_key = 'review.production' WHERE production.id = $1 AND production.workspace_id = $2 AND workflow.id = $3 FOR UPDATE OF production, workflow, step`, [decision.productionRunId, decision.workspaceId, decision.workflowRunId]);
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined || row.story_id !== decision.storyId || row.production_status !== "READY_FOR_REVIEW" || row.step_status !== "BLOCKED" || row.attempt_count !== 0 || row.correlation_id !== decision.correlationId) throw new Error("Production review command requires the exact waiting human barrier and WorkflowRun correlation authority.");
    return row;
  }

  private job(runtime: RuntimeRow, decision: ProductionReviewDecisionV1): DurableDagQueuedJobV1 {
    const idempotencyKey = `workflow:${decision.workflowRunId}:step:review.production`;
    const jobId = JobIdentityV1.derive({ queueName: this.queueName, jobType: "review.production", stepRunId: runtime.step_run_id, idempotencyKey, attemptNumber: 1 });
    return { contractVersion: 1, jobType: "review.production", stepKey: "review.production", workspaceId: decision.workspaceId, workflowRunId: decision.workflowRunId, stepRunId: runtime.step_run_id, resourceId: runtime.story_id, attemptNumber: 1, correlationId: runtime.correlation_id, idempotencyKey, jobId };
  }
}
