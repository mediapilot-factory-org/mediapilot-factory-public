-- G05: exact approved initial metadata and explicit visibility, using the existing upload engine.
-- Published private v1 authority, business keys and G03 guards remain in force.
ALTER TABLE publications ADD COLUMN upload_contract_version integer NOT NULL DEFAULT 1
  CHECK(upload_contract_version IN (1,2)),
  ADD COLUMN metadata_approval_id uuid REFERENCES youtube_metadata_approvals(id) ON DELETE RESTRICT;
ALTER TABLE youtube_resumable_upload_sessions ADD COLUMN upload_metadata_hash text
  CHECK(upload_metadata_hash IS NULL OR upload_metadata_hash ~ '^[0-9a-f]{64}$');

CREATE FUNCTION youtube_approved_upload_metadata_hash(approval uuid, content_hash text, privacy text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT encode(sha256(convert_to('['||to_json(approval::text)::text||','||to_json(content_hash)::text||','||to_json(privacy)::text||']','UTF8')),'hex')
$$;
-- Retain the exact installed constraint definitions and G03_DOWN comments for a safe DOWN.
DO $g05$
DECLARE item record; snapshots jsonb:='[]'::jsonb;
BEGIN
 FOR item IN SELECT con.conname,con.conrelid::regclass AS rel,pg_get_constraintdef(con.oid) AS definition,
   obj_description(con.oid,'pg_constraint') AS prior_comment
  FROM pg_constraint con WHERE con.contype='c' AND (
   (con.conrelid='publications'::regclass AND con.conname='publications_privacy_status_check')
   OR (con.conrelid='publication_attempts'::regclass AND pg_get_constraintdef(con.oid) LIKE '%confirmed_privacy_status%private%'))
 LOOP
  snapshots:=snapshots||jsonb_build_array(jsonb_build_object('name',item.conname,'table',item.rel::text,
    'definition',item.definition,'comment',item.prior_comment));
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',item.rel,item.conname);
  IF item.rel='publications'::regclass THEN
   EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK(privacy_status IN (''PRIVATE'',''UNLISTED'',''PUBLIC''))',item.rel,item.conname);
  ELSE
   EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK(google_data_erased_at IS NOT NULL OR (
    (status=''CONFIRMED'' AND external_video_id IS NOT NULL AND confirmed_channel_id IS NOT NULL
     AND confirmed_privacy_status IN (''private'',''unlisted'',''public'') AND finished_at IS NOT NULL AND error_code IS NULL)
    OR (status<>''CONFIRMED'' AND confirmed_channel_id IS NULL AND confirmed_privacy_status IS NULL)))',item.rel,item.conname);
  END IF;
  EXECUTE format('COMMENT ON CONSTRAINT %I ON %s IS %L',item.conname,item.rel,item.prior_comment);
 END LOOP;
 IF jsonb_array_length(snapshots)<>2 THEN RAISE EXCEPTION 'G05 exact prior constraints unavailable'; END IF;
 EXECUTE format('COMMENT ON FUNCTION youtube_approved_upload_metadata_hash(uuid,text,text) IS %L','G05_DOWN:'||snapshots::text);
END $g05$;

CREATE FUNCTION enforce_youtube_approved_publication() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE receipt jsonb;
BEGIN
 IF TG_OP='UPDATE' AND youtube_erasure_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND (NEW.upload_contract_version IS DISTINCT FROM OLD.upload_contract_version
   OR NEW.metadata_approval_id IS DISTINCT FROM OLD.metadata_approval_id)
 THEN RAISE EXCEPTION 'G05 publication approval identity is immutable'; END IF;
 IF NEW.upload_contract_version=1 THEN
  IF NEW.metadata_approval_id IS NOT NULL OR NEW.privacy_status<>'PRIVATE'
  THEN RAISE EXCEPTION 'G05 historical publication remains private v1'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.metadata_approval_id IS NULL THEN RAISE EXCEPTION 'G05 approved metadata is required'; END IF;
 SELECT step.input_ref->'s11PrivateUploadAuthorization' INTO receipt
 FROM production_runs production JOIN workflow_runs workflow ON workflow.id=production.workflow_run_id
   AND workflow.production_run_id=production.id AND workflow.workspace_id=production.workspace_id
   AND workflow.workflow_definition_id='00000000-0000-4000-8000-000000000750'
 JOIN step_runs step ON step.workflow_run_id=workflow.id AND step.step_key='platform.upload' AND step.google_data_erased_at IS NULL
 JOIN youtube_metadata_approvals approval ON approval.id=NEW.metadata_approval_id
   AND approval.workspace_id=NEW.workspace_id AND approval.production_run_id=production.id AND approval.story_id=NEW.story_id
   AND approval.approval_snapshot#>>'{metadata,title}'=NEW.title
   AND approval.approval_snapshot#>>'{metadata,description}'=NEW.description
   AND approval.approved_at<=(step.input_ref#>>'{s11PrivateUploadAuthorization,authorizedAt}')::timestamptz
 JOIN artifacts artifact ON artifact.id=NEW.artifact_id AND artifact.workspace_id=NEW.workspace_id
   AND artifact.production_run_id=production.id AND artifact.metadata->>'scriptVersionId'=approval.script_version_id::text
 JOIN step_runs script_review ON script_review.workflow_run_id=workflow.id AND script_review.step_key='review.script'
   AND script_review.status='SUCCEEDED' AND script_review.output_ref->>'scriptVersionId'=approval.script_version_id::text
   AND script_review.output_ref->>'outputHash'=approval.script_output_hash
 JOIN audit_logs audit ON audit.workspace_id=NEW.workspace_id AND audit.resource_type='STEP_RUN'
   AND audit.resource_id=step.id::text AND audit.actor_type='USER' AND audit.action='YOUTUBE_UPLOAD_V2_AUTHORIZED'
   AND audit.after_summary=step.input_ref->'s11PrivateUploadAuthorization'
   AND audit.actor_id=step.input_ref#>>'{s11PrivateUploadAuthorization,authorizedBy}'
 WHERE production.id=NEW.production_run_id AND production.workspace_id=NEW.workspace_id
   AND production.story_id=NEW.story_id AND production.channel_profile_id=NEW.channel_profile_id
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,schemaVersion}'='s11-upload-authorization.v2'
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,metadataApprovalId}'=approval.id::text
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,metadataApprovalHash}'=approval.content_hash
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,workspaceId}'=NEW.workspace_id::text
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,productionRunId}'=production.id::text
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,workflowRunId}'=workflow.id::text
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,stepRunId}'=step.id::text
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,channelProfileId}'=NEW.channel_profile_id::text
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,storyId}'=NEW.story_id::text
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,platformConnectionId}'=NEW.platform_connection_id::text
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,externalChannelId}'=NEW.external_channel_id
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,artifactId}'=NEW.artifact_id::text
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,artifactSha256}'=artifact.sha256
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,privacyStatus}'=lower(NEW.privacy_status)
   AND step.input_ref#>>'{s11PrivateUploadAuthorization,operationConsent}'='UPLOAD_EXACT_APPROVED_VIDEO'
   AND step.input_ref#>'{s11PrivateUploadAuthorization,nonPrivateAuthorization}'=to_jsonb(NEW.privacy_status<>'PRIVATE');
 IF receipt IS NULL OR char_length(NEW.title) NOT BETWEEN 1 AND 100 OR octet_length(NEW.description)>5000
 THEN RAISE EXCEPTION 'G05 exact approved upload scope is invalid'; END IF;
 IF NEW.privacy_status<>'PRIVATE' AND NOT EXISTS(
   SELECT 1 FROM publications prior JOIN publication_attempts attempt ON attempt.publication_id=prior.id
     AND attempt.status='CONFIRMED' AND attempt.confirmed_privacy_status='private'
     AND attempt.confirmed_channel_id=prior.external_channel_id AND attempt.external_video_id=prior.external_video_id
     AND attempt.finished_at<=(receipt->>'authorizedAt')::timestamptz
   JOIN youtube_resumable_upload_sessions transport ON transport.id=attempt.resumable_session_ref
     AND transport.status='COMPLETED' AND transport.external_video_id=attempt.external_video_id
   JOIN audit_logs proof ON proof.workspace_id=prior.workspace_id AND proof.resource_type='PUBLICATION_ATTEMPT'
     AND proof.resource_id=attempt.id::text AND proof.action='YOUTUBE_SYNTHETIC_DISCLOSURE_VERIFIED'
     AND proof.after_summary->>'schemaVersion'='youtube-synthetic-disclosure-verification.v1'
     AND proof.after_summary->>'videoId'=attempt.external_video_id AND proof.after_summary->>'channelId'=prior.external_channel_id
     AND proof.after_summary->>'privacyStatus'='private'
   WHERE prior.workspace_id=NEW.workspace_id AND prior.channel_profile_id=NEW.channel_profile_id
     AND prior.external_channel_id=NEW.external_channel_id AND prior.production_run_id<>NEW.production_run_id
     AND prior.privacy_status='PRIVATE' AND prior.google_data_erased_at IS NULL
     AND attempt.google_data_erased_at IS NULL AND transport.google_data_erased_at IS NULL)
 THEN RAISE EXCEPTION 'G05 first S11 pilot must be private'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER g05_publication_approval BEFORE INSERT OR UPDATE ON publications
