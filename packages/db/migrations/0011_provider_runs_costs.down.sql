DROP TRIGGER IF EXISTS
  script_versions_provider_run_consistent
  ON script_versions;

DROP FUNCTION IF EXISTS
  enforce_script_version_provider_run_relation();

DROP INDEX IF EXISTS
  script_versions_provider_run_unique;

ALTER TABLE script_versions
  DROP CONSTRAINT IF EXISTS
    script_versions_provider_run_fk;

DROP INDEX IF EXISTS
  cost_ledger_entries_provider_run_unique;

DROP TRIGGER IF EXISTS
  cost_ledger_entries_provider_run_consistent
  ON cost_ledger_entries;

DROP FUNCTION IF EXISTS
  enforce_provider_run_cost_relation();

ALTER TABLE cost_ledger_entries
  DROP CONSTRAINT IF EXISTS
    cost_ledger_entries_provider_run_type_valid;

ALTER TABLE cost_ledger_entries
  DROP CONSTRAINT IF EXISTS
    cost_ledger_entries_provider_run_workspace_fk;

DROP TRIGGER IF EXISTS
  script_versions_content_immutable
  ON script_versions;

UPDATE script_versions
SET provider_run_id = NULL
WHERE provider_run_id IS NOT NULL;

CREATE TRIGGER script_versions_content_immutable
  BEFORE UPDATE OR DELETE
  ON script_versions
  FOR EACH ROW
  EXECUTE FUNCTION protect_script_version_content();

ALTER TABLE script_versions
  ADD CONSTRAINT
    script_versions_provider_reserved
  CHECK (provider_run_id IS NULL);

DROP TRIGGER IF EXISTS
  cost_ledger_entries_confirmed_protected
  ON cost_ledger_entries;

UPDATE cost_ledger_entries
SET provider_run_id = NULL
WHERE provider_run_id IS NOT NULL;

CREATE TRIGGER
  cost_ledger_entries_confirmed_protected
  BEFORE UPDATE OR DELETE
  ON cost_ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION
    protect_confirmed_cost_ledger_entry();

DROP TRIGGER IF EXISTS
  provider_runs_terminal_protected
  ON provider_runs;

DROP FUNCTION IF EXISTS
  protect_provider_run();

DROP TABLE IF EXISTS provider_runs;