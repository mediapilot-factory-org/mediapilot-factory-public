import { createHash } from "node:crypto";

import {
  canonicalizeJsonValue,
  type ReconcileStepJobInput,
  type ReconcileStepJobResult,
  type StepJobReconciliationRepository,
} from "@mediapilot/application";
import { JobIdentityV1 } from "@mediapilot/domain";
import type { Pool, PoolClient, QueryResultRow } from "pg";

interface CandidateRow extends QueryResultRow {
  workspace_id: string;
  workflow_run_id: string;
  production_run_id: string;
  step_run_id: string;
  step_key: string;
  job_attempt_id: string;
  attempt_number: number;
  attempt_status: string;
  attempt_error_code: string | null;
  attempt_queue_name: string;
  step_status: string;
  step_error_code: string | null;
  step_attempt_count: number;
  step_max_attempts: number;
  manual_retry_count: number;
  reconciled_replay_count: number;
  job_payload: Record<string, unknown>;
  script_version_id: string | null;
  reconciliation_evidence: Record<string, unknown> | null;
  reconciled_by: string | null;
  reconciled_at: Date | null;
  replay_authorized_at: Date | null;
}

interface ReconciledGenerationRow extends QueryResultRow {
  id: string;
  status: "CREATING" | "INVALID";
  invalid_code: string | null;
  artifact_id: string | null;
  provider_run_id: string | null;
  provider_request_id: string | null;
  manifest_json: Record<string, unknown> | null;
  attempt_number: number;
}

interface ProviderRow extends QueryResultRow {
  id: string;
  status: "STARTED" | "SUCCEEDED" | "FAILED" | "UNKNOWN";
  generation_id: string;
  generation_status: "CREATING" | "READY" | "INVALID";
  generation_lease_expires_at: Date | null;
  generation_artifact_id: string | null;
  prepared_piper_artifact_id: string | null;
  has_supertonic_checkpoint: boolean;
  winner_provider_run_id: string | null;
  external_request_id: string | null;
  input_characters: string | null;
  billable_characters: string | null;
  error_classification: string | null;
  error_code: string | null;
  started_at: Date;
  finished_at: Date | null;
  metadata: Record<string, unknown>;
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction failure.
  }
}

function hashEvidence(value: Readonly<Record<string, unknown>>): string {
  return createHash("sha256")
    .update(canonicalizeJsonValue(value), "utf8")
    .digest("hex");
}

