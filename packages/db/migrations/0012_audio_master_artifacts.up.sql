CREATE TABLE artifacts (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  production_run_id uuid,
  artifact_type text NOT NULL,
  object_key text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 text NOT NULL,
  duration_ms bigint,
  metadata jsonb,
  status text NOT NULL,
  retention_until timestamptz,
  created_at timestamptz NOT NULL,
  ready_at timestamptz,
  invalid_at timestamptz,
  invalid_code text,

  CONSTRAINT artifacts_pkey PRIMARY KEY (id),
  CONSTRAINT artifacts_id_workspace_unique
    UNIQUE (id, workspace_id),
  CONSTRAINT artifacts_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT artifacts_production_run_fk
    FOREIGN KEY (production_run_id) REFERENCES production_runs (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT artifacts_type_valid CHECK (
    artifact_type IN (
      'AUDIO',
      'SUBTITLE',
      'THUMBNAIL',
      'SEGMENT',
      'VIDEO_MASTER',
      'MANIFEST',
      'REPORT'
    )
  ),
  CONSTRAINT artifacts_object_key_not_blank
    CHECK (btrim(object_key) <> ''),
  CONSTRAINT artifacts_mime_type_not_blank
    CHECK (btrim(mime_type) <> ''),
  CONSTRAINT artifacts_size_positive CHECK (size_bytes >= 1),
  CONSTRAINT artifacts_sha256_valid
    CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT artifacts_duration_positive
    CHECK (duration_ms IS NULL OR duration_ms >= 1),
  CONSTRAINT artifacts_metadata_object
    CHECK (
      metadata IS NULL
      OR jsonb_typeof(metadata) = 'object'
    ),
  CONSTRAINT artifacts_status_valid CHECK (
    status IN (
      'CREATING',
      'READY',
      'INVALID',
      'EXPIRED',
      'DELETED'
    )
  ),
  CONSTRAINT artifacts_retention_valid
    CHECK (
      retention_until IS NULL
      OR retention_until >= created_at
    ),
  CONSTRAINT artifacts_state_valid CHECK (
    (
      status = 'CREATING'
      AND ready_at IS NULL
      AND invalid_at IS NULL
      AND invalid_code IS NULL
    )
    OR
    (
      status = 'READY'
      AND ready_at IS NOT NULL
      AND invalid_at IS NULL
      AND invalid_code IS NULL
      AND metadata IS NOT NULL
      AND metadata ?& ARRAY[
        'artifactId',
        'generationKey',
        'scriptVersionId',
        'voiceConfigVersion'
      ]::text[]
    )
    OR
    (
      status = 'INVALID'
      AND ready_at IS NULL
      AND invalid_at IS NOT NULL
      AND invalid_code IS NOT NULL
      AND btrim(invalid_code) <> ''
    )
    OR status IN ('EXPIRED', 'DELETED')
  ),
  CONSTRAINT artifacts_ready_at_valid
    CHECK (
      ready_at IS NULL
      OR ready_at >= created_at
    ),
  CONSTRAINT artifacts_invalid_at_valid
    CHECK (
      invalid_at IS NULL
      OR invalid_at >= created_at
    ),
  CONSTRAINT artifacts_object_key_unique UNIQUE (object_key)
);

CREATE INDEX artifacts_production_type_idx
  ON artifacts (production_run_id, artifact_type);

CREATE INDEX artifacts_status_retention_idx
  ON artifacts (status, retention_until);

CREATE FUNCTION enforce_artifact_workspace()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.production_run_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM production_runs
      WHERE id = NEW.production_run_id
        AND workspace_id = NEW.workspace_id
    )
  THEN
    RAISE EXCEPTION
      'Artifact and ProductionRun must belong to the same Workspace';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER artifacts_workspace_consistent
BEFORE INSERT OR UPDATE OF workspace_id, production_run_id
ON artifacts
FOR EACH ROW EXECUTE FUNCTION enforce_artifact_workspace();

CREATE FUNCTION protect_artifact()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Artifacts cannot be deleted';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.production_run_id IS DISTINCT FROM OLD.production_run_id
    OR NEW.artifact_type IS DISTINCT FROM OLD.artifact_type
    OR NEW.object_key IS DISTINCT FROM OLD.object_key
    OR NEW.mime_type IS DISTINCT FROM OLD.mime_type
    OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes
    OR NEW.sha256 IS DISTINCT FROM OLD.sha256
    OR NEW.duration_ms IS DISTINCT FROM OLD.duration_ms
    OR NEW.metadata IS DISTINCT FROM OLD.metadata
    OR NEW.retention_until IS DISTINCT FROM OLD.retention_until
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Artifact identity and content are immutable';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status
    AND NOT (
      (OLD.status = 'CREATING' AND NEW.status IN ('READY', 'INVALID'))
      OR (OLD.status = 'READY' AND NEW.status = 'EXPIRED')
      OR (OLD.status = 'EXPIRED' AND NEW.status = 'DELETED')
    )
  THEN
    RAISE EXCEPTION
      'Invalid Artifact transition: % -> %',
      OLD.status,
      NEW.status;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER artifacts_protected
