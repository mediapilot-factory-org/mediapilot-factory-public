import {
  AudioQualityPersistenceError,
  NarrativeTimingPersistenceError,
  canonicalizeJsonValue,
  computeAudioQualityManifestSha256,
  computeNarrativeTimingHash,
  computeNarrativeTimingManifestSha256,
} from "@mediapilot/application";
import type {
  AcquireAudioMasterGenerationInput,
  AcquireAudioMasterGenerationResult,
  AudioMasterArtifactEvidenceRecord,
  AudioMasterGenerationRecord,
  AudioMasterPairRecord,
  AudioMasterRepository,
  AudioQualityAssessmentEvidenceRecord,
  FinalizeAudioMasterReadyInput,
  FinalizeAudioQualityFailureInput,
  InvalidateAudioMasterInput,
  PrepareAudioMasterArtifactInput,
  NarrativeTimingEvidenceRecord,
  ReconcileReadyNarrativeTimingInput,
} from "@mediapilot/application";
import {
  computeAudioQualityAssessmentHash,
} from "@mediapilot/domain";
import type {
  Pool,
  PoolClient,
  QueryResultRow,
} from "pg";

interface GenerationRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  artifact_id: string | null;
  generation_key: string;
  step_run_id: string;
  correlation_id: string;
  attempt_number: number;
  status: "CREATING" | "READY" | "INVALID";
  lease_owner: string | null;
  lease_expires_at: Date | null;
  version: string | number;
  invalid_code: string | null;
  script_version_id: string;
  voice_config_version: string;
  ssml_hash: string;
  manifest_sha256: string | null;
  ready_at: Date | null;
}

interface ArtifactEvidenceRow extends QueryResultRow {
  id: string;
  object_key: string;
  size_bytes: string | number;
  sha256: string;
  duration_ms: string | number;
}

interface TimingRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  generation_id: string;
  artifact_id: string;
  script_version_id: string;
  schema_version: string;
  mapper_version: string;
  estimation_algorithm_version: string;
  ssml_builder_version: string;
  provenance: "PROVIDER_MARKS" | "SEGMENT_ESTIMATE";
  audio_duration_ms: string | number;
  unit_count: number;
  timing_hash: string;
  status: "CREATING" | "READY" | "INVALID";
  manifest_schema_version: string;
  manifest_json: NarrativeTimingEvidenceRecord["manifest"];
  manifest_sha256: string;
}

interface TimingUnitRow extends QueryResultRow {
  script_unit_id: string;
  position: number;
  unit_type: NarrativeTimingEvidenceRecord["units"][number]["unitType"];
  mark_name: string;
  start_ms: string | number;
  end_ms: string | number;
  duration_ms: string | number;
  provenance: "PROVIDER_MARKS" | "SEGMENT_ESTIMATE";
  provider_time_ms: string | number | null;
}

interface AssessmentRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  generation_id: string;
  artifact_id: string;
  schema_version: string;
  policy_id: string;
  policy_version: string;
  policy_hash: string;
  assessment_hash: string;
  decision: AudioQualityAssessmentEvidenceRecord["decision"];
  requires_review: boolean;
  input_measurements:
    AudioQualityAssessmentEvidenceRecord["inputMeasurements"];
  output_measurements:
    AudioQualityAssessmentEvidenceRecord["outputMeasurements"];
  script_estimated_duration_ms: string | number | null;
  normalization_applied: boolean;
  rule_count: number;
  status: "CREATING" | "READY" | "INVALID";
  manifest_schema_version: string;
  manifest_json:
    AudioQualityAssessmentEvidenceRecord["manifest"];
  manifest_sha256: string;
}

interface AssessmentRuleRow extends QueryResultRow {
  position: number;
  rule_key: string;
  rule_version: "audio-quality-rule.v1";
  phase: "INPUT" | "OUTPUT";
  impact: "EVIDENCE" | "REVIEW" | "BLOCKING";
  decision: "PASS" | "WARNING" | "FAIL";
  explanation_code: string;
  measured: Readonly<
    Record<string, string | number | boolean | null>
  >;
  threshold: Readonly<
    Record<string, string | number | boolean | null>
  >;
}

interface AssessmentSilenceRow extends QueryResultRow {
  phase: "INPUT" | "OUTPUT";
  position: number;
  start_ms: string | number;
  end_ms: string | number;
  duration_ms: string | number;
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original persistence error.
  }
}

function record(row: GenerationRow): AudioMasterGenerationRecord {
  const version =
    typeof row.version === "string"
      ? Number(row.version)
      : row.version;

  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error(
      "Stored Audio Master generation version is invalid.",
    );
  }

  return Object.freeze({
    id: row.id,
    workspaceId: row.workspace_id,
    artifactId: row.artifact_id,
    generationKey: row.generation_key,
    stepRunId: row.step_run_id,
    correlationId: row.correlation_id,
    attemptNumber: row.attempt_number,
    status: row.status,
    leaseOwner: row.lease_owner,
    leaseExpiresAt:
      row.lease_expires_at === null
        ? null
        : new Date(row.lease_expires_at.getTime()),
    version,
    invalidCode: row.invalid_code,
    manifestSha256: row.manifest_sha256,
    readyAt:
      row.ready_at === null
        ? null
        : new Date(row.ready_at.getTime()),
  });
}

function outcome(
  generation: AudioMasterGenerationRecord,
  acquired: boolean,
  artifact?: AudioMasterArtifactEvidenceRecord,
  timing?: NarrativeTimingEvidenceRecord,
  assessment?: AudioQualityAssessmentEvidenceRecord,
): AcquireAudioMasterGenerationResult {
  if (generation.status === "READY") {
    if (artifact === undefined) {
      throw new Error(
        "READY Audio Master is missing Artifact evidence.",
      );
    }

    return {
      outcome: "READY",
      generation,
      artifact,
      timing: timing ?? null,
      assessment: assessment ?? null,
    };
  }

  if (generation.status === "INVALID") {
    return { outcome: "INVALID", generation };
  }

  if (acquired) {
    return {
      outcome: "ACQUIRED",
      generation,
      artifact: artifact ?? null,
      timing: timing ?? null,
      assessment: assessment ?? null,
    };
  }

  return {
    outcome: "BUSY",
    generation,
  };
}

