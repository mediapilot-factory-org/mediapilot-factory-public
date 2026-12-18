CREATE TABLE api_credentials (
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  token_hash text NOT NULL,
  label text NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE',
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,

  CONSTRAINT api_credentials_pkey PRIMARY KEY (id),
  CONSTRAINT api_credentials_user_fk
    FOREIGN KEY (user_id) REFERENCES users (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT api_credentials_token_hash_valid
    CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT api_credentials_label_valid
    CHECK (btrim(label) <> '' AND length(label) <= 128),
  CONSTRAINT api_credentials_status_valid
    CHECK (status IN ('ACTIVE', 'REVOKED')),
  CONSTRAINT api_credentials_expiry_valid
    CHECK (expires_at IS NULL OR expires_at > created_at),
  CONSTRAINT api_credentials_last_used_valid
    CHECK (last_used_at IS NULL OR last_used_at >= created_at)
);

CREATE UNIQUE INDEX api_credentials_token_hash_unique
  ON api_credentials (token_hash);
CREATE INDEX api_credentials_active_user_idx
  ON api_credentials (user_id, expires_at)
  WHERE status = 'ACTIVE';

CREATE FUNCTION protect_api_credential_identity()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'API credential identity cannot be changed';
  END IF;
  IF OLD.status = 'REVOKED' AND NEW.status <> 'REVOKED' THEN
    RAISE EXCEPTION 'A revoked API credential cannot be reactivated';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER api_credentials_identity_immutable
BEFORE UPDATE ON api_credentials
FOR EACH ROW EXECUTE FUNCTION protect_api_credential_identity();

ALTER TABLE step_runs
  ADD COLUMN max_manual_retries integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM step_runs
    WHERE manual_retry_count > 10
      OR (
        step_key = 'media.generate_voice'
        AND (max_attempts <> 1 OR manual_retry_count <> 0)
      )
  ) THEN
    RAISE EXCEPTION
      'Legacy StepRun retry evidence violates bounded recovery or voice D6 authority';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM job_attempts
    GROUP BY step_run_id, attempt_number
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Legacy JobAttempt evidence contains duplicate StepRun attempt identities';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM job_attempts
    WHERE recovery_policy = 'RECONCILE_BEFORE_REPLAY'
      AND replay_authorized_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION
      'Legacy JobAttempt replay authorization lacks required reconciliation evidence';
  END IF;
END;
$$;

UPDATE step_runs
SET max_manual_retries = GREATEST(1, manual_retry_count)
WHERE step_key <> 'media.generate_voice';

UPDATE step_runs
SET max_manual_retries = 0
WHERE step_key = 'media.generate_voice';

ALTER TABLE step_runs
  ADD CONSTRAINT step_runs_max_manual_retries_valid
    CHECK (max_manual_retries BETWEEN 0 AND 10),
  ADD CONSTRAINT step_runs_manual_retry_budget_valid
    CHECK (manual_retry_count <= max_manual_retries),
  ADD CONSTRAINT step_runs_voice_d6_budget_valid
    CHECK (
      step_key <> 'media.generate_voice'
      OR (
        max_attempts = 1
        AND max_manual_retries = 0
      )
    );

CREATE UNIQUE INDEX job_attempts_step_attempt_unique
  ON job_attempts (step_run_id, attempt_number);

