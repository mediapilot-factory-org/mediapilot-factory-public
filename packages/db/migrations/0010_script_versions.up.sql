CREATE TABLE script_versions (
  id uuid NOT NULL,
  story_id uuid NOT NULL,
  version_number integer NOT NULL,
  format_key text NOT NULL,
  prompt_version_id uuid NOT NULL,
  provider_run_id uuid,
  language text NOT NULL,
  story_version integer NOT NULL,
  facts_version integer NOT NULL,
  output_schema_id text NOT NULL,
  input_hash text NOT NULL,
  output_hash text NOT NULL,
  structured_output jsonb NOT NULL,
  title_candidate text NOT NULL,
  script_text text NOT NULL,
  word_count integer NOT NULL,
  estimated_duration_ms integer NOT NULL,
  fact_map jsonb NOT NULL,
  status text NOT NULL,
  approved_by uuid,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT script_versions_pkey PRIMARY KEY (id),
  CONSTRAINT script_versions_story_fk
    FOREIGN KEY (story_id) REFERENCES stories (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT script_versions_prompt_fk
    FOREIGN KEY (prompt_version_id) REFERENCES prompt_versions (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT script_versions_approved_by_fk
    FOREIGN KEY (approved_by) REFERENCES users (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT script_versions_number_positive CHECK (version_number >= 1),
  CONSTRAINT script_versions_format_not_blank CHECK (btrim(format_key) <> ''),
  CONSTRAINT script_versions_provider_reserved CHECK (provider_run_id IS NULL),
  CONSTRAINT script_versions_language_valid
    CHECK (language ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  CONSTRAINT script_versions_story_version_positive CHECK (story_version >= 1),
  CONSTRAINT script_versions_facts_version_positive CHECK (facts_version >= 1),
  CONSTRAINT script_versions_schema_v1
    CHECK (output_schema_id = 'mediapilot://prompts/script/output/v1'),
  CONSTRAINT script_versions_input_hash_valid CHECK (input_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT script_versions_output_hash_valid CHECK (output_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT script_versions_output_object CHECK (jsonb_typeof(structured_output) = 'object'),
  CONSTRAINT script_versions_title_not_blank CHECK (btrim(title_candidate) <> ''),
  CONSTRAINT script_versions_text_not_blank CHECK (btrim(script_text) <> ''),
  CONSTRAINT script_versions_word_count_positive CHECK (word_count >= 1),
  CONSTRAINT script_versions_duration_positive CHECK (estimated_duration_ms >= 1),
  CONSTRAINT script_versions_fact_map_object CHECK (jsonb_typeof(fact_map) = 'object'),
  CONSTRAINT script_versions_status_valid
    CHECK (status IN ('DRAFT', 'REVIEW', 'APPROVED', 'REJECTED', 'SUPERSEDED')),
  CONSTRAINT script_versions_approval_valid CHECK (
    (status IN ('APPROVED', 'SUPERSEDED') AND approved_by IS NOT NULL AND approved_at IS NOT NULL)
    OR
    (status NOT IN ('APPROVED', 'SUPERSEDED') AND approved_by IS NULL AND approved_at IS NULL)
  ),
  CONSTRAINT script_versions_story_number_unique UNIQUE (story_id, version_number),
  CONSTRAINT script_versions_idempotency_unique
    UNIQUE (story_id, prompt_version_id, input_hash, format_key)
);

CREATE UNIQUE INDEX script_versions_one_approved_per_format
  ON script_versions (story_id, format_key)
  WHERE status = 'APPROVED';

CREATE INDEX script_versions_story_status_created_idx
  ON script_versions (story_id, status, created_at DESC);

CREATE TABLE script_units (
  id uuid NOT NULL,
  script_version_id uuid NOT NULL,
  position integer NOT NULL,
  unit_type text NOT NULL,
  text text NOT NULL,
  visual_intent text NOT NULL,
  fact_ids jsonb NOT NULL,
  estimated_duration_ms integer NOT NULL,

  CONSTRAINT script_units_pkey PRIMARY KEY (id),
  CONSTRAINT script_units_version_fk
    FOREIGN KEY (script_version_id) REFERENCES script_versions (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT script_units_position_positive CHECK (position >= 1),
  CONSTRAINT script_units_type_valid CHECK (
    unit_type IN ('HOOK', 'INTRO', 'FACT', 'EXPLANATION', 'TRANSITION', 'CTA', 'OUTRO')
  ),
  CONSTRAINT script_units_text_not_blank CHECK (btrim(text) <> ''),
  CONSTRAINT script_units_visual_not_blank CHECK (btrim(visual_intent) <> ''),
  CONSTRAINT script_units_fact_ids_array CHECK (jsonb_typeof(fact_ids) = 'array'),
  CONSTRAINT script_units_duration_positive CHECK (estimated_duration_ms >= 1),
  CONSTRAINT script_units_version_position_unique UNIQUE (script_version_id, position)
);

CREATE FUNCTION protect_script_version_content()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Script versions cannot be deleted';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.story_id IS DISTINCT FROM OLD.story_id
    OR NEW.version_number IS DISTINCT FROM OLD.version_number
    OR NEW.format_key IS DISTINCT FROM OLD.format_key
    OR NEW.prompt_version_id IS DISTINCT FROM OLD.prompt_version_id
    OR NEW.provider_run_id IS DISTINCT FROM OLD.provider_run_id
    OR NEW.language IS DISTINCT FROM OLD.language
    OR NEW.story_version IS DISTINCT FROM OLD.story_version
    OR NEW.facts_version IS DISTINCT FROM OLD.facts_version
    OR NEW.output_schema_id IS DISTINCT FROM OLD.output_schema_id
    OR NEW.input_hash IS DISTINCT FROM OLD.input_hash
    OR NEW.output_hash IS DISTINCT FROM OLD.output_hash
    OR NEW.structured_output IS DISTINCT FROM OLD.structured_output
    OR NEW.title_candidate IS DISTINCT FROM OLD.title_candidate
    OR NEW.script_text IS DISTINCT FROM OLD.script_text
    OR NEW.word_count IS DISTINCT FROM OLD.word_count
    OR NEW.estimated_duration_ms IS DISTINCT FROM OLD.estimated_duration_ms
    OR NEW.fact_map IS DISTINCT FROM OLD.fact_map
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Script version content is immutable';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER script_versions_content_immutable
BEFORE UPDATE OR DELETE ON script_versions
FOR EACH ROW EXECUTE FUNCTION protect_script_version_content();

CREATE FUNCTION protect_script_unit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Script units are immutable';
END;
$$;

CREATE TRIGGER script_units_immutable
BEFORE UPDATE OR DELETE ON script_units
FOR EACH ROW EXECUTE FUNCTION protect_script_unit();
