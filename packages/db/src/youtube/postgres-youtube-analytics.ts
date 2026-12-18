import { randomUUID, createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  analyticsFailure, analyticsPeriod, assertAnalyticsDate, type AnalyticsSnapshotData,
  type YoutubeAnalyticsStore, type YoutubeAnalyticsTarget, type YoutubeAnalyticsCapture, type YoutubeAnalyticsResult,
} from "@mediapilot/application";

interface TargetRow {
  workspace_id:string; channel_profile_id:string; publication_id:string; platform_connection_id:string;
  external_channel_id:string; external_video_id:string; confirmed_at:Date;
}
const authoritySql=`SELECT p.workspace_id,p.channel_profile_id,p.id AS publication_id,p.platform_connection_id,
  p.external_channel_id,p.external_video_id,a.finished_at AS confirmed_at
 FROM publications p
 JOIN publication_attempts a ON a.publication_id=p.id AND a.status='CONFIRMED'
   AND a.external_video_id=p.external_video_id AND a.confirmed_channel_id=p.external_channel_id
   AND a.confirmed_privacy_status='private'
 JOIN platform_connections connection ON connection.id=p.platform_connection_id AND connection.workspace_id=p.workspace_id
   AND connection.channel_profile_id=p.channel_profile_id AND connection.external_channel_id=p.external_channel_id
   AND connection.platform='YOUTUBE' AND connection.status='ACTIVE'
 JOIN channel_profiles profile ON profile.id=p.channel_profile_id AND profile.workspace_id=p.workspace_id AND profile.status='ACTIVE'
 JOIN workspaces workspace ON workspace.id=p.workspace_id AND workspace.status='ACTIVE'
 JOIN production_runs production ON production.id=p.production_run_id AND production.workspace_id=p.workspace_id
   AND production.channel_profile_id=p.channel_profile_id AND production.story_id=p.story_id AND production.status='COMPLETED'
 JOIN stories story ON story.id=p.story_id AND story.workspace_id=p.workspace_id AND story.status='APPROVED'
 WHERE p.workspace_id=$1 AND p.channel_profile_id=$2
 AND youtube_analytics_is_authorized(p.id)
 AND NOT youtube_data_erasure_due(p.workspace_id,p.channel_profile_id,p.platform_connection_id)
 AND EXISTS(SELECT 1 FROM production_review_decisions review WHERE review.production_run_id=production.id
   AND review.workflow_run_id=production.workflow_run_id AND review.workspace_id=production.workspace_id
   AND review.decision='APPROVE' AND review.quality_control_report IS NOT NULL)
 AND (a.finished_at AT TIME ZONE 'America/Los_Angeles')::date<=($3::date-2)`;
function target(row:TargetRow):YoutubeAnalyticsTarget {
  return {workspaceId:row.workspace_id,channelProfileId:row.channel_profile_id,publicationId:row.publication_id,
    platformConnectionId:row.platform_connection_id,externalChannelId:row.external_channel_id,videoId:row.external_video_id,
    confirmedAt:row.confirmed_at};
}
const safeErrors=new Set(["YOUTUBE_OAUTH_REAUTH_REQUIRED","YOUTUBE_ANALYTICS_INVALID","YOUTUBE_ANALYTICS_FORBIDDEN",
  "YOUTUBE_ANALYTICS_RATE_LIMIT","YOUTUBE_ANALYTICS_UNAVAILABLE"]);
