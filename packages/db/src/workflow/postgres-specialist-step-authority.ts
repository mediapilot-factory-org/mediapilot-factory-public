import type {
  academyPilotWorkflowV1,
  SpecialistExecutionReceipt,
  SpecialistStepAuthority,
  SpecialistStepBinding,
  StepHandlerInput,
} from "@mediapilot/application";
import { hasValidSpecialistCorrectionTarget } from "@mediapilot/application";
import { isDeepStrictEqual } from "node:util";
import type { Pool } from "pg";

type AcademyPilotStepKey = typeof academyPilotWorkflowV1.graph.steps[number]["key"];

/**
 * Adds the existing PostgreSQL claim fence to an independently trusted mission
 * and artifact authority. This is not a mission registry or an executor.
 * No runtime registration until the Core mission admission and executor
 * verification implementations have been qualified.
 */
export class PostgresSpecialistStepAuthority implements SpecialistStepAuthority {
  constructor(
    private readonly pool: Pick<Pool, "query">,
    private readonly missionAuthority: SpecialistStepAuthority,
    /** Candidate Academy registration never falls back to the production fence. */
    private readonly academyStepKey?: AcademyPilotStepKey,
  ) {}

  async resolve(input: StepHandlerInput): Promise<SpecialistStepBinding | null> {
    if (input.signal.aborted ||
        (this.academyStepKey !== undefined && input.stepRun.stepKey !== this.academyStepKey)) return null;
    const binding = await this.missionAuthority.resolve(input);
    if (!binding ||
        binding.workflowRunId !== input.stepRun.workflowRunId ||
        binding.stepRunId !== input.stepRun.id ||
        binding.attemptId !== input.stepRun.jobAttemptId ||
        binding.leaseOwner !== input.stepRun.leaseOwner ||
        binding.claimVersion !== input.stepRun.version ||
        !(await this.hasCurrentClaim(binding)) ||
        !(await this.hasPersistedReviewTarget(binding)) ||
        !(await this.hasPersistedCorrectionTarget(binding)) ||
        input.signal.aborted) return null;
    return binding;
  }

  async verify(binding: SpecialistStepBinding, receipt: SpecialistExecutionReceipt): Promise<boolean> {
    // Re-check after external verification, which may take longer than a lease.
    // ExecuteStepJob's existing transactional completion is the final fence.
    if (!isDeepStrictEqual(binding.correctionTarget,receipt.correctionTarget) ||
        !(await this.hasCurrentClaim(binding)) || !(await this.hasPersistedReviewTarget(binding)) ||
        !(await this.hasPersistedCorrectionTarget(binding))) return false;
    if (!(await this.missionAuthority.verify(binding, receipt))) return false;
    return (await this.hasPersistedReviewTarget(binding)) &&
      (await this.hasPersistedCorrectionTarget(binding)) && this.hasCurrentClaim(binding);
  }

