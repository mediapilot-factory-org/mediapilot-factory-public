ALTER TABLE production_runs
  ADD COLUMN kickoff_receipt_id uuid,

  ADD CONSTRAINT production_runs_kickoff_receipt_fk
    FOREIGN KEY (kickoff_receipt_id)
    REFERENCES story_approved_kickoff_receipts (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT;

CREATE UNIQUE INDEX production_runs_kickoff_receipt_unique
  ON production_runs (kickoff_receipt_id)
  WHERE kickoff_receipt_id IS NOT NULL;

CREATE FUNCTION enforce_production_run_kickoff_receipt()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  receipt record;
BEGIN
  IF NEW.kickoff_receipt_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT
    workspace_id,
    channel_profile_id,
    story_id,
    strategy_version_id,
    template_version_id
  INTO STRICT receipt
  FROM story_approved_kickoff_receipts
  WHERE id = NEW.kickoff_receipt_id;

  IF NEW.workspace_id IS DISTINCT FROM receipt.workspace_id
    OR NEW.channel_profile_id
      IS DISTINCT FROM receipt.channel_profile_id
    OR NEW.story_id IS DISTINCT FROM receipt.story_id
    OR NEW.strategy_version_id
      IS DISTINCT FROM receipt.strategy_version_id
    OR NEW.template_version_id
      IS DISTINCT FROM receipt.template_version_id
  THEN
    RAISE EXCEPTION
      'A ProductionRun must match its durable StoryApproved kickoff receipt';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER production_runs_kickoff_receipt_consistent
BEFORE INSERT OR UPDATE OF
  kickoff_receipt_id,
  workspace_id,
  channel_profile_id,
  story_id,
  strategy_version_id,
  template_version_id
ON production_runs
FOR EACH ROW
EXECUTE FUNCTION enforce_production_run_kickoff_receipt();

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
    OR NEW.kickoff_receipt_id
      IS DISTINCT FROM OLD.kickoff_receipt_id
  THEN
    RAISE EXCEPTION
      'A production run scope, frozen versions, and kickoff receipt cannot be changed';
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
