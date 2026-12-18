ALTER TABLE strategy_versions
  ADD CONSTRAINT strategy_versions_id_scope_unique_0020
    UNIQUE (id, workspace_id, channel_profile_id);

ALTER TABLE template_versions
  ADD CONSTRAINT template_versions_id_scope_unique_0020
    UNIQUE (id, workspace_id, channel_profile_id);

ALTER TABLE stories
  ADD COLUMN frozen_strategy_version_id uuid,
  ADD COLUMN frozen_template_version_id uuid,

  ADD CONSTRAINT stories_frozen_strategy_scope_fk
    FOREIGN KEY (
      frozen_strategy_version_id,
      workspace_id,
      channel_profile_id
    )
    REFERENCES strategy_versions (
      id,
      workspace_id,
      channel_profile_id
    )
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  ADD CONSTRAINT stories_frozen_template_scope_fk
    FOREIGN KEY (
      frozen_template_version_id,
      workspace_id,
      channel_profile_id
    )
    REFERENCES template_versions (
      id,
      workspace_id,
      channel_profile_id
    )
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  ADD CONSTRAINT stories_approval_authority_freeze_valid
    CHECK (
      (
        status = 'APPROVED'
        AND frozen_strategy_version_id IS NOT NULL
        AND frozen_template_version_id IS NOT NULL
      )
      OR (
        status <> 'APPROVED'
        AND frozen_strategy_version_id IS NULL
        AND frozen_template_version_id IS NULL
      )
    ) NOT VALID;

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
      OR NEW.frozen_strategy_version_id
        IS DISTINCT FROM OLD.frozen_strategy_version_id
      OR NEW.frozen_template_version_id
        IS DISTINCT FROM OLD.frozen_template_version_id
    )
  THEN
    RAISE EXCEPTION
      'Approved story content and authority freeze cannot be modified';
  END IF;

  RETURN NEW;
END;
$$;