  /** A reviewer may inspect only an already completed, attested delivery in
   * the same workflow. A delegate's nominated digest alone is not a durable
   * delivery. M0 additionally requires the exact preceding writer step.
   */
  private async hasPersistedReviewTarget(binding: SpecialistStepBinding): Promise<boolean> {
    const target = binding.reviewTarget;
    if (!target) return true;
    if (target.workspaceId !== binding.workspaceId ||
        target.channelId !== binding.channelId ||
        target.missionId === binding.missionId ||
        target.roleId === binding.roleId || target.executorId === binding.executorId ||
        ![target.missionId,target.roleId,target.executorId].every(value =>
          typeof value === "string" && value.trim().length > 0) ||
        typeof target.artifactSha256 !== "string" || !/^[a-f0-9]{64}$/u.test(target.artifactSha256)) return false;
    const result = await this.pool.query(
      `SELECT delivery.id
        FROM step_runs AS delivery
        JOIN workflow_runs AS workflow ON workflow.id=delivery.workflow_run_id
        JOIN step_runs AS reviewer ON reviewer.id=$2 AND reviewer.workflow_run_id=workflow.id
        JOIN job_attempts AS attempt ON attempt.step_run_id=delivery.id
          AND attempt.id::text=delivery.output_ref->>'attemptId'
          AND attempt.attempt_number=delivery.attempt_count
        WHERE delivery.workflow_run_id=$1 AND delivery.id<>$2
          AND delivery.status='SUCCEEDED' AND delivery.finished_at IS NOT NULL
          AND attempt.status='COMPLETED' AND attempt.finished_at IS NOT NULL
          AND delivery.output_ref->>'schemaVersion'='specialist-step-receipt.v1'
          AND delivery.output_ref->>'stepRunId'=delivery.id::text
          AND delivery.output_ref->>'workflowRunId'=delivery.workflow_run_id::text
          AND delivery.output_ref->>'workspaceId'=$3
          AND delivery.output_ref->>'channelId'=$4
          AND delivery.output_ref->>'missionId'=$5
          AND delivery.output_ref->>'roleId'=$6
          AND delivery.output_ref->>'executorId'=$7
          AND delivery.output_ref->>'artifactSha256'=$8
          AND delivery.output_ref->>'leaseOwner'=attempt.worker_id
          AND NULLIF(btrim(delivery.output_ref->>'executionId'),'') IS NOT NULL
          AND NULLIF(btrim(delivery.output_ref->>'artifactRef'),'') IS NOT NULL
          AND delivery.output_ref->'reviewVerdict'='null'::jsonb
          AND (workflow.workflow_scope='PRODUCTION' OR (
            workflow.workflow_scope='SPECIALIST_MISSION'
            AND delivery.id::text=$5
            AND delivery.step_key=CASE reviewer.step_key
              WHEN 'specialist.review' THEN 'specialist.execute'
              WHEN 'specialist.recheck' THEN 'specialist.correct' END
            AND delivery.input_ref->>'executorId'=$7
            AND delivery.input_ref->>'roleId'=$6
            AND delivery.input_ref->>'requestFingerprint'=reviewer.input_ref->>'requestFingerprint'
          ))
        LIMIT 2`,
      [binding.workflowRunId,binding.stepRunId,binding.workspaceId,binding.channelId,
        target.missionId,target.roleId,target.executorId,target.artifactSha256],
    );
    return result.rowCount === 1;
  }

