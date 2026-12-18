CREATE TABLE workspaces (
  id uuid NOT NULL,
  name text NOT NULL,
  slug text NOT NULL,
  status text NOT NULL,
  default_timezone text NOT NULL,
  settings jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT workspaces_pkey
    PRIMARY KEY (id),

  CONSTRAINT workspaces_name_not_blank
    CHECK (btrim(name) <> ''),

  CONSTRAINT workspaces_slug_not_blank
    CHECK (btrim(slug) <> ''),

  CONSTRAINT workspaces_status_valid
    CHECK (status IN ('ACTIVE', 'SUSPENDED')),

  CONSTRAINT workspaces_default_timezone_not_blank
    CHECK (btrim(default_timezone) <> ''),

  CONSTRAINT workspaces_updated_at_valid
    CHECK (updated_at >= created_at)
);

CREATE UNIQUE INDEX workspaces_slug_unique
  ON workspaces (slug);

CREATE INDEX workspaces_status_idx
  ON workspaces (status);


CREATE TABLE users (
  id uuid NOT NULL,
  email text NOT NULL,
  display_name text NOT NULL,
  status text NOT NULL,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT users_pkey
    PRIMARY KEY (id),

  CONSTRAINT users_email_not_blank
    CHECK (btrim(email) <> ''),

  CONSTRAINT users_email_normalized
    CHECK (email = lower(btrim(email))),

  CONSTRAINT users_display_name_not_blank
    CHECK (btrim(display_name) <> ''),

  CONSTRAINT users_status_valid
    CHECK (status IN ('ACTIVE', 'DISABLED'))
);

CREATE UNIQUE INDEX users_email_lower_unique
  ON users (lower(email));


CREATE TABLE workspace_memberships (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT workspace_memberships_pkey
    PRIMARY KEY (workspace_id, user_id),

  CONSTRAINT workspace_memberships_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT workspace_memberships_user_fk
    FOREIGN KEY (user_id)
    REFERENCES users (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT workspace_memberships_role_valid
    CHECK (
      role IN (
        'OWNER',
        'EDITOR',
        'REVIEWER',
        'OPERATOR',
        'VIEWER'
      )
    )
);

CREATE INDEX workspace_memberships_user_id_idx
  ON workspace_memberships (user_id);


CREATE TABLE channel_profiles (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  name text NOT NULL,
  slug text NOT NULL,
  niche text NOT NULL,
  language text NOT NULL,
  country text,
  timezone text NOT NULL,
  status text NOT NULL,
  automation_level smallint NOT NULL DEFAULT 0,
  current_strategy_version_id uuid,
  current_template_version_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,

  CONSTRAINT channel_profiles_pkey
    PRIMARY KEY (id),

  CONSTRAINT channel_profiles_workspace_fk
    FOREIGN KEY (workspace_id)
    REFERENCES workspaces (id)
    ON UPDATE RESTRICT
    ON DELETE RESTRICT,

  CONSTRAINT channel_profiles_name_not_blank
    CHECK (btrim(name) <> ''),

  CONSTRAINT channel_profiles_slug_not_blank
    CHECK (btrim(slug) <> ''),

  CONSTRAINT channel_profiles_niche_not_blank
    CHECK (btrim(niche) <> ''),

  CONSTRAINT channel_profiles_language_not_blank
    CHECK (btrim(language) <> ''),

  CONSTRAINT channel_profiles_country_valid
    CHECK (
      country IS NULL
      OR country ~ '^[A-Z]{2}$'
    ),

  CONSTRAINT channel_profiles_timezone_not_blank
    CHECK (btrim(timezone) <> ''),

  CONSTRAINT channel_profiles_status_valid
    CHECK (
      status IN (
        'DRAFT',
        'ONBOARDING',
        'ACTIVE',
        'PAUSED',
        'BLOCKED',
        'ARCHIVED'
      )
    ),

  CONSTRAINT channel_profiles_automation_level_valid
    CHECK (automation_level BETWEEN 0 AND 4),

  CONSTRAINT channel_profiles_version_positive
    CHECK (version >= 1),

  CONSTRAINT channel_profiles_updated_at_valid
    CHECK (updated_at >= created_at)
);

CREATE UNIQUE INDEX channel_profiles_workspace_slug_unique
  ON channel_profiles (workspace_id, slug);

CREATE INDEX channel_profiles_workspace_status_idx
  ON channel_profiles (workspace_id, status);

CREATE INDEX channel_profiles_niche_language_idx
  ON channel_profiles (niche, language);


CREATE FUNCTION prevent_channel_profile_workspace_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.workspace_id <> OLD.workspace_id THEN
    RAISE EXCEPTION
      'A channel profile cannot change workspace';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER channel_profiles_workspace_immutable
BEFORE UPDATE OF workspace_id
ON channel_profiles
FOR EACH ROW
EXECUTE FUNCTION prevent_channel_profile_workspace_change();


CREATE FUNCTION prevent_last_workspace_owner_removal()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  remaining_owner_count integer;
BEGIN
  IF OLD.role <> 'OWNER' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
    AND NEW.role = 'OWNER'
    AND NEW.workspace_id = OLD.workspace_id
    AND NEW.user_id = OLD.user_id
  THEN
    RETURN NEW;
  END IF;

  PERFORM 1
  FROM workspaces
  WHERE id = OLD.workspace_id
  FOR UPDATE;

  SELECT count(*)
  INTO remaining_owner_count
  FROM workspace_memberships
  WHERE workspace_id = OLD.workspace_id
    AND role = 'OWNER'
    AND user_id <> OLD.user_id;

  IF remaining_owner_count = 0 THEN
    RAISE EXCEPTION
      'The last OWNER of a workspace cannot be removed';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER workspace_memberships_preserve_owner
BEFORE DELETE OR UPDATE OF workspace_id, user_id, role
ON workspace_memberships
FOR EACH ROW
EXECUTE FUNCTION prevent_last_workspace_owner_removal();
