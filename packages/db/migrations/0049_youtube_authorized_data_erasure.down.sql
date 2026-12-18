-- Owner-approved fail-closed DOWN. Never reconstruct erased Google data.
LOCK TABLE youtube_data_erasure_requests,youtube_analytics_authorizations,youtube_analytics_collections,platform_connections,publications,publication_attempts,youtube_resumable_upload_sessions,youtube_video_details_checkpoints,provider_runs,step_runs IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM youtube_data_erasure_requests)
  OR EXISTS(SELECT 1 FROM youtube_analytics_collections WHERE google_data_erased_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM provider_runs WHERE google_data_erased_at IS NOT NULL)
 THEN RAISE EXCEPTION 'G03 irreversible privacy state prevents downgrade; use forward correction'; END IF;
END $$;
DROP VIEW youtube_retained_analytics;
DROP TRIGGER g03_youtube_audit_fence ON audit_logs;
DROP TRIGGER g03_youtube_capabilities_fence ON channel_capabilities;
DROP TRIGGER g03_analytics_snapshot_insert ON analytics_snapshots;
DROP TRIGGER g03_analytics_collection_insert ON youtube_analytics_collections;
DROP TRIGGER g03_analytics_authorization_insert ON youtube_analytics_authorizations;
DO $g03$
DECLARE item record; definition text; name text;
BEGIN
 FOR item IN SELECT con.oid,con.conname,con.conrelid::regclass AS rel,obj_description(con.oid,'pg_constraint') AS definition
  FROM pg_constraint con WHERE obj_description(con.oid,'pg_constraint') LIKE 'G03_DOWN:%'
 LOOP
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',item.rel,item.conname);
  EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s',item.rel,item.conname,substring(item.definition from 10));
 END LOOP;
 FOREACH name IN ARRAY ARRAY['enforce_publication_identity','enforce_publication_attempt','enforce_youtube_resumable_upload_session',
 'enforce_youtube_video_details_checkpoint','enforce_youtube_analytics_collection','enforce_analytics_snapshot',
 'protect_provider_run','protect_final_step_run','checkpoint_publication_transport','audit_publication_attempt','audit_youtube_video_details_checkpoint']
 LOOP
  definition:=obj_description((name||'()')::regprocedure,'pg_proc');
  IF definition NOT LIKE 'G03_DOWN:%' THEN RAISE EXCEPTION 'G03 exact prior function unavailable'; END IF;
  EXECUTE substring(definition from 10);
  EXECUTE format('COMMENT ON FUNCTION %I() IS NULL',name);
 END LOOP;
