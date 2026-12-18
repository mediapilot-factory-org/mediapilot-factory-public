CREATE FUNCTION audio_quality_measurements_valid(value jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN jsonb_typeof(value) <> 'object' THEN false
    ELSE
      value ?& ARRAY[
        'durationMs', 'sampleFrames', 'samplePeakDbfs', 'truePeakDbtp',
        'integratedLoudnessLufs', 'loudnessRangeLu',
        'silenceThresholdDbfs', 'silenceWindowMs', 'leadingSilenceMs',
        'trailingSilenceMs', 'internalSilences', 'totalSilenceMs',
        'silenceRatio', 'fullScaleSampleCount', 'clippedSampleCount',
        'entirelySilent'
      ]
      AND (SELECT count(*) FROM jsonb_object_keys(value)) = 16
      AND jsonb_typeof(value -> 'durationMs') = 'number'
      AND (value ->> 'durationMs')::numeric BETWEEN 1 AND 9007199254740991
      AND (value ->> 'durationMs')::numeric =
        trunc((value ->> 'durationMs')::numeric)
      AND jsonb_typeof(value -> 'sampleFrames') = 'number'
      AND (value ->> 'sampleFrames')::numeric BETWEEN 1 AND 9007199254740991
      AND (value ->> 'sampleFrames')::numeric =
        trunc((value ->> 'sampleFrames')::numeric)
      AND jsonb_typeof(value -> 'silenceThresholdDbfs') = 'number'
      AND (value ->> 'silenceThresholdDbfs')::numeric BETWEEN -120 AND 0
      AND jsonb_typeof(value -> 'silenceWindowMs') = 'number'
      AND (value ->> 'silenceWindowMs')::numeric BETWEEN 1 AND 9007199254740991
      AND (value ->> 'silenceWindowMs')::numeric =
        trunc((value ->> 'silenceWindowMs')::numeric)
      AND jsonb_typeof(value -> 'leadingSilenceMs') = 'number'
      AND jsonb_typeof(value -> 'trailingSilenceMs') = 'number'
      AND jsonb_typeof(value -> 'totalSilenceMs') = 'number'
      AND (value ->> 'leadingSilenceMs')::numeric BETWEEN 0
        AND (value ->> 'durationMs')::numeric
      AND (value ->> 'trailingSilenceMs')::numeric BETWEEN 0
        AND (value ->> 'durationMs')::numeric
      AND (value ->> 'totalSilenceMs')::numeric BETWEEN 0
        AND (value ->> 'durationMs')::numeric
      AND (value ->> 'leadingSilenceMs')::numeric =
        trunc((value ->> 'leadingSilenceMs')::numeric)
      AND (value ->> 'trailingSilenceMs')::numeric =
        trunc((value ->> 'trailingSilenceMs')::numeric)
      AND (value ->> 'totalSilenceMs')::numeric =
        trunc((value ->> 'totalSilenceMs')::numeric)
      AND (value ->> 'totalSilenceMs')::numeric >=
        (value ->> 'leadingSilenceMs')::numeric
      AND (value ->> 'totalSilenceMs')::numeric >=
        (value ->> 'trailingSilenceMs')::numeric
      AND jsonb_typeof(value -> 'silenceRatio') = 'number'
      AND (value ->> 'silenceRatio')::numeric BETWEEN 0 AND 1
      AND abs(
        (value ->> 'silenceRatio')::numeric -
        (value ->> 'totalSilenceMs')::numeric /
          (value ->> 'durationMs')::numeric
      ) <= 0.000000000001
      AND jsonb_typeof(value -> 'fullScaleSampleCount') = 'number'
      AND jsonb_typeof(value -> 'clippedSampleCount') = 'number'
      AND (value ->> 'fullScaleSampleCount')::numeric BETWEEN 0
        AND 9007199254740991
      AND (value ->> 'clippedSampleCount')::numeric BETWEEN 0
        AND (value ->> 'fullScaleSampleCount')::numeric
      AND (value ->> 'fullScaleSampleCount')::numeric =
        trunc((value ->> 'fullScaleSampleCount')::numeric)
      AND (value ->> 'clippedSampleCount')::numeric =
        trunc((value ->> 'clippedSampleCount')::numeric)
      AND jsonb_typeof(value -> 'entirelySilent') = 'boolean'
      AND jsonb_typeof(value -> 'internalSilences') = 'array'
      AND jsonb_array_length(value -> 'internalSilences') <= 16
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(value -> 'internalSilences') AS item
        WHERE jsonb_typeof(item) <> 'object'
          OR NOT item ?& ARRAY['startMs', 'endMs', 'durationMs']
          OR (SELECT count(*) FROM jsonb_object_keys(item)) <> 3
          OR jsonb_typeof(item -> 'startMs') <> 'number'
          OR jsonb_typeof(item -> 'endMs') <> 'number'
          OR jsonb_typeof(item -> 'durationMs') <> 'number'
          OR (item ->> 'startMs')::numeric < 0
          OR (item ->> 'endMs')::numeric <=
            (item ->> 'startMs')::numeric
          OR (item ->> 'endMs')::numeric >
            (value ->> 'durationMs')::numeric
          OR (item ->> 'durationMs')::numeric <>
            (item ->> 'endMs')::numeric -
            (item ->> 'startMs')::numeric
          OR (item ->> 'startMs')::numeric <>
            trunc((item ->> 'startMs')::numeric)
          OR (item ->> 'endMs')::numeric <>
            trunc((item ->> 'endMs')::numeric)
          OR (item ->> 'durationMs')::numeric <>
            trunc((item ->> 'durationMs')::numeric)
      )
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(value -> 'internalSilences')
          WITH ORDINALITY AS current_item(item, position)
        INNER JOIN jsonb_array_elements(value -> 'internalSilences')
          WITH ORDINALITY AS previous_item(item, position)
          ON previous_item.position + 1 = current_item.position
        WHERE (current_item.item ->> 'startMs')::numeric <
          (previous_item.item ->> 'endMs')::numeric
      )
      AND (
        (value ->> 'entirelySilent')::boolean = false
        OR (
          (value ->> 'totalSilenceMs')::numeric =
            (value ->> 'durationMs')::numeric
          AND (value ->> 'leadingSilenceMs')::numeric =
            (value ->> 'durationMs')::numeric
          AND (value ->> 'trailingSilenceMs')::numeric =
            (value ->> 'durationMs')::numeric
          AND (value ->> 'fullScaleSampleCount')::numeric = 0
          AND (value ->> 'clippedSampleCount')::numeric = 0
          AND jsonb_array_length(value -> 'internalSilences') = 0
        )
      )
      AND (
        (value ->> 'entirelySilent')::boolean = true
        OR (
          jsonb_typeof(value -> 'samplePeakDbfs') = 'number'
          AND (value ->> 'samplePeakDbfs')::numeric BETWEEN -120 AND 1
          AND jsonb_typeof(value -> 'truePeakDbtp') = 'number'
          AND (value ->> 'truePeakDbtp')::numeric BETWEEN -120 AND 12
          AND jsonb_typeof(value -> 'integratedLoudnessLufs') = 'number'
          AND (value ->> 'integratedLoudnessLufs')::numeric BETWEEN -120 AND 12
          AND jsonb_typeof(value -> 'loudnessRangeLu') = 'number'
          AND (value ->> 'loudnessRangeLu')::numeric BETWEEN 0 AND 100
        )
      )
      AND (
        (value ->> 'entirelySilent')::boolean = false
        OR (
          value -> 'samplePeakDbfs' = 'null'::jsonb
          AND value -> 'truePeakDbtp' = 'null'::jsonb
          AND value -> 'integratedLoudnessLufs' = 'null'::jsonb
          AND value -> 'loudnessRangeLu' = 'null'::jsonb
        )
      )
  END;
