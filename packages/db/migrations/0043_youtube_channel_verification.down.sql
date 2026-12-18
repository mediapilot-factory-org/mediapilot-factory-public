DROP TABLE IF EXISTS channel_capabilities;

ALTER TABLE platform_connections
  DROP CONSTRAINT IF EXISTS platform_connections_access_envelope_valid,
  DROP COLUMN IF EXISTS access_token_auth_tag,
  DROP COLUMN IF EXISTS access_token_iv,
  DROP COLUMN IF EXISTS access_token_key_version;
