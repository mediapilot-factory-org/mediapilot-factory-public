CREATE TABLE prompt_definitions (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  key text NOT NULL,
  purpose text NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT prompt_definitions_pkey
    PRIMARY KEY (id),

  CONSTRAINT prompt_definitions_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT prompt_definitions_key_not_blank
    CHECK (btrim(key) <> ''),

  CONSTRAINT prompt_definitions_purpose_not_blank
    CHECK (btrim(purpose) <> ''),

  CONSTRAINT prompt_definitions_status_valid
    CHECK (status IN ('ACTIVE', 'RETIRED')),

  CONSTRAINT prompt_definitions_workspace_key_unique
    UNIQUE (workspace_id, key)
);

CREATE INDEX prompt_definitions_workspace_status_idx
  ON prompt_definitions (workspace_id, status);


CREATE TABLE prompt_versions (
  id uuid NOT NULL,
  prompt_definition_id uuid NOT NULL,
  version_number integer NOT NULL,
  status text NOT NULL,
  content text NOT NULL,
  input_schema jsonb NOT NULL,
  output_schema jsonb NOT NULL,
  model_policy jsonb NOT NULL,
  content_hash text NOT NULL,
  published_by uuid,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT prompt_versions_pkey
    PRIMARY KEY (id),

  CONSTRAINT prompt_versions_definition_fk
    FOREIGN KEY (prompt_definition_id)
    REFERENCES prompt_definitions (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT prompt_versions_published_by_fk
    FOREIGN KEY (published_by)
    REFERENCES users (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT prompt_versions_version_positive
    CHECK (version_number >= 1),

  CONSTRAINT prompt_versions_status_valid
    CHECK (
      status IN (
        'DRAFT',
        'REVIEW',
        'PUBLISHED',
        'RETIRED'
      )
    ),

  CONSTRAINT prompt_versions_content_not_blank
    CHECK (btrim(content) <> ''),

  CONSTRAINT prompt_versions_input_schema_object
    CHECK (jsonb_typeof(input_schema) = 'object'),

  CONSTRAINT prompt_versions_output_schema_object
    CHECK (jsonb_typeof(output_schema) = 'object'),

  CONSTRAINT prompt_versions_model_policy_object
    CHECK (jsonb_typeof(model_policy) = 'object'),

  CONSTRAINT prompt_versions_content_hash_valid
    CHECK (content_hash ~ '^[0-9a-f]{64}$'),

  CONSTRAINT prompt_versions_publication_metadata_valid
    CHECK (
      (
        status IN ('DRAFT', 'REVIEW')
        AND published_by IS NULL
        AND published_at IS NULL
      )
      OR
      (
        status = 'PUBLISHED'
        AND published_by IS NOT NULL
        AND published_at IS NOT NULL
      )
      OR
      (
        status = 'RETIRED'
        AND (
          (
            published_by IS NULL
            AND published_at IS NULL
          )
          OR
          (
            published_by IS NOT NULL
            AND published_at IS NOT NULL
          )
        )
      )
    ),

  CONSTRAINT prompt_versions_published_at_valid
    CHECK (
      published_at IS NULL
      OR published_at >= created_at
    ),

  CONSTRAINT prompt_versions_definition_version_unique
    UNIQUE (prompt_definition_id, version_number),

  CONSTRAINT prompt_versions_definition_hash_unique
    UNIQUE (prompt_definition_id, content_hash)
);

CREATE INDEX prompt_versions_definition_status_idx
  ON prompt_versions (
    prompt_definition_id,
    status,
    version_number
  );


CREATE FUNCTION prevent_prompt_definition_identity_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.key IS DISTINCT FROM OLD.key
  THEN
    RAISE EXCEPTION
      'A prompt definition workspace and key cannot be changed';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER prompt_definitions_identity_immutable
BEFORE UPDATE OF workspace_id, key
ON prompt_definitions
FOR EACH ROW
EXECUTE FUNCTION prevent_prompt_definition_identity_change();


CREATE FUNCTION enforce_prompt_version_publisher_authorization()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  prompt_workspace_id uuid;
BEGIN
  IF NEW.status <> 'PUBLISHED' THEN
    RETURN NEW;
  END IF;

  SELECT workspace_id
  INTO prompt_workspace_id
  FROM prompt_definitions
  WHERE id = NEW.prompt_definition_id;

  IF prompt_workspace_id IS NULL THEN
    RAISE EXCEPTION
      'A published prompt version requires an existing definition';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM workspace_memberships AS membership
    INNER JOIN users AS publisher
      ON publisher.id = membership.user_id
    WHERE membership.workspace_id = prompt_workspace_id
      AND membership.user_id = NEW.published_by
      AND membership.role IN ('OWNER', 'EDITOR', 'REVIEWER')
      AND publisher.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION
      'A prompt publisher must be an active OWNER, EDITOR or REVIEWER of the prompt workspace';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER prompt_versions_publisher_authorized
BEFORE INSERT OR UPDATE
ON prompt_versions
FOR EACH ROW
EXECUTE FUNCTION enforce_prompt_version_publisher_authorization();


CREATE FUNCTION protect_published_prompt_version()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'PUBLISHED' THEN
    RAISE EXCEPTION
      'A published prompt version cannot be modified or deleted';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER prompt_versions_published_immutable
BEFORE UPDATE OR DELETE
ON prompt_versions
FOR EACH ROW
EXECUTE FUNCTION protect_published_prompt_version();
