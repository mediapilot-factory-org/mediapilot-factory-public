-- ADR-021 §15.3 / Owner GO #157. No production execution is authorized by this file.
CREATE TABLE youtube_data_erasure_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
 channel_profile_id uuid NOT NULL,
 platform_connection_id uuid NOT NULL UNIQUE REFERENCES platform_connections(id) ON DELETE RESTRICT,
 requested_by uuid REFERENCES users(id) ON DELETE RESTRICT,
 reason text NOT NULL CHECK(reason IN ('USER_WITHDRAWAL','USER_DELETION','EXTERNAL_REVOCATION','POLICY_EXPIRY')),
 effective_at timestamptz NOT NULL,
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 deadline_at timestamptz NOT NULL,
 revocation_status text NOT NULL DEFAULT 'PENDING' CHECK(revocation_status IN ('PENDING','CONFIRMED','UNKNOWN','NOT_REQUIRED')),
 local_erased_at timestamptz,
 erasure_txid bigint,
 FOREIGN KEY(channel_profile_id,workspace_id) REFERENCES channel_profiles(id,workspace_id) ON DELETE RESTRICT,
 CHECK(effective_at<=requested_at),
 CHECK(deadline_at<=effective_at+CASE reason WHEN 'EXTERNAL_REVOCATION' THEN interval '720 hours' WHEN 'POLICY_EXPIRY' THEN interval '0 hours' ELSE interval '168 hours' END),
 CHECK((local_erased_at IS NULL AND erasure_txid IS NULL) OR (local_erased_at IS NOT NULL AND erasure_txid IS NOT NULL))
);
CREATE TABLE youtube_analytics_authorizations (
 publication_id uuid PRIMARY KEY REFERENCES publications(id) ON DELETE RESTRICT,
 consented_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 consented_at timestamptz NOT NULL,
 purpose text NOT NULL CHECK(btrim(purpose)<>''),
 policy_reference text NOT NULL CHECK(btrim(policy_reference)<>''),
 checked_at timestamptz,
 invalid_at timestamptz,
 CHECK(checked_at IS NULL OR checked_at>=consented_at)
);
-- Existing rows gain no consent or remote-verification assertion.
ALTER TABLE platform_connections ADD COLUMN google_data_erased_at timestamptz;
ALTER TABLE platform_connections ALTER COLUMN external_channel_id DROP NOT NULL;
ALTER TABLE platform_connections ADD CONSTRAINT g03_platform_connections_external_channel_i_live CHECK(google_data_erased_at IS NOT NULL OR external_channel_id IS NOT NULL);
ALTER TABLE platform_connections ALTER COLUMN access_token_ciphertext DROP NOT NULL;
ALTER TABLE platform_connections ADD CONSTRAINT g03_platform_connections_access_token_ciphe_live CHECK(google_data_erased_at IS NOT NULL OR access_token_ciphertext IS NOT NULL);
ALTER TABLE platform_connections ADD CONSTRAINT g03_platform_connections_erased_shape CHECK(google_data_erased_at IS NULL OR (external_channel_id IS NULL AND external_account_hint IS NULL AND access_token_ciphertext IS NULL AND access_token_key_version IS NULL AND access_token_iv IS NULL AND access_token_auth_tag IS NULL AND refresh_token_ciphertext IS NULL AND refresh_token_key_version IS NULL AND refresh_token_iv IS NULL AND refresh_token_auth_tag IS NULL AND scopes='[]'::jsonb AND token_expires_at IS NULL AND last_verified_at IS NULL) IS TRUE);
ALTER TABLE publications ADD COLUMN google_data_erased_at timestamptz;
ALTER TABLE publications ALTER COLUMN external_channel_id DROP NOT NULL;
ALTER TABLE publications ADD CONSTRAINT g03_publications_external_channel_i_live CHECK(google_data_erased_at IS NOT NULL OR external_channel_id IS NOT NULL);
ALTER TABLE publications ADD CONSTRAINT g03_publications_erased_shape CHECK(google_data_erased_at IS NULL OR (external_channel_id IS NULL AND external_video_id IS NULL) IS TRUE);
ALTER TABLE publication_attempts ADD COLUMN google_data_erased_at timestamptz;
ALTER TABLE publication_attempts ALTER COLUMN idempotency_key DROP NOT NULL;
ALTER TABLE publication_attempts ADD CONSTRAINT g03_publication_attempts_idempotency_key_live CHECK(google_data_erased_at IS NOT NULL OR idempotency_key IS NOT NULL);
ALTER TABLE publication_attempts ADD CONSTRAINT g03_publication_attempts_erased_shape CHECK(google_data_erased_at IS NULL OR (external_video_id IS NULL AND confirmed_channel_id IS NULL AND confirmed_privacy_status IS NULL AND idempotency_key IS NULL) IS TRUE);
ALTER TABLE youtube_resumable_upload_sessions ADD COLUMN google_data_erased_at timestamptz;
ALTER TABLE youtube_resumable_upload_sessions ADD CONSTRAINT g03_youtube_resumable_upload_sessions_erased_shape CHECK(google_data_erased_at IS NULL OR (session_uri_ciphertext IS NULL AND session_uri_key_version IS NULL AND session_uri_iv IS NULL AND session_uri_auth_tag IS NULL AND external_video_id IS NULL) IS TRUE);
ALTER TABLE youtube_video_details_checkpoints ADD COLUMN google_data_erased_at timestamptz;
ALTER TABLE youtube_video_details_checkpoints ALTER COLUMN operation_key DROP NOT NULL;
ALTER TABLE youtube_video_details_checkpoints ADD CONSTRAINT g03_youtube_video_detail_operation_key_live CHECK(google_data_erased_at IS NOT NULL OR operation_key IS NOT NULL);
ALTER TABLE youtube_video_details_checkpoints ADD CONSTRAINT g03_youtube_video_details_checkpoints_erased_shape CHECK(google_data_erased_at IS NULL OR (operation_key IS NULL) IS TRUE);
ALTER TABLE provider_runs ADD COLUMN google_data_erased_at timestamptz;
ALTER TABLE provider_runs ALTER COLUMN request_fingerprint DROP NOT NULL;
ALTER TABLE provider_runs ADD CONSTRAINT g03_provider_runs_request_fingerprin_live CHECK(google_data_erased_at IS NOT NULL OR request_fingerprint IS NOT NULL);
ALTER TABLE provider_runs ADD CONSTRAINT g03_provider_runs_erased_shape CHECK(google_data_erased_at IS NULL OR (request_fingerprint IS NULL AND (metadata='{}'::jsonb OR (
 metadata=jsonb_build_object('publicationId',metadata->'publicationId','captureDate',metadata->'captureDate')
 AND jsonb_typeof(metadata->'publicationId')='string' AND (metadata->>'publicationId') ~ '^[0-9a-f-]{36}$'
 AND jsonb_typeof(metadata->'captureDate')='string' AND (metadata->>'captureDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
 ) IS TRUE) AND external_request_id IS NULL) IS TRUE);
ALTER TABLE step_runs ADD COLUMN google_data_erased_at timestamptz;
ALTER TABLE step_runs ADD CONSTRAINT g03_step_runs_erased_shape CHECK(google_data_erased_at IS NULL OR (input_ref IS NULL AND output_ref IS NULL AND error_details IS NULL) IS TRUE);
ALTER TABLE youtube_analytics_collections ADD COLUMN google_data_erased_at timestamptz;
ALTER TABLE step_runs ADD COLUMN google_data_erasure_request_id uuid REFERENCES youtube_data_erasure_requests(id) ON DELETE RESTRICT,
 ADD CONSTRAINT g03_step_erasure_binding CHECK((google_data_erased_at IS NULL AND google_data_erasure_request_id IS NULL) OR (google_data_erased_at IS NOT NULL AND google_data_erasure_request_id IS NOT NULL));
ALTER TABLE provider_runs ADD COLUMN google_data_erasure_request_id uuid REFERENCES youtube_data_erasure_requests(id) ON DELETE RESTRICT,
 ADD CONSTRAINT g03_provider_erasure_binding CHECK(google_data_erased_at IS NOT NULL OR google_data_erasure_request_id IS NULL);
-- Wrap only checks involving Google fields. Exact prior definitions are comments on
-- the same constraints for the pre-erasure DOWN; no business data is retained there.
DO $g03$
DECLARE c record; definition text;
BEGIN
 FOR c IN SELECT con.oid,con.conname,con.conrelid::regclass AS rel,pg_get_constraintdef(con.oid) AS def
  FROM pg_constraint con WHERE con.contype='c'
  AND con.conrelid IN ('platform_connections'::regclass,'publications'::regclass,'publication_attempts'::regclass,
    'youtube_resumable_upload_sessions'::regclass,'youtube_video_details_checkpoints'::regclass,'provider_runs'::regclass)
  AND con.conname NOT LIKE 'g03_%'
  AND pg_get_constraintdef(con.oid) ~ '(external_channel_id|external_video_id|confirmed_channel_id|confirmed_privacy_status|access_token_ciphertext|access_token_key_version|refresh_token_ciphertext|session_uri_ciphertext|idempotency_key|operation_key|request_fingerprint)'
 LOOP
  definition:=c.def;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',c.rel,c.conname);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (google_data_erased_at IS NOT NULL OR (%s))',c.rel,c.conname,substring(definition from 8 for length(definition)-8));
  EXECUTE format('COMMENT ON CONSTRAINT %I ON %s IS %L',c.conname,c.rel,'G03_DOWN:'||definition);
 END LOOP;
