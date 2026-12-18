import { createHash, randomUUID } from "node:crypto";
import {
  canonicalizeJsonValue, createAudioMasterGenerationKey, inspectPcmS16leWav, piperSiwisAudioMasterVoiceConfigV1, piperSiwisModelV1,
  supertonicF1AudioMasterVoiceConfigV1, supertonicF1ModelV1,
  VoiceProviderError, type VoiceSynthesisRequest, type VoiceSynthesisResult, type VoiceTimepoint,
} from "@mediapilot/application";
import type { Pool } from "pg";
import { readNativeProductionStartQualification } from "../production-bootstrap/postgres-production-start.repository.js";

export const nativePiperProviderName = "piper-siwis";
export const nativeSupertonicProviderName = "supertonic-f1";

const localVoiceProviders = {
  [nativePiperProviderName]: { label:"PIPER", config:piperSiwisAudioMasterVoiceConfigV1,
    modelName:"fr_FR-siwis-medium", engineVersion:piperSiwisModelV1.engineVersion, modelSha256:piperSiwisModelV1.modelSha256 },
  [nativeSupertonicProviderName]: { label:"SUPERTONIC", config:supertonicF1AudioMasterVoiceConfigV1,
    modelName:"supertonic-3-f1", engineVersion:supertonicF1ModelV1.engineVersion, modelSha256:supertonicF1ModelV1.archiveSha256 },
} as const;

interface ProductionScope {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly productionRunId: string;
}

interface LocalAudioCheckpointReceipt {
  readonly objectKey: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

type NativeVoiceOutcome = { result: VoiceSynthesisResult; checkpoint?: LocalAudioCheckpointReceipt } | { error: VoiceProviderError };

export class PostgresNativeVoiceProviderRunRepository {
  public constructor(private readonly pool: Pool, private readonly providerName: keyof typeof localVoiceProviders) {}

  public async start(scope: ProductionScope, request: VoiceSynthesisRequest): Promise<string> {
    const { config, label, modelName, engineVersion, modelSha256 } = localVoiceProviders[this.providerName];
    const qualification = await readNativeProductionStartQualification(this.pool, scope);
    if (!qualification || qualification.profileKey !== config.profileKey || qualification.voiceConfigVersion !== config.version ||
        request.trace.productionRunId !== scope.productionRunId ||
        request.trace.voiceConfigVersion !== config.version || request.trace.operationName !== "media.generate_voice") {
      throw new VoiceProviderError({ classification: "AUTH", code: label + "_QUALIFICATION_REQUIRED", message: "No exact frozen local voice qualification." });
    }
    const evidence = {
      correlationId: request.trace.correlationId, scriptVersionId: request.trace.scriptVersionId,
      voiceConfigVersion: config.version, voiceConfigHash: config.contentHash, ssmlHash: request.trace.inputHash,
      startAuthorizationHash: qualification.startAuthorizationHash, engineVersion, modelSha256, inputCharacters: request.inputCharacters,
      attemptNumber: request.limits.attemptNumber, maxAttempts: request.limits.maxAttempts,
    };
    const fingerprint = createHash("sha256").update(canonicalizeJsonValue({ ...scope, ...evidence }), "utf8").digest("hex");
    const generationKey = createAudioMasterGenerationKey({ scriptVersionId: evidence.scriptVersionId,
      voiceConfigVersion: config.version, ssmlHash: evidence.ssmlHash, productionRunId: scope.productionRunId });
    const run = await this.pool.query<{ id: string }>(`
      INSERT INTO provider_runs(id,workspace_id,provider_type,provider_name,model_name,operation,request_fingerprint,
        status,metadata,production_run_id,audio_master_generation_id,started_at)
      SELECT $1,generation.workspace_id,'TTS_NATIVE',$12,$13,'media.generate_voice',$2,
        'STARTED',$3::jsonb||jsonb_build_object('generationId',generation.id),generation.production_run_id,generation.id,clock_timestamp()
      FROM audio_master_generations generation
      WHERE generation.workspace_id=$4 AND generation.production_run_id=$5 AND generation.status='CREATING'
        AND generation.correlation_id=$6 AND generation.script_version_id=$7 AND generation.voice_config_content_hash=$8
        AND generation.ssml_hash=$9 AND generation.attempt_number=$10 AND generation.provider_run_id IS NULL
        AND generation.generation_key=$11 AND generation.lease_expires_at > clock_timestamp()
      ON CONFLICT DO NOTHING RETURNING id
    `, [randomUUID(), fingerprint, JSON.stringify(evidence), scope.workspaceId, scope.productionRunId, request.trace.correlationId,
      request.trace.scriptVersionId, config.contentHash, request.trace.inputHash, request.limits.attemptNumber, generationKey,
      this.providerName, modelName]);
    if (run.rowCount !== 1 || !run.rows[0]) {
      throw new VoiceProviderError({ classification: "UNKNOWN_RESULT", code: label + "_ATTEMPT_REQUIRES_RECONCILIATION",
        message: "A duplicate, missing, or uncertain local voice attempt requires reconciliation." });
    }
    return run.rows[0].id;
  }