  /** The correction source is the exact durable Core progression decision,
   * not a prompt-selected artifact. Verify both completed attempts and the
   * independent rejection before and after the provider's verification. */
  private async hasPersistedCorrectionTarget(binding: SpecialistStepBinding): Promise<boolean> {
    const target=binding.correctionTarget;
    if (!target) return this.academyStepKey!=="specialist.correct";
    if (!hasValidSpecialistCorrectionTarget(binding)) return false;
    const source=target.source,review=target.rejectedReview;
    const result=await this.pool.query(
      `SELECT progress.id
        FROM workflow_runs AS workflow
        JOIN step_runs AS correction ON correction.workflow_run_id=workflow.id AND correction.id=$4
        JOIN job_attempts AS current_attempt ON current_attempt.step_run_id=correction.id AND current_attempt.id=$5
        JOIN step_runs AS draft ON draft.workflow_run_id=workflow.id AND draft.step_key='specialist.execute'
        JOIN step_runs AS review ON review.workflow_run_id=workflow.id AND review.step_key='specialist.review'
        JOIN job_attempts AS draft_attempt ON draft_attempt.step_run_id=draft.id
          AND draft_attempt.id::text=draft.output_ref->>'attemptId' AND draft_attempt.attempt_number=draft.attempt_count
        JOIN job_attempts AS review_attempt ON review_attempt.step_run_id=review.id
          AND review_attempt.id::text=review.output_ref->>'attemptId' AND review_attempt.attempt_number=review.attempt_count
        JOIN audit_logs AS progress ON progress.workspace_id=workflow.workspace_id
          AND progress.resource_id=workflow.id::text AND progress.correlation_id=workflow.correlation_id
        WHERE workflow.id=$1 AND workflow.workspace_id=$2 AND workflow.mission_channel_profile_id=$3
          AND workflow.workflow_scope='SPECIALIST_MISSION' AND workflow.production_run_id IS NULL
          AND workflow.status='RUNNING' AND workflow.current_stage='specialist.correct'
          AND correction.step_key='specialist.correct' AND correction.status='RUNNING'
          AND draft.id::text=$6 AND review.id::text=$7
          AND draft.status='SUCCEEDED' AND review.status='SUCCEEDED'
          AND draft.finished_at IS NOT NULL AND review.finished_at IS NOT NULL
          AND draft_attempt.status='COMPLETED' AND review_attempt.status='COMPLETED'
          AND draft_attempt.finished_at IS NOT NULL AND review_attempt.finished_at IS NOT NULL
          AND draft.output_ref @> $8::jsonb AND review.output_ref @> $9::jsonb
          AND draft.output_ref @> jsonb_build_object('schemaVersion','specialist-step-receipt.v1',
              'stepRunId',draft.id::text,'workflowRunId',workflow.id::text,'workspaceId',$2::text,'channelId',$3::text,
              'leaseOwner',draft_attempt.worker_id,'claimVersion',draft.version-1,'reviewVerdict',NULL::text)
          AND review.output_ref @> jsonb_build_object('schemaVersion','specialist-step-receipt.v1',
              'stepRunId',review.id::text,'workflowRunId',workflow.id::text,'workspaceId',$2::text,'channelId',$3::text,
              'leaseOwner',review_attempt.worker_id,'claimVersion',review.version-1,'reviewVerdict','REJECT',
              'reviewedMissionId',$6::text,'reviewedRoleId',$8::jsonb->>'roleId',
              'reviewedExecutorId',$8::jsonb->>'executorId','reviewedArtifactSha256',$8::jsonb->>'artifactSha256')
          AND draft.input_ref->>'requestFingerprint'=correction.input_ref->>'requestFingerprint'
          AND review.input_ref->>'requestFingerprint'=correction.input_ref->>'requestFingerprint'
          AND progress.action='ACADEMY_M0_PROGRESSED' AND progress.resource_type='WORKFLOW_RUN'
          AND progress.actor_type='SYSTEM' AND progress.actor_id='scheduler'
          AND progress.after_summary->>'schemaVersion'='academy-m0-progression.v1'
          AND progress.after_summary->>'requestFingerprint'=correction.input_ref->>'requestFingerprint'
          AND progress.after_summary->>'fromStage'='specialist.review'
          AND progress.after_summary->'decision'->>'outcome'='QUEUE_NEXT'
          AND progress.after_summary->'decision'->'job'=current_attempt.job_payload
          AND progress.after_summary->'decision'->'source'=$8::jsonb
          AND progress.after_summary->'decision'->'rejectedReview'=$9::jsonb
        LIMIT 2`,
      [binding.workflowRunId,binding.workspaceId,binding.channelId,binding.stepRunId,binding.attemptId,
        source.missionId,review.missionId,source,review],
    );
    return result.rowCount===1;
  }

