CREATE TABLE sources (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  name text NOT NULL,
  source_type text NOT NULL,
  base_url text,
  language text,
  trust_score smallint NOT NULL,
  rights_policy_id uuid,
  fetch_policy jsonb NOT NULL,
  status text NOT NULL,
  last_success_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT sources_pkey
    PRIMARY KEY (id),

  CONSTRAINT sources_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT sources_name_not_blank
    CHECK (btrim(name) <> ''),

  CONSTRAINT sources_type_valid
    CHECK (
      source_type IN (
        'RSS',
        'API',
        'WEBSITE',
        'YOUTUBE_CHANNEL',
        'MANUAL'
      )
    ),

  CONSTRAINT sources_base_url_valid
    CHECK (
      base_url IS NULL
      OR btrim(base_url) <> ''
    ),

  CONSTRAINT sources_language_valid
    CHECK (
      language IS NULL
      OR btrim(language) <> ''
    ),

  CONSTRAINT sources_trust_score_valid
    CHECK (trust_score BETWEEN 0 AND 100),

  CONSTRAINT sources_fetch_policy_object
    CHECK (jsonb_typeof(fetch_policy) = 'object'),

  CONSTRAINT sources_status_valid
    CHECK (status IN ('ACTIVE', 'PAUSED', 'BLOCKED'))
);

CREATE UNIQUE INDEX sources_workspace_base_url_unique
  ON sources (workspace_id, base_url)
  WHERE base_url IS NOT NULL;

CREATE INDEX sources_workspace_status_type_idx
  ON sources (workspace_id, status, source_type);