BEFORE UPDATE OR DELETE ON artifacts
FOR EACH ROW EXECUTE FUNCTION protect_artifact();

CREATE TABLE audio_master_generations (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  production_run_id uuid NOT NULL,
  workflow_run_id uuid NOT NULL,
  step_run_id uuid NOT NULL,
  script_version_id uuid NOT NULL,
  artifact_id uuid,
  generation_key text NOT NULL,
  status text NOT NULL,
  voice_config_version text NOT NULL,
  voice_config_content_hash text NOT NULL,
  voice_profile_key text NOT NULL,
  ssml_builder_version text NOT NULL,
  ssml_hash text NOT NULL,
  input_characters bigint NOT NULL,
  billable_characters bigint,
  provider_request_id text,
  manifest_schema_version text,
  manifest_json jsonb,
  manifest_sha256 text,
  lease_owner text,
  lease_expires_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  correlation_id uuid NOT NULL,
  attempt_number integer NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  ready_at timestamptz,
  invalid_at timestamptz,
  invalid_code text,

  CONSTRAINT audio_master_generations_pkey PRIMARY KEY (id),
  CONSTRAINT audio_master_generations_id_workspace_unique
    UNIQUE (id, workspace_id),
  CONSTRAINT audio_master_generations_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT audio_master_generations_production_fk
    FOREIGN KEY (production_run_id) REFERENCES production_runs (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT audio_master_generations_workflow_fk
    FOREIGN KEY (workflow_run_id) REFERENCES workflow_runs (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT audio_master_generations_step_fk
    FOREIGN KEY (step_run_id) REFERENCES step_runs (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT audio_master_generations_script_fk
    FOREIGN KEY (script_version_id) REFERENCES script_versions (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT audio_master_generations_artifact_workspace_fk
    FOREIGN KEY (artifact_id, workspace_id)
    REFERENCES artifacts (id, workspace_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT audio_master_generations_key_not_blank
    CHECK (btrim(generation_key) <> ''),
  CONSTRAINT audio_master_generations_status_valid
    CHECK (status IN ('CREATING', 'READY', 'INVALID')),
  CONSTRAINT audio_master_generations_voice_config_not_blank
    CHECK (btrim(voice_config_version) <> ''),
  CONSTRAINT audio_master_generations_voice_hash_valid
    CHECK (voice_config_content_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT audio_master_generations_voice_profile_not_blank
    CHECK (btrim(voice_profile_key) <> ''),
  CONSTRAINT audio_master_generations_ssml_builder_not_blank
    CHECK (btrim(ssml_builder_version) <> ''),
  CONSTRAINT audio_master_generations_ssml_hash_valid
    CHECK (ssml_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT audio_master_generations_input_characters_positive
    CHECK (input_characters >= 1),
  CONSTRAINT audio_master_generations_billable_non_negative
    CHECK (
      billable_characters IS NULL
      OR billable_characters >= 0
    ),
  CONSTRAINT audio_master_generations_provider_request_not_blank
    CHECK (
      provider_request_id IS NULL
      OR btrim(provider_request_id) <> ''
    ),
  CONSTRAINT audio_master_generations_manifest_consistent
    CHECK (
      (
        manifest_schema_version IS NULL
        AND manifest_json IS NULL
        AND manifest_sha256 IS NULL
      )
      OR
      (
        manifest_schema_version IS NOT NULL
        AND manifest_json IS NOT NULL
        AND manifest_sha256 IS NOT NULL
        AND btrim(manifest_schema_version) <> ''
        AND jsonb_typeof(manifest_json) = 'object'
        AND manifest_sha256 ~ '^[0-9a-f]{64}$'
      )
    ),
  CONSTRAINT audio_master_generations_lease_consistent
    CHECK (
      (
        lease_owner IS NULL
        AND lease_expires_at IS NULL
      )
      OR
      (
        lease_owner IS NOT NULL
        AND lease_expires_at IS NOT NULL
        AND btrim(lease_owner) <> ''
      )
    ),
  CONSTRAINT audio_master_generations_version_positive
    CHECK (version >= 1),
  CONSTRAINT audio_master_generations_attempt_positive
    CHECK (attempt_number >= 1),
  CONSTRAINT audio_master_generations_updated_valid
    CHECK (updated_at >= created_at),
  CONSTRAINT audio_master_generations_ready_valid
    CHECK (ready_at IS NULL OR ready_at >= created_at),
  CONSTRAINT audio_master_generations_invalid_valid
    CHECK (invalid_at IS NULL OR invalid_at >= created_at),
  CONSTRAINT audio_master_generations_state_valid CHECK (
    (
      status = 'CREATING'
      AND lease_owner IS NOT NULL
      AND lease_expires_at IS NOT NULL
      AND ready_at IS NULL
      AND invalid_at IS NULL
      AND invalid_code IS NULL
    )
    OR
    (
      status = 'READY'
      AND artifact_id IS NOT NULL
      AND billable_characters IS NOT NULL
      AND manifest_json IS NOT NULL
      AND manifest_sha256 IS NOT NULL
      AND lease_owner IS NULL
      AND lease_expires_at IS NULL
      AND ready_at IS NOT NULL
      AND invalid_at IS NULL
      AND invalid_code IS NULL
    )
    OR
    (
      status = 'INVALID'
      AND lease_owner IS NULL
      AND lease_expires_at IS NULL
      AND ready_at IS NULL
      AND invalid_at IS NOT NULL
      AND invalid_code IS NOT NULL
      AND btrim(invalid_code) <> ''
    )
  ),
  CONSTRAINT audio_master_generations_workspace_key_unique
    UNIQUE (workspace_id, generation_key),
  CONSTRAINT audio_master_generations_artifact_unique
    UNIQUE (artifact_id)
);

CREATE INDEX audio_master_generations_ready_lookup_idx
  ON audio_master_generations (
    workspace_id,
    script_version_id,
    voice_config_version,
    status
  );

CREATE INDEX audio_master_generations_expired_lease_idx
  ON audio_master_generations (lease_expires_at, id)
  WHERE status = 'CREATING';

CREATE FUNCTION enforce_audio_master_generation_relations()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM production_runs AS production
    INNER JOIN workflow_runs AS workflow
      ON workflow.id = NEW.workflow_run_id
      AND workflow.production_run_id = production.id
      AND workflow.workspace_id = production.workspace_id
    INNER JOIN step_runs AS step
      ON step.id = NEW.step_run_id
      AND step.workflow_run_id = workflow.id
    INNER JOIN script_versions AS script
      ON script.id = NEW.script_version_id
      AND script.status = 'APPROVED'
    INNER JOIN stories AS story
      ON story.id = script.story_id
      AND story.workspace_id = production.workspace_id
    WHERE production.id = NEW.production_run_id
      AND production.workspace_id = NEW.workspace_id
  )
  THEN
    RAISE EXCEPTION
      'Audio Master references must belong to one Workspace and an APPROVED ScriptVersion';
  END IF;

  IF NEW.artifact_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM artifacts AS artifact
      WHERE artifact.id = NEW.artifact_id
        AND artifact.workspace_id = NEW.workspace_id
        AND artifact.production_run_id = NEW.production_run_id
        AND artifact.artifact_type = 'AUDIO'
        AND artifact.metadata ->> 'artifactId' = artifact.id::text
        AND artifact.metadata ->> 'generationKey' = NEW.generation_key
        AND artifact.metadata ->> 'sha256' = artifact.sha256
    )
  THEN
    RAISE EXCEPTION
      'Audio Master Artifact must belong to the same generation scope';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER audio_master_generations_relations_consistent
BEFORE INSERT OR UPDATE OF
  workspace_id,
  production_run_id,
  workflow_run_id,
  step_run_id,
  script_version_id,
  artifact_id
ON audio_master_generations
FOR EACH ROW
EXECUTE FUNCTION enforce_audio_master_generation_relations();

CREATE FUNCTION protect_audio_master_generation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Audio Master generations cannot be deleted';
  END IF;

  IF OLD.status IN ('READY', 'INVALID') THEN
    RAISE EXCEPTION
      'A terminal Audio Master generation cannot be modified';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.production_run_id IS DISTINCT FROM OLD.production_run_id
    OR NEW.workflow_run_id IS DISTINCT FROM OLD.workflow_run_id
    OR NEW.step_run_id IS DISTINCT FROM OLD.step_run_id
    OR NEW.script_version_id IS DISTINCT FROM OLD.script_version_id
    OR NEW.generation_key IS DISTINCT FROM OLD.generation_key
    OR NEW.voice_config_version IS DISTINCT FROM OLD.voice_config_version
    OR NEW.voice_config_content_hash IS DISTINCT FROM OLD.voice_config_content_hash
    OR NEW.voice_profile_key IS DISTINCT FROM OLD.voice_profile_key
    OR NEW.ssml_builder_version IS DISTINCT FROM OLD.ssml_builder_version
    OR NEW.ssml_hash IS DISTINCT FROM OLD.ssml_hash
    OR NEW.input_characters IS DISTINCT FROM OLD.input_characters
    OR NEW.correlation_id IS DISTINCT FROM OLD.correlation_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION
      'Audio Master generation identity is immutable';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status
    AND NOT (
      OLD.status = 'CREATING'
      AND NEW.status IN ('READY', 'INVALID')
    )
  THEN
    RAISE EXCEPTION
      'Invalid Audio Master generation transition: % -> %',
      OLD.status,
      NEW.status;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER audio_master_generations_protected
BEFORE UPDATE OR DELETE ON audio_master_generations
FOR EACH ROW
EXECUTE FUNCTION protect_audio_master_generation();
