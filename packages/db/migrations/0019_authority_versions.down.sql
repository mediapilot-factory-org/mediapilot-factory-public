LOCK TABLE channel_profiles
  IN ACCESS EXCLUSIVE MODE;

LOCK TABLE strategy_versions
  IN ACCESS EXCLUSIVE MODE;

LOCK TABLE template_versions
  IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM strategy_versions)
    OR EXISTS (SELECT 1 FROM template_versions)
    OR EXISTS (
      SELECT 1
      FROM channel_profiles
      WHERE current_strategy_version_id IS NOT NULL
        OR current_template_version_id IS NOT NULL
    )
  THEN
    RAISE EXCEPTION
      'Cannot roll back migration 0019 while authority data or current pointers exist';
  END IF;
END;
$$;

ALTER TABLE channel_profiles
  DROP CONSTRAINT channel_profiles_current_strategy_version_fk_0019,
  DROP CONSTRAINT channel_profiles_current_template_version_fk_0019;

ALTER TABLE channel_profiles
  DROP COLUMN current_strategy_version_status,
  DROP COLUMN current_template_version_status;

DROP TABLE template_versions;
DROP TABLE strategy_versions;

DROP FUNCTION reject_nonempty_authority_truncate_0019();
DROP FUNCTION enforce_template_version_lifecycle_0019();
DROP FUNCTION enforce_strategy_version_lifecycle_0019();