  public async finish(scope: ProductionScope, runId: string,
    outcome: NativeVoiceOutcome): Promise<void> {
    const success = "result" in outcome;
    const output = success ? outcome.result : null;
    const { config, label } = localVoiceProviders[this.providerName];
    if (output && (output.metadata.provider !== label || output.metadata.providerRequestId !== undefined || output.usage.billableCharacters !== 0)) {
      throw new VoiceProviderError({ classification: "PERMANENT", code: label + "_RECEIPT_INVALID", message: "The local voice result must be unbilled and have no external request." });
    }
    const outputEvidence = output ? {
      sha256: createHash("sha256").update(output.audio.bytes).digest("hex"),
      duration: inspectPcmS16leWav({ bytes: output.audio.bytes,
        expectedSampleRateHertz: config.sampleRateHertz, expectedChannels: 1 }).durationMs,
    } : null;
    const checkpoint = this.providerName === nativeSupertonicProviderName && output && outputEvidence
      && "checkpoint" in outcome && outcome.checkpoint?.sha256 === outputEvidence.sha256
      && outcome.checkpoint.sizeBytes === output.audio.bytes.byteLength
      ? JSON.stringify({ objectKey: outcome.checkpoint.objectKey, sizeBytes: outcome.checkpoint.sizeBytes, timepoints: output.timepoints }) : null;
    if (success && this.providerName === nativeSupertonicProviderName && checkpoint === null) {
      throw new VoiceProviderError({ classification: "UNKNOWN_RESULT", code: "SUPERTONIC_CHECKPOINT_REQUIRED",
        message: "Supertonic completion requires the exact durable WAV checkpoint." });
    }
    const client = await this.pool.connect();
    const terminal = [runId, scope.workspaceId, scope.productionRunId, success ? "SUCCEEDED" : "FAILED", outputEvidence?.sha256 ?? null,
      outputEvidence?.duration ?? null, success ? null : outcome.error.classification, success ? null : outcome.error.code,
      scope.channelProfileId, this.providerName, checkpoint];
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<{ generation_id: string }>(`
        UPDATE provider_runs SET status=$4,finished_at=clock_timestamp(),
          latency_ms=floor(extract(epoch from (clock_timestamp()-started_at))*1000),
          input_characters=(metadata->>'inputCharacters')::bigint,billable_characters=0,cost_estimate_minor=0,
          local_audio_sha256=$5,local_audio_duration_ms=$6,error_classification=$7,error_code=$8,local_audio_checkpoint=$11::jsonb
        WHERE id=$1 AND workspace_id=$2 AND production_run_id=$3 AND provider_type='TTS_NATIVE' AND status='STARTED' AND provider_name=$10
          AND EXISTS (SELECT 1 FROM production_runs WHERE id=$3 AND workspace_id=$2 AND channel_profile_id=$9)
        RETURNING audio_master_generation_id AS generation_id
      `, terminal);
      const persisted = rows[0];
      if (!persisted) {
        const replay = await client.query(`SELECT provider.id FROM provider_runs provider
          JOIN audio_master_generations generation ON generation.id=provider.audio_master_generation_id
            AND generation.workspace_id=provider.workspace_id AND generation.production_run_id=provider.production_run_id
          WHERE provider.id=$1 AND provider.workspace_id=$2 AND provider.production_run_id=$3
            AND provider.provider_type='TTS_NATIVE' AND provider.status=$4 AND provider.provider_name=$10
            AND provider.local_audio_sha256 IS NOT DISTINCT FROM $5 AND provider.local_audio_duration_ms IS NOT DISTINCT FROM $6
            AND provider.local_audio_checkpoint IS NOT DISTINCT FROM $11::jsonb
            AND provider.error_classification IS NOT DISTINCT FROM $7 AND provider.error_code IS NOT DISTINCT FROM $8
            AND EXISTS (SELECT 1 FROM production_runs WHERE id=$3 AND workspace_id=$2 AND channel_profile_id=$9)
            AND (provider.status='FAILED' OR generation.provider_run_id=provider.id)`, terminal);
        if (replay.rowCount !== 1) throw new Error("Local voice receipt replay diverges from its exact terminal production evidence.");
      } else if (success) {
        const winner = await client.query(`UPDATE audio_master_generations SET provider_run_id=$1
          WHERE id=$2 AND production_run_id=$3 AND workspace_id=$4 AND provider_run_id IS NULL AND status='CREATING'`,
        [runId, persisted.generation_id, scope.productionRunId, scope.workspaceId]);
        if (winner.rowCount !== 1) throw new Error("Local voice attempt could not become the exact Audio Master winner.");
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  public async readSupertonicCheckpoint(scope: ProductionScope, runId: string, request: VoiceSynthesisRequest): Promise<{
    objectKey: string; sha256: string; sizeBytes: number; durationMs: number; timepoints: readonly VoiceTimepoint[];
  } | null> {
    if (this.providerName !== nativeSupertonicProviderName ||
        request.trace.productionRunId !== scope.productionRunId || request.trace.operationName !== "media.generate_voice" ||
        request.trace.voiceConfigVersion !== supertonicF1AudioMasterVoiceConfigV1.version) return null;
    const { rows } = await this.pool.query<{
      objectKey: string; sha256: string; sizeBytes: number; durationMs: number; timepoints: readonly VoiceTimepoint[];
    }>(`
      SELECT provider.local_audio_checkpoint->>'objectKey' AS "objectKey",provider.local_audio_sha256 AS sha256,
        (provider.local_audio_checkpoint->>'sizeBytes')::int AS "sizeBytes",
        provider.local_audio_duration_ms::int AS "durationMs",provider.local_audio_checkpoint->'timepoints' AS timepoints
      FROM provider_runs provider
      JOIN audio_master_generations generation ON generation.id=provider.audio_master_generation_id
        AND generation.workspace_id=provider.workspace_id AND generation.production_run_id=provider.production_run_id
        AND generation.status='CREATING' AND generation.provider_run_id=provider.id
      JOIN production_runs production ON production.id=generation.production_run_id AND production.workspace_id=generation.workspace_id
      WHERE provider.id=$1 AND provider.workspace_id=$2 AND provider.production_run_id=$3 AND production.channel_profile_id=$4
        AND provider.provider_type='TTS_NATIVE' AND provider.provider_name='supertonic-f1' AND provider.status='SUCCEEDED'
        AND provider.local_audio_checkpoint IS NOT NULL AND generation.correlation_id=$5 AND generation.script_version_id=$6
        AND generation.ssml_hash=$7 AND generation.voice_config_content_hash=$8 AND generation.attempt_number=$9
        AND provider.metadata->>'attemptNumber'=$9::int::text AND provider.metadata->>'maxAttempts'=$10::int::text
        AND generation.input_characters=$11
    `, [runId, scope.workspaceId, scope.productionRunId, scope.channelProfileId, request.trace.correlationId,
      request.trace.scriptVersionId, request.trace.inputHash, supertonicF1AudioMasterVoiceConfigV1.contentHash, request.limits.attemptNumber,
      request.limits.maxAttempts, request.inputCharacters]);
    return rows[0] ?? null;
  }
}

export class PostgresPiperProviderRunRepository extends PostgresNativeVoiceProviderRunRepository {
  public constructor(pool: Pool) { super(pool, nativePiperProviderName); }
}
