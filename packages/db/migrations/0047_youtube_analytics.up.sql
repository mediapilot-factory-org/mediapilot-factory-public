-- Preserve the exact LLM/TTS rules while admitting only this analytics operation.
ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_type_valid_0015;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_type_valid_0015 CHECK (provider_type IN ('LLM', 'TTS', 'PLATFORM'));

ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_type_scope_valid_0015;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_type_scope_valid_0015 CHECK ((
      (
        provider_type = 'LLM'
        AND model_name IS NOT NULL
        AND btrim(model_name) <> ''
        AND production_run_id IS NULL
        AND audio_master_generation_id IS NULL
        AND input_characters IS NULL
        AND billable_characters IS NULL
      )
      OR
      (
        provider_type = 'TTS'
        AND model_name IS NULL
        AND production_run_id IS NOT NULL
        AND audio_master_generation_id IS NOT NULL
        AND input_units IS NULL
        AND output_units IS NULL
        AND provider_run_tts_metadata_valid(metadata)
      )
    ) OR (
        provider_type = 'PLATFORM'
        AND provider_name = 'google-youtube'
        AND model_name IS NOT NULL
        AND model_name = 'analytics-v2'
        AND operation = 'youtube.analytics.collect'
        AND production_run_id IS NULL
        AND audio_master_generation_id IS NULL
        AND input_characters IS NULL
        AND billable_characters IS NULL
      ));

ALTER TABLE provider_runs DROP CONSTRAINT provider_runs_state_valid;
ALTER TABLE provider_runs ADD CONSTRAINT provider_runs_state_valid CHECK (
    (
      provider_type IN ('LLM', 'PLATFORM')
      AND (
        (
          status = 'STARTED'
          AND external_request_id IS NULL
          AND input_units IS NULL
          AND output_units IS NULL
          AND latency_ms IS NULL
          AND cost_estimate_minor IS NULL
          AND error_classification IS NULL
          AND error_code IS NULL
          AND finished_at IS NULL
        )
        OR
        (
          status = 'SUCCEEDED'
          AND input_units IS NOT NULL
          AND output_units IS NOT NULL
          AND latency_ms IS NOT NULL
          AND cost_estimate_minor IS NOT NULL
          AND error_classification IS NULL
          AND error_code IS NULL
          AND finished_at IS NOT NULL
        )
        OR
        (
          status IN ('FAILED', 'UNKNOWN')
          AND (
            (input_units IS NULL AND output_units IS NULL)
            OR
            (input_units IS NOT NULL AND output_units IS NOT NULL)
          )
          AND latency_ms IS NOT NULL
          AND cost_estimate_minor IS NOT NULL
          AND finished_at IS NOT NULL
        )
      )
    )
    OR
    (
      provider_type = 'TTS'
      AND input_units IS NULL
      AND output_units IS NULL
      AND (
        (
          status = 'STARTED'
          AND input_characters IS NULL
          AND billable_characters IS NULL
          AND external_request_id IS NULL
          AND latency_ms IS NULL
          AND cost_estimate_minor IS NULL
          AND error_classification IS NULL
          AND error_code IS NULL
          AND finished_at IS NULL
        )
        OR
        (
          status = 'SUCCEEDED'
          AND input_characters IS NOT NULL
          AND billable_characters IS NOT NULL
          AND latency_ms IS NOT NULL
          AND cost_estimate_minor IS NOT NULL
          AND error_classification IS NULL
          AND error_code IS NULL
          AND finished_at IS NOT NULL
        )
        OR
        (
          status IN ('FAILED', 'UNKNOWN')
          AND (
            (input_characters IS NULL AND billable_characters IS NULL)
            OR
            (input_characters IS NOT NULL AND billable_characters IS NOT NULL)
          )
          AND latency_ms IS NOT NULL
          AND cost_estimate_minor IS NOT NULL
          AND finished_at IS NOT NULL
        )
      )
    )
  );

