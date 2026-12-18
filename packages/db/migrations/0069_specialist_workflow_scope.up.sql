-- B5a: extend the existing workflow authority, not a second registry.
-- Special scope stays PENDING, with no executable steps, until B5 admission
-- and routing have been qualified. Historical production runs keep defaults.
LOCK TABLE workflow_runs, step_runs IN ACCESS EXCLUSIVE MODE;

ALTER TABLE workflow_runs
  ADD COLUMN workflow_scope text NOT NULL DEFAULT 'PRODUCTION',
  ADD COLUMN mission_channel_profile_id uuid,
  ADD CONSTRAINT workflow_runs_mission_channel_fk FOREIGN KEY (mission_channel_profile_id)
    REFERENCES channel_profiles(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT workflow_runs_scope_valid CHECK (
    (workflow_scope='PRODUCTION' AND production_run_id IS NOT NULL AND mission_channel_profile_id IS NULL)
    OR (workflow_scope='SPECIALIST_MISSION' AND production_run_id IS NULL AND mission_channel_profile_id IS NOT NULL)
  ),
  ADD CONSTRAINT workflow_runs_mission_inactive_b5a CHECK (
    workflow_scope <> 'SPECIALIST_MISSION' OR
    (status='PENDING' AND current_stage IS NULL AND started_at IS NULL AND finished_at IS NULL)
  );

ALTER TABLE workflow_runs ALTER COLUMN production_run_id DROP NOT NULL;

CREATE OR REPLACE FUNCTION enforce_workflow_run_relations()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  production_workspace_id uuid;
  linked_workflow_run_id uuid;
  definition_status text;
  definition_key text;
  mission_workspace_id uuid;
BEGIN
  SELECT key, status INTO STRICT definition_key, definition_status
    FROM workflow_definitions WHERE id=NEW.workflow_definition_id;
  IF NEW.workflow_scope='SPECIALIST_MISSION' THEN
    IF definition_key <> 'specialist-mission' OR (TG_OP='INSERT' AND definition_status <> 'PUBLISHED') THEN
      RAISE EXCEPTION 'Specialist mission requires its own published workflow definition';
    END IF;
    SELECT workspace_id INTO STRICT mission_workspace_id
      FROM channel_profiles WHERE id=NEW.mission_channel_profile_id;
    IF mission_workspace_id IS DISTINCT FROM NEW.workspace_id THEN
      RAISE EXCEPTION 'A specialist mission and its channel must belong to the same workspace';
    END IF;
    RETURN NEW;
  END IF;
  IF definition_key='specialist-mission' THEN
    RAISE EXCEPTION 'Specialist workflow definitions cannot be used for production';
  END IF;
  SELECT
    workspace_id,
    workflow_run_id
  INTO STRICT
    production_workspace_id,
    linked_workflow_run_id
  FROM production_runs
  WHERE id = NEW.production_run_id;

  IF NEW.workspace_id
    IS DISTINCT FROM production_workspace_id
  THEN
    RAISE EXCEPTION
      'A workflow run and its production run must belong to the same workspace';
  END IF;

  IF linked_workflow_run_id IS NOT NULL
    AND linked_workflow_run_id IS DISTINCT FROM NEW.id
  THEN
    RAISE EXCEPTION
      'A production run is already linked to another workflow run';
  END IF;

  SELECT status
  INTO STRICT definition_status
  FROM workflow_definitions
  WHERE id = NEW.workflow_definition_id;

  IF TG_OP = 'INSERT'
    AND definition_status <> 'PUBLISHED'
  THEN
    RAISE EXCEPTION
      'A workflow run must use a published workflow definition';
  END IF;

  RETURN NEW;
END;
$$;

-- The original trigger already protects changes to workspace/definition/production.
CREATE FUNCTION prevent_workflow_mission_scope_change_0069()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.workflow_scope IS DISTINCT FROM OLD.workflow_scope OR
     NEW.mission_channel_profile_id IS DISTINCT FROM OLD.mission_channel_profile_id THEN
    RAISE EXCEPTION 'A workflow mission scope and channel cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER workflow_runs_mission_scope_immutable_0069
BEFORE UPDATE OF workflow_scope, mission_channel_profile_id ON workflow_runs
FOR EACH ROW EXECUTE FUNCTION prevent_workflow_mission_scope_change_0069();

-- Explicit fail-closed gate: no Core admission, step dispatch or provider
-- calls in B5a. A later migration may replace this gate only with tested routing.
CREATE FUNCTION prevent_specialist_step_admission_0069()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  scope_value text;
BEGIN
  SELECT workflow_scope INTO scope_value FROM workflow_runs WHERE id=NEW.workflow_run_id;
  IF scope_value='SPECIALIST_MISSION' THEN
    RAISE EXCEPTION 'Specialist step admission is not qualified (B5a)';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER specialist_step_admission_closed_0069
BEFORE INSERT ON step_runs FOR EACH ROW EXECUTE FUNCTION prevent_specialist_step_admission_0069();
