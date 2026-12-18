CREATE TABLE story_approved_kickoff_receipts (
  id uuid NOT NULL,
  outbox_event_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  channel_profile_id uuid NOT NULL,
  story_id uuid NOT NULL,
  story_version integer NOT NULL,
  correlation_id uuid NOT NULL,
  approved_by text NOT NULL,
  strategy_version_id uuid NOT NULL,
  template_version_id uuid NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT story_approved_kickoff_receipts_pkey
    PRIMARY KEY (id),

  CONSTRAINT story_approved_kickoff_receipts_outbox_unique
    UNIQUE (outbox_event_id),

  CONSTRAINT story_approved_kickoff_receipts_logical_unique
    UNIQUE (workspace_id, story_id, story_version),

  CONSTRAINT story_approved_kickoff_receipts_outbox_fk
    FOREIGN KEY (outbox_event_id)
    REFERENCES outbox_events (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT story_approved_kickoff_receipts_story_scope_fk
    FOREIGN KEY (
      story_id,
      workspace_id,
      channel_profile_id
    )
    REFERENCES stories (
      id,
      workspace_id,
      channel_profile_id
    )
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT story_approved_kickoff_receipts_strategy_scope_fk
    FOREIGN KEY (
      strategy_version_id,
      workspace_id,
      channel_profile_id
    )
    REFERENCES strategy_versions (
      id,
      workspace_id,
      channel_profile_id
    )
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT story_approved_kickoff_receipts_template_scope_fk
    FOREIGN KEY (
      template_version_id,
      workspace_id,
      channel_profile_id
    )
    REFERENCES template_versions (
      id,
      workspace_id,
      channel_profile_id
    )
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT story_approved_kickoff_receipts_story_version_valid
    CHECK (story_version >= 1),

  CONSTRAINT story_approved_kickoff_receipts_approved_by_valid
    CHECK (btrim(approved_by) <> '')
);

CREATE INDEX story_approved_kickoff_receipts_received_idx
  ON story_approved_kickoff_receipts (received_at, id);

CREATE FUNCTION protect_story_approved_kickoff_receipt()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'A StoryApproved kickoff receipt is immutable';
END;
$$;

CREATE TRIGGER story_approved_kickoff_receipts_immutable
BEFORE UPDATE OR DELETE
ON story_approved_kickoff_receipts
FOR EACH ROW
EXECUTE FUNCTION protect_story_approved_kickoff_receipt();
