DROP TRIGGER IF EXISTS prompt_versions_published_immutable
  ON prompt_versions;

DROP TRIGGER IF EXISTS prompt_versions_publisher_authorized
  ON prompt_versions;

DROP TRIGGER IF EXISTS prompt_definitions_identity_immutable
  ON prompt_definitions;

DROP FUNCTION IF EXISTS protect_published_prompt_version();
DROP FUNCTION IF EXISTS enforce_prompt_version_publisher_authorization();
DROP FUNCTION IF EXISTS prevent_prompt_definition_identity_change();

DROP TABLE IF EXISTS prompt_versions;
DROP TABLE IF EXISTS prompt_definitions;
