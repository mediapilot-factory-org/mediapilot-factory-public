DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM production_runs
    WHERE kickoff_receipt_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION
      'Migration 0022 rollback would destroy durable production bootstrap evidence';
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS production_runs_kickoff_receipt_consistent
  ON production_runs;

DROP FUNCTION IF EXISTS enforce_production_run_kickoff_receipt();

DROP INDEX IF EXISTS production_runs_kickoff_receipt_unique;

ALTER TABLE production_runs
  DROP CONSTRAINT IF EXISTS production_runs_kickoff_receipt_fk,
  DROP COLUMN IF EXISTS kickoff_receipt_id;

CREATE OR REPLACE FUNCTION prevent_production_run_scope_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.story_id IS DISTINCT FROM OLD.story_id
    OR NEW.channel_profile_id
      IS DISTINCT FROM OLD.channel_profile_id
    OR NEW.format_type IS DISTINCT FROM OLD.format_type
    OR NEW.strategy_version_id
      IS DISTINCT FROM OLD.strategy_version_id
    OR NEW.template_version_id
      IS DISTINCT FROM OLD.template_version_id
  THEN
    RAISE EXCEPTION
      'A production run scope and frozen versions cannot be changed';
  END IF;

  IF OLD.workflow_run_id IS NOT NULL
    AND NEW.workflow_run_id
      IS DISTINCT FROM OLD.workflow_run_id
  THEN
    RAISE EXCEPTION
      'A production run workflow link cannot be replaced or removed';
  END IF;

  RETURN NEW;
END;
$$;
