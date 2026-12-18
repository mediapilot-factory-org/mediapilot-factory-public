CREATE OR REPLACE FUNCTION enforce_story_relations()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  profile_workspace_id uuid;
  candidate_workspace_id uuid;
  candidate_channel_profile_id uuid;
BEGIN
  SELECT workspace_id
  INTO STRICT profile_workspace_id
  FROM channel_profiles
  WHERE id = NEW.channel_profile_id;

  IF NEW.workspace_id IS DISTINCT FROM profile_workspace_id THEN
    RAISE EXCEPTION
      'A story and its channel profile must share a workspace';
  END IF;

  IF NEW.topic_candidate_id IS NOT NULL THEN
    SELECT workspace_id, channel_profile_id
    INTO STRICT
      candidate_workspace_id,
      candidate_channel_profile_id
    FROM topic_candidates
    WHERE id = NEW.topic_candidate_id;

    IF NEW.workspace_id IS DISTINCT FROM candidate_workspace_id THEN
      RAISE EXCEPTION
        'A story and its topic candidate must share a workspace';
    END IF;

    IF NEW.channel_profile_id
      IS DISTINCT FROM candidate_channel_profile_id
    THEN
      RAISE EXCEPTION
        'A story and its topic candidate must share a channel profile';
    END IF;
  END IF;

  IF NEW.approved_by IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM workspace_memberships
      WHERE workspace_id = NEW.workspace_id
        AND user_id = NEW.approved_by
    )
  THEN
    RAISE EXCEPTION
      'A story approver must belong to the story workspace';
  END IF;

  IF NEW.status = 'APPROVED' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM story_sources
      WHERE story_id = NEW.id
        AND role = 'PRIMARY'
        AND verified_at IS NOT NULL
        AND verified_by IS NOT NULL
    )
    THEN
      RAISE EXCEPTION
        'An approved story requires a verified PRIMARY source';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM story_facts
      WHERE story_id = NEW.id
        AND status = 'VERIFIED'
    )
    THEN
      RAISE EXCEPTION
        'An approved story requires at least one verified fact';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM story_facts
      WHERE story_id = NEW.id
        AND status IN ('UNVERIFIED', 'DISPUTED')
    )
    THEN
      RAISE EXCEPTION
        'An approved story cannot contain unresolved facts';
    END IF;
  END IF;

  RETURN NEW;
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
  DROP COLUMN differentiation_statement,
  DROP COLUMN editorial_opportunity_ref,
  DROP COLUMN viewer_value,
  DROP COLUMN why_now,
  DROP COLUMN promise;
