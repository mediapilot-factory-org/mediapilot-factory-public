DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM channel_profiles
    WHERE current_strategy_version_id IS NOT NULL
      OR current_template_version_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION
      'Migration 0019 requires legacy current authority pointers to be NULL';
  END IF;
END;
$$;


CREATE TABLE strategy_versions (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  channel_profile_id uuid NOT NULL,
  version_number integer NOT NULL,
  status text NOT NULL,
  schema_version text NOT NULL,
  content_hash text NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  created_by text NOT NULL,
  published_at timestamptz,
  published_by text,

  CONSTRAINT strategy_versions_pkey
    PRIMARY KEY (id),

  CONSTRAINT strategy_versions_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT strategy_versions_channel_scope_fk
    FOREIGN KEY (channel_profile_id, workspace_id)
    REFERENCES channel_profiles (id, workspace_id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT strategy_versions_scope_number_unique
    UNIQUE (workspace_id, channel_profile_id, version_number),

  CONSTRAINT strategy_versions_id_scope_status_unique
    UNIQUE (id, workspace_id, channel_profile_id, status),

  CONSTRAINT strategy_versions_number_positive
    CHECK (version_number >= 1),

  CONSTRAINT strategy_versions_status_valid
    CHECK (status IN ('DRAFT', 'PUBLISHED', 'RETIRED')),

  CONSTRAINT strategy_versions_schema_valid
    CHECK (schema_version = 'strategy-version.v1'),

  CONSTRAINT strategy_versions_hash_valid
    CHECK (content_hash ~ '^[0-9a-f]{64}$'),

  CONSTRAINT strategy_versions_created_by_valid
    CHECK (
      char_length(created_by) BETWEEN 1 AND 128
      AND created_by = btrim(created_by)
      AND created_by !~ '[[:cntrl:]]'
    ),

  CONSTRAINT strategy_versions_published_by_valid
    CHECK (
      published_by IS NULL
      OR (
        char_length(published_by) BETWEEN 1 AND 128
        AND published_by = btrim(published_by)
        AND published_by !~ '[[:cntrl:]]'
      )
    ),

  CONSTRAINT strategy_versions_publication_valid
    CHECK (
      (
        status = 'DRAFT'
        AND published_at IS NULL
        AND published_by IS NULL
      )
      OR (
        status IN ('PUBLISHED', 'RETIRED')
        AND published_at IS NOT NULL
        AND published_by IS NOT NULL
      )
    ),

  CONSTRAINT strategy_versions_published_at_valid
    CHECK (
      published_at IS NULL
      OR published_at >= created_at
    ),

  CONSTRAINT strategy_versions_snapshot_valid
    CHECK ((
      jsonb_typeof(snapshot) = 'object'
      AND octet_length(snapshot::text) <= 1048576
      AND snapshot ?& ARRAY[
        'schemaVersion', 'strategyVersionId', 'workspaceId',
        'channelProfileId', 'versionNumber', 'status', 'content',
        'contentHash', 'createdAt', 'createdBy', 'publishedAt',
        'publishedBy'
      ]
      AND snapshot - ARRAY[
        'schemaVersion', 'strategyVersionId', 'workspaceId',
        'channelProfileId', 'versionNumber', 'status', 'content',
        'contentHash', 'createdAt', 'createdBy', 'publishedAt',
        'publishedBy'
      ] = '{}'::jsonb
      AND jsonb_typeof(snapshot -> 'schemaVersion') = 'string'
      AND snapshot ->> 'schemaVersion' = schema_version
      AND jsonb_typeof(snapshot -> 'strategyVersionId') = 'string'
      AND snapshot ->> 'strategyVersionId' = id::text
      AND jsonb_typeof(snapshot -> 'workspaceId') = 'string'
      AND snapshot ->> 'workspaceId' = workspace_id::text
      AND jsonb_typeof(snapshot -> 'channelProfileId') = 'string'
      AND snapshot ->> 'channelProfileId' = channel_profile_id::text
      AND jsonb_typeof(snapshot -> 'versionNumber') = 'number'
      AND (snapshot ->> 'versionNumber')::integer = version_number
      AND jsonb_typeof(snapshot -> 'status') = 'string'
      AND snapshot ->> 'status' = status
      AND jsonb_typeof(snapshot -> 'content') = 'object'
      AND (snapshot -> 'content') ?& ARRAY[
        'editorialLanguage', 'targetAudience', 'editorialPromise',
        'contentPillars', 'editorialStyle', 'editorialConstraints'
      ]
      AND (snapshot -> 'content') - ARRAY[
        'editorialLanguage', 'targetAudience', 'editorialPromise',
        'contentPillars', 'editorialStyle', 'editorialConstraints'
      ] = '{}'::jsonb
      AND jsonb_typeof(snapshot -> 'content' -> 'editorialLanguage') = 'string'
      AND jsonb_typeof(snapshot -> 'content' -> 'targetAudience') = 'string'
      AND jsonb_typeof(snapshot -> 'content' -> 'editorialPromise') = 'string'
      AND jsonb_typeof(snapshot -> 'content' -> 'contentPillars') = 'array'
      AND jsonb_typeof(snapshot -> 'content' -> 'editorialStyle') = 'string'
      AND jsonb_typeof(snapshot -> 'content' -> 'editorialConstraints') = 'array'
      AND jsonb_typeof(snapshot -> 'contentHash') = 'string'
      AND snapshot ->> 'contentHash' = content_hash
      AND jsonb_typeof(snapshot -> 'createdAt') = 'string'
      AND (snapshot ->> 'createdAt')::timestamptz = created_at
      AND jsonb_typeof(snapshot -> 'createdBy') = 'string'
      AND snapshot ->> 'createdBy' = created_by
      AND (
        (
          published_at IS NULL
          AND snapshot -> 'publishedAt' = 'null'::jsonb
        )
        OR (
          published_at IS NOT NULL
          AND jsonb_typeof(snapshot -> 'publishedAt') = 'string'
          AND (snapshot ->> 'publishedAt')::timestamptz = published_at
        )
      )
      AND (
        (
          published_by IS NULL
          AND snapshot -> 'publishedBy' = 'null'::jsonb
        )
        OR (
          published_by IS NOT NULL
          AND jsonb_typeof(snapshot -> 'publishedBy') = 'string'
          AND snapshot ->> 'publishedBy' = published_by
        )
      )
    ) IS TRUE)
);


CREATE TABLE template_versions (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  channel_profile_id uuid NOT NULL,
  version_number integer NOT NULL,
  status text NOT NULL,
  schema_version text NOT NULL,
  content_hash text NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  created_by text NOT NULL,
  published_at timestamptz,
  published_by text,

  CONSTRAINT template_versions_pkey
    PRIMARY KEY (id),

  CONSTRAINT template_versions_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT template_versions_channel_scope_fk
    FOREIGN KEY (channel_profile_id, workspace_id)
    REFERENCES channel_profiles (id, workspace_id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT template_versions_scope_number_unique
    UNIQUE (workspace_id, channel_profile_id, version_number),

  CONSTRAINT template_versions_id_scope_status_unique
    UNIQUE (id, workspace_id, channel_profile_id, status),

  CONSTRAINT template_versions_number_positive
    CHECK (version_number >= 1),

  CONSTRAINT template_versions_status_valid
    CHECK (status IN ('DRAFT', 'PUBLISHED', 'RETIRED')),

  CONSTRAINT template_versions_schema_valid
    CHECK (schema_version = 'template-version-authority.v1'),

  CONSTRAINT template_versions_hash_valid
    CHECK (content_hash ~ '^[0-9a-f]{64}$'),

  CONSTRAINT template_versions_created_by_valid
    CHECK (
      char_length(created_by) BETWEEN 1 AND 128
      AND created_by = btrim(created_by)
      AND created_by !~ '[[:cntrl:]]'
    ),

  CONSTRAINT template_versions_published_by_valid
    CHECK (
      published_by IS NULL
      OR (
        char_length(published_by) BETWEEN 1 AND 128
        AND published_by = btrim(published_by)
        AND published_by !~ '[[:cntrl:]]'
      )
    ),

  CONSTRAINT template_versions_publication_valid
    CHECK (
      (
        status = 'DRAFT'
        AND published_at IS NULL
        AND published_by IS NULL
      )
      OR (
        status IN ('PUBLISHED', 'RETIRED')
        AND published_at IS NOT NULL
        AND published_by IS NOT NULL
      )
    ),

  CONSTRAINT template_versions_published_at_valid
    CHECK (
      published_at IS NULL
      OR published_at >= created_at
    ),

  CONSTRAINT template_versions_snapshot_valid
    CHECK ((
      jsonb_typeof(snapshot) = 'object'
      AND octet_length(snapshot::text) <= 1048576
      AND snapshot ?& ARRAY[
        'schemaVersion', 'templateVersionId', 'workspaceId',
        'channelProfileId', 'versionNumber', 'status', 'content',
        'contentHash', 'createdAt', 'createdBy', 'publishedAt',
        'publishedBy'
      ]
      AND snapshot - ARRAY[
        'schemaVersion', 'templateVersionId', 'workspaceId',
        'channelProfileId', 'versionNumber', 'status', 'content',
        'contentHash', 'createdAt', 'createdBy', 'publishedAt',
        'publishedBy'
      ] = '{}'::jsonb
      AND jsonb_typeof(snapshot -> 'schemaVersion') = 'string'
      AND snapshot ->> 'schemaVersion' = schema_version
      AND jsonb_typeof(snapshot -> 'templateVersionId') = 'string'
      AND snapshot ->> 'templateVersionId' = id::text
      AND jsonb_typeof(snapshot -> 'workspaceId') = 'string'
      AND snapshot ->> 'workspaceId' = workspace_id::text
      AND jsonb_typeof(snapshot -> 'channelProfileId') = 'string'
      AND snapshot ->> 'channelProfileId' = channel_profile_id::text
      AND jsonb_typeof(snapshot -> 'versionNumber') = 'number'
      AND (snapshot ->> 'versionNumber')::integer = version_number
      AND jsonb_typeof(snapshot -> 'status') = 'string'
      AND snapshot ->> 'status' = status
      AND jsonb_typeof(snapshot -> 'content') = 'object'
      AND (snapshot -> 'content') ?& ARRAY[
        'schemaVersion', 'templateVersionId', 'workspaceId',
        'channelProfileId', 'versionNumber', 'templateVersion',
        'status', 'canvas', 'duration', 'maximumConcurrentAssets',
        'zones', 'contentHash', 'createdAt', 'publishedBy',
        'publishedAt'
      ]
      AND (snapshot -> 'content') - ARRAY[
        'schemaVersion', 'templateVersionId', 'workspaceId',
        'channelProfileId', 'versionNumber', 'templateVersion',
        'status', 'canvas', 'duration', 'maximumConcurrentAssets',
        'zones', 'contentHash', 'createdAt', 'publishedBy',
        'publishedAt'
      ] = '{}'::jsonb
      AND jsonb_typeof(snapshot -> 'content' -> 'schemaVersion') = 'string'
      AND snapshot -> 'content' ->> 'schemaVersion' = 'template-version.v1'
      AND jsonb_typeof(snapshot -> 'content' -> 'templateVersionId') = 'string'
      AND snapshot -> 'content' ->> 'templateVersionId' = id::text
      AND jsonb_typeof(snapshot -> 'content' -> 'workspaceId') = 'string'
      AND snapshot -> 'content' ->> 'workspaceId' = workspace_id::text
      AND jsonb_typeof(snapshot -> 'content' -> 'channelProfileId') = 'string'
      AND snapshot -> 'content' ->> 'channelProfileId' = channel_profile_id::text
      AND jsonb_typeof(snapshot -> 'content' -> 'versionNumber') = 'number'
      AND (snapshot -> 'content' ->> 'versionNumber')::integer = version_number
      AND jsonb_typeof(snapshot -> 'content' -> 'status') = 'string'
      AND snapshot -> 'content' ->> 'status' = status
      AND jsonb_typeof(snapshot -> 'content' -> 'contentHash') = 'string'
      AND snapshot -> 'content' ->> 'contentHash' = content_hash
      AND jsonb_typeof(snapshot -> 'content' -> 'createdAt') = 'string'
      AND (snapshot -> 'content' ->> 'createdAt')::timestamptz = created_at
      AND jsonb_typeof(snapshot -> 'contentHash') = 'string'
      AND snapshot ->> 'contentHash' = content_hash
      AND jsonb_typeof(snapshot -> 'createdAt') = 'string'
      AND (snapshot ->> 'createdAt')::timestamptz = created_at
      AND jsonb_typeof(snapshot -> 'createdBy') = 'string'
      AND snapshot ->> 'createdBy' = created_by
      AND (
        (
          published_at IS NULL
          AND snapshot -> 'publishedAt' = 'null'::jsonb
          AND snapshot -> 'content' -> 'publishedAt' = 'null'::jsonb
        )
        OR (
          published_at IS NOT NULL
          AND jsonb_typeof(snapshot -> 'publishedAt') = 'string'
          AND (snapshot ->> 'publishedAt')::timestamptz = published_at
          AND jsonb_typeof(snapshot -> 'content' -> 'publishedAt') = 'string'
          AND (snapshot -> 'content' ->> 'publishedAt')::timestamptz = published_at
        )
      )
      AND (
        (
          published_by IS NULL
          AND snapshot -> 'publishedBy' = 'null'::jsonb
          AND snapshot -> 'content' -> 'publishedBy' = 'null'::jsonb
        )
        OR (
          published_by IS NOT NULL
          AND jsonb_typeof(snapshot -> 'publishedBy') = 'string'
          AND jsonb_typeof(
            snapshot -> 'content' -> 'publishedBy'
          ) = 'string'
          AND snapshot ->> 'publishedBy' = published_by
          AND snapshot -> 'content' ->> 'publishedBy' = published_by
        )
      )
    ) IS TRUE)
);


CREATE FUNCTION enforce_strategy_version_lifecycle_0019()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION
        'Strategy versions must be inserted as DRAFT';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION
        'Published or retired Strategy versions cannot be deleted';
    END IF;

    RETURN OLD;
  END IF;

  IF NOT (
    (OLD.status = 'DRAFT' AND NEW.status = 'PUBLISHED')
    OR (OLD.status = 'PUBLISHED' AND NEW.status = 'RETIRED')
  ) THEN
    RAISE EXCEPTION
      'Invalid Strategy version lifecycle transition';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.channel_profile_id IS DISTINCT FROM OLD.channel_profile_id
    OR NEW.version_number IS DISTINCT FROM OLD.version_number
    OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
    OR NEW.content_hash IS DISTINCT FROM OLD.content_hash
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR (
      NEW.snapshot - ARRAY['status', 'publishedAt', 'publishedBy']
    ) IS DISTINCT FROM (
      OLD.snapshot - ARRAY['status', 'publishedAt', 'publishedBy']
    )
  THEN
    RAISE EXCEPTION
      'Strategy version identity and normative content are immutable';
  END IF;

  IF OLD.status = 'PUBLISHED'
    AND (
      NEW.published_at IS DISTINCT FROM OLD.published_at
      OR NEW.published_by IS DISTINCT FROM OLD.published_by
      OR (NEW.snapshot -> 'publishedAt')
        IS DISTINCT FROM (OLD.snapshot -> 'publishedAt')
      OR (NEW.snapshot -> 'publishedBy')
        IS DISTINCT FROM (OLD.snapshot -> 'publishedBy')
    )
  THEN
    RAISE EXCEPTION
      'Strategy version publication history is immutable';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER strategy_versions_lifecycle_guard
BEFORE INSERT OR UPDATE OR DELETE
ON strategy_versions
FOR EACH ROW
EXECUTE FUNCTION enforce_strategy_version_lifecycle_0019();


CREATE FUNCTION enforce_template_version_lifecycle_0019()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION
        'Template versions must be inserted as DRAFT';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION
        'Published or retired Template versions cannot be deleted';
    END IF;

    RETURN OLD;
  END IF;

  IF NOT (
    (OLD.status = 'DRAFT' AND NEW.status = 'PUBLISHED')
    OR (OLD.status = 'PUBLISHED' AND NEW.status = 'RETIRED')
  ) THEN
    RAISE EXCEPTION
      'Invalid Template version lifecycle transition';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.channel_profile_id IS DISTINCT FROM OLD.channel_profile_id
    OR NEW.version_number IS DISTINCT FROM OLD.version_number
    OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
    OR NEW.content_hash IS DISTINCT FROM OLD.content_hash
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR (
      NEW.snapshot
        - ARRAY['status', 'publishedAt', 'publishedBy', 'content']
    ) IS DISTINCT FROM (
      OLD.snapshot
        - ARRAY['status', 'publishedAt', 'publishedBy', 'content']
    )
    OR (
      (NEW.snapshot -> 'content')
        - ARRAY['status', 'publishedAt', 'publishedBy']
    ) IS DISTINCT FROM (
      (OLD.snapshot -> 'content')
        - ARRAY['status', 'publishedAt', 'publishedBy']
    )
  THEN
    RAISE EXCEPTION
      'Template version identity and normative content are immutable';
  END IF;

  IF OLD.status = 'PUBLISHED'
    AND (
      NEW.published_at IS DISTINCT FROM OLD.published_at
      OR NEW.published_by IS DISTINCT FROM OLD.published_by
      OR (NEW.snapshot -> 'publishedAt')
        IS DISTINCT FROM (OLD.snapshot -> 'publishedAt')
      OR (NEW.snapshot -> 'publishedBy')
        IS DISTINCT FROM (OLD.snapshot -> 'publishedBy')
      OR (NEW.snapshot -> 'content' -> 'publishedAt')
        IS DISTINCT FROM (OLD.snapshot -> 'content' -> 'publishedAt')
      OR (NEW.snapshot -> 'content' -> 'publishedBy')
        IS DISTINCT FROM (OLD.snapshot -> 'content' -> 'publishedBy')
    )
  THEN
    RAISE EXCEPTION
      'Template version publication history is immutable';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER template_versions_lifecycle_guard
BEFORE INSERT OR UPDATE OR DELETE
ON template_versions
FOR EACH ROW
EXECUTE FUNCTION enforce_template_version_lifecycle_0019();


CREATE FUNCTION reject_nonempty_authority_truncate_0019()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  table_has_rows boolean;
BEGIN
  EXECUTE format(
    'SELECT EXISTS (SELECT 1 FROM %s)',
    TG_RELID::regclass
  )
  INTO table_has_rows;

  IF NOT table_has_rows THEN
    RETURN NULL;
  END IF;

  RAISE EXCEPTION
    'Non-empty authority version tables cannot be truncated';
END;
$$;

CREATE TRIGGER strategy_versions_nonempty_truncate_guard
BEFORE TRUNCATE
ON strategy_versions
FOR EACH STATEMENT
EXECUTE FUNCTION reject_nonempty_authority_truncate_0019();

CREATE TRIGGER template_versions_nonempty_truncate_guard
BEFORE TRUNCATE
ON template_versions
FOR EACH STATEMENT
EXECUTE FUNCTION reject_nonempty_authority_truncate_0019();


ALTER TABLE channel_profiles
  ADD COLUMN current_strategy_version_status text
    GENERATED ALWAYS AS (
      CASE
        WHEN current_strategy_version_id IS NULL THEN NULL
        ELSE 'PUBLISHED'::text
      END
    ) STORED,
  ADD COLUMN current_template_version_status text
    GENERATED ALWAYS AS (
      CASE
        WHEN current_template_version_id IS NULL THEN NULL
        ELSE 'PUBLISHED'::text
      END
    ) STORED;

ALTER TABLE channel_profiles
  ADD CONSTRAINT channel_profiles_current_strategy_version_fk_0019
    FOREIGN KEY (
      current_strategy_version_id,
      workspace_id,
      id,
      current_strategy_version_status
    )
    REFERENCES strategy_versions (
      id,
      workspace_id,
      channel_profile_id,
      status
    )
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,
  ADD CONSTRAINT channel_profiles_current_template_version_fk_0019
    FOREIGN KEY (
      current_template_version_id,
      workspace_id,
      id,
      current_template_version_status
    )
    REFERENCES template_versions (
      id,
      workspace_id,
      channel_profile_id,
      status
    )
    ON UPDATE RESTRICT
    ON DELETE RESTRICT;