async function loadTimingEvidence(
  client: PoolClient,
  generationId: string,
  workspaceId: string,
  expectedStatus?: "CREATING" | "READY",
): Promise<NarrativeTimingEvidenceRecord | null> {
  const timingResult = await client.query<TimingRow>(
    `
      SELECT *
      FROM narrative_timings
      WHERE generation_id = $1
        AND workspace_id = $2
        AND ($3::text IS NULL OR status = $3)
    `,
    [generationId, workspaceId, expectedStatus ?? null],
  );
  const row = timingResult.rows[0];
  if (row === undefined) return null;

  const unitResult = await client.query<TimingUnitRow>(
    `
      SELECT *
      FROM narrative_timing_units
      WHERE timing_id = $1
        AND workspace_id = $2
      ORDER BY position
    `,
    [row.id, workspaceId],
  );
  const units = unitResult.rows.map((unit) => Object.freeze({
    scriptUnitId: unit.script_unit_id,
    position: unit.position,
    unitType: unit.unit_type,
    markName: unit.mark_name,
    startMs: Number(unit.start_ms),
    endMs: Number(unit.end_ms),
    durationMs: Number(unit.duration_ms),
    provenance: unit.provenance,
    providerTimeMs:
      unit.provider_time_ms === null
        ? null
        : Number(unit.provider_time_ms),
  }));
  const audioDurationMs = Number(row.audio_duration_ms);
  if (
    !Number.isSafeInteger(audioDurationMs) ||
    audioDurationMs < 1 ||
    !Number.isSafeInteger(row.unit_count) ||
    row.unit_count < 1 ||
    units.some((unit) =>
      !Number.isSafeInteger(unit.startMs) ||
      !Number.isSafeInteger(unit.endMs) ||
      !Number.isSafeInteger(unit.durationMs) ||
      (
        unit.providerTimeMs !== null &&
        !Number.isSafeInteger(unit.providerTimeMs)
      ),
    )
  ) {
    throw new NarrativeTimingPersistenceError(
      "Stored Narrative Timing contains invalid numeric evidence.",
    );
  }

  return Object.freeze({
    timingId: row.id,
    workspaceId: row.workspace_id,
    generationId: row.generation_id,
    artifactId: row.artifact_id,
    scriptVersionId: row.script_version_id,
    schemaVersion: row.schema_version,
    mapperVersion: row.mapper_version,
    estimationAlgorithmVersion:
      row.estimation_algorithm_version,
    ssmlBuilderVersion: row.ssml_builder_version,
    provenance: row.provenance,
    audioDurationMs,
    unitCount: row.unit_count,
    timingHash: row.timing_hash,
    status: row.status,
    manifestSchemaVersion: row.manifest_schema_version,
    manifest: Object.freeze(row.manifest_json),
    manifestSha256: row.manifest_sha256,
    units: Object.freeze(units),
  });
}

async function loadAssessmentEvidence(
  client: PoolClient,
  generationId: string,
  workspaceId: string,
  expectedStatus?: "CREATING" | "READY",
): Promise<AudioQualityAssessmentEvidenceRecord | null> {
  const result = await client.query<AssessmentRow>(
    `
      SELECT *
      FROM audio_quality_assessments
      WHERE generation_id = $1
        AND workspace_id = $2
        AND ($3::text IS NULL OR status = $3)
    `,
    [generationId, workspaceId, expectedStatus ?? null],
  );
  const row = result.rows[0];
  if (row === undefined) return null;

  const [rulesResult, silencesResult] = await Promise.all([
    client.query<AssessmentRuleRow>(
      `
        SELECT *
        FROM audio_quality_rule_results
        WHERE assessment_id = $1
          AND workspace_id = $2
        ORDER BY position
      `,
      [row.id, workspaceId],
    ),
    client.query<AssessmentSilenceRow>(
      `
        SELECT *
        FROM audio_quality_silences
        WHERE assessment_id = $1
          AND workspace_id = $2
        ORDER BY phase, position
      `,
      [row.id, workspaceId],
    ),
  ]);
  const ruleResults = rulesResult.rows.map((rule) =>
    Object.freeze({
      ruleKey: rule.rule_key,
      ruleVersion: rule.rule_version,
      phase: rule.phase,
      impact: rule.impact,
      decision: rule.decision,
      explanationCode: rule.explanation_code,
      measured: Object.freeze(rule.measured),
      threshold: Object.freeze(rule.threshold),
    }),
  );
  const inputSilences =
    row.input_measurements.internalSilences;
  const outputSilences =
    row.output_measurements.internalSilences;
  const persistedSilences = silencesResult.rows.map(
    (silence) => ({
      phase: silence.phase,
      startMs: Number(silence.start_ms),
      endMs: Number(silence.end_ms),
      durationMs: Number(silence.duration_ms),
    }),
  );
  const expectedSilences = [
    ...inputSilences.map((silence) => ({
      phase: "INPUT" as const,
      ...silence,
    })),
    ...outputSilences.map((silence) => ({
      phase: "OUTPUT" as const,
      ...silence,
    })),
  ];
  const scriptEstimatedDurationMs =
    row.script_estimated_duration_ms === null
      ? null
      : Number(row.script_estimated_duration_ms);
  if (
    !Number.isSafeInteger(row.rule_count) ||
    row.rule_count < 1 ||
    row.rule_count !== ruleResults.length ||
    rulesResult.rows.some(
      (rule, index) => rule.position !== index + 1,
    ) ||
    silencesResult.rows.some((silence, index, rows) => {
      const prior = rows[index - 1];
      return silence.position !==
        (
          prior?.phase === silence.phase
            ? prior.position + 1
            : 1
        );
    }) ||
    (
      scriptEstimatedDurationMs !== null &&
      (
        !Number.isSafeInteger(
          scriptEstimatedDurationMs,
        ) ||
        scriptEstimatedDurationMs < 1
      )
    ) ||
    canonicalizeJsonValue(persistedSilences) !==
      canonicalizeJsonValue(expectedSilences)
  ) {
    throw new AudioQualityPersistenceError(
      "Stored Audio Quality child or numeric evidence diverges.",
    );
  }
  const evidence = Object.freeze({
    assessmentId: row.id,
    schemaVersion:
      row.schema_version as AudioQualityAssessmentEvidenceRecord["schemaVersion"],
    workspaceId: row.workspace_id,
    generationId: row.generation_id,
    artifactId: row.artifact_id,
    policyId: row.policy_id,
    policyVersion: row.policy_version,
    policyHash: row.policy_hash,
    assessmentHash: row.assessment_hash,
    decision: row.decision,
    requiresReview: row.requires_review,
    status: row.status,
    inputMeasurements: Object.freeze(
      row.input_measurements,
    ),
    outputMeasurements: Object.freeze(
      row.output_measurements,
    ),
    scriptEstimatedDurationMs,
    normalizationApplied: row.normalization_applied,
    ruleResults: Object.freeze(ruleResults),
    manifestSchemaVersion:
      row.manifest_schema_version,
    manifest: Object.freeze(row.manifest_json),
    manifestSha256: row.manifest_sha256,
  });
  const manifest = evidence.manifest;
  if (
    computeAudioQualityAssessmentHash({
      schemaVersion: evidence.schemaVersion,
      workspaceId: evidence.workspaceId,
      generationId: evidence.generationId,
      artifactId: evidence.artifactId,
      policyId: evidence.policyId,
      policyVersion: evidence.policyVersion,
      policyHash: evidence.policyHash,
      inputMeasurements: evidence.inputMeasurements,
      outputMeasurements: evidence.outputMeasurements,
      scriptEstimatedDurationMs:
        evidence.scriptEstimatedDurationMs,
      normalizationApplied:
        evidence.normalizationApplied,
      ruleResults: evidence.ruleResults,
      decision: evidence.decision,
      requiresReview: evidence.requiresReview,
    }) !== evidence.assessmentHash ||
    computeAudioQualityManifestSha256(manifest) !==
      evidence.manifestSha256 ||
    manifest.assessmentId !== evidence.assessmentId ||
    manifest.assessmentSchemaVersion !==
      evidence.schemaVersion ||
    manifest.assessmentHash !== evidence.assessmentHash ||
    manifest.workspaceId !== evidence.workspaceId ||
    manifest.generationId !== evidence.generationId ||
    manifest.artifactId !== evidence.artifactId ||
    manifest.policyId !== evidence.policyId ||
    manifest.policyVersion !== evidence.policyVersion ||
    manifest.policyHash !== evidence.policyHash ||
    manifest.decision !== evidence.decision ||
    manifest.requiresReview !== evidence.requiresReview ||
    manifest.scriptEstimatedDurationMs !==
      evidence.scriptEstimatedDurationMs ||
    manifest.normalizationApplied !==
      evidence.normalizationApplied ||
    canonicalizeJsonValue(manifest.inputMeasurements) !==
      canonicalizeJsonValue(evidence.inputMeasurements) ||
    canonicalizeJsonValue(manifest.outputMeasurements) !==
      canonicalizeJsonValue(evidence.outputMeasurements) ||
    canonicalizeJsonValue(manifest.ruleResults) !==
      canonicalizeJsonValue(evidence.ruleResults)
  ) {
    throw new AudioQualityPersistenceError(
      "Stored Audio Quality root, manifest, or hash evidence diverges.",
    );
  }
  return evidence;
}

