-- Downgrade is allowed only before v2 durable authority exists. Never discard or reinterpret it.
LOCK TABLE publications,publication_attempts,youtube_resumable_upload_sessions,step_runs IN ACCESS EXCLUSIVE MODE;
DO $g05$
DECLARE item jsonb; snapshots text;
BEGIN
 IF EXISTS(SELECT 1 FROM publications WHERE upload_contract_version=2 OR metadata_approval_id IS NOT NULL)
   OR EXISTS(SELECT 1 FROM youtube_resumable_upload_sessions WHERE upload_metadata_hash IS NOT NULL)
   OR EXISTS(SELECT 1 FROM step_runs WHERE input_ref#>>'{s11PrivateUploadAuthorization,schemaVersion}'='s11-upload-authorization.v2')
 THEN RAISE EXCEPTION 'G05 durable v2 authority prevents downgrade; use forward correction'; END IF;
 snapshots:=obj_description('youtube_approved_upload_metadata_hash(uuid,text,text)'::regprocedure,'pg_proc');
 IF snapshots NOT LIKE 'G05_DOWN:%' THEN RAISE EXCEPTION 'G05 exact prior constraints unavailable'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(substring(snapshots from 10)::jsonb)
 LOOP
  EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I',item->>'table',item->>'name');
  EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I %s',item->>'table',item->>'name',item->>'definition');
  EXECUTE format('COMMENT ON CONSTRAINT %I ON %I IS %L',item->>'name',item->>'table',item->>'comment');
 END LOOP;
END $g05$;
DROP TRIGGER g05_attempt_visibility ON publication_attempts;
DROP FUNCTION enforce_youtube_approved_confirmation();
DROP TRIGGER g05_transport_metadata ON youtube_resumable_upload_sessions;
DROP FUNCTION enforce_youtube_approved_session();
DROP TRIGGER g05_publication_approval ON publications;
DROP FUNCTION enforce_youtube_approved_publication();
ALTER TABLE youtube_resumable_upload_sessions DROP COLUMN upload_metadata_hash;
ALTER TABLE publications DROP COLUMN metadata_approval_id,DROP COLUMN upload_contract_version;
DROP FUNCTION youtube_approved_upload_metadata_hash(uuid,text,text);
