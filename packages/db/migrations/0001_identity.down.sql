DROP TRIGGER IF EXISTS workspace_memberships_preserve_owner
  ON workspace_memberships;

DROP FUNCTION IF EXISTS prevent_last_workspace_owner_removal();

DROP TRIGGER IF EXISTS channel_profiles_workspace_immutable
  ON channel_profiles;

DROP FUNCTION IF EXISTS prevent_channel_profile_workspace_change();

DROP TABLE IF EXISTS channel_profiles;
DROP TABLE IF EXISTS workspace_memberships;
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS workspaces;
