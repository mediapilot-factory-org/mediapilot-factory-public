DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM youtube_quota_requests)
  OR EXISTS(SELECT 1 FROM audit_logs WHERE action='YOUTUBE_QUOTA_THRESHOLD_REACHED')
 THEN RAISE EXCEPTION 'Cannot roll back 0048 with durable YouTube quota evidence'; END IF;
END $$;
DROP TABLE youtube_quota_requests;
DROP FUNCTION protect_youtube_quota_request();
DROP FUNCTION protect_youtube_quota_truncate();