ALTER TABLE job_attempts
  ADD COLUMN reconciliation_evidence jsonb,
  ADD COLUMN reconciled_by uuid,
  ADD COLUMN reconciled_at timestamptz,
  ADD CONSTRAINT job_attempts_reconciled_by_fk
    FOREIGN KEY (reconciled_by) REFERENCES users (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT job_attempts_reconciliation_evidence_valid
    CHECK (
      reconciliation_evidence IS NULL
      OR (
        jsonb_typeof(reconciliation_evidence) = 'object'
        AND reconciliation_evidence ? 'schemaVersion'
        AND reconciliation_evidence ? 'evidenceHash'
        AND reconciliation_evidence ->> 'schemaVersion' =
          'step-reconciliation-evidence.v1'
        AND reconciliation_evidence ->> 'evidenceHash'
          ~ '^[0-9a-f]{64}$'
      )
    ),
  ADD CONSTRAINT job_attempts_reconciliation_state_valid
    CHECK (
      (
        recovery_policy = 'AUTOMATIC'
        AND replay_authorized_at IS NULL
        AND reconciliation_evidence IS NULL
        AND reconciled_by IS NULL
        AND reconciled_at IS NULL
      )
      OR (
        recovery_policy = 'RECONCILE_BEFORE_REPLAY'
        AND (
          (
            replay_authorized_at IS NULL
            AND reconciliation_evidence IS NULL
            AND reconciled_by IS NULL
            AND reconciled_at IS NULL
          )
          OR (
            replay_authorized_at IS NOT NULL
            AND reconciliation_evidence IS NOT NULL
            AND reconciled_by IS NOT NULL
            AND reconciled_at IS NOT NULL
            AND replay_authorized_at = reconciled_at
          )
        )
      )
    );

CREATE TABLE script_review_decisions (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  script_version_id uuid NOT NULL,
  reviewer_id uuid NOT NULL,
  decision text NOT NULL,
  reason text NOT NULL,
  correlation_id uuid NOT NULL,
  decision_snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT script_review_decisions_pkey PRIMARY KEY (id),
  CONSTRAINT script_review_decisions_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT script_review_decisions_script_fk
    FOREIGN KEY (script_version_id) REFERENCES script_versions (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT script_review_decisions_reviewer_fk
    FOREIGN KEY (reviewer_id) REFERENCES users (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT script_review_decisions_decision_valid
    CHECK (decision IN ('APPROVE', 'REJECT')),
  CONSTRAINT script_review_decisions_reason_valid
    CHECK (btrim(reason) <> '' AND length(reason) <= 1024),
  CONSTRAINT script_review_decisions_snapshot_valid
    CHECK (
      jsonb_typeof(decision_snapshot) = 'object'
      AND decision_snapshot ->> 'schemaVersion' =
        'script-review-decision.v1'
      AND decision_snapshot ->> 'decisionId' = id::text
      AND decision_snapshot ->> 'workspaceId' = workspace_id::text
      AND decision_snapshot ->> 'scriptVersionId' = script_version_id::text
      AND decision_snapshot ->> 'reviewerId' = reviewer_id::text
      AND decision_snapshot ->> 'decision' = decision
      AND decision_snapshot ->> 'reason' = reason
      AND decision_snapshot ->> 'correlationId' = correlation_id::text
    )
);

CREATE UNIQUE INDEX script_review_decisions_script_unique
  ON script_review_decisions (script_version_id);

CREATE FUNCTION reject_runtime_authority_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER script_review_decisions_immutable
BEFORE UPDATE OR DELETE ON script_review_decisions
FOR EACH ROW EXECUTE FUNCTION reject_runtime_authority_change();

CREATE TABLE editorial_golden_evaluations (
  source_evidence_id text NOT NULL,
  workspace_id uuid NOT NULL,
  story_id uuid NOT NULL,
  script_version_id uuid NOT NULL,
  source_readiness_hash text NOT NULL,
  source_readiness_snapshot jsonb NOT NULL,
  measurement_hash text NOT NULL,
  measurement_snapshot jsonb NOT NULL,
  report_hash text NOT NULL,
  report_snapshot jsonb NOT NULL,
  produced_by_type text NOT NULL,
  produced_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT editorial_golden_evaluations_pkey PRIMARY KEY (source_evidence_id),
  CONSTRAINT editorial_golden_evaluations_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT editorial_golden_evaluations_story_fk
    FOREIGN KEY (story_id) REFERENCES stories (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT editorial_golden_evaluations_script_fk
    FOREIGN KEY (script_version_id) REFERENCES script_versions (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT editorial_golden_evaluations_identity_valid CHECK (
    source_evidence_id =
      'golden-editorial:' || script_version_id::text || ':' || measurement_hash
    AND source_readiness_hash ~ '^[0-9a-f]{64}$'
    AND measurement_hash ~ '^[0-9a-f]{64}$'
    AND report_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT editorial_golden_evaluations_snapshot_valid CHECK (
    jsonb_typeof(source_readiness_snapshot) = 'object'
    AND source_readiness_snapshot ->> 'sourceReadinessHash' = source_readiness_hash
    AND source_readiness_snapshot #>> '{subject,storyId}' = story_id::text
    AND source_readiness_snapshot #>> '{authority,evaluatorId}' =
      'mediapilot.golden-evaluator'
    AND jsonb_typeof(measurement_snapshot) = 'object'
    AND measurement_snapshot ->> 'measurementHash' = measurement_hash
    AND measurement_snapshot #>> '{subject,scriptVersionId}' =
      script_version_id::text
    AND measurement_snapshot #>> '{authority,evaluatorId}' =
      'mediapilot.golden-evaluator'
    AND jsonb_typeof(report_snapshot) = 'object'
    AND report_snapshot ->> 'reportHash' = report_hash
    AND report_snapshot ->> 'policyId' = 'mediapilot.editorial-quality-gate'
  ),
  CONSTRAINT editorial_golden_evaluations_producer_valid CHECK (
    produced_by_type = 'SYSTEM'
    AND produced_by_id = 'mediapilot.golden-evaluator'
  ),
  CONSTRAINT editorial_golden_evaluations_script_unique UNIQUE (script_version_id)
);

CREATE TRIGGER editorial_golden_evaluations_immutable
BEFORE UPDATE OR DELETE ON editorial_golden_evaluations
FOR EACH ROW EXECUTE FUNCTION reject_runtime_authority_change();

CREATE TABLE quality_policy_evaluation_evidence (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  production_run_id uuid NOT NULL,
  workflow_run_id uuid NOT NULL,
  gate text NOT NULL,
  report_hash text NOT NULL,
  report_snapshot jsonb NOT NULL,
  source_type text NOT NULL,
  source_evidence_id text NOT NULL,
  source_evidence_hash text NOT NULL,
  produced_by_type text NOT NULL DEFAULT 'SYSTEM',
  produced_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT quality_policy_evaluation_evidence_pkey PRIMARY KEY (id),
  CONSTRAINT quality_policy_evaluation_evidence_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT quality_policy_evaluation_evidence_production_fk
    FOREIGN KEY (production_run_id) REFERENCES production_runs (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT quality_policy_evaluation_evidence_workflow_fk
    FOREIGN KEY (workflow_run_id) REFERENCES workflow_runs (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT quality_policy_evaluation_evidence_gate_valid
    CHECK (gate IN ('RIGHTS', 'EDITORIAL', 'TECHNICAL')),
  CONSTRAINT quality_policy_evaluation_evidence_report_valid
    CHECK (
      report_hash ~ '^[0-9a-f]{64}$'
      AND jsonb_typeof(report_snapshot) = 'object'
      AND report_snapshot ->> 'reportHash' = report_hash
      AND report_snapshot ->> 'policyId' = CASE gate
        WHEN 'RIGHTS' THEN 'mediapilot.rights-automation-eligibility'
        WHEN 'EDITORIAL' THEN 'mediapilot.editorial-quality-gate'
        WHEN 'TECHNICAL' THEN 'mediapilot.technical-master-gates'
      END
    ),
  CONSTRAINT quality_policy_evaluation_evidence_source_valid
    CHECK (
      source_type = CASE gate
        WHEN 'RIGHTS' THEN 'ASSET_RIGHTS_LEDGER'
        WHEN 'EDITORIAL' THEN 'GOLDEN_EDITORIAL_EVALUATION'
        WHEN 'TECHNICAL' THEN 'FINAL_MEDIA_TECHNICAL_EVIDENCE'
      END
      AND btrim(source_evidence_id) <> ''
      AND length(source_evidence_id) <= 1024
      AND source_evidence_hash ~ '^[0-9a-f]{64}$'
      AND produced_by_type = 'SYSTEM'
      AND produced_by_id = CASE gate
        WHEN 'RIGHTS' THEN 'mediapilot.rights-automation'
        WHEN 'EDITORIAL' THEN 'mediapilot.golden-evaluator'
        WHEN 'TECHNICAL' THEN 'mediapilot.technical-master-gates'
      END
    )
);

CREATE UNIQUE INDEX quality_policy_evaluation_evidence_source_unique
  ON quality_policy_evaluation_evidence (
    production_run_id, gate, source_type, source_evidence_id, source_evidence_hash
  );
CREATE UNIQUE INDEX quality_policy_evaluation_evidence_editorial_unique
  ON quality_policy_evaluation_evidence (production_run_id)
  WHERE gate = 'EDITORIAL';
CREATE UNIQUE INDEX quality_policy_evaluation_evidence_technical_unique
  ON quality_policy_evaluation_evidence (production_run_id)
  WHERE gate = 'TECHNICAL';

CREATE TRIGGER quality_policy_evaluation_evidence_immutable
BEFORE UPDATE OR DELETE ON quality_policy_evaluation_evidence
FOR EACH ROW EXECUTE FUNCTION reject_runtime_authority_change();

CREATE TABLE production_quality_policy_authorities (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  production_run_id uuid NOT NULL,
  workflow_run_id uuid NOT NULL,
  authority_hash text NOT NULL,
  authority_snapshot jsonb NOT NULL,
  source_evidence_manifest jsonb NOT NULL,
  produced_by_type text NOT NULL,
  produced_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT production_quality_policy_authorities_pkey PRIMARY KEY (id),
  CONSTRAINT production_quality_policy_authorities_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT production_quality_policy_authorities_production_fk
    FOREIGN KEY (production_run_id) REFERENCES production_runs (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT production_quality_policy_authorities_workflow_fk
    FOREIGN KEY (workflow_run_id) REFERENCES workflow_runs (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT production_quality_policy_authorities_hash_valid
    CHECK (authority_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT production_quality_policy_authorities_snapshot_valid
    CHECK (
      jsonb_typeof(authority_snapshot) = 'object'
      AND authority_snapshot ->> 'schemaVersion' =
        'create-quality-control-report.v1'
      AND authority_snapshot #>> '{productionRun,workspaceId}' =
        workspace_id::text
      AND authority_snapshot #>> '{productionRun,productionRunId}' =
        production_run_id::text
      AND jsonb_typeof(source_evidence_manifest) = 'array'
      AND jsonb_array_length(source_evidence_manifest) >= 3
    ),
  CONSTRAINT production_quality_policy_authorities_producer_valid
    CHECK (
      produced_by_type = 'SYSTEM'
      AND produced_by_id = 'mediapilot.quality-authority-assembler'
    )
);

CREATE UNIQUE INDEX production_quality_policy_authorities_run_unique
  ON production_quality_policy_authorities (production_run_id);

CREATE TRIGGER production_quality_policy_authorities_immutable
BEFORE UPDATE OR DELETE ON production_quality_policy_authorities
FOR EACH ROW EXECUTE FUNCTION reject_runtime_authority_change();
