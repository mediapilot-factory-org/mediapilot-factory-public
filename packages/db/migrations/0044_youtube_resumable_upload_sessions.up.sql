CREATE TABLE youtube_resumable_upload_sessions (
  id uuid NOT NULL,
  step_run_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  production_run_id uuid NOT NULL,
  artifact_id uuid NOT NULL,
  platform_connection_id uuid NOT NULL,
  object_key text NOT NULL,
  artifact_sha256 text NOT NULL,
  total_bytes bigint NOT NULL,
  session_uri_ciphertext bytea,
  session_uri_key_version text,
  session_uri_iv bytea,
  session_uri_auth_tag bytea,
  next_byte_offset bigint NOT NULL DEFAULT 0,
  status text NOT NULL,
  external_video_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  terminal_at timestamptz,
  version bigint NOT NULL DEFAULT 1,

  CONSTRAINT youtube_resumable_upload_sessions_pkey PRIMARY KEY (id),
  CONSTRAINT youtube_resumable_upload_sessions_step_fk
    FOREIGN KEY (step_run_id) REFERENCES step_runs (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT youtube_resumable_upload_sessions_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT youtube_resumable_upload_sessions_production_fk
    FOREIGN KEY (production_run_id) REFERENCES production_runs (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT youtube_resumable_upload_sessions_artifact_fk
    FOREIGN KEY (artifact_id) REFERENCES artifacts (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT youtube_resumable_upload_sessions_connection_fk
    FOREIGN KEY (platform_connection_id) REFERENCES platform_connections (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT youtube_resumable_upload_sessions_step_unique UNIQUE (step_run_id),
  CONSTRAINT youtube_resumable_upload_sessions_object_key_valid
    CHECK (btrim(object_key) <> ''),
  CONSTRAINT youtube_resumable_upload_sessions_sha_valid
    CHECK (artifact_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT youtube_resumable_upload_sessions_total_valid
    CHECK (total_bytes > 0),
  CONSTRAINT youtube_resumable_upload_sessions_offset_valid
    CHECK (next_byte_offset >= 0 AND next_byte_offset <= total_bytes),
  CONSTRAINT youtube_resumable_upload_sessions_status_valid
    CHECK (status IN (
      'RESERVED',
      'ACTIVE',
      'RESULT_UNKNOWN',
      'COMPLETED',
      'EXPIRED',
      'FAILED'
    )),
  CONSTRAINT youtube_resumable_upload_sessions_envelope_valid
    CHECK (
      (
        session_uri_ciphertext IS NULL
        AND session_uri_key_version IS NULL
        AND session_uri_iv IS NULL
        AND session_uri_auth_tag IS NULL
      )
      OR
      (
        session_uri_ciphertext IS NOT NULL
        AND octet_length(session_uri_ciphertext) > 0
        AND session_uri_key_version ~ '^[A-Za-z0-9._-]{1,64}$'
        AND session_uri_iv IS NOT NULL
        AND octet_length(session_uri_iv) = 12
        AND session_uri_auth_tag IS NOT NULL
        AND octet_length(session_uri_auth_tag) = 16
      )
    ),
  CONSTRAINT youtube_resumable_upload_sessions_state_valid
    CHECK (
      (
        status = 'RESERVED'
        AND session_uri_ciphertext IS NULL
        AND next_byte_offset = 0
        AND external_video_id IS NULL
        AND terminal_at IS NULL
      )
      OR
      (
        status = 'ACTIVE'
        AND session_uri_ciphertext IS NOT NULL
        AND external_video_id IS NULL
        AND terminal_at IS NULL
      )
      OR
      (
        status = 'RESULT_UNKNOWN'
        AND external_video_id IS NULL
        AND terminal_at IS NULL
      )
      OR
      (
        status = 'COMPLETED'
        AND session_uri_ciphertext IS NULL
        AND external_video_id ~ '^[A-Za-z0-9_-]{11}$'
        AND next_byte_offset = total_bytes
        AND terminal_at IS NOT NULL
      )
      OR
      (
        status IN ('EXPIRED', 'FAILED')
        AND session_uri_ciphertext IS NULL
        AND external_video_id IS NULL
        AND terminal_at IS NOT NULL
      )
    ),
  CONSTRAINT youtube_resumable_upload_sessions_terminal_consistent
    CHECK (
      (status IN ('COMPLETED', 'EXPIRED', 'FAILED') AND terminal_at IS NOT NULL)
      OR
      (status NOT IN ('COMPLETED', 'EXPIRED', 'FAILED') AND terminal_at IS NULL)
    ),
  CONSTRAINT youtube_resumable_upload_sessions_version_positive
    CHECK (version >= 1),
  CONSTRAINT youtube_resumable_upload_sessions_updated_valid
    CHECK (updated_at >= created_at),
  CONSTRAINT youtube_resumable_upload_sessions_terminal_at_valid
    CHECK (terminal_at IS NULL OR terminal_at >= created_at)
);

CREATE FUNCTION enforce_youtube_resumable_upload_session()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM production_runs AS production
    JOIN workflow_runs AS workflow
      ON workflow.id = production.workflow_run_id
      AND workflow.production_run_id = production.id
      AND workflow.workspace_id = production.workspace_id
    JOIN step_runs AS step
      ON step.id = NEW.step_run_id
      AND step.workflow_run_id = workflow.id
      AND step.step_key = 'platform.upload'
    JOIN artifacts AS artifact
      ON artifact.id = NEW.artifact_id
      AND artifact.workspace_id = production.workspace_id
      AND artifact.production_run_id = production.id
      AND artifact.artifact_type = 'VIDEO_MASTER'
      AND artifact.status = 'READY'
      AND artifact.object_key = NEW.object_key
      AND artifact.sha256 = NEW.artifact_sha256
      AND artifact.size_bytes = NEW.total_bytes
      AND artifact.metadata ->> 'storageArtifactId' = 'final-media-video-v1'
    JOIN platform_connections AS connection
      ON connection.id = NEW.platform_connection_id
      AND connection.workspace_id = production.workspace_id
      AND connection.channel_profile_id = production.channel_profile_id
      AND connection.platform = 'YOUTUBE'
    WHERE production.id = NEW.production_run_id
      AND production.workspace_id = NEW.workspace_id
  ) THEN
    RAISE EXCEPTION 'YouTube resumable upload session references must share one exact transport scope';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('COMPLETED', 'EXPIRED', 'FAILED') THEN
      RAISE EXCEPTION 'Terminal YouTube resumable upload sessions are immutable';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.step_run_id IS DISTINCT FROM OLD.step_run_id
      OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
      OR NEW.production_run_id IS DISTINCT FROM OLD.production_run_id
      OR NEW.artifact_id IS DISTINCT FROM OLD.artifact_id
      OR NEW.platform_connection_id IS DISTINCT FROM OLD.platform_connection_id
      OR NEW.object_key IS DISTINCT FROM OLD.object_key
      OR NEW.artifact_sha256 IS DISTINCT FROM OLD.artifact_sha256
      OR NEW.total_bytes IS DISTINCT FROM OLD.total_bytes
      OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'YouTube resumable upload session identity is immutable';
    END IF;
    IF NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION 'YouTube resumable upload session updates must increment version once';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER youtube_resumable_upload_sessions_consistent
BEFORE INSERT OR UPDATE ON youtube_resumable_upload_sessions
FOR EACH ROW EXECUTE FUNCTION enforce_youtube_resumable_upload_session();
