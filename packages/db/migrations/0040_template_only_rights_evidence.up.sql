-- S10BIS-019: allow a genuine immutable no-asset RenderPlan freeze to satisfy
-- the RIGHTS quality gate when every scene is TEMPLATE_ONLY.
ALTER TABLE quality_policy_evaluation_evidence
  DROP CONSTRAINT quality_policy_evaluation_evidence_source_valid;

ALTER TABLE quality_policy_evaluation_evidence
  ADD CONSTRAINT quality_policy_evaluation_evidence_source_valid
  CHECK (
    (
      (gate = 'RIGHTS' AND source_type IN (
        'ASSET_RIGHTS_LEDGER',
        'RENDER_PLAN_NO_ASSET_EVIDENCE'
      ))
      OR (gate = 'EDITORIAL' AND source_type = 'GOLDEN_EDITORIAL_EVALUATION')
      OR (gate = 'TECHNICAL' AND source_type = 'FINAL_MEDIA_TECHNICAL_EVIDENCE')
    )
    AND btrim(source_evidence_id) <> ''
    AND length(source_evidence_id) <= 1024
    AND source_evidence_hash ~ '^[0-9a-f]{64}$'
    AND produced_by_type = 'SYSTEM'
    AND produced_by_id = CASE gate
      WHEN 'RIGHTS' THEN 'mediapilot.rights-automation'
      WHEN 'EDITORIAL' THEN 'mediapilot.golden-evaluator'
      WHEN 'TECHNICAL' THEN 'mediapilot.technical-master-gates'
    END
  );
