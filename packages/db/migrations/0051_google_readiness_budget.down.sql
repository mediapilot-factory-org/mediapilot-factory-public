-- Never erase spent readiness authority through rollback.
LOCK TABLE google_readiness_state, google_readiness_attempts IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM google_readiness_attempts)
     OR EXISTS (SELECT 1 FROM google_readiness_state WHERE probe_id IS NOT NULL OR last_success_at IS NOT NULL OR next_probe_after IS NOT NULL) THEN
    RAISE EXCEPTION 'Preserve Google readiness history: rollback refused after use';
  END IF;
END $$;
DROP TABLE google_readiness_attempts;
DROP TABLE google_readiness_state;
