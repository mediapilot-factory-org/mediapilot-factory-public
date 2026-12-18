CREATE TABLE editorial_review_sets (
 id uuid PRIMARY KEY,
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
 channel_profile_id uuid NOT NULL REFERENCES channel_profiles(id) ON DELETE RESTRICT,
 review_set jsonb NOT NULL CHECK(jsonb_typeof(review_set)='object'),
 content_hash text NOT NULL CHECK(content_hash ~ '^[0-9a-f]{64}$'),
 prepared_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 prepared_at timestamptz NOT NULL DEFAULT now(),
 CHECK(review_set->>'id'=id::text AND review_set->>'workspaceId'=workspace_id::text AND review_set->>'channelProfileId'=channel_profile_id::text)
);
CREATE TABLE editorial_review_heads (
 review_set_id uuid PRIMARY KEY REFERENCES editorial_review_sets(id) ON DELETE RESTRICT,
 decision_count integer NOT NULL DEFAULT 0 CHECK(decision_count>=0),
 head_hash text CHECK(head_hash ~ '^[0-9a-f]{64}$'),
 CHECK((decision_count=0 AND head_hash IS NULL) OR (decision_count>0 AND head_hash IS NOT NULL))
);
CREATE TABLE editorial_review_decisions (
 command_id uuid PRIMARY KEY,
 review_set_id uuid NOT NULL REFERENCES editorial_review_sets(id) ON DELETE RESTRICT,
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
 sequence integer NOT NULL CHECK(sequence>0),
 decision jsonb NOT NULL CHECK(jsonb_typeof(decision)='object'),
 hash text NOT NULL UNIQUE CHECK(hash ~ '^[0-9a-f]{64}$'),
 actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 decided_at timestamptz NOT NULL,
 UNIQUE(review_set_id,sequence),
 CHECK(decision->>'commandId'=command_id::text AND decision->>'reviewSetId'=review_set_id::text AND (decision->>'sequence')::integer=sequence AND decision->>'hash'=hash AND decision->>'actorId'=actor_id::text),
 CHECK(decision->>'decision' IN ('ACCEPT','CORRECT','REJECT')),
 CHECK((decision->>'decidedAt')::timestamptz=decided_at)
);
CREATE FUNCTION prevent_editorial_review_evidence_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Editorial review evidence is append-only'; END $$;
CREATE TRIGGER editorial_review_sets_immutable BEFORE UPDATE OR DELETE ON editorial_review_sets FOR EACH ROW EXECUTE FUNCTION prevent_editorial_review_evidence_mutation();
CREATE TRIGGER editorial_review_decisions_immutable BEFORE UPDATE OR DELETE ON editorial_review_decisions FOR EACH ROW EXECUTE FUNCTION prevent_editorial_review_evidence_mutation();


-- TRUNCATE bypasses row triggers, including when reached through CASCADE.
-- The durable head is protected as well so its integrity anchor cannot vanish.
CREATE FUNCTION reject_nonempty_editorial_review_truncate_0053()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
 table_has_rows boolean;
BEGIN
 EXECUTE format(
  'SELECT EXISTS (SELECT 1 FROM %s)',
  TG_RELID::regclass
 ) INTO table_has_rows;
 IF NOT table_has_rows THEN
  RETURN NULL;
 END IF;
 RAISE EXCEPTION 'Non-empty editorial review evidence cannot be truncated';
END;
$$;
CREATE TRIGGER editorial_review_sets_nonempty_truncate_guard
BEFORE TRUNCATE ON editorial_review_sets
FOR EACH STATEMENT EXECUTE FUNCTION reject_nonempty_editorial_review_truncate_0053();
CREATE TRIGGER editorial_review_decisions_nonempty_truncate_guard
BEFORE TRUNCATE ON editorial_review_decisions
FOR EACH STATEMENT EXECUTE FUNCTION reject_nonempty_editorial_review_truncate_0053();
CREATE TRIGGER editorial_review_heads_nonempty_truncate_guard
BEFORE TRUNCATE ON editorial_review_heads
FOR EACH STATEMENT EXECUTE FUNCTION reject_nonempty_editorial_review_truncate_0053();
