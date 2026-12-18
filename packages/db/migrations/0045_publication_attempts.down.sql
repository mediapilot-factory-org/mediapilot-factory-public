DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM publication_attempts) OR EXISTS (SELECT 1 FROM publications)
  THEN RAISE EXCEPTION 'Cannot roll back 0045 while publication authority exists'; END IF;
END $$;
DROP TRIGGER IF EXISTS youtube_publication_transport_checkpoint ON youtube_resumable_upload_sessions;
DROP FUNCTION IF EXISTS checkpoint_publication_transport();
DROP TABLE IF EXISTS publication_attempts;
DROP FUNCTION IF EXISTS audit_publication_attempt();
DROP FUNCTION IF EXISTS enforce_publication_attempt();
DROP TABLE IF EXISTS publications;
DROP FUNCTION IF EXISTS enforce_publication_identity();
