-- Existing immutable profile payloads/hashes are unchanged. Applicability is pinned per production.
DROP INDEX thumbnail_presentation_profiles_one_published_scope;
ALTER TABLE thumbnail_presentation_profiles ADD CONSTRAINT thumbnail_profile_scoped_hash_unique
  UNIQUE (workspace_id, channel_profile_id, content_hash);
ALTER TABLE production_runs ADD COLUMN thumbnail_presentation_profile_hash text
  CHECK (thumbnail_presentation_profile_hash IS NULL OR thumbnail_presentation_profile_hash ~ '^[0-9a-f]{64}$');

-- Reject incomplete historical candidate references rather than granting a default.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM thumbnail_candidate_sets
    WHERE coalesce(candidate_snapshot->>'presentationProfileHash', '') !~ '^[0-9a-f]{64}$')
  THEN RAISE EXCEPTION '0056 requires an exact historical thumbnail profile reference'; END IF;
END;
$$;

-- Retain an existing candidate reference first, never substitute a newer profile.
UPDATE production_runs AS production
SET thumbnail_presentation_profile_hash = candidates.candidate_snapshot->>'presentationProfileHash'
FROM thumbnail_candidate_sets AS candidates
WHERE candidates.production_run_id = production.id AND candidates.workspace_id = production.workspace_id;

-- Before this migration there is at most one published profile in a scope.
-- An old runtime without a candidate keeps that sole historical profile.
UPDATE production_runs AS production
SET thumbnail_presentation_profile_hash = profile.content_hash
FROM thumbnail_presentation_profiles AS profile
WHERE production.thumbnail_presentation_profile_hash IS NULL
  AND profile.workspace_id = production.workspace_id
  AND profile.channel_profile_id = production.channel_profile_id AND profile.status = 'PUBLISHED'
  AND NOT EXISTS (SELECT 1 FROM thumbnail_candidate_sets candidate WHERE candidate.production_run_id = production.id);

ALTER TABLE production_runs ADD CONSTRAINT production_thumbnail_profile_scope_fk
  FOREIGN KEY (workspace_id, channel_profile_id, thumbnail_presentation_profile_hash)
  REFERENCES thumbnail_presentation_profiles (workspace_id, channel_profile_id, content_hash)
  ON UPDATE RESTRICT ON DELETE RESTRICT;

CREATE FUNCTION protect_production_thumbnail_profile_0056()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.thumbnail_presentation_profile_hash IS NOT NULL
    AND NEW.thumbnail_presentation_profile_hash IS DISTINCT FROM OLD.thumbnail_presentation_profile_hash THEN
    RAISE EXCEPTION 'Production thumbnail profile reference is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER production_thumbnail_profile_immutable BEFORE UPDATE ON production_runs
  FOR EACH ROW EXECUTE FUNCTION protect_production_thumbnail_profile_0056();
