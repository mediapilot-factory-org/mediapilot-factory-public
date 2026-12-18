LOCK TABLE channel_profiles IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM channel_profiles WHERE provisioning_settings IS NOT NULL) THEN
    RAISE EXCEPTION 'Channel provisioning drafts prevent rollback';
  END IF;
END $$;

ALTER TABLE channel_profiles
  DROP CONSTRAINT channel_profiles_provisioning_settings_v1,
  DROP COLUMN provisioning_settings;
