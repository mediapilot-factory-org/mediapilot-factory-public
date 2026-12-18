import { createHash } from "node:crypto";

import {
  assertRenderVideoContinuationRequestV1,
  s10bis019RenderVideoContinuationAuthorityV1,
  s10bis019RenderVideoSubtitleContinuationAuthorityV2,
  type ContinueRenderVideoInput,
  type RenderVideoContinuationRepository,
  type RenderVideoContinuationResult,
} from "@mediapilot/application/render-video-continuation";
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

interface ExistingContinuationRow {
  evidence_hash: string;
  evidence: Record<string, unknown>;
}

interface RecoveryRow {
  evidence_hash: string;
  evidence: Record<string, unknown>;
}

function conflict(message: string): never {
  throw new DomainError("RENDER_VIDEO_CONTINUATION_CONFLICT", message);
}

function notAllowed(message: string): never {
  throw new DomainError("RENDER_VIDEO_CONTINUATION_NOT_ALLOWED", message);
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function requestHashV1(input: ContinueRenderVideoInput): string {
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

function requestHashV2(input: ContinueRenderVideoInput): string {
  return hash({
    workspaceId: input.workspaceId,
    workflowRunId: input.workflowRunId,
    stepRunId: input.stepRunId,
    expectedVersion: input.expectedVersion,
    requestedBy: input.requestedBy,
    correlationId: input.correlationId,
    reason: input.reason,
    sourceRevision: input.sourceRevision,
  });
}

function resultFromEvidence(evidence: Record<string, unknown>): Readonly<RenderVideoContinuationResult> {
  if (
    evidence["schemaVersion"] === "render-video-continuation.v2" &&
    evidence["scope"] === "S10BIS_019_RENDER_VIDEO_SUBTITLE_CONTINUATION" &&
    typeof evidence["workspaceId"] === "string" &&
    typeof evidence["workflowRunId"] === "string" &&
    typeof evidence["stepRunId"] === "string" &&
    typeof evidence["evidenceHash"] === "string" &&
    evidence["nextAttemptNumber"] === 5 &&
    evidence["nextReconciledReplayCount"] === 3 &&
    evidence["maxUses"] === 1 &&
    typeof evidence["approvedAt"] === "string" &&
    typeof evidence["consumedAt"] === "string"
  ) {
    return Object.freeze({
      schemaVersion: "render-video-continuation.v2",
      workspaceId: evidence["workspaceId"],
      workflowRunId: evidence["workflowRunId"],
      stepRunId: evidence["stepRunId"],
      evidenceHash: evidence["evidenceHash"],
      nextAttemptNumber: 5,
      nextReconciledReplayCount: 3,
      maxUses: 1,
      approvedAt: evidence["approvedAt"],
      consumedAt: evidence["consumedAt"],
    });
  }
  if (
    evidence["schemaVersion"] !== "render-video-continuation.v1" ||
    evidence["scope"] !== "S10BIS_019_RENDER_VIDEO_CONTINUATION" ||
    typeof evidence["workspaceId"] !== "string" ||
    typeof evidence["workflowRunId"] !== "string" ||
    typeof evidence["stepRunId"] !== "string" ||
    typeof evidence["evidenceHash"] !== "string" ||
    evidence["nextAttemptNumber"] !== 4 ||
    evidence["nextReconciledReplayCount"] !== 2 ||
    typeof evidence["approvedAt"] !== "string"
  ) {
    throw new Error("Persisted render video continuation evidence is invalid.");
  }
  return Object.freeze({
    schemaVersion: "render-video-continuation.v1",
    workspaceId: evidence["workspaceId"],
    workflowRunId: evidence["workflowRunId"],
    stepRunId: evidence["stepRunId"],
    evidenceHash: evidence["evidenceHash"],
    nextAttemptNumber: 4,
    nextReconciledReplayCount: 2,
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
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction failure.
  }
}

export class PostgresRenderVideoContinuationRepository implements RenderVideoContinuationRepository {
  public constructor(private readonly pool: Pool) {}

  public async continueAfterFix(input: ContinueRenderVideoInput): Promise<Readonly<RenderVideoContinuationResult>> {
    assertRenderVideoContinuationRequestV1(input);
    const expectedRequestHash = requestHashV1(input);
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
      if (operator.rowCount !== 1) {
        return notAllowed("An active workspace operator is required.");
      }

      const selected = await client.query<CandidateRow>(
        `SELECT workflow.workspace_id,workflow.id AS workflow_run_id,workflow.production_run_id,
                workflow.correlation_id AS workflow_correlation_id,workflow.status AS workflow_status,
                production.story_id,production.status AS production_status,
                step.id AS step_run_id,step.step_key,step.status,step.attempt_count,step.max_attempts,
                step.manual_retry_count,step.max_manual_retries,step.reconciled_replay_count,
                step.version,step.error_code,step.error_details,step.output_ref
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
        return conflict("The exact render.video continuation scope is unavailable or changed.");
      }

      const existing = await client.query<ExistingContinuationRow>(
        `SELECT evidence_hash,evidence FROM render_video_continuations
         WHERE step_run_id=$1 AND workflow_run_id=$2 AND workspace_id=$3`,
        [input.stepRunId, input.workflowRunId, input.workspaceId],
      );
      if (input.sourceRevision !== undefined) {
        const priorContinuation = existing.rows[0];
        if (
          existing.rowCount !== 1 ||
          priorContinuation === undefined ||
          priorContinuation.evidence["schemaVersion"] !== "render-video-continuation.v1" ||
          priorContinuation.evidence["scope"] !== "S10BIS_019_RENDER_VIDEO_CONTINUATION" ||
          priorContinuation.evidence["evidenceHash"] !== priorContinuation.evidence_hash ||
          priorContinuation.evidence["nextAttemptNumber"] !== 4 ||
          priorContinuation.evidence["nextReconciledReplayCount"] !== 2
        ) {
          return conflict("The immutable governed render.video continuation for attempt four is required.");
        }

        const expectedV2RequestHash = requestHashV2(input);
        const existingV2 = await client.query<ExistingContinuationRow>(
          `SELECT evidence_hash,evidence FROM render_video_subtitle_continuations
           WHERE step_run_id=$1 AND workflow_run_id=$2 AND workspace_id=$3`,
          [input.stepRunId, input.workflowRunId, input.workspaceId],
        );
        if (existingV2.rowCount === 1) {
          const evidence = existingV2.rows[0]!.evidence;
          if (
            evidence["requestHash"] !== expectedV2RequestHash ||
            evidence["evidenceHash"] !== existingV2.rows[0]!.evidence_hash
          ) {
            return conflict("A different immutable render.video subtitle continuation already exists.");
          }
          await client.query("COMMIT");
          return resultFromEvidence(evidence);
        }

        if (
          candidate.step_key !== "render.video" || candidate.status !== "BLOCKED" ||
          candidate.attempt_count !== 4 || candidate.max_attempts !== 1 ||
          candidate.manual_retry_count !== 1 || candidate.max_manual_retries !== 1 ||
          candidate.reconciled_replay_count !== 2 || candidate.version !== input.expectedVersion ||
          candidate.error_code !== "SUBTITLE_BURN_EVIDENCE_INVALID" ||
          candidate.error_details?.["retryable"] !== false ||
          candidate.error_details?.["reconciliationRequired"] === true ||
          candidate.error_details?.["classification"] === "UNKNOWN_RESULT" ||
          candidate.output_ref !== null ||
          candidate.production_run_id !== s10bis019RenderVideoSubtitleContinuationAuthorityV2.productionRunId ||
          candidate.workflow_status !== "RUNNING" || candidate.production_status !== "RUNNING"
        ) {
          return conflict("The step is not the exact fourth-attempt render.video subtitle failure.");
        }

        const readyArtifact = await client.query(
          `SELECT 1 FROM artifacts
           WHERE workspace_id=$1 AND production_run_id=$2
             AND artifact_type='VIDEO_MASTER' AND status='READY'
           LIMIT 1`,
          [input.workspaceId, candidate.production_run_id],
        );
        if (readyArtifact.rowCount !== 0) {
          return conflict("A READY render.video artifact already exists.");
        }

        const attempts = await client.query<AttemptRow>(
          `SELECT job_id,queue_name,attempt_number,status,recovery_policy,job_payload,error_code
           FROM job_attempts WHERE step_run_id=$1 ORDER BY attempt_number FOR UPDATE`,
          [input.stepRunId],
        );
        const expectedErrors = [
          "SEGMENT_RENDER_OUTPUT_INVALID",
          "VIDEO_CONCAT_OUTPUT_INVALID",
          "AUDIO_MIX_NARRATION_INVALID",
          "SUBTITLE_BURN_EVIDENCE_INVALID",
        ];
        if (
          attempts.rowCount !== 4 ||
          attempts.rows.some((attempt, index) =>
            attempt.attempt_number !== index + 1 ||
            attempt.status !== "FAILED" ||
            attempt.recovery_policy !== "AUTOMATIC" ||
            attempt.error_code !== expectedErrors[index])
        ) {
          return conflict("The exact four failed render.video attempts are required.");
        }

        const payloads = attempts.rows.map((attempt) => requirePayload(attempt, candidate));
        const previous = attempts.rows[3]!;
        const previousPayload = payloads[3]!;
        if (
          payloads.some((payload) => payload["idempotencyKey"] !== previousPayload["idempotencyKey"]) ||
          attempts.rows.some((attempt) => attempt.queue_name !== previous.queue_name)
        ) {
          return conflict("The retained render.video attempts do not share one immutable identity.");
        }

        const approvedAt = input.now.toISOString();
        const evidenceBody = {
          schemaVersion: "render-video-continuation.v2" as const,
          scope: "S10BIS_019_RENDER_VIDEO_SUBTITLE_CONTINUATION" as const,
          workspaceId: input.workspaceId,
          workflowRunId: input.workflowRunId,
          productionRunId: candidate.production_run_id,
          stepRunId: input.stepRunId,
          correlationId: input.correlationId,
          requiredRevision: input.sourceRevision,
          originalStepVersion: input.expectedVersion,
          priorAttemptCount: 4,
          manualRetryCount: 1,
          maxManualRetries: 1,
          priorReconciledReplayCount: 2,
          nextAttemptNumber: 5,
          nextReconciledReplayCount: 3,
          priorJobId: previous.job_id,
          priorContinuationEvidenceHash: priorContinuation.evidence_hash,
          maxUses: 1,
          useCount: 1,
          approvedBy: input.requestedBy,
          approvedAt,
          consumedAt: approvedAt,
          reason: input.reason,
          requestHash: expectedV2RequestHash,
        };
        const evidence = { ...evidenceBody, evidenceHash: hash(evidenceBody) };

        await client.query(
          `INSERT INTO render_video_subtitle_continuations(
             step_run_id,workspace_id,workflow_run_id,production_run_id,approved_by,approved_at,
             consumed_at,required_revision,max_uses,use_count,prior_continuation_evidence_hash,
             evidence_hash,evidence)
           VALUES($1,$2,$3,$4,$5,$6,$6,$7,1,1,$8,$9,$10::jsonb)`,
          [
            input.stepRunId,
            input.workspaceId,
            input.workflowRunId,
            candidate.production_run_id,
            input.requestedBy,
            approvedAt,
            input.sourceRevision,
            priorContinuation.evidence_hash,
            evidence.evidenceHash,
            evidence,
          ],
        );

        const requeued = await client.query(
          `UPDATE step_runs
           SET status='QUEUED',reconciled_replay_count=3,lease_owner=NULL,lease_expires_at=NULL,
               error_code=NULL,error_details=jsonb_build_object(
                 'reconciledReplayPending',true,
                 'continuationScope','S10BIS_019_RENDER_VIDEO_SUBTITLE_CONTINUATION',
                 'continuationEvidenceHash',$2::text),
               started_at=NULL,finished_at=NULL,version=version+1
           WHERE id=$1 AND workflow_run_id=$3 AND version=$4 AND status='BLOCKED'
           RETURNING version`,
          [input.stepRunId, evidence.evidenceHash, input.workflowRunId, input.expectedVersion],
        );
        if (requeued.rowCount !== 1) {
          throw new Error("The locked render.video subtitle StepRun could not be requeued.");
        }

        const nextAttemptNumber = 5;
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
          [input.stepRunId, nextJobId, previous.queue_name, nextAttemptNumber, nextPayload],
        );
        if (insertedAttempt.rowCount !== 1) {
          throw new Error("The render.video subtitle continuation JobAttempt already exists.");
        }

        await client.query(
          `INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,
             correlation_id,before_summary,after_summary)
           VALUES(gen_random_uuid(),$1,'USER',$2,'RENDER_VIDEO_SUBTITLE_CONTINUATION_AUTHORIZED',
             'STEP_RUN',$3,$4,$5::jsonb,$6::jsonb)`,
          [
            input.workspaceId,
            input.requestedBy,
            input.stepRunId,
            input.correlationId,
            {
              status: "BLOCKED",
              attemptCount: 4,
              manualRetryCount: 1,
              reconciledReplayCount: 2,
              errorCode: "SUBTITLE_BURN_EVIDENCE_INVALID",
            },
            {
              status: "QUEUED",
              attemptCount: 4,
              manualRetryCount: 1,
              reconciledReplayCount: 3,
              nextAttemptNumber: 5,
              evidenceHash: evidence.evidenceHash,
              requiredRevision: input.sourceRevision,
              maxUses: 1,
              reason: input.reason,
            },
          ],
        );

        await client.query("COMMIT");
        return resultFromEvidence(evidence);
      }
      if (existing.rowCount === 1) {
        const evidence = existing.rows[0]!.evidence;
        if (evidence["requestHash"] !== expectedRequestHash) {
          return conflict("A different immutable render.video continuation already exists.");
        }
        await client.query("COMMIT");
        return resultFromEvidence(evidence);
      }

      if (
        candidate.step_key !== "render.video" || candidate.status !== "BLOCKED" ||
        candidate.attempt_count !== 3 || candidate.max_attempts !== 1 ||
        candidate.manual_retry_count !== 1 || candidate.max_manual_retries !== 1 ||
        candidate.reconciled_replay_count !== 1 || candidate.version !== input.expectedVersion ||
        candidate.error_code !== "AUDIO_MIX_NARRATION_INVALID" ||
        candidate.error_details?.["retryable"] !== false || candidate.output_ref !== null ||
        candidate.production_run_id !== s10bis019RenderVideoContinuationAuthorityV1.productionRunId ||
        candidate.workflow_status !== "RUNNING" || candidate.production_status !== "RUNNING"
      ) {
        return conflict("The step is not the exact third-attempt render.video acceptance failure.");
      }

      const priorRecovery = await client.query<RecoveryRow>(
        `SELECT evidence_hash,evidence FROM render_video_recoveries
         WHERE step_run_id=$1 AND workflow_run_id=$2 AND workspace_id=$3`,
        [input.stepRunId, input.workflowRunId, input.workspaceId],
      );
      const recovery = priorRecovery.rows[0];
      if (
        priorRecovery.rowCount !== 1 || recovery === undefined ||
        recovery.evidence["schemaVersion"] !== "render-video-recovery.v1" ||
        recovery.evidence["scope"] !== "S10BIS_019_RENDER_VIDEO_RECOVERY" ||
        recovery.evidence["nextAttemptNumber"] !== 3 ||
        recovery.evidence["nextReconciledReplayCount"] !== 1 ||
        recovery.evidence["evidenceHash"] !== recovery.evidence_hash
      ) {
        return conflict("The immutable governed render.video recovery for attempt three is required.");
      }

      const attempts = await client.query<AttemptRow>(
        `SELECT job_id,queue_name,attempt_number,status,recovery_policy,job_payload,error_code
         FROM job_attempts WHERE step_run_id=$1 ORDER BY attempt_number FOR UPDATE`,
        [input.stepRunId],
      );
      if (
        attempts.rowCount !== 3 ||
        attempts.rows[0]?.attempt_number !== 1 ||
        attempts.rows[1]?.attempt_number !== 2 ||
        attempts.rows[2]?.attempt_number !== 3 ||
        attempts.rows.some((attempt) => attempt.status !== "FAILED" || attempt.recovery_policy !== "AUTOMATIC") ||
        attempts.rows[0]?.error_code !== "SEGMENT_RENDER_OUTPUT_INVALID" ||
        attempts.rows[1]?.error_code !== "VIDEO_CONCAT_OUTPUT_INVALID" ||
        attempts.rows[2]?.error_code !== "AUDIO_MIX_NARRATION_INVALID"
      ) {
        return conflict("The exact three failed render.video attempts are required.");
      }

      const firstPayload = requirePayload(attempts.rows[0]!, candidate);
      const secondPayload = requirePayload(attempts.rows[1]!, candidate);
      const previous = attempts.rows[2]!;
      const previousPayload = requirePayload(previous, candidate);
      if (
        firstPayload["idempotencyKey"] !== secondPayload["idempotencyKey"] ||
        firstPayload["idempotencyKey"] !== previousPayload["idempotencyKey"] ||
        attempts.rows[0]!.queue_name !== attempts.rows[1]!.queue_name ||
        attempts.rows[0]!.queue_name !== previous.queue_name
      ) {
        return conflict("The retained render.video attempts do not share one immutable identity.");
      }

      const approvedAt = input.now.toISOString();
      const evidenceBody = {
        schemaVersion: "render-video-continuation.v1" as const,
        scope: "S10BIS_019_RENDER_VIDEO_CONTINUATION" as const,
        workspaceId: input.workspaceId,
        workflowRunId: input.workflowRunId,
        productionRunId: candidate.production_run_id,
        stepRunId: input.stepRunId,
        correlationId: input.correlationId,
        originalStepVersion: input.expectedVersion,
        priorAttemptCount: 3,
        manualRetryCount: 1,
        maxManualRetries: 1,
        priorReconciledReplayCount: 1,
        nextAttemptNumber: 4,
        nextReconciledReplayCount: 2,
        priorJobId: previous.job_id,
        priorRecoveryEvidenceHash: recovery.evidence_hash,
        approvedBy: input.requestedBy,
        approvedAt,
        reason: input.reason,
        requestHash: expectedRequestHash,
      };
      const evidence = { ...evidenceBody, evidenceHash: hash(evidenceBody) };

      await client.query(
        `INSERT INTO render_video_continuations(step_run_id,workspace_id,workflow_run_id,production_run_id,
           approved_by,approved_at,evidence_hash,evidence)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
        [
          input.stepRunId,
          input.workspaceId,
          input.workflowRunId,
          candidate.production_run_id,
          input.requestedBy,
          approvedAt,
          evidence.evidenceHash,
          evidence,
        ],
      );

      const requeued = await client.query(
        `UPDATE step_runs
         SET status='QUEUED',reconciled_replay_count=2,lease_owner=NULL,lease_expires_at=NULL,
             error_code=NULL,error_details=jsonb_build_object(
               'reconciledReplayPending',true,
               'continuationScope','S10BIS_019_RENDER_VIDEO_CONTINUATION',
               'continuationEvidenceHash',$2::text),
             started_at=NULL,finished_at=NULL,version=version+1
         WHERE id=$1 AND workflow_run_id=$3 AND version=$4 AND status='BLOCKED'
         RETURNING version`,
        [input.stepRunId, evidence.evidenceHash, input.workflowRunId, input.expectedVersion],
      );
      if (requeued.rowCount !== 1) {
        throw new Error("The locked render.video StepRun could not be requeued.");
      }

      const nextAttemptNumber = 4;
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
        [input.stepRunId, nextJobId, previous.queue_name, nextAttemptNumber, nextPayload],
      );
      if (insertedAttempt.rowCount !== 1) {
        throw new Error("The render.video continuation JobAttempt already exists.");
      }

      await client.query(
        `INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,
           correlation_id,before_summary,after_summary)
         VALUES(gen_random_uuid(),$1,'USER',$2,'RENDER_VIDEO_CONTINUATION_AUTHORIZED','STEP_RUN',$3,$4,$5::jsonb,$6::jsonb)`,
        [
          input.workspaceId,
          input.requestedBy,
          input.stepRunId,
          input.correlationId,
          {
            status: "BLOCKED",
            attemptCount: 3,
            manualRetryCount: 1,
            reconciledReplayCount: 1,
            errorCode: "AUDIO_MIX_NARRATION_INVALID",
          },
          {
            status: "QUEUED",
            attemptCount: 3,
            manualRetryCount: 1,
            reconciledReplayCount: 2,
            nextAttemptNumber: 4,
            evidenceHash: evidence.evidenceHash,
            reason: input.reason,
          },
        ],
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