END $g03$;

CREATE FUNCTION youtube_erasure_transition(tab text, prior jsonb, replacement jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE connection_id uuid; fields text[]; request youtube_data_erasure_requests%ROWTYPE; permitted boolean;
BEGIN
 CASE tab
 WHEN 'platform_connections' THEN connection_id:=(prior->>'id')::uuid; fields:=ARRAY['external_channel_id','external_account_hint','access_token_ciphertext','access_token_key_version','access_token_iv','access_token_auth_tag','refresh_token_ciphertext','refresh_token_key_version','refresh_token_iv','refresh_token_auth_tag','scopes','token_expires_at','last_verified_at'];
 WHEN 'publications' THEN connection_id:=(prior->>'platform_connection_id')::uuid; fields:=ARRAY['external_channel_id','external_video_id'];
 WHEN 'youtube_resumable_upload_sessions' THEN connection_id:=(prior->>'platform_connection_id')::uuid; fields:=ARRAY['session_uri_ciphertext','session_uri_key_version','session_uri_iv','session_uri_auth_tag','external_video_id'];
 WHEN 'publication_attempts' THEN SELECT platform_connection_id INTO connection_id FROM publications WHERE id=(prior->>'publication_id')::uuid; fields:=ARRAY['external_video_id','confirmed_channel_id','confirmed_privacy_status','idempotency_key'];
 WHEN 'youtube_video_details_checkpoints' THEN SELECT platform_connection_id INTO connection_id FROM publications WHERE id=(prior->>'publication_id')::uuid; fields:=ARRAY['operation_key'];
 WHEN 'provider_runs' THEN
  IF prior->>'provider_type'<>'PLATFORM' OR prior->>'operation'<>'youtube.analytics.collect' THEN RETURN false; END IF;
  SELECT p.platform_connection_id INTO connection_id FROM publications p
   WHERE p.id=(prior#>>'{metadata,publicationId}')::uuid AND p.workspace_id=(prior->>'workspace_id')::uuid;
  IF connection_id IS NULL THEN SELECT p.platform_connection_id INTO connection_id FROM youtube_analytics_collections c
   JOIN publications p ON p.id=c.publication_id WHERE c.provider_run_id=(prior->>'id')::uuid; END IF;
  fields:=ARRAY['request_fingerprint','metadata','external_request_id'];
  -- Old request copies are unnecessary for idempotence; retain only internal
  -- publication/date binding, including traces superseded during stale recovery.
  IF replacement IS NOT NULL AND prior->>'google_data_erased_at' IS NULL
    AND replacement->>'google_data_erasure_request_id' IS NULL
    AND (replacement->>'google_data_erased_at')::timestamptz<=clock_timestamp()
    AND EXISTS(SELECT 1 FROM youtube_analytics_collections c JOIN publications p ON p.id=c.publication_id
      WHERE (c.provider_run_id=(prior->>'id')::uuid OR (p.id::text=prior#>>'{metadata,publicationId}'
       AND c.capture_date::text=prior#>>'{metadata,captureDate}' AND c.workspace_id::text=prior->>'workspace_id'))
       AND p.platform_connection_id=connection_id AND p.workspace_id::text=prior->>'workspace_id'
       AND replacement->'metadata'=jsonb_build_object('publicationId',p.id::text,'captureDate',c.capture_date::text)
       AND ((prior->>'started_at')::timestamptz+interval '720 hours'<=clock_timestamp()
        OR EXISTS(SELECT 1 FROM analytics_snapshots s WHERE s.collection_id=c.id
          AND s.captured_at+interval '2160 hours'<=clock_timestamp())))
  THEN RETURN (prior-(fields||ARRAY['google_data_erased_at','google_data_erasure_request_id']))
    IS NOT DISTINCT FROM (replacement-(fields||ARRAY['google_data_erased_at','google_data_erasure_request_id'])); END IF;
 WHEN 'step_runs' THEN
  SELECT p.platform_connection_id INTO connection_id FROM publications p
   JOIN production_runs production ON production.id=p.production_run_id
   WHERE production.workflow_run_id=(prior->>'workflow_run_id')::uuid;
  IF connection_id IS NULL THEN SELECT platform_connection_id INTO connection_id FROM youtube_resumable_upload_sessions
   WHERE step_run_id=(prior->>'id')::uuid; END IF;
  IF connection_id IS NULL THEN connection_id:=(prior#>>'{input_ref,s11PrivateUploadAuthorization,platformConnectionId}')::uuid; END IF;
  IF prior->>'step_key' NOT IN ('platform.upload','platform.publish','platform.video_details') THEN RETURN false; END IF;
  fields:=ARRAY['input_ref','output_ref','error_details'];
 WHEN 'youtube_analytics_collections' THEN
  IF replacement IS NULL OR prior->>'google_data_erased_at' IS NOT NULL THEN RETURN false; END IF;
  IF (prior-'google_data_erased_at') IS DISTINCT FROM (replacement-'google_data_erased_at') THEN RETURN false; END IF;
  SELECT platform_connection_id INTO connection_id FROM publications WHERE id=(prior->>'publication_id')::uuid;
  SELECT EXISTS(SELECT 1 FROM analytics_snapshots s WHERE s.collection_id=(prior->>'id')::uuid
   AND s.captured_at+interval '2160 hours'<=clock_timestamp()) INTO permitted;
  IF permitted AND (replacement->>'google_data_erased_at')::timestamptz<=clock_timestamp() THEN RETURN true; END IF;
  fields:=ARRAY[]::text[];
 WHEN 'analytics_snapshots' THEN
  IF replacement IS NOT NULL THEN RETURN false; END IF;
  RETURN EXISTS(SELECT 1 FROM youtube_analytics_collections c JOIN publications p ON p.id=c.publication_id
    WHERE c.id=(prior->>'collection_id')::uuid AND c.google_data_erased_at IS NOT NULL
    AND ( (prior->>'captured_at')::timestamptz+interval '2160 hours'<=clock_timestamp()
      OR EXISTS(SELECT 1 FROM youtube_data_erasure_requests r WHERE r.platform_connection_id=p.platform_connection_id
        AND r.local_erased_at IS NOT NULL AND r.erasure_txid=txid_current())));
 ELSE RETURN false;
 END CASE;
 IF replacement IS NULL OR prior->>'google_data_erased_at' IS NOT NULL THEN RETURN false; END IF;
 SELECT * INTO request FROM youtube_data_erasure_requests
  WHERE platform_connection_id=connection_id AND local_erased_at IS NOT NULL AND erasure_txid=txid_current();
 IF NOT FOUND OR (replacement->>'google_data_erased_at')::timestamptz IS DISTINCT FROM request.local_erased_at THEN RETURN false; END IF;
 IF tab IN ('step_runs','provider_runs') THEN
  IF replacement->>'google_data_erasure_request_id' IS DISTINCT FROM request.id::text THEN RETURN false; END IF;
  fields:=fields||ARRAY['google_data_erasure_request_id'];
 END IF;
 RETURN ((prior-(fields||ARRAY['google_data_erased_at'])) IS NOT DISTINCT FROM
         (replacement-(fields||ARRAY['google_data_erased_at'])));
END $$;

-- Add one narrowly scoped early branch; unchanged original guards still run for
-- every normal write. Their exact definitions are retained as schema comments.
DO $g03$
DECLARE name text; definition text; injected text;
BEGIN
 FOREACH name IN ARRAY ARRAY['enforce_publication_identity','enforce_publication_attempt','enforce_youtube_resumable_upload_session',
 'enforce_youtube_video_details_checkpoint','enforce_youtube_analytics_collection','enforce_analytics_snapshot',
 'protect_provider_run','protect_final_step_run']
 LOOP
  definition:=pg_get_functiondef((name||'()')::regprocedure);
  injected:=regexp_replace(definition,'\mBEGIN\M',
   'BEGIN
  IF youtube_erasure_transition(TG_TABLE_NAME,to_jsonb(OLD),CASE WHEN TG_OP=''DELETE'' THEN NULL ELSE to_jsonb(NEW) END) THEN
    IF TG_OP=''DELETE'' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;');
  IF injected=definition THEN RAISE EXCEPTION 'G03 expected trigger body missing'; END IF;
  EXECUTE injected;
  EXECUTE format('COMMENT ON FUNCTION %I() IS %L',name,'G03_DOWN:'||definition);
 END LOOP;
 -- Privacy is not a transport/metadata state transition.
 FOREACH name IN ARRAY ARRAY['checkpoint_publication_transport','audit_publication_attempt','audit_youtube_video_details_checkpoint'] LOOP
  definition:=pg_get_functiondef((name||'()')::regprocedure);
  injected:=regexp_replace(definition,'\mBEGIN\M','BEGIN
  IF NEW.google_data_erased_at IS NOT NULL THEN RETURN NEW; END IF;');
  EXECUTE injected;
  EXECUTE format('COMMENT ON FUNCTION %I() IS %L',name,'G03_DOWN:'||definition);
 END LOOP;
END $g03$;

CREATE FUNCTION protect_youtube_erased_row() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE connection_id uuid;
BEGIN
 IF TG_OP='DELETE' THEN
  IF OLD.google_data_erased_at IS NOT NULL THEN RAISE EXCEPTION 'G03 internal replay fences cannot be deleted'; END IF;
  IF TG_TABLE_NAME='step_runs' AND to_jsonb(OLD)->>'step_key' NOT IN ('platform.upload','platform.publish','platform.video_details') THEN RETURN OLD; END IF;
  IF TG_TABLE_NAME='platform_connections' THEN connection_id:=(to_jsonb(OLD)->>'id')::uuid;
  ELSIF TG_TABLE_NAME IN ('publications','youtube_resumable_upload_sessions') THEN connection_id:=(to_jsonb(OLD)->>'platform_connection_id')::uuid;
  ELSIF TG_TABLE_NAME IN ('publication_attempts','youtube_video_details_checkpoints') THEN
   SELECT platform_connection_id INTO connection_id FROM publications WHERE id=(to_jsonb(OLD)->>'publication_id')::uuid;
  ELSIF TG_TABLE_NAME='step_runs' THEN connection_id:=(to_jsonb(OLD)#>>'{input_ref,s11PrivateUploadAuthorization,platformConnectionId}')::uuid;
  END IF;
  IF EXISTS(SELECT 1 FROM youtube_data_erasure_requests r WHERE r.platform_connection_id=connection_id)
   THEN RAISE EXCEPTION 'G03 requested replay fences cannot be deleted'; END IF;
  RETURN OLD;
 END IF;
 IF TG_OP='UPDATE' AND OLD.google_data_erased_at IS NOT NULL THEN RAISE EXCEPTION 'G03 erased evidence cannot be changed or restored'; END IF;
 IF NEW.google_data_erased_at IS NOT NULL THEN
  IF TG_OP<>'UPDATE' OR NOT youtube_erasure_transition(TG_TABLE_NAME,to_jsonb(OLD),to_jsonb(NEW))
   THEN RAISE EXCEPTION 'G03 unauthorized erasure transition'; END IF;
  RETURN NEW;
 END IF;
 IF TG_TABLE_NAME='platform_connections' THEN
  IF EXISTS(SELECT 1 FROM youtube_data_erasure_requests r WHERE r.platform_connection_id=NEW.id)
    AND (NEW.status<>'REVOKED' OR (TG_OP='UPDATE' AND
      (to_jsonb(NEW)-ARRAY['status','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','updated_at'])))
   THEN RAISE EXCEPTION 'G03 withdrawn connection is fenced'; END IF;
 ELSIF TG_TABLE_NAME IN ('publications','youtube_resumable_upload_sessions') THEN
  connection_id:=(to_jsonb(NEW)->>'platform_connection_id')::uuid;
  IF EXISTS(SELECT 1 FROM youtube_data_erasure_requests r WHERE r.platform_connection_id=connection_id)
   THEN RAISE EXCEPTION 'G03 withdrawn publication transport is fenced'; END IF;
 END IF;
 IF TG_TABLE_NAME IN ('publication_attempts','youtube_video_details_checkpoints') THEN
  SELECT p.platform_connection_id INTO connection_id FROM publications p WHERE p.id=(to_jsonb(NEW)->>'publication_id')::uuid;
 ELSIF TG_TABLE_NAME='step_runs' THEN
  connection_id:=(to_jsonb(NEW)#>>'{input_ref,s11PrivateUploadAuthorization,platformConnectionId}')::uuid;
 ELSIF TG_TABLE_NAME='provider_runs' AND to_jsonb(NEW)->>'provider_type'='PLATFORM' AND to_jsonb(NEW)->>'operation'='youtube.analytics.collect' THEN
  SELECT p.platform_connection_id INTO connection_id FROM publications p WHERE p.id::text=to_jsonb(NEW)#>>'{metadata,publicationId}';
 END IF;
 IF connection_id IS NOT NULL AND EXISTS(SELECT 1 FROM youtube_data_erasure_requests r WHERE r.platform_connection_id=connection_id)
 THEN RAISE EXCEPTION 'G03 withdrawn operation is fenced'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER g03_platform_connections_fence BEFORE INSERT OR UPDATE OR DELETE ON platform_connections FOR EACH ROW EXECUTE FUNCTION protect_youtube_erased_row();
CREATE TRIGGER g03_publications_fence BEFORE INSERT OR UPDATE OR DELETE ON publications FOR EACH ROW EXECUTE FUNCTION protect_youtube_erased_row();
CREATE TRIGGER g03_publication_attempts_fence BEFORE INSERT OR UPDATE OR DELETE ON publication_attempts FOR EACH ROW EXECUTE FUNCTION protect_youtube_erased_row();
CREATE TRIGGER g03_youtube_resumable_upload_sessions_fence BEFORE INSERT OR UPDATE OR DELETE ON youtube_resumable_upload_sessions FOR EACH ROW EXECUTE FUNCTION protect_youtube_erased_row();
CREATE TRIGGER g03_youtube_video_details_checkpoints_fence BEFORE INSERT OR UPDATE OR DELETE ON youtube_video_details_checkpoints FOR EACH ROW EXECUTE FUNCTION protect_youtube_erased_row();
CREATE TRIGGER g03_provider_runs_fence BEFORE INSERT OR UPDATE OR DELETE ON provider_runs FOR EACH ROW EXECUTE FUNCTION protect_youtube_erased_row();
CREATE TRIGGER g03_step_runs_fence BEFORE INSERT OR UPDATE OR DELETE ON step_runs FOR EACH ROW EXECUTE FUNCTION protect_youtube_erased_row();
CREATE TRIGGER g03_youtube_analytics_collections_fence BEFORE UPDATE OR DELETE ON youtube_analytics_collections FOR EACH ROW EXECUTE FUNCTION protect_youtube_erased_row();

CREATE FUNCTION youtube_data_erasure_due(w uuid,ch uuid,connection uuid,at timestamptz DEFAULT clock_timestamp(),include_fence boolean DEFAULT true)
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM platform_connections c WHERE c.id=connection AND c.workspace_id=w AND c.channel_profile_id=ch
  AND c.google_data_erased_at IS NULL AND (
    EXISTS(SELECT 1 FROM provider_runs provider JOIN publications p ON p.workspace_id=provider.workspace_id
      AND p.id::text=provider.metadata->>'publicationId'
      WHERE p.platform_connection_id=c.id AND provider.provider_type='PLATFORM' AND provider.operation='youtube.analytics.collect'
       AND provider.google_data_erased_at IS NULL AND provider.started_at+interval '720 hours'<=at)
    OR EXISTS(SELECT 1 FROM youtube_resumable_upload_sessions transport WHERE transport.platform_connection_id=c.id
       AND (transport.session_uri_ciphertext IS NOT NULL OR transport.external_video_id IS NOT NULL) AND transport.created_at+interval '720 hours'<=at)
     OR EXISTS(SELECT 1 FROM publication_attempts attempt JOIN publications p ON p.id=attempt.publication_id
       WHERE p.platform_connection_id=c.id AND (attempt.external_video_id IS NOT NULL OR attempt.confirmed_privacy_status IS NOT NULL)
        AND COALESCE(attempt.finished_at,attempt.started_at)+interval '720 hours'<=at)
     OR EXISTS(SELECT 1 FROM step_runs step WHERE (step.input_ref#>>'{s11PrivateUploadAuthorization,platformConnectionId}'=c.id::text
        OR EXISTS(SELECT 1 FROM youtube_resumable_upload_sessions transport WHERE transport.platform_connection_id=c.id AND transport.step_run_id=step.id))
       AND (step.input_ref IS NOT NULL OR step.output_ref IS NOT NULL OR step.error_details IS NOT NULL)
       AND step.created_at+interval '720 hours'<=at)
     OR EXISTS(SELECT 1 FROM audit_logs audit WHERE audit.workspace_id=c.workspace_id
       AND audit.created_at+interval '720 hours'<=at
       AND (audit.action LIKE 'YOUTUBE_%' OR audit.action LIKE 'S11_PRIVATE_UPLOAD_%' OR audit.action LIKE 'youtube.%')
       AND audit.action NOT IN ('YOUTUBE_DATA_ERASURE_REQUESTED','YOUTUBE_DATA_ERASED_LOCALLY','YOUTUBE_REVOCATION_RECORDED','YOUTUBE_ANALYTICS_CAPTURED')
       AND (audit.resource_id=c.id::text
        OR EXISTS(SELECT 1 FROM publications p WHERE p.platform_connection_id=c.id AND audit.resource_id=p.id::text)
        OR EXISTS(SELECT 1 FROM publication_attempts attempt JOIN publications p ON p.id=attempt.publication_id
          WHERE p.platform_connection_id=c.id AND audit.resource_id=attempt.id::text)
        OR EXISTS(SELECT 1 FROM youtube_resumable_upload_sessions transport WHERE transport.platform_connection_id=c.id AND audit.resource_id=transport.id::text)
        OR EXISTS(SELECT 1 FROM step_runs step WHERE (step.input_ref#>>'{s11PrivateUploadAuthorization,platformConnectionId}'=c.id::text
           OR EXISTS(SELECT 1 FROM youtube_resumable_upload_sessions transport WHERE transport.platform_connection_id=c.id AND transport.step_run_id=step.id))
          AND audit.resource_id=step.id::text)))
    OR (include_fence AND (c.status IN ('REVOKED','ERROR') OR EXISTS(SELECT 1 FROM youtube_data_erasure_requests request WHERE request.platform_connection_id=c.id
      AND (request.revocation_status<>'PENDING' OR request.deadline_at<=at))))
    OR EXISTS(SELECT 1 FROM publications p JOIN youtube_analytics_authorizations a ON a.publication_id=p.id
      WHERE p.platform_connection_id=c.id AND a.invalid_at IS NOT NULL)
    OR EXISTS(SELECT 1 FROM publications p JOIN analytics_snapshots snapshot ON snapshot.publication_id=p.id
      LEFT JOIN youtube_analytics_authorizations analytics_consent ON analytics_consent.publication_id=p.id
      WHERE p.platform_connection_id=c.id AND analytics_consent.publication_id IS NULL)
    OR EXISTS(SELECT 1 FROM publications p LEFT JOIN youtube_analytics_authorizations a ON a.publication_id=p.id
      WHERE p.platform_connection_id=c.id AND COALESCE(a.checked_at,a.consented_at,p.created_at)+interval '720 hours'<=at)
    OR (COALESCE(c.last_verified_at,c.created_at)+interval '720 hours'<=at
      AND NOT EXISTS(SELECT 1 FROM publications p WHERE p.platform_connection_id=c.id))
  ))
$$;

CREATE FUNCTION request_youtube_data_erasure(w uuid,ch uuid,connection uuid,actor uuid,why text,effective timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE receipt uuid; at timestamptz:=clock_timestamp(); limit_at timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('mediapilot_factory_migrations',0));
 IF why NOT IN ('USER_WITHDRAWAL','USER_DELETION','EXTERNAL_REVOCATION','POLICY_EXPIRY') OR effective IS NULL OR effective>at
   THEN RAISE EXCEPTION 'G03 invalid erasure request'; END IF;
 IF why='POLICY_EXPIRY' THEN
  IF actor IS NOT NULL OR NOT youtube_data_erasure_due(w,ch,connection,at)
   THEN RAISE EXCEPTION 'G03 policy erasure is not due'; END IF;
 ELSIF NOT EXISTS(SELECT 1 FROM workspace_memberships m JOIN users u ON u.id=m.user_id AND u.status='ACTIVE'
   JOIN workspaces workspace ON workspace.id=m.workspace_id AND workspace.status='ACTIVE'
   WHERE m.workspace_id=w AND m.user_id=actor AND m.role='OWNER')
   THEN RAISE EXCEPTION 'G03 erasure requires the authenticated Workspace OWNER'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('youtube-authorized-data.v1:'||connection::text,0));
 PERFORM 1 FROM platform_connections WHERE id=connection AND workspace_id=w AND channel_profile_id=ch FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'G03 erasure scope is invalid'; END IF;
 IF why='POLICY_EXPIRY' THEN
  -- A system policy replay must not manufacture an immediate deadline and
  -- bypass the explicit pending Google revocation barrier.
  SELECT id INTO receipt FROM youtube_data_erasure_requests
   WHERE platform_connection_id=connection AND reason='USER_WITHDRAWAL'
    AND local_erased_at IS NULL AND revocation_status='PENDING' AND deadline_at>clock_timestamp() FOR UPDATE;
  IF FOUND AND NOT youtube_data_erasure_due(w,ch,connection,clock_timestamp(),false) THEN RETURN receipt; END IF;
 END IF;
 limit_at:=effective+CASE why WHEN 'EXTERNAL_REVOCATION' THEN interval '720 hours' WHEN 'POLICY_EXPIRY' THEN interval '0 hours' ELSE interval '168 hours' END;
 INSERT INTO youtube_data_erasure_requests(workspace_id,channel_profile_id,platform_connection_id,requested_by,reason,effective_at,requested_at,deadline_at,revocation_status)
 VALUES(w,ch,connection,actor,why,effective,at,limit_at,CASE why WHEN 'USER_WITHDRAWAL' THEN 'PENDING' ELSE 'NOT_REQUIRED' END)
 ON CONFLICT(platform_connection_id) DO NOTHING RETURNING id INTO receipt;
 IF receipt IS NULL THEN
  UPDATE youtube_data_erasure_requests SET
   reason=CASE WHEN why='USER_WITHDRAWAL' THEN why WHEN why='USER_DELETION' AND reason<>'USER_WITHDRAWAL' THEN why ELSE reason END,
   requested_by=COALESCE(requested_by,actor),effective_at=LEAST(effective_at,effective),
   deadline_at=LEAST(deadline_at,limit_at,
    LEAST(effective_at,effective)+CASE WHEN why IN ('USER_WITHDRAWAL','USER_DELETION') OR reason IN ('USER_WITHDRAWAL','USER_DELETION') THEN interval '168 hours' WHEN reason='POLICY_EXPIRY' THEN interval '0 hours' ELSE interval '720 hours' END),
   revocation_status=CASE WHEN why='USER_WITHDRAWAL' AND revocation_status='NOT_REQUIRED'
     THEN CASE WHEN local_erased_at IS NULL THEN 'PENDING' ELSE 'UNKNOWN' END ELSE revocation_status END
   WHERE platform_connection_id=connection RETURNING id INTO receipt;
 ELSE
  UPDATE platform_connections SET status='REVOKED',updated_at=GREATEST(updated_at,at) WHERE id=connection;
  INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary)
  VALUES(gen_random_uuid(),w,CASE WHEN actor IS NULL THEN 'SYSTEM' ELSE 'USER' END,COALESCE(actor::text,'youtube-data-policy'),'YOUTUBE_DATA_ERASURE_REQUESTED','PLATFORM_CONNECTION',connection::text,
   jsonb_build_object('requestId',receipt,'reason',why,'deadlineAt',limit_at));
 END IF;
 RETURN receipt;
END $$;
REVOKE ALL ON FUNCTION request_youtube_data_erasure(uuid,uuid,uuid,uuid,text,timestamptz) FROM PUBLIC;

CREATE FUNCTION erase_youtube_authorized_data(w uuid,ch uuid,connection uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r youtube_data_erasure_requests%ROWTYPE; locked_publication record; at timestamptz:=clock_timestamp(); targets text[];
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('mediapilot_factory_migrations',0));
 -- Same publication lock and order as upload/details. No network operation runs here.
 FOR locked_publication IN SELECT workspace_id,channel_profile_id,story_id FROM publications WHERE platform_connection_id=connection ORDER BY id LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended(replace(json_build_array('youtube-publication.v1',locked_publication.workspace_id::text,locked_publication.channel_profile_id::text,locked_publication.story_id::text)::text,', ',',' ),0));
 END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended('youtube-authorized-data.v1:'||connection::text,0));
 SELECT * INTO r FROM youtube_data_erasure_requests WHERE platform_connection_id=connection AND workspace_id=w AND channel_profile_id=ch FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'G03 an exact authorized erasure request is required'; END IF;
 IF r.local_erased_at IS NOT NULL THEN RETURN; END IF;
 at:=clock_timestamp();
 IF r.reason='USER_WITHDRAWAL' AND r.revocation_status='PENDING' THEN
  IF at<r.deadline_at THEN RAISE EXCEPTION 'G03 record revocation outcome before erasure'; END IF;
  UPDATE youtube_data_erasure_requests SET revocation_status='UNKNOWN' WHERE id=r.id;
 END IF;
 PERFORM 1 FROM platform_connections WHERE id=connection AND workspace_id=w AND channel_profile_id=ch AND status='REVOKED' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'G03 connection must be fenced before erasure'; END IF;
 UPDATE youtube_data_erasure_requests SET local_erased_at=at,erasure_txid=txid_current() WHERE id=r.id;
 SELECT array_agg(id) INTO targets FROM (
  SELECT connection::text AS id UNION SELECT id::text FROM publications WHERE platform_connection_id=connection
  UNION SELECT a.id::text FROM publication_attempts a JOIN publications p ON p.id=a.publication_id WHERE p.platform_connection_id=connection
  UNION SELECT id::text FROM youtube_resumable_upload_sessions WHERE platform_connection_id=connection
  UNION SELECT c.id::text FROM youtube_analytics_collections c JOIN publications p ON p.id=c.publication_id WHERE p.platform_connection_id=connection
  UNION SELECT s.id::text FROM analytics_snapshots s WHERE s.platform_connection_id=connection
  UNION SELECT s.id::text FROM step_runs s WHERE s.input_ref#>>'{s11PrivateUploadAuthorization,platformConnectionId}'=connection::text
   OR EXISTS(SELECT 1 FROM youtube_resumable_upload_sessions transport WHERE transport.platform_connection_id=connection AND transport.step_run_id=s.id)
   OR (s.step_key IN ('platform.upload','platform.publish','platform.video_details') AND EXISTS(
    SELECT 1 FROM production_runs production JOIN publications p ON p.production_run_id=production.id
     WHERE p.platform_connection_id=connection AND production.workflow_run_id=s.workflow_run_id))
  UNION SELECT pr.id::text FROM provider_runs pr WHERE pr.provider_type='PLATFORM' AND pr.operation='youtube.analytics.collect'
    AND (EXISTS(SELECT 1 FROM publications p WHERE p.platform_connection_id=connection AND p.id::text=pr.metadata->>'publicationId')
     OR EXISTS(SELECT 1 FROM youtube_analytics_collections c JOIN publications p ON p.id=c.publication_id WHERE p.platform_connection_id=connection AND c.provider_run_id=pr.id))
 ) scope;
 UPDATE youtube_analytics_collections c SET google_data_erased_at=at FROM publications p
 WHERE c.publication_id=p.id AND p.platform_connection_id=connection AND c.google_data_erased_at IS NULL;
 DELETE FROM analytics_snapshots WHERE platform_connection_id=connection;
 UPDATE provider_runs pr SET google_data_erased_at=at,google_data_erasure_request_id=r.id,metadata='{}',request_fingerprint=NULL,external_request_id=NULL
 WHERE pr.provider_type='PLATFORM' AND pr.operation='youtube.analytics.collect' AND pr.id::text=ANY(targets) AND pr.google_data_erased_at IS NULL;
 UPDATE step_runs s SET google_data_erased_at=at,google_data_erasure_request_id=r.id,input_ref=NULL,output_ref=NULL,error_details=NULL
 WHERE s.id::text=ANY(targets) AND s.step_key IN ('platform.upload','platform.publish','platform.video_details');
 UPDATE youtube_video_details_checkpoints c SET google_data_erased_at=at,operation_key=NULL
 FROM publications p WHERE c.publication_id=p.id AND p.platform_connection_id=connection;
 UPDATE publication_attempts a SET google_data_erased_at=at,external_video_id=NULL,confirmed_channel_id=NULL,confirmed_privacy_status=NULL,idempotency_key=NULL
 FROM publications p WHERE a.publication_id=p.id AND p.platform_connection_id=connection;
 UPDATE youtube_resumable_upload_sessions SET google_data_erased_at=at,session_uri_ciphertext=NULL,session_uri_key_version=NULL,session_uri_iv=NULL,session_uri_auth_tag=NULL,external_video_id=NULL
 WHERE platform_connection_id=connection;
 UPDATE publications SET google_data_erased_at=at,external_channel_id=NULL,external_video_id=NULL WHERE platform_connection_id=connection;
 UPDATE channel_capabilities SET can_upload=false,can_set_thumbnail=false,can_schedule_public=false,raw_metadata=NULL,daily_quota_snapshot=NULL WHERE platform_connection_id=connection;
 UPDATE platform_connections SET google_data_erased_at=at,external_channel_id=NULL,external_account_hint=NULL,access_token_ciphertext=NULL,access_token_key_version=NULL,access_token_iv=NULL,access_token_auth_tag=NULL,
 refresh_token_ciphertext=NULL,refresh_token_key_version=NULL,refresh_token_iv=NULL,refresh_token_auth_tag=NULL,scopes='[]',token_expires_at=NULL,last_verified_at=NULL WHERE id=connection;
 DELETE FROM youtube_analytics_authorizations a USING publications p WHERE a.publication_id=p.id AND p.platform_connection_id=connection;
 -- Only classified Google-operation audits for exact internal resources. Other editorial audits remain intact.
 UPDATE audit_logs SET before_summary=NULL,after_summary=jsonb_build_object('googleDataErased',true,'erasureRequestId',r.id)
 WHERE workspace_id=w AND resource_id=ANY(targets)
  AND (action LIKE 'YOUTUBE_%' OR action LIKE 'S11_PRIVATE_UPLOAD_%' OR action LIKE 'youtube.%')
  AND action NOT IN ('YOUTUBE_DATA_ERASURE_REQUESTED','YOUTUBE_DATA_ERASED_LOCALLY','YOUTUBE_REVOCATION_RECORDED');
 INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary)
 VALUES(gen_random_uuid(),w,'SYSTEM','youtube-data-erasure','YOUTUBE_DATA_ERASED_LOCALLY','PLATFORM_CONNECTION',connection::text,
  jsonb_build_object('requestId',r.id,'localErasedAt',at,'backupsVerified',false));
END $$;
REVOKE ALL ON FUNCTION erase_youtube_authorized_data(uuid,uuid,uuid) FROM PUBLIC;

CREATE FUNCTION protect_youtube_erasure_request() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'G03 erasure receipt cannot be deleted'; END IF;
 IF (to_jsonb(NEW)-ARRAY['local_erased_at','erasure_txid','revocation_status','reason','effective_at','deadline_at','requested_by']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['local_erased_at','erasure_txid','revocation_status','reason','effective_at','deadline_at','requested_by'])
   OR (OLD.local_erased_at IS NOT NULL AND (NEW.local_erased_at IS DISTINCT FROM OLD.local_erased_at OR NEW.erasure_txid IS DISTINCT FROM OLD.erasure_txid))
   OR (NEW.local_erased_at IS NOT NULL AND OLD.local_erased_at IS NULL AND NEW.erasure_txid<>txid_current())
   OR NEW.deadline_at>OLD.deadline_at OR NEW.effective_at>OLD.effective_at
   OR (OLD.requested_by IS NOT NULL AND NEW.requested_by IS DISTINCT FROM OLD.requested_by)
   OR (NEW.reason IS DISTINCT FROM OLD.reason AND (NEW.reason NOT IN ('USER_WITHDRAWAL','USER_DELETION') OR OLD.reason='USER_WITHDRAWAL'))
   OR (OLD.revocation_status='CONFIRMED' AND NEW.revocation_status<>'CONFIRMED')
   OR (OLD.revocation_status='NOT_REQUIRED' AND NEW.revocation_status<>OLD.revocation_status
       AND NOT(NEW.reason='USER_WITHDRAWAL' AND OLD.reason<>'USER_WITHDRAWAL'
        AND NEW.revocation_status=CASE WHEN OLD.local_erased_at IS NULL THEN 'PENDING' ELSE 'UNKNOWN' END))
 THEN RAISE EXCEPTION 'G03 erasure receipt is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER youtube_data_erasure_receipt_protected BEFORE UPDATE OR DELETE ON youtube_data_erasure_requests
FOR EACH ROW EXECUTE FUNCTION protect_youtube_erasure_request();
CREATE FUNCTION protect_youtube_privacy_truncate() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 -- PostgreSQL holds ACCESS EXCLUSIVE before BEFORE TRUNCATE. Every CASCADE
 -- trigger runs before any table is cleared: existing proof must never disappear.
 IF EXISTS(SELECT 1 FROM youtube_data_erasure_requests)
  OR EXISTS(SELECT 1 FROM youtube_analytics_authorizations)
 THEN RAISE EXCEPTION 'G03 privacy receipts and replay fences cannot be truncated'; END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER youtube_data_erasure_truncate BEFORE TRUNCATE ON youtube_data_erasure_requests FOR EACH STATEMENT EXECUTE FUNCTION protect_youtube_privacy_truncate();

CREATE FUNCTION youtube_analytics_is_authorized(pub uuid, at timestamptz DEFAULT clock_timestamp())
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM youtube_analytics_authorizations a
  JOIN publications p ON p.id=a.publication_id
  JOIN platform_connections c ON c.id=p.platform_connection_id AND c.workspace_id=p.workspace_id AND c.channel_profile_id=p.channel_profile_id
  WHERE p.id=pub AND a.invalid_at IS NULL AND a.consented_at<=at AND a.checked_at<=at
   AND a.checked_at+interval '720 hours'>at AND c.status='ACTIVE' AND c.google_data_erased_at IS NULL
   AND p.google_data_erased_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM youtube_data_erasure_requests r WHERE r.platform_connection_id=c.id))
$$;
CREATE VIEW youtube_retained_analytics AS SELECT s.* FROM analytics_snapshots s
 WHERE s.captured_at+interval '2160 hours'>clock_timestamp() AND youtube_analytics_is_authorized(s.publication_id)
  AND NOT youtube_data_erasure_due(s.workspace_id,s.channel_profile_id,s.platform_connection_id);

CREATE FUNCTION expire_youtube_analytics(w uuid,ch uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE count_erased integer; expired_provider_ids uuid[]; at timestamptz:=clock_timestamp();
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('mediapilot_factory_migrations',0));
 UPDATE youtube_analytics_collections c SET google_data_erased_at=at
 WHERE c.workspace_id=w AND c.channel_profile_id=ch AND c.google_data_erased_at IS NULL
  AND EXISTS(SELECT 1 FROM analytics_snapshots s WHERE s.collection_id=c.id AND s.captured_at+interval '2160 hours'<=at);
 WITH expired AS (
 UPDATE provider_runs pr SET google_data_erased_at=at,
 metadata=jsonb_build_object('publicationId',p.id::text,'captureDate',c.capture_date::text),
 request_fingerprint=NULL,external_request_id=NULL
 FROM youtube_analytics_collections c JOIN publications p ON p.id=c.publication_id
 WHERE pr.provider_type='PLATFORM' AND pr.operation='youtube.analytics.collect' AND pr.google_data_erased_at IS NULL
  AND pr.workspace_id=p.workspace_id AND p.workspace_id=w AND p.channel_profile_id=ch
  AND (c.provider_run_id=pr.id OR (p.id::text=pr.metadata->>'publicationId'
    AND c.capture_date::text=pr.metadata->>'captureDate' AND c.workspace_id=pr.workspace_id))
  AND (pr.started_at+interval '720 hours'<=at OR EXISTS(
    SELECT 1 FROM analytics_snapshots s WHERE s.collection_id=c.id AND s.captured_at+interval '2160 hours'<=at))
 RETURNING pr.id)
 SELECT array_agg(id) INTO expired_provider_ids FROM expired;
 UPDATE audit_logs audit SET before_summary=NULL,
 after_summary=jsonb_build_object('googleDataExpired',true,'providerRunId',audit.resource_id)
 WHERE audit.workspace_id=w AND audit.resource_id=ANY(ARRAY(SELECT id::text FROM unnest(expired_provider_ids) AS id))
  AND (audit.action LIKE 'YOUTUBE_%' OR audit.action LIKE 'S11_PRIVATE_UPLOAD_%' OR audit.action LIKE 'youtube.%')
  AND EXISTS(SELECT 1 FROM provider_runs pr WHERE pr.id::text=audit.resource_id AND pr.google_data_erased_at IS NOT NULL
   AND pr.workspace_id=w AND pr.metadata->>'publicationId' IN(SELECT p.id::text FROM publications p WHERE p.workspace_id=w AND p.channel_profile_id=ch));
 DELETE FROM analytics_snapshots s USING youtube_analytics_collections c
 WHERE s.collection_id=c.id AND c.workspace_id=w AND c.channel_profile_id=ch
  AND c.google_data_erased_at IS NOT NULL AND s.captured_at+interval '2160 hours'<=at;
 GET DIAGNOSTICS count_erased=ROW_COUNT;
 RETURN count_erased;
END $$;
REVOKE ALL ON FUNCTION expire_youtube_analytics(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION authorize_youtube_analytics(w uuid,ch uuid,connection uuid,pub uuid,actor uuid,purpose text,policy_ref text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('mediapilot_factory_migrations',0));
 IF btrim(purpose)='' OR btrim(policy_ref)='' OR purpose IS NULL OR policy_ref IS NULL THEN RAISE EXCEPTION 'G03 consent purpose/policy required'; END IF;
 PERFORM 1 FROM workspace_memberships m JOIN users u ON u.id=m.user_id AND u.status='ACTIVE'
 WHERE m.workspace_id=w AND m.user_id=actor AND m.role='OWNER' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'G03 consent requires authenticated OWNER'; END IF;
 PERFORM 1 FROM publications p JOIN platform_connections c ON c.id=p.platform_connection_id
 WHERE p.id=pub AND p.workspace_id=w AND p.channel_profile_id=ch AND c.id=connection AND c.status='ACTIVE'
  AND p.google_data_erased_at IS NULL AND c.google_data_erased_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM youtube_data_erasure_requests r WHERE r.platform_connection_id=c.id) FOR SHARE OF p,c;
 IF NOT FOUND THEN RAISE EXCEPTION 'G03 consent scope is invalid'; END IF;
 IF NOT EXISTS(SELECT 1 FROM youtube_analytics_authorizations WHERE publication_id=pub)
  AND EXISTS(SELECT 1 FROM analytics_snapshots WHERE publication_id=pub)
 THEN RAISE EXCEPTION 'G03 historical analytics without consent requires controlled cleanup'; END IF;
 IF youtube_data_erasure_due(w,ch,connection) THEN RAISE EXCEPTION 'G03 expired Google copies require controlled cleanup'; END IF;
 INSERT INTO youtube_analytics_authorizations(publication_id,consented_by,consented_at,purpose,policy_reference)
 VALUES(pub,actor,clock_timestamp(),purpose,policy_ref)
 ON CONFLICT(publication_id) DO NOTHING;
 -- Replays never refresh consent or a failed/stale verification.
END $$;
REVOKE ALL ON FUNCTION authorize_youtube_analytics(uuid,uuid,uuid,uuid,uuid,text,text) FROM PUBLIC;

CREATE FUNCTION protect_youtube_analytics_authorization() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  IF EXISTS(SELECT 1 FROM publications p JOIN youtube_data_erasure_requests r ON r.platform_connection_id=p.platform_connection_id
   WHERE p.id=OLD.publication_id AND r.local_erased_at IS NOT NULL AND r.erasure_txid=txid_current()) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'G03 consent deletion requires erasure';
 END IF;
 IF TG_OP='UPDATE' AND ((to_jsonb(NEW)-ARRAY['checked_at','invalid_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['checked_at','invalid_at'])
  OR OLD.invalid_at IS NOT NULL OR (NEW.checked_at IS NOT NULL AND NEW.checked_at>clock_timestamp())
  OR (NEW.checked_at IS NOT NULL AND OLD.checked_at IS NOT NULL AND NEW.checked_at<OLD.checked_at)
  OR (NEW.checked_at IS DISTINCT FROM OLD.checked_at AND NEW.checked_at IS NOT NULL
    AND COALESCE(OLD.checked_at,OLD.consented_at)+interval '720 hours'<=clock_timestamp()))
  THEN RAISE EXCEPTION 'G03 consent identity cannot be reset'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER youtube_analytics_authorization_protected BEFORE UPDATE OR DELETE ON youtube_analytics_authorizations
FOR EACH ROW EXECUTE FUNCTION protect_youtube_analytics_authorization();
CREATE TRIGGER youtube_analytics_authorization_truncate BEFORE TRUNCATE ON youtube_analytics_authorizations FOR EACH STATEMENT EXECUTE FUNCTION protect_youtube_privacy_truncate();

CREATE FUNCTION guard_youtube_analytics_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE connection_id uuid;
BEGIN
 IF TG_TABLE_NAME='analytics_snapshots' THEN connection_id:=(to_jsonb(NEW)->>'platform_connection_id')::uuid;
 ELSE SELECT platform_connection_id INTO connection_id FROM publications WHERE id=(to_jsonb(NEW)->>'publication_id')::uuid; END IF;
 IF EXISTS(SELECT 1 FROM youtube_data_erasure_requests WHERE platform_connection_id=connection_id)
 THEN RAISE EXCEPTION 'G03 withdrawn analytics is fenced'; END IF;
 IF TG_TABLE_NAME<>'youtube_analytics_authorizations' THEN
  -- Serialize snapshot/receipt admission against consent invalidation.
  PERFORM 1 FROM youtube_analytics_authorizations WHERE publication_id=(to_jsonb(NEW)->>'publication_id')::uuid FOR SHARE;
  IF NOT youtube_analytics_is_authorized((to_jsonb(NEW)->>'publication_id')::uuid)
    OR youtube_data_erasure_due((to_jsonb(NEW)->>'workspace_id')::uuid,(to_jsonb(NEW)->>'channel_profile_id')::uuid,connection_id)
   THEN RAISE EXCEPTION 'G03 analytics consent or periodic verification is absent'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER g03_analytics_snapshot_insert BEFORE INSERT ON analytics_snapshots FOR EACH ROW EXECUTE FUNCTION guard_youtube_analytics_insert();
CREATE TRIGGER g03_analytics_collection_insert BEFORE INSERT ON youtube_analytics_collections FOR EACH ROW EXECUTE FUNCTION guard_youtube_analytics_insert();
CREATE TRIGGER g03_analytics_authorization_insert BEFORE INSERT ON youtube_analytics_authorizations FOR EACH ROW EXECUTE FUNCTION guard_youtube_analytics_insert();
CREATE FUNCTION guard_youtube_replay_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM youtube_data_erasure_requests) OR EXISTS(SELECT 1 FROM youtube_analytics_collections WHERE google_data_erased_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM provider_runs WHERE google_data_erased_at IS NOT NULL)
 THEN RAISE EXCEPTION 'G03 replay fences cannot be truncated'; END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER g03_platform_connections_truncate BEFORE TRUNCATE ON platform_connections FOR EACH STATEMENT EXECUTE FUNCTION guard_youtube_replay_truncate();
CREATE TRIGGER g03_publications_truncate BEFORE TRUNCATE ON publications FOR EACH STATEMENT EXECUTE FUNCTION guard_youtube_replay_truncate();
CREATE TRIGGER g03_publication_attempts_truncate BEFORE TRUNCATE ON publication_attempts FOR EACH STATEMENT EXECUTE FUNCTION guard_youtube_replay_truncate();
CREATE TRIGGER g03_youtube_resumable_upload_sessions_truncate BEFORE TRUNCATE ON youtube_resumable_upload_sessions FOR EACH STATEMENT EXECUTE FUNCTION guard_youtube_replay_truncate();
CREATE TRIGGER g03_youtube_video_details_checkpoints_truncate BEFORE TRUNCATE ON youtube_video_details_checkpoints FOR EACH STATEMENT EXECUTE FUNCTION guard_youtube_replay_truncate();
CREATE TRIGGER g03_provider_runs_truncate BEFORE TRUNCATE ON provider_runs FOR EACH STATEMENT EXECUTE FUNCTION guard_youtube_replay_truncate();
CREATE TRIGGER g03_step_runs_truncate BEFORE TRUNCATE ON step_runs FOR EACH STATEMENT EXECUTE FUNCTION guard_youtube_replay_truncate();

CREATE FUNCTION guard_youtube_erased_audit() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE r youtube_data_erasure_requests%ROWTYPE; safe boolean; identity_unchanged boolean;
BEGIN
 -- Audit identity is immutable before receipt lookup; changing resource/workspace
 -- must never move an already protected record out of the lookup scope.
 IF TG_OP='UPDATE'
   AND (OLD.action LIKE 'YOUTUBE_%' OR OLD.action LIKE 'S11_PRIVATE_UPLOAD_%' OR OLD.action LIKE 'youtube.%')
   AND (to_jsonb(NEW)-ARRAY['before_summary','after_summary'])
     IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['before_summary','after_summary'])
 THEN RAISE EXCEPTION 'G03 Google audit identity is immutable'; END IF;
 IF NOT ((NEW.action LIKE 'YOUTUBE_%' OR NEW.action LIKE 'S11_PRIVATE_UPLOAD_%' OR NEW.action LIKE 'youtube.%'
   OR (TG_OP='UPDATE' AND (OLD.action LIKE 'YOUTUBE_%' OR OLD.action LIKE 'S11_PRIVATE_UPLOAD_%' OR OLD.action LIKE 'youtube.%'))) IS TRUE) THEN RETURN NEW; END IF;
 IF EXISTS(SELECT 1 FROM provider_runs pr WHERE pr.google_data_erased_at IS NOT NULL AND pr.id::text=NEW.resource_id)
  AND (TG_OP='UPDATE' AND NEW.before_summary IS NULL AND (
   NEW.after_summary=jsonb_build_object('googleDataExpired',true,'providerRunId',NEW.resource_id)
   OR EXISTS(SELECT 1 FROM youtube_data_erasure_requests request WHERE request.workspace_id=NEW.workspace_id
    AND request.erasure_txid=txid_current()
    AND NEW.after_summary=jsonb_build_object('googleDataErased',true,'erasureRequestId',request.id)))) IS NOT TRUE
 THEN RAISE EXCEPTION 'G03 expired provider audit payload cannot be written'; END IF;
 FOR r IN SELECT request.* FROM youtube_data_erasure_requests request WHERE request.workspace_id=NEW.workspace_id AND (
   NEW.resource_id=request.platform_connection_id::text
   OR EXISTS(SELECT 1 FROM publications p LEFT JOIN publication_attempts a ON a.publication_id=p.id
     WHERE p.platform_connection_id=request.platform_connection_id AND NEW.resource_id IN(p.id::text,a.id::text,a.step_run_id::text))
   OR EXISTS(SELECT 1 FROM youtube_resumable_upload_sessions s WHERE s.platform_connection_id=request.platform_connection_id AND NEW.resource_id=s.id::text)
   OR EXISTS(SELECT 1 FROM step_runs s WHERE NEW.resource_id=s.id::text AND (s.google_data_erasure_request_id=request.id OR s.input_ref#>>'{s11PrivateUploadAuthorization,platformConnectionId}'=request.platform_connection_id::text))
   OR EXISTS(SELECT 1 FROM provider_runs pr WHERE pr.id::text=NEW.resource_id AND (pr.google_data_erasure_request_id=request.id
     OR EXISTS(SELECT 1 FROM youtube_analytics_collections c JOIN publications p ON p.id=c.publication_id
      WHERE (c.provider_run_id=pr.id OR (p.id::text=pr.metadata->>'publicationId' AND c.capture_date::text=pr.metadata->>'captureDate' AND c.workspace_id=pr.workspace_id))
      AND p.platform_connection_id=request.platform_connection_id))))
 LOOP
  identity_unchanged:=TG_OP='INSERT' OR
    (to_jsonb(NEW)-ARRAY['before_summary','after_summary']) IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['before_summary','after_summary']);
  safe:=identity_unchanged AND NEW.before_summary IS NULL AND (
   (TG_OP='UPDATE' AND NEW.after_summary=jsonb_build_object('googleDataErased',true,'erasureRequestId',r.id)
     AND r.erasure_txid=txid_current())
   OR (TG_OP='INSERT' AND NEW.action='YOUTUBE_DATA_ERASURE_REQUESTED' AND NEW.resource_id=r.platform_connection_id::text
     AND NEW.after_summary=jsonb_build_object('requestId',r.id,'reason',r.reason,'deadlineAt',r.deadline_at))
   OR (TG_OP='INSERT' AND NEW.action='YOUTUBE_DATA_ERASED_LOCALLY' AND NEW.resource_id=r.platform_connection_id::text
     AND NEW.after_summary=jsonb_build_object('requestId',r.id,'localErasedAt',r.local_erased_at,'backupsVerified',false))
   OR (TG_OP='INSERT' AND NEW.action='YOUTUBE_REVOCATION_RECORDED' AND NEW.resource_id=r.platform_connection_id::text
     AND NEW.after_summary=jsonb_build_object('requestId',r.id,'status',r.revocation_status)));
  IF safe IS NOT TRUE THEN RAISE EXCEPTION 'G03 withdrawn Google audit payload cannot be written'; END IF;
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER g03_youtube_audit_fence BEFORE INSERT OR UPDATE ON audit_logs FOR EACH ROW EXECUTE FUNCTION guard_youtube_erased_audit();
CREATE FUNCTION guard_youtube_capabilities() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM youtube_data_erasure_requests WHERE platform_connection_id=NEW.platform_connection_id)
  AND (NEW.can_upload OR NEW.can_set_thumbnail OR NEW.can_schedule_public OR NEW.raw_metadata IS NOT NULL OR NEW.daily_quota_snapshot IS NOT NULL)
 THEN RAISE EXCEPTION 'G03 withdrawn capabilities cannot be reintroduced'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER g03_youtube_capabilities_fence BEFORE INSERT OR UPDATE ON channel_capabilities FOR EACH ROW EXECUTE FUNCTION guard_youtube_capabilities();
