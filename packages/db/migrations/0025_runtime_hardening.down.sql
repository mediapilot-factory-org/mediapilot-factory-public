DROP TRIGGER IF EXISTS production_quality_policy_authorities_immutable
  ON production_quality_policy_authorities;
DROP TABLE IF EXISTS production_quality_policy_authorities;

DROP TRIGGER IF EXISTS quality_policy_evaluation_evidence_immutable
  ON quality_policy_evaluation_evidence;
DROP TABLE IF EXISTS quality_policy_evaluation_evidence;

DROP TRIGGER IF EXISTS editorial_golden_evaluations_immutable
  ON editorial_golden_evaluations;
DROP TABLE IF EXISTS editorial_golden_evaluations;

DROP TRIGGER IF EXISTS script_review_decisions_immutable
  ON script_review_decisions;
DROP TABLE IF EXISTS script_review_decisions;

DROP FUNCTION IF EXISTS reject_runtime_authority_change();

ALTER TABLE job_attempts
  DROP CONSTRAINT IF EXISTS job_attempts_reconciliation_state_valid,
  DROP CONSTRAINT IF EXISTS job_attempts_reconciliation_evidence_valid,
  DROP CONSTRAINT IF EXISTS job_attempts_reconciled_by_fk,
  DROP COLUMN IF EXISTS reconciled_at,
  DROP COLUMN IF EXISTS reconciled_by,
  DROP COLUMN IF EXISTS reconciliation_evidence;

DROP INDEX IF EXISTS job_attempts_step_attempt_unique;

ALTER TABLE step_runs
  DROP CONSTRAINT IF EXISTS step_runs_voice_d6_budget_valid,
  DROP CONSTRAINT IF EXISTS step_runs_manual_retry_budget_valid,
  DROP CONSTRAINT IF EXISTS step_runs_max_manual_retries_valid,
  DROP COLUMN IF EXISTS max_manual_retries;

DROP TRIGGER IF EXISTS api_credentials_identity_immutable
  ON api_credentials;
DROP FUNCTION IF EXISTS protect_api_credential_identity();
DROP TABLE IF EXISTS api_credentials;
