DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM asset_catalog_versions)
    OR EXISTS (SELECT 1 FROM asset_catalog_rights_decisions)
    OR EXISTS (
      SELECT 1 FROM step_runs
      WHERE asset_resolution_snapshot IS NOT NULL
    )
  THEN
    RAISE EXCEPTION
      '0023 rollback would destroy durable Asset catalog authority evidence';
  END IF;
END;
$$;

DROP TRIGGER asset_catalog_rights_decisions_truncate_guard
  ON asset_catalog_rights_decisions;
DROP TRIGGER asset_catalog_versions_truncate_guard
  ON asset_catalog_versions;
DROP TRIGGER step_runs_asset_resolution_snapshot_immutable ON step_runs;
DROP FUNCTION protect_step_run_asset_resolution_snapshot();
DROP TRIGGER asset_catalog_rights_decisions_immutable
  ON asset_catalog_rights_decisions;
DROP TRIGGER asset_catalog_versions_immutable
  ON asset_catalog_versions;
DROP FUNCTION protect_asset_catalog_evidence();
DROP TABLE asset_catalog_rights_decisions;
DROP TABLE asset_catalog_versions;
ALTER TABLE step_runs
  DROP CONSTRAINT step_runs_asset_resolution_group_valid,
  DROP COLUMN asset_resolution_snapshot,
  DROP COLUMN asset_resolution_content_hash,
  DROP COLUMN asset_resolution_evaluated_at;
