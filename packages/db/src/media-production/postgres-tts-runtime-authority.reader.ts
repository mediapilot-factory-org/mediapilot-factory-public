import type {
  FindProductionTTSProviderRunsInput,
  FindTTSGenerationRuntimeAuthorityInput,
  ProductionTTSProviderRunEvidence,
  ProductionTTSProviderRunReader,
  TTSGenerationRuntimeAuthority,
  TTSGenerationRuntimeAuthorityReader,
} from "@mediapilot/application";
import type {
  Pool,
  PoolClient,
  QueryResultRow,
} from "pg";

/** NULL is the historical channel shape. Missing or malformed explicit evidence fails closed. */
export async function readProductionVoiceProfileKey(
  database: Pool | PoolClient,
  workspaceId: string,
  channelProfileId: string,
): Promise<string | null | undefined> {
  const { rows } = await database.query<{ legacy: boolean; voice_profile_key: string | null }>(`
    SELECT provisioning_settings IS NULL AS legacy,
      CASE WHEN jsonb_typeof(provisioning_settings#>'{settings,voiceProfileKey}') = 'string'
        THEN provisioning_settings#>>'{settings,voiceProfileKey}' END AS voice_profile_key
    FROM channel_profiles WHERE workspace_id=$1 AND id=$2 FOR SHARE
  `, [workspaceId, channelProfileId]);
  const profile = rows[0];
  return profile?.legacy ? null : profile?.voice_profile_key ?? undefined;
}

interface GenerationAuthorityRow extends QueryResultRow {
  readonly workspace_id: string;
  readonly production_run_id: string;
  readonly generation_id: string;
  readonly generation_key: string;
  readonly correlation_id: string;
  readonly script_version_id: string;
  readonly voice_config_version: string;
  readonly voice_config_content_hash: string;
  readonly ssml_hash: string;
}

interface ProviderRunEvidenceRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly production_run_id: string;
  readonly generation_id: string;
  readonly generation_status: "CREATING" | "READY" | "INVALID";
  readonly winner_provider_run_id: string | null;
  readonly provider_name: string;
  readonly operation: string;
  readonly status: "STARTED" | "SUCCEEDED" | "FAILED" | "UNKNOWN";
  readonly error_classification: string | null;
  readonly metadata: unknown;
  readonly reconciled_local_artifact_id: string | null;
  readonly reconciled_supertonic_receipt_id: string | null;
}

function metadata(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("TTS ProviderRun metadata is invalid.");
  }
  return value as Record<string, unknown>;
}

export class PostgresTTSGenerationRuntimeAuthorityReader
  implements TTSGenerationRuntimeAuthorityReader {
  public constructor(private readonly pool: Pick<Pool, "query">) {}

  public async findForSynthesis(
    input: FindTTSGenerationRuntimeAuthorityInput,
  ): Promise<TTSGenerationRuntimeAuthority | null> {
    const result = await this.pool.query<GenerationAuthorityRow>(
      `
        SELECT
          workspace_id,
          production_run_id,
          id AS generation_id,
          generation_key,
          correlation_id,
          script_version_id,
          voice_config_version,
          voice_config_content_hash,
          ssml_hash
        FROM audio_master_generations
        WHERE generation_key = $1
          AND correlation_id = $2
          AND script_version_id = $3
          AND voice_config_version = $4
          AND ssml_hash = $5
          AND status = 'CREATING'
        ORDER BY created_at, id
        LIMIT 2
      `,
      [
        input.generationKey,
        input.correlationId,
        input.scriptVersionId,
        input.voiceConfigVersion,
        input.ssmlHash,
      ],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1) {
      throw new Error("TTS generation runtime authority is ambiguous.");
    }
    const row = result.rows[0]!;
    return Object.freeze({
      workspaceId: row.workspace_id,
      productionRunId: row.production_run_id,
      generationId: row.generation_id,
      generationKey: row.generation_key,
      correlationId: row.correlation_id,
      scriptVersionId: row.script_version_id,
      voiceConfigVersion: row.voice_config_version,
      voiceConfigHash: row.voice_config_content_hash,
      ssmlHash: row.ssml_hash,
    });
  }
}

