-- Expire the Google payload of one historical OAuth audit without revoking its connection.
-- This operator-only authority leaves the audit identity and existing S11 evidence intact.
CREATE FUNCTION expire_youtube_oauth_audit_trace(
 target_workspace uuid, target_channel uuid, target_connection uuid, target_audit uuid, owner_actor uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 trace audit_logs%ROWTYPE;
 expires_at timestamptz;
 receipt_id uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('mediapilot_factory_migrations',0));
 PERFORM pg_advisory_xact_lock(hashtextextended('youtube-authorized-data.v1:'||target_connection::text,0));
 expires_at:=clock_timestamp();

 PERFORM 1 FROM workspace_memberships m
 JOIN users u ON u.id=m.user_id AND u.status='ACTIVE'
 WHERE m.workspace_id=target_workspace AND m.user_id=owner_actor AND m.role='OWNER'
 FOR SHARE OF m,u;
 IF NOT FOUND THEN RAISE EXCEPTION 'G03 OAuth audit expiry requires an active OWNER'; END IF;

 PERFORM 1 FROM platform_connections c
 JOIN workspaces w ON w.id=c.workspace_id AND w.status='ACTIVE'
 JOIN channel_profiles ch ON ch.id=c.channel_profile_id AND ch.workspace_id=w.id AND ch.status='ACTIVE'
 WHERE c.id=target_connection AND c.workspace_id=target_workspace AND c.channel_profile_id=target_channel
  AND c.platform='YOUTUBE' AND c.status='ACTIVE' AND c.google_data_erased_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM youtube_data_erasure_requests r WHERE r.platform_connection_id=c.id)
 FOR UPDATE OF c FOR SHARE OF w,ch;
 IF NOT FOUND THEN RAISE EXCEPTION 'G03 OAuth audit expiry scope is invalid'; END IF;

 SELECT * INTO trace FROM audit_logs a
 WHERE a.id=target_audit AND a.workspace_id=target_workspace
  AND a.resource_type='PLATFORM_CONNECTION' AND a.resource_id=target_connection::text
  AND a.action IN ('YOUTUBE_CHANNEL_CONNECTION_VERIFIED','YOUTUBE_CHANNEL_METADATA_SCOPE_UPGRADED','YOUTUBE_CHANNEL_CONNECTION_REAUTHENTICATED')
  AND a.created_at+interval '720 hours'<=expires_at
 FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'G03 OAuth audit is outside the expiry scope'; END IF;

 SELECT e.id INTO receipt_id FROM audit_logs e
 WHERE e.workspace_id=target_workspace AND e.actor_type='USER'
  AND e.action='YOUTUBE_OAUTH_AUDIT_TRACE_EXPIRED' AND e.resource_type='AUDIT_LOG'
  AND e.resource_id=trace.id::text AND e.created_at>=trace.created_at+interval '720 hours'
  AND e.after_summary=jsonb_build_object('platformConnectionId',target_connection)
  AND trace.before_summary IS NULL
  AND trace.after_summary=jsonb_build_object('googleDataExpired',true,'expiryReceiptId',e.id);
 IF FOUND THEN RETURN receipt_id; END IF;

 receipt_id:=gen_random_uuid();
 INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary,created_at)
 VALUES(receipt_id,target_workspace,'USER',owner_actor::text,'YOUTUBE_OAUTH_AUDIT_TRACE_EXPIRED','AUDIT_LOG',trace.id::text,
  jsonb_build_object('platformConnectionId',target_connection),expires_at);
 UPDATE audit_logs SET before_summary=NULL,
  after_summary=jsonb_build_object('googleDataExpired',true,'expiryReceiptId',receipt_id)
 WHERE id=trace.id;
 RETURN receipt_id;
