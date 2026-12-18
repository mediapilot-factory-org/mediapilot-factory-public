DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM editorial_browser_login_attempts WHERE review_set_id IS NULL)
    OR EXISTS (SELECT 1 FROM editorial_browser_sessions WHERE review_set_id IS NULL)
    OR EXISTS (SELECT 1 FROM channel_profiles WHERE production_start_paused_at IS NOT NULL) THEN
    RAISE EXCEPTION '0060 refuses to destroy cockpit browser authentication evidence';
  END IF;
END $$;

DROP INDEX cockpit_browser_login_rate_idx;

ALTER TABLE editorial_browser_sessions
  DROP CONSTRAINT editorial_browser_session_scope_pair,
  ALTER COLUMN review_set_id SET NOT NULL,
  ALTER COLUMN channel_profile_id SET NOT NULL;

ALTER TABLE editorial_browser_login_attempts
  DROP CONSTRAINT editorial_browser_login_scope_pair,
  ALTER COLUMN review_set_id SET NOT NULL,
  ALTER COLUMN channel_profile_id SET NOT NULL;

ALTER TABLE channel_profiles
  DROP COLUMN production_start_pause_version,
  DROP COLUMN production_start_paused_at;