END $g03$;
DROP TRIGGER g03_platform_connections_fence ON platform_connections;
DROP TRIGGER g03_platform_connections_truncate ON platform_connections;
ALTER TABLE platform_connections DROP CONSTRAINT g03_platform_connections_erased_shape;
ALTER TABLE platform_connections DROP CONSTRAINT g03_platform_connections_external_channel_i_live, ALTER COLUMN external_channel_id SET NOT NULL;
ALTER TABLE platform_connections DROP CONSTRAINT g03_platform_connections_access_token_ciphe_live, ALTER COLUMN access_token_ciphertext SET NOT NULL;
ALTER TABLE platform_connections DROP COLUMN google_data_erased_at;
DROP TRIGGER g03_publications_fence ON publications;
DROP TRIGGER g03_publications_truncate ON publications;
ALTER TABLE publications DROP CONSTRAINT g03_publications_erased_shape;
ALTER TABLE publications DROP CONSTRAINT g03_publications_external_channel_i_live, ALTER COLUMN external_channel_id SET NOT NULL;
ALTER TABLE publications DROP COLUMN google_data_erased_at;
DROP TRIGGER g03_publication_attempts_fence ON publication_attempts;
DROP TRIGGER g03_publication_attempts_truncate ON publication_attempts;
ALTER TABLE publication_attempts DROP CONSTRAINT g03_publication_attempts_erased_shape;
ALTER TABLE publication_attempts DROP CONSTRAINT g03_publication_attempts_idempotency_key_live, ALTER COLUMN idempotency_key SET NOT NULL;
ALTER TABLE publication_attempts DROP COLUMN google_data_erased_at;
DROP TRIGGER g03_youtube_resumable_upload_sessions_fence ON youtube_resumable_upload_sessions;
DROP TRIGGER g03_youtube_resumable_upload_sessions_truncate ON youtube_resumable_upload_sessions;
ALTER TABLE youtube_resumable_upload_sessions DROP CONSTRAINT g03_youtube_resumable_upload_sessions_erased_shape;
ALTER TABLE youtube_resumable_upload_sessions DROP COLUMN google_data_erased_at;
DROP TRIGGER g03_youtube_video_details_checkpoints_fence ON youtube_video_details_checkpoints;
DROP TRIGGER g03_youtube_video_details_checkpoints_truncate ON youtube_video_details_checkpoints;
ALTER TABLE youtube_video_details_checkpoints DROP CONSTRAINT g03_youtube_video_details_checkpoints_erased_shape;
ALTER TABLE youtube_video_details_checkpoints DROP CONSTRAINT g03_youtube_video_detail_operation_key_live, ALTER COLUMN operation_key SET NOT NULL;
ALTER TABLE youtube_video_details_checkpoints DROP COLUMN google_data_erased_at;
DROP TRIGGER g03_provider_runs_fence ON provider_runs;
DROP TRIGGER g03_provider_runs_truncate ON provider_runs;
ALTER TABLE provider_runs DROP CONSTRAINT g03_provider_runs_erased_shape;
ALTER TABLE provider_runs DROP CONSTRAINT g03_provider_runs_request_fingerprin_live, ALTER COLUMN request_fingerprint SET NOT NULL;
ALTER TABLE provider_runs DROP COLUMN google_data_erasure_request_id;
ALTER TABLE provider_runs DROP COLUMN google_data_erased_at;
DROP TRIGGER g03_step_runs_fence ON step_runs;
DROP TRIGGER g03_step_runs_truncate ON step_runs;
ALTER TABLE step_runs DROP CONSTRAINT g03_step_runs_erased_shape;
ALTER TABLE step_runs DROP COLUMN google_data_erasure_request_id;
ALTER TABLE step_runs DROP COLUMN google_data_erased_at;
DROP TRIGGER g03_youtube_analytics_collections_fence ON youtube_analytics_collections;
ALTER TABLE youtube_analytics_collections DROP COLUMN google_data_erased_at;
DROP TABLE youtube_analytics_authorizations;
DROP TABLE youtube_data_erasure_requests;
DROP FUNCTION youtube_data_erasure_due(uuid,uuid,uuid,timestamptz,boolean);
DROP FUNCTION request_youtube_data_erasure(uuid,uuid,uuid,uuid,text,timestamptz);
DROP FUNCTION erase_youtube_authorized_data(uuid,uuid,uuid);
DROP FUNCTION expire_youtube_analytics(uuid,uuid);
DROP FUNCTION authorize_youtube_analytics(uuid,uuid,uuid,uuid,uuid,text,text);
DROP FUNCTION youtube_analytics_is_authorized(uuid,timestamptz);
DROP FUNCTION protect_youtube_erased_row();
DROP FUNCTION protect_youtube_erasure_request();
DROP FUNCTION protect_youtube_analytics_authorization();
DROP FUNCTION protect_youtube_privacy_truncate();
DROP FUNCTION youtube_erasure_transition(text,jsonb,jsonb);
DROP FUNCTION guard_youtube_analytics_insert();
DROP FUNCTION guard_youtube_replay_truncate();
DROP FUNCTION guard_youtube_erased_audit();
DROP FUNCTION guard_youtube_capabilities();
