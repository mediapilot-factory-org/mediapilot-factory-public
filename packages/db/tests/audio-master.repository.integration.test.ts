import { pinLegacyThumbnailMigrationFixture } from "./helpers/thumbnail-profile-migration-fixture.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import assert from "node:assert/strict";
import test from "node:test";

import {
  createAudioMasterGenerationKey,
  buildAudioMasterSsml,
  createApprovedScriptForAudio,
  computeNarrativeTimingHash,
  computeNarrativeTimingManifestSha256,
  officialFrenchMvpVoiceConfigV1,
  prepareAudioMasterManifest,
  prepareAudioQualityManifest,
  prepareNarrativeTiming,
  NarrativeTimingPersistenceError,
  type AcquireAudioMasterGenerationInput,
} from "@mediapilot/application";
import {
  assessAudioQuality,
  officialNarrationAudioQualityPolicyV1,
  type AudioQualityMeasurements,
} from "@mediapilot/domain";

import {
  PostgresApprovedScriptForAudioReader,
  PostgresAudioMasterRepository,
  PostgresCockpitRepository,
  createDatabasePool,
  publishPromptsV1,
} from "../src/index.js";
import {
  PILOT_FIXTURES,
} from "../src/seed/pilot-fixtures.js";
import {
  seedPilotProfile,
} from "../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
const enabled =
  process.env.MEDIAPILOT_DB_TESTS === "1" &&
  process.env.MEDIAPILOT_DB_SEED === "1";

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const databaseName =
  new URL(databaseUrl).pathname.slice(1);

if (!enabled || !databaseName.endsWith("_test")) {
  throw new Error(
    "Audio Master integration tests require disposable test PostgreSQL.",
  );
}

const connectionString = databaseUrl;
const pool = createDatabasePool({
  connectionString,
  maxConnections: 8,
});

const scriptVersionId =
  "86000000-0000-4000-8000-000000000001";
const productionRunId =
  "86000000-0000-4000-8000-000000000002";
const workflowRunId =
  "86000000-0000-4000-8000-000000000003";
const stepRunId =
  "86000000-0000-4000-8000-000000000004";
const generationId =
  "86000000-0000-4000-8000-000000000005";
const artifactId =
  "86000000-0000-4000-8000-000000000006";
const correlationId =
  "86000000-0000-4000-8000-000000000007";
const ssmlHash = "a".repeat(64);
const voiceConfigVersion = "voice-config-fr-mvp-v1";
const generationKey = createAudioMasterGenerationKey({
  scriptVersionId,
  voiceConfigVersion,
  ssmlHash,
});
const scriptText =
  "Accroche originale.\n\nFait vÃ©rifiÃ©.\n\nConclusion claire.";

