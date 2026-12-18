DROP TABLE asset_usage_ledger_entries;
DROP FUNCTION reject_asset_usage_ledger_mutation_0016();

ALTER TABLE production_runs
  DROP CONSTRAINT production_runs_scope_unique_0016;

ALTER TABLE stories
  DROP CONSTRAINT stories_id_workspace_channel_unique_0016;

ALTER TABLE channel_profiles
  DROP CONSTRAINT channel_profiles_id_workspace_unique_0016;
