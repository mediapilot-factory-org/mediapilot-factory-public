-- Rollback is safe before any OAuth audit payload has been irreversibly expired.
LOCK TABLE audit_logs IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM audit_logs WHERE action='YOUTUBE_OAUTH_AUDIT_TRACE_EXPIRED' AND resource_type='AUDIT_LOG') THEN
  RAISE EXCEPTION 'G03 OAuth audit expiry receipts prevent rollback';
 END IF;
END $$;

DROP FUNCTION expire_youtube_oauth_audit_trace(uuid,uuid,uuid,uuid,uuid);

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