async function resetDatabase(): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      audio_master_generations,
      artifacts,
      cost_ledger_entries,
      provider_runs,
      script_units,
      script_versions,
      prompt_versions,
      prompt_definitions,
      outbox_events,
      audit_logs,
      job_attempts,
      step_runs,
      workflow_runs,
      production_runs,
      workflow_definitions,
      story_facts,
      story_sources,
      stories,
      topic_candidate_items,
      topic_candidates,
      source_items,
      source_subscriptions,
      sources,
      channel_profiles,
      workspace_memberships,
      users,
      workspaces
    CASCADE
  `);
}

async function prepareRelations(): Promise<void> {
  await seedPilotProfile({ connectionString });
  const prompts = await publishPromptsV1(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    publishedBy: PILOT_FIXTURES.owner.id,
    publishedAt:
      new Date("2099-07-29T08:00:00.000Z"),
  });
  const prompt = prompts.find(
    (item) =>
      item.definition.key === "script.youtube-long.fr",
  );

  assert.ok(prompt);

  await pool.query(
    `
      INSERT INTO script_versions (
        id,
        story_id,
        version_number,
        format_key,
        prompt_version_id,
        provider_run_id,
        language,
        story_version,
        facts_version,
        output_schema_id,
        input_hash,
        output_hash,
        structured_output,
        title_candidate,
        script_text,
        word_count,
        estimated_duration_ms,
        fact_map,
        status,
        approved_by,
        approved_at
      ) VALUES (
        $1, $2, 1, 'youtube-long', $3, NULL,
        'fr-FR', 1, 1,
        'mediapilot://prompts/script/output/v1',
        $4, $5, '{}'::jsonb, 'Titre original',
        $6, 6, 3000, '{}'::jsonb, 'APPROVED',
        $7, '2099-07-29T08:05:00.000Z'
      )
    `,
    [
      scriptVersionId,
      PILOT_FIXTURES.story.id,
      prompt.version.id,
      "b".repeat(64),
      "c".repeat(64),
      scriptText,
      PILOT_FIXTURES.owner.id,
    ],
  );

  const units = [
    {
      id: "86000000-0000-4000-8000-000000000011",
      position: 1,
      type: "HOOK",
      text: "Accroche originale.",
    },
    {
      id: "86000000-0000-4000-8000-000000000012",
      position: 2,
      type: "FACT",
      text: "Fait vÃ©rifiÃ©.",
    },
    {
      id: "86000000-0000-4000-8000-000000000013",
      position: 3,
      type: "OUTRO",
      text: "Conclusion claire.",
    },
  ] as const;

  for (const unit of units) {
    await pool.query(
      `
        INSERT INTO script_units (
          id,
          script_version_id,
          position,
          unit_type,
          text,
          visual_intent,
          fact_ids,
          estimated_duration_ms
        ) VALUES (
          $1, $2, $3, $4, $5,
          'Illustration originale', '[]'::jsonb, 1000
        )
      `,
      [
        unit.id,
        scriptVersionId,
        unit.position,
        unit.type,
        unit.text,
      ],
    );
  }

  await pool.query(
    `
      INSERT INTO production_runs (
        id,
        workspace_id,
        story_id,
        channel_profile_id,
        format_type,
        status,
        strategy_version_id,
        template_version_id,
        requested_by
      ) VALUES (
        $1, $2, $3, $4, 'YOUTUBE_LONG', 'RUNNING',
        '86000000-0000-4000-8000-000000000021',
        '86000000-0000-4000-8000-000000000022',
        $5
      )
    `,
    [
      productionRunId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.story.id,
      PILOT_FIXTURES.channelProfile.id,
      PILOT_FIXTURES.owner.id,
    ],
  );
  await pinLegacyThumbnailMigrationFixture(pool, productionRunId);

  await pool.query(
    `
      INSERT INTO workflow_runs (
        id,
        workspace_id,
        workflow_definition_id,
        production_run_id,
        status,
        current_stage,
        correlation_id,
        started_at
      ) VALUES (
        $1, $2, $3, $4, 'RUNNING',
        'media.generate_voice', $5,
        '2099-07-29T08:10:00.000Z'
      )
    `,
    [
      workflowRunId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.workflowDefinition.id,
      productionRunId,
      correlationId,
    ],
  );

  await pool.query(
    `
      UPDATE production_runs
      SET
        workflow_run_id = $2,
        updated_at = '2099-07-29T08:10:00.000Z',
        version = version + 1
      WHERE id = $1
    `,
    [productionRunId, workflowRunId],
  );

  await pool.query(
    `
      INSERT INTO step_runs (
        id,
        workflow_run_id,
        step_key,
        status,
        max_attempts,
        input_ref
      ) VALUES (
        $1, $2, 'media.generate_voice', 'QUEUED',
        1, $3::jsonb
      )
    `,
    [
      stepRunId,
      workflowRunId,
      JSON.stringify({ scriptVersionId }),
    ],
  );
}

function acquisition(
  overrides: Partial<AcquireAudioMasterGenerationInput> = {},
): AcquireAudioMasterGenerationInput {
  return {
    id: generationId,
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId,
    workflowRunId,
    stepRunId,
    scriptVersionId,
    generationKey,
    voiceConfigVersion,
    voiceConfigContentHash: "d".repeat(64),
    voiceProfileKey: "french-mvp-v1",
    ssmlBuilderVersion: "audio-master-ssml-v2",
    ssmlHash,
    inputCharacters: 54,
    leaseOwner: "worker-a",
    leaseDurationMs: 30_000,
    correlationId,
    attemptNumber: 1,
    now: new Date("2099-07-29T08:15:00.000Z"),
    ...overrides,
  };
}

function preparedArtifact(
  qualityOutcome: "WARNING" | "FAIL" = "WARNING",
  internalSilences: AudioQualityMeasurements["internalSilences"] = [],
) {
  const now = "2099-07-29T08:15:01.000Z";
  const objectKey =
    `${PILOT_FIXTURES.workspace.id}/audio/${artifactId}.wav`;
  const sha256 = "e".repeat(64);
  let manifest = prepareAudioMasterManifest({
    artifactId,
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId,
    workflowRunId,
    stepRunId,
    scriptVersionId,
    scriptOutputHash: "c".repeat(64),
    generationKey,
    voiceConfigVersion,
    voiceConfigContentHash: "d".repeat(64),
    voiceProfileKey: "french-mvp-v1",
    ssmlBuilderVersion: "audio-master-ssml-v2",
    ssmlHash,
    inputCharacters: 54,
    billableCharacters: 54,
    providerRequestId: "provider-request-1",
    providerAudioSha256: "f".repeat(64),
    audioQualityAssessmentId:
      "86000000-0000-4000-8000-000000000018",
    audioQualityAssessmentHash: "1".repeat(64),
    audioQualityPolicyId:
      officialNarrationAudioQualityPolicyV1.policyId,
    audioQualityPolicyVersion:
      officialNarrationAudioQualityPolicyV1.policyVersion,
    audioQualityPolicyHash:
      officialNarrationAudioQualityPolicyV1.contentHash,
    audioQualityManifestSha256: "2".repeat(64),
    audioQualityDecision: "WARNING",
    audioQualityRequiresReview: true,
    normalizationMode: "TWO_PASS",
    objectKey,
    mimeType: "audio/wav",
    encoding: "WAV_PCM_S16LE",
    sizeBytes: 48_044,
    sha256,
    durationMs: 1_000,
    sampleRateHertz: 24_000,
    channels: 1,
    bitsPerSample: 16,
    sampleFrames: 24_000,
    correlationId,
    attemptNumber: 1,
    createdAt: now,
  });

  const approvedScript = createApprovedScriptForAudio({
    id: scriptVersionId,
    workspaceId: PILOT_FIXTURES.workspace.id,
    outputHash: "c".repeat(64),
    language: "fr-FR",
    estimatedDurationMs: 3_000,
    scriptText,
    units: [
      { id: "86000000-0000-4000-8000-000000000011", position: 1, unitType: "HOOK", text: "Accroche originale." },
      { id: "86000000-0000-4000-8000-000000000012", position: 2, unitType: "FACT", text: "Fait vÃ©rifiÃ©." },
      { id: "86000000-0000-4000-8000-000000000013", position: 3, unitType: "OUTRO", text: "Conclusion claire." },
    ],
  });
  const preparedSsml = buildAudioMasterSsml({
    scriptVersion: approvedScript,
    voiceConfig: officialFrenchMvpVoiceConfigV1,
    maxInputCharacters: 5_000,
  });
  const timingPrepared = prepareNarrativeTiming({
    timingId: "86000000-0000-4000-8000-000000000017",
    workspaceId: PILOT_FIXTURES.workspace.id,
    generationId,
    artifactId,
    script: approvedScript,
    preparedSsml,
    timepoints: [],
    audioDurationMs: 1_000,
    correlationId,
    stepRunId,
    attemptNumber: 1,
    createdAt: new Date(now),
  });
  const timing = {
    record: {
      timingId: timingPrepared.timing.timingId,
      workspaceId: timingPrepared.timing.workspaceId,
      generationId: timingPrepared.timing.generationId,
      artifactId: timingPrepared.timing.artifactId,
      scriptVersionId: timingPrepared.timing.scriptVersionId,
      schemaVersion: timingPrepared.timing.schemaVersion,
      mapperVersion: timingPrepared.timing.mapperVersion,
      estimationAlgorithmVersion:
        timingPrepared.timing.estimationAlgorithmVersion,
      ssmlBuilderVersion:
        timingPrepared.timing.ssmlBuilderVersion,
      provenance: timingPrepared.timing.provenance,
      audioDurationMs: timingPrepared.timing.audioDurationMs,
      unitCount: timingPrepared.timing.unitCount,
      timingHash: timingPrepared.timing.timingHash,
      status: timingPrepared.timing.status,
      manifestSchemaVersion:
        timingPrepared.manifest.schemaVersion,
      manifest: timingPrepared.manifest,
      manifestSha256: timingPrepared.manifestSha256,
      units: timingPrepared.timing.units,
    },
    schemaVersion: timingPrepared.timing.schemaVersion,
    mapperVersion: timingPrepared.timing.mapperVersion,
    estimationAlgorithmVersion:
      timingPrepared.timing.estimationAlgorithmVersion,
    ssmlBuilderVersion: timingPrepared.timing.ssmlBuilderVersion,
    manifest: timingPrepared.manifest,
  };
  const measurements = Object.freeze({
    durationMs: 1_000,
    sampleFrames: 24_000,
    samplePeakDbfs: -3,
    truePeakDbtp: -2,
    integratedLoudnessLufs: -23,
    loudnessRangeLu: 7,
    silenceThresholdDbfs: -50,
    silenceWindowMs: 100,
    leadingSilenceMs: 0,
    trailingSilenceMs: 0,
    internalSilences: Object.freeze([...internalSilences]),
    totalSilenceMs: internalSilences.reduce((sum, item) => sum + item.durationMs, 0),
    silenceRatio: internalSilences.reduce((sum, item) => sum + item.durationMs, 0) / 1_000,
    fullScaleSampleCount: 0,
    clippedSampleCount: 0,
    entirelySilent: false,
  });
  const assessed = assessAudioQuality({
    assessmentId:
      "86000000-0000-4000-8000-000000000018",
    workspaceId: PILOT_FIXTURES.workspace.id,
    generationId,
    artifactId,
    policy: officialNarrationAudioQualityPolicyV1,
    inputMeasurements: measurements,
    outputMeasurements:
      qualityOutcome === "FAIL"
        ? Object.freeze({
            ...measurements,
            fullScaleSampleCount: 1,
            clippedSampleCount: 1,
          })
        : measurements,
    scriptEstimatedDurationMs: 3_000,
    normalizationApplied: true,
    createdAt: new Date(now),
  });
  const qualityManifest = prepareAudioQualityManifest({
    assessmentId: assessed.assessmentId,
    assessmentSchemaVersion: assessed.schemaVersion,
    assessmentHash: assessed.assessmentHash,
    workspaceId: assessed.workspaceId,
    generationId: assessed.generationId,
    artifactId: assessed.artifactId,
    policyId: assessed.policyId,
    policyVersion: assessed.policyVersion,
    policyHash: assessed.policyHash,
    inputMeasurements: assessed.inputMeasurements,
    outputMeasurements: assessed.outputMeasurements,
    scriptEstimatedDurationMs:
      assessed.scriptEstimatedDurationMs,
    normalizationApplied: assessed.normalizationApplied,
    normalizationMode: "TWO_PASS",
    processorProof: {
      implementationVersion: "integration-fixture/1",
      commandPolicyVersion: "integration-fixture/1",
      measurementStandard: "ITU-R_BS_1770-4",
    },
    firstPass: {
      integratedLoudnessLufs: -20,
      truePeakDbtp: -2,
      loudnessRangeLu: 7,
      thresholdLufs: -30,
      targetOffsetLu: 0,
    },
    secondPass: {
      integratedLoudnessLufs: -23,
      truePeakDbtp: -2,
      loudnessRangeLu: 7,
      thresholdLufs: -33,
      targetOffsetLu: 0,
    },
    ruleResults: assessed.ruleResults,
    decision: assessed.decision,
    requiresReview: assessed.requiresReview,
    audioSha256: sha256,
    audioSizeBytes: 48_044,
    audioDurationMs: 1_000,
    correlationId,
    stepRunId,
    attemptNumber: 1,
    createdAt: now,
  });
  const assessment = {
    record: {
      assessmentId: assessed.assessmentId,
      schemaVersion: assessed.schemaVersion,
      workspaceId: assessed.workspaceId,
      generationId: assessed.generationId,
      artifactId: assessed.artifactId,
      policyId: assessed.policyId,
      policyVersion: assessed.policyVersion,
      policyHash: assessed.policyHash,
      assessmentHash: assessed.assessmentHash,
      decision: assessed.decision,
      requiresReview: assessed.requiresReview,
      status: assessed.status,
      inputMeasurements: assessed.inputMeasurements,
      outputMeasurements: assessed.outputMeasurements,
      scriptEstimatedDurationMs:
        assessed.scriptEstimatedDurationMs,
      normalizationApplied: assessed.normalizationApplied,
      ruleResults: assessed.ruleResults,
      manifestSchemaVersion:
        qualityManifest.manifest.schemaVersion,
      manifest: qualityManifest.manifest,
      manifestSha256: qualityManifest.sha256,
    },
    manifest: qualityManifest.manifest,
  };
  const {
    schemaVersion: _manifestSchemaVersion,
    ...masterManifestPayload
  } = manifest.manifest;
  manifest = prepareAudioMasterManifest({
    ...masterManifestPayload,
    audioQualityAssessmentId: assessed.assessmentId,
    audioQualityAssessmentHash:
      assessed.assessmentHash,
    audioQualityPolicyId: assessed.policyId,
    audioQualityPolicyVersion: assessed.policyVersion,
    audioQualityPolicyHash: assessed.policyHash,
    audioQualityManifestSha256:
      qualityManifest.sha256,
    audioQualityDecision: assessed.decision,
    audioQualityRequiresReview:
      assessed.requiresReview,
  });

  return {
    artifact: {
      id: artifactId,
      objectKey,
      mimeType: "audio/wav" as const,
      sizeBytes: 48_044,
      sha256,
      durationMs: 1_000,
      metadata: {
        artifactId,
        generationKey,
        scriptVersionId,
        voiceConfigVersion,
        sha256,
      },
    },
    manifest,
    timing,
    assessment,
    now: new Date(now),
  };
}

type PreparedTimingFixture =
  ReturnType<typeof preparedArtifact>["timing"];

function withManifest(
  timing: PreparedTimingFixture,
  manifest: PreparedTimingFixture["manifest"],
): PreparedTimingFixture {
  const manifestSha256 =
    computeNarrativeTimingManifestSha256(manifest);
  return {
    ...timing,
    manifest,
    record: {
      ...timing.record,
      manifest,
      manifestSchemaVersion: manifest.schemaVersion,
      manifestSha256,
    },
  };
}

function withUnits(
  timing: PreparedTimingFixture,
  units: PreparedTimingFixture["record"]["units"],
): PreparedTimingFixture {
  const unitCount = units.length;
  const timingHash = computeNarrativeTimingHash({
    schemaVersion: timing.record.schemaVersion,
    mapperVersion: timing.record.mapperVersion,
    estimationAlgorithmVersion:
      timing.record.estimationAlgorithmVersion,
    ssmlBuilderVersion: timing.record.ssmlBuilderVersion,
    provenance: timing.record.provenance,
    audioDurationMs: timing.record.audioDurationMs,
    units,
  });
  const manifest = Object.freeze({
    ...timing.manifest,
    unitCount,
    timingHash,
    units,
  });
  const coherent = withManifest(timing, manifest);
  return {
    ...coherent,
    record: {
      ...coherent.record,
      unitCount,
      timingHash,
      units,
    },
  };
}

async function prepareRawTimingParent(): Promise<
  ReturnType<typeof preparedArtifact>
> {
  const repository = new PostgresAudioMasterRepository(pool);
  const acquired = await repository.acquire(acquisition());
  assert.equal(acquired.outcome, "ACQUIRED");
  const evidence = preparedArtifact();
  await pool.query(
    `
      INSERT INTO artifacts (
        id, workspace_id, production_run_id, artifact_type,
        object_key, mime_type, size_bytes, sha256, duration_ms,
        metadata, status, created_at
      ) VALUES (
        $1, $2, $3, 'AUDIO', $4, $5, $6, $7, $8,
        $9::jsonb, 'CREATING', $10
      )
    `,
    [
      evidence.artifact.id,
      PILOT_FIXTURES.workspace.id,
      productionRunId,
      evidence.artifact.objectKey,
      evidence.artifact.mimeType,
      evidence.artifact.sizeBytes,
      evidence.artifact.sha256,
      evidence.artifact.durationMs,
      JSON.stringify(evidence.artifact.metadata),
      evidence.now,
    ],
  );
  await pool.query(
    `
      UPDATE audio_master_generations
      SET artifact_id = $2, updated_at = $3
      WHERE id = $1
    `,
    [generationId, artifactId, evidence.now],
  );
  return evidence;
}

async function insertTimingRoot(
  evidence: ReturnType<typeof preparedArtifact>,
  status: "CREATING" | "READY" | "INVALID",
): Promise<void> {
  await pool.query(
    `
      INSERT INTO narrative_timings (
        id, workspace_id, generation_id, artifact_id,
        script_version_id, schema_version, mapper_version,
        estimation_algorithm_version, ssml_builder_version,
        provenance, audio_duration_ms, unit_count, timing_hash,
        status, manifest_schema_version, manifest_json,
        manifest_sha256, created_at, updated_at, ready_at,
        invalid_at, invalid_code
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
        $11, $12, $13, $14, $15, $16::jsonb, $17,
        $18::timestamptz, $18::timestamptz,
        CASE WHEN $14::text = 'READY'
          THEN $18::timestamptz ELSE NULL END,
        CASE WHEN $14::text = 'INVALID'
          THEN $18::timestamptz ELSE NULL END,
        CASE WHEN $14::text = 'INVALID' THEN
          'NARRATIVE_TIMING_AUDIO_TOO_SHORT'
        ELSE NULL END
      )
    `,
    [
      evidence.timing.record.timingId,
      evidence.timing.record.workspaceId,
      evidence.timing.record.generationId,
      evidence.timing.record.artifactId,
      evidence.timing.record.scriptVersionId,
      evidence.timing.record.schemaVersion,
      evidence.timing.record.mapperVersion,
      evidence.timing.record.estimationAlgorithmVersion,
      evidence.timing.record.ssmlBuilderVersion,
      evidence.timing.record.provenance,
      evidence.timing.record.audioDurationMs,
      evidence.timing.record.unitCount,
      evidence.timing.record.timingHash,
      status,
      evidence.timing.record.manifestSchemaVersion,
      JSON.stringify(evidence.timing.record.manifest),
      evidence.timing.record.manifestSha256,
      evidence.now,
    ],
  );
}

async function makeHistoricalAudioMasterReady(
  evidence: ReturnType<typeof preparedArtifact>,
  readyAt: Date,
): Promise<void> {
  await pool.query(
    `
      UPDATE artifacts
      SET status = 'READY', ready_at = $2
      WHERE id = $1
    `,
    [artifactId, readyAt],
  );
  await pool.query(
    `
      UPDATE audio_master_generations
      SET
        status = 'READY',
        billable_characters = 54,
        provider_request_id = 'historical-provider-request',
        manifest_schema_version = $2,
        manifest_json = $3::jsonb,
        manifest_sha256 = $4,
        lease_owner = NULL,
        lease_expires_at = NULL,
        ready_at = $5,
        updated_at = $5,
        version = version + 1
      WHERE id = $1
    `,
    [
      generationId,
      evidence.manifest.manifest.schemaVersion,
      JSON.stringify(evidence.manifest.manifest),
      evidence.manifest.sha256,
      readyAt,
    ],
  );
}

test.beforeEach(async () => {
  await resetDatabase();
  await prepareRelations();
});

test.after(async () => {
  await resetDatabase();
  await pool.end();
});

test(
  "reads only the ordered APPROVED ScriptVersion in its Workspace",
  async () => {
    const reader =
      new PostgresApprovedScriptForAudioReader(pool);

    const found = await reader.findApprovedById({
      workspaceId: PILOT_FIXTURES.workspace.id,
      scriptVersionId,
    });

    assert.ok(found);
    assert.equal(found.scriptText, scriptText);
    assert.deepEqual(
      found.units.map((unit) => unit.position),
      [1, 2, 3],
    );
    assert.equal(
      await reader.findApprovedById({
        workspaceId:
          "86000000-0000-4000-8000-000000000099",
        scriptVersionId,
      }),
      null,
    );

    await pool.query(
      `
        UPDATE script_versions
        SET
          status = 'REVIEW',
          approved_by = NULL,
          approved_at = NULL
        WHERE id = $1
      `,
      [scriptVersionId],
    );

    assert.equal(
      await reader.findApprovedById({
        workspaceId: PILOT_FIXTURES.workspace.id,
        scriptVersionId,
      }),
      null,
    );
  },
);

test(
  "serializes concurrent acquisition and permits only expired-lease takeover",
  async () => {
    const repository =
      new PostgresAudioMasterRepository(pool);
    const [first, second] = await Promise.all([
      repository.acquire(acquisition()),
      repository.acquire(
        acquisition({
          id:
            "86000000-0000-4000-8000-000000000008",
          leaseOwner: "worker-b",
        }),
      ),
    ]);

    assert.deepEqual(
      [first.outcome, second.outcome].sort(),
      ["ACQUIRED", "BUSY"],
    );

    const takeover = await repository.acquire(
      acquisition({
        id:
          "86000000-0000-4000-8000-000000000009",
        leaseOwner: "worker-c",
        attemptNumber: 2,
        now: new Date("2099-07-29T08:15:30.001Z"),
      }),
    );

    assert.equal(takeover.outcome, "ACQUIRED");
    assert.equal(
      takeover.generation.leaseOwner,
      "worker-c",
    );
    assert.equal(takeover.generation.version, 2);

    const count = await pool.query<{ count: string }>(
      `
        SELECT count(*)::text AS count
        FROM audio_master_generations
      `,
    );

    assert.equal(count.rows[0]?.count, "1");
  },
);

test("requires every Narrative Timing root to be inserted as CREATING", async () => {
  for (const status of ["READY", "INVALID"] as const) {
    await resetDatabase();
    await prepareRelations();
    const evidence = await prepareRawTimingParent();

    await assert.rejects(
      insertTimingRoot(evidence, status),
      /must be inserted in CREATING state/u,
    );
  }
});

test("forbids inserting units after a Narrative Timing becomes terminal", async () => {
  for (const status of ["READY", "INVALID"] as const) {
    await resetDatabase();
    await prepareRelations();
    const repository = new PostgresAudioMasterRepository(pool);
    const acquired = await repository.acquire(acquisition());
    assert.equal(acquired.outcome, "ACQUIRED");
    const evidence = preparedArtifact();
    const prepared = await repository.prepareArtifact({
      generationId,
      workspaceId: PILOT_FIXTURES.workspace.id,
      expectedVersion: acquired.generation.version,
      leaseOwner: "worker-a",
      artifact: evidence.artifact,
      billableCharacters: 54,
      providerRequestId: "provider-request-1",
      manifest: evidence.manifest.manifest,
      manifestSha256: evidence.manifest.sha256,
      timing: evidence.timing,
      assessment: evidence.assessment,
      now: evidence.now,
    });

    if (status === "READY") {
      await repository.finalizeReady({
        generationId,
        workspaceId: PILOT_FIXTURES.workspace.id,
        artifactId,
        expectedVersion: prepared.generation.version,
        leaseOwner: "worker-a",
        verifiedObjectKey: evidence.artifact.objectKey,
        verifiedSizeBytes: evidence.artifact.sizeBytes,
        verifiedSha256: evidence.artifact.sha256,
        readyAt: new Date("2099-07-29T08:15:02.000Z"),
      });
    } else {
      await repository.invalidate({
        generationId,
        workspaceId: PILOT_FIXTURES.workspace.id,
        expectedVersion: prepared.generation.version,
        leaseOwner: "worker-a",
        invalidCode:
          "NARRATIVE_TIMING_AUDIO_TOO_SHORT",
        invalidAt: new Date("2099-07-29T08:15:02.000Z"),
      });
    }

    await assert.rejects(
      pool.query(
        `
          INSERT INTO narrative_timing_units (
            timing_id, workspace_id, script_version_id,
            script_unit_id, position, unit_type, mark_name,
            start_ms, end_ms, duration_ms, provenance,
            provider_time_ms
          )
          SELECT
            timing_id, workspace_id, script_version_id,
            script_unit_id, position, unit_type, mark_name,
            start_ms, end_ms, duration_ms, provenance,
            provider_time_ms
          FROM narrative_timing_units
          WHERE timing_id = $1
          ORDER BY position
          LIMIT 1
        `,
        [evidence.timing.record.timingId],
      ),
      /must match its timing and ScriptUnit/u,
    );
  }
});

test("enforces the canonical Narrative Timing invalid code format in PostgreSQL", async () => {
  const repository = new PostgresAudioMasterRepository(pool);
  const acquired = await repository.acquire(acquisition());
  assert.equal(acquired.outcome, "ACQUIRED");
  const evidence = preparedArtifact();
  await repository.prepareArtifact({
    generationId,
    workspaceId: PILOT_FIXTURES.workspace.id,
    expectedVersion: acquired.generation.version,
    leaseOwner: "worker-a",
    artifact: evidence.artifact,
    billableCharacters: 54,
    providerRequestId: "provider-request-1",
    manifest: evidence.manifest.manifest,
    manifestSha256: evidence.manifest.sha256,
    timing: evidence.timing,
    assessment: evidence.assessment,
    now: evidence.now,
  });

  for (const invalidCode of [
    "narrative_timing_invalid",
    "NARRATIVE TIMING INVALID",
    "NARRATIVE-TIMING-INVALID",
    `N${"A".repeat(128)}`,
    " NARRATIVE_TIMING_INVALID ",
  ]) {
    await assert.rejects(
      pool.query(
        `
          UPDATE narrative_timings
          SET
            status = 'INVALID',
            invalid_at = $2,
            invalid_code = $3,
            updated_at = $2
          WHERE id = $1
        `,
        [
          evidence.timing.record.timingId,
          new Date("2099-07-29T08:15:02.000Z"),
          invalidCode,
        ],
      ),
    );
  }

  const valid = await pool.query(
    `
      UPDATE narrative_timings
      SET
        status = 'INVALID',
        invalid_at = $2,
        invalid_code = 'NARRATIVE_TIMING_AUDIO_TOO_SHORT',
        updated_at = $2
      WHERE id = $1
      RETURNING status, invalid_code
    `,
    [
      evidence.timing.record.timingId,
      new Date("2099-07-29T08:15:02.000Z"),
    ],
  );
  assert.deepEqual(valid.rows[0], {
    status: "INVALID",
    invalid_code: "NARRATIVE_TIMING_AUDIO_TOO_SHORT",
  });
});

test("serializes concurrent historical timing reconciliation without duplicates", async () => {
  const evidence = await prepareRawTimingParent();
  const readyAt =
    new Date("2099-07-29T08:15:02.000Z");
  await makeHistoricalAudioMasterReady(evidence, readyAt);
  const timing = withManifest(
    evidence.timing,
    Object.freeze({
      ...evidence.timing.manifest,
      createdAt: readyAt.toISOString(),
    }),
  );
  const repository = new PostgresAudioMasterRepository(pool);
  const request = {
    generationId,
    workspaceId: PILOT_FIXTURES.workspace.id,
    artifactId,
    timing,
    readyAt,
  } as const;

  const [left, right] = await Promise.all([
    repository.reconcileReadyTiming(request),
    repository.reconcileReadyTiming(request),
  ]);

  assert.equal(left.status, "READY");
  assert.equal(right.status, "READY");
  assert.equal(left.timingId, right.timingId);
  assert.equal(left.manifestSha256, right.manifestSha256);
  const counts = await pool.query<{
    timing_count: string;
    unit_count: string;
  }>(
    `
      SELECT
        count(DISTINCT timing.id)::text AS timing_count,
        count(unit.position)::text AS unit_count
      FROM narrative_timings AS timing
      LEFT JOIN narrative_timing_units AS unit
        ON unit.timing_id = timing.id
      WHERE timing.generation_id = $1
    `,
    [generationId],
  );
  assert.deepEqual(counts.rows[0], {
    timing_count: "1",
    unit_count: "3",
  });
});

test(
  "persists evidence before READY and reuses the READY generation",
  async () => {
    const repository =
      new PostgresAudioMasterRepository(pool);
    const acquired = await repository.acquire(acquisition());

    assert.equal(acquired.outcome, "ACQUIRED");

    const evidence = preparedArtifact();
    const prepared = await repository.prepareArtifact({
      generationId,
      workspaceId: PILOT_FIXTURES.workspace.id,
      expectedVersion: acquired.generation.version,
      leaseOwner: "worker-a",
      artifact: evidence.artifact,
      billableCharacters: 54,
      providerRequestId: "provider-request-1",
      manifest: evidence.manifest.manifest,
      manifestSha256: evidence.manifest.sha256,
      timing: evidence.timing,
      assessment: evidence.assessment,
      now: evidence.now,
    });

    assert.equal(prepared.version, 2);
    assert.equal(prepared.artifactId, artifactId);
    assert.equal(
      prepared.manifestSha256,
      evidence.manifest.sha256,
    );

    const activeLease = await repository.acquire(
      acquisition({
        id:
          "86000000-0000-4000-8000-000000000015",
        leaseOwner: "worker-b",
        attemptNumber: 2,
        now: new Date("2099-07-29T08:15:02.000Z"),
      }),
    );

    assert.equal(activeLease.outcome, "BUSY");

    const resumed = await repository.acquire(
      acquisition({
        id:
          "86000000-0000-4000-8000-000000000016",
        leaseOwner: "worker-b",
        attemptNumber: 2,
        now: new Date("2099-07-29T08:15:30.001Z"),
      }),
    );

    assert.equal(resumed.outcome, "ACQUIRED");
    if (resumed.outcome !== "ACQUIRED") {
      throw new Error(
        "Expected prepared CREATING Audio Master takeover.",
      );
    }
    assert.deepEqual(resumed.artifact, {
      id: artifactId,
      objectKey: evidence.artifact.objectKey,
      sizeBytes: evidence.artifact.sizeBytes,
      sha256: evidence.artifact.sha256,
      durationMs: evidence.artifact.durationMs,
    });
    assert.equal(
      resumed.generation.manifestSha256,
      evidence.manifest.sha256,
    );
    assert.equal(resumed.timing?.status, "CREATING");
    assert.equal(resumed.assessment?.status, "CREATING");
    assert.equal(
      resumed.assessment?.decision,
      "WARNING",
    );
    assert.equal(resumed.timing?.unitCount, 3);
    assert.equal(resumed.timing?.units[0]?.startMs, 0);
    assert.equal(
      resumed.timing?.units.at(-1)?.endMs,
      evidence.artifact.durationMs,
    );

    const ready = await repository.finalizeReady({
      generationId,
      workspaceId: PILOT_FIXTURES.workspace.id,
      artifactId,
      expectedVersion: resumed.generation.version,
      leaseOwner: "worker-b",
      verifiedObjectKey: evidence.artifact.objectKey,
      verifiedSizeBytes: evidence.artifact.sizeBytes,
      verifiedSha256: evidence.artifact.sha256,
      readyAt:
        new Date("2099-07-29T08:15:31.000Z"),
    });

    assert.equal(ready.status, "READY");
    assert.equal(ready.version, 4);
    assert.equal(ready.timing.status, "READY");
    assert.equal(ready.assessment.status, "READY");
    assert.equal(ready.assessment.requiresReview, true);
    assert.equal(
      ready.timing.timingHash,
      evidence.timing.record.timingHash,
    );

    const reused = await repository.acquire(
      acquisition({
        id:
          "86000000-0000-4000-8000-000000000010",
        leaseOwner: "worker-b",
        attemptNumber: 2,
      }),
    );

    assert.equal(reused.outcome, "READY");
    assert.equal(reused.generation.artifactId, artifactId);
    if (reused.outcome !== "READY") {
      throw new Error("Expected READY Audio Master reuse.");
    }
    assert.deepEqual(reused.artifact, {
      id: artifactId,
      objectKey: evidence.artifact.objectKey,
      sizeBytes: evidence.artifact.sizeBytes,
      sha256: evidence.artifact.sha256,
      durationMs: evidence.artifact.durationMs,
    });
    assert.equal(reused.timing?.status, "READY");
    assert.equal(reused.timing?.units.length, 3);
    assert.equal(reused.assessment?.status, "READY");
    assert.equal(
      reused.assessment?.assessmentHash,
      evidence.assessment.record.assessmentHash,
    );

    const cockpit = new PostgresCockpitRepository(pool);
    const workspaceId = PILOT_FIXTURES.workspace.id;
    assert.equal(await cockpit.productionAudioMaster(workspaceId, productionRunId), null);

    await pool.query(`
      UPDATE step_runs SET status='RUNNING', attempt_count=1, started_at=now(),
        lease_owner='worker-b', lease_expires_at=now() + interval '1 minute', version=version+1
      WHERE id=$1`, [stepRunId]);
    await pool.query(`
      UPDATE step_runs SET status='SUCCEEDED', finished_at=now(), output_ref=$2::jsonb,
        lease_owner=NULL, lease_expires_at=NULL, version=version+1
      WHERE id=$1`, [stepRunId, {
        schemaVersion: "audio-master-ref.v1",
        generationId,
        artifactId,
        artifactSha256: evidence.artifact.sha256,
        objectKey: evidence.artifact.objectKey,
        sizeBytes: evidence.artifact.sizeBytes,
        manifestSha256: evidence.manifest.sha256,
      }]);

    assert.deepEqual(await cockpit.productionAudioMaster(workspaceId, productionRunId), {
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      artifactId,
      generationKey,
      objectKey: evidence.artifact.objectKey,
      sha256: evidence.artifact.sha256,
      sizeBytes: evidence.artifact.sizeBytes,
    });
    assert.equal(await cockpit.productionAudioMaster(scriptVersionId, productionRunId), null);

    await assert.rejects(
      pool.query(
        `
          UPDATE audio_master_generations
          SET provider_request_id = 'mutated'
          WHERE id = $1
        `,
        [generationId],
      ),
      /terminal Audio Master generation/u,
    );

    await assert.rejects(
      repository.finalizeReady({
        generationId,
        workspaceId: PILOT_FIXTURES.workspace.id,
        artifactId,
        expectedVersion: ready.version,
        leaseOwner: "worker-b",
        verifiedObjectKey: evidence.artifact.objectKey,
        verifiedSizeBytes: evidence.artifact.sizeBytes,
        verifiedSha256: "f".repeat(64),
        readyAt:
          new Date("2099-07-29T08:15:32.000Z"),
      }),
      /does not match verified object evidence/u,
    );
  },
);

test("rejects READY when timing omits a ScriptUnit", async () => {
  const repository = new PostgresAudioMasterRepository(pool);
  const acquired = await repository.acquire(acquisition());
  assert.equal(acquired.outcome, "ACQUIRED");
  const evidence = preparedArtifact();
  const first = evidence.timing.record.units[0]!;
  const second = evidence.timing.record.units[1]!;
  const incompleteUnits = [
    first,
    {
      ...second,
      endMs: evidence.artifact.durationMs,
      durationMs:
        evidence.artifact.durationMs - second.startMs,
    },
  ];
  const prepared = await repository.prepareArtifact({
    generationId,
    workspaceId: PILOT_FIXTURES.workspace.id,
    expectedVersion: acquired.generation.version,
    leaseOwner: "worker-a",
    artifact: evidence.artifact,
    billableCharacters: 54,
    providerRequestId: "provider-request-1",
    manifest: evidence.manifest.manifest,
    manifestSha256: evidence.manifest.sha256,
    timing: withUnits(evidence.timing, incompleteUnits),
    assessment: evidence.assessment,
    now: evidence.now,
  });

  await assert.rejects(
    repository.finalizeReady({
      generationId,
      workspaceId: PILOT_FIXTURES.workspace.id,
      artifactId,
      expectedVersion: prepared.version,
      leaseOwner: "worker-a",
      verifiedObjectKey: evidence.artifact.objectKey,
      verifiedSizeBytes: evidence.artifact.sizeBytes,
      verifiedSha256: evidence.artifact.sha256,
      readyAt: new Date("2099-07-29T08:15:02.000Z"),
    }),
    /must cover Audio Master exactly/u,
  );
});

test("rejects provider evidence at audio duration and estimate evidence that is non-null", async () => {
  for (const scenario of ["PROVIDER_OUT_OF_RANGE", "ESTIMATE_NON_NULL"] as const) {
    await resetDatabase();
    await prepareRelations();
    const repository = new PostgresAudioMasterRepository(pool);
    const acquired = await repository.acquire(acquisition());
    assert.equal(acquired.outcome, "ACQUIRED");
    const evidence = preparedArtifact();
    const provenance =
      scenario === "PROVIDER_OUT_OF_RANGE"
        ? "PROVIDER_MARKS"
        : "SEGMENT_ESTIMATE";
    const units = evidence.timing.record.units.map((unit, index) => ({
      ...unit,
      provenance:
        scenario === "PROVIDER_OUT_OF_RANGE"
          ? ("PROVIDER_MARKS" as const)
          : ("SEGMENT_ESTIMATE" as const),
      providerTimeMs:
        scenario === "PROVIDER_OUT_OF_RANGE"
          ? index === evidence.timing.record.units.length - 1
            ? evidence.artifact.durationMs
            : index * 100
          : index === 0
            ? 0
            : null,
    }));

    await assert.rejects(
      repository.prepareArtifact({
        generationId,
        workspaceId: PILOT_FIXTURES.workspace.id,
        expectedVersion: acquired.generation.version,
        leaseOwner: "worker-a",
        artifact: evidence.artifact,
        billableCharacters: 54,
        providerRequestId: "provider-request-1",
        manifest: evidence.manifest.manifest,
        manifestSha256: evidence.manifest.sha256,
        timing: withUnits(
          {
            ...evidence.timing,
            record: {
              ...evidence.timing.record,
              provenance,
            },
            manifest: {
              ...evidence.timing.manifest,
              provenance,
            },
          },
          units,
        ),
        assessment: evidence.assessment,
        now: evidence.now,
      }),
    );
  }
});

test("authenticates timing hashes, root status, manifest identity, and manifest units before persistence", async () => {
  const scenarios = [
    {
      name: "manifest SHA-256",
      mutate: (timing: PreparedTimingFixture): PreparedTimingFixture => ({
        ...timing,
        record: {
          ...timing.record,
          manifestSha256: "f".repeat(64),
        },
      }),
    },
    {
      name: "timing hash",
      mutate: (timing: PreparedTimingFixture): PreparedTimingFixture => ({
        ...timing,
        record: {
          ...timing.record,
          timingHash: "f".repeat(64),
        },
      }),
    },
    {
      name: "root status",
      mutate: (timing: PreparedTimingFixture): PreparedTimingFixture => ({
        ...timing,
        record: {
          ...timing.record,
          status: "READY",
        },
      }),
    },
    {
      name: "manifest unit count",
      mutate: (timing: PreparedTimingFixture): PreparedTimingFixture =>
        withManifest(timing, Object.freeze({
          ...timing.manifest,
          unitCount: timing.manifest.unitCount + 1,
        })),
    },
    {
      name: "manifest timing id",
      mutate: (timing: PreparedTimingFixture): PreparedTimingFixture =>
        withManifest(timing, Object.freeze({
          ...timing.manifest,
          timingId:
            "86000000-0000-4000-8000-000000000099",
        })),
    },
    {
      name: "manifest artifact id",
      mutate: (timing: PreparedTimingFixture): PreparedTimingFixture =>
        withManifest(timing, Object.freeze({
          ...timing.manifest,
          artifactId:
            "86000000-0000-4000-8000-000000000098",
        })),
    },
    {
      name: "manifest unit",
      mutate: (timing: PreparedTimingFixture): PreparedTimingFixture =>
        withManifest(timing, Object.freeze({
          ...timing.manifest,
          units: timing.manifest.units.map((unit, index) =>
            index === 0
              ? { ...unit, markName: "nt-v1-p000001-ffffffffffffffff" }
              : unit,
          ),
        })),
    },
  ] as const;

  for (const scenario of scenarios) {
    await resetDatabase();
    await prepareRelations();
    const repository = new PostgresAudioMasterRepository(pool);
    const acquired = await repository.acquire(acquisition());
    assert.equal(acquired.outcome, "ACQUIRED");
    const evidence = preparedArtifact();

    await assert.rejects(
      repository.prepareArtifact({
        generationId,
        workspaceId: PILOT_FIXTURES.workspace.id,
        expectedVersion: acquired.generation.version,
        leaseOwner: "worker-a",
        artifact: evidence.artifact,
        billableCharacters: 54,
        providerRequestId: "provider-request-1",
        manifest: evidence.manifest.manifest,
        manifestSha256: evidence.manifest.sha256,
        timing: scenario.mutate(evidence.timing),
        assessment: evidence.assessment,
        now: evidence.now,
      }),
      (error: unknown) =>
        error instanceof NarrativeTimingPersistenceError &&
        error.code ===
          "NARRATIVE_TIMING_PERSISTED_DIVERGENCE",
      scenario.name,
    );
  }

  await resetDatabase();
  await prepareRelations();
  const repository = new PostgresAudioMasterRepository(pool);
  const acquired = await repository.acquire(acquisition());
  assert.equal(acquired.outcome, "ACQUIRED");
  const evidence = preparedArtifact();
  const accepted = await repository.prepareArtifact({
    generationId,
    workspaceId: PILOT_FIXTURES.workspace.id,
    expectedVersion: acquired.generation.version,
    leaseOwner: "worker-a",
    artifact: evidence.artifact,
    billableCharacters: 54,
    providerRequestId: "provider-request-1",
    manifest: evidence.manifest.manifest,
    manifestSha256: evidence.manifest.sha256,
    timing: evidence.timing,
    assessment: evidence.assessment,
    now: evidence.now,
  });
  assert.equal(
    accepted.timing.manifestSha256,
    evidence.timing.record.manifestSha256,
  );
});

test("rejects a pre-existing timing with the same declared identity but divergent unit evidence", async () => {
  const evidence = await prepareRawTimingParent();
  await insertTimingRoot(evidence, "CREATING");
  for (
    let index = 0;
    index < evidence.timing.record.units.length;
    index += 1
  ) {
    const unit = evidence.timing.record.units[index]!;
    await pool.query(
      `
        INSERT INTO narrative_timing_units (
          timing_id, workspace_id, script_version_id,
          script_unit_id, position, unit_type, mark_name,
          start_ms, end_ms, duration_ms, provenance,
          provider_time_ms
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12
        )
      `,
      [
        evidence.timing.record.timingId,
        evidence.timing.record.workspaceId,
        evidence.timing.record.scriptVersionId,
        unit.scriptUnitId,
        unit.position,
        unit.unitType,
        index === 0
          ? "nt-v1-p000001-0000000000000000"
          : unit.markName,
        unit.startMs,
        unit.endMs,
        unit.durationMs,
        unit.provenance,
        unit.providerTimeMs,
      ],
    );
  }
  const repository = new PostgresAudioMasterRepository(pool);
  await assert.rejects(
    repository.prepareArtifact({
      generationId,
      workspaceId: PILOT_FIXTURES.workspace.id,
      expectedVersion: 1,
      leaseOwner: "worker-a",
      artifact: evidence.artifact,
      billableCharacters: 54,
      providerRequestId: "provider-request-1",
      manifest: evidence.manifest.manifest,
      manifestSha256: evidence.manifest.sha256,
      timing: evidence.timing,
      assessment: evidence.assessment,
      now: new Date("2099-07-29T08:15:01.500Z"),
    }),
    (error: unknown) =>
      error instanceof NarrativeTimingPersistenceError &&
      error.code === "NARRATIVE_TIMING_PERSISTED_DIVERGENCE",
  );
});

test(
  "rejects generation acquisition across Workspace boundaries",
  async () => {
    const repository =
      new PostgresAudioMasterRepository(pool);

    await assert.rejects(
      repository.acquire(
        acquisition({
          id:
            "86000000-0000-4000-8000-000000000017",
          workspaceId:
            "86000000-0000-4000-8000-000000000099",
        }),
      ),
      /Audio Master references must belong to one Workspace/u,
    );

    const count = await pool.query<{ count: string }>(
      `
        SELECT count(*)::text AS count
        FROM audio_master_generations
      `,
    );

    assert.equal(count.rows[0]?.count, "0");
  },
);

test(
  "finalizes a quality FAIL as READY assessment plus INVALID audio without upload state",
  async () => {
    const repository =
      new PostgresAudioMasterRepository(pool);
    const acquired = await repository.acquire(acquisition());
    assert.equal(acquired.outcome, "ACQUIRED");
    const evidence = preparedArtifact("FAIL");
    const prepared = await repository.prepareArtifact({
      generationId,
      workspaceId: PILOT_FIXTURES.workspace.id,
      expectedVersion: acquired.generation.version,
      leaseOwner: "worker-a",
      artifact: evidence.artifact,
      billableCharacters: 54,
      providerRequestId: "provider-request-1",
      manifest: evidence.manifest.manifest,
      manifestSha256: evidence.manifest.sha256,
      timing: evidence.timing,
      assessment: evidence.assessment,
      now: evidence.now,
    });
    const assessment =
      await repository.finalizeQualityFailure({
        generationId,
        workspaceId: PILOT_FIXTURES.workspace.id,
        expectedVersion: prepared.generation.version,
        leaseOwner: "worker-a",
        assessmentId:
          evidence.assessment.record.assessmentId,
        invalidCode: "AUDIO_QUALITY_CLIPPING",
        invalidAt:
          new Date("2099-07-29T08:15:02.000Z"),
      });
    assert.equal(assessment.status, "READY");
    assert.equal(assessment.decision, "FAIL");

    const states = await pool.query<{
      generation_status: string;
      artifact_status: string;
      timing_status: string;
      assessment_status: string;
    }>(
      `
        SELECT
          generation.status AS generation_status,
          artifact.status AS artifact_status,
          timing.status AS timing_status,
          assessment.status AS assessment_status
        FROM audio_master_generations AS generation
        JOIN artifacts AS artifact
          ON artifact.id = generation.artifact_id
        JOIN narrative_timings AS timing
          ON timing.generation_id = generation.id
        JOIN audio_quality_assessments AS assessment
          ON assessment.generation_id = generation.id
        WHERE generation.id = $1
      `,
      [generationId],
    );
    assert.deepEqual(states.rows[0], {
      generation_status: "INVALID",
      artifact_status: "INVALID",
      timing_status: "INVALID",
      assessment_status: "READY",
    });
  },
);

test(
  "invalidates atomically and protects terminal evidence",
  async () => {
    const repository =
      new PostgresAudioMasterRepository(pool);
    const acquired = await repository.acquire(acquisition());

    assert.equal(acquired.outcome, "ACQUIRED");

    const invalid = await repository.invalidate({
      generationId,
      workspaceId: PILOT_FIXTURES.workspace.id,
      expectedVersion: acquired.generation.version,
      leaseOwner: "worker-a",
      invalidCode: "AUDIO_MASTER_PROVIDER_FAILED",
      invalidAt:
        new Date("2099-07-29T08:15:01.000Z"),
    });

    assert.equal(invalid.status, "INVALID");

    await assert.rejects(
      pool.query(
        `
          UPDATE audio_master_generations
          SET invalid_code = 'MUTATED'
          WHERE id = $1
        `,
        [generationId],
      ),
      /terminal Audio Master generation/u,
    );

    const reused = await repository.acquire(
      acquisition({
        id:
          "86000000-0000-4000-8000-000000000014",
        leaseOwner: "worker-b",
      }),
    );

    assert.equal(reused.outcome, "INVALID");
    assert.equal(
      reused.generation.invalidCode,
      "AUDIO_MASTER_PROVIDER_FAILED",
    );
  },
);

const silenceBoundsMigration = "0029_audio_quality_silence_bounds";
const positiveStartPause = Object.freeze([{ startMs: 200, endMs: 350, durationMs: 150 }]);

async function persistSilenceBoundaryFixture(
  pauses: AudioQualityMeasurements["internalSilences"] = [],
) {
  const repository = new PostgresAudioMasterRepository(pool);
  const acquired = await repository.acquire(acquisition());
  assert.equal(acquired.outcome, "ACQUIRED");
  const evidence = preparedArtifact("WARNING", pauses);
  const prepared = await repository.prepareArtifact({
    generationId, workspaceId: PILOT_FIXTURES.workspace.id,
    expectedVersion: acquired.generation.version, leaseOwner: "worker-a",
    artifact: evidence.artifact, billableCharacters: 54,
    providerRequestId: "provider-request-1",
    manifest: evidence.manifest.manifest, manifestSha256: evidence.manifest.sha256,
    timing: evidence.timing, assessment: evidence.assessment, now: evidence.now,
  });
  const ready = await repository.finalizeReady({
    generationId, workspaceId: PILOT_FIXTURES.workspace.id, artifactId,
    expectedVersion: prepared.version, leaseOwner: "worker-a",
    verifiedObjectKey: evidence.artifact.objectKey,
    verifiedSizeBytes: evidence.artifact.sizeBytes,
    verifiedSha256: evidence.artifact.sha256,
    readyAt: new Date("2099-07-29T08:15:02.000Z"),
  });
  assert.equal(ready.status, "READY");
  return { repository, ready, evidence };
}

async function silenceBoundarySnapshot() {
  const result = await pool.query(`SELECT jsonb_build_object(
    'generation', (SELECT to_jsonb(g) FROM audio_master_generations g WHERE id=$1),
    'artifact', (SELECT to_jsonb(a) FROM artifacts a WHERE id=$2),
    'assessment', (SELECT to_jsonb(q) FROM audio_quality_assessments q WHERE generation_id=$1),
    'silences', (SELECT jsonb_agg(to_jsonb(s) ORDER BY to_jsonb(s)::text)
      FROM audio_quality_silences s WHERE assessment_id IN
      (SELECT id FROM audio_quality_assessments WHERE generation_id=$1)),
    'rules', (SELECT jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text)
      FROM audio_quality_rule_results r WHERE assessment_id IN
      (SELECT id FROM audio_quality_assessments WHERE generation_id=$1))
  ) AS evidence`, [generationId, artifactId]);
  return result.rows[0]?.evidence;
}

test("silence-boundary: legitimate pauses persist through READY and immutable reuse", async () => {
  const { repository, ready, evidence } = await persistSilenceBoundaryFixture(positiveStartPause);
  assert.deepEqual(ready.assessment.inputMeasurements.internalSilences, positiveStartPause);
  assert.deepEqual(ready.assessment.outputMeasurements.internalSilences, positiveStartPause);
  assert.equal(ready.assessment.decision, "WARNING");
  assert.equal(ready.assessment.manifestSha256, evidence.assessment.record.manifestSha256);
  const reused = await repository.acquire(acquisition({ now: new Date("2099-07-29T08:15:03.000Z") }));
  assert.equal(reused.outcome, "READY");
  if (reused.outcome !== "READY") throw new Error("Expected immutable READY reuse");
  assert.ok(reused.timing);
  assert.ok(reused.assessment);
  assert.equal(reused.timing.timingHash, ready.timing.timingHash);
  assert.deepEqual(reused.assessment.outputMeasurements.internalSilences, positiveStartPause);
});

test("silence-boundary: upgrade rollback re-upgrade preserves prior compatible READY evidence", async () => {
  await persistSilenceBoundaryFixture();
  const before = await silenceBoundarySnapshot();
  try {
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0079_academy_isolated_business_demo");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0078_academy_collective_exam_admission");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0077_academy_audiovisual_exam_admission");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0076_academy_vps_attestation_provider");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0075_academy_official_exam_admission");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0074_academy_codex_verified_admission");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0069_specialist_workflow_scope");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0068_supertonic_f1_voice_receipts");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0063z_piper_internal_voice_receipts");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0063_channel_private_test_receipts");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0061_channel_provisioning_drafts");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0060_cockpit_browser_auth");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0059_youtube_oauth_audit_expiry");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0058_editorial_dossier_revisions");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0057_production_start_successors");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0056_thumbnail_profile_versions");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0055_explicit_production_start");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0054_editorial_browser_auth");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0053_editorial_review_decisions");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0052_editorial_dossiers");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0051_google_readiness_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0050_youtube_approved_upload_v2");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0049_youtube_authorized_data_erasure");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0048_youtube_quota");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0047_youtube_analytics");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0046_youtube_video_details");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0045_publication_attempts");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0044_youtube_resumable_upload_sessions");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0043_youtube_channel_verification");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0042_platform_connections_oauth_tokens");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0041_s10bis019_quality_retry_after_rights_schema");
assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0040_template_only_rights_evidence");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0039_s10bis019_subtitle_fontselect_retry_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0038_s10bis019_subtitle_stderr_retry_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0037_s10bis019_subtitle_timeout_retry_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0036_s10bis019_warning_acceptance_retry_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0035_s10bis019_final_manual_retry_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0034_render_video_subtitle_continuation");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0033_render_video_continuation");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0032_render_video_recovery");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0031_render_variety_recovery");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0030_bounded_fourth_voice_recovery");
    const down = await runMigrations({ connectionString, direction: "down" });
    assert.equal(down.rolledBack, silenceBoundsMigration);
    assert.deepEqual(await silenceBoundarySnapshot(), before);
    const up = await runMigrations({ connectionString, direction: "up" });
    assert.deepEqual(up.applied, [silenceBoundsMigration, "0030_bounded_fourth_voice_recovery", "0031_render_variety_recovery", "0032_render_video_recovery", "0033_render_video_continuation", "0034_render_video_subtitle_continuation", "0035_s10bis019_final_manual_retry_budget", "0036_s10bis019_warning_acceptance_retry_budget", "0037_s10bis019_subtitle_timeout_retry_budget", "0038_s10bis019_subtitle_stderr_retry_budget", "0039_s10bis019_subtitle_fontselect_retry_budget", "0040_template_only_rights_evidence", "0041_s10bis019_quality_retry_after_rights_schema", "0042_platform_connections_oauth_tokens", "0043_youtube_channel_verification", "0044_youtube_resumable_upload_sessions", "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
    assert.deepEqual(await silenceBoundarySnapshot(), before);
    assert.deepEqual((await runMigrations({ connectionString, direction: "up" })).applied, []);
  } finally {
    await runMigrations({ connectionString, direction: "up" });
  }
});

test("silence-boundary: unsafe rollback refuses to invalidate new READY evidence", async () => {
  const { evidence } = await persistSilenceBoundaryFixture(positiveStartPause);
  const before = await silenceBoundarySnapshot();
  try {
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0079_academy_isolated_business_demo");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0078_academy_collective_exam_admission");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0077_academy_audiovisual_exam_admission");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0076_academy_vps_attestation_provider");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0075_academy_official_exam_admission");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0074_academy_codex_verified_admission");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0069_specialist_workflow_scope");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0068_supertonic_f1_voice_receipts");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0063z_piper_internal_voice_receipts");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0063_channel_private_test_receipts");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0061_channel_provisioning_drafts");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0060_cockpit_browser_auth");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0059_youtube_oauth_audit_expiry");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0058_editorial_dossier_revisions");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0057_production_start_successors");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0056_thumbnail_profile_versions");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0055_explicit_production_start");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0054_editorial_browser_auth");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0053_editorial_review_decisions");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0052_editorial_dossiers");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0051_google_readiness_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0050_youtube_approved_upload_v2");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0049_youtube_authorized_data_erasure");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0048_youtube_quota");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0047_youtube_analytics");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0046_youtube_video_details");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0045_publication_attempts");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0044_youtube_resumable_upload_sessions");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0043_youtube_channel_verification");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0042_platform_connections_oauth_tokens");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0041_s10bis019_quality_retry_after_rights_schema");
assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0040_template_only_rights_evidence");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0039_s10bis019_subtitle_fontselect_retry_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0038_s10bis019_subtitle_stderr_retry_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0037_s10bis019_subtitle_timeout_retry_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0036_s10bis019_warning_acceptance_retry_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0035_s10bis019_final_manual_retry_budget");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0034_render_video_subtitle_continuation");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0033_render_video_continuation");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0032_render_video_recovery");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0031_render_variety_recovery");
    assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0030_bounded_fourth_voice_recovery");
    await assert.rejects(runMigrations({ connectionString, direction: "down" }),
      /AUDIO_QUALITY_MEASUREMENTS_ROLLBACK_UNSAFE/u);
    assert.deepEqual(await silenceBoundarySnapshot(), before);
    const persisted = await pool.query(`SELECT
      audio_quality_measurements_valid($1::jsonb) AS valid,
      EXISTS (SELECT 1 FROM schema_migrations WHERE name=$2) AS migration_retained`,
      [JSON.stringify(evidence.assessment.record.outputMeasurements), silenceBoundsMigration]);
    assert.deepEqual(persisted.rows[0], { valid: true, migration_retained: true });
  } finally {
    await runMigrations({ connectionString, direction: "up" });
  }
});
