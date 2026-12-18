CREATE TABLE platform_connections (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  channel_profile_id uuid NOT NULL,
  platform text NOT NULL,
  external_channel_id text NOT NULL,
  external_account_hint text,
  access_token_ciphertext bytea NOT NULL,
  refresh_token_ciphertext bytea,
  refresh_token_key_version text,
  refresh_token_iv bytea,
  refresh_token_auth_tag bytea,
  scopes jsonb NOT NULL,
  token_expires_at timestamptz,
  status text NOT NULL,
  last_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT platform_connections_pkey PRIMARY KEY (id),
  CONSTRAINT platform_connections_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT platform_connections_channel_fk
    FOREIGN KEY (channel_profile_id) REFERENCES channel_profiles (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT platform_connections_platform_valid
    CHECK (platform = 'YOUTUBE'),
  CONSTRAINT platform_connections_external_channel_valid
    CHECK (btrim(external_channel_id) <> ''),
  CONSTRAINT platform_connections_external_hint_valid
    CHECK (external_account_hint IS NULL OR btrim(external_account_hint) <> ''),
  CONSTRAINT platform_connections_scopes_valid
    CHECK (jsonb_typeof(scopes) = 'array'),
  CONSTRAINT platform_connections_status_valid
    CHECK (status IN ('ACTIVE', 'EXPIRED', 'REVOKED', 'ERROR')),
  CONSTRAINT platform_connections_refresh_envelope_valid
    CHECK (
      (
        refresh_token_ciphertext IS NULL
        AND refresh_token_key_version IS NULL
        AND refresh_token_iv IS NULL
        AND refresh_token_auth_tag IS NULL
      )
      OR
      (
        refresh_token_ciphertext IS NOT NULL
        AND octet_length(refresh_token_ciphertext) > 0
        AND refresh_token_key_version ~ '^[A-Za-z0-9._-]{1,64}$'
        AND octet_length(refresh_token_iv) = 12
        AND octet_length(refresh_token_auth_tag) = 16
      )
    ),
  CONSTRAINT platform_connections_updated_at_valid
    CHECK (updated_at >= created_at)
);

CREATE UNIQUE INDEX platform_connections_workspace_platform_external_unique
  ON platform_connections (workspace_id, platform, external_channel_id);

CREATE INDEX platform_connections_channel_status_idx
  ON platform_connections (channel_profile_id, status);

CREATE FUNCTION enforce_platform_connection_workspace()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM channel_profiles
    WHERE id = NEW.channel_profile_id
      AND workspace_id = NEW.workspace_id
  ) THEN
    RAISE EXCEPTION 'PlatformConnection and ChannelProfile must belong to the same Workspace';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER platform_connections_workspace_consistent
BEFORE INSERT OR UPDATE OF workspace_id, channel_profile_id
ON platform_connections
FOR EACH ROW
EXECUTE FUNCTION enforce_platform_connection_workspace();