END $$;
REVOKE ALL ON FUNCTION expire_youtube_oauth_audit_trace(uuid,uuid,uuid,uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION youtube_data_erasure_due(w uuid,ch uuid,connection uuid,at timestamptz DEFAULT clock_timestamp(),include_fence boolean DEFAULT true)
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM platform_connections c WHERE c.id=connection AND c.workspace_id=w AND c.channel_profile_id=ch
  AND c.google_data_erased_at IS NULL AND (
    EXISTS(SELECT 1 FROM provider_runs provider JOIN publications p ON p.workspace_id=provider.workspace_id
      AND p.id::text=provider.metadata->>'publicationId'
      WHERE p.platform_connection_id=c.id AND provider.provider_type='PLATFORM' AND provider.operation='youtube.analytics.collect'
       AND provider.google_data_erased_at IS NULL AND provider.started_at+interval '720 hours'<=at)
    OR EXISTS(SELECT 1 FROM youtube_resumable_upload_sessions transport WHERE transport.platform_connection_id=c.id
       AND (transport.session_uri_ciphertext IS NOT NULL OR transport.external_video_id IS NOT NULL) AND transport.created_at+interval '720 hours'<=at)
     OR EXISTS(SELECT 1 FROM publication_attempts attempt JOIN publications p ON p.id=attempt.publication_id
       WHERE p.platform_connection_id=c.id AND (attempt.external_video_id IS NOT NULL OR attempt.confirmed_privacy_status IS NOT NULL)
        AND COALESCE(attempt.finished_at,attempt.started_at)+interval '720 hours'<=at)
     OR EXISTS(SELECT 1 FROM step_runs step WHERE (step.input_ref#>>'{s11PrivateUploadAuthorization,platformConnectionId}'=c.id::text
        OR EXISTS(SELECT 1 FROM youtube_resumable_upload_sessions transport WHERE transport.platform_connection_id=c.id AND transport.step_run_id=step.id))
       AND (step.input_ref IS NOT NULL OR step.output_ref IS NOT NULL OR step.error_details IS NOT NULL)
       AND step.created_at+interval '720 hours'<=at)
     OR EXISTS(SELECT 1 FROM audit_logs audit WHERE audit.workspace_id=c.workspace_id
       AND audit.created_at+interval '720 hours'<=at
       -- Keep the fence for all raw Google copies. Only a redacted OAuth audit
       -- linked to its exact expiry receipt can stop contributing to expiry.
       AND NOT (
        audit.resource_type='PLATFORM_CONNECTION' AND audit.resource_id=c.id::text
        AND audit.action IN ('YOUTUBE_CHANNEL_CONNECTION_VERIFIED','YOUTUBE_CHANNEL_METADATA_SCOPE_UPGRADED','YOUTUBE_CHANNEL_CONNECTION_REAUTHENTICATED')
        AND audit.before_summary IS NULL
        AND EXISTS(SELECT 1 FROM audit_logs expiry
         WHERE expiry.workspace_id=audit.workspace_id AND expiry.actor_type='USER'
          AND expiry.action='YOUTUBE_OAUTH_AUDIT_TRACE_EXPIRED' AND expiry.resource_type='AUDIT_LOG'
          AND expiry.resource_id=audit.id::text AND expiry.created_at>=audit.created_at+interval '720 hours'
          AND expiry.created_at<=at
          AND expiry.after_summary=jsonb_build_object('platformConnectionId',c.id)
          AND audit.after_summary=jsonb_build_object('googleDataExpired',true,'expiryReceiptId',expiry.id))
       )
       AND (audit.action LIKE 'YOUTUBE_%' OR audit.action LIKE 'S11_PRIVATE_UPLOAD_%' OR audit.action LIKE 'youtube.%')
       AND audit.action NOT IN ('YOUTUBE_DATA_ERASURE_REQUESTED','YOUTUBE_DATA_ERASED_LOCALLY','YOUTUBE_REVOCATION_RECORDED','YOUTUBE_ANALYTICS_CAPTURED')
       AND (audit.resource_id=c.id::text
        OR EXISTS(SELECT 1 FROM publications p WHERE p.platform_connection_id=c.id AND audit.resource_id=p.id::text)
        OR EXISTS(SELECT 1 FROM publication_attempts attempt JOIN publications p ON p.id=attempt.publication_id
          WHERE p.platform_connection_id=c.id AND audit.resource_id=attempt.id::text)
        OR EXISTS(SELECT 1 FROM youtube_resumable_upload_sessions transport WHERE transport.platform_connection_id=c.id AND audit.resource_id=transport.id::text)
        OR EXISTS(SELECT 1 FROM step_runs step WHERE (step.input_ref#>>'{s11PrivateUploadAuthorization,platformConnectionId}'=c.id::text
           OR EXISTS(SELECT 1 FROM youtube_resumable_upload_sessions transport WHERE transport.platform_connection_id=c.id AND transport.step_run_id=step.id))
          AND audit.resource_id=step.id::text)))
    OR (include_fence AND (c.status IN ('REVOKED','ERROR') OR EXISTS(SELECT 1 FROM youtube_data_erasure_requests request WHERE request.platform_connection_id=c.id
      AND (request.revocation_status<>'PENDING' OR request.deadline_at<=at))))
    OR EXISTS(SELECT 1 FROM publications p JOIN youtube_analytics_authorizations a ON a.publication_id=p.id
      WHERE p.platform_connection_id=c.id AND a.invalid_at IS NOT NULL)
    OR EXISTS(SELECT 1 FROM publications p JOIN analytics_snapshots snapshot ON snapshot.publication_id=p.id
      LEFT JOIN youtube_analytics_authorizations analytics_consent ON analytics_consent.publication_id=p.id
      WHERE p.platform_connection_id=c.id AND analytics_consent.publication_id IS NULL)
    OR EXISTS(SELECT 1 FROM publications p LEFT JOIN youtube_analytics_authorizations a ON a.publication_id=p.id
      WHERE p.platform_connection_id=c.id AND COALESCE(a.checked_at,a.consented_at,p.created_at)+interval '720 hours'<=at)
    OR (COALESCE(c.last_verified_at,c.created_at)+interval '720 hours'<=at
      AND NOT EXISTS(SELECT 1 FROM publications p WHERE p.platform_connection_id=c.id))
  ))
$$;
