-- Supplementary editorial authority: the immutable S11-005 publication snapshot stays intact.
CREATE TABLE youtube_metadata_approvals (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  production_run_id uuid NOT NULL UNIQUE REFERENCES production_runs(id) ON DELETE RESTRICT,
  story_id uuid NOT NULL REFERENCES stories(id) ON DELETE RESTRICT,
  script_version_id uuid NOT NULL REFERENCES script_versions(id) ON DELETE RESTRICT,
  script_output_hash text NOT NULL CHECK (script_output_hash ~ '^[0-9a-f]{64}$'),
  approved_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at timestamptz NOT NULL,
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  approval_snapshot jsonb NOT NULL CHECK (jsonb_typeof(approval_snapshot) = 'object'),
  CHECK ((approval_snapshot ->> 'schemaVersion' = 'youtube-metadata-approval.v1'
    AND approval_snapshot ->> 'id' = id::text
    AND approval_snapshot ->> 'workspaceId' = workspace_id::text
    AND approval_snapshot ->> 'productionRunId' = production_run_id::text
    AND approval_snapshot ->> 'storyId' = story_id::text
    AND approval_snapshot ->> 'scriptVersionId' = script_version_id::text
    AND approval_snapshot ->> 'scriptOutputHash' = script_output_hash
    AND approval_snapshot ->> 'approvedBy' = approved_by::text
    AND (approval_snapshot ->> 'approvedAt')::timestamptz = approved_at
    AND approval_snapshot ->> 'contentHash' = content_hash
    AND jsonb_typeof(approval_snapshot -> 'metadata') = 'object') IS TRUE)
);

CREATE FUNCTION enforce_youtube_metadata_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'YouTube metadata approvals are immutable'; END IF;
  IF NOT EXISTS (SELECT 1 FROM production_runs p
    JOIN channel_profiles channel ON channel.id=p.channel_profile_id AND channel.workspace_id=p.workspace_id
      AND channel.status NOT IN ('BLOCKED','ARCHIVED')
    JOIN stories story ON story.id=p.story_id AND story.workspace_id=p.workspace_id AND story.status='APPROVED'
    JOIN workflow_runs w ON w.id=p.workflow_run_id AND w.production_run_id=p.id AND w.workspace_id=p.workspace_id
    JOIN step_runs review ON review.workflow_run_id=w.id AND review.step_key='review.script' AND review.status='SUCCEEDED'
    JOIN script_versions script ON script.id=NEW.script_version_id AND script.story_id=p.story_id
      AND script.id::text=review.output_ref->>'scriptVersionId' AND script.status='APPROVED'
      AND script.output_hash=NEW.script_output_hash AND script.output_hash=review.output_ref->>'outputHash'
    JOIN production_review_decisions decision ON decision.production_run_id=p.id AND decision.workspace_id=p.workspace_id
      AND decision.workflow_run_id=w.id AND decision.decision='APPROVE' AND decision.quality_control_report IS NOT NULL
    JOIN workspace_memberships member ON member.workspace_id=p.workspace_id AND member.user_id=NEW.approved_by
      AND member.role IN ('OWNER','EDITOR','REVIEWER')
    JOIN users actor ON actor.id=member.user_id AND actor.status='ACTIVE'
    JOIN workspaces workspace ON workspace.id=p.workspace_id AND workspace.status='ACTIVE'
    WHERE p.id=NEW.production_run_id AND p.workspace_id=NEW.workspace_id AND p.story_id=NEW.story_id AND p.status='COMPLETED')
  THEN RAISE EXCEPTION 'YouTube metadata approval scope is invalid'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER youtube_metadata_approvals_consistent BEFORE INSERT OR UPDATE OR DELETE ON youtube_metadata_approvals
FOR EACH ROW EXECUTE FUNCTION enforce_youtube_metadata_approval();

CREATE FUNCTION audit_youtube_metadata_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO audit_logs (id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary,created_at)
  VALUES (gen_random_uuid(),NEW.workspace_id,'USER',NEW.approved_by::text,'youtube.metadata.approved','YoutubeMetadataApproval',NEW.id::text,
    jsonb_build_object('productionRunId',NEW.production_run_id,'scriptVersionId',NEW.script_version_id,'contentHash',NEW.content_hash),NEW.approved_at);
  RETURN NEW;