export class PostgresStepJobReconciliationRepository
  implements StepJobReconciliationRepository {
  public constructor(private readonly pool: Pool) {}

  public async reconcile(
    input: ReconcileStepJobInput,
  ): Promise<ReconcileStepJobResult> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const operator = await client.query(
        `
          SELECT 1
          FROM workspace_memberships AS membership
          INNER JOIN users AS actor ON actor.id = membership.user_id
          WHERE membership.workspace_id = $1
            AND membership.user_id = $2
            AND membership.role IN ('OWNER', 'OPERATOR')
            AND actor.status = 'ACTIVE'
        `,
        [input.workspaceId, input.reconciledBy],
      );
      if (operator.rowCount !== 1) {
        await client.query("COMMIT");
        return { outcome: "NOT_ALLOWED" };
      }

      const selected = await client.query<CandidateRow>(
        `
          SELECT
            workflow.workspace_id,
            workflow.id AS workflow_run_id,
            workflow.production_run_id,
            step.id AS step_run_id,
            step.step_key,
            attempt.id AS job_attempt_id,
            attempt.attempt_number,
            attempt.status AS attempt_status,
            attempt.error_code AS attempt_error_code,
            attempt.queue_name AS attempt_queue_name,
            step.status AS step_status,
            step.error_code AS step_error_code,
            step.attempt_count AS step_attempt_count,
            step.max_attempts AS step_max_attempts,
            step.manual_retry_count,
            step.reconciled_replay_count,
            attempt.job_payload,
            attempt.reconciliation_evidence,
            attempt.reconciled_by,
            attempt.reconciled_at,
            attempt.replay_authorized_at,
            review.output_ref ->> 'scriptVersionId' AS script_version_id
          FROM job_attempts AS attempt
          INNER JOIN step_runs AS step ON step.id = attempt.step_run_id
          INNER JOIN workflow_runs AS workflow ON workflow.id = step.workflow_run_id
          LEFT JOIN step_runs AS review
            ON review.workflow_run_id = workflow.id
            AND review.step_key = 'review.script'
            AND review.status = 'SUCCEEDED'
          WHERE workflow.workspace_id = $1
            AND workflow.id = $2
            AND workflow.correlation_id = $6
            AND step.id = $3
            AND attempt.id = $4
            AND attempt.recovery_policy = 'RECONCILE_BEFORE_REPLAY'
            AND (
              (
                attempt.status = 'ACTIVE'
                AND step.status = 'RUNNING'
                AND step.lease_expires_at IS NOT NULL
                AND step.lease_expires_at <= $5
              )
              OR (
                attempt.status = 'FAILED'
                AND step.status = 'BLOCKED'
                AND step.step_key = 'media.generate_voice'
                AND step.attempt_count = attempt.attempt_number
                AND (
                  (attempt.attempt_number IN (1, 2)
                    AND step.error_code = 'AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT'
                    AND attempt.error_code = 'AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT'
                    AND step.reconciled_replay_count = attempt.attempt_number - 1)
                  OR
                  (attempt.attempt_number = 3
                    AND step.error_code = 'MEDIA_PRODUCTION_UNEXPECTED_ERROR'
                    AND attempt.error_code = 'MEDIA_PRODUCTION_UNEXPECTED_ERROR'
                    AND step.reconciled_replay_count = 2)
                )
              )
              OR (
                attempt.status = 'FAILED'
                AND attempt.replay_authorized_at IS NOT NULL
              )
            )
          FOR UPDATE OF attempt, step
        `,
        [
          input.workspaceId,
          input.workflowRunId,
          input.stepRunId,
          input.jobAttemptId,
          input.now,
          input.correlationId,
        ],
      );
      const candidate = selected.rows[0];
      if (candidate === undefined) {
        await client.query("COMMIT");
        return { outcome: "NOT_FOUND" };
      }

      const payload = candidate.job_payload;
      if (
        candidate.step_key !== "media.generate_voice" ||
        payload["contractVersion"] !== 1 ||
        payload["jobType"] !== "media.generate_voice" ||
        payload["stepKey"] !== "media.generate_voice" ||
        payload["workspaceId"] !== input.workspaceId ||
        payload["workflowRunId"] !== input.workflowRunId ||
        payload["stepRunId"] !== input.stepRunId ||
        payload["attemptNumber"] !== candidate.attempt_number ||
        candidate.attempt_number < 1 ||
        candidate.attempt_number > 3 ||
        typeof payload["correlationId"] !== "string" ||
        payload["correlationId"] !== input.correlationId ||
        typeof payload["idempotencyKey"] !== "string" ||
        payload["idempotencyKey"].trim() === "" ||
        typeof payload["jobId"] !== "string" ||
        !JobIdentityV1.matches(payload["jobId"], {
          queueName: candidate.attempt_queue_name,
          jobType: "media.generate_voice",
          stepRunId: input.stepRunId,
          idempotencyKey: payload["idempotencyKey"],
          attemptNumber: candidate.attempt_number,
        }) ||
        candidate.production_run_id === null ||
        candidate.script_version_id === null
      ) {
        await client.query("COMMIT");
        return { outcome: "NOT_ALLOWED" };
      }

      const terminalReplay = candidate.attempt_status === "FAILED";

      if (candidate.replay_authorized_at !== null) {
        const evidence = candidate.reconciliation_evidence;
        if (candidate.attempt_number === 3) {
          const retainedProvider = evidence?.["providerEvidence"] as Record<string, unknown> | undefined;
          if (input.approval === undefined || retainedProvider?.["approval"] === undefined ||
            canonicalizeJsonValue(input.approval) !== canonicalizeJsonValue(retainedProvider["approval"])) {
            await client.query("COMMIT");
            return { outcome: "NOT_ALLOWED" };
          }
        }
        const evidenceHash = evidence?.["evidenceHash"];
        const outcome = evidence?.["outcome"];
        if (
          evidence === null ||
          evidence["schemaVersion"] !== "step-reconciliation-evidence.v1" ||
          evidence["workspaceId"] !== input.workspaceId ||
          evidence["workflowRunId"] !== input.workflowRunId ||
          evidence["stepRunId"] !== input.stepRunId ||
          evidence["jobAttemptId"] !== input.jobAttemptId ||
          evidence["correlationId"] !== input.correlationId ||
          evidence["reason"] !== input.reason ||
          (outcome !== "NO_PROVIDER_CALL" &&
            outcome !== "REUSABLE_SUCCESS" &&
            outcome !== "PARTIAL_PROVIDER_EFFECT_NON_REUSABLE" &&
            outcome !== "PROVIDER_SUCCESS_BYTES_IRRECOVERABLE") ||
          typeof evidenceHash !== "string" ||
          candidate.reconciled_by !== input.reconciledBy ||
          candidate.reconciled_at === null ||
          candidate.reconciled_at.getTime() !== candidate.replay_authorized_at.getTime()
        ) {
          throw new Error("Persisted JobAttempt reconciliation evidence is contradictory.");
        }
        const withoutHash = { ...evidence };
        delete withoutHash["evidenceHash"];
        if (hashEvidence(withoutHash) !== evidenceHash) {
          throw new Error("Persisted JobAttempt reconciliation evidence hash diverges.");
        }
        await client.query("COMMIT");
        return {
          outcome: "AUTHORIZED",
          value: {
            workspaceId: input.workspaceId,
            workflowRunId: input.workflowRunId,
            stepRunId: input.stepRunId,
            jobAttemptId: input.jobAttemptId,
            replayAuthorizedAt: new Date(candidate.replay_authorized_at.getTime()),
            evidenceHash,
            outcome,
          },
        };
      }

      const providers = await client.query<ProviderRow>(
        `
          SELECT
            provider.id,
            provider.status,
            generation.id AS generation_id,
            generation.status AS generation_status,
            generation.lease_expires_at AS generation_lease_expires_at,
            generation.artifact_id AS generation_artifact_id,
            CASE WHEN provider.provider_type='TTS_NATIVE' AND generation.manifest_sha256 IS NOT NULL AND EXISTS (
              SELECT 1 FROM artifacts artifact
              JOIN narrative_timings timing ON timing.artifact_id=artifact.id AND timing.workspace_id=artifact.workspace_id
                AND timing.generation_id=generation.id AND timing.status='CREATING'
              JOIN audio_quality_assessments assessment ON assessment.artifact_id=artifact.id AND assessment.workspace_id=artifact.workspace_id
                AND assessment.generation_id=generation.id AND assessment.status='CREATING'
              WHERE artifact.id=generation.artifact_id AND artifact.workspace_id=generation.workspace_id
                AND artifact.production_run_id=generation.production_run_id AND artifact.status='CREATING'
                AND artifact.artifact_type='AUDIO'
            ) THEN generation.artifact_id END AS prepared_piper_artifact_id,
            (provider.provider_type='TTS_NATIVE' AND provider.provider_name='supertonic-f1'
              AND provider.local_audio_checkpoint IS NOT NULL AND generation.step_run_id=$4
              AND generation.voice_config_content_hash=provider.metadata->>'voiceConfigHash'
              AND generation.ssml_hash=provider.metadata->>'ssmlHash'
              AND ((generation.artifact_id IS NULL AND generation.manifest_sha256 IS NULL)
                OR (generation.artifact_id IS NOT NULL AND generation.manifest_sha256 IS NOT NULL
                  AND generation.manifest_json->>'providerAudioSha256'=provider.local_audio_sha256
                  AND generation.manifest_json->>'artifactId'=generation.artifact_id::text))) AS has_supertonic_checkpoint,
            generation.provider_run_id AS winner_provider_run_id,
            provider.external_request_id,
            provider.input_characters::text,
            provider.billable_characters::text,
            provider.error_classification, provider.error_code,
            provider.started_at, provider.finished_at,
            provider.metadata
          FROM provider_runs AS provider
          INNER JOIN audio_master_generations AS generation
            ON generation.id = provider.audio_master_generation_id
            AND generation.workspace_id = provider.workspace_id
            AND generation.production_run_id = provider.production_run_id
          WHERE provider.workspace_id = $1
            AND provider.production_run_id = $2
            AND provider.provider_type IN ('TTS', 'TTS_NATIVE')
            AND generation.script_version_id = $3
          ORDER BY provider.started_at, provider.id
          FOR SHARE OF provider, generation
        `,
        [input.workspaceId, candidate.production_run_id, candidate.script_version_id, input.stepRunId],
      );

      let outcome: "NO_PROVIDER_CALL" | "REUSABLE_SUCCESS" |
        "PARTIAL_PROVIDER_EFFECT_NON_REUSABLE" |
        "PROVIDER_SUCCESS_BYTES_IRRECOVERABLE";
      let providerEvidence: Record<string, unknown>;
      const irrecoverableSuccess = candidate.attempt_number === 3;
      const external = input.externalEvidence;
      const externalWindowStart = Date.parse(external?.windowStart ?? "");
      const externalWindowEnd = Date.parse(external?.windowEnd ?? "");

      const exactPartialExternalSuccess = (
        provider: ProviderRow,
        expectedAttemptNumber: number,
      ): boolean => {
        const metadata = provider.metadata;
        return (
          provider.status === "UNKNOWN" &&
          provider.generation_status === "INVALID" &&
          provider.winner_provider_run_id === null &&
          provider.external_request_id === null &&
          provider.input_characters === null &&
          provider.billable_characters === null &&
          provider.error_classification === "UNKNOWN_RESULT" &&
          provider.error_code === "TTS_PROVIDER_UNTYPED_ERROR" &&
          provider.finished_at !== null &&
          metadata["correlationId"] === payload["correlationId"] &&
          metadata["scriptVersionId"] === candidate.script_version_id &&
          metadata["attemptNumber"] === expectedAttemptNumber &&
          metadata["maxAttempts"] === expectedAttemptNumber &&
          external?.source === "GOOGLE_CLOUD_MONITORING" &&
          external.service === "texttospeech.googleapis.com" &&
          external.method ===
            "google.cloud.texttospeech.v1beta1.TextToSpeech.SynthesizeSpeech" &&
          external.providerRunId === provider.id &&
          external.observedRequestCount === 1 &&
          external.successfulRequestCount === 1 &&
          Number.isFinite(externalWindowStart) &&
          Number.isFinite(externalWindowEnd) &&
          externalWindowStart <= provider.started_at.getTime() &&
          externalWindowEnd >= provider.finished_at.getTime() &&
          externalWindowEnd > externalWindowStart &&
          externalWindowEnd - externalWindowStart <= 300_000
        );
      };

      if (irrecoverableSuccess) {
        const approval = input.approval;
        const byAttempt = (attemptNumber: number) => providers.rows.find(
          (provider) => provider.metadata["attemptNumber"] === attemptNumber &&
            provider.metadata["maxAttempts"] === attemptNumber,
        );
        const first = byAttempt(1);
        const second = byAttempt(2);
        const third = byAttempt(3);
        const sameIdentity = (provider: ProviderRow | undefined): boolean =>
          provider !== undefined &&
          provider.metadata["correlationId"] === payload["correlationId"] &&
          provider.metadata["scriptVersionId"] === candidate.script_version_id &&
          provider.metadata["ssmlHash"] === third?.metadata["ssmlHash"] &&
          provider.metadata["voiceConfigHash"] === third?.metadata["voiceConfigHash"] &&
          provider.generation_id === third?.generation_id;
        const unknown = (provider: ProviderRow | undefined): boolean =>
          sameIdentity(provider) && provider!.status === "UNKNOWN" &&
          provider!.generation_status === "CREATING" &&
          provider!.winner_provider_run_id === third?.id &&
          provider!.error_classification === "UNKNOWN_RESULT";
        const succeededButUnusable = sameIdentity(third) &&
          third!.status === "SUCCEEDED" &&
          third!.generation_status === "CREATING" &&
          third!.winner_provider_run_id === third!.id &&
          third!.external_request_id === null && third!.finished_at !== null;
        if (
          approval === undefined || approval === null || typeof approval !== "object" ||
          Array.isArray(approval) || Object.keys(approval).length !== 5 ||
          approval.kind !== "IRRECOVERABLE_SUCCESSFUL_PROVIDER_RESPONSE" ||
          approval.scope !== "S10BIS_019_ATTEMPT4_VOICE_RECOVERY" ||
          approval.expectedNextAttempt !== 4 || approval.exactlyOneProviderCall !== true ||
          providers.rowCount !== 3 || !unknown(first) || !unknown(second) ||
          !succeededButUnusable || approval.providerRunId !== third!.id ||
          candidate.step_status !== "BLOCKED" ||
          candidate.step_error_code !== "MEDIA_PRODUCTION_UNEXPECTED_ERROR" ||
          candidate.attempt_error_code !== "MEDIA_PRODUCTION_UNEXPECTED_ERROR" ||
          candidate.step_attempt_count !== 3 || candidate.step_max_attempts !== 1 ||
          candidate.reconciled_replay_count !== 2 || candidate.manual_retry_count !== 0
        ) {
          await client.query("COMMIT");
          return { outcome: "EXTERNAL_RECONCILIATION_REQUIRED" };
        }
        const priorAttempts = await client.query<{
          attempt_number: number;
          status: string;
          replay_authorized_at: Date | null;
          outcome: string | null;
          provider_run_id: string | null;
        }>(`
          SELECT attempt.attempt_number, attempt.status, attempt.replay_authorized_at,
                 attempt.reconciliation_evidence ->> 'outcome' AS outcome,
                 attempt.reconciliation_evidence #>> '{providerEvidence,providerRunId}' AS provider_run_id
          FROM job_attempts AS attempt
          WHERE attempt.step_run_id = $1 AND attempt.attempt_number IN (1, 2)
          ORDER BY attempt.attempt_number
          FOR SHARE
        `, [input.stepRunId]);
        if (priorAttempts.rowCount !== 2 || priorAttempts.rows.some((attempt, index) =>
          attempt.attempt_number !== index + 1 || attempt.status !== "FAILED" ||
          attempt.replay_authorized_at === null ||
          attempt.outcome !== "PARTIAL_PROVIDER_EFFECT_NON_REUSABLE" ||
          attempt.provider_run_id !== (index === 0 ? first!.id : second!.id),
        )) {
          await client.query("COMMIT");
          return { outcome: "EXTERNAL_RECONCILIATION_REQUIRED" };
        }
        outcome = "PROVIDER_SUCCESS_BYTES_IRRECOVERABLE";
        providerEvidence = {
          providerRunCount: 3, providerRunId: third!.id,
          providerRunStatus: third!.status, priorProviderRunIds: [first!.id, second!.id],
          generationId: third!.generation_id, generationStatus: third!.generation_status,
          winnerProviderRunId: third!.id, approval,
        };
      } else if (providers.rowCount === 0) {
        if (candidate.attempt_number !== 1) {
          await client.query("COMMIT");
          return { outcome: "EXTERNAL_RECONCILIATION_REQUIRED" };
        }
        outcome = "NO_PROVIDER_CALL";
        providerEvidence = { providerRunCount: 0 };
      } else if (
        candidate.attempt_number === 1 &&
        providers.rowCount === 1 &&
        providers.rows[0] !== undefined
      ) {
        const provider = providers.rows[0];
        const metadata = provider.metadata;
        const identityMatches =
          metadata["correlationId"] === payload["correlationId"] &&
          metadata["scriptVersionId"] === candidate.script_version_id &&
          metadata["attemptNumber"] === 1 &&
          metadata["maxAttempts"] === 1;
        const expiredCreatingGeneration = !terminalReplay &&
          provider.generation_status === "CREATING" && provider.generation_lease_expires_at !== null &&
          provider.generation_lease_expires_at.getTime() <= input.now.getTime();
        const preparedPiper = provider.prepared_piper_artifact_id !== null && expiredCreatingGeneration;
        const supertonicCheckpoint = provider.has_supertonic_checkpoint && expiredCreatingGeneration &&
          (provider.generation_artifact_id === null || preparedPiper);
        if (
          provider.status === "SUCCEEDED" &&
          (provider.generation_status === "READY" || preparedPiper || supertonicCheckpoint) &&
          provider.winner_provider_run_id === provider.id &&
          identityMatches
        ) {
          outcome = "REUSABLE_SUCCESS";
          providerEvidence = {
            providerRunCount: 1,
            providerRunId: provider.id,
            providerRunStatus: provider.status,
            generationId: provider.generation_id,
            generationStatus: provider.generation_status,
            winnerProviderRunId: provider.winner_provider_run_id,
            ...(preparedPiper ? { preparedArtifactId: provider.prepared_piper_artifact_id } : {}),
            ...(supertonicCheckpoint ? { nativeVoiceCheckpointId: provider.id } : {}),
          };
        } else if (identityMatches && exactPartialExternalSuccess(provider, 1)) {
          outcome = "PARTIAL_PROVIDER_EFFECT_NON_REUSABLE";
          providerEvidence = {
            providerRunCount: 1,
            providerRunId: provider.id,
            providerRunStatus: provider.status,
            generationId: provider.generation_id,
            generationStatus: provider.generation_status,
            winnerProviderRunId: null,
            externalEvidence: {
              source: external!.source,
              service: external!.service,
              method: external!.method,
              providerRunId: external!.providerRunId,
              windowStart: external!.windowStart,
              windowEnd: external!.windowEnd,
              observedRequestCount: external!.observedRequestCount,
              successfulRequestCount: external!.successfulRequestCount,
            },
          };
        } else {
          await client.query("COMMIT");
          return { outcome: "EXTERNAL_RECONCILIATION_REQUIRED" };
        }
      } else if (
        candidate.attempt_number === 2 &&
        providers.rowCount === 2
      ) {
        const priorProvider = providers.rows.find(
          (provider) =>
            provider.metadata["attemptNumber"] === 1 &&
            provider.metadata["maxAttempts"] === 1,
        );
        const currentProvider = providers.rows.find(
          (provider) =>
            provider.metadata["attemptNumber"] === 2 &&
            provider.metadata["maxAttempts"] === 2,
        );
        const priorAttempt = await client.query<{
          status: string;
          replay_authorized_at: Date | null;
          reconciliation_evidence: Record<string, unknown> | null;
        }>(
          `
            SELECT status, replay_authorized_at, reconciliation_evidence
            FROM job_attempts
            WHERE step_run_id = $1
              AND attempt_number = 1
            FOR SHARE
          `,
          [input.stepRunId],
        );
        const priorEvidence = priorAttempt.rows[0]?.reconciliation_evidence;
        const priorProviderEvidence =
          priorEvidence?.["providerEvidence"] as Record<string, unknown> | undefined;
        const priorExternalEvidence =
          priorProviderEvidence?.["externalEvidence"] as Record<string, unknown> | undefined;
        const priorReconciliationValid =
          priorAttempt.rowCount === 1 &&
          priorAttempt.rows[0]?.status === "FAILED" &&
          priorAttempt.rows[0]?.replay_authorized_at !== null &&
          priorEvidence?.["schemaVersion"] === "step-reconciliation-evidence.v1" &&
          priorEvidence?.["outcome"] === "PARTIAL_PROVIDER_EFFECT_NON_REUSABLE" &&
          priorEvidence?.["workspaceId"] === input.workspaceId &&
          priorEvidence?.["workflowRunId"] === input.workflowRunId &&
          priorEvidence?.["stepRunId"] === input.stepRunId &&
          priorEvidence?.["correlationId"] === input.correlationId &&
          priorProvider !== undefined &&
          priorProviderEvidence?.["providerRunId"] === priorProvider.id &&
          priorExternalEvidence?.["providerRunId"] === priorProvider.id &&
          priorExternalEvidence?.["source"] === "GOOGLE_CLOUD_MONITORING" &&
          priorExternalEvidence?.["observedRequestCount"] === 1 &&
          priorExternalEvidence?.["successfulRequestCount"] === 1;
        const priorProviderValid =
          priorProvider !== undefined &&
          priorProvider.status === "UNKNOWN" &&
          priorProvider.generation_status === "INVALID" &&
          priorProvider.winner_provider_run_id === null &&
          priorProvider.external_request_id === null &&
          priorProvider.input_characters === null &&
          priorProvider.billable_characters === null &&
          priorProvider.error_classification === "UNKNOWN_RESULT" &&
          priorProvider.error_code === "TTS_PROVIDER_UNTYPED_ERROR" &&
          priorProvider.metadata["correlationId"] === payload["correlationId"] &&
          priorProvider.metadata["scriptVersionId"] === candidate.script_version_id;
        const currentProviderValid =
          currentProvider !== undefined &&
          exactPartialExternalSuccess(currentProvider, 2) &&
          priorProvider !== undefined &&
          currentProvider.generation_id === priorProvider.generation_id;
        if (!priorReconciliationValid || !priorProviderValid || !currentProviderValid) {
          await client.query("COMMIT");
          return { outcome: "EXTERNAL_RECONCILIATION_REQUIRED" };
        }
        outcome = "PARTIAL_PROVIDER_EFFECT_NON_REUSABLE";
        providerEvidence = {
          providerRunCount: 2,
          providerRunId: currentProvider!.id,
          providerRunStatus: currentProvider!.status,
          priorProviderRunIds: [priorProvider!.id],
          generationId: currentProvider!.generation_id,
          generationStatus: currentProvider!.generation_status,
          winnerProviderRunId: null,
          externalEvidence: {
            source: external!.source,
            service: external!.service,
            method: external!.method,
            providerRunId: external!.providerRunId,
            windowStart: external!.windowStart,
            windowEnd: external!.windowEnd,
            observedRequestCount: external!.observedRequestCount,
            successfulRequestCount: external!.successfulRequestCount,
          },
        };
      } else {
        await client.query("COMMIT");
        return { outcome: "EXTERNAL_RECONCILIATION_REQUIRED" };
      }

      let reconciledGeneration: ReconciledGenerationRow | undefined;
      if (terminalReplay) {
        if (
          (outcome !== "NO_PROVIDER_CALL" &&
            outcome !== "PARTIAL_PROVIDER_EFFECT_NON_REUSABLE" &&
            outcome !== "PROVIDER_SUCCESS_BYTES_IRRECOVERABLE") ||
          candidate.step_status !== "BLOCKED" ||
          candidate.step_error_code !== (irrecoverableSuccess
            ? "MEDIA_PRODUCTION_UNEXPECTED_ERROR"
            : "AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT") ||
          candidate.attempt_error_code !== (irrecoverableSuccess
            ? "MEDIA_PRODUCTION_UNEXPECTED_ERROR"
            : "AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT") ||
          candidate.step_attempt_count !== candidate.attempt_number ||
          candidate.reconciled_replay_count !== candidate.attempt_number - 1
        ) {
          await client.query("COMMIT");
          return { outcome: "EXTERNAL_RECONCILIATION_REQUIRED" };
        }
        const generations = await client.query<ReconciledGenerationRow>(
          `
            SELECT id, status, invalid_code, artifact_id,
                   provider_run_id, provider_request_id,
                   manifest_json, attempt_number
            FROM audio_master_generations
            WHERE workspace_id = $1
              AND production_run_id = $2
              AND workflow_run_id = $3
              AND step_run_id = $4
              AND script_version_id = $5
            FOR UPDATE
          `,
          [input.workspaceId, candidate.production_run_id,
           input.workflowRunId, input.stepRunId, candidate.script_version_id],
        );
        const generation = generations.rows[0];
        if (
          generations.rowCount !== 1 || generation === undefined ||
          generation.status !== (irrecoverableSuccess ? "CREATING" : "INVALID") ||
          generation.invalid_code !== (irrecoverableSuccess ? null : "AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT") ||
          generation.artifact_id !== null ||
          generation.provider_run_id !== (irrecoverableSuccess
            ? providerEvidence["providerRunId"]
            : null) ||
          generation.provider_request_id !== null || generation.manifest_json !== null ||
          generation.attempt_number !== candidate.attempt_number
        ) {
          await client.query("COMMIT");
          return { outcome: "EXTERNAL_RECONCILIATION_REQUIRED" };
        }
        reconciledGeneration = generation;
      }

      const evidenceWithoutHash = {
        schemaVersion: "step-reconciliation-evidence.v1",
        workspaceId: input.workspaceId,
        workflowRunId: input.workflowRunId,
        stepRunId: input.stepRunId,
        jobAttemptId: input.jobAttemptId,
        jobId: payload["jobId"],
        stepKey: candidate.step_key,
        attemptNumber: payload["attemptNumber"],
        correlationId: payload["correlationId"],
        scriptVersionId: candidate.script_version_id,
        outcome,
        providerEvidence,
        reason: input.reason,
      };
      const evidenceHash = hashEvidence(evidenceWithoutHash);
      const evidence = { ...evidenceWithoutHash, evidenceHash };

      const updated = await client.query(
        `
          UPDATE job_attempts
          SET reconciliation_evidence = $2::jsonb,
              reconciled_by = $3,
              reconciled_at = $4,
              replay_authorized_at = $4
          WHERE id = $1
            AND replay_authorized_at IS NULL
          RETURNING id
        `,
        [input.jobAttemptId, evidence, input.reconciledBy, input.now],
      );
      if (updated.rowCount !== 1) {
        throw new Error("The locked JobAttempt could not be reconciled.");
      }

      let replayJobId: string | null = null;
      if (terminalReplay) {
        if (reconciledGeneration === undefined) {
          throw new Error("Terminal voice reconciliation lost its generation authority.");
        }
        const reopened = irrecoverableSuccess ? { rowCount: 1 } : await client.query(
          `
            UPDATE audio_master_generations
            SET status = 'CREATING',
                lease_owner = 'reconciled-replay-pending',
                lease_expires_at = $2,
                attempt_number = attempt_number + 1,
                updated_at = $2,
                invalid_at = NULL,
                invalid_code = NULL,
                version = version + 1
            WHERE id = $1
              AND status = 'INVALID'
              AND invalid_code = 'AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT'
              AND artifact_id IS NULL
              AND provider_run_id IS NULL
              AND provider_request_id IS NULL
            RETURNING id
          `,
          [reconciledGeneration.id, input.now],
        );
        if (!irrecoverableSuccess && reopened.rowCount !== 1) {
          throw new Error("The reconciled Audio Master generation could not be reopened.");
        }

        const requeued = await client.query(
          `
            UPDATE step_runs
            SET status = 'QUEUED',
                reconciled_replay_count = reconciled_replay_count + 1,
                lease_owner = NULL,
                lease_expires_at = NULL,
                error_code = NULL,
                error_details = jsonb_build_object(
                  'reconciledReplayPending', true,
                  'reconciliationOutcome', $4::text,
                  'reconciliationEvidenceHash', $2::text
                ),
                started_at = NULL,
                finished_at = NULL,
                version = version + 1
            WHERE id = $1
              AND status = 'BLOCKED'
              AND error_code = $5
              AND reconciled_replay_count = $3
            RETURNING id
          `,
          [input.stepRunId, evidenceHash, candidate.reconciled_replay_count,
           outcome,
           irrecoverableSuccess ? "MEDIA_PRODUCTION_UNEXPECTED_ERROR" : "AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT"],
        );
        if (requeued.rowCount !== 1) {
          throw new Error("The reconciled voice StepRun could not be requeued.");
        }

        const nextAttemptNumber = candidate.step_attempt_count + 1;
        replayJobId = JobIdentityV1.derive({
          queueName: candidate.attempt_queue_name,
          jobType: "media.generate_voice",
          stepRunId: input.stepRunId,
          idempotencyKey: payload["idempotencyKey"] as string,
          attemptNumber: nextAttemptNumber,
        });
        const nextPayload = {
          ...payload,
          attemptNumber: nextAttemptNumber,
          jobId: replayJobId,
        };
        const insertedAttempt = await client.query(
          `
            INSERT INTO job_attempts (
              id, step_run_id, job_id, queue_name, attempt_number,
              status, recovery_policy, job_payload
            ) VALUES (
              gen_random_uuid(), $1, $2, $3, $4,
              'QUEUED', 'RECONCILE_BEFORE_REPLAY', $5::jsonb
            )
            ON CONFLICT (job_id) DO NOTHING
            RETURNING id
          `,
          [input.stepRunId, replayJobId, candidate.attempt_queue_name,
           nextAttemptNumber, nextPayload],
        );
        if (insertedAttempt.rowCount !== 1) {
          throw new Error("The reconciled replay JobAttempt already exists.");
        }
      }

      await client.query(
        `
          INSERT INTO audit_logs (
            id, workspace_id, actor_type, actor_id, action,
            resource_type, resource_id, correlation_id,
            before_summary, after_summary
          )
          VALUES (
            gen_random_uuid(), $1, 'USER', $2,
            'STEP_REPLAY_RECONCILED', 'JOB_ATTEMPT', $3, $4,
            $5::jsonb, $6::jsonb
          )
        `,
        [
          input.workspaceId,
          input.reconciledBy,
          input.jobAttemptId,
          input.correlationId,
          { replayAuthorizedAt: null },
          {
            replayAuthorizedAt: input.now.toISOString(),
            evidenceHash,
            outcome,
            reason: input.reason,
            ...(replayJobId === null ? {} : { replayJobId }),
          },
        ],
      );

      await client.query("COMMIT");
      return {
        outcome: "AUTHORIZED",
        value: {
          workspaceId: input.workspaceId,
          workflowRunId: input.workflowRunId,
          stepRunId: input.stepRunId,
          jobAttemptId: input.jobAttemptId,
          replayAuthorizedAt: new Date(input.now.getTime()),
          evidenceHash,
          outcome,
        },
      };
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
