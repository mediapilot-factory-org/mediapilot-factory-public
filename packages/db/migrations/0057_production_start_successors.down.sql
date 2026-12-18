LOCK TABLE story_approved_kickoff_receipts, production_runs IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM story_approved_kickoff_receipts WHERE previous_kickoff_receipt_id IS NOT NULL
    UNION ALL
    SELECT 1 FROM production_runs WHERE previous_kickoff_receipt_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Cannot remove durable successor kickoff evidence';
  END IF;
  IF EXISTS (
    SELECT 1 FROM production_start_authorizations WHERE evidence->'command' ? 'storyboardJson'
  ) THEN
    RAISE EXCEPTION 'Cannot remove durable explicit storyboard start evidence';
  END IF;
  IF EXISTS (
    SELECT 1 FROM production_start_authorizations WHERE octet_length(evidence::text)>262144
  ) THEN
    RAISE EXCEPTION 'Cannot shrink durable storyboard start evidence';
  END IF;
END;
$$;

DROP TRIGGER story_approved_kickoff_receipts_successor_scope ON story_approved_kickoff_receipts;
DROP FUNCTION enforce_successor_kickoff_receipt_scope();
DROP TRIGGER production_runs_successor_receipt_consistent ON production_runs;
DROP FUNCTION enforce_production_run_successor_receipt();
DROP INDEX production_runs_active_unique;
ALTER TABLE production_runs DROP COLUMN previous_kickoff_receipt_id;
CREATE UNIQUE INDEX production_runs_active_unique
  ON production_runs (story_id, channel_profile_id, format_type)
  WHERE status IN ('REQUESTED', 'RUNNING', 'READY_FOR_REVIEW', 'APPROVED');
DROP INDEX story_approved_kickoff_receipts_original_story_unique;
DROP INDEX story_approved_kickoff_receipts_original_event_unique;

ALTER TABLE story_approved_kickoff_receipts
  DROP COLUMN previous_kickoff_receipt_id,
  ADD CONSTRAINT story_approved_kickoff_receipts_outbox_unique UNIQUE (outbox_event_id),
  ADD CONSTRAINT story_approved_kickoff_receipts_logical_unique UNIQUE (workspace_id, story_id, story_version);

ALTER TABLE production_start_authorizations
  DROP CONSTRAINT production_start_authorizations_check,
  ADD CONSTRAINT production_start_authorizations_check CHECK (
    COALESCE(jsonb_typeof(evidence)='object' AND octet_length(evidence::text)<=262144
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
