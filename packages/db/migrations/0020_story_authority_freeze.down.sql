DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM stories
    WHERE frozen_strategy_version_id IS NOT NULL
      OR frozen_template_version_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION
      'Migration 0020 rollback would destroy Story authority freeze evidence';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION protect_approved_story()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'APPROVED'
    AND (
      NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
      OR NEW.channel_profile_id
        IS DISTINCT FROM OLD.channel_profile_id
      OR NEW.topic_candidate_id
        IS DISTINCT FROM OLD.topic_candidate_id
      OR NEW.title IS DISTINCT FROM OLD.title
      OR NEW.angle IS DISTINCT FROM OLD.angle
      OR NEW.promise IS DISTINCT FROM OLD.promise
      OR NEW.why_now IS DISTINCT FROM OLD.why_now
      OR NEW.viewer_value IS DISTINCT FROM OLD.viewer_value
      OR NEW.editorial_opportunity_ref
        IS DISTINCT FROM OLD.editorial_opportunity_ref
      OR NEW.differentiation_statement
        IS DISTINCT FROM OLD.differentiation_statement
      OR NEW.audience IS DISTINCT FROM OLD.audience
      OR NEW.summary IS DISTINCT FROM OLD.summary
      OR NEW.risk_level IS DISTINCT FROM OLD.risk_level
      OR NEW.facts_version IS DISTINCT FROM OLD.facts_version
    )
  THEN
    RAISE EXCEPTION
      'Approved story content cannot be modified';
  END IF;

  RETURN NEW;
END;
$$;

ALTER TABLE stories
  DROP CONSTRAINT stories_approval_authority_freeze_valid,
  DROP CONSTRAINT stories_frozen_template_scope_fk,
  DROP CONSTRAINT stories_frozen_strategy_scope_fk,
  DROP COLUMN frozen_template_version_id,
  DROP COLUMN frozen_strategy_version_id;

ALTER TABLE template_versions
  DROP CONSTRAINT template_versions_id_scope_unique_0020;

ALTER TABLE strategy_versions
  DROP CONSTRAINT strategy_versions_id_scope_unique_0020;