function assessmentEvidenceMatches(
  stored: AudioQualityAssessmentEvidenceRecord,
  expected: AudioQualityAssessmentEvidenceRecord,
  expectedStatuses: readonly AudioQualityAssessmentEvidenceRecord["status"][],
): boolean {
  return (
    stored.assessmentId === expected.assessmentId &&
    stored.schemaVersion === expected.schemaVersion &&
    stored.workspaceId === expected.workspaceId &&
    stored.generationId === expected.generationId &&
    stored.artifactId === expected.artifactId &&
    stored.policyId === expected.policyId &&
    stored.policyVersion === expected.policyVersion &&
    stored.policyHash === expected.policyHash &&
    stored.assessmentHash === expected.assessmentHash &&
    stored.decision === expected.decision &&
    stored.requiresReview === expected.requiresReview &&
    expectedStatuses.includes(stored.status) &&
    stored.scriptEstimatedDurationMs ===
      expected.scriptEstimatedDurationMs &&
    stored.normalizationApplied ===
      expected.normalizationApplied &&
    stored.manifestSchemaVersion ===
      expected.manifestSchemaVersion &&
    stored.manifestSha256 === expected.manifestSha256 &&
    canonicalizeJsonValue(stored.inputMeasurements) ===
      canonicalizeJsonValue(
        expected.inputMeasurements,
      ) &&
    canonicalizeJsonValue(stored.outputMeasurements) ===
      canonicalizeJsonValue(
        expected.outputMeasurements,
      ) &&
    canonicalizeJsonValue(stored.ruleResults) ===
      canonicalizeJsonValue(expected.ruleResults) &&
    canonicalizeJsonValue(stored.manifest) ===
      canonicalizeJsonValue(expected.manifest)
  );
}

async function insertAssessment(
  client: PoolClient,
  input: PrepareAudioMasterArtifactInput,
): Promise<AudioQualityAssessmentEvidenceRecord> {
  const { record: assessment, manifest } =
    input.assessment;
  const computedAssessmentHash =
    computeAudioQualityAssessmentHash({
      schemaVersion: assessment.schemaVersion,
      workspaceId: assessment.workspaceId,
      generationId: assessment.generationId,
      artifactId: assessment.artifactId,
      policyId: assessment.policyId,
      policyVersion: assessment.policyVersion,
      policyHash: assessment.policyHash,
      inputMeasurements:
        assessment.inputMeasurements,
      outputMeasurements:
        assessment.outputMeasurements,
      scriptEstimatedDurationMs:
        assessment.scriptEstimatedDurationMs,
      normalizationApplied:
        assessment.normalizationApplied,
      ruleResults: assessment.ruleResults,
      decision: assessment.decision,
      requiresReview: assessment.requiresReview,
    });
  const manifestMatches =
    manifest.assessmentId ===
      assessment.assessmentId &&
    manifest.assessmentSchemaVersion ===
      assessment.schemaVersion &&
    manifest.assessmentHash ===
      assessment.assessmentHash &&
    manifest.workspaceId === assessment.workspaceId &&
    manifest.generationId ===
      assessment.generationId &&
    manifest.artifactId === assessment.artifactId &&
    manifest.policyId === assessment.policyId &&
    manifest.policyVersion ===
      assessment.policyVersion &&
    manifest.policyHash === assessment.policyHash &&
    manifest.decision === assessment.decision &&
    manifest.requiresReview ===
      assessment.requiresReview &&
    manifest.scriptEstimatedDurationMs ===
      assessment.scriptEstimatedDurationMs &&
    manifest.normalizationApplied ===
      assessment.normalizationApplied &&
    manifest.normalizationMode ===
      input.manifest.normalizationMode &&
    manifest.audioSha256 === input.artifact.sha256 &&
    manifest.audioSizeBytes === input.artifact.sizeBytes &&
    manifest.audioDurationMs === input.artifact.durationMs &&
    manifest.audioDurationMs ===
      assessment.outputMeasurements.durationMs &&
    manifest.correlationId ===
      input.manifest.correlationId &&
    manifest.stepRunId === input.manifest.stepRunId &&
    manifest.attemptNumber ===
      input.manifest.attemptNumber &&
    canonicalizeJsonValue(
      manifest.inputMeasurements,
    ) ===
      canonicalizeJsonValue(
        assessment.inputMeasurements,
      ) &&
    canonicalizeJsonValue(
      manifest.outputMeasurements,
    ) ===
      canonicalizeJsonValue(
        assessment.outputMeasurements,
      ) &&
    canonicalizeJsonValue(manifest.ruleResults) ===
      canonicalizeJsonValue(assessment.ruleResults);
  if (
    assessment.status !== "CREATING" ||
    assessment.assessmentHash !==
      computedAssessmentHash ||
    assessment.manifestSchemaVersion !==
      manifest.schemaVersion ||
    assessment.manifestSha256 !==
      computeAudioQualityManifestSha256(manifest) ||
    canonicalizeJsonValue(assessment.manifest) !==
      canonicalizeJsonValue(manifest) ||
    !manifestMatches
  ) {
    throw new AudioQualityPersistenceError(
      "Audio Quality root, hash, or manifest evidence diverges.",
    );
  }

  await client.query(
    `
      INSERT INTO audio_quality_assessments (
        id, workspace_id, generation_id, artifact_id,
        schema_version, policy_id, policy_version, policy_hash,
        assessment_hash, decision, requires_review,
        input_measurements, output_measurements,
        script_estimated_duration_ms, normalization_applied,
        rule_count, status, manifest_schema_version, manifest_json,
        manifest_sha256, created_at, updated_at,
        ready_at, invalid_at, invalid_code
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
        $12::jsonb, $13::jsonb, $14, $15, $16, 'CREATING',
        $17, $18::jsonb, $19, $20, $20, NULL, NULL, NULL
      )
      ON CONFLICT (generation_id) DO NOTHING
    `,
    [
      assessment.assessmentId,
      assessment.workspaceId,
      assessment.generationId,
      assessment.artifactId,
      assessment.schemaVersion,
      assessment.policyId,
      assessment.policyVersion,
      assessment.policyHash,
      assessment.assessmentHash,
      assessment.decision,
      assessment.requiresReview,
      JSON.stringify(assessment.inputMeasurements),
      JSON.stringify(assessment.outputMeasurements),
      assessment.scriptEstimatedDurationMs,
      assessment.normalizationApplied,
      assessment.ruleResults.length,
      manifest.schemaVersion,
      JSON.stringify(manifest),
      assessment.manifestSha256,
      input.now,
    ],
  );

  for (const [
    phase,
    silences,
  ] of [
    [
      "INPUT",
      assessment.inputMeasurements.internalSilences,
    ],
    [
      "OUTPUT",
      assessment.outputMeasurements.internalSilences,
    ],
  ] as const) {
    for (const [index, silence] of silences.entries()) {
      await client.query(
        `
          INSERT INTO audio_quality_silences (
            assessment_id, workspace_id, phase, position,
            start_ms, end_ms, duration_ms
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)
          ON CONFLICT (assessment_id, phase, position) DO NOTHING
        `,
        [
          assessment.assessmentId,
          assessment.workspaceId,
          phase,
          index + 1,
          silence.startMs,
          silence.endMs,
          silence.durationMs,
        ],
      );
    }
  }
  for (const [
    index,
    rule,
  ] of assessment.ruleResults.entries()) {
    await client.query(
      `
        INSERT INTO audio_quality_rule_results (
          assessment_id, workspace_id, position, rule_key,
          rule_version, phase, impact, decision, explanation_code,
          measured, threshold
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9,
          $10::jsonb, $11::jsonb
        )
        ON CONFLICT (assessment_id, position) DO NOTHING
      `,
      [
        assessment.assessmentId,
        assessment.workspaceId,
        index + 1,
        rule.ruleKey,
        rule.ruleVersion,
        rule.phase,
        rule.impact,
        rule.decision,
        rule.explanationCode,
        JSON.stringify(rule.measured),
        JSON.stringify(rule.threshold),
      ],
    );
  }
  const stored = await loadAssessmentEvidence(
    client,
    assessment.generationId,
    assessment.workspaceId,
  );
  if (
    stored === null ||
    !assessmentEvidenceMatches(
      stored,
      assessment,
      ["CREATING"],
    )
  ) {
    throw new AudioQualityPersistenceError(
      "Audio Quality assessment conflicts with persisted evidence.",
    );
  }
  return stored;
}

