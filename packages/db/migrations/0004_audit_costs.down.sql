DROP TABLE IF EXISTS audit_logs;
DROP TABLE IF EXISTS cost_ledger_entries;

DROP FUNCTION IF EXISTS protect_confirmed_cost_ledger_entry();
DROP FUNCTION IF EXISTS enforce_cost_ledger_entry_relations();