$$;

CREATE TABLE audio_quality_assessments (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  generation_id uuid NOT NULL,
  artifact_id uuid NOT NULL,
  schema_version text NOT NULL,
  policy_id text NOT NULL,
  policy_version text NOT NULL,
  policy_hash text NOT NULL,
  assessment_hash text NOT NULL,
  decision text NOT NULL,
  requires_review boolean NOT NULL,
  input_measurements jsonb NOT NULL,
  output_measurements jsonb NOT NULL,
  script_estimated_duration_ms bigint,
  normalization_applied boolean NOT NULL,
  rule_count integer NOT NULL,
  status text NOT NULL,
  manifest_schema_version text NOT NULL,
  manifest_json jsonb NOT NULL,
  manifest_sha256 text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  ready_at timestamptz,
  invalid_at timestamptz,
  invalid_code text,

  CONSTRAINT audio_quality_assessments_pkey PRIMARY KEY (id),
  CONSTRAINT audio_quality_assessments_id_workspace_unique
    UNIQUE (id, workspace_id),
  CONSTRAINT audio_quality_assessments_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT audio_quality_assessments_generation_workspace_fk
    FOREIGN KEY (generation_id, workspace_id)
    REFERENCES audio_master_generations (id, workspace_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT audio_quality_assessments_artifact_workspace_fk
    FOREIGN KEY (artifact_id, workspace_id)
    REFERENCES artifacts (id, workspace_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT audio_quality_assessments_identity_valid CHECK (
    btrim(schema_version) <> ''
    AND btrim(policy_id) <> ''
    AND btrim(policy_version) <> ''
    AND policy_hash ~ '^[0-9a-f]{64}$'
    AND assessment_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT audio_quality_assessments_decision_valid
    CHECK (decision IN ('PASS', 'WARNING', 'FAIL')),
  CONSTRAINT audio_quality_assessments_review_valid CHECK (
    requires_review = (decision = 'WARNING')
  ),
  CONSTRAINT audio_quality_assessments_measurements_valid CHECK (
    audio_quality_measurements_valid(input_measurements)
    AND audio_quality_measurements_valid(output_measurements)
  ),
  CONSTRAINT audio_quality_assessments_script_duration_valid
    CHECK (script_estimated_duration_ms IS NULL OR script_estimated_duration_ms >= 1),
  CONSTRAINT audio_quality_assessments_rule_count_valid
    CHECK (rule_count BETWEEN 1 AND 32),
  CONSTRAINT audio_quality_assessments_status_valid
    CHECK (status IN ('CREATING', 'READY', 'INVALID')),
  CONSTRAINT audio_quality_assessments_manifest_valid CHECK (coalesce(
    manifest_schema_version = 'audio-quality-manifest.v1'
    AND jsonb_typeof(manifest_json) = 'object'
    AND manifest_sha256 ~ '^[0-9a-f]{64}$'
    AND manifest_json ->> 'schemaVersion' = manifest_schema_version
    AND manifest_json ->> 'assessmentId' = id::text
    AND manifest_json ->> 'assessmentSchemaVersion' = schema_version
    AND manifest_json ->> 'assessmentHash' = assessment_hash
    AND manifest_json ->> 'workspaceId' = workspace_id::text
    AND manifest_json ->> 'generationId' = generation_id::text
    AND manifest_json ->> 'artifactId' = artifact_id::text
    AND manifest_json ->> 'policyId' = policy_id
    AND manifest_json ->> 'policyVersion' = policy_version
    AND manifest_json ->> 'policyHash' = policy_hash
    AND manifest_json -> 'inputMeasurements' = input_measurements
    AND manifest_json -> 'outputMeasurements' = output_measurements
    AND (manifest_json ->> 'scriptEstimatedDurationMs')::bigint
      IS NOT DISTINCT FROM script_estimated_duration_ms
    AND manifest_json -> 'normalizationApplied' =
      to_jsonb(normalization_applied)
    AND manifest_json ->> 'decision' = decision
    AND manifest_json -> 'requiresReview' = to_jsonb(requires_review)
    AND jsonb_array_length(manifest_json -> 'ruleResults') = rule_count,
    false
  )),
  CONSTRAINT audio_quality_assessments_state_valid CHECK (
    (status = 'CREATING' AND ready_at IS NULL AND invalid_at IS NULL AND invalid_code IS NULL)
    OR
    (status = 'READY' AND ready_at IS NOT NULL AND invalid_at IS NULL AND invalid_code IS NULL)
    OR
    (status = 'INVALID' AND ready_at IS NULL AND invalid_at IS NOT NULL
      AND invalid_code IS NOT NULL
      AND invalid_code ~ '^[A-Z][A-Z0-9_]{0,127}$')
  ),
  CONSTRAINT audio_quality_assessments_timestamps_valid CHECK (
    updated_at >= created_at
    AND (ready_at IS NULL OR ready_at >= created_at)
    AND (invalid_at IS NULL OR invalid_at >= created_at)
  ),
  CONSTRAINT audio_quality_assessments_generation_unique UNIQUE (generation_id),
  CONSTRAINT audio_quality_assessments_artifact_unique UNIQUE (artifact_id),
  CONSTRAINT audio_quality_assessments_logical_unique
    UNIQUE (workspace_id, artifact_id, policy_hash)
);

CREATE INDEX audio_quality_assessments_workspace_status_idx
  ON audio_quality_assessments (workspace_id, status, created_at DESC);

CREATE FUNCTION enforce_audio_quality_assessment_initial_state()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status <> 'CREATING' THEN
    RAISE EXCEPTION 'Audio Quality assessment must be inserted in CREATING state';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER audio_quality_assessments_initial_state
BEFORE INSERT ON audio_quality_assessments
FOR EACH ROW EXECUTE FUNCTION enforce_audio_quality_assessment_initial_state();

CREATE FUNCTION enforce_audio_quality_assessment_relations()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM audio_master_generations AS generation
    INNER JOIN artifacts AS artifact
      ON artifact.id = NEW.artifact_id
      AND artifact.workspace_id = generation.workspace_id
      AND artifact.artifact_type = 'AUDIO'
      AND artifact.duration_ms =
        (NEW.output_measurements ->> 'durationMs')::bigint
      AND artifact.duration_ms =
        (NEW.manifest_json ->> 'audioDurationMs')::bigint
      AND artifact.size_bytes =
        (NEW.manifest_json ->> 'audioSizeBytes')::bigint
      AND artifact.sha256 = NEW.manifest_json ->> 'audioSha256'
    WHERE generation.id = NEW.generation_id
      AND generation.workspace_id = NEW.workspace_id
      AND generation.artifact_id = artifact.id
  ) THEN
    RAISE EXCEPTION 'Audio Quality assessment must match its Audio Master scope';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER audio_quality_assessments_relations_consistent
BEFORE INSERT OR UPDATE OF
  workspace_id, generation_id, artifact_id, output_measurements
ON audio_quality_assessments
FOR EACH ROW EXECUTE FUNCTION enforce_audio_quality_assessment_relations();

CREATE TABLE audio_quality_silences (
  assessment_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  phase text NOT NULL,
  position integer NOT NULL,
  start_ms bigint NOT NULL,
  end_ms bigint NOT NULL,
  duration_ms bigint NOT NULL,

  CONSTRAINT audio_quality_silences_pkey
    PRIMARY KEY (assessment_id, phase, position),
  CONSTRAINT audio_quality_silences_assessment_workspace_fk
    FOREIGN KEY (assessment_id, workspace_id)
    REFERENCES audio_quality_assessments (id, workspace_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT audio_quality_silences_phase_valid
    CHECK (phase IN ('INPUT', 'OUTPUT')),
  CONSTRAINT audio_quality_silences_position_valid
    CHECK (position BETWEEN 1 AND 16),
  CONSTRAINT audio_quality_silences_bounds_valid CHECK (
    start_ms >= 0 AND end_ms > start_ms AND duration_ms = end_ms - start_ms
  )
);

CREATE TABLE audio_quality_rule_results (
  assessment_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  position integer NOT NULL,
  rule_key text NOT NULL,
  rule_version text NOT NULL,
  phase text NOT NULL,
  impact text NOT NULL,
  decision text NOT NULL,
  explanation_code text NOT NULL,
  measured jsonb NOT NULL,
  threshold jsonb NOT NULL,

  CONSTRAINT audio_quality_rule_results_pkey
    PRIMARY KEY (assessment_id, position),
  CONSTRAINT audio_quality_rule_results_assessment_workspace_fk
    FOREIGN KEY (assessment_id, workspace_id)
    REFERENCES audio_quality_assessments (id, workspace_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT audio_quality_rule_results_position_valid
    CHECK (position BETWEEN 1 AND 32),
  CONSTRAINT audio_quality_rule_results_key_valid CHECK (
    btrim(rule_key) <> '' AND btrim(rule_version) <> ''
    AND explanation_code ~ '^[A-Z][A-Z0-9_]{0,127}$'
  ),
  CONSTRAINT audio_quality_rule_results_phase_valid
    CHECK (phase IN ('INPUT', 'OUTPUT')),
  CONSTRAINT audio_quality_rule_results_impact_valid
    CHECK (impact IN ('EVIDENCE', 'REVIEW', 'BLOCKING')),
  CONSTRAINT audio_quality_rule_results_decision_valid
    CHECK (decision IN ('PASS', 'WARNING', 'FAIL')),
  CONSTRAINT audio_quality_rule_results_json_valid CHECK (
    jsonb_typeof(measured) = 'object'
    AND jsonb_typeof(threshold) = 'object'
  ),
  CONSTRAINT audio_quality_rule_results_key_unique
    UNIQUE (assessment_id, rule_key, phase)
);

CREATE FUNCTION enforce_audio_quality_silence()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_status text;
  phase_duration bigint;
BEGIN
  SELECT
    status,
    CASE NEW.phase
      WHEN 'INPUT' THEN (input_measurements ->> 'durationMs')::bigint
      ELSE (output_measurements ->> 'durationMs')::bigint
    END
  INTO parent_status, phase_duration
  FROM audio_quality_assessments
  WHERE id = NEW.assessment_id
    AND workspace_id = NEW.workspace_id;

  IF parent_status <> 'CREATING' THEN
    RAISE EXCEPTION 'Audio Quality silence evidence requires a CREATING assessment';
  END IF;
  IF NEW.end_ms > phase_duration THEN
    RAISE EXCEPTION 'Audio Quality silence exceeds measured duration';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER audio_quality_silences_consistent
BEFORE INSERT OR UPDATE ON audio_quality_silences
FOR EACH ROW EXECUTE FUNCTION enforce_audio_quality_silence();

CREATE FUNCTION enforce_audio_quality_rule_result()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM audio_quality_assessments
    WHERE id = NEW.assessment_id
      AND workspace_id = NEW.workspace_id
      AND status = 'CREATING'
  ) THEN
    RAISE EXCEPTION 'Audio Quality rule evidence requires a CREATING assessment';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER audio_quality_rule_results_consistent
BEFORE INSERT OR UPDATE ON audio_quality_rule_results
FOR EACH ROW EXECUTE FUNCTION enforce_audio_quality_rule_result();

CREATE FUNCTION protect_audio_quality_child()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Audio Quality child evidence is immutable';
END;
$$;

CREATE TRIGGER audio_quality_silences_immutable
BEFORE UPDATE OR DELETE ON audio_quality_silences
FOR EACH ROW EXECUTE FUNCTION protect_audio_quality_child();

CREATE TRIGGER audio_quality_rule_results_immutable
BEFORE UPDATE OR DELETE ON audio_quality_rule_results
FOR EACH ROW EXECUTE FUNCTION protect_audio_quality_child();

CREATE FUNCTION protect_audio_quality_assessment()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Audio Quality assessments cannot be deleted';
  END IF;
  IF OLD.status IN ('READY', 'INVALID') THEN
    RAISE EXCEPTION 'A terminal Audio Quality assessment cannot be modified';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.generation_id IS DISTINCT FROM OLD.generation_id
    OR NEW.artifact_id IS DISTINCT FROM OLD.artifact_id
    OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
    OR NEW.policy_id IS DISTINCT FROM OLD.policy_id
    OR NEW.policy_version IS DISTINCT FROM OLD.policy_version
    OR NEW.policy_hash IS DISTINCT FROM OLD.policy_hash
    OR NEW.assessment_hash IS DISTINCT FROM OLD.assessment_hash
    OR NEW.decision IS DISTINCT FROM OLD.decision
    OR NEW.requires_review IS DISTINCT FROM OLD.requires_review
    OR NEW.input_measurements IS DISTINCT FROM OLD.input_measurements
    OR NEW.output_measurements IS DISTINCT FROM OLD.output_measurements
    OR NEW.script_estimated_duration_ms IS DISTINCT FROM OLD.script_estimated_duration_ms
    OR NEW.normalization_applied IS DISTINCT FROM OLD.normalization_applied
    OR NEW.rule_count IS DISTINCT FROM OLD.rule_count
    OR NEW.manifest_schema_version IS DISTINCT FROM OLD.manifest_schema_version
    OR NEW.manifest_json IS DISTINCT FROM OLD.manifest_json
    OR NEW.manifest_sha256 IS DISTINCT FROM OLD.manifest_sha256
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Audio Quality assessment identity and content are immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
    AND NOT (OLD.status = 'CREATING' AND NEW.status IN ('READY', 'INVALID'))
  THEN
    RAISE EXCEPTION 'Invalid Audio Quality assessment transition: % -> %',
      OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER audio_quality_assessments_protected
BEFORE UPDATE OR DELETE ON audio_quality_assessments
FOR EACH ROW EXECUTE FUNCTION protect_audio_quality_assessment();

CREATE FUNCTION validate_audio_quality_assessment_ready()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  persisted_rules integer;
  minimum_rule_position integer;
  maximum_rule_position integer;
  persisted_rule_json jsonb;
  derived_decision text;
  input_silences integer;
  output_silences integer;
  minimum_input_position integer;
  maximum_input_position integer;
  minimum_output_position integer;
  maximum_output_position integer;
  persisted_input_silences jsonb;
  persisted_output_silences jsonb;
BEGIN
  IF NEW.status = 'READY' AND OLD.status = 'CREATING' THEN
    SELECT
      count(*)::integer,
      min(position),
      max(position),
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'ruleKey', rule_key,
            'ruleVersion', rule_version,
            'phase', phase,
            'impact', impact,
            'decision', decision,
            'explanationCode', explanation_code,
            'measured', measured,
            'threshold', threshold
          )
          ORDER BY position
        ),
        '[]'::jsonb
      ),
      CASE
        WHEN bool_or(impact = 'BLOCKING' AND decision = 'FAIL')
          THEN 'FAIL'
        WHEN bool_or(impact <> 'EVIDENCE' AND decision = 'WARNING')
          THEN 'WARNING'
        ELSE 'PASS'
      END
    INTO
      persisted_rules,
      minimum_rule_position,
      maximum_rule_position,
      persisted_rule_json,
      derived_decision
    FROM audio_quality_rule_results
    WHERE assessment_id = NEW.id
      AND workspace_id = NEW.workspace_id;

    SELECT
      count(*) FILTER (WHERE phase = 'INPUT')::integer,
      count(*) FILTER (WHERE phase = 'OUTPUT')::integer,
      min(position) FILTER (WHERE phase = 'INPUT'),
      max(position) FILTER (WHERE phase = 'INPUT'),
      min(position) FILTER (WHERE phase = 'OUTPUT'),
      max(position) FILTER (WHERE phase = 'OUTPUT'),
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'startMs', start_ms,
            'endMs', end_ms,
            'durationMs', duration_ms
          )
          ORDER BY position
        ) FILTER (WHERE phase = 'INPUT'),
        '[]'::jsonb
      ),
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'startMs', start_ms,
            'endMs', end_ms,
            'durationMs', duration_ms
          )
          ORDER BY position
        ) FILTER (WHERE phase = 'OUTPUT'),
        '[]'::jsonb
      )
    INTO
      input_silences,
      output_silences,
      minimum_input_position,
      maximum_input_position,
      minimum_output_position,
      maximum_output_position,
      persisted_input_silences,
      persisted_output_silences
    FROM audio_quality_silences
    WHERE assessment_id = NEW.id
      AND workspace_id = NEW.workspace_id;

    IF persisted_rules <> NEW.rule_count
      OR minimum_rule_position <> 1
      OR maximum_rule_position <> persisted_rules
      OR persisted_rule_json <> NEW.manifest_json -> 'ruleResults'
      OR derived_decision <> NEW.decision
      OR input_silences <>
        jsonb_array_length(NEW.input_measurements -> 'internalSilences')
      OR output_silences <>
        jsonb_array_length(NEW.output_measurements -> 'internalSilences')
      OR (
        input_silences > 0
        AND (
          minimum_input_position <> 1
          OR maximum_input_position <> input_silences
        )
      )
      OR (
        output_silences > 0
        AND (
          minimum_output_position <> 1
          OR maximum_output_position <> output_silences
        )
      )
      OR persisted_input_silences <>
        NEW.input_measurements -> 'internalSilences'
      OR persisted_output_silences <>
        NEW.output_measurements -> 'internalSilences'
    THEN
      RAISE EXCEPTION 'READY Audio Quality assessment has divergent child evidence';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER audio_quality_assessments_ready_complete
BEFORE UPDATE OF status ON audio_quality_assessments
FOR EACH ROW EXECUTE FUNCTION validate_audio_quality_assessment_ready();