function safeCode(error:unknown):string {
  return error instanceof Error && "code" in error && typeof error.code==="string" && safeErrors.has(error.code)
    ?error.code:"YOUTUBE_ANALYTICS_UNAVAILABLE";
}
export class PostgresYoutubeAnalyticsStore implements YoutubeAnalyticsStore {
  public constructor(private readonly pool:Pool) {}
  public async listEligible(input:Parameters<YoutubeAnalyticsStore["listEligible"]>[0]):Promise<readonly YoutubeAnalyticsTarget[]> {
    assertAnalyticsDate(input.captureDate);
    if(!Number.isSafeInteger(input.batchSize)||input.batchSize<1||input.batchSize>1000)throw analyticsFailure();
    const result=await this.pool.query<TargetRow>(authoritySql+`
      AND NOT EXISTS(SELECT 1 FROM youtube_analytics_collections receipt WHERE receipt.publication_id=p.id
        AND receipt.capture_date=$3::date AND receipt.status<>'STARTED')
      ORDER BY p.created_at,p.id LIMIT $4`,
      [input.workspaceId,input.channelProfileId,input.captureDate,input.batchSize]);
    return result.rows.map(target);
  }
  public async withCollection(input:YoutubeAnalyticsCapture,
    collect:(target:YoutubeAnalyticsTarget,ownershipSignal:AbortSignal)=>Promise<AnalyticsSnapshotData>):Promise<YoutubeAnalyticsResult> {
    const client=await this.pool.connect(),controller=new AbortController();
    const lost=()=>controller.abort();client.on("error",lost);
    const lock=JSON.stringify(["youtube-analytics.v1",input.publicationId,input.captureDate]);
    let locked=false,destroy=false;
    try {
      const acquired=await client.query<{acquired:boolean}>("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS acquired",[lock]);
      locked=acquired.rows[0]?.acquired===true;if(!locked)return {status:"BUSY"};
      const authority=await client.query<TargetRow>(authoritySql+" AND p.id=$4",
        [input.workspaceId,input.channelProfileId,input.captureDate,input.publicationId]);
      if(authority.rowCount!==1)return {status:"NOT_ELIGIBLE"};
      const a=target(authority.rows[0]!);
      const existing=await client.query<{id:string;status:string;error_code:string|null;provider_run_id:string|null;google_data_erased_at:Date|null;snapshot_id:string|null}>(`
        SELECT receipt.*,snapshot.id AS snapshot_id FROM youtube_analytics_collections receipt
        LEFT JOIN analytics_snapshots snapshot ON snapshot.collection_id=receipt.id
        WHERE receipt.publication_id=$1 AND receipt.capture_date=$2::date`,[input.publicationId,input.captureDate]);
      const previous=existing.rows[0];
      if(previous?.google_data_erased_at)return {status:"NOT_ELIGIBLE"};
      if(previous?.provider_run_id && (await client.query("SELECT 1 FROM provider_runs WHERE id=$1 AND google_data_erased_at IS NOT NULL",[previous.provider_run_id])).rowCount)
        return {status:"NOT_ELIGIBLE"};
      if(previous && previous.status!=="STARTED")return {status:previous.status as YoutubeAnalyticsResult["status"],
        ...(previous.snapshot_id?{snapshotId:previous.snapshot_id}:{}),...(previous.error_code?{errorCode:previous.error_code}:{})};
      const id=previous?.id??randomUUID(),providerId=randomUUID(),startedAt=new Date();
      await client.query("BEGIN");
      try {
        if(previous?.provider_run_id)await this.finalizeProvider(client,previous.provider_run_id,"UNKNOWN","YOUTUBE_ANALYTICS_UNAVAILABLE");
        if(!previous)await client.query(`INSERT INTO youtube_analytics_collections
          (id,workspace_id,channel_profile_id,publication_id,capture_date,status) VALUES($1,$2,$3,$4,$5,'STARTED')`,
          [id,input.workspaceId,input.channelProfileId,input.publicationId,input.captureDate]);
        const period=analyticsPeriod(input.captureDate,a.confirmedAt);
        const fingerprint=createHash("sha256").update(JSON.stringify([input.workspaceId,input.publicationId,input.captureDate,a.videoId,a.externalChannelId,period])).digest("hex");
        await client.query(`INSERT INTO provider_runs(id,workspace_id,provider_type,provider_name,model_name,operation,
          request_fingerprint,status,metadata,started_at)
          VALUES($1,$2,'PLATFORM','google-youtube','analytics-v2','youtube.analytics.collect',$3,'STARTED',$4::jsonb,$5)`,
          [providerId,input.workspaceId,fingerprint,JSON.stringify({schemaVersion:"youtube-analytics-request.v1",
            publicationId:input.publicationId,channelProfileId:input.channelProfileId,captureDate:input.captureDate,
            externalChannelId:a.externalChannelId,videoId:a.videoId,period,includesAuthorizationPreflight:true}),startedAt]);
        await client.query("UPDATE youtube_analytics_collections SET provider_run_id=$2 WHERE id=$1",[id,providerId]);
        await client.query("COMMIT");
      }catch(error){await client.query("ROLLBACK");throw error;}
      let snapshot:AnalyticsSnapshotData;
      try {
        snapshot=await collect(a,controller.signal);
        if(input.signal.aborted||controller.signal.aborted)throw analyticsFailure("YOUTUBE_ANALYTICS_UNAVAILABLE","TRANSIENT");
      }catch(error){
        const code=safeCode(error);
        await client.query("BEGIN");
        try{await this.finalizeProvider(client,providerId,"FAILED",code);
          await client.query("UPDATE youtube_analytics_collections SET status='FAILED',error_code=$2,finished_at=now() WHERE id=$1",[id,code]);
          await client.query("COMMIT");}
        catch(persistence){await client.query("ROLLBACK");throw persistence;}
        return {status:"FAILED",errorCode:code};
      }
      const snapshotId=randomUUID(),m=snapshot.metrics;
      await client.query("BEGIN");
      try {
        // Revalidate after I/O; no SQL transaction spans the provider call.
        const current=await client.query<TargetRow>(authoritySql+" AND p.id=$4 FOR SHARE OF p,connection,profile,workspace,production,story",
          [input.workspaceId,input.channelProfileId,input.captureDate,input.publicationId]);
        if(current.rowCount!==1)throw analyticsFailure();
        await client.query(`INSERT INTO analytics_snapshots(id,collection_id,workspace_id,channel_profile_id,publication_id,platform_connection_id,
          external_channel_id,external_video_id,schema_version,captured_at,"window",period_start,period_end,coverage,availability,
          views,watch_time_minutes,average_view_duration_seconds,average_view_percentage,likes,comments,subscribers_gained,raw_metrics)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23::jsonb)`,
          [snapshotId,id,a.workspaceId,a.channelProfileId,a.publicationId,a.platformConnectionId,a.externalChannelId,a.videoId,
            snapshot.schemaVersion,snapshot.capturedAt,snapshot.window,snapshot.periodStart,snapshot.periodEnd,snapshot.coverage,snapshot.availability,
            m.views,m.watchTimeMinutes,m.averageViewDurationSeconds,m.averageViewPercentage,m.likes,m.comments,m.subscribersGained,
            JSON.stringify({requestedPeriod:{startDate:snapshot.periodStart,endDate:snapshot.periodEnd},coverage:snapshot.coverage,
              unsupportedMetrics:["impressions","ctr","estimatedRevenueMinor"]})]);
        await this.finalizeProvider(client,providerId,"SUCCEEDED",null);
        await client.query("UPDATE youtube_analytics_collections SET status=$2,finished_at=now() WHERE id=$1",[id,snapshot.availability]);
        await client.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary)
          VALUES($1,$2,'SYSTEM','scheduler','YOUTUBE_ANALYTICS_CAPTURED','PUBLICATION',$3,$4::jsonb)`,
          [randomUUID(),a.workspaceId,a.publicationId,JSON.stringify({snapshotId,captureDate:input.captureDate,availability:snapshot.availability})]);
        await client.query("COMMIT");
      }catch(error){await client.query("ROLLBACK");throw error;}
      return {status:snapshot.availability,snapshotId};
    }finally{
      if(locked){try{await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[lock]);}catch{destroy=true;}}
      client.removeListener("error",lost);client.release(destroy||controller.signal.aborted);
    }
  }
  private async finalizeProvider(client:PoolClient,id:string,status:"SUCCEEDED"|"FAILED"|"UNKNOWN",code:string|null):Promise<void>{
    await client.query(`UPDATE provider_runs SET status=$2,finished_at=GREATEST(now(),started_at),
      input_units=CASE WHEN $2='SUCCEEDED' THEN 1 ELSE NULL END,
      output_units=CASE WHEN $2='SUCCEEDED' THEN 1 ELSE NULL END,
      latency_ms=GREATEST(0,EXTRACT(EPOCH FROM now()-started_at)*1000)::bigint,cost_estimate_minor=0,
      error_code=$3,error_classification=CASE WHEN $2='UNKNOWN' THEN 'UNKNOWN_RESULT'
        WHEN $2='FAILED' THEN CASE WHEN $3='YOUTUBE_ANALYTICS_RATE_LIMIT' THEN 'RATE_LIMIT'
          WHEN $3 IN ('YOUTUBE_OAUTH_REAUTH_REQUIRED','YOUTUBE_ANALYTICS_FORBIDDEN') THEN 'AUTH'
          WHEN $3='YOUTUBE_ANALYTICS_UNAVAILABLE' THEN 'TRANSIENT' ELSE 'PERMANENT' END ELSE NULL END WHERE id=$1 AND status='STARTED'`,[id,status,code]);
  }
}
