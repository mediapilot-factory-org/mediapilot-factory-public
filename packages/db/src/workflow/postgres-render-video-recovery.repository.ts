import { createHash } from "node:crypto";

import {
  assertRenderVideoRecoveryRequestV1,
  s10bis019RenderVideoRecoveryAuthorityV1,
  type RecoverRenderVideoInput,
  type RenderVideoRecoveryRepository,
  type RenderVideoRecoveryResult,
} from "@mediapilot/application";
import { DomainError, JobIdentityV1 } from "@mediapilot/domain";
import type { Pool, PoolClient } from "pg";

interface CandidateRow {
  workspace_id: string;
  workflow_run_id: string;
  production_run_id: string;
  story_id: string;
  workflow_correlation_id: string;
  workflow_status: string;
  production_status: string;
  step_run_id: string;
  step_key: string;
  status: string;
  attempt_count: number;
  max_attempts: number;
  manual_retry_count: number;
  max_manual_retries: number;
  reconciled_replay_count: number;
  version: number;
  error_code: string | null;
  error_details: Record<string, unknown> | null;
  output_ref: unknown | null;
}

interface AttemptRow {
  job_id: string;
  queue_name: string;
  attempt_number: number;
  status: string;
  recovery_policy: string;
  job_payload: Record<string, unknown> | null;
  error_code: string | null;
}

interface ExistingRecoveryRow {
  evidence: Record<string, unknown>;
}

function conflict(message: string): never {
  throw new DomainError("RENDER_VIDEO_RECOVERY_CONFLICT", message);
}

