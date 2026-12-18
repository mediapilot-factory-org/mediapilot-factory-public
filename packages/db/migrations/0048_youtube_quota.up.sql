CREATE TABLE youtube_quota_requests (
 request_id uuid PRIMARY KEY,
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 channel_profile_id uuid NOT NULL,
 project_id text CHECK(project_id IS NULL OR project_id ~ '^[a-z][a-z0-9-]{4,28}[a-z0-9]$'),
 operation text NOT NULL,
 bucket text NOT NULL,
 units smallint NOT NULL CHECK(units>0),
 unit text NOT NULL CHECK(unit IN ('QUOTA_UNIT','REQUEST')),
 basis text NOT NULL CHECK(basis IN ('DOCUMENTED_ESTIMATE','TRANSPORT_REQUEST_ONLY')),
 policy_version text NOT NULL CHECK(policy_version='youtube-quota-policy.2026-06-03.v1'),
 quota_day date NOT NULL,
 configured_budget bigint CHECK(configured_budget BETWEEN 1 AND 1000000000),
 budget_source text NOT NULL CHECK(budget_source IN ('DOCUMENTED_DEFAULT','OPERATOR_CONFIGURED','UNCONFIGURED')),
 thresholds smallint[] NOT NULL CHECK(cardinality(thresholds) BETWEEN 1 AND 10
   AND array_position(thresholds,NULL) IS NULL AND 0<ALL(thresholds) AND 100>=ALL(thresholds)),
 outcome text NOT NULL DEFAULT 'RESERVED' CHECK(outcome IN ('RESERVED','HTTP_RESPONSE','UNKNOWN')),
 http_status smallint,
 started_at timestamptz NOT NULL,
 finished_at timestamptz,
 FOREIGN KEY(channel_profile_id,workspace_id) REFERENCES channel_profiles(id,workspace_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK(quota_day=(started_at AT TIME ZONE 'America/Los_Angeles')::date),
 CHECK(finished_at IS NULL OR finished_at>=started_at),
 CHECK((configured_budget IS NULL AND budget_source='UNCONFIGURED')
   OR (configured_budget IS NOT NULL AND budget_source IN ('DOCUMENTED_DEFAULT','OPERATOR_CONFIGURED'))),
 CHECK(project_id IS NOT NULL OR configured_budget IS NULL),
 CHECK((
   (operation IN ('videos.list','channels.list') AND bucket='DATA_API' AND units=1 AND unit='QUOTA_UNIT' AND basis='DOCUMENTED_ESTIMATE')
   OR (operation IN ('videos.update','thumbnails.set') AND bucket='DATA_API' AND units=50 AND unit='QUOTA_UNIT' AND basis='DOCUMENTED_ESTIMATE')
   OR (operation='videos.insert' AND bucket='VIDEOS_INSERT' AND units=1 AND unit='REQUEST' AND basis='DOCUMENTED_ESTIMATE')
   OR (operation='search.list' AND bucket='SEARCH_LIST' AND units=1 AND unit='REQUEST' AND basis='DOCUMENTED_ESTIMATE')
   OR (operation='analytics.reports.query' AND bucket='ANALYTICS_REQUESTS' AND units=1 AND unit='REQUEST' AND basis='DOCUMENTED_ESTIMATE')
   OR (operation IN ('upload.chunk','upload.probe') AND bucket='UPLOAD_TRANSPORT' AND units=1 AND unit='REQUEST' AND basis='TRANSPORT_REQUEST_ONLY')
 ) IS TRUE),
 CHECK((outcome='RESERVED' AND http_status IS NULL AND finished_at IS NULL)
   OR (outcome='HTTP_RESPONSE' AND http_status IS NOT NULL AND http_status BETWEEN 100 AND 599 AND finished_at IS NOT NULL)
   OR (outcome='UNKNOWN' AND http_status IS NULL AND finished_at IS NOT NULL))
);
CREATE INDEX youtube_quota_project_day_bucket_idx ON youtube_quota_requests(project_id,quota_day,bucket) WHERE project_id IS NOT NULL;
CREATE INDEX youtube_quota_scope_day_idx ON youtube_quota_requests(workspace_id,channel_profile_id,quota_day);

CREATE FUNCTION protect_youtube_quota_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'YouTube quota evidence cannot be deleted'; END IF;
 IF OLD.outcome<>'RESERVED' OR NEW.outcome='RESERVED'
  OR (to_jsonb(NEW)-ARRAY['outcome','http_status','finished_at']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['outcome','http_status','finished_at'])
 THEN RAISE EXCEPTION 'YouTube quota identity and terminal evidence are immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER youtube_quota_requests_protected BEFORE UPDATE OR DELETE ON youtube_quota_requests
FOR EACH ROW EXECUTE FUNCTION protect_youtube_quota_request();

CREATE FUNCTION protect_youtube_quota_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM youtube_quota_requests) THEN RAISE EXCEPTION 'YouTube quota history cannot be truncated'; END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER youtube_quota_requests_truncate BEFORE TRUNCATE ON youtube_quota_requests
FOR EACH STATEMENT EXECUTE FUNCTION protect_youtube_quota_truncate();
