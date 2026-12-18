import { createHash } from "node:crypto";
import { canonicalizeJsonValue, TTSProviderRunReconciliationError,
  type TTSProviderRunMetadataV1 } from "@mediapilot/application";
import type { PoolClient } from "pg";

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}
function reject(): never {
  throw new TTSProviderRunReconciliationError("Fourth voice recovery lacks exact durable operator authority", undefined);
}
/** Validate persisted authorization before any fourth provider start or winner replacement. */
export async function assertFourthVoiceRecoveryAuthority(client: PoolClient, input: Readonly<{
  id: string; workspaceId: string; productionRunId: string; providerName: string;
  metadata: TTSProviderRunMetadataV1;
}>): Promise<string> {
  const m = input.metadata;
  if (m.attemptNumber !== 4 || m.maxAttempts !== 4 || input.providerName !== "GOOGLE") reject();
  const result = await client.query<{ workflow_run_id: string; step_run_id: string;
    job_attempt_id: string; provider_run_id: string; reconciliation_evidence: unknown }>(`
    SELECT g.workflow_run_id,g.step_run_id,j.id AS job_attempt_id,
           g.provider_run_id,j.reconciliation_evidence
    FROM audio_master_generations g
    JOIN step_runs s ON s.id=g.step_run_id AND s.workflow_run_id=g.workflow_run_id
    JOIN workflow_runs w ON w.id=g.workflow_run_id AND w.workspace_id=g.workspace_id
      AND w.production_run_id=g.production_run_id AND w.correlation_id=g.correlation_id
    JOIN job_attempts j ON j.step_run_id=s.id AND j.attempt_number=3
    JOIN job_attempts current_job ON current_job.step_run_id=s.id AND current_job.attempt_number=4
    JOIN provider_runs prior ON prior.id=g.provider_run_id
      AND prior.audio_master_generation_id=g.id AND prior.workspace_id=g.workspace_id
      AND prior.production_run_id=g.production_run_id
    WHERE g.id=$1 AND g.workspace_id=$2 AND g.production_run_id=$3
      AND g.script_version_id::text=$4 AND g.correlation_id::text=$5 AND g.ssml_hash=$6
      AND g.voice_config_content_hash=$7 AND g.voice_config_version=$8
      AND g.status='CREATING' AND g.attempt_number=4
      AND g.artifact_id IS NULL AND g.manifest_json IS NULL AND g.provider_request_id IS NULL
      AND g.lease_owner=s.lease_owner AND g.lease_expires_at>now()
      AND w.status='RUNNING' AND s.step_key='media.generate_voice'
      AND s.status='RUNNING' AND s.attempt_count=4 AND s.max_attempts=1
      AND s.manual_retry_count=0 AND s.reconciled_replay_count=3 AND s.lease_expires_at>now()
      AND current_job.status='ACTIVE' AND current_job.worker_id=s.lease_owner
      AND j.status='FAILED' AND j.error_code='MEDIA_PRODUCTION_UNEXPECTED_ERROR'
      AND j.replay_authorized_at IS NOT NULL AND j.reconciled_at=j.replay_authorized_at
      AND prior.provider_type='TTS' AND prior.provider_name=$9
      AND prior.operation='media.generate_voice' AND prior.status='SUCCEEDED'
      AND prior.external_request_id IS NULL AND prior.finished_at IS NOT NULL
      AND prior.metadata->>'attemptNumber'='3' AND prior.metadata->>'maxAttempts'='3'
      AND prior.metadata->>'scriptVersionId'=$4 AND prior.metadata->>'correlationId'=$5
      AND prior.metadata->>'ssmlHash'=$6 AND prior.metadata->>'voiceConfigHash'=$7
      AND EXISTS (SELECT 1 FROM workspace_memberships membership JOIN users actor ON actor.id=membership.user_id
        WHERE membership.workspace_id=g.workspace_id AND membership.user_id=j.reconciled_by
          AND membership.role IN ('OWNER','OPERATOR') AND actor.status='ACTIVE')
    FOR UPDATE OF g`, [m.generationId,input.workspaceId,input.productionRunId,
      m.scriptVersionId,m.correlationId,m.ssmlHash,m.voiceConfigHash,m.voiceConfigVersion,input.providerName]);
  const row=result.rows[0];
  if (result.rowCount!==1 || row===undefined) reject();
  const evidence=object(row.reconciliation_evidence);
  const provider=object(evidence["providerEvidence"]);
  const approval=object(provider["approval"]);
  const { evidenceHash, ...body }=evidence;
  if (evidence["schemaVersion"]!=="step-reconciliation-evidence.v1" ||
    evidence["outcome"]!=="PROVIDER_SUCCESS_BYTES_IRRECOVERABLE" ||
    evidence["workspaceId"]!==input.workspaceId || evidence["workflowRunId"]!==row.workflow_run_id ||
    evidence["stepRunId"]!==row.step_run_id || evidence["jobAttemptId"]!==row.job_attempt_id ||
    evidence["scriptVersionId"]!==m.scriptVersionId || evidence["correlationId"]!==m.correlationId ||
    evidence["attemptNumber"]!==3 || provider["providerRunId"]!==row.provider_run_id ||
    provider["generationId"]!==m.generationId || provider["providerRunCount"]!==3 ||
    provider["winnerProviderRunId"]!==row.provider_run_id ||
    approval["kind"]!=="IRRECOVERABLE_SUCCESSFUL_PROVIDER_RESPONSE" ||
    approval["scope"]!=="S10BIS_019_ATTEMPT4_VOICE_RECOVERY" ||
    approval["providerRunId"]!==row.provider_run_id || approval["expectedNextAttempt"]!==4 ||
    approval["exactlyOneProviderCall"]!==true || Object.keys(approval).length!==5 ||
    evidenceHash!==createHash("sha256").update(canonicalizeJsonValue(body),"utf8").digest("hex")) reject();
  const existing=await client.query<{id:string}>(`SELECT id FROM provider_runs
    WHERE audio_master_generation_id=$1 AND metadata->>'attemptNumber'='4'`,[m.generationId]);
  if (existing.rows.length>1 || existing.rows.some((run)=>run.id!==input.id)) reject();
  return row.provider_run_id;
}
