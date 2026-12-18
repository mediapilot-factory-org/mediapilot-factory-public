-- Never delete version/history or turn an explicit/missing selection into an implicit default.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM thumbnail_presentation_profiles GROUP BY workspace_id,channel_profile_id HAVING count(*) > 1)
    OR EXISTS (SELECT 1 FROM production_runs WHERE thumbnail_presentation_profile_hash IS NULL)
    OR EXISTS (
      SELECT 1 FROM production_runs production JOIN thumbnail_presentation_profiles profile
        ON profile.workspace_id=production.workspace_id AND profile.channel_profile_id=production.channel_profile_id
      WHERE production.thumbnail_presentation_profile_hash IS DISTINCT FROM profile.content_hash
    )
    OR EXISTS (SELECT 1 FROM production_start_authorizations WHERE evidence->'command' ? 'thumbnailPresentationProfile')
  THEN RAISE EXCEPTION '0056 rollback refused: preserve profile versions and explicit production authority'; END IF;
END;
$$;
DROP TRIGGER production_thumbnail_profile_immutable ON production_runs;
DROP FUNCTION protect_production_thumbnail_profile_0056();
ALTER TABLE production_runs DROP CONSTRAINT production_thumbnail_profile_scope_fk;
ALTER TABLE production_runs DROP COLUMN thumbnail_presentation_profile_hash;
ALTER TABLE thumbnail_presentation_profiles DROP CONSTRAINT thumbnail_profile_scoped_hash_unique;
CREATE UNIQUE INDEX thumbnail_presentation_profiles_one_published_scope
  ON thumbnail_presentation_profiles (workspace_id, channel_profile_id) WHERE status='PUBLISHED';
