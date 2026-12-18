ALTER TABLE editorial_browser_login_attempts
  ALTER COLUMN channel_profile_id DROP NOT NULL,
  ALTER COLUMN review_set_id DROP NOT NULL,
  ADD CONSTRAINT editorial_browser_login_scope_pair
    CHECK ((channel_profile_id IS NULL) = (review_set_id IS NULL));

ALTER TABLE editorial_browser_sessions
  ALTER COLUMN channel_profile_id DROP NOT NULL,
  ALTER COLUMN review_set_id DROP NOT NULL,
  ADD CONSTRAINT editorial_browser_session_scope_pair
    CHECK ((channel_profile_id IS NULL) = (review_set_id IS NULL));

CREATE INDEX cockpit_browser_login_rate_idx
  ON editorial_browser_login_attempts (workspace_id, created_at)
  WHERE review_set_id IS NULL;

ALTER TABLE channel_profiles
  ADD COLUMN production_start_paused_at timestamptz,
  ADD COLUMN production_start_pause_version integer NOT NULL DEFAULT 1
    CHECK (production_start_pause_version > 0);