export class PostgresProductionTTSProviderRunReader
  implements ProductionTTSProviderRunReader {
  public constructor(private readonly pool: Pick<Pool, "query">) {}

  public async findForVoice(
    input: FindProductionTTSProviderRunsInput,
  ): Promise<readonly ProductionTTSProviderRunEvidence[]> {
    const result = await this.pool.query<ProviderRunEvidenceRow>(
      `
        SELECT
          provider.id,
          provider.workspace_id,
          provider.production_run_id,
          provider.audio_master_generation_id AS generation_id,
          generation.status AS generation_status,
          generation.provider_run_id AS winner_provider_run_id,
          provider.provider_name,
          provider.operation,
          provider.status,
          provider.error_classification,
          provider.metadata,
          CASE WHEN provider.provider_type='TTS_NATIVE' AND generation.status='CREATING'
            AND (replay.prepared_artifact_id=generation.artifact_id::text
              OR (replay.prepared_artifact_id IS NULL AND checkpoint.receipt_matches AND checkpoint.prepared_matches))
            THEN generation.artifact_id END AS reconciled_local_artifact_id,
          CASE WHEN checkpoint.receipt_matches AND
            ((generation.artifact_id IS NULL AND generation.manifest_sha256 IS NULL AND replay.prepared_artifact_id IS NULL)
              OR (checkpoint.prepared_matches AND (replay.prepared_artifact_id IS NULL
                OR replay.prepared_artifact_id=generation.artifact_id::text)))
            THEN provider.id END AS reconciled_supertonic_receipt_id
        FROM provider_runs AS provider
        INNER JOIN audio_master_generations AS generation
          ON generation.id = provider.audio_master_generation_id
          AND generation.workspace_id = provider.workspace_id
          AND generation.production_run_id = provider.production_run_id
        LEFT JOIN LATERAL (
          SELECT attempt.reconciliation_evidence#>>'{providerEvidence,preparedArtifactId}' AS prepared_artifact_id,
            attempt.reconciliation_evidence#>>'{providerEvidence,nativeVoiceCheckpointId}' AS native_checkpoint_id
          FROM job_attempts attempt WHERE attempt.id=$4::uuid AND attempt.step_run_id=generation.step_run_id
            AND attempt.replay_authorized_at IS NOT NULL AND attempt.reconciliation_evidence->>'outcome'='REUSABLE_SUCCESS'
            AND attempt.reconciliation_evidence#>>'{providerEvidence,providerRunId}'=provider.id::text
            AND attempt.reconciliation_evidence#>>'{providerEvidence,generationId}'=generation.id::text
        ) replay ON true
        CROSS JOIN LATERAL (
          SELECT (provider.provider_type='TTS_NATIVE' AND provider.provider_name='supertonic-f1'
              AND provider.status='SUCCEEDED' AND provider.local_audio_checkpoint IS NOT NULL
              AND generation.status='CREATING' AND generation.provider_run_id=provider.id
              AND generation.voice_config_content_hash=provider.metadata->>'voiceConfigHash'
              AND generation.ssml_hash=provider.metadata->>'ssmlHash'
              AND replay.native_checkpoint_id=provider.id::text) AS receipt_matches,
            (generation.artifact_id IS NOT NULL AND generation.manifest_sha256 IS NOT NULL
              AND generation.manifest_json->>'providerAudioSha256'=provider.local_audio_sha256
              AND generation.manifest_json->>'artifactId'=generation.artifact_id::text
              AND EXISTS (
                SELECT 1 FROM artifacts artifact
                JOIN narrative_timings timing ON timing.artifact_id=artifact.id AND timing.workspace_id=artifact.workspace_id
                  AND timing.generation_id=generation.id AND timing.status='CREATING'
                JOIN audio_quality_assessments assessment ON assessment.artifact_id=artifact.id AND assessment.workspace_id=artifact.workspace_id
                  AND assessment.generation_id=generation.id AND assessment.status='CREATING'
                WHERE artifact.id=generation.artifact_id AND artifact.workspace_id=generation.workspace_id
                  AND artifact.production_run_id=generation.production_run_id AND artifact.status='CREATING'
                  AND artifact.artifact_type='AUDIO'
              )) AS prepared_matches
        ) checkpoint
        WHERE provider.workspace_id = $1
          AND provider.production_run_id = $2
          AND provider.provider_type IN ('TTS', 'TTS_NATIVE')
          AND generation.script_version_id = $3
        ORDER BY provider.started_at, provider.id
      `,
      [
        input.workspaceId,
        input.productionRunId,
        input.scriptVersionId,
        input.replayJobAttemptId ?? null,
      ],
    );
    return Object.freeze(result.rows.map((row) => {
      const value = metadata(row.metadata);
      if (
        typeof value.correlationId !== "string" ||
        typeof value.scriptVersionId !== "string" ||
        typeof value.attemptNumber !== "number" ||
        typeof value.maxAttempts !== "number" ||
        typeof value.ssmlHash !== "string" ||
        typeof value.voiceConfigVersion !== "string" ||
        typeof value.voiceConfigHash !== "string"
      ) {
        throw new Error("TTS ProviderRun metadata is incomplete.");
      }
      return Object.freeze({
        id: row.id,
        workspaceId: row.workspace_id,
        productionRunId: row.production_run_id,
        generationId: row.generation_id,
        generationStatus: row.generation_status,
        winnerProviderRunId: row.winner_provider_run_id,
        providerName: row.provider_name,
        operation: row.operation,
        status: row.status,
        errorClassification: row.error_classification,
        correlationId: value.correlationId,
        scriptVersionId: value.scriptVersionId,
        attemptNumber: value.attemptNumber,
        maxAttempts: value.maxAttempts,
        ssmlHash: value.ssmlHash,
        voiceConfigVersion: value.voiceConfigVersion,
        voiceConfigHash: value.voiceConfigHash,
        ...(row.reconciled_local_artifact_id === null ? {} :
          row.provider_name === "piper-siwis" ? { reconciledPiperArtifactId: row.reconciled_local_artifact_id } :
          { reconciledNativeArtifactId: row.reconciled_local_artifact_id }),
        ...(row.reconciled_supertonic_receipt_id === null ? {} : { reconciledSupertonicReceiptId: row.reconciled_supertonic_receipt_id }),
      });
    }));
  }
}