CREATE TABLE youtube_analytics_collections (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  channel_profile_id uuid NOT NULL REFERENCES channel_profiles(id) ON DELETE RESTRICT,
  publication_id uuid NOT NULL REFERENCES publications(id) ON DELETE RESTRICT,
  capture_date date NOT NULL,
  status text NOT NULL CHECK(status IN ('STARTED','COLLECTED','PARTIAL','NO_DATA','FAILED')),
  provider_run_id uuid REFERENCES provider_runs(id) ON DELETE RESTRICT,
  error_code text CHECK(error_code IS NULL OR error_code ~ '^[A-Z0-9_]{1,128}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE(publication_id,capture_date),
  CHECK((status='STARTED' AND finished_at IS NULL AND error_code IS NULL)
    OR (status IN ('COLLECTED','PARTIAL','NO_DATA') AND finished_at IS NOT NULL AND error_code IS NULL)
    OR (status='FAILED' AND finished_at IS NOT NULL AND error_code IS NOT NULL))
);
CREATE TABLE analytics_snapshots (
  id uuid PRIMARY KEY,
  collection_id uuid NOT NULL UNIQUE REFERENCES youtube_analytics_collections(id) ON DELETE RESTRICT,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  channel_profile_id uuid NOT NULL REFERENCES channel_profiles(id) ON DELETE RESTRICT,
  publication_id uuid NOT NULL REFERENCES publications(id) ON DELETE RESTRICT,
  platform_connection_id uuid NOT NULL REFERENCES platform_connections(id) ON DELETE RESTRICT,
  external_channel_id text NOT NULL CHECK(external_channel_id ~ '^UC[A-Za-z0-9_-]{22}$'),
  external_video_id text NOT NULL CHECK(external_video_id ~ '^[A-Za-z0-9_-]{11}$'),
  schema_version text NOT NULL CHECK(schema_version='youtube-analytics-snapshot.v1'),
  captured_at timestamptz NOT NULL,
  "window" text NOT NULL CHECK(btrim("window")<>''),
  period_start date NOT NULL,
  period_end date NOT NULL CHECK(period_end>=period_start),
  coverage text NOT NULL CHECK(coverage='PROVIDER_AVAILABLE'),
  availability text NOT NULL CHECK(availability IN ('COLLECTED','PARTIAL','NO_DATA')),
  views bigint CHECK(views>=0 AND views<=9007199254740991),
  watch_time_minutes numeric CHECK(watch_time_minutes>=0 AND watch_time_minutes<=9007199254740991),
  average_view_duration_seconds numeric CHECK(average_view_duration_seconds>=0 AND average_view_duration_seconds<=9007199254740991),
  average_view_percentage numeric CHECK(average_view_percentage>=0 AND average_view_percentage<=9007199254740991),
  impressions bigint CHECK(impressions IS NULL),
  ctr numeric CHECK(ctr IS NULL),
  likes bigint CHECK(likes>=0 AND likes<=9007199254740991),
  comments bigint CHECK(comments>=0 AND comments<=9007199254740991),
  subscribers_gained bigint CHECK(subscribers_gained>=0 AND subscribers_gained<=9007199254740991),
  estimated_revenue_minor bigint CHECK(estimated_revenue_minor IS NULL),
  raw_metrics jsonb NOT NULL CHECK(jsonb_typeof(raw_metrics)='object'),
  UNIQUE(publication_id,captured_at,"window"),
  CHECK(availability<>'NO_DATA' OR
    (views IS NULL AND watch_time_minutes IS NULL AND average_view_duration_seconds IS NULL
      AND average_view_percentage IS NULL AND likes IS NULL AND comments IS NULL AND subscribers_gained IS NULL)),
  CHECK(availability<>'COLLECTED' OR
    (views IS NOT NULL AND watch_time_minutes IS NOT NULL AND average_view_duration_seconds IS NOT NULL
      AND average_view_percentage IS NOT NULL AND likes IS NOT NULL AND comments IS NOT NULL AND subscribers_gained IS NOT NULL))
);
CREATE INDEX analytics_snapshots_captured_idx ON analytics_snapshots(captured_at DESC);
CREATE INDEX analytics_snapshots_scope_idx ON analytics_snapshots(workspace_id,channel_profile_id,captured_at DESC);

CREATE FUNCTION enforce_youtube_analytics_collection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Analytics collection receipts are durable'; END IF;
  IF TG_OP='UPDATE' AND (OLD.status<>'STARTED' OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.channel_profile_id IS DISTINCT FROM OLD.channel_profile_id
    OR NEW.publication_id IS DISTINCT FROM OLD.publication_id OR NEW.capture_date IS DISTINCT FROM OLD.capture_date
    OR NEW.created_at IS DISTINCT FROM OLD.created_at) THEN RAISE EXCEPTION 'Analytics collection identity is immutable'; END IF;
  IF NOT EXISTS(SELECT 1 FROM publications p WHERE p.id=NEW.publication_id
    AND p.workspace_id=NEW.workspace_id AND p.channel_profile_id=NEW.channel_profile_id)
    THEN RAISE EXCEPTION 'Analytics collection scope is invalid'; END IF;
  IF NEW.provider_run_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM provider_runs r
    WHERE r.id=NEW.provider_run_id AND r.workspace_id=NEW.workspace_id AND r.provider_type='PLATFORM'
      AND r.operation='youtube.analytics.collect')
    THEN RAISE EXCEPTION 'Analytics ProviderRun scope is invalid'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER youtube_analytics_collections_authority BEFORE INSERT OR UPDATE OR DELETE
