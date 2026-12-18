DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM story_approved_kickoff_receipts child JOIN story_approved_kickoff_receipts parent
   ON parent.id=child.previous_kickoff_receipt_id WHERE child.correlation_id<>parent.correlation_id)
 OR EXISTS (SELECT 1 FROM editorial_dossiers WHERE parent_target_key IS NOT NULL)
 OR EXISTS (SELECT 1 FROM script_versions WHERE editorial_revision_key IS NOT NULL) THEN
  RAISE EXCEPTION 'Cannot remove durable editorial revision successor evidence';
 END IF;
END $$;
DROP TRIGGER script_versions_editorial_revision_scope ON script_versions;
DROP FUNCTION enforce_script_editorial_revision_scope();
DROP INDEX script_versions_one_approved_per_revision;
DROP INDEX script_versions_one_approved_per_format;
CREATE UNIQUE INDEX script_versions_one_approved_per_format ON script_versions(story_id,format_key) WHERE status='APPROVED';
DROP INDEX script_versions_revision_idempotency_unique;
DROP INDEX script_versions_idempotency_unique;
ALTER TABLE script_versions ADD CONSTRAINT script_versions_idempotency_unique UNIQUE(story_id,prompt_version_id,input_hash,format_key);
ALTER TABLE script_versions DROP COLUMN editorial_revision_key;
DROP INDEX editorial_dossier_revision_correlation_unique;
ALTER TABLE editorial_dossiers DROP COLUMN parent_target_key;
CREATE OR REPLACE FUNCTION enforce_successor_kickoff_receipt_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.previous_kickoff_receipt_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM story_approved_kickoff_receipts AS previous
    JOIN production_runs AS production ON production.kickoff_receipt_id = previous.id
    WHERE previous.id = NEW.previous_kickoff_receipt_id
      AND previous.outbox_event_id = NEW.outbox_event_id
      AND previous.workspace_id = NEW.workspace_id
      AND previous.channel_profile_id = NEW.channel_profile_id
      AND previous.story_id = NEW.story_id
      AND previous.story_version = NEW.story_version
      AND previous.correlation_id = NEW.correlation_id
      AND previous.approved_by = NEW.approved_by
      AND previous.strategy_version_id = NEW.strategy_version_id
      AND previous.template_version_id = NEW.template_version_id
  ) THEN
    RAISE EXCEPTION 'A successor kickoff requires the exact consumed predecessor';
  END IF;
  RETURN NEW;
END;
$$;
