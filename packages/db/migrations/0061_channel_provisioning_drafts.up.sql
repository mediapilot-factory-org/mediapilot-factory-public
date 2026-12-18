ALTER TABLE channel_profiles
  ADD COLUMN provisioning_settings jsonb,
  ADD CONSTRAINT channel_profiles_provisioning_settings_v1 CHECK (
    provisioning_settings IS NULL OR (
      jsonb_typeof(provisioning_settings) = 'object'
      AND provisioning_settings->>'schemaVersion' = 'channel-provisioning-draft.v1'
      AND provisioning_settings ?& ARRAY['schemaVersion', 'proposedHandle', 'description', 'expectedYoutubeChannelId', 'settings']
      AND provisioning_settings - ARRAY['schemaVersion', 'proposedHandle', 'description', 'expectedYoutubeChannelId', 'settings'] = '{}'::jsonb
      AND jsonb_typeof(provisioning_settings->'settings') = 'object'
    ) IS TRUE
  );
