CREATE TABLE thumbnail_presentation_profiles (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  channel_profile_id uuid NOT NULL REFERENCES channel_profiles (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  profile_id text NOT NULL,
  profile_version text NOT NULL,
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  profile_snapshot jsonb NOT NULL CHECK (jsonb_typeof(profile_snapshot) = 'object'),
  status text NOT NULL CHECK (status = 'PUBLISHED'),
  published_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT thumbnail_presentation_profiles_identity_unique UNIQUE (workspace_id, channel_profile_id, profile_id, profile_version),
  CONSTRAINT thumbnail_presentation_profiles_snapshot_valid CHECK (
    profile_snapshot ->> 'schemaVersion' = 'thumbnail-presentation-profile.v1'
    AND profile_snapshot ->> 'workspaceId' = workspace_id::text
    AND profile_snapshot ->> 'channelProfileId' = channel_profile_id::text
    AND profile_snapshot ->> 'profileId' = profile_id
    AND profile_snapshot ->> 'profileVersion' = profile_version
    AND profile_snapshot ->> 'contentHash' = content_hash
    AND profile_snapshot ->> 'status' = status
  )
);

CREATE UNIQUE INDEX thumbnail_presentation_profiles_one_published_scope
  ON thumbnail_presentation_profiles (workspace_id, channel_profile_id)
  WHERE status = 'PUBLISHED';

CREATE FUNCTION protect_thumbnail_presentation_profile()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Thumbnail presentation profiles are immutable';
END;
$$;

CREATE TRIGGER thumbnail_presentation_profiles_immutable
BEFORE UPDATE OR DELETE ON thumbnail_presentation_profiles
FOR EACH ROW EXECUTE FUNCTION protect_thumbnail_presentation_profile();

CREATE TABLE pre_thumbnail_quality_evidence (
  id text PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  production_run_id uuid NOT NULL REFERENCES production_runs (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  workflow_run_id uuid NOT NULL REFERENCES workflow_runs (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  step_run_id uuid NOT NULL REFERENCES step_runs (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  evidence_hash text NOT NULL CHECK (evidence_hash ~ '^[0-9a-f]{64}$'),
  final_media_identity text NOT NULL,
  final_media_object_key text NOT NULL,
  final_media_sha256 text NOT NULL CHECK (final_media_sha256 ~ '^[0-9a-f]{64}$'),
  final_media_bytes bigint NOT NULL CHECK (final_media_bytes > 0),
  final_media_manifest_hash text NOT NULL CHECK (final_media_manifest_hash ~ '^[0-9a-f]{64}$'),
  quality_control_input_hash text NOT NULL CHECK (quality_control_input_hash ~ '^[0-9a-f]{64}$'),
  evidence_snapshot jsonb NOT NULL CHECK (jsonb_typeof(evidence_snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pre_thumbnail_quality_evidence_production_unique UNIQUE (production_run_id),
  CONSTRAINT pre_thumbnail_quality_evidence_snapshot_valid CHECK (
    evidence_snapshot ->> 'schemaVersion' = 'pre-thumbnail-quality-evidence.v1'
    AND evidence_snapshot ->> 'evidenceId' = id
    AND evidence_snapshot ->> 'evidenceHash' = evidence_hash
    AND evidence_snapshot ->> 'finalMediaIdentity' = final_media_identity
    AND evidence_snapshot ->> 'finalMediaObjectKey' = final_media_object_key
    AND evidence_snapshot ->> 'finalMediaSha256' = final_media_sha256
    AND evidence_snapshot ->> 'qualityControlInputHash' = quality_control_input_hash
    AND evidence_snapshot #>> '{qualityControlInput,schemaVersion}' = 'create-quality-control-report.v1'
    AND evidence_snapshot #>> '{qualityControlInput,productionRun,productionRunId}' = production_run_id::text
    AND evidence_snapshot #>> '{qualityControlInput,productionRun,workspaceId}' = workspace_id::text
    AND evidence_snapshot #>> '{qualityControlInput,productionRun,formatType}' = 'YOUTUBE_LONG'
    AND evidence_snapshot #>> '{qualityControlInput,editorial,policyId}' = 'mediapilot.editorial-quality-gate'
    AND evidence_snapshot #>> '{qualityControlInput,technical,policyId}' = 'mediapilot.technical-master-gates'
    AND jsonb_array_length(evidence_snapshot #> '{qualityControlInput,rights}') > 0
    AND NOT jsonb_path_exists(evidence_snapshot, '$.qualityControlInput.rights[*] ? (@.policyId != "mediapilot.rights-automation-eligibility")')
  )
);

CREATE TABLE thumbnail_candidate_sets (
  production_run_id uuid PRIMARY KEY REFERENCES production_runs (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  workflow_run_id uuid NOT NULL REFERENCES workflow_runs (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  step_run_id uuid NOT NULL REFERENCES step_runs (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  candidate_snapshot jsonb NOT NULL CHECK (jsonb_typeof(candidate_snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT thumbnail_candidate_sets_snapshot_valid CHECK (
    candidate_snapshot ->> 'schemaVersion' = 'thumbnail-candidate-set.v1'
    AND candidate_snapshot ->> 'productionRunId' = production_run_id::text
    AND candidate_snapshot ->> 'workspaceId' = workspace_id::text
    AND jsonb_array_length(candidate_snapshot -> 'variants') = 3
  )
);

CREATE TABLE production_review_decisions (
  id text PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  production_run_id uuid NOT NULL REFERENCES production_runs (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  workflow_run_id uuid NOT NULL REFERENCES workflow_runs (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  reviewer_id uuid NOT NULL REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  decision text NOT NULL CHECK (decision IN ('APPROVE', 'REJECT')),
  decision_snapshot jsonb NOT NULL CHECK (jsonb_typeof(decision_snapshot) = 'object'),
  quality_control_report jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT production_review_decisions_production_unique UNIQUE (production_run_id),
  CONSTRAINT production_review_decisions_snapshot_valid CHECK (
    decision_snapshot ->> 'schemaVersion' = 'production-review-decision.v1'
    AND decision_snapshot ->> 'decisionId' = id
    AND decision_snapshot ->> 'workspaceId' = workspace_id::text
    AND decision_snapshot ->> 'productionRunId' = production_run_id::text
    AND decision_snapshot ->> 'workflowRunId' = workflow_run_id::text
    AND decision_snapshot ->> 'reviewerId' = reviewer_id::text
    AND decision_snapshot ->> 'decision' = decision
    AND decision_snapshot ->> 'qualityControlInputHash' ~ '^[0-9a-f]{64}$'
    AND ((decision = 'APPROVE' AND decision_snapshot -> 'thumbnailSelection' IS NOT NULL AND decision_snapshot -> 'thumbnailSelection' <> 'null'::jsonb)
      OR (decision = 'REJECT' AND decision_snapshot -> 'thumbnailSelection' = 'null'::jsonb))
  )
);

CREATE FUNCTION enforce_qc_thumbnail_review_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM production_runs AS production
    WHERE production.id = NEW.production_run_id
      AND production.workspace_id = NEW.workspace_id
      AND production.workflow_run_id = NEW.workflow_run_id
  ) THEN
    RAISE EXCEPTION 'QC, thumbnail and production-review evidence must match one ProductionRun scope';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER pre_thumbnail_quality_evidence_scope
BEFORE INSERT OR UPDATE ON pre_thumbnail_quality_evidence
FOR EACH ROW EXECUTE FUNCTION enforce_qc_thumbnail_review_scope();
CREATE TRIGGER thumbnail_candidate_sets_scope
BEFORE INSERT OR UPDATE ON thumbnail_candidate_sets
FOR EACH ROW EXECUTE FUNCTION enforce_qc_thumbnail_review_scope();
CREATE TRIGGER production_review_decisions_scope
BEFORE INSERT OR UPDATE ON production_review_decisions
FOR EACH ROW EXECUTE FUNCTION enforce_qc_thumbnail_review_scope();

CREATE FUNCTION protect_qc_thumbnail_review_evidence()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'QC, thumbnail and production-review evidence is immutable'; END IF;
  IF NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'QC, thumbnail and production-review evidence is immutable'; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION protect_production_review_decision()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Production review decisions are immutable'; END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.production_run_id IS DISTINCT FROM OLD.production_run_id
    OR NEW.workflow_run_id IS DISTINCT FROM OLD.workflow_run_id
    OR NEW.reviewer_id IS DISTINCT FROM OLD.reviewer_id
    OR NEW.decision IS DISTINCT FROM OLD.decision
    OR NEW.decision_snapshot IS DISTINCT FROM OLD.decision_snapshot
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN RAISE EXCEPTION 'Production review decision identity is immutable'; END IF;
  IF OLD.quality_control_report IS NOT NULL
    OR NEW.quality_control_report IS NULL
  THEN RAISE EXCEPTION 'Production review QC report is immutable'; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER pre_thumbnail_quality_evidence_immutable BEFORE UPDATE OR DELETE ON pre_thumbnail_quality_evidence FOR EACH ROW EXECUTE FUNCTION protect_qc_thumbnail_review_evidence();
CREATE TRIGGER thumbnail_candidate_sets_immutable BEFORE UPDATE OR DELETE ON thumbnail_candidate_sets FOR EACH ROW EXECUTE FUNCTION protect_qc_thumbnail_review_evidence();
CREATE TRIGGER production_review_decisions_immutable BEFORE UPDATE OR DELETE ON production_review_decisions FOR EACH ROW EXECUTE FUNCTION protect_production_review_decision();