function timingEvidenceMatches(
  stored: NarrativeTimingEvidenceRecord,
  expected: NarrativeTimingEvidenceRecord,
  expectedStatuses: readonly NarrativeTimingEvidenceRecord["status"][],
): boolean {
  return (
    stored.timingId === expected.timingId &&
    stored.workspaceId === expected.workspaceId &&
    stored.generationId === expected.generationId &&
    stored.artifactId === expected.artifactId &&
    stored.scriptVersionId === expected.scriptVersionId &&
    stored.schemaVersion === expected.schemaVersion &&
    stored.mapperVersion === expected.mapperVersion &&
    stored.estimationAlgorithmVersion ===
      expected.estimationAlgorithmVersion &&
    stored.ssmlBuilderVersion === expected.ssmlBuilderVersion &&
    stored.provenance === expected.provenance &&
    stored.audioDurationMs === expected.audioDurationMs &&
    stored.unitCount === expected.unitCount &&
    stored.timingHash === expected.timingHash &&
    expectedStatuses.includes(stored.status) &&
    stored.manifestSchemaVersion ===
      expected.manifestSchemaVersion &&
    stored.manifestSha256 === expected.manifestSha256 &&
    canonicalizeJsonValue(stored.manifest) ===
      canonicalizeJsonValue(expected.manifest) &&
    stored.units.length === expected.units.length &&
    stored.units.every((unit, index) => {
      const candidate = expected.units[index];
      return (
        candidate !== undefined &&
        unit.scriptUnitId === candidate.scriptUnitId &&
        unit.position === candidate.position &&
        unit.unitType === candidate.unitType &&
        unit.markName === candidate.markName &&
        unit.startMs === candidate.startMs &&
        unit.endMs === candidate.endMs &&
        unit.durationMs === candidate.durationMs &&
        unit.provenance === candidate.provenance &&
        unit.providerTimeMs === candidate.providerTimeMs
      );
    })
  );
}

async function insertTiming(
  client: PoolClient,
  input:
    | PrepareAudioMasterArtifactInput
    | ReconcileReadyNarrativeTimingInput,
  now: Date,
): Promise<NarrativeTimingEvidenceRecord> {
  const timing = input.timing;
  const record = timing.record;
  const manifest = timing.manifest;
  const manifestMatchesRecord =
    manifest.timingId === record.timingId &&
    manifest.workspaceId === record.workspaceId &&
    manifest.generationId === record.generationId &&
    manifest.artifactId === record.artifactId &&
    manifest.scriptVersionId === record.scriptVersionId &&
    manifest.schemaVersion === record.manifestSchemaVersion &&
    manifest.timingSchemaVersion === record.schemaVersion &&
    manifest.mapperVersion === record.mapperVersion &&
    manifest.estimationAlgorithmVersion ===
      record.estimationAlgorithmVersion &&
    manifest.ssmlBuilderVersion ===
      record.ssmlBuilderVersion &&
    manifest.provenance === record.provenance &&
    manifest.audioDurationMs === record.audioDurationMs &&
    manifest.unitCount === record.unitCount &&
    manifest.timingHash === record.timingHash &&
    canonicalizeJsonValue(manifest.units) ===
      canonicalizeJsonValue(record.units);
  const computedTimingHash = computeNarrativeTimingHash({
    schemaVersion: record.schemaVersion,
    mapperVersion: record.mapperVersion,
    estimationAlgorithmVersion:
      record.estimationAlgorithmVersion,
    ssmlBuilderVersion: record.ssmlBuilderVersion,
    provenance: record.provenance,
    audioDurationMs: record.audioDurationMs,
    units: record.units,
  });
  const computedManifestSha256 =
    computeNarrativeTimingManifestSha256(manifest);

  if (
    record.status !== "CREATING" ||
    record.schemaVersion !== timing.schemaVersion ||
    record.mapperVersion !== timing.mapperVersion ||
    record.estimationAlgorithmVersion !==
      timing.estimationAlgorithmVersion ||
    record.ssmlBuilderVersion !== timing.ssmlBuilderVersion ||
    record.manifestSchemaVersion !==
      manifest.schemaVersion ||
    record.timingHash !== computedTimingHash ||
    record.manifestSha256 !== computedManifestSha256 ||
    !manifestMatchesRecord ||
    canonicalizeJsonValue(record.manifest) !==
      canonicalizeJsonValue(manifest)
  ) {
    throw new NarrativeTimingPersistenceError(
      "Narrative Timing root, hash, or manifest evidence diverges.",
    );
  }
  const expectedRecord: NarrativeTimingEvidenceRecord =
    Object.freeze({
      ...record,
      schemaVersion: timing.schemaVersion,
      mapperVersion: timing.mapperVersion,
      estimationAlgorithmVersion:
        timing.estimationAlgorithmVersion,
      ssmlBuilderVersion: timing.ssmlBuilderVersion,
      manifestSchemaVersion: manifest.schemaVersion,
      manifest,
    });
  await client.query(
    `
      INSERT INTO narrative_timings (
        id, workspace_id, generation_id, artifact_id, script_version_id,
        schema_version, mapper_version, estimation_algorithm_version,
        ssml_builder_version, provenance, audio_duration_ms, unit_count,
        timing_hash, status, manifest_schema_version, manifest_json,
        manifest_sha256, created_at, updated_at, ready_at, invalid_at, invalid_code
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
        $13, 'CREATING', $14, $15::jsonb, $16, $17, $17, NULL, NULL, NULL
      )
      ON CONFLICT (generation_id) DO NOTHING
    `,
    [
      record.timingId,
      record.workspaceId,
      record.generationId,
      record.artifactId,
      record.scriptVersionId,
      timing.schemaVersion,
      timing.mapperVersion,
      timing.estimationAlgorithmVersion,
      timing.ssmlBuilderVersion,
      record.provenance,
      record.audioDurationMs,
      record.unitCount,
      record.timingHash,
      manifest.schemaVersion,
      JSON.stringify(manifest),
      record.manifestSha256,
      now,
    ],
  );

  const existing = await loadTimingEvidence(
    client,
    record.generationId,
    record.workspaceId,
  );
  if (
    existing !== null &&
    existing.status !== "CREATING"
  ) {
    if (
      "readyAt" in input &&
      timingEvidenceMatches(
        existing,
        expectedRecord,
        ["READY"],
      )
    ) {
      return existing;
    }
    throw new NarrativeTimingPersistenceError(
      "Terminal Narrative Timing conflicts with persisted evidence.",
    );
  }

  for (const unit of record.units) {
    await client.query(
      `
        INSERT INTO narrative_timing_units (
          timing_id, workspace_id, script_version_id, script_unit_id,
          position, unit_type, mark_name, start_ms, end_ms, duration_ms,
          provenance, provider_time_ms
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12
        )
        ON CONFLICT (timing_id, position) DO NOTHING
      `,
      [
        record.timingId,
        record.workspaceId,
        record.scriptVersionId,
        unit.scriptUnitId,
        unit.position,
        unit.unitType,
        unit.markName,
        unit.startMs,
        unit.endMs,
        unit.durationMs,
        unit.provenance,
        unit.providerTimeMs,
      ],
    );
  }

  const stored = await loadTimingEvidence(
    client,
    record.generationId,
    record.workspaceId,
  );
  if (
    stored === null ||
    !timingEvidenceMatches(
      stored,
      expectedRecord,
      "readyAt" in input
        ? ["CREATING", "READY"]
        : ["CREATING"],
    )
  ) {
    throw new NarrativeTimingPersistenceError(
      "Narrative Timing conflicts with persisted evidence.",
    );
  }
  return stored;
}