END $$;
CREATE TRIGGER youtube_metadata_approvals_audit AFTER INSERT ON youtube_metadata_approvals
FOR EACH ROW EXECUTE FUNCTION audit_youtube_metadata_approval();

CREATE TABLE youtube_video_details_checkpoints (
  publication_id uuid PRIMARY KEY REFERENCES publications(id) ON DELETE RESTRICT,
  upload_attempt_id uuid NOT NULL UNIQUE REFERENCES publication_attempts(id) ON DELETE RESTRICT,
  approval_id uuid NOT NULL UNIQUE REFERENCES youtube_metadata_approvals(id) ON DELETE RESTRICT,
  operation_key text NOT NULL UNIQUE CHECK (operation_key ~ '^youtube-video-details[.]v1:[0-9a-f]{64}$'),
  png_sha256 text NOT NULL CHECK (png_sha256 ~ '^[0-9a-f]{64}$'),
  renderer text NOT NULL CHECK (char_length(renderer) BETWEEN 1 AND 256 AND renderer ~ '^[A-Za-z0-9._:+-]+$'),
  selection_hash text NOT NULL CHECK (selection_hash ~ '^[0-9a-f]{64}$'),
  publication_rights_id text NOT NULL REFERENCES asset_catalog_rights_decisions(decision_id) ON DELETE RESTRICT,
  publication_rights_hash text NOT NULL CHECK (publication_rights_hash ~ '^[0-9a-f]{64}$'),
  phase text NOT NULL DEFAULT 'RESERVED' CHECK (phase IN ('RESERVED','METADATA_DISPATCHED','METADATA_VERIFIED','THUMBNAIL_DISPATCHED','CONFIRMED','BLOCKED')),
  error_code text CHECK (error_code IS NULL OR error_code ~ '^YOUTUBE_[A-Z_]{1,96}$'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK (updated_at >= created_at),
  CHECK ((phase='BLOCKED' AND error_code IS NOT NULL) OR (phase<>'BLOCKED' AND error_code IS NULL))
);

CREATE FUNCTION enforce_youtube_video_details_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'YouTube video details checkpoints cannot be deleted'; END IF;
  IF NOT EXISTS (SELECT 1 FROM publications p
    JOIN production_runs production ON production.id=p.production_run_id AND production.workspace_id=p.workspace_id
      AND production.story_id=p.story_id AND production.channel_profile_id=p.channel_profile_id AND production.status='COMPLETED'
    JOIN artifacts artifact ON artifact.id=p.artifact_id AND artifact.workspace_id=p.workspace_id
      AND artifact.production_run_id=production.id AND artifact.artifact_type='VIDEO_MASTER' AND artifact.status='READY'
      AND artifact.metadata->>'storageArtifactId'='final-media-video-v1'
    JOIN publication_attempts a ON a.id=NEW.upload_attempt_id AND a.publication_id=p.id AND a.status='CONFIRMED'
      AND a.external_video_id=p.external_video_id AND a.confirmed_channel_id=p.external_channel_id AND a.confirmed_privacy_status='private'
    JOIN youtube_metadata_approvals approval ON approval.id=NEW.approval_id AND approval.workspace_id=p.workspace_id
      AND approval.production_run_id=p.production_run_id AND approval.story_id=p.story_id
    JOIN production_review_decisions review ON review.production_run_id=p.production_run_id AND review.workspace_id=p.workspace_id
      AND review.workflow_run_id=production.workflow_run_id AND review.decision='APPROVE' AND review.quality_control_report IS NOT NULL
      AND review.decision_snapshot#>>'{thumbnailSelection,selectionHash}'=NEW.selection_hash
    JOIN asset_catalog_rights_decisions rights ON rights.decision_id=NEW.publication_rights_id
      AND rights.decision_hash=NEW.publication_rights_hash AND rights.workspace_id=p.workspace_id
      AND rights.channel_profile_id=p.channel_profile_id AND rights.use_purpose='PUBLICATION'
      AND rights.decision_snapshot->>'decision'='ALLOW'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(review.decision_snapshot#>'{thumbnailSelection,candidates}') selected
        WHERE selected->>'variantId'=review.decision_snapshot#>>'{thumbnailSelection,selectedVariantId}'
          AND selected->>'variantIdentity'=review.decision_snapshot#>>'{thumbnailSelection,selectedVariantIdentity}'
          AND selected#>>'{provenance,assetVersionId}'=rights.asset_version_id
          AND selected#>>'{provenance,assetId}'=rights.decision_snapshot->>'assetId'
          AND selected#>>'{provenance,assetSha256}'=rights.decision_snapshot->>'assetSha256'
          AND selected#>'{provenance,useContext}'=rights.use_context_snapshot)
    WHERE p.id=NEW.publication_id)
  THEN RAISE EXCEPTION 'YouTube video details checkpoint scope is invalid'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.phase<>'RESERVED' OR NEW.version<>1 THEN RAISE EXCEPTION 'YouTube video details must begin reserved'; END IF;
  ELSE
    IF OLD.phase IN ('CONFIRMED','BLOCKED') THEN RAISE EXCEPTION 'Terminal YouTube video details are immutable'; END IF;
    IF NEW.publication_id IS DISTINCT FROM OLD.publication_id OR NEW.upload_attempt_id IS DISTINCT FROM OLD.upload_attempt_id
      OR NEW.approval_id IS DISTINCT FROM OLD.approval_id OR NEW.operation_key IS DISTINCT FROM OLD.operation_key
      OR NEW.png_sha256 IS DISTINCT FROM OLD.png_sha256 OR NEW.renderer IS DISTINCT FROM OLD.renderer
      OR NEW.selection_hash IS DISTINCT FROM OLD.selection_hash OR NEW.publication_rights_id IS DISTINCT FROM OLD.publication_rights_id
      OR NEW.publication_rights_hash IS DISTINCT FROM OLD.publication_rights_hash OR NEW.created_at IS DISTINCT FROM OLD.created_at
      OR NEW.updated_at < OLD.updated_at OR NEW.version <> OLD.version + 1
    THEN RAISE EXCEPTION 'YouTube video details identity is immutable'; END IF;
    IF NOT (NEW.phase='BLOCKED'
      OR (OLD.phase='RESERVED' AND NEW.phase='METADATA_DISPATCHED')
      OR (OLD.phase='METADATA_DISPATCHED' AND NEW.phase='METADATA_VERIFIED')
      OR (OLD.phase='METADATA_VERIFIED' AND NEW.phase='THUMBNAIL_DISPATCHED')
      OR (OLD.phase='THUMBNAIL_DISPATCHED' AND NEW.phase='CONFIRMED'))
    THEN RAISE EXCEPTION 'YouTube video details transition is invalid'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER youtube_video_details_checkpoints_consistent BEFORE INSERT OR UPDATE OR DELETE ON youtube_video_details_checkpoints
FOR EACH ROW EXECUTE FUNCTION enforce_youtube_video_details_checkpoint();

CREATE FUNCTION audit_youtube_video_details_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE workspace uuid;
BEGIN
  SELECT workspace_id INTO STRICT workspace FROM publications WHERE id=NEW.publication_id;
  INSERT INTO audit_logs (id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,before_summary,after_summary,created_at)
  VALUES (gen_random_uuid(),workspace,'SYSTEM','youtube-video-details','youtube.video-details.transition','YoutubeVideoDetails',NEW.publication_id::text,
    CASE WHEN TG_OP='INSERT' THEN NULL ELSE jsonb_build_object('phase',OLD.phase,'version',OLD.version) END,
    jsonb_build_object('phase',NEW.phase,'version',NEW.version,'errorCode',NEW.error_code),NEW.updated_at);
  RETURN NEW;
END $$;
CREATE TRIGGER youtube_video_details_checkpoints_audit AFTER INSERT OR UPDATE ON youtube_video_details_checkpoints
FOR EACH ROW EXECUTE FUNCTION audit_youtube_video_details_checkpoint();

CREATE FUNCTION protect_youtube_video_details_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE populated boolean;
BEGIN
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s)',TG_RELID::regclass) INTO populated;
  IF populated THEN RAISE EXCEPTION 'YouTube video details authority is immutable'; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER youtube_metadata_approvals_truncate_guard BEFORE TRUNCATE ON youtube_metadata_approvals
FOR EACH STATEMENT EXECUTE FUNCTION protect_youtube_video_details_truncate();
CREATE TRIGGER youtube_video_details_checkpoints_truncate_guard BEFORE TRUNCATE ON youtube_video_details_checkpoints
FOR EACH STATEMENT EXECUTE FUNCTION protect_youtube_video_details_truncate();
