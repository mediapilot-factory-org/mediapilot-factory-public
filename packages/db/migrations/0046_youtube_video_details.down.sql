DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM youtube_metadata_approvals) OR EXISTS (SELECT 1 FROM youtube_video_details_checkpoints)
  THEN RAISE EXCEPTION 'Cannot roll back 0046 while YouTube video details authority exists'; END IF;
END $$;
DROP TABLE IF EXISTS youtube_video_details_checkpoints;
DROP FUNCTION IF EXISTS audit_youtube_video_details_checkpoint();
DROP FUNCTION IF EXISTS enforce_youtube_video_details_checkpoint();
DROP TABLE IF EXISTS youtube_metadata_approvals;
DROP FUNCTION IF EXISTS audit_youtube_metadata_approval();
DROP FUNCTION IF EXISTS enforce_youtube_metadata_approval();
DROP FUNCTION IF EXISTS protect_youtube_video_details_truncate();