function artifactEvidence(
  row: ArtifactEvidenceRow,
): AudioMasterArtifactEvidenceRecord {
  const sizeBytes = Number(row.size_bytes);
  const durationMs = Number(row.duration_ms);

  if (
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    !Number.isSafeInteger(durationMs) ||
    durationMs < 1
  ) {
    throw new Error(
      "Stored READY Audio Master Artifact evidence is invalid.",
    );
  }

  return Object.freeze({
    id: row.id,
    objectKey: row.object_key,
    sizeBytes,
    sha256: row.sha256,
    durationMs,
  });
}

async function loadArtifactEvidence(
  client: PoolClient,
  generation: GenerationRow,
  expectedStatus: "CREATING" | "READY",
): Promise<AudioMasterArtifactEvidenceRecord> {
  if (generation.artifact_id === null) {
    throw new Error(
      `${expectedStatus} Audio Master is missing its Artifact reference.`,
    );
  }

  const result = await client.query<ArtifactEvidenceRow>(
    `
      SELECT
        id,
        object_key,
        size_bytes,
        sha256,
        duration_ms
      FROM artifacts
      WHERE id = $1
        AND workspace_id = $2
        AND artifact_type = 'AUDIO'
        AND status = $3
    `,
    [
      generation.artifact_id,
      generation.workspace_id,
      expectedStatus,
    ],
  );
  const row = result.rows[0];

  if (row === undefined) {
    throw new Error(
      `${expectedStatus} Audio Master Artifact evidence is missing.`,
    );
  }

  return artifactEvidence(row);
}

function leaseEnd(now: Date, durationMs: number): Date {
  if (
    !(now instanceof Date) ||
    !Number.isFinite(now.getTime()) ||
    !Number.isSafeInteger(durationMs) ||
    durationMs < 1
  ) {
    throw new Error("Audio Master lease input is invalid.");
  }

  return new Date(now.getTime() + durationMs);
}