ON youtube_analytics_collections FOR EACH ROW EXECUTE FUNCTION enforce_youtube_analytics_collection();

CREATE FUNCTION enforce_analytics_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Analytics snapshots are immutable'; END IF;
  IF NOT EXISTS(
    SELECT 1 FROM publications p
    JOIN youtube_analytics_collections c ON c.publication_id=p.id AND c.id=NEW.collection_id AND c.status='STARTED'
    JOIN publication_attempts a ON a.publication_id=p.id AND a.status='CONFIRMED'
      AND a.external_video_id=p.external_video_id AND a.confirmed_channel_id=p.external_channel_id
    WHERE p.id=NEW.publication_id AND p.workspace_id=NEW.workspace_id AND p.channel_profile_id=NEW.channel_profile_id
      AND p.platform_connection_id=NEW.platform_connection_id AND p.external_channel_id=NEW.external_channel_id
      AND p.external_video_id=NEW.external_video_id AND c.workspace_id=NEW.workspace_id AND c.channel_profile_id=NEW.channel_profile_id
      AND NEW.period_end=c.capture_date-2
      AND NEW.period_start=(a.finished_at AT TIME ZONE 'America/Los_Angeles')::date
      AND NEW."window"='PERIOD:'||NEW.period_start::text||'/'||NEW.period_end::text
      AND NEW.captured_at>=(c.capture_date::timestamp AT TIME ZONE 'UTC')
      AND c.provider_run_id IS NOT NULL
  ) THEN RAISE EXCEPTION 'Analytics snapshot scope or period is invalid'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER analytics_snapshots_authority BEFORE INSERT OR UPDATE OR DELETE
ON analytics_snapshots FOR EACH ROW EXECUTE FUNCTION enforce_analytics_snapshot();

CREATE FUNCTION protect_analytics_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM analytics_snapshots) OR EXISTS(SELECT 1 FROM youtube_analytics_collections)
    THEN RAISE EXCEPTION 'Analytics history cannot be truncated'; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER analytics_snapshots_truncate BEFORE TRUNCATE ON analytics_snapshots
FOR EACH STATEMENT EXECUTE FUNCTION protect_analytics_truncate();
CREATE TRIGGER youtube_analytics_collections_truncate BEFORE TRUNCATE ON youtube_analytics_collections
FOR EACH STATEMENT EXECUTE FUNCTION protect_analytics_truncate();
