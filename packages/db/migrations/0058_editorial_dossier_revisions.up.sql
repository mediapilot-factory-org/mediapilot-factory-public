-- Historical rows keep NULL scope, their hashes and the original uniqueness semantics.
ALTER TABLE editorial_dossiers ADD COLUMN parent_target_key text
 REFERENCES editorial_dossiers(target_key) ON UPDATE RESTRICT ON DELETE RESTRICT;
CREATE UNIQUE INDEX editorial_dossier_revision_correlation_unique
 ON editorial_dossiers(workspace_id,(target->>'correlationId')) WHERE parent_target_key IS NOT NULL;
ALTER TABLE script_versions ADD COLUMN editorial_revision_key text
 REFERENCES editorial_dossiers(target_key) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE script_versions DROP CONSTRAINT script_versions_idempotency_unique;
CREATE UNIQUE INDEX script_versions_idempotency_unique
 ON script_versions(story_id,prompt_version_id,input_hash,format_key) WHERE editorial_revision_key IS NULL;
CREATE UNIQUE INDEX script_versions_revision_idempotency_unique
 ON script_versions(story_id,prompt_version_id,input_hash,format_key,editorial_revision_key) WHERE editorial_revision_key IS NOT NULL;
DROP INDEX script_versions_one_approved_per_format;
CREATE UNIQUE INDEX script_versions_one_approved_per_format
 ON script_versions(story_id,format_key) WHERE status='APPROVED' AND editorial_revision_key IS NULL;
CREATE UNIQUE INDEX script_versions_one_approved_per_revision
 ON script_versions(story_id,format_key,editorial_revision_key) WHERE status='APPROVED' AND editorial_revision_key IS NOT NULL;

CREATE FUNCTION enforce_script_editorial_revision_scope() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_key text;
BEGIN
 IF TG_OP='UPDATE' AND NEW.editorial_revision_key IS DISTINCT FROM OLD.editorial_revision_key THEN
  RAISE EXCEPTION 'A script editorial revision identity is immutable';
 END IF;
 SELECT dossier.target_key INTO expected_key FROM provider_runs provider
 JOIN editorial_generation_claims claim ON claim.id::text=provider.metadata->>'claimId'
   AND claim.workspace_id=provider.workspace_id AND claim.route='IMPORT'
   AND claim.content_hash=provider.metadata->>'contentHash' AND claim.status IN ('CLAIMED','COMPLETE')
 JOIN editorial_dossiers dossier ON dossier.target_key=claim.target_key
   AND dossier.workspace_id=claim.workspace_id AND dossier.story_id=claim.story_id
   AND dossier.content_hash=claim.content_hash AND dossier.parent_target_key IS NOT NULL
 WHERE provider.id=NEW.provider_run_id AND provider.provider_type='EDITORIAL_IMPORT'
   AND claim.story_id=NEW.story_id AND dossier.target->>'inputHash'=NEW.input_hash
   AND dossier.target->>'promptVersionId'=NEW.prompt_version_id::text;
 IF NEW.editorial_revision_key IS DISTINCT FROM expected_key THEN
  RAISE EXCEPTION 'A script revision requires its exact durable editorial import claim';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER script_versions_editorial_revision_scope
 BEFORE INSERT OR UPDATE OF editorial_revision_key,provider_run_id,story_id,prompt_version_id,input_hash
 ON script_versions FOR EACH ROW EXECUTE FUNCTION enforce_script_editorial_revision_scope();

-- Preserve original receipts; admit a new correlation only for an explicitly audited correction.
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
      AND (previous.correlation_id = NEW.correlation_id OR EXISTS (
        SELECT 1 FROM production_start_authorizations parent_start
        JOIN editorial_dossiers next ON next.workspace_id=NEW.workspace_id AND next.story_id=NEW.story_id
        JOIN audit_logs imported ON imported.workspace_id=NEW.workspace_id
          AND imported.action='EDITORIAL_DOSSIER_REVISION_IMPORTED' AND imported.resource_id=next.target_key
        WHERE parent_start.kickoff_receipt_id=previous.id
          AND imported.after_summary->>'parentContentHash'=parent_start.evidence#>>'{command,editorialDossierContentHash}'
          AND imported.after_summary->>'contentHash'=next.content_hash
          AND imported.after_summary->>'targetKey'=next.target_key
          AND next.parent_target_key=imported.after_summary->>'parentTargetKey'
          AND next.target->>'correlationId'=NEW.correlation_id::text
          AND next.target->>'channelProfileId'=NEW.channel_profile_id::text
          AND next.target->>'storyVersion'=NEW.story_version::text
      ))
      AND previous.approved_by = NEW.approved_by
      AND previous.strategy_version_id = NEW.strategy_version_id
      AND previous.template_version_id = NEW.template_version_id
  ) THEN
    RAISE EXCEPTION 'A successor kickoff requires the exact consumed predecessor';
  END IF;
  RETURN NEW;
END;
$$;