export class PostgresAudioMasterRepository
  implements AudioMasterRepository {
  public constructor(private readonly pool: Pool) {}

  public async acquire(
    input: AcquireAudioMasterGenerationInput,
  ): Promise<AcquireAudioMasterGenerationResult> {
    const expiresAt = leaseEnd(
      input.now,
      input.leaseDurationMs,
    );
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const inserted = await client.query<GenerationRow>(
        `
          INSERT INTO audio_master_generations (
            id,
            workspace_id,
            production_run_id,
            workflow_run_id,
            step_run_id,
            script_version_id,
            artifact_id,
            generation_key,
            status,
            voice_config_version,
            voice_config_content_hash,
            voice_profile_key,
            ssml_builder_version,
            ssml_hash,
            input_characters,
            billable_characters,
            provider_request_id,
            manifest_schema_version,
            manifest_json,
            manifest_sha256,
            lease_owner,
            lease_expires_at,
            version,
            correlation_id,
            attempt_number,
            created_at,
            updated_at,
            ready_at,
            invalid_at,
            invalid_code
          ) VALUES (
            $1, $2, $3, $4, $5, $6, NULL, $7,
            'CREATING', $8, $9, $10, $11, $12,
            $13, NULL, NULL, NULL, NULL, NULL,
            $14, $15, 1, $16, $17, $18, $18,
            NULL, NULL, NULL
          )
          ON CONFLICT (workspace_id, generation_key)
          DO NOTHING
          RETURNING *
        `,
        [
          input.id,
          input.workspaceId,
          input.productionRunId,
          input.workflowRunId,
          input.stepRunId,
          input.scriptVersionId,
          input.generationKey,
          input.voiceConfigVersion,
          input.voiceConfigContentHash,
          input.voiceProfileKey,
          input.ssmlBuilderVersion,
          input.ssmlHash,
          input.inputCharacters,
          input.leaseOwner,
          expiresAt,
          input.correlationId,
          input.attemptNumber,
          input.now,
        ],
      );

      const insertedRow = inserted.rows[0];

      if (insertedRow !== undefined) {
        await client.query("COMMIT");
        return outcome(record(insertedRow), true);
      }

      const selected = await client.query<GenerationRow>(
        `
          SELECT *
          FROM audio_master_generations
          WHERE workspace_id = $1
            AND generation_key = $2
          FOR UPDATE
        `,
        [input.workspaceId, input.generationKey],
      );
      const row = selected.rows[0];

      if (row === undefined) {
        throw new Error(
          "Audio Master generation disappeared during acquisition.",
        );
      }

      if (
        row.script_version_id !== input.scriptVersionId ||
        row.voice_config_version !==
          input.voiceConfigVersion ||
        row.ssml_hash !== input.ssmlHash
      ) {
        throw new Error(
          "Audio Master generation key conflicts with different immutable inputs.",
        );
      }

      if (row.status !== "CREATING") {
        const artifact =
          row.status === "READY"
            ? await loadArtifactEvidence(
                client,
                row,
                "READY",
              )
            : undefined;
        const timing =
          row.status === "READY"
            ? await loadTimingEvidence(
                client,
                row.id,
                row.workspace_id,
                "READY",
              )
            : undefined;
        const assessment =
          row.status === "READY"
            ? await loadAssessmentEvidence(
                client,
                row.id,
                row.workspace_id,
                "READY",
              )
            : undefined;

        await client.query("COMMIT");
        return outcome(
          record(row),
          false,
          artifact,
          timing ?? undefined,
          assessment ?? undefined,
        );
      }

      const leaseExpired =
        row.lease_expires_at !== null &&
        row.lease_expires_at.getTime() <=
          input.now.getTime();
      if (!leaseExpired) {
        await client.query("COMMIT");
        return outcome(record(row), false);
      }

      const reacquired = await client.query<GenerationRow>(
        `
          UPDATE audio_master_generations
          SET
            lease_owner = $3,
            lease_expires_at = $4,
            attempt_number = $5,
            updated_at = $6,
            version = version + 1
          WHERE id = $1
            AND workspace_id = $2
            AND status = 'CREATING'
            AND version = $7
          RETURNING *
        `,
        [
          row.id,
          input.workspaceId,
          input.leaseOwner,
          expiresAt,
          input.attemptNumber,
          input.now,
          row.version,
        ],
      );
      const reacquiredRow = reacquired.rows[0];

      if (reacquiredRow === undefined) {
        throw new Error(
          "Audio Master generation lease changed concurrently.",
        );
      }

      const artifact =
        reacquiredRow.artifact_id === null
          ? undefined
          : await loadArtifactEvidence(
              client,
              reacquiredRow,
              "CREATING",
            );
      const timing =
        reacquiredRow.artifact_id === null
          ? undefined
          : await loadTimingEvidence(
              client,
              reacquiredRow.id,
              reacquiredRow.workspace_id,
              "CREATING",
            );
      const assessment =
        reacquiredRow.artifact_id === null
          ? undefined
          : await loadAssessmentEvidence(
              client,
              reacquiredRow.id,
              reacquiredRow.workspace_id,
              "CREATING",
            );

      await client.query("COMMIT");
      return outcome(
        record(reacquiredRow),
        true,
        artifact,
        timing ?? undefined,
        assessment ?? undefined,
      );
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async prepareArtifact(
    input: PrepareAudioMasterArtifactInput,
  ): Promise<AudioMasterPairRecord> {
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");
      const quality = input.assessment.record;
      if (
        input.manifest.schemaVersion !==
          "audio-master-manifest-v2" ||
        input.manifest.artifactId !==
          input.artifact.id ||
        input.manifest.sha256 !==
          input.artifact.sha256 ||
        input.manifest.sizeBytes !==
          input.artifact.sizeBytes ||
        input.manifest.durationMs !==
          input.artifact.durationMs ||
        input.manifest.audioQualityAssessmentId !==
          quality.assessmentId ||
        input.manifest.audioQualityAssessmentHash !==
          quality.assessmentHash ||
        input.manifest.audioQualityPolicyId !==
          quality.policyId ||
        input.manifest.audioQualityPolicyVersion !==
          quality.policyVersion ||
        input.manifest.audioQualityPolicyHash !==
          quality.policyHash ||
        input.manifest.audioQualityManifestSha256 !==
          quality.manifestSha256 ||
        input.manifest.audioQualityDecision !==
          quality.decision ||
        input.manifest.audioQualityRequiresReview !==
          quality.requiresReview
      ) {
        throw new AudioQualityPersistenceError(
          "Audio Master and Audio Quality manifests diverge.",
        );
      }

      await client.query(
        `
          INSERT INTO artifacts (
            id,
            workspace_id,
            production_run_id,
            artifact_type,
            object_key,
            mime_type,
            size_bytes,
            sha256,
            duration_ms,
            metadata,
            status,
            retention_until,
            created_at,
            ready_at,
            invalid_at,
            invalid_code
          )
          SELECT
            $1,
            generation.workspace_id,
            generation.production_run_id,
            'AUDIO',
            $2,
            $3,
            $4,
            $5,
            $6,
            $7::jsonb,
            'CREATING',
            NULL,
            $8,
            NULL,
            NULL,
            NULL
          FROM audio_master_generations AS generation
          WHERE generation.id = $9
            AND generation.workspace_id = $10
            AND generation.status = 'CREATING'
          ON CONFLICT (id) DO NOTHING
        `,
        [
          input.artifact.id,
          input.artifact.objectKey,
          input.artifact.mimeType,
          input.artifact.sizeBytes,
          input.artifact.sha256,
          input.artifact.durationMs,
          JSON.stringify(input.artifact.metadata),
          input.now,
          input.generationId,
          input.workspaceId,
        ],
      );

      const artifact = await client.query<{
        id: string;
        object_key: string;
        size_bytes: string | number;
        sha256: string;
        metadata_artifact_id: string | null;
        metadata_generation_key: string | null;
        metadata_sha256: string | null;
      }>(
        `
          SELECT
            id,
            object_key,
            size_bytes,
            sha256,
            metadata ->> 'artifactId'
              AS metadata_artifact_id,
            metadata ->> 'generationKey'
              AS metadata_generation_key,
            metadata ->> 'sha256'
              AS metadata_sha256
          FROM artifacts
          WHERE id = $1
            AND workspace_id = $2
          FOR UPDATE
        `,
        [input.artifact.id, input.workspaceId],
      );
      const artifactRow = artifact.rows[0];

      if (
        artifactRow === undefined ||
        artifactRow.object_key !== input.artifact.objectKey ||
        Number(artifactRow.size_bytes) !==
          input.artifact.sizeBytes ||
        artifactRow.sha256 !== input.artifact.sha256 ||
        artifactRow.metadata_artifact_id !==
          input.artifact.id ||
        artifactRow.metadata_generation_key !==
          input.artifact.metadata.generationKey ||
        artifactRow.metadata_sha256 !==
          input.artifact.sha256
      ) {
        throw new Error(
          "Audio Master Artifact conflicts with persisted evidence.",
        );
      }

      const updated = await client.query<GenerationRow>(
        `
          UPDATE audio_master_generations
          SET
            artifact_id = $5,
            billable_characters = $6,
            provider_request_id = $7,
            manifest_schema_version =
              'audio-master-manifest-v2',
            manifest_json = $8::jsonb,
            manifest_sha256 = $9,
            updated_at = $10,
            version = version + 1
          WHERE id = $1
            AND workspace_id = $2
            AND status = 'CREATING'
            AND version = $3
            AND lease_owner = $4
            AND (
              artifact_id IS NULL
              OR artifact_id = $5
            )
          RETURNING *
        `,
        [
          input.generationId,
          input.workspaceId,
          input.expectedVersion,
          input.leaseOwner,
          input.artifact.id,
          input.billableCharacters,
          input.providerRequestId,
          JSON.stringify(input.manifest),
          input.manifestSha256,
          input.now,
        ],
      );
      let row = updated.rows[0];

      if (row === undefined) {
        const existing = await client.query<GenerationRow>(
          `
            SELECT *
            FROM audio_master_generations
            WHERE id = $1
              AND workspace_id = $2
              AND artifact_id = $3
              AND manifest_sha256 = $4
          `,
          [
            input.generationId,
            input.workspaceId,
            input.artifact.id,
            input.manifestSha256,
          ],
        );
        row = existing.rows[0];
      }

      if (row === undefined) {
        throw new Error(
          "Audio Master generation could not prepare its Artifact.",
        );
      }

      const timing = await insertTiming(
        client,
        input,
        input.now,
      );
      const assessment = await insertAssessment(
        client,
        input,
      );

      await client.query("COMMIT");
      const generation = record(row);
      return Object.freeze({
        ...generation,
        generation,
        timing,
        assessment,
      });
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async finalizeReady(
    input: FinalizeAudioMasterReadyInput,
  ): Promise<AudioMasterPairRecord> {
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const existing = await client.query<GenerationRow>(
        `
          SELECT *
          FROM audio_master_generations
          WHERE id = $1
            AND workspace_id = $2
          FOR UPDATE
        `,
        [input.generationId, input.workspaceId],
      );
      const current = existing.rows[0];

      if (
        current?.status === "READY" &&
        current.artifact_id === input.artifactId
      ) {
        const readyArtifact = await client.query<{
          object_key: string;
          size_bytes: string | number;
          sha256: string;
          status: string;
        }>(
          `
            SELECT
              object_key,
              size_bytes,
              sha256,
              status
            FROM artifacts
            WHERE id = $1
              AND workspace_id = $2
          `,
          [input.artifactId, input.workspaceId],
        );
        const readyArtifactRow = readyArtifact.rows[0];

        if (
          readyArtifactRow === undefined ||
          readyArtifactRow.status !== "READY" ||
          readyArtifactRow.object_key !==
            input.verifiedObjectKey ||
          Number(readyArtifactRow.size_bytes) !==
            input.verifiedSizeBytes ||
          readyArtifactRow.sha256 !== input.verifiedSha256
        ) {
          throw new Error(
            "READY Audio Master does not match verified object evidence.",
          );
        }

        const readyTiming = await loadTimingEvidence(
          client,
          current.id,
          current.workspace_id,
          "READY",
        );
        if (readyTiming === null) {
          throw new Error("READY Audio Master is missing Narrative Timing.");
        }
        const readyAssessment =
          await loadAssessmentEvidence(
            client,
            current.id,
            current.workspace_id,
            "READY",
          );
        if (readyAssessment === null) {
          throw new Error(
            "READY Audio Master is missing Audio Quality assessment.",
          );
        }
        await client.query("COMMIT");
        const generation = record(current);
        return Object.freeze({
          ...generation,
          generation,
          timing: readyTiming,
          assessment: readyAssessment,
        });
      }

      if (
        current === undefined ||
        current.status !== "CREATING" ||
        current.artifact_id !== input.artifactId ||
        Number(current.version) !== input.expectedVersion ||
        current.lease_owner !== input.leaseOwner
      ) {
        throw new Error(
          "Audio Master generation is not ready to finalize.",
        );
      }

      const artifact = await client.query<{ id: string }>(
        `
          UPDATE artifacts
          SET
            status = 'READY',
            ready_at = $6
          WHERE id = $1
            AND workspace_id = $2
            AND status = 'CREATING'
            AND object_key = $3
            AND size_bytes = $4
            AND sha256 = $5
          RETURNING id
        `,
        [
          input.artifactId,
          input.workspaceId,
          input.verifiedObjectKey,
          input.verifiedSizeBytes,
          input.verifiedSha256,
          input.readyAt,
        ],
      );

      if (artifact.rowCount !== 1) {
        throw new Error(
          "Verified object does not match the prepared Artifact.",
        );
      }

      const timing = await client.query(
        `
          UPDATE narrative_timings
          SET status = 'READY', ready_at = $3, updated_at = $3
          WHERE generation_id = $1
            AND workspace_id = $2
            AND artifact_id = $4
            AND status = 'CREATING'
        `,
        [
          input.generationId,
          input.workspaceId,
          input.readyAt,
          input.artifactId,
        ],
      );
      if (timing.rowCount !== 1) {
        throw new Error("Narrative Timing is not ready to finalize.");
      }
      const assessment = await client.query(
        `
          UPDATE audio_quality_assessments
          SET status = 'READY', ready_at = $3, updated_at = $3
          WHERE generation_id = $1
            AND workspace_id = $2
            AND artifact_id = $4
            AND status = 'CREATING'
            AND decision IN ('PASS', 'WARNING')
        `,
        [
          input.generationId,
          input.workspaceId,
          input.readyAt,
          input.artifactId,
        ],
      );
      if (assessment.rowCount !== 1) {
        throw new Error(
          "Audio Quality assessment is not ready to finalize.",
        );
      }

      const finalized = await client.query<GenerationRow>(
        `
          UPDATE audio_master_generations
          SET
            status = 'READY',
            lease_owner = NULL,
            lease_expires_at = NULL,
            ready_at = $6,
            updated_at = $6,
            version = version + 1
          WHERE id = $1
            AND workspace_id = $2
            AND artifact_id = $3
            AND version = $4
            AND lease_owner = $5
            AND status = 'CREATING'
          RETURNING *
        `,
        [
          input.generationId,
          input.workspaceId,
          input.artifactId,
          input.expectedVersion,
          input.leaseOwner,
          input.readyAt,
        ],
      );
      const row = finalized.rows[0];

      if (row === undefined) {
        throw new Error(
          "Audio Master generation finalization lost concurrency.",
        );
      }

      await client.query("COMMIT");
      const readyTiming = await loadTimingEvidence(
        client,
        input.generationId,
        input.workspaceId,
        "READY",
      );
      if (readyTiming === null) {
        throw new Error("Finalized Narrative Timing evidence is missing.");
      }
      const readyAssessment =
        await loadAssessmentEvidence(
          client,
          input.generationId,
          input.workspaceId,
          "READY",
        );
      if (readyAssessment === null) {
        throw new Error(
          "Finalized Audio Quality evidence is missing.",
        );
      }
      const generation = record(row);
      return Object.freeze({
        ...generation,
        generation,
        timing: readyTiming,
        assessment: readyAssessment,
      });
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async invalidate(
    input: InvalidateAudioMasterInput,
  ): Promise<AudioMasterGenerationRecord> {
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const currentResult = await client.query<GenerationRow>(
        `
          SELECT *
          FROM audio_master_generations
          WHERE id = $1
            AND workspace_id = $2
          FOR UPDATE
        `,
        [input.generationId, input.workspaceId],
      );
      const current = currentResult.rows[0];

      if (
        current?.status === "INVALID" &&
        current.invalid_code === input.invalidCode
      ) {
        await client.query("COMMIT");
        return record(current);
      }

      if (
        current === undefined ||
        current.status !== "CREATING" ||
        Number(current.version) !== input.expectedVersion ||
        current.lease_owner !== input.leaseOwner
      ) {
        throw new Error(
          "Audio Master generation is not invalidatable.",
        );
      }

      if (current.artifact_id !== null) {
        await client.query(
          `
            UPDATE narrative_timings
            SET
              status = 'INVALID',
              invalid_at = $3,
              invalid_code = $4,
              updated_at = $3
            WHERE generation_id = $1
              AND workspace_id = $2
              AND status = 'CREATING'
          `,
          [
            current.id,
            input.workspaceId,
            input.invalidAt,
            input.invalidCode,
          ],
        );
        await client.query(
          `
            UPDATE audio_quality_assessments
            SET
              status = 'INVALID',
              invalid_at = $3,
              invalid_code = $4,
              updated_at = $3
            WHERE generation_id = $1
              AND workspace_id = $2
              AND status = 'CREATING'
          `,
          [
            current.id,
            input.workspaceId,
            input.invalidAt,
            input.invalidCode,
          ],
        );
        const artifact = await client.query(
          `
            UPDATE artifacts
            SET
              status = 'INVALID',
              invalid_at = $3,
              invalid_code = $4
            WHERE id = $1
              AND workspace_id = $2
              AND status = 'CREATING'
          `,
          [
            current.artifact_id,
            input.workspaceId,
            input.invalidAt,
            input.invalidCode,
          ],
        );

        if (artifact.rowCount !== 1) {
          throw new Error(
            "Prepared Audio Master Artifact is not invalidatable.",
          );
        }
      }

      const invalidated = await client.query<GenerationRow>(
        `
          UPDATE audio_master_generations
          SET
            status = 'INVALID',
            lease_owner = NULL,
            lease_expires_at = NULL,
            invalid_at = $6,
            invalid_code = $7,
            updated_at = $6,
            version = version + 1
          WHERE id = $1
            AND workspace_id = $2
            AND version = $3
            AND lease_owner = $4
            AND status = $5
          RETURNING *
        `,
        [
          input.generationId,
          input.workspaceId,
          input.expectedVersion,
          input.leaseOwner,
          "CREATING",
          input.invalidAt,
          input.invalidCode,
        ],
      );
      const row = invalidated.rows[0];

      if (row === undefined) {
        throw new Error(
          "Audio Master generation invalidation lost concurrency.",
        );
      }

      await client.query("COMMIT");
      return record(row);
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async finalizeQualityFailure(
    input: FinalizeAudioQualityFailureInput,
  ): Promise<AudioQualityAssessmentEvidenceRecord> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const currentResult =
        await client.query<GenerationRow>(
          `
            SELECT *
            FROM audio_master_generations
            WHERE id = $1
              AND workspace_id = $2
            FOR UPDATE
          `,
          [input.generationId, input.workspaceId],
        );
      const current = currentResult.rows[0];
      if (
        current?.status === "INVALID" &&
        current.invalid_code === input.invalidCode
      ) {
        const ready = await loadAssessmentEvidence(
          client,
          input.generationId,
          input.workspaceId,
          "READY",
        );
        if (
          ready === null ||
          ready.assessmentId !== input.assessmentId ||
          ready.decision !== "FAIL"
        ) {
          throw new Error(
            "Terminal Audio Quality FAIL evidence diverges.",
          );
        }
        await client.query("COMMIT");
        return ready;
      }
      if (
        current === undefined ||
        current.status !== "CREATING" ||
        current.artifact_id === null ||
        Number(current.version) !== input.expectedVersion ||
        current.lease_owner !== input.leaseOwner
      ) {
        throw new Error(
          "Audio Master is not ready for quality failure finalization.",
        );
      }

      const assessment = await client.query(
        `
          UPDATE audio_quality_assessments
          SET status = 'READY', ready_at = $4, updated_at = $4
          WHERE id = $1
            AND generation_id = $2
            AND workspace_id = $3
            AND artifact_id = $5
            AND status = 'CREATING'
            AND decision = 'FAIL'
        `,
        [
          input.assessmentId,
          input.generationId,
          input.workspaceId,
          input.invalidAt,
          current.artifact_id,
        ],
      );
      if (assessment.rowCount !== 1) {
        throw new Error(
          "FAIL Audio Quality assessment is not finalizable.",
        );
      }
      const timing = await client.query(
        `
          UPDATE narrative_timings
          SET
            status = 'INVALID',
            invalid_at = $3,
            invalid_code = $4,
            updated_at = $3
          WHERE generation_id = $1
            AND workspace_id = $2
            AND artifact_id = $5
            AND status = 'CREATING'
        `,
        [
          input.generationId,
          input.workspaceId,
          input.invalidAt,
          input.invalidCode,
          current.artifact_id,
        ],
      );
      if (timing.rowCount !== 1) {
        throw new Error(
          "Narrative Timing is not invalidatable for Audio Quality FAIL.",
        );
      }
      const artifact = await client.query(
        `
          UPDATE artifacts
          SET
            status = 'INVALID',
            invalid_at = $3,
            invalid_code = $4
          WHERE id = $1
            AND workspace_id = $2
            AND status = 'CREATING'
        `,
        [
          current.artifact_id,
          input.workspaceId,
          input.invalidAt,
          input.invalidCode,
        ],
      );
      if (artifact.rowCount !== 1) {
        throw new Error(
          "Audio Quality FAIL Artifact is not invalidatable.",
        );
      }
      const generation = await client.query(
        `
          UPDATE audio_master_generations
          SET
            status = 'INVALID',
            lease_owner = NULL,
            lease_expires_at = NULL,
            invalid_at = $6,
            invalid_code = $7,
            updated_at = $6,
            version = version + 1
          WHERE id = $1
            AND workspace_id = $2
            AND artifact_id = $3
            AND version = $4
            AND lease_owner = $5
            AND status = 'CREATING'
        `,
        [
          input.generationId,
          input.workspaceId,
          current.artifact_id,
          input.expectedVersion,
          input.leaseOwner,
          input.invalidAt,
          input.invalidCode,
        ],
      );
      if (generation.rowCount !== 1) {
        throw new Error(
          "Audio Quality FAIL generation finalization lost concurrency.",
        );
      }
      const ready = await loadAssessmentEvidence(
        client,
        input.generationId,
        input.workspaceId,
        "READY",
      );
      if (ready === null) {
        throw new Error(
          "Finalized Audio Quality FAIL evidence is missing.",
        );
      }
      await client.query("COMMIT");
      return ready;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async reconcileReadyTiming(
    input: ReconcileReadyNarrativeTimingInput,
  ): Promise<NarrativeTimingEvidenceRecord> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const generation = await client.query<GenerationRow>(
        `
          SELECT *
          FROM audio_master_generations
          WHERE id = $1
            AND workspace_id = $2
            AND artifact_id = $3
            AND status = 'READY'
          FOR UPDATE
        `,
        [
          input.generationId,
          input.workspaceId,
          input.artifactId,
        ],
      );
      if (generation.rows[0] === undefined) {
        throw new Error(
          "Historical Audio Master is not READY for timing reconciliation.",
        );
      }

      const timing = await insertTiming(
        client,
        input,
        input.readyAt,
      );
      if (timing.status === "CREATING") {
        const finalized = await client.query(
          `
            UPDATE narrative_timings
            SET status = 'READY', ready_at = $3, updated_at = $3
            WHERE id = $1
              AND workspace_id = $2
              AND status = 'CREATING'
          `,
          [timing.timingId, input.workspaceId, input.readyAt],
        );
        if (finalized.rowCount !== 1) {
          throw new Error(
            "Historical Narrative Timing finalization lost concurrency.",
          );
        }
      }

      const ready = await loadTimingEvidence(
        client,
        input.generationId,
        input.workspaceId,
        "READY",
      );
      if (ready === null) {
        throw new Error(
          "Historical Narrative Timing evidence is missing.",
        );
      }
      await client.query("COMMIT");
      return ready;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
