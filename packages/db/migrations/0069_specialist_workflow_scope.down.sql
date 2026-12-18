-- Do not remove any admitted mission or its history during rollback.
LOCK TABLE workflow_runs, step_runs IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM workflow_runs WHERE workflow_scope='SPECIALIST_MISSION') THEN
    RAISE EXCEPTION 'Cannot roll back 0069 while specialist mission workflows exist';
  END IF;
END;
$$;
DROP TRIGGER specialist_step_admission_closed_0069 ON step_runs;
DROP FUNCTION prevent_specialist_step_admission_0069();
DROP TRIGGER workflow_runs_mission_scope_immutable_0069 ON workflow_runs;
DROP FUNCTION prevent_workflow_mission_scope_change_0069();

CREATE OR REPLACE FUNCTION enforce_workflow_run_relations()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  production_workspace_id uuid;
  linked_workflow_run_id uuid;
  definition_status text;
BEGIN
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

ALTER TABLE workflow_runs ALTER COLUMN production_run_id SET NOT NULL;
ALTER TABLE workflow_runs DROP CONSTRAINT workflow_runs_mission_inactive_b5a,
  DROP CONSTRAINT workflow_runs_scope_valid, DROP CONSTRAINT workflow_runs_mission_channel_fk,
  DROP COLUMN mission_channel_profile_id, DROP COLUMN workflow_scope;
