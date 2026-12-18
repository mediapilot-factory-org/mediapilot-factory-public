DROP TRIGGER IF EXISTS audio_master_generations_protected
  ON audio_master_generations;
DROP FUNCTION IF EXISTS protect_audio_master_generation();

DROP TRIGGER IF EXISTS
  audio_master_generations_relations_consistent
  ON audio_master_generations;
DROP FUNCTION IF EXISTS
  enforce_audio_master_generation_relations();

DROP INDEX IF EXISTS audio_master_generations_expired_lease_idx;
DROP INDEX IF EXISTS audio_master_generations_ready_lookup_idx;
DROP TABLE IF EXISTS audio_master_generations;

DROP TRIGGER IF EXISTS artifacts_protected ON artifacts;
DROP FUNCTION IF EXISTS protect_artifact();

DROP TRIGGER IF EXISTS artifacts_workspace_consistent
  ON artifacts;
DROP FUNCTION IF EXISTS enforce_artifact_workspace();

DROP INDEX IF EXISTS artifacts_status_retention_idx;
DROP INDEX IF EXISTS artifacts_production_type_idx;
DROP TABLE IF EXISTS artifacts;
