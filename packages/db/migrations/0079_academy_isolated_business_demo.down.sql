-- Admit the separately signed official VPS provider through the existing
-- specialist authority. Conflicting grants from either provider fail closed.
LOCK TABLE workflow_runs, step_runs IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM workflow_runs run JOIN audit_logs audit ON audit.resource_id=run.id::text
      AND audit.workspace_id=run.workspace_id AND audit.correlation_id=run.correlation_id
      WHERE run.workflow_scope='SPECIALIST_MISSION'
        AND audit.actor_type='SYSTEM' AND audit.actor_id IN ('codex-cloud-attestor','codex-vps-attestor')
        AND audit.action='ACADEMY_EXAM_CODEX_ADMISSION_VERIFIED'
        AND audit.after_summary#>>'{request,examId}' LIKE '%-DEMO') THEN
    RAISE EXCEPTION 'Cannot remove isolated business demonstration authority while admitted demonstrations exist';
 END IF;
END;
$$;

CREATE OR REPLACE FUNCTION academy_codex_verified_grant_0074(
  workflow_id uuid, workspace uuid, channel uuid, correlation uuid, definition_id uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE grant_value jsonb;
BEGIN
  SELECT CASE WHEN count(*)=1 THEN (array_agg(audit.after_summary))[1] ELSE NULL END INTO grant_value
    FROM audit_logs audit JOIN workflow_definitions definition ON definition.id=definition_id
    WHERE audit.workspace_id=workspace AND audit.resource_id=workflow_id::text
      AND audit.correlation_id=correlation AND audit.resource_type='WORKFLOW_RUN'
      AND audit.actor_type='SYSTEM'
      AND ((audit.actor_id='codex-cloud-attestor' AND audit.after_summary->>'schemaVersion'='codex-cloud.academy-verified.v1')
        OR (audit.actor_id='codex-vps-attestor' AND audit.after_summary->>'schemaVersion'='codex-vps.academy-verified.v1'
          AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(audit.after_summary->'steps') step
            WHERE NOT coalesce(step#>>'{inputRef,executorId}' LIKE 'codex-vps:%',false))))
      AND audit.action='ACADEMY_M0_CODEX_ADMISSION_VERIFIED'
      AND audit.after_summary->>'workflowContentHash'=definition.content_hash
      AND definition.key='specialist-mission' AND definition.version_number=1 AND definition.status='PUBLISHED'
      AND audit.after_summary->'request' @> jsonb_build_object(
        'requestId',workflow_id::text,'workspaceId',workspace::text,
        'channelProfileId',channel::text,'correlationId',correlation::text)
      AND jsonb_array_length(audit.after_summary->'steps')=4;
  IF grant_value IS NOT NULL THEN RETURN grant_value; END IF;
  SELECT CASE WHEN count(*)=1 THEN (array_agg(audit.after_summary))[1] ELSE NULL END INTO grant_value
    FROM audit_logs audit JOIN workflow_definitions definition ON definition.id=definition_id
    WHERE audit.workspace_id=workspace AND audit.resource_id=workflow_id::text
      AND audit.correlation_id=correlation AND audit.resource_type='WORKFLOW_RUN'
      AND audit.actor_type='SYSTEM'
      AND ((audit.actor_id='codex-cloud-attestor' AND audit.after_summary->>'schemaVersion'='codex-cloud.academy-exam-verified.v1')
        OR (audit.actor_id='codex-vps-attestor' AND audit.after_summary->>'schemaVersion'='codex-vps.academy-exam-verified.v1'
          AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(audit.after_summary->'steps') step
            WHERE NOT coalesce(step#>>'{inputRef,executorId}' LIKE 'codex-vps:%',false))))
      AND audit.action='ACADEMY_EXAM_CODEX_ADMISSION_VERIFIED'
      AND audit.after_summary->>'workflowContentHash'=definition.content_hash
      AND definition.key='specialist-mission' AND definition.status='PUBLISHED'
      AND audit.after_summary->'request' @> jsonb_build_object(
        'requestId',workflow_id::text,'workspaceId',workspace::text,
        'channelProfileId',channel::text,'correlationId',correlation::text)
      AND ((definition.version_number=2 AND audit.after_summary#>>'{request,examId}' IN ('PENELOPE-A','PENELOPE-B')
            AND jsonb_array_length(audit.after_summary->'steps')=2)
        OR (definition.version_number=3 AND audit.after_summary#>>'{request,examId}' IN ('OSCAR-A','OSCAR-B')
            AND jsonb_array_length(audit.after_summary->'steps')=3)
        OR (definition.version_number=2 AND audit.after_summary#>>'{request,examId}' IN ('ORPHEE-A','ORPHEE-B')
            AND jsonb_array_length(audit.after_summary->'steps')=2
            AND audit.after_summary#>>'{steps,0,inputRef,roleId}'='ORPHEE'
            AND audit.after_summary#>>'{steps,1,inputRef,roleId}'='JUSTICE')
        OR (definition.version_number=3 AND audit.after_summary#>>'{request,examId}' IN ('JUSTICE-A','JUSTICE-B')
            AND jsonb_array_length(audit.after_summary->'steps')=3
            AND audit.after_summary#>>'{steps,0,inputRef,roleId}'='JUSTICE'
            AND audit.after_summary#>>'{steps,1,inputRef,roleId}'='ATHENA'
            AND audit.after_summary#>>'{steps,2,inputRef,roleId}'='AUDIOVISUAL_EVALUATOR')
        OR EXISTS(SELECT 1 FROM (VALUES
            ('CLIO',ARRAY['CLIO','OSCAR']),
            ('HERODOTE',ARRAY['HERODOTE','OSCAR']),
            ('STELLA',ARRAY['STELLA','JUSTICE']),
            ('HERMES',ARRAY['HERMES','JUSTICE']),
            ('HEPHAISTOS',ARRAY['HEPHAISTOS','JUSTICE']),
            ('IRIS',ARRAY['IRIS','OSCAR','EDITORIAL_EVALUATOR']),
            ('MARCUS',ARRAY['MARCUS','ATHENA','OPERATIONS_EVALUATOR']),
            ('APOLLO',ARRAY['APOLLO','ATHENA']),
            ('ATHENA',ARRAY['ATHENA','GOVERNANCE_EVALUATOR','OPERATIONS_EVALUATOR'])
          ) AS allowed(candidate,roles)
          WHERE audit.after_summary#>>'{request,examId}' IN (allowed.candidate||'-A',allowed.candidate||'-B')
            AND definition.version_number=cardinality(allowed.roles)
            AND ARRAY(SELECT step#>>'{inputRef,roleId}' FROM jsonb_array_elements(audit.after_summary->'steps') WITH ORDINALITY AS item(step,position) ORDER BY position)=allowed.roles));
  RETURN grant_value;
END;
$$;

CREATE OR REPLACE FUNCTION guard_specialist_workflow_activation_0074()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE verified jsonb; admission_action text;
BEGIN
  IF NEW.workflow_scope<>'SPECIALIST_MISSION' OR
      (NEW.status='PENDING' AND NEW.current_stage IS NULL AND NEW.started_at IS NULL AND NEW.finished_at IS NULL) THEN
    RETURN NEW;
  END IF;
  verified := academy_codex_verified_grant_0074(NEW.id,NEW.workspace_id,
    NEW.mission_channel_profile_id,NEW.correlation_id,NEW.workflow_definition_id);
  admission_action := CASE WHEN verified->>'schemaVersion' IN ('codex-cloud.academy-exam-verified.v1','codex-vps.academy-exam-verified.v1')
    THEN 'ACADEMY_EXAM_ADMITTED' ELSE 'ACADEMY_M0_ADMITTED' END;
  IF verified IS NULL OR NOT EXISTS(
    SELECT 1 FROM audit_logs audit WHERE audit.workspace_id=NEW.workspace_id
      AND audit.resource_id=NEW.id::text AND audit.correlation_id=NEW.correlation_id
      AND audit.actor_type='USER' AND audit.actor_id=verified->'request'->>'requestedBy'
      AND audit.resource_type='WORKFLOW_RUN' AND audit.action=admission_action
      AND audit.after_summary->>'fingerprint'=verified->>'fingerprint'
      AND audit.after_summary->>'authorityRef'=verified->>'authorityRef'
      AND audit.after_summary->>'expiresAt'=verified->>'expiresAt'
      AND audit.after_summary->'request'=verified->'request')
    OR (NEW.status='RUNNING' AND NOT coalesce((verified->>'expiresAt')::timestamptz>clock_timestamp(),false)) THEN
    RAISE EXCEPTION 'workflow_runs_mission_inactive_b5a: no qualified Codex admission';
  END IF;
  RETURN NEW;
END;
$$;
