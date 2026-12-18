CREATE TABLE publications (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  production_run_id uuid NOT NULL REFERENCES production_runs(id) ON DELETE RESTRICT,
  story_id uuid NOT NULL REFERENCES stories(id) ON DELETE RESTRICT,
  channel_profile_id uuid NOT NULL REFERENCES channel_profiles(id) ON DELETE RESTRICT,
  platform_connection_id uuid NOT NULL REFERENCES platform_connections(id) ON DELETE RESTRICT,
  artifact_id uuid NOT NULL REFERENCES artifacts(id) ON DELETE RESTRICT,
  external_channel_id text NOT NULL CHECK (external_channel_id ~ '^UC[A-Za-z0-9_-]{22}$'),
  status text NOT NULL DEFAULT 'READY' CHECK (status IN ('READY','PROCESSING','BLOCKED')),
  title text NOT NULL CHECK (btrim(title) <> ''),
  description text NOT NULL DEFAULT '',
  privacy_status text NOT NULL DEFAULT 'PRIVATE' CHECK (privacy_status = 'PRIVATE'),
  external_video_id text CHECK (external_video_id IS NULL OR external_video_id ~ '^[A-Za-z0-9_-]{11}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (workspace_id, channel_profile_id, story_id),
  UNIQUE (workspace_id, external_channel_id, artifact_id),
  UNIQUE (platform_connection_id, external_video_id)
);

CREATE TABLE publication_attempts (
  id uuid PRIMARY KEY,
  publication_id uuid NOT NULL REFERENCES publications(id) ON DELETE RESTRICT,
  step_run_id uuid NOT NULL UNIQUE REFERENCES step_runs(id) ON DELETE RESTRICT,
  attempt_number integer NOT NULL DEFAULT 1 CHECK (attempt_number = 1),
  idempotency_key text NOT NULL UNIQUE CHECK (idempotency_key ~ '^youtube-upload[.]v1:[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'STARTED' CHECK (status IN ('STARTED','UPLOADED','CONFIRMED','FAILED','UNKNOWN')),
  transport_scope_verified boolean NOT NULL DEFAULT true,
  resumable_session_ref uuid UNIQUE REFERENCES youtube_resumable_upload_sessions(id) ON DELETE RESTRICT,
  external_video_id text CHECK (external_video_id IS NULL OR external_video_id ~ '^[A-Za-z0-9_-]{11}$'),
  bytes_uploaded bigint NOT NULL DEFAULT 0 CHECK (bytes_uploaded >= 0),
  error_code text CHECK (error_code IS NULL OR error_code IN (
    'YOUTUBE_UPLOAD_FAILED','YOUTUBE_UPLOAD_RESULT_UNKNOWN','YOUTUBE_UPLOAD_SESSION_EXPIRED',
    'YOUTUBE_OAUTH_REAUTH_REQUIRED','YOUTUBE_PUBLICATION_VERIFICATION_FAILED')),
  confirmed_channel_id text,
  confirmed_privacy_status text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (publication_id, attempt_number),
  CHECK (updated_at >= started_at),
  CHECK ((status = 'CONFIRMED' AND external_video_id IS NOT NULL
    AND confirmed_channel_id IS NOT NULL AND confirmed_privacy_status IS NOT NULL AND confirmed_privacy_status = 'private'
    AND finished_at IS NOT NULL AND error_code IS NULL)
    OR (status <> 'CONFIRMED' AND confirmed_channel_id IS NULL AND confirmed_privacy_status IS NULL)),
  CHECK (status <> 'UPLOADED' OR external_video_id IS NOT NULL),
  CHECK ((status IN ('CONFIRMED','FAILED') AND finished_at IS NOT NULL)
    OR (status NOT IN ('CONFIRMED','FAILED') AND finished_at IS NULL))
);

CREATE FUNCTION enforce_publication_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (
    NEW.id IS DISTINCT FROM OLD.id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.production_run_id IS DISTINCT FROM OLD.production_run_id
    OR NEW.story_id IS DISTINCT FROM OLD.story_id OR NEW.channel_profile_id IS DISTINCT FROM OLD.channel_profile_id
    OR NEW.platform_connection_id IS DISTINCT FROM OLD.platform_connection_id
    OR NEW.artifact_id IS DISTINCT FROM OLD.artifact_id OR NEW.external_channel_id IS DISTINCT FROM OLD.external_channel_id
    OR NEW.title IS DISTINCT FROM OLD.title OR NEW.description IS DISTINCT FROM OLD.description
    OR NEW.privacy_status IS DISTINCT FROM OLD.privacy_status OR NEW.created_at IS DISTINCT FROM OLD.created_at
  ) THEN RAISE EXCEPTION 'Publication identity is immutable'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM production_runs p
    JOIN artifacts a ON a.production_run_id = p.id AND a.workspace_id = p.workspace_id
    JOIN platform_connections c ON c.workspace_id = p.workspace_id AND c.channel_profile_id = p.channel_profile_id
    WHERE p.id = NEW.production_run_id AND p.workspace_id = NEW.workspace_id AND p.story_id = NEW.story_id
      AND p.channel_profile_id = NEW.channel_profile_id AND a.id = NEW.artifact_id
      AND a.artifact_type = 'VIDEO_MASTER' AND a.status = 'READY'
      AND c.id = NEW.platform_connection_id AND c.platform = 'YOUTUBE' AND c.external_channel_id = NEW.external_channel_id
  ) THEN RAISE EXCEPTION 'Publication scope is invalid'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER publications_identity BEFORE INSERT OR UPDATE ON publications
FOR EACH ROW EXECUTE FUNCTION enforce_publication_identity();

CREATE FUNCTION enforce_publication_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pub publications%ROWTYPE; transport youtube_resumable_upload_sessions%ROWTYPE;
BEGIN
  SELECT * INTO STRICT pub FROM publications WHERE id = NEW.publication_id;
  IF NOT EXISTS (SELECT 1 FROM step_runs s JOIN workflow_runs w ON w.id = s.workflow_run_id
    WHERE s.id = NEW.step_run_id AND s.step_key = 'platform.upload'
      AND w.workspace_id = pub.workspace_id AND w.production_run_id = pub.production_run_id)
  THEN RAISE EXCEPTION 'PublicationAttempt step scope is invalid'; END IF;
  IF NEW.resumable_session_ref IS NOT NULL THEN
    SELECT * INTO STRICT transport FROM youtube_resumable_upload_sessions WHERE id = NEW.resumable_session_ref;
    IF transport.workspace_id <> pub.workspace_id OR transport.production_run_id <> pub.production_run_id
      OR transport.artifact_id <> pub.artifact_id OR transport.platform_connection_id <> pub.platform_connection_id
      OR transport.step_run_id <> NEW.step_run_id OR NEW.bytes_uploaded > transport.total_bytes
      OR (NEW.external_video_id IS NOT NULL AND NEW.external_video_id IS DISTINCT FROM transport.external_video_id)
    THEN RAISE EXCEPTION 'PublicationAttempt transport scope is invalid'; END IF;
  ELSIF NEW.bytes_uploaded <> 0 OR NEW.external_video_id IS NOT NULL THEN
    RAISE EXCEPTION 'PublicationAttempt result requires transport evidence';
  END IF;
  IF NEW.status = 'CONFIRMED' AND NEW.confirmed_channel_id IS DISTINCT FROM pub.external_channel_id
  THEN RAISE EXCEPTION 'PublicationAttempt confirmed channel is invalid'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('CONFIRMED','FAILED') THEN RAISE EXCEPTION 'Terminal PublicationAttempt is immutable'; END IF;
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.publication_id IS DISTINCT FROM OLD.publication_id
      OR NEW.step_run_id IS DISTINCT FROM OLD.step_run_id OR NEW.attempt_number IS DISTINCT FROM OLD.attempt_number
      OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key OR NEW.started_at IS DISTINCT FROM OLD.started_at
      OR (OLD.resumable_session_ref IS NOT NULL AND NEW.resumable_session_ref IS DISTINCT FROM OLD.resumable_session_ref)
      OR (OLD.external_video_id IS NOT NULL AND NEW.external_video_id IS DISTINCT FROM OLD.external_video_id)
      OR (NEW.transport_scope_verified IS DISTINCT FROM OLD.transport_scope_verified AND OLD.resumable_session_ref IS NOT NULL)
      OR NEW.bytes_uploaded < OLD.bytes_uploaded OR NEW.version <> OLD.version + 1
    THEN RAISE EXCEPTION 'PublicationAttempt identity or version is invalid'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER publication_attempts_consistent BEFORE INSERT OR UPDATE ON publication_attempts
FOR EACH ROW EXECUTE FUNCTION enforce_publication_attempt();

CREATE FUNCTION audit_publication_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE workspace uuid;
BEGIN
  SELECT workspace_id INTO STRICT workspace FROM publications WHERE id = NEW.publication_id;
  INSERT INTO audit_logs (id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,before_summary,after_summary,created_at)
  VALUES (gen_random_uuid(),workspace,'SYSTEM','youtube-publication','publication.attempt.transition','PublicationAttempt',NEW.id::text,
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE jsonb_build_object('status',OLD.status,'version',OLD.version) END,
    jsonb_build_object('status',NEW.status,'version',NEW.version,'bytesUploaded',NEW.bytes_uploaded,'errorCode',NEW.error_code),
    NEW.updated_at);
  RETURN NEW;
END $$;
CREATE TRIGGER publication_attempts_audit AFTER INSERT OR UPDATE ON publication_attempts
FOR EACH ROW EXECUTE FUNCTION audit_publication_attempt();

CREATE FUNCTION checkpoint_publication_transport() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE publication_attempts SET
    resumable_session_ref = NEW.id, bytes_uploaded = NEW.next_byte_offset,
    external_video_id = NEW.external_video_id,
    status = CASE NEW.status WHEN 'COMPLETED' THEN 'UPLOADED'
      WHEN 'RESULT_UNKNOWN' THEN 'UNKNOWN' WHEN 'EXPIRED' THEN 'UNKNOWN' WHEN 'FAILED' THEN
        CASE WHEN TG_OP='UPDATE' AND OLD.status='RESERVED' THEN 'FAILED' ELSE 'UNKNOWN' END
      ELSE 'STARTED' END,
    finished_at = CASE WHEN TG_OP='UPDATE' AND OLD.status='RESERVED' AND NEW.status='FAILED' THEN NEW.terminal_at ELSE NULL END,
    error_code = CASE WHEN TG_OP='UPDATE' AND OLD.status='RESERVED' AND NEW.status='FAILED' THEN 'YOUTUBE_UPLOAD_FAILED'
      WHEN NEW.status = 'EXPIRED' THEN 'YOUTUBE_UPLOAD_SESSION_EXPIRED'
      WHEN NEW.status IN ('RESULT_UNKNOWN','FAILED') THEN 'YOUTUBE_UPLOAD_RESULT_UNKNOWN' ELSE NULL END,
    updated_at = GREATEST(updated_at, NEW.updated_at), version = version + 1
  WHERE step_run_id = NEW.step_run_id AND status NOT IN ('CONFIRMED','FAILED');
  INSERT INTO audit_logs (id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,before_summary,after_summary,created_at)
  VALUES (gen_random_uuid(),NEW.workspace_id,'SYSTEM','youtube-publication','youtube.transport.transition','YoutubeResumableUploadSession',NEW.id::text,
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE jsonb_build_object('status',OLD.status,'version',OLD.version) END,
    jsonb_build_object('status',NEW.status,'version',NEW.version,'bytesUploaded',NEW.next_byte_offset),NEW.updated_at);
  RETURN NEW;
END $$;
CREATE TRIGGER youtube_publication_transport_checkpoint AFTER INSERT OR UPDATE ON youtube_resumable_upload_sessions
FOR EACH ROW EXECUTE FUNCTION checkpoint_publication_transport();