function notAllowed(message: string): never {
  throw new DomainError("RENDER_VIDEO_RECOVERY_NOT_ALLOWED", message);
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function requestHash(input: RecoverRenderVideoInput): string {
  return hash({
    workspaceId: input.workspaceId,
    workflowRunId: input.workflowRunId,
    stepRunId: input.stepRunId,
    expectedVersion: input.expectedVersion,
    requestedBy: input.requestedBy,
    correlationId: input.correlationId,
    reason: input.reason,
  });
}

function resultFromEvidence(evidence: Record<string, unknown>): Readonly<RenderVideoRecoveryResult> {
  if (
    evidence["schemaVersion"] !== "render-video-recovery.v1" ||
    evidence["scope"] !== "S10BIS_019_RENDER_VIDEO_RECOVERY" ||
    typeof evidence["workspaceId"] !== "string" ||
    typeof evidence["workflowRunId"] !== "string" ||
    typeof evidence["stepRunId"] !== "string" ||
    typeof evidence["evidenceHash"] !== "string" ||
    evidence["nextAttemptNumber"] !== 3 ||
    evidence["nextReconciledReplayCount"] !== 1 ||
    typeof evidence["approvedAt"] !== "string"
  ) {
    throw new Error("Persisted render video recovery evidence is invalid.");
  }
  return Object.freeze({
    schemaVersion: "render-video-recovery.v1",
    workspaceId: evidence["workspaceId"],
    workflowRunId: evidence["workflowRunId"],
    stepRunId: evidence["stepRunId"],
    evidenceHash: evidence["evidenceHash"],
    nextAttemptNumber: 3,
    nextReconciledReplayCount: 1,
    approvedAt: evidence["approvedAt"],
  });
}

function requirePayload(attempt: AttemptRow, candidate: CandidateRow): Record<string, unknown> {
  const payload = attempt.job_payload;
  if (
    payload === null ||
    payload["contractVersion"] !== 1 ||
    payload["jobType"] !== "render.video" ||
    payload["stepKey"] !== "render.video" ||
    payload["workspaceId"] !== candidate.workspace_id ||
    payload["workflowRunId"] !== candidate.workflow_run_id ||
    payload["stepRunId"] !== candidate.step_run_id ||
    payload["resourceId"] !== candidate.story_id ||
    payload["attemptNumber"] !== attempt.attempt_number ||
    payload["correlationId"] !== candidate.workflow_correlation_id ||
    payload["jobId"] !== attempt.job_id ||
    typeof payload["idempotencyKey"] !== "string" ||
    payload["idempotencyKey"].trim() === "" ||
    !JobIdentityV1.matches(attempt.job_id, {
      queueName: attempt.queue_name,
      jobType: "render.video",
      stepRunId: candidate.step_run_id,
      idempotencyKey: payload["idempotencyKey"],
      attemptNumber: attempt.attempt_number,
    })
  ) {
    return conflict("The retained render.video JobAttempt identity is invalid.");
  }
  return payload;
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try { await client.query("ROLLBACK"); } catch { /* Preserve original failure. */ }
}

export class PostgresRenderVideoRecoveryRepository implements RenderVideoRecoveryRepository {
  public constructor(private readonly pool: Pool) {}

  public async recover(input: RecoverRenderVideoInput): Promise<Readonly<RenderVideoRecoveryResult>> {
    assertRenderVideoRecoveryRequestV1(input);
    const expectedRequestHash = requestHash(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const operator = await client.query(
        `SELECT 1 FROM workspace_memberships membership
         JOIN users actor ON actor.id=membership.user_id
         WHERE membership.workspace_id=$1 AND membership.user_id=$2
           AND membership.role IN ('OWNER','OPERATOR') AND actor.status='ACTIVE'`,
        [input.workspaceId, input.requestedBy],
      );
      if (operator.rowCount !== 1) return notAllowed("An active workspace operator is required.");

      const selected = await client.query<CandidateRow>(
        `SELECT workflow.workspace_id,workflow.id AS workflow_run_id,workflow.production_run_id,
                workflow.correlation_id AS workflow_correlation_id,workflow.status AS workflow_status,
                production.story_id,
                production.status AS production_status,step.id AS step_run_id,step.step_key,step.status,
                step.attempt_count,step.max_attempts,step.manual_retry_count,step.max_manual_retries,
                step.reconciled_replay_count,step.version,step.error_code,step.error_details,step.output_ref
         FROM step_runs step
         JOIN workflow_runs workflow ON workflow.id=step.workflow_run_id
         JOIN production_runs production ON production.id=workflow.production_run_id
           AND production.workflow_run_id=workflow.id AND production.workspace_id=workflow.workspace_id
         WHERE workflow.workspace_id=$1 AND workflow.id=$2 AND step.id=$3
         FOR UPDATE OF step,workflow,production`,
        [input.workspaceId, input.workflowRunId, input.stepRunId],
      );
      const candidate = selected.rows[0];
      if (candidate === undefined || candidate.workflow_correlation_id !== input.correlationId) {
        return conflict("The exact render.video recovery scope is unavailable or changed.");
      }

      const existing = await client.query<ExistingRecoveryRow>(
        `SELECT evidence FROM render_video_recoveries
         WHERE step_run_id=$1 AND workflow_run_id=$2 AND workspace_id=$3`,
        [input.stepRunId, input.workflowRunId, input.workspaceId],
      );
      if (existing.rowCount === 1) {
        const evidence = existing.rows[0]!.evidence;
        if (evidence["requestHash"] !== expectedRequestHash) {
          return conflict("A different immutable render.video recovery already exists.");
        }
        await client.query("COMMIT");
        return resultFromEvidence(evidence);
      }

      if (
        candidate.step_key !== "render.video" || candidate.status !== "BLOCKED" ||
        candidate.attempt_count !== 2 || candidate.max_attempts !== 1 ||
        candidate.manual_retry_count !== 1 || candidate.max_manual_retries !== 1 ||
        candidate.reconciled_replay_count !== 0 || candidate.version !== input.expectedVersion ||
        candidate.error_code !== "VIDEO_CONCAT_OUTPUT_INVALID" ||
        candidate.error_details?.["retryable"] !== false || candidate.output_ref !== null ||
        candidate.production_run_id !== s10bis019RenderVideoRecoveryAuthorityV1.productionRunId ||
        candidate.workflow_status !== "RUNNING" || candidate.production_status !== "RUNNING"
      ) {
        return conflict("The step is not the exact exhausted render.video acceptance failure.");
      }

      const attempts = await client.query<AttemptRow>(
        `SELECT job_id,queue_name,attempt_number,status,recovery_policy,job_payload,error_code
         FROM job_attempts WHERE step_run_id=$1 ORDER BY attempt_number FOR UPDATE`,
        [input.stepRunId],
      );
      if (
        attempts.rowCount !== 2 || attempts.rows[0]?.attempt_number !== 1 || attempts.rows[1]?.attempt_number !== 2 ||
        attempts.rows.some((attempt) => attempt.status !== "FAILED" || attempt.recovery_policy !== "AUTOMATIC") ||
        attempts.rows[0]?.error_code !== "SEGMENT_RENDER_OUTPUT_INVALID" ||
        attempts.rows[1]?.error_code !== "VIDEO_CONCAT_OUTPUT_INVALID"
      ) {
        return conflict("The exact two failed render.video attempts are required.");
      }
      const firstPayload = requirePayload(attempts.rows[0]!, candidate);
      const previous = attempts.rows[1]!;
      const previousPayload = requirePayload(previous, candidate);
      if (firstPayload["idempotencyKey"] !== previousPayload["idempotencyKey"] || attempts.rows[0]!.queue_name !== previous.queue_name) {
        return conflict("The retained render.video attempts do not share one immutable identity.");
      }

      const approvedAt = input.now.toISOString();
      const evidenceBody = {
        schemaVersion: "render-video-recovery.v1" as const,
        scope: "S10BIS_019_RENDER_VIDEO_RECOVERY" as const,
        workspaceId: input.workspaceId,
        workflowRunId: input.workflowRunId,
        productionRunId: candidate.production_run_id,
        stepRunId: input.stepRunId,
        correlationId: input.correlationId,
        originalStepVersion: input.expectedVersion,
        priorAttemptCount: 2,
        manualRetryCount: 1,
        maxManualRetries: 1,
        nextAttemptNumber: 3,
        nextReconciledReplayCount: 1,
        priorJobId: previous.job_id,
        approvedBy: input.requestedBy,
        approvedAt,
        reason: input.reason,
        requestHash: expectedRequestHash,
      };
      const evidence = { ...evidenceBody, evidenceHash: hash(evidenceBody) };

      await client.query(
        `INSERT INTO render_video_recoveries(step_run_id,workspace_id,workflow_run_id,production_run_id,
           approved_by,approved_at,evidence_hash,evidence)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
        [input.stepRunId,input.workspaceId,input.workflowRunId,candidate.production_run_id,input.requestedBy,
          approvedAt,evidence.evidenceHash,evidence],
      );

      const requeued = await client.query(
        `UPDATE step_runs SET status='QUEUED',reconciled_replay_count=1,lease_owner=NULL,lease_expires_at=NULL,
           error_code=NULL,error_details=jsonb_build_object('reconciledReplayPending',true,
             'recoveryScope','S10BIS_019_RENDER_VIDEO_RECOVERY','recoveryEvidenceHash',$2::text),
           started_at=NULL,finished_at=NULL,version=version+1
         WHERE id=$1 AND workflow_run_id=$3 AND version=$4 AND status='BLOCKED'
         RETURNING version`,
        [input.stepRunId,evidence.evidenceHash,input.workflowRunId,input.expectedVersion],
      );
      if (requeued.rowCount !== 1) throw new Error("The locked render.video StepRun could not be requeued.");

      const nextAttemptNumber = 3;
      const idempotencyKey = previousPayload["idempotencyKey"] as string;
      const nextJobId = JobIdentityV1.derive({
        queueName: previous.queue_name,
        jobType: "render.video",
        stepRunId: input.stepRunId,
        idempotencyKey,
        attemptNumber: nextAttemptNumber,
      });
      const nextPayload = { ...previousPayload, attemptNumber: nextAttemptNumber, jobId: nextJobId };
      const insertedAttempt = await client.query(
        `INSERT INTO job_attempts(id,step_run_id,job_id,queue_name,attempt_number,status,recovery_policy,job_payload)
         VALUES(gen_random_uuid(),$1,$2,$3,$4,'QUEUED','AUTOMATIC',$5::jsonb)
         ON CONFLICT (job_id) DO NOTHING RETURNING id`,
        [input.stepRunId,nextJobId,previous.queue_name,nextAttemptNumber,nextPayload],
      );
      if (insertedAttempt.rowCount !== 1) throw new Error("The render.video recovery JobAttempt already exists.");

      await client.query(
        `INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,
           correlation_id,before_summary,after_summary)
         VALUES(gen_random_uuid(),$1,'USER',$2,'RENDER_VIDEO_RECOVERY_AUTHORIZED','STEP_RUN',$3,$4,$5::jsonb,$6::jsonb)`,
        [input.workspaceId,input.requestedBy,input.stepRunId,input.correlationId,
          {status:"BLOCKED",attemptCount:2,manualRetryCount:1,reconciledReplayCount:0,errorCode:"VIDEO_CONCAT_OUTPUT_INVALID"},
          {status:"QUEUED",attemptCount:2,manualRetryCount:1,reconciledReplayCount:1,nextAttemptNumber:3,
            evidenceHash:evidence.evidenceHash,reason:input.reason}],
      );

      await client.query("COMMIT");
      return resultFromEvidence(evidence);
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
