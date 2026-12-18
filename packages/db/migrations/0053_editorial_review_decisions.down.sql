LOCK TABLE editorial_review_sets,editorial_review_heads,editorial_review_decisions IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM editorial_review_sets) OR EXISTS(SELECT 1 FROM editorial_review_decisions) THEN
  RAISE EXCEPTION '0053 rollback refuses to destroy editorial review evidence';
 END IF;
END $$;
DROP TABLE editorial_review_decisions;
DROP TABLE editorial_review_heads;
DROP TABLE editorial_review_sets;
DROP FUNCTION prevent_editorial_review_evidence_mutation();

DROP FUNCTION reject_nonempty_editorial_review_truncate_0053();