CREATE TABLE source_subscriptions (
  channel_profile_id uuid NOT NULL,
  source_id uuid NOT NULL,
  priority smallint NOT NULL,
  topic_filters jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT source_subscriptions_pkey
    PRIMARY KEY (channel_profile_id, source_id),

  CONSTRAINT source_subscriptions_channel_profile_fk
    FOREIGN KEY (channel_profile_id)
    REFERENCES channel_profiles (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT source_subscriptions_source_fk
    FOREIGN KEY (source_id)
    REFERENCES sources (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT source_subscriptions_priority_valid
    CHECK (priority BETWEEN 0 AND 100),

  CONSTRAINT source_subscriptions_filters_valid
    CHECK (
      topic_filters IS NULL
      OR jsonb_typeof(topic_filters) = 'object'
    )
);

CREATE INDEX source_subscriptions_source_enabled_idx
  ON source_subscriptions (source_id, enabled);


CREATE TABLE source_items (
  id uuid NOT NULL,
  source_id uuid NOT NULL,
  external_id text,
  canonical_url text,
  title text NOT NULL,
  published_at timestamptz,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  content_text text,
  content_hash text NOT NULL,
  metadata jsonb,
  safety_status text NOT NULL,

  CONSTRAINT source_items_pkey
    PRIMARY KEY (id),

  CONSTRAINT source_items_source_fk
    FOREIGN KEY (source_id)
    REFERENCES sources (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT source_items_external_id_valid
    CHECK (
      external_id IS NULL
      OR btrim(external_id) <> ''
    ),

  CONSTRAINT source_items_canonical_url_valid
    CHECK (
      canonical_url IS NULL
      OR btrim(canonical_url) <> ''
    ),

  CONSTRAINT source_items_title_not_blank
    CHECK (btrim(title) <> ''),

  CONSTRAINT source_items_content_hash_valid
    CHECK (content_hash ~ '^[0-9a-f]{64}$'),

  CONSTRAINT source_items_metadata_valid
    CHECK (
      metadata IS NULL
      OR jsonb_typeof(metadata) = 'object'
    ),

  CONSTRAINT source_items_safety_status_valid
    CHECK (safety_status IN ('PENDING', 'SAFE', 'BLOCKED'))
);

CREATE UNIQUE INDEX source_items_source_hash_unique
  ON source_items (source_id, content_hash);

CREATE INDEX source_items_published_at_idx
  ON source_items (published_at DESC);

CREATE INDEX source_items_safety_status_idx
  ON source_items (safety_status);


CREATE TABLE topic_candidates (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  channel_profile_id uuid NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  score numeric NOT NULL,
  novelty_score numeric,
  relevance_score numeric,
  risk_score numeric,
  status text NOT NULL,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,

  CONSTRAINT topic_candidates_pkey
    PRIMARY KEY (id),

  CONSTRAINT topic_candidates_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT topic_candidates_channel_profile_fk
    FOREIGN KEY (channel_profile_id)
    REFERENCES channel_profiles (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT topic_candidates_title_not_blank
    CHECK (btrim(title) <> ''),

  CONSTRAINT topic_candidates_summary_not_blank
    CHECK (btrim(summary) <> ''),

  CONSTRAINT topic_candidates_score_valid
    CHECK (score >= 0),

  CONSTRAINT topic_candidates_novelty_score_valid
    CHECK (
      novelty_score IS NULL
      OR novelty_score BETWEEN 0 AND 1
    ),

  CONSTRAINT topic_candidates_relevance_score_valid
    CHECK (
      relevance_score IS NULL
      OR relevance_score BETWEEN 0 AND 1
    ),

  CONSTRAINT topic_candidates_risk_score_valid
    CHECK (
      risk_score IS NULL
      OR risk_score BETWEEN 0 AND 1
    ),

  CONSTRAINT topic_candidates_status_valid
    CHECK (
      status IN (
        'NEW',
        'SHORTLISTED',
        'REJECTED',
        'CONVERTED',
        'EXPIRED'
      )
    ),

  CONSTRAINT topic_candidates_version_positive
    CHECK (version >= 1)
);

CREATE INDEX topic_candidates_channel_status_score_idx
  ON topic_candidates (channel_profile_id, status, score DESC);

CREATE INDEX topic_candidates_expires_at_idx
  ON topic_candidates (expires_at);


CREATE TABLE topic_candidate_items (
  topic_candidate_id uuid NOT NULL,
  source_item_id uuid NOT NULL,
  role text NOT NULL,
  relevance numeric,

  CONSTRAINT topic_candidate_items_pkey
    PRIMARY KEY (topic_candidate_id, source_item_id),

  CONSTRAINT topic_candidate_items_candidate_fk
    FOREIGN KEY (topic_candidate_id)
    REFERENCES topic_candidates (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT topic_candidate_items_source_item_fk
    FOREIGN KEY (source_item_id)
    REFERENCES source_items (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT topic_candidate_items_role_valid
    CHECK (
      role IN (
        'PRIMARY',
        'CORROBORATING',
        'CONTEXT'
      )
    ),

  CONSTRAINT topic_candidate_items_relevance_valid
    CHECK (
      relevance IS NULL
      OR relevance BETWEEN 0 AND 1
    )
);


CREATE TABLE stories (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  channel_profile_id uuid NOT NULL,
  topic_candidate_id uuid,
  title text NOT NULL,
  angle text NOT NULL,
  audience text NOT NULL,
  summary text NOT NULL,
  status text NOT NULL,
  risk_level text NOT NULL,
  facts_version integer NOT NULL DEFAULT 1,
  approved_by uuid,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,

  CONSTRAINT stories_pkey
    PRIMARY KEY (id),

  CONSTRAINT stories_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT stories_channel_profile_fk
    FOREIGN KEY (channel_profile_id)
    REFERENCES channel_profiles (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT stories_topic_candidate_fk
    FOREIGN KEY (topic_candidate_id)
    REFERENCES topic_candidates (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT stories_approved_by_fk
    FOREIGN KEY (approved_by)
    REFERENCES users (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT stories_title_not_blank
    CHECK (btrim(title) <> ''),

  CONSTRAINT stories_angle_not_blank
    CHECK (btrim(angle) <> ''),

  CONSTRAINT stories_audience_not_blank
    CHECK (btrim(audience) <> ''),

  CONSTRAINT stories_summary_not_blank
    CHECK (btrim(summary) <> ''),

  CONSTRAINT stories_status_valid
    CHECK (
      status IN (
        'DRAFT',
        'RESEARCHING',
        'READY_FOR_REVIEW',
        'APPROVED',
        'REJECTED',
        'ARCHIVED'
      )
    ),

  CONSTRAINT stories_risk_level_valid
    CHECK (
      risk_level IN (
        'LOW',
        'MEDIUM',
        'HIGH',
        'BLOCKED'
      )
    ),

  CONSTRAINT stories_blocked_not_approved
    CHECK (
      risk_level <> 'BLOCKED'
      OR status <> 'APPROVED'
    ),

  CONSTRAINT stories_approval_metadata_valid
    CHECK (
      (
        status = 'APPROVED'
        AND approved_by IS NOT NULL
        AND approved_at IS NOT NULL
      )
      OR
      (
        status <> 'APPROVED'
        AND approved_by IS NULL
        AND approved_at IS NULL
      )
    ),

  CONSTRAINT stories_approved_at_valid
    CHECK (
      approved_at IS NULL
      OR approved_at >= created_at
    ),

  CONSTRAINT stories_facts_version_positive
    CHECK (facts_version >= 1),

  CONSTRAINT stories_version_positive
    CHECK (version >= 1),

  CONSTRAINT stories_updated_at_valid
    CHECK (updated_at >= created_at)
);

CREATE INDEX stories_channel_status_created_idx
  ON stories (channel_profile_id, status, created_at DESC);

CREATE INDEX stories_risk_level_idx
  ON stories (risk_level);

CREATE UNIQUE INDEX stories_topic_candidate_unique
  ON stories (topic_candidate_id)
  WHERE topic_candidate_id IS NOT NULL;


CREATE TABLE story_sources (
  story_id uuid NOT NULL,
  source_item_id uuid NOT NULL,
  role text NOT NULL,
  claim_notes text,
  verified_at timestamptz,
  verified_by uuid,

  CONSTRAINT story_sources_pkey
    PRIMARY KEY (story_id, source_item_id),

  CONSTRAINT story_sources_story_fk
    FOREIGN KEY (story_id)
    REFERENCES stories (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT story_sources_source_item_fk
    FOREIGN KEY (source_item_id)
    REFERENCES source_items (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT story_sources_role_valid
    CHECK (
      role IN (
        'PRIMARY',
        'CORROBORATING',
        'CONTEXT',
        'CONTRADICTING'
      )
    ),

  CONSTRAINT story_sources_claim_notes_valid
    CHECK (
      claim_notes IS NULL
      OR btrim(claim_notes) <> ''
    ),

  CONSTRAINT story_sources_verification_valid
    CHECK (
      (
        verified_at IS NULL
        AND verified_by IS NULL
      )
      OR
      (
        verified_at IS NOT NULL
        AND verified_by IS NOT NULL
      )
    )
);

CREATE INDEX story_sources_source_item_idx
  ON story_sources (source_item_id);


CREATE TABLE story_facts (
  id uuid NOT NULL,
  story_id uuid NOT NULL,
  statement text NOT NULL,
  fact_type text NOT NULL,
  confidence numeric NOT NULL,
  status text NOT NULL,
  source_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT story_facts_pkey
    PRIMARY KEY (id),

  CONSTRAINT story_facts_story_fk
    FOREIGN KEY (story_id)
    REFERENCES stories (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT story_facts_statement_not_blank
    CHECK (btrim(statement) <> ''),

  CONSTRAINT story_facts_type_valid
    CHECK (
      fact_type IN (
        'DATE',
        'NUMBER',
        'QUOTE',
        'CLAIM',
        'CONTEXT'
      )
    ),

  CONSTRAINT story_facts_confidence_valid
    CHECK (confidence BETWEEN 0 AND 1),

  CONSTRAINT story_facts_status_valid
    CHECK (
      status IN (
        'UNVERIFIED',
        'VERIFIED',
        'DISPUTED',
        'REJECTED'
      )
    ),

  CONSTRAINT story_facts_source_refs_array
    CHECK (jsonb_typeof(source_refs) = 'array'),

  CONSTRAINT story_facts_verified_has_source
    CHECK (
      status <> 'VERIFIED'
      OR jsonb_array_length(source_refs) > 0
    )
);

CREATE INDEX story_facts_story_status_idx
  ON story_facts (story_id, status);

ALTER TABLE story_sources
  ADD CONSTRAINT story_sources_verified_by_fk
  FOREIGN KEY (verified_by)
  REFERENCES users (id)
  ON UPDATE RESTRICT
  ON DELETE RESTRICT;


CREATE FUNCTION enforce_source_subscription_workspace()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  profile_workspace_id uuid;
  source_workspace_id uuid;
BEGIN
  SELECT workspace_id
  INTO STRICT profile_workspace_id
  FROM channel_profiles
  WHERE id = NEW.channel_profile_id;

  SELECT workspace_id
  INTO STRICT source_workspace_id
  FROM sources
  WHERE id = NEW.source_id;

  IF profile_workspace_id IS DISTINCT FROM source_workspace_id THEN
    RAISE EXCEPTION
      'A source subscription must stay within one workspace';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER source_subscriptions_workspace_consistent
BEFORE INSERT OR UPDATE OF channel_profile_id, source_id
ON source_subscriptions
FOR EACH ROW
EXECUTE FUNCTION enforce_source_subscription_workspace();


CREATE FUNCTION enforce_topic_candidate_workspace()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  profile_workspace_id uuid;
BEGIN
  SELECT workspace_id
  INTO STRICT profile_workspace_id
  FROM channel_profiles
  WHERE id = NEW.channel_profile_id;

  IF NEW.workspace_id IS DISTINCT FROM profile_workspace_id THEN
    RAISE EXCEPTION
      'A topic candidate and its channel profile must share a workspace';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER topic_candidates_workspace_consistent
BEFORE INSERT OR UPDATE OF workspace_id, channel_profile_id
ON topic_candidates
FOR EACH ROW
EXECUTE FUNCTION enforce_topic_candidate_workspace();


CREATE FUNCTION enforce_topic_candidate_item_workspace()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  candidate_workspace_id uuid;
  source_workspace_id uuid;
  source_safety_status text;
BEGIN
  SELECT workspace_id
  INTO STRICT candidate_workspace_id
  FROM topic_candidates
  WHERE id = NEW.topic_candidate_id;

  SELECT
    sources.workspace_id,
    source_items.safety_status
  INTO STRICT
    source_workspace_id,
    source_safety_status
  FROM source_items
  JOIN sources
    ON sources.id = source_items.source_id
  WHERE source_items.id = NEW.source_item_id;

  IF candidate_workspace_id IS DISTINCT FROM source_workspace_id THEN
    RAISE EXCEPTION
      'A candidate item must come from the candidate workspace';
  END IF;

  IF source_safety_status <> 'SAFE' THEN
    RAISE EXCEPTION
      'A candidate item must use a SAFE source item';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER topic_candidate_items_workspace_consistent
BEFORE INSERT OR UPDATE OF topic_candidate_id, source_item_id
ON topic_candidate_items
FOR EACH ROW
EXECUTE FUNCTION enforce_topic_candidate_item_workspace();


CREATE FUNCTION enforce_story_relations()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  profile_workspace_id uuid;
  candidate_workspace_id uuid;
  candidate_channel_profile_id uuid;
BEGIN
  SELECT workspace_id
  INTO STRICT profile_workspace_id
  FROM channel_profiles
  WHERE id = NEW.channel_profile_id;

  IF NEW.workspace_id IS DISTINCT FROM profile_workspace_id THEN
    RAISE EXCEPTION
      'A story and its channel profile must share a workspace';
  END IF;

  IF NEW.topic_candidate_id IS NOT NULL THEN
    SELECT workspace_id, channel_profile_id
    INTO STRICT
      candidate_workspace_id,
      candidate_channel_profile_id
    FROM topic_candidates
    WHERE id = NEW.topic_candidate_id;

    IF NEW.workspace_id IS DISTINCT FROM candidate_workspace_id THEN
      RAISE EXCEPTION
        'A story and its topic candidate must share a workspace';
    END IF;

    IF NEW.channel_profile_id
      IS DISTINCT FROM candidate_channel_profile_id
    THEN
      RAISE EXCEPTION
        'A story and its topic candidate must share a channel profile';
    END IF;
  END IF;

  IF NEW.approved_by IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM workspace_memberships
      WHERE workspace_id = NEW.workspace_id
        AND user_id = NEW.approved_by
    )
  THEN
    RAISE EXCEPTION
      'A story approver must belong to the story workspace';
  END IF;

  IF NEW.status = 'APPROVED' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM story_sources
      WHERE story_id = NEW.id
        AND role = 'PRIMARY'
        AND verified_at IS NOT NULL
        AND verified_by IS NOT NULL
    )
    THEN
      RAISE EXCEPTION
        'An approved story requires a verified PRIMARY source';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM story_facts
      WHERE story_id = NEW.id
        AND status = 'VERIFIED'
    )
    THEN
      RAISE EXCEPTION
        'An approved story requires at least one verified fact';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM story_facts
      WHERE story_id = NEW.id
        AND status IN ('UNVERIFIED', 'DISPUTED')
    )
    THEN
      RAISE EXCEPTION
        'An approved story cannot contain unresolved facts';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER stories_relations_consistent
BEFORE INSERT OR UPDATE OF
  workspace_id,
  channel_profile_id,
  topic_candidate_id,
  approved_by,
  status
ON stories
FOR EACH ROW
EXECUTE FUNCTION enforce_story_relations();


CREATE FUNCTION protect_approved_story()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'APPROVED'
    AND (
      NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
      OR NEW.channel_profile_id
        IS DISTINCT FROM OLD.channel_profile_id
      OR NEW.topic_candidate_id
        IS DISTINCT FROM OLD.topic_candidate_id
      OR NEW.title IS DISTINCT FROM OLD.title
      OR NEW.angle IS DISTINCT FROM OLD.angle
      OR NEW.audience IS DISTINCT FROM OLD.audience
      OR NEW.summary IS DISTINCT FROM OLD.summary
      OR NEW.risk_level IS DISTINCT FROM OLD.risk_level
      OR NEW.facts_version IS DISTINCT FROM OLD.facts_version
    )
  THEN
    RAISE EXCEPTION
      'Approved story content cannot be modified';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER stories_approved_content_protected
BEFORE UPDATE
ON stories
FOR EACH ROW
EXECUTE FUNCTION protect_approved_story();


CREATE FUNCTION enforce_story_source_workspace()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  story_workspace_id uuid;
  source_workspace_id uuid;
  source_safety_status text;
BEGIN
  SELECT workspace_id
  INTO STRICT story_workspace_id
  FROM stories
  WHERE id = NEW.story_id;

  SELECT
    sources.workspace_id,
    source_items.safety_status
  INTO STRICT
    source_workspace_id,
    source_safety_status
  FROM source_items
  JOIN sources
    ON sources.id = source_items.source_id
  WHERE source_items.id = NEW.source_item_id;

  IF story_workspace_id IS DISTINCT FROM source_workspace_id THEN
    RAISE EXCEPTION
      'A story source must belong to the story workspace';
  END IF;

  IF source_safety_status <> 'SAFE' THEN
    RAISE EXCEPTION
      'A story source must use a SAFE source item';
  END IF;

  IF NEW.verified_by IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM workspace_memberships
      WHERE workspace_id = story_workspace_id
        AND user_id = NEW.verified_by
    )
  THEN
    RAISE EXCEPTION
      'A source verifier must belong to the story workspace';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER story_sources_workspace_consistent
BEFORE INSERT OR UPDATE OF
  story_id,
  source_item_id,
  verified_by,
  verified_at
ON story_sources
FOR EACH ROW
EXECUTE FUNCTION enforce_story_source_workspace();


CREATE FUNCTION enforce_story_fact_sources()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements_text(NEW.source_refs) AS source_ref
    WHERE NOT EXISTS (
      SELECT 1
      FROM story_sources
      WHERE story_id = NEW.story_id
        AND source_item_id::text = source_ref.value
    )
  )
  THEN
    RAISE EXCEPTION
      'A story fact can only reference sources attached to its story';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER story_facts_sources_valid
BEFORE INSERT OR UPDATE OF story_id, status, source_refs
ON story_facts
FOR EACH ROW
EXECUTE FUNCTION enforce_story_fact_sources();

CREATE FUNCTION prevent_source_workspace_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id THEN
    RAISE EXCEPTION
      'A source cannot change workspace';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER sources_workspace_immutable
BEFORE UPDATE OF workspace_id
ON sources
FOR EACH ROW
EXECUTE FUNCTION prevent_source_workspace_change();


CREATE FUNCTION prevent_source_item_source_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.source_id IS DISTINCT FROM OLD.source_id THEN
    RAISE EXCEPTION
      'A source item cannot change source';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER source_items_source_immutable
BEFORE UPDATE OF source_id
ON source_items
FOR EACH ROW
EXECUTE FUNCTION prevent_source_item_source_change();


CREATE FUNCTION prevent_topic_candidate_scope_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.channel_profile_id
      IS DISTINCT FROM OLD.channel_profile_id
  THEN
    RAISE EXCEPTION
      'A topic candidate cannot change workspace or channel profile';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER topic_candidates_scope_immutable
BEFORE UPDATE OF workspace_id, channel_profile_id
ON topic_candidates
FOR EACH ROW
EXECUTE FUNCTION prevent_topic_candidate_scope_change();


CREATE FUNCTION prevent_story_scope_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.channel_profile_id
      IS DISTINCT FROM OLD.channel_profile_id
  THEN
    RAISE EXCEPTION
      'A story cannot change workspace or channel profile';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER stories_scope_immutable
BEFORE UPDATE OF workspace_id, channel_profile_id
ON stories
FOR EACH ROW
EXECUTE FUNCTION prevent_story_scope_change();

CREATE FUNCTION prevent_approved_story_source_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  story_status text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status
    INTO STRICT story_status
    FROM stories
    WHERE id = OLD.story_id;

    IF story_status = 'APPROVED' THEN
      RAISE EXCEPTION
        'Sources of an approved story cannot be modified';
    END IF;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT status
    INTO STRICT story_status
    FROM stories
    WHERE id = NEW.story_id;

    IF story_status = 'APPROVED' THEN
      RAISE EXCEPTION
        'Sources of an approved story cannot be modified';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER story_sources_approved_story_protected
BEFORE INSERT OR UPDATE OR DELETE
ON story_sources
FOR EACH ROW
EXECUTE FUNCTION prevent_approved_story_source_change();


CREATE FUNCTION prevent_approved_story_fact_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  story_status text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status
    INTO STRICT story_status
    FROM stories
    WHERE id = OLD.story_id;

    IF story_status = 'APPROVED' THEN
      RAISE EXCEPTION
        'Facts of an approved story cannot be modified';
    END IF;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT status
    INTO STRICT story_status
    FROM stories
    WHERE id = NEW.story_id;

    IF story_status = 'APPROVED' THEN
      RAISE EXCEPTION
        'Facts of an approved story cannot be modified';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER story_facts_approved_story_protected
BEFORE INSERT OR UPDATE OR DELETE
ON story_facts
FOR EACH ROW
EXECUTE FUNCTION prevent_approved_story_fact_change();
