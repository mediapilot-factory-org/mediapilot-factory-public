CREATE TABLE channel_private_test_receipts (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  channel_profile_id uuid NOT NULL REFERENCES channel_profiles(id) ON DELETE RESTRICT,
  profile_version integer NOT NULL CHECK (profile_version >= 1),
  platform_connection_id uuid NOT NULL REFERENCES platform_connections(id) ON DELETE RESTRICT,
  strategy_version_id uuid NOT NULL REFERENCES strategy_versions(id) ON DELETE RESTRICT,
  template_version_id uuid NOT NULL REFERENCES template_versions(id) ON DELETE RESTRICT,
  fixture_hash text NOT NULL CHECK (fixture_hash ~ '^[0-9a-f]{64}$'),
  authorized_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('AUTHORIZED','RUNNING','CONFIRMED','FAILED','UNKNOWN')),
  authorized_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  video_identity_hash text CHECK (video_identity_hash ~ '^[0-9a-f]{64}$'),
  confirmed_visibility text,
  private_verified_at timestamptz,
  UNIQUE (workspace_id, channel_profile_id),
  CHECK (started_at IS NULL OR started_at >= authorized_at),
  CHECK (finished_at IS NULL OR finished_at >= started_at),
  CHECK ((
    (status = 'CONFIRMED' AND video_identity_hash IS NOT NULL AND confirmed_visibility = 'private'
      AND private_verified_at >= started_at AND private_verified_at <= finished_at)
    OR (status <> 'CONFIRMED' AND confirmed_visibility IS NULL AND private_verified_at IS NULL
      AND (status = 'UNKNOWN' OR video_identity_hash IS NULL))
  ) IS TRUE),
  CHECK (
    (status = 'AUTHORIZED' AND started_at IS NULL AND finished_at IS NULL)
    OR (status = 'RUNNING' AND started_at IS NOT NULL AND finished_at IS NULL)
    OR (status IN ('CONFIRMED','FAILED','UNKNOWN') AND started_at IS NOT NULL AND finished_at IS NOT NULL)
  )
);

CREATE INDEX channel_private_test_authorized
  ON channel_private_test_receipts(authorized_at, id) WHERE status = 'AUTHORIZED';

CREATE FUNCTION redact_channel_private_test_on_youtube_withdrawal() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE channel_private_test_receipts
  SET status = 'UNKNOWN', video_identity_hash = NULL, confirmed_visibility = NULL, private_verified_at = NULL
  WHERE workspace_id = NEW.workspace_id AND channel_profile_id = NEW.channel_profile_id
    AND platform_connection_id = NEW.platform_connection_id AND video_identity_hash IS NOT NULL;
  RETURN NEW;
END $$;

CREATE TRIGGER redact_channel_private_test_on_youtube_withdrawal
AFTER INSERT ON youtube_data_erasure_requests FOR EACH ROW
EXECUTE FUNCTION redact_channel_private_test_on_youtube_withdrawal();
