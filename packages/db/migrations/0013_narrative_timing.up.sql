CREATE TABLE narrative_timings (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  generation_id uuid NOT NULL,
  artifact_id uuid NOT NULL,
  script_version_id uuid NOT NULL,
  schema_version text NOT NULL,
  mapper_version text NOT NULL,
  estimation_algorithm_version text NOT NULL,
  ssml_builder_version text NOT NULL,
  provenance text NOT NULL,
  audio_duration_ms bigint NOT NULL,
  unit_count integer NOT NULL,
  timing_hash text NOT NULL,
  status text NOT NULL,
  manifest_schema_version text NOT NULL,
  manifest_json jsonb NOT NULL,
  manifest_sha256 text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  ready_at timestamptz,
  invalid_at timestamptz,
  invalid_code text,

  CONSTRAINT narrative_timings_pkey PRIMARY KEY (id),
  CONSTRAINT narrative_timings_id_workspace_unique UNIQUE (id, workspace_id),
  CONSTRAINT narrative_timings_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT narrative_timings_generation_workspace_fk
    FOREIGN KEY (generation_id, workspace_id)
    REFERENCES audio_master_generations (id, workspace_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT narrative_timings_artifact_workspace_fk
    FOREIGN KEY (artifact_id, workspace_id)
    REFERENCES artifacts (id, workspace_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT narrative_timings_script_fk
    FOREIGN KEY (script_version_id) REFERENCES script_versions (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT narrative_timings_versions_not_blank CHECK (
    btrim(schema_version) <> ''
    AND btrim(mapper_version) <> ''
    AND btrim(estimation_algorithm_version) <> ''
    AND btrim(ssml_builder_version) <> ''
  ),
  CONSTRAINT narrative_timings_provenance_valid
    CHECK (provenance IN ('PROVIDER_MARKS', 'SEGMENT_ESTIMATE')),
  CONSTRAINT narrative_timings_duration_positive CHECK (audio_duration_ms >= 1),
  CONSTRAINT narrative_timings_unit_count_positive CHECK (unit_count >= 1),
  CONSTRAINT narrative_timings_hash_valid CHECK (timing_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT narrative_timings_status_valid
    CHECK (status IN ('CREATING', 'READY', 'INVALID')),
  CONSTRAINT narrative_timings_manifest_valid CHECK (
    btrim(manifest_schema_version) <> ''
    AND jsonb_typeof(manifest_json) = 'object'
    AND manifest_sha256 ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT narrative_timings_state_valid CHECK (
    (status = 'CREATING' AND ready_at IS NULL AND invalid_at IS NULL AND invalid_code IS NULL)
    OR
    (status = 'READY' AND ready_at IS NOT NULL AND invalid_at IS NULL AND invalid_code IS NULL)
    OR
    (status = 'INVALID' AND ready_at IS NULL AND invalid_at IS NOT NULL
      AND invalid_code IS NOT NULL
      AND invalid_code ~ '^[A-Z][A-Z0-9_]{0,127}$')
  ),
  CONSTRAINT narrative_timings_timestamps_valid CHECK (
    updated_at >= created_at
    AND (ready_at IS NULL OR ready_at >= created_at)
    AND (invalid_at IS NULL OR invalid_at >= created_at)
  ),
  CONSTRAINT narrative_timings_generation_unique UNIQUE (generation_id),
  CONSTRAINT narrative_timings_artifact_unique UNIQUE (artifact_id),
  CONSTRAINT narrative_timings_logical_unique
    UNIQUE (workspace_id, script_version_id, artifact_id, timing_hash)
);

CREATE INDEX narrative_timings_workspace_status_idx
  ON narrative_timings (workspace_id, status, created_at DESC);

CREATE FUNCTION enforce_narrative_timing_initial_state()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status <> 'CREATING' THEN
    RAISE EXCEPTION 'Narrative Timing must be inserted in CREATING state';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER narrative_timings_initial_state
BEFORE INSERT ON narrative_timings
FOR EACH ROW EXECUTE FUNCTION enforce_narrative_timing_initial_state();

CREATE TABLE narrative_timing_units (
  timing_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  script_version_id uuid NOT NULL,
  script_unit_id uuid NOT NULL,
  position integer NOT NULL,
  unit_type text NOT NULL,
  mark_name text NOT NULL,
  start_ms bigint NOT NULL,
  end_ms bigint NOT NULL,
  duration_ms bigint NOT NULL,
  provenance text NOT NULL,
  provider_time_ms bigint,

  CONSTRAINT narrative_timing_units_pkey PRIMARY KEY (timing_id, position),
  CONSTRAINT narrative_timing_units_timing_workspace_fk
    FOREIGN KEY (timing_id, workspace_id)
    REFERENCES narrative_timings (id, workspace_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT narrative_timing_units_script_fk
    FOREIGN KEY (script_version_id) REFERENCES script_versions (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT narrative_timing_units_script_unit_fk
    FOREIGN KEY (script_unit_id) REFERENCES script_units (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT narrative_timing_units_position_positive CHECK (position >= 1),
  CONSTRAINT narrative_timing_units_type_valid CHECK (
    unit_type IN ('HOOK', 'INTRO', 'FACT', 'EXPLANATION', 'TRANSITION', 'CTA', 'OUTRO')
  ),
  CONSTRAINT narrative_timing_units_mark_valid CHECK (
    mark_name ~ '^nt-v1-p[0-9]{6}-[0-9a-f]{16}$'
    AND length(mark_name) <= 64
  ),
  CONSTRAINT narrative_timing_units_bounds_valid CHECK (
    start_ms >= 0 AND end_ms > start_ms AND duration_ms = end_ms - start_ms
  ),
  CONSTRAINT narrative_timing_units_provenance_valid
    CHECK (provenance IN ('PROVIDER_MARKS', 'SEGMENT_ESTIMATE')),
  CONSTRAINT narrative_timing_units_provider_evidence_valid CHECK (
    (provenance = 'PROVIDER_MARKS' AND provider_time_ms IS NOT NULL AND provider_time_ms >= 0)
    OR
    (provenance = 'SEGMENT_ESTIMATE' AND provider_time_ms IS NULL)
  ),
  CONSTRAINT narrative_timing_units_script_unit_unique UNIQUE (timing_id, script_unit_id),
  CONSTRAINT narrative_timing_units_mark_unique UNIQUE (timing_id, mark_name)
);

CREATE INDEX narrative_timing_units_script_lookup_idx
  ON narrative_timing_units (script_version_id, position);

CREATE FUNCTION enforce_narrative_timing_relations()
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
      AND artifact.duration_ms = NEW.audio_duration_ms
    WHERE generation.id = NEW.generation_id
      AND generation.workspace_id = NEW.workspace_id
      AND generation.artifact_id = artifact.id
      AND generation.script_version_id = NEW.script_version_id
      AND generation.ssml_builder_version = NEW.ssml_builder_version
  ) THEN
    RAISE EXCEPTION 'Narrative Timing must match its Audio Master scope';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER narrative_timings_relations_consistent
BEFORE INSERT OR UPDATE OF
  workspace_id, generation_id, artifact_id, script_version_id,
  ssml_builder_version, audio_duration_ms
ON narrative_timings
FOR EACH ROW EXECUTE FUNCTION enforce_narrative_timing_relations();

CREATE FUNCTION enforce_narrative_timing_unit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM narrative_timings AS timing
    INNER JOIN script_units AS unit
      ON unit.id = NEW.script_unit_id
      AND unit.script_version_id = NEW.script_version_id
      AND unit.position = NEW.position
      AND unit.unit_type = NEW.unit_type
    WHERE timing.id = NEW.timing_id
      AND timing.workspace_id = NEW.workspace_id
      AND timing.script_version_id = NEW.script_version_id
      AND timing.status = 'CREATING'
      AND timing.provenance = NEW.provenance
      AND NEW.end_ms <= timing.audio_duration_ms
      AND (
        NEW.provider_time_ms IS NULL
        OR NEW.provider_time_ms < timing.audio_duration_ms
      )
  ) THEN
    RAISE EXCEPTION 'Narrative Timing unit must match its timing and ScriptUnit';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER narrative_timing_units_consistent
BEFORE INSERT OR UPDATE ON narrative_timing_units
FOR EACH ROW EXECUTE FUNCTION enforce_narrative_timing_unit();

CREATE FUNCTION protect_narrative_timing()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Narrative Timings cannot be deleted';
  END IF;
  IF OLD.status IN ('READY', 'INVALID') THEN
    RAISE EXCEPTION 'A terminal Narrative Timing cannot be modified';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.generation_id IS DISTINCT FROM OLD.generation_id
    OR NEW.artifact_id IS DISTINCT FROM OLD.artifact_id
    OR NEW.script_version_id IS DISTINCT FROM OLD.script_version_id
    OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
    OR NEW.mapper_version IS DISTINCT FROM OLD.mapper_version
    OR NEW.estimation_algorithm_version IS DISTINCT FROM OLD.estimation_algorithm_version
    OR NEW.ssml_builder_version IS DISTINCT FROM OLD.ssml_builder_version
    OR NEW.provenance IS DISTINCT FROM OLD.provenance
    OR NEW.audio_duration_ms IS DISTINCT FROM OLD.audio_duration_ms
    OR NEW.unit_count IS DISTINCT FROM OLD.unit_count
    OR NEW.timing_hash IS DISTINCT FROM OLD.timing_hash
    OR NEW.manifest_schema_version IS DISTINCT FROM OLD.manifest_schema_version
    OR NEW.manifest_json IS DISTINCT FROM OLD.manifest_json
    OR NEW.manifest_sha256 IS DISTINCT FROM OLD.manifest_sha256
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Narrative Timing identity and content are immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
    AND NOT (OLD.status = 'CREATING' AND NEW.status IN ('READY', 'INVALID'))
  THEN
    RAISE EXCEPTION 'Invalid Narrative Timing transition: % -> %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER narrative_timings_protected
BEFORE UPDATE OR DELETE ON narrative_timings
FOR EACH ROW EXECUTE FUNCTION protect_narrative_timing();

CREATE FUNCTION protect_narrative_timing_unit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Narrative Timing units are immutable';
END;
$$;

CREATE TRIGGER narrative_timing_units_immutable
BEFORE UPDATE OR DELETE ON narrative_timing_units
FOR EACH ROW EXECUTE FUNCTION protect_narrative_timing_unit();

CREATE FUNCTION validate_narrative_timing_ready()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  aggregate_count integer;
  script_unit_count integer;
  minimum_position integer;
  maximum_position integer;
  first_start bigint;
  last_end bigint;
  gap_count integer;
BEGIN
  IF NEW.status = 'READY' AND OLD.status = 'CREATING' THEN
    SELECT count(*)::integer
    INTO script_unit_count
    FROM script_units
    WHERE script_version_id = NEW.script_version_id;

    SELECT
      count(*)::integer, min(position), max(position),
      min(start_ms) FILTER (WHERE position = 1),
      max(end_ms) FILTER (WHERE position = NEW.unit_count),
      count(*) FILTER (
        WHERE position > 1
          AND start_ms <> (
            SELECT prior.end_ms
            FROM narrative_timing_units AS prior
            WHERE prior.timing_id = NEW.id
              AND prior.position = narrative_timing_units.position - 1
          )
      )::integer
    INTO aggregate_count, minimum_position, maximum_position,
      first_start, last_end, gap_count
    FROM narrative_timing_units
    WHERE timing_id = NEW.id;

    IF script_unit_count <> NEW.unit_count
      OR aggregate_count <> NEW.unit_count
      OR minimum_position <> 1
      OR maximum_position <> NEW.unit_count
      OR first_start <> 0
      OR last_end <> NEW.audio_duration_ms
      OR gap_count <> 0
    THEN
      RAISE EXCEPTION 'READY Narrative Timing must cover Audio Master exactly';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER narrative_timings_ready_coverage
BEFORE UPDATE OF status ON narrative_timings
FOR EACH ROW EXECUTE FUNCTION validate_narrative_timing_ready();
