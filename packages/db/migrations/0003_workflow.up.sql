CREATE TABLE production_runs (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  story_id uuid NOT NULL,
  channel_profile_id uuid NOT NULL,
  format_type text NOT NULL,
  status text NOT NULL,
  strategy_version_id uuid NOT NULL,
  template_version_id uuid NOT NULL,
  workflow_run_id uuid,
  requested_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,

  CONSTRAINT production_runs_pkey
    PRIMARY KEY (id),

  CONSTRAINT production_runs_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT production_runs_story_fk
    FOREIGN KEY (story_id)
    REFERENCES stories (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT production_runs_channel_profile_fk
    FOREIGN KEY (channel_profile_id)
    REFERENCES channel_profiles (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT production_runs_format_type_valid
    CHECK (format_type = 'YOUTUBE_LONG'),

  CONSTRAINT production_runs_status_valid
    CHECK (
      status IN (
        'REQUESTED',
        'RUNNING',
        'READY_FOR_REVIEW',
        'APPROVED',
        'REJECTED',
        'COMPLETED',
        'FAILED',
        'CANCELED'
      )
    ),

  CONSTRAINT production_runs_version_positive
    CHECK (version >= 1),

  CONSTRAINT production_runs_updated_at_valid
    CHECK (updated_at >= created_at)
);

CREATE INDEX production_runs_story_status_idx
  ON production_runs (story_id, status);

CREATE INDEX production_runs_channel_created_idx
  ON production_runs (channel_profile_id, created_at DESC);

CREATE UNIQUE INDEX production_runs_active_unique
  ON production_runs (
    story_id,
    channel_profile_id,
    format_type
  )
  WHERE status IN (
    'REQUESTED',
    'RUNNING',
    'READY_FOR_REVIEW',
    'APPROVED'
  );


CREATE TABLE workflow_definitions (
  id uuid NOT NULL,
  key text NOT NULL,
  version_number integer NOT NULL,
  status text NOT NULL,
  graph jsonb NOT NULL,
  content_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT workflow_definitions_pkey
    PRIMARY KEY (id),

  CONSTRAINT workflow_definitions_key_not_blank
    CHECK (btrim(key) <> ''),

  CONSTRAINT workflow_definitions_version_positive
    CHECK (version_number >= 1),

  CONSTRAINT workflow_definitions_status_valid
    CHECK (
      status IN (
        'DRAFT',
        'PUBLISHED',
        'RETIRED'
      )
    ),

  CONSTRAINT workflow_definitions_graph_object
    CHECK (jsonb_typeof(graph) = 'object'),

  CONSTRAINT workflow_definitions_content_hash_valid
    CHECK (content_hash ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX workflow_definitions_key_version_unique
  ON workflow_definitions (key, version_number);

CREATE UNIQUE INDEX workflow_definitions_key_hash_unique
  ON workflow_definitions (key, content_hash);


CREATE TABLE workflow_runs (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  workflow_definition_id uuid NOT NULL,
  production_run_id uuid NOT NULL,
  status text NOT NULL,
  current_stage text,
  correlation_id uuid NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,

  CONSTRAINT workflow_runs_pkey
    PRIMARY KEY (id),

  CONSTRAINT workflow_runs_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT workflow_runs_definition_fk
    FOREIGN KEY (workflow_definition_id)
    REFERENCES workflow_definitions (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT workflow_runs_production_run_fk
    FOREIGN KEY (production_run_id)
    REFERENCES production_runs (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT workflow_runs_status_valid
    CHECK (
      status IN (
        'PENDING',
        'RUNNING',
        'WAITING_REVIEW',
        'SUCCEEDED',
        'FAILED',
        'CANCELED'
      )
    ),

  CONSTRAINT workflow_runs_current_stage_valid
    CHECK (
      current_stage IS NULL
      OR btrim(current_stage) <> ''
    ),

  CONSTRAINT workflow_runs_version_positive
    CHECK (version >= 1),

  CONSTRAINT workflow_runs_started_at_valid
    CHECK (
      started_at IS NULL
      OR started_at >= created_at
    ),

  CONSTRAINT workflow_runs_finished_at_valid
    CHECK (
      finished_at IS NULL
      OR finished_at >= COALESCE(started_at, created_at)
    ),

  CONSTRAINT workflow_runs_timestamps_consistent
    CHECK (
      (
        status = 'PENDING'
        AND started_at IS NULL
        AND finished_at IS NULL
      )
      OR
      (
        status IN ('RUNNING', 'WAITING_REVIEW')
        AND started_at IS NOT NULL
        AND finished_at IS NULL
      )
      OR
      (
        status IN ('SUCCEEDED', 'FAILED', 'CANCELED')
        AND finished_at IS NOT NULL
      )
    )
);

CREATE UNIQUE INDEX workflow_runs_production_run_unique
  ON workflow_runs (production_run_id);

CREATE INDEX workflow_runs_status_created_idx
  ON workflow_runs (status, created_at);

CREATE INDEX workflow_runs_correlation_id_idx
  ON workflow_runs (correlation_id);

ALTER TABLE production_runs
  ADD CONSTRAINT production_runs_workflow_run_fk
  FOREIGN KEY (workflow_run_id)
  REFERENCES workflow_runs (id)
  ON UPDATE RESTRICT
  ON DELETE RESTRICT;

CREATE UNIQUE INDEX production_runs_workflow_run_unique
  ON production_runs (workflow_run_id)
  WHERE workflow_run_id IS NOT NULL;


CREATE TABLE step_runs (
  id uuid NOT NULL,
  workflow_run_id uuid NOT NULL,
  step_key text NOT NULL,
  status text NOT NULL,
  attempt_count integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL,
  lease_owner text,
  lease_expires_at timestamptz,
  input_ref jsonb,
  output_ref jsonb,
  error_code text,
  error_details jsonb,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,

  CONSTRAINT step_runs_pkey
    PRIMARY KEY (id),

  CONSTRAINT step_runs_workflow_run_fk
    FOREIGN KEY (workflow_run_id)
    REFERENCES workflow_runs (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT step_runs_step_key_not_blank
    CHECK (btrim(step_key) <> ''),

  CONSTRAINT step_runs_status_valid
    CHECK (
      status IN (
        'BLOCKED',
        'QUEUED',
        'RUNNING',
        'WAITING_REVIEW',
        'SUCCEEDED',
        'FAILED',
        'SKIPPED',
        'CANCELED'
      )
    ),

  CONSTRAINT step_runs_attempt_count_valid
    CHECK (attempt_count >= 0),

  CONSTRAINT step_runs_max_attempts_valid
    CHECK (max_attempts >= 1),

  CONSTRAINT step_runs_attempts_within_limit
    CHECK (attempt_count <= max_attempts),

  CONSTRAINT step_runs_lease_owner_valid
    CHECK (
      lease_owner IS NULL
      OR btrim(lease_owner) <> ''
    ),

  CONSTRAINT step_runs_lease_metadata_consistent
    CHECK (
      (
        lease_owner IS NULL
        AND lease_expires_at IS NULL
      )
      OR
      (
        lease_owner IS NOT NULL
        AND lease_expires_at IS NOT NULL
      )
    ),

  CONSTRAINT step_runs_running_has_lease
    CHECK (
      status <> 'RUNNING'
      OR (
        lease_owner IS NOT NULL
        AND lease_expires_at IS NOT NULL
      )
    ),

  CONSTRAINT step_runs_non_running_has_no_lease
    CHECK (
      status = 'RUNNING'
      OR (
        lease_owner IS NULL
        AND lease_expires_at IS NULL
      )
    ),

  CONSTRAINT step_runs_error_code_valid
    CHECK (
      error_code IS NULL
      OR btrim(error_code) <> ''
    ),

  CONSTRAINT step_runs_version_positive
    CHECK (version >= 1),

  CONSTRAINT step_runs_started_at_valid
    CHECK (
      started_at IS NULL
      OR started_at >= created_at
    ),

  CONSTRAINT step_runs_finished_at_valid
    CHECK (
      finished_at IS NULL
      OR finished_at >= COALESCE(started_at, created_at)
    ),

  CONSTRAINT step_runs_timestamps_consistent
    CHECK (
      (
        status IN ('BLOCKED', 'QUEUED')
        AND started_at IS NULL
        AND finished_at IS NULL
      )
      OR
      (
        status IN ('RUNNING', 'WAITING_REVIEW')
        AND started_at IS NOT NULL
        AND finished_at IS NULL
      )
      OR
      (
        status IN (
          'SUCCEEDED',
          'FAILED',
          'SKIPPED',
          'CANCELED'
        )
        AND finished_at IS NOT NULL
      )
    )
);

CREATE UNIQUE INDEX step_runs_workflow_step_unique
  ON step_runs (workflow_run_id, step_key);

CREATE INDEX step_runs_status_lease_idx
  ON step_runs (status, lease_expires_at);

CREATE INDEX step_runs_workflow_run_idx
  ON step_runs (workflow_run_id);


CREATE TABLE job_attempts (
  id uuid NOT NULL,
  step_run_id uuid NOT NULL,
  job_id text NOT NULL,
  queue_name text NOT NULL,
  attempt_number integer NOT NULL,
  worker_id text,
  status text NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  error_code text,
  metrics jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT job_attempts_pkey
    PRIMARY KEY (id),

  CONSTRAINT job_attempts_step_run_fk
    FOREIGN KEY (step_run_id)
    REFERENCES step_runs (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT job_attempts_job_id_not_blank
    CHECK (btrim(job_id) <> ''),

  CONSTRAINT job_attempts_queue_name_not_blank
    CHECK (btrim(queue_name) <> ''),

  CONSTRAINT job_attempts_attempt_number_positive
    CHECK (attempt_number >= 1),

  CONSTRAINT job_attempts_worker_id_valid
    CHECK (
      worker_id IS NULL
      OR btrim(worker_id) <> ''
    ),

  CONSTRAINT job_attempts_status_valid
    CHECK (
      status IN (
        'QUEUED',
        'ACTIVE',
        'COMPLETED',
        'FAILED',
        'STALLED'
      )
    ),

  CONSTRAINT job_attempts_error_code_valid
    CHECK (
      error_code IS NULL
      OR btrim(error_code) <> ''
    ),

  CONSTRAINT job_attempts_metrics_valid
    CHECK (
      metrics IS NULL
      OR jsonb_typeof(metrics) = 'object'
    ),

  CONSTRAINT job_attempts_started_at_valid
    CHECK (
      started_at IS NULL
      OR started_at >= created_at
    ),

  CONSTRAINT job_attempts_finished_at_valid
    CHECK (
      finished_at IS NULL
      OR finished_at >= COALESCE(started_at, created_at)
    ),

  CONSTRAINT job_attempts_timestamps_consistent
    CHECK (
      (
        status = 'QUEUED'
        AND started_at IS NULL
        AND finished_at IS NULL
      )
      OR
      (
        status = 'ACTIVE'
        AND started_at IS NOT NULL
        AND finished_at IS NULL
      )
      OR
      (
        status IN ('COMPLETED', 'FAILED', 'STALLED')
        AND finished_at IS NOT NULL
      )
    )
);

CREATE UNIQUE INDEX job_attempts_job_id_unique
  ON job_attempts (job_id);

CREATE INDEX job_attempts_step_attempt_idx
  ON job_attempts (step_run_id, attempt_number);

CREATE FUNCTION enforce_production_run_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;

  IF NOT (
    (
      OLD.status = 'REQUESTED'
      AND NEW.status IN ('RUNNING', 'FAILED', 'CANCELED')
    )
    OR
    (
      OLD.status = 'RUNNING'
      AND NEW.status IN (
        'READY_FOR_REVIEW',
        'FAILED',
        'CANCELED'
      )
    )
    OR
    (
      OLD.status = 'READY_FOR_REVIEW'
      AND NEW.status IN (
        'APPROVED',
        'REJECTED',
        'FAILED',
        'CANCELED'
      )
    )
    OR
    (
      OLD.status = 'APPROVED'
      AND NEW.status IN (
        'COMPLETED',
        'FAILED',
        'CANCELED'
      )
    )
  )
  THEN
    RAISE EXCEPTION
      'Invalid production run transition: % -> %',
      OLD.status,
      NEW.status;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER production_runs_transition_valid
BEFORE UPDATE OF status
ON production_runs
FOR EACH ROW
EXECUTE FUNCTION enforce_production_run_transition();

CREATE FUNCTION enforce_step_run_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'QUEUED'
    AND NEW.status = 'RUNNING'
  THEN
    IF NEW.attempt_count <> OLD.attempt_count + 1 THEN
      RAISE EXCEPTION
        'Starting a step must increment attempt_count by one';
    END IF;

    IF NEW.lease_expires_at <= now() THEN
      RAISE EXCEPTION
        'A new step lease must expire in the future';
    END IF;
  ELSIF NEW.attempt_count IS DISTINCT FROM OLD.attempt_count THEN
    RAISE EXCEPTION
      'attempt_count can only change when QUEUED becomes RUNNING';
  END IF;

  IF NEW.status = OLD.status THEN
    IF OLD.status = 'RUNNING'
      AND NEW.lease_owner IS DISTINCT FROM OLD.lease_owner
    THEN
      RAISE EXCEPTION
        'A running step lease owner cannot change';
    END IF;

    RETURN NEW;
  END IF;

  IF NOT (
    (
      OLD.status = 'BLOCKED'
      AND NEW.status = 'QUEUED'
    )
    OR
    (
      OLD.status = 'QUEUED'
      AND NEW.status IN ('RUNNING', 'CANCELED')
    )
    OR
    (
      OLD.status = 'RUNNING'
      AND NEW.status IN (
        'SUCCEEDED',
        'FAILED',
        'WAITING_REVIEW',
        'QUEUED'
      )
    )
    OR
    (
      OLD.status = 'WAITING_REVIEW'
      AND NEW.status IN (
        'SUCCEEDED',
        'FAILED',
        'CANCELED'
      )
    )
    OR
    (
      OLD.status = 'FAILED'
      AND NEW.status IN ('QUEUED', 'CANCELED')
    )
  )
  THEN
    RAISE EXCEPTION
      'Invalid step run transition: % -> %',
      OLD.status,
      NEW.status;
  END IF;

  IF OLD.status = 'RUNNING'
    AND NEW.status = 'QUEUED'
    AND OLD.lease_expires_at > now()
  THEN
    RAISE EXCEPTION
      'A running step can only be requeued after lease expiry';
  END IF;

  IF OLD.status = 'RUNNING'
    AND NEW.status IN (
      'SUCCEEDED',
      'FAILED',
      'WAITING_REVIEW'
    )
    AND OLD.lease_expires_at <= now()
  THEN
    RAISE EXCEPTION
      'A step cannot be finalized with an expired lease';
  END IF;

  IF OLD.status = 'FAILED'
    AND NEW.status = 'QUEUED'
    AND OLD.attempt_count >= OLD.max_attempts
  THEN
    RAISE EXCEPTION
      'A failed step cannot be retried after max_attempts';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER step_runs_transition_valid
BEFORE UPDATE OF
  status,
  attempt_count,
  lease_owner,
  lease_expires_at
ON step_runs
FOR EACH ROW
EXECUTE FUNCTION enforce_step_run_transition();

CREATE FUNCTION protect_published_workflow_definition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN ('PUBLISHED', 'RETIRED')
    AND (
      NEW.key IS DISTINCT FROM OLD.key
      OR NEW.version_number IS DISTINCT FROM OLD.version_number
      OR NEW.graph IS DISTINCT FROM OLD.graph
      OR NEW.content_hash IS DISTINCT FROM OLD.content_hash
    )
  THEN
    RAISE EXCEPTION
      'Published workflow definition content cannot be modified';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER workflow_definitions_published_content_protected
BEFORE UPDATE
ON workflow_definitions
FOR EACH ROW
EXECUTE FUNCTION protect_published_workflow_definition();

CREATE FUNCTION enforce_production_run_relations()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  story_workspace_id uuid;
  story_channel_profile_id uuid;
  channel_workspace_id uuid;
  workflow_workspace_id uuid;
  workflow_production_run_id uuid;
BEGIN
  SELECT
    workspace_id,
    channel_profile_id
  INTO STRICT
    story_workspace_id,
    story_channel_profile_id
  FROM stories
  WHERE id = NEW.story_id;

  SELECT workspace_id
  INTO STRICT channel_workspace_id
  FROM channel_profiles
  WHERE id = NEW.channel_profile_id;

  IF NEW.workspace_id IS DISTINCT FROM story_workspace_id
    OR NEW.workspace_id IS DISTINCT FROM channel_workspace_id
  THEN
    RAISE EXCEPTION
      'A production run, its story and its channel must belong to the same workspace';
  END IF;

  IF NEW.channel_profile_id
    IS DISTINCT FROM story_channel_profile_id
  THEN
    RAISE EXCEPTION
      'A production run must use the channel profile of its story';
  END IF;

  IF NEW.workflow_run_id IS NOT NULL THEN
    SELECT
      workspace_id,
      production_run_id
    INTO STRICT
      workflow_workspace_id,
      workflow_production_run_id
    FROM workflow_runs
    WHERE id = NEW.workflow_run_id;

    IF workflow_workspace_id
      IS DISTINCT FROM NEW.workspace_id
    THEN
      RAISE EXCEPTION
        'A production run and its workflow must belong to the same workspace';
    END IF;

    IF workflow_production_run_id
      IS DISTINCT FROM NEW.id
    THEN
      RAISE EXCEPTION
        'A workflow run can only be linked to its own production run';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER production_runs_relations_consistent
BEFORE INSERT OR UPDATE OF
  workspace_id,
  story_id,
  channel_profile_id,
  workflow_run_id
ON production_runs
FOR EACH ROW
EXECUTE FUNCTION enforce_production_run_relations();

CREATE FUNCTION enforce_workflow_run_relations()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  production_workspace_id uuid;
  linked_workflow_run_id uuid;
  definition_status text;
BEGIN
  SELECT
    workspace_id,
    workflow_run_id
  INTO STRICT
    production_workspace_id,
    linked_workflow_run_id
  FROM production_runs
  WHERE id = NEW.production_run_id;

  IF NEW.workspace_id
    IS DISTINCT FROM production_workspace_id
  THEN
    RAISE EXCEPTION
      'A workflow run and its production run must belong to the same workspace';
  END IF;

  IF linked_workflow_run_id IS NOT NULL
    AND linked_workflow_run_id IS DISTINCT FROM NEW.id
  THEN
    RAISE EXCEPTION
      'A production run is already linked to another workflow run';
  END IF;

  SELECT status
  INTO STRICT definition_status
  FROM workflow_definitions
  WHERE id = NEW.workflow_definition_id;

  IF TG_OP = 'INSERT'
    AND definition_status <> 'PUBLISHED'
  THEN
    RAISE EXCEPTION
      'A workflow run must use a published workflow definition';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER workflow_runs_relations_consistent
BEFORE INSERT OR UPDATE OF
  workspace_id,
  workflow_definition_id,
  production_run_id
ON workflow_runs
FOR EACH ROW
EXECUTE FUNCTION enforce_workflow_run_relations();

CREATE FUNCTION prevent_production_run_scope_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.story_id IS DISTINCT FROM OLD.story_id
    OR NEW.channel_profile_id
      IS DISTINCT FROM OLD.channel_profile_id
    OR NEW.format_type IS DISTINCT FROM OLD.format_type
    OR NEW.strategy_version_id
      IS DISTINCT FROM OLD.strategy_version_id
    OR NEW.template_version_id
      IS DISTINCT FROM OLD.template_version_id
  THEN
    RAISE EXCEPTION
      'A production run scope and frozen versions cannot be changed';
  END IF;

  IF OLD.workflow_run_id IS NOT NULL
    AND NEW.workflow_run_id
      IS DISTINCT FROM OLD.workflow_run_id
  THEN
    RAISE EXCEPTION
      'A production run workflow link cannot be replaced or removed';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER production_runs_scope_immutable
BEFORE UPDATE OF
  workspace_id,
  story_id,
  channel_profile_id,
  format_type,
  strategy_version_id,
  template_version_id,
  workflow_run_id
ON production_runs
FOR EACH ROW
EXECUTE FUNCTION prevent_production_run_scope_change();

CREATE FUNCTION prevent_workflow_run_scope_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.workflow_definition_id
      IS DISTINCT FROM OLD.workflow_definition_id
    OR NEW.production_run_id
      IS DISTINCT FROM OLD.production_run_id
    OR NEW.correlation_id
      IS DISTINCT FROM OLD.correlation_id
  THEN
    RAISE EXCEPTION
      'A workflow run scope, definition and correlation id cannot be changed';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER workflow_runs_scope_immutable
BEFORE UPDATE OF
  workspace_id,
  workflow_definition_id,
  production_run_id,
  correlation_id
ON workflow_runs
FOR EACH ROW
EXECUTE FUNCTION prevent_workflow_run_scope_change();

CREATE FUNCTION protect_final_step_run()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN (
    'SUCCEEDED',
    'SKIPPED',
    'CANCELED'
  )
  THEN
    RAISE EXCEPTION
      'A final step run cannot be modified';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER step_runs_final_state_protected
BEFORE UPDATE
ON step_runs
FOR EACH ROW
EXECUTE FUNCTION protect_final_step_run();

CREATE FUNCTION prevent_step_run_scope_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.workflow_run_id
      IS DISTINCT FROM OLD.workflow_run_id
    OR NEW.step_key IS DISTINCT FROM OLD.step_key
  THEN
    RAISE EXCEPTION
      'A step run workflow and step key cannot be changed';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER step_runs_scope_immutable
BEFORE UPDATE OF
  workflow_run_id,
  step_key
ON step_runs
FOR EACH ROW
EXECUTE FUNCTION prevent_step_run_scope_change();


CREATE FUNCTION prevent_job_attempt_identity_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.step_run_id IS DISTINCT FROM OLD.step_run_id
    OR NEW.job_id IS DISTINCT FROM OLD.job_id
    OR NEW.queue_name IS DISTINCT FROM OLD.queue_name
    OR NEW.attempt_number
      IS DISTINCT FROM OLD.attempt_number
  THEN
    RAISE EXCEPTION
      'A job attempt identity cannot be changed';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER job_attempts_identity_immutable
BEFORE UPDATE OF
  step_run_id,
  job_id,
  queue_name,
  attempt_number
ON job_attempts
FOR EACH ROW
EXECUTE FUNCTION prevent_job_attempt_identity_change();


CREATE FUNCTION protect_final_job_attempt()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN (
    'COMPLETED',
    'FAILED',
    'STALLED'
  )
  THEN
    RAISE EXCEPTION
      'A final job attempt cannot be modified';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER job_attempts_final_state_protected
BEFORE UPDATE
ON job_attempts
FOR EACH ROW
EXECUTE FUNCTION protect_final_job_attempt();


CREATE FUNCTION enforce_job_attempt_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;

  IF NOT (
    (
      OLD.status = 'QUEUED'
      AND NEW.status = 'ACTIVE'
    )
    OR
    (
      OLD.status = 'ACTIVE'
      AND NEW.status IN (
        'COMPLETED',
        'FAILED',
        'STALLED'
      )
    )
  )
  THEN
    RAISE EXCEPTION
      'Invalid job attempt transition: % -> %',
      OLD.status,
      NEW.status;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER job_attempts_transition_valid
BEFORE UPDATE OF status
ON job_attempts
FOR EACH ROW
EXECUTE FUNCTION enforce_job_attempt_transition();