ALTER TABLE story_approved_kickoff_receipts
  ADD COLUMN previous_kickoff_receipt_id uuid
    REFERENCES story_approved_kickoff_receipts (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT story_approved_kickoff_receipts_previous_unique UNIQUE (previous_kickoff_receipt_id),
  ADD CONSTRAINT story_approved_kickoff_receipts_previous_distinct CHECK (previous_kickoff_receipt_id <> id),
  DROP CONSTRAINT story_approved_kickoff_receipts_outbox_unique,
  DROP CONSTRAINT story_approved_kickoff_receipts_logical_unique;

CREATE UNIQUE INDEX story_approved_kickoff_receipts_original_event_unique
  ON story_approved_kickoff_receipts (outbox_event_id)
  WHERE previous_kickoff_receipt_id IS NULL;

CREATE UNIQUE INDEX story_approved_kickoff_receipts_original_story_unique
  ON story_approved_kickoff_receipts (workspace_id, story_id, story_version)
  WHERE previous_kickoff_receipt_id IS NULL;

CREATE FUNCTION enforce_successor_kickoff_receipt_scope()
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

CREATE TRIGGER story_approved_kickoff_receipts_successor_scope
BEFORE INSERT ON story_approved_kickoff_receipts
FOR EACH ROW EXECUTE FUNCTION enforce_successor_kickoff_receipt_scope();

ALTER TABLE production_runs
  ADD COLUMN previous_kickoff_receipt_id uuid
    REFERENCES story_approved_kickoff_receipts (id) ON UPDATE RESTRICT ON DELETE RESTRICT;

CREATE FUNCTION enforce_production_run_successor_receipt()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  expected_previous uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.previous_kickoff_receipt_id IS DISTINCT FROM OLD.previous_kickoff_receipt_id THEN
    RAISE EXCEPTION 'A production run successor receipt scope cannot be changed';
  END IF;
  IF NEW.kickoff_receipt_id IS NULL THEN
    IF NEW.previous_kickoff_receipt_id IS NOT NULL THEN
      RAISE EXCEPTION 'A successor production requires its exact durable kickoff receipt';
    END IF;
  ELSE
    SELECT previous_kickoff_receipt_id INTO STRICT expected_previous
    FROM story_approved_kickoff_receipts WHERE id = NEW.kickoff_receipt_id;
    IF NEW.previous_kickoff_receipt_id IS DISTINCT FROM expected_previous THEN
      RAISE EXCEPTION 'A successor production requires its exact durable kickoff receipt';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER production_runs_successor_receipt_consistent
BEFORE INSERT OR UPDATE OF kickoff_receipt_id, previous_kickoff_receipt_id ON production_runs
FOR EACH ROW EXECUTE FUNCTION enforce_production_run_successor_receipt();

-- Historical and ordinary first launches retain their original active-run uniqueness.
-- A distinct, audited successor receipt is already consumed at most once (0022).
DROP INDEX production_runs_active_unique;
CREATE UNIQUE INDEX production_runs_active_unique
  ON production_runs (story_id, channel_profile_id, format_type)
  WHERE status IN ('REQUESTED', 'RUNNING', 'READY_FOR_REVIEW', 'APPROVED')
    AND previous_kickoff_receipt_id IS NULL;

-- 0055 references multiple columns in this unnamed CHECK, so PostgreSQL names it
-- production_start_authorizations_check (not the single-column evidence_check).
ALTER TABLE production_start_authorizations
  DROP CONSTRAINT production_start_authorizations_check,
  ADD CONSTRAINT production_start_authorizations_check CHECK (
    COALESCE(jsonb_typeof(evidence)='object' AND octet_length(evidence::text)<=1048576
      AND evidence->>'schemaVersion'='production-start.v1'
      AND evidence->>'kickoffReceiptId'=kickoff_receipt_id::text
      AND evidence->>'actorId'=authorized_by::text
      AND (evidence->>'authorizedAt')::timestamptz=authorized_at
      AND evidence#>>'{command,commandId}'=command_id::text
      AND (evidence#>>'{command,maximumMinor}')::bigint>0
      AND evidence#>>'{command,currency}' ~ '^[A-Z]{3}$'
      AND evidence#>>'{command,editorialDossierContentHash}' ~ '^[0-9a-f]{64}$'
      AND evidence#>>'{command,sourceDossier,contentHash}'=evidence#>>'{command,dossierHash}',false)
  );
