DROP TRIGGER IF EXISTS platform_connections_workspace_consistent
  ON platform_connections;
DROP FUNCTION IF EXISTS enforce_platform_connection_workspace();
DROP TABLE IF EXISTS platform_connections;