  private async hasCurrentClaim(binding: SpecialistStepBinding): Promise<boolean> {
    const ids = [binding.workspaceId, binding.channelId, binding.workflowRunId,
      binding.stepRunId, binding.attemptId];
    // Reject malformed IDs without casting arbitrary untrusted values to uuid.
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
    if (!ids.every(id => typeof id === "string" && uuid.test(id)) ||
        !Number.isSafeInteger(binding.claimVersion) || binding.claimVersion < 1 ||
        typeof binding.leaseOwner !== "string" || !binding.leaseOwner.trim()) return false;
    if (this.academyStepKey !== undefined || binding.correctionTarget !== undefined) {
      return binding.missionId === binding.stepRunId && this.hasAcademyClaim(binding);
    }
    const result = await this.pool.query(
      `SELECT step.id
        FROM step_runs AS step
        JOIN workflow_runs AS workflow ON workflow.id=step.workflow_run_id
        JOIN production_runs AS production ON production.id=workflow.production_run_id
          AND production.workflow_run_id=workflow.id AND production.workspace_id=workflow.workspace_id
        JOIN channel_profiles AS channel ON channel.id=production.channel_profile_id
          AND channel.workspace_id=production.workspace_id
        JOIN stories AS story ON story.id=production.story_id
          AND story.workspace_id=production.workspace_id AND story.channel_profile_id=channel.id
        JOIN job_attempts AS attempt ON attempt.step_run_id=step.id
        WHERE workflow.workflow_scope='PRODUCTION'
          AND workflow.workspace_id=$1 AND channel.id=$2 AND workflow.id=$3 AND step.id=$4
          AND attempt.id=$5 AND step.lease_owner=$6 AND step.version=$7
          AND step.status='RUNNING' AND step.lease_expires_at>clock_timestamp()
          AND attempt.status='ACTIVE' AND attempt.worker_id=step.lease_owner
          AND attempt.attempt_number=step.attempt_count AND attempt.started_at IS NOT NULL`,
      [...ids,binding.leaseOwner,binding.claimVersion],
    );
    if (result.rowCount === 1) return true;
    if (result.rowCount !== 0 || binding.missionId !== binding.stepRunId) return false;
    return this.hasAcademyClaim(binding);
  }

