CREATE TABLE editorial_browser_login_attempts (
  state_hash text PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  browser_hash text NOT NULL CHECK (browser_hash ~ '^[0-9a-f]{64}$'),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  channel_profile_id uuid NOT NULL REFERENCES channel_profiles(id),
  review_set_id uuid NOT NULL REFERENCES editorial_review_sets(id),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '5 minutes'),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);
CREATE INDEX editorial_browser_attempts_rate_idx ON editorial_browser_login_attempts(review_set_id,created_at);

CREATE TABLE editorial_browser_sessions (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  csrf_hash text NOT NULL CHECK (csrf_hash ~ '^[0-9a-f]{64}$'),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  channel_profile_id uuid NOT NULL REFERENCES channel_profiles(id),
  review_set_id uuid NOT NULL REFERENCES editorial_review_sets(id),
  owner_id uuid NOT NULL REFERENCES users(id),
  github_user_id text NOT NULL CHECK (github_user_id ~ '^[1-9][0-9]{0,19}$'),
  approval_reference text NOT NULL CHECK (length(approval_reference) BETWEEN 8 AND 200),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 minutes'),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
