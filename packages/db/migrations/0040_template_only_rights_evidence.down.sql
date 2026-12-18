-- S10BIS-019: restore the original RIGHTS source constraint only when
-- no retained no-asset evidence would be invalidated.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM quality_policy_evaluation_evidence
    WHERE gate = 'RIGHTS'
      AND source_type = 'RENDER_PLAN_NO_ASSET_EVIDENCE'
  ) THEN
    RAISE EXCEPTION
      'Cannot roll back template-only Rights provenance while retained evidence exists';
  END IF;
END;
$$;

ALTER TABLE quality_policy_evaluation_evidence
  DROP CONSTRAINT quality_policy_evaluation_evidence_source_valid;

ALTER TABLE quality_policy_evaluation_evidence
  ADD CONSTRAINT quality_policy_evaluation_evidence_source_valid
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
  );