  /** Candidate read fence for B5b. Does not admit steps, publish a job or
   * open migration 0069. Require the exact persisted Core admission and
   * immutable run identity in addition to the current durable claim. */
  private async hasAcademyClaim(binding: SpecialistStepBinding): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT step.id
        FROM step_runs AS step
        JOIN workflow_runs AS workflow ON workflow.id=step.workflow_run_id
        JOIN channel_profiles AS channel ON channel.id=workflow.mission_channel_profile_id
          AND channel.workspace_id=workflow.workspace_id
        JOIN workflow_definitions AS definition ON definition.id=workflow.workflow_definition_id
        JOIN workspaces AS workspace ON workspace.id=workflow.workspace_id
        JOIN job_attempts AS attempt ON attempt.step_run_id=step.id
        JOIN audit_logs AS audit ON audit.workspace_id=workflow.workspace_id
          AND audit.resource_type='WORKFLOW_RUN' AND audit.resource_id=workflow.id::text
          AND audit.action='ACADEMY_M0_ADMITTED' AND audit.actor_type='USER'
          AND audit.correlation_id=workflow.correlation_id
        JOIN workspace_memberships AS membership ON membership.workspace_id=workspace.id
          AND membership.user_id::text=audit.actor_id::text AND membership.role='OWNER'
        JOIN users AS owner ON owner.id=membership.user_id
        WHERE workflow.workflow_scope='SPECIALIST_MISSION' AND workflow.production_run_id IS NULL
          AND workflow.status='RUNNING' AND workflow.current_stage=step.step_key
          AND ($13::text IS NULL OR step.step_key=$13::text)
          AND workflow.workspace_id=$1 AND channel.id=$2 AND workflow.id=$3 AND step.id=$4
          AND channel.status='ACTIVE' AND workspace.status='ACTIVE' AND owner.status='ACTIVE'
          AND definition.key='specialist-mission'
          AND definition.version_number=1 AND definition.status='PUBLISHED'
          AND attempt.id=$5 AND step.lease_owner=$6 AND step.version=$7
          AND step.status='RUNNING' AND step.lease_expires_at>clock_timestamp()
          AND attempt.status='ACTIVE' AND attempt.worker_id=step.lease_owner
          AND attempt.attempt_number=step.attempt_count AND attempt.started_at IS NOT NULL
          AND step.max_attempts=1 AND attempt.attempt_number=1
          AND attempt.queue_name='mediapilot-steps' AND attempt.recovery_policy='RECONCILE_BEFORE_REPLAY'
          AND attempt.job_payload->>'contractVersion'='1'
          AND attempt.job_payload->>'workspaceId'=$1::text
          AND attempt.job_payload->>'workflowRunId'=$3::text
          AND attempt.job_payload->>'resourceId'=$3::text
          AND attempt.job_payload->>'stepRunId'=$4::text
          AND attempt.job_payload->>'stepKey'=step.step_key
          AND attempt.job_payload->>'jobType'=step.step_key
          AND attempt.job_payload->>'jobId'=attempt.job_id
          AND attempt.job_payload->>'attemptNumber'=attempt.attempt_number::text
          AND attempt.job_payload->>'correlationId'=workflow.correlation_id::text
          AND step.input_ref @> jsonb_build_object(
            'schemaVersion','academy-m0-step-input.v1','scope','SPECIALIST_MISSION',
            'missionId',$4::text,'stepRunId',$4::text,'workflowRunId',$3::text,
            'workspaceId',$1::text,'channelId',$2::text,'roleId',$8::text,
            'mandateVersion',$9::text,'inputVersion',$10::text,'executorId',$11::text,
            'billingMode','INCLUDED_QUOTA','additionalBudgetMicros',0,'paidFallbackAllowed',false)
          AND step.input_ref->>'stepKey'=step.step_key
          AND step.input_ref->>'inputSha256' ~ '^[0-9a-f]{64}$'
          AND step.input_ref->>'requestFingerprint' ~ '^[0-9a-f]{64}$'
          AND step.input_ref->>'workflowContentHash'=definition.content_hash
          AND step.input_ref->>'admissionExpiresAt'>to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
          AND (step.step_key='specialist.correct')=$14::boolean
          AND ((step.step_key IN ('specialist.execute','specialist.correct') AND $8='PENELOPE' AND NOT $12::boolean)
            OR (step.step_key IN ('specialist.review','specialist.recheck') AND $8='OSCAR' AND $12::boolean))
          AND audit.after_summary->>'schemaVersion'='academy-m0-admission.v1'
          AND audit.after_summary->>'fingerprint'=step.input_ref->>'requestFingerprint'
          AND audit.after_summary->>'workflowContentHash'=definition.content_hash
          AND audit.after_summary->>'authorityRef'=step.input_ref->>'authorityRef'
          AND audit.after_summary->>'expiresAt'=step.input_ref->>'admissionExpiresAt'
          AND audit.after_summary->'additionalBudgetMicros'='0'::jsonb
          AND audit.after_summary->'request' @> jsonb_build_object(
            'requestId',$3::text,'workspaceId',$1::text,'channelProfileId',$2::text,
            'requestedBy',audit.actor_id::text,'correlationId',workflow.correlation_id::text,
            'fixtureCase',step.input_ref->>'fixtureCase','inputSha256',step.input_ref->>'inputSha256')
          AND audit.actor_id::text=step.input_ref->>'requestedBy'
          AND audit.after_summary->'steps' @> jsonb_build_array(jsonb_build_object(
            'id',$4::text,'stepKey',step.step_key,'roleId',$8::text,'executorId',$11::text,
            'executorAuthorizationRef',step.input_ref->>'executorAuthorizationRef','maxAttempts',1))
          AND NULLIF(step.input_ref->>'executorAuthorizationRef','') IS NOT NULL
          AND NULLIF(step.input_ref->>'authorityRef','') IS NOT NULL
        LIMIT 2`,
      [binding.workspaceId,binding.channelId,binding.workflowRunId,binding.stepRunId,binding.attemptId,
        binding.leaseOwner,binding.claimVersion,binding.roleId,binding.mandateVersion,binding.inputVersion,
        binding.executorId,Boolean(binding.reviewTarget),this.academyStepKey??null,Boolean(binding.correctionTarget)],
    );
    return result.rowCount === 1;
  }
}
