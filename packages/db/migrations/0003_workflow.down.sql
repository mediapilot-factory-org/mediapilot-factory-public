ALTER TABLE IF EXISTS production_runs
  DROP CONSTRAINT IF EXISTS production_runs_workflow_run_fk;

DROP TABLE IF EXISTS job_attempts;
DROP TABLE IF EXISTS step_runs;
DROP TABLE IF EXISTS workflow_runs;
DROP TABLE IF EXISTS workflow_definitions;
DROP TABLE IF EXISTS production_runs;

DROP FUNCTION IF EXISTS protect_final_job_attempt();
DROP FUNCTION IF EXISTS prevent_job_attempt_identity_change();
DROP FUNCTION IF EXISTS prevent_step_run_scope_change();
DROP FUNCTION IF EXISTS protect_final_step_run();
DROP FUNCTION IF EXISTS prevent_workflow_run_scope_change();
DROP FUNCTION IF EXISTS prevent_production_run_scope_change();
DROP FUNCTION IF EXISTS enforce_workflow_run_relations();
DROP FUNCTION IF EXISTS enforce_production_run_relations();
DROP FUNCTION IF EXISTS protect_published_workflow_definition();
DROP FUNCTION IF EXISTS enforce_step_run_transition();
DROP FUNCTION IF EXISTS enforce_production_run_transition();

DROP FUNCTION IF EXISTS enforce_job_attempt_transition();
