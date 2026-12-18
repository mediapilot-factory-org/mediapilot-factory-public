CREATE TABLE outbox_events (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  event_type text NOT NULL,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  correlation_id uuid NOT NULL,
  causation_id uuid,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'PENDING',
  attempt_count integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_by text,
  locked_until timestamptz,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT outbox_events_pkey
    PRIMARY KEY (id),

  CONSTRAINT outbox_events_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT outbox_events_event_type_not_blank
    CHECK (btrim(event_type) <> ''),

  CONSTRAINT outbox_events_aggregate_type_not_blank
    CHECK (btrim(aggregate_type) <> ''),

  CONSTRAINT outbox_events_payload_is_object
    CHECK (jsonb_typeof(payload) = 'object'),

  CONSTRAINT outbox_events_status_valid
    CHECK (
      status IN (
        'PENDING',
        'PUBLISHING',
        'PUBLISHED',
        'FAILED'
      )
    ),

  CONSTRAINT outbox_events_attempt_count_valid
    CHECK (attempt_count >= 0),

  CONSTRAINT outbox_events_locked_by_not_blank
    CHECK (
      locked_by IS NULL
      OR btrim(locked_by) <> ''
    ),

  CONSTRAINT outbox_events_lock_fields_consistent
    CHECK (
      (locked_by IS NULL AND locked_until IS NULL)
      OR
      (locked_by IS NOT NULL AND locked_until IS NOT NULL)
    ),

  CONSTRAINT outbox_events_state_fields_consistent
    CHECK (
      (
        status IN ('PENDING', 'FAILED')
        AND locked_by IS NULL
        AND locked_until IS NULL
        AND published_at IS NULL
      )
      OR
      (
        status = 'PUBLISHING'
        AND locked_by IS NOT NULL
        AND locked_until IS NOT NULL
        AND published_at IS NULL
      )
      OR
      (
        status = 'PUBLISHED'
        AND locked_by IS NULL
        AND locked_until IS NULL
        AND published_at IS NOT NULL
      )
    )
);

CREATE INDEX outbox_events_status_available_idx
  ON outbox_events (status, available_at);

CREATE INDEX outbox_events_aggregate_idx
  ON outbox_events (aggregate_type, aggregate_id);

CREATE INDEX outbox_events_correlation_idx
  ON outbox_events (correlation_id);

CREATE FUNCTION prevent_published_outbox_event_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'PUBLISHED' THEN
    RAISE EXCEPTION
      'A published Outbox event cannot be modified or deleted';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER outbox_events_published_immutable
BEFORE UPDATE OR DELETE
ON outbox_events
FOR EACH ROW
EXECUTE FUNCTION prevent_published_outbox_event_change();
