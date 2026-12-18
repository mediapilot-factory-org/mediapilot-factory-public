ALTER TABLE platform_connections
  ADD COLUMN access_token_key_version text,
  ADD COLUMN access_token_iv bytea,
  ADD COLUMN access_token_auth_tag bytea,
  ADD CONSTRAINT platform_connections_access_envelope_valid
    CHECK (
      (
        access_token_key_version IS NULL
        AND access_token_iv IS NULL
        AND access_token_auth_tag IS NULL
      )
      OR
      (
        octet_length(access_token_ciphertext) > 0
        AND access_token_key_version IS NOT NULL
        AND access_token_key_version ~ '^[A-Za-z0-9._-]{1,64}$'
        AND access_token_iv IS NOT NULL
        AND octet_length(access_token_iv) = 12
        AND access_token_auth_tag IS NOT NULL
        AND octet_length(access_token_auth_tag) = 16
      )
    );

CREATE TABLE channel_capabilities (
  id uuid NOT NULL,
  platform_connection_id uuid NOT NULL,
  can_upload boolean NOT NULL,
  can_set_thumbnail boolean NOT NULL,
  can_schedule_public boolean NOT NULL,
  daily_quota_snapshot jsonb,
  verified_at timestamptz NOT NULL,
  raw_metadata jsonb,

  CONSTRAINT channel_capabilities_pkey PRIMARY KEY (id),
  CONSTRAINT channel_capabilities_connection_fk
    FOREIGN KEY (platform_connection_id) REFERENCES platform_connections (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT channel_capabilities_connection_unique
    UNIQUE (platform_connection_id)
);