FOR EACH ROW EXECUTE FUNCTION enforce_youtube_approved_publication();

CREATE FUNCTION enforce_youtube_approved_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND youtube_erasure_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.upload_metadata_hash IS DISTINCT FROM OLD.upload_metadata_hash
 THEN RAISE EXCEPTION 'G05 transport metadata identity is immutable'; END IF;
 IF NEW.upload_metadata_hash IS NULL THEN
  IF EXISTS(SELECT 1 FROM step_runs step JOIN workflow_runs workflow ON workflow.id=step.workflow_run_id
    WHERE step.id=NEW.step_run_id AND workflow.workflow_definition_id='00000000-0000-4000-8000-000000000750')
  THEN RAISE EXCEPTION 'G05 v2 transport requires approved metadata'; END IF;
  RETURN NEW;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM publication_attempts attempt JOIN publications publication ON publication.id=attempt.publication_id
   AND publication.upload_contract_version=2 AND publication.workspace_id=NEW.workspace_id
   AND publication.production_run_id=NEW.production_run_id AND publication.artifact_id=NEW.artifact_id
   AND publication.platform_connection_id=NEW.platform_connection_id AND publication.google_data_erased_at IS NULL
  JOIN youtube_metadata_approvals approval ON approval.id=publication.metadata_approval_id
  WHERE attempt.step_run_id=NEW.step_run_id AND attempt.google_data_erased_at IS NULL
    AND NEW.upload_metadata_hash=youtube_approved_upload_metadata_hash(approval.id,approval.content_hash,lower(publication.privacy_status)))
 THEN RAISE EXCEPTION 'G05 transport approved metadata scope is invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER g05_transport_metadata BEFORE INSERT OR UPDATE ON youtube_resumable_upload_sessions
FOR EACH ROW EXECUTE FUNCTION enforce_youtube_approved_session();

CREATE FUNCTION enforce_youtube_approved_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE publication publications%ROWTYPE;
BEGIN
 IF TG_OP='UPDATE' AND youtube_erasure_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW)) THEN RETURN NEW; END IF;
 SELECT * INTO STRICT publication FROM publications WHERE id=NEW.publication_id;
 IF NEW.status='CONFIRMED' AND NEW.confirmed_privacy_status IS DISTINCT FROM lower(publication.privacy_status)
 THEN RAISE EXCEPTION 'G05 confirmation visibility differs from authorization'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER g05_attempt_visibility BEFORE INSERT OR UPDATE ON publication_attempts
FOR EACH ROW EXECUTE FUNCTION enforce_youtube_approved_confirmation();
