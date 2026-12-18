import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
 assertYoutubeQuotaScope, assertYoutubeQuotaDay, youtubeQuotaBudget, youtubeQuotaCharge, youtubeQuotaFailure,
 readYoutubeQuotaConfiguration, YoutubeQuotaMeter, YOUTUBE_QUOTA_BUCKETS,
 type YoutubeQuotaReservation, type YoutubeQuotaCompletion, type YoutubeQuotaStore,
 type YoutubeQuotaScope, type YoutubeQuotaConfiguration, type YoutubeQuotaBucket,
} from "@mediapilot/application";

export interface YoutubeQuotaAlert {
 readonly projectId:string;readonly quotaDay:string;readonly bucket:YoutubeQuotaBucket;
 readonly threshold:number;readonly budget:number;readonly estimatedUnits:number;
 readonly usageBasis:"LOCAL_ESTIMATE";
}
function alertId(key:string):string {
 const hash=createHash("sha256").update("youtube-quota-alert.v1:"+key).digest("hex");
 return hash.slice(0,8)+"-"+hash.slice(8,12)+"-4"+hash.slice(13,16)+"-a"+hash.slice(17,20)+"-"+hash.slice(20,32);
}
function count(value:unknown):number {
 const n=Number(value);if(!Number.isSafeInteger(n)||n<0)throw youtubeQuotaFailure();return n;
}
async function assertScope(client:PoolClient,scope:YoutubeQuotaScope):Promise<void> {
 assertYoutubeQuotaScope(scope);
 const found=await client.query("SELECT id FROM channel_profiles WHERE id=$2 AND workspace_id=$1",[scope.workspaceId,scope.channelProfileId]);
 if(found.rowCount!==1)throw youtubeQuotaFailure("YOUTUBE_QUOTA_SCOPE_INVALID");
}
export class PostgresYoutubeQuotaStore implements YoutubeQuotaStore {
 public constructor(private readonly pool:Pool,private readonly onAlert:(event:YoutubeQuotaAlert)=>void=()=>undefined){}
 public async reserve(input:YoutubeQuotaReservation):Promise<"RESERVED"|"EXISTING"> {
  assertYoutubeQuotaScope(input);assertYoutubeQuotaDay(input.quotaDay);
  const charge=youtubeQuotaCharge(input.operation);
  if(charge.bucket!==input.bucket||charge.units!==input.units||charge.unit!==input.unit||charge.basis!==input.basis)throw youtubeQuotaFailure();
  const client=await this.pool.connect();const alerts:YoutubeQuotaAlert[]=[];
  try{
   await client.query("BEGIN");await client.query("SET LOCAL statement_timeout = '10s'");await assertScope(client,input);
   const lock=JSON.stringify(["youtube-quota.v1",input.projectId??[input.workspaceId,input.channelProfileId],input.bucket,input.quotaDay]);
   await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[lock]);
   const existing=await client.query(`SELECT *,quota_day::text AS day FROM youtube_quota_requests WHERE request_id=$1`,[input.requestId]);
   const previous=existing.rows[0];
   if(previous){
    if(previous.workspace_id!==input.workspaceId||previous.channel_profile_id!==input.channelProfileId
     ||previous.project_id!==input.projectId||previous.operation!==input.operation||previous.bucket!==input.bucket
     ||Number(previous.units)!==input.units||previous.unit!==input.unit||previous.basis!==input.basis
     ||previous.policy_version!==input.policyVersion||previous.day!==input.quotaDay
     ||previous.started_at.getTime()!==input.startedAt.getTime()
     ||(previous.configured_budget===null?null:Number(previous.configured_budget))!==input.budget
     ||previous.budget_source!==input.budgetSource||JSON.stringify(previous.thresholds)!==JSON.stringify(input.thresholds))
     throw youtubeQuotaFailure("YOUTUBE_QUOTA_REQUEST_CONFLICT");
    await client.query("COMMIT");return "EXISTING";
   }
   await client.query(`INSERT INTO youtube_quota_requests(request_id,workspace_id,channel_profile_id,project_id,operation,bucket,units,
    unit,basis,policy_version,quota_day,started_at,configured_budget,budget_source,thresholds)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12,$13,$14,$15::smallint[])`,
    [input.requestId,input.workspaceId,input.channelProfileId,input.projectId,input.operation,input.bucket,input.units,
     input.unit,input.basis,input.policyVersion,input.quotaDay,input.startedAt,input.budget,input.budgetSource,input.thresholds]);
   if(input.projectId!==null&&input.budget!==null){
    const total=await client.query("SELECT COALESCE(sum(units),0) AS units FROM youtube_quota_requests WHERE project_id=$1 AND bucket=$2 AND quota_day=$3::date",
     [input.projectId,input.bucket,input.quotaDay]);
    const units=count(total.rows[0]!.units);
    for(const threshold of youtubeQuotaBudget(units,input.budget,input.thresholds).reachedThresholds){
     const event:YoutubeQuotaAlert={projectId:input.projectId,quotaDay:input.quotaDay,bucket:input.bucket,
      threshold,budget:input.budget,estimatedUnits:units,usageBasis:"LOCAL_ESTIMATE"};
     const key=JSON.stringify([input.projectId,input.bucket,input.quotaDay,threshold]);
     const created=await client.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary)
      VALUES($1,$2,'SYSTEM','youtube-quota','YOUTUBE_QUOTA_THRESHOLD_REACHED','YOUTUBE_QUOTA_BUCKET',$3,$4::jsonb)
      ON CONFLICT(id) DO NOTHING RETURNING id`,[alertId(key),input.workspaceId,key,JSON.stringify(event)]);
     if(created.rowCount===1)alerts.push(event);
    }
   }
   await client.query("COMMIT");
   for(const alert of alerts){try{this.onAlert(alert);}catch{/* Durable audit is authoritative even if a log sink fails. */}}
   return "RESERVED";
  }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}finally{client.release();}
 }
 public async finish(input:YoutubeQuotaCompletion):Promise<void> {
  assertYoutubeQuotaScope(input);const client=await this.pool.connect();
  try{
   await client.query("BEGIN");await client.query("SET LOCAL statement_timeout = '10s'");
   const result=await client.query("SELECT outcome,http_status FROM youtube_quota_requests WHERE request_id=$1 AND workspace_id=$2 AND channel_profile_id=$3 FOR UPDATE",
    [input.requestId,input.workspaceId,input.channelProfileId]);
   const previous=result.rows[0];if(!previous)throw youtubeQuotaFailure("YOUTUBE_QUOTA_SCOPE_INVALID");
   if(previous.outcome==="RESERVED")await client.query(`UPDATE youtube_quota_requests SET outcome=$2,http_status=$3,
    finished_at=GREATEST(started_at,$4::timestamptz) WHERE request_id=$1`,[input.requestId,input.outcome,input.httpStatus,input.finishedAt]);
   else if(previous.outcome!==input.outcome||previous.http_status!==input.httpStatus)throw youtubeQuotaFailure("YOUTUBE_QUOTA_RESULT_CONFLICT");
   await client.query("COMMIT");
  }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}finally{client.release();}
 }
 public async report(input:Readonly<{scope:YoutubeQuotaScope;configuration:YoutubeQuotaConfiguration;quotaDay:string}>) {
  assertYoutubeQuotaScope(input.scope);assertYoutubeQuotaDay(input.quotaDay);
  const client=await this.pool.connect(),configuration=input.configuration;
  try{
   await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");await client.query("SET LOCAL statement_timeout = '10s'");await assertScope(client,input.scope);
   const rows=await client.query(`SELECT bucket,sum(units) AS project_units,count(*) AS project_requests,
    COALESCE(sum(units) FILTER(WHERE workspace_id=$3::uuid AND channel_profile_id=$4::uuid),0) AS scope_units,
    count(*) FILTER(WHERE workspace_id=$3::uuid AND channel_profile_id=$4::uuid) AS scope_requests,
    count(*) FILTER(WHERE outcome='RESERVED') AS reserved_requests,
    count(*) FILTER(WHERE outcome='UNKNOWN') AS unknown_requests,
    count(*) FILTER(WHERE http_status>=400) AS http_errors,
    count(*) FILTER(WHERE http_status=429) AS limited_responses
    FROM youtube_quota_requests WHERE quota_day=$1::date AND
     (project_id=$2::text OR ($2::text IS NULL AND project_id IS NULL AND workspace_id=$3::uuid AND channel_profile_id=$4::uuid))
    GROUP BY bucket`,[input.quotaDay,configuration.projectId,input.scope.workspaceId,input.scope.channelProfileId]);
   const methodRows=await client.query(`SELECT operation,sum(units) AS project_units,count(*) AS project_requests,
    COALESCE(sum(units) FILTER(WHERE workspace_id=$3::uuid AND channel_profile_id=$4::uuid),0) AS scope_units,
    count(*) FILTER(WHERE workspace_id=$3::uuid AND channel_profile_id=$4::uuid) AS scope_requests,
    count(*) FILTER(WHERE outcome='RESERVED') AS reserved_requests,
    count(*) FILTER(WHERE outcome='UNKNOWN') AS unknown_requests,
    count(*) FILTER(WHERE http_status>=400) AS http_errors,
    count(*) FILTER(WHERE http_status=429) AS limited_responses
    FROM youtube_quota_requests WHERE quota_day=$1::date AND
     (project_id=$2::text OR ($2::text IS NULL AND project_id IS NULL AND workspace_id=$3::uuid AND channel_profile_id=$4::uuid))
    GROUP BY operation ORDER BY operation`,[input.quotaDay,configuration.projectId,input.scope.workspaceId,input.scope.channelProfileId]);
   const operations=methodRows.rows.map(row=>{
    const operation=String(row.operation),charge=youtubeQuotaCharge(operation);
    return {operation,bucket:charge.bucket,costPerRequest:charge.units,unit:charge.unit,basis:charge.basis,
     localProjectUnits:configuration.projectId===null?null:count(row.project_units),localScopeUnits:count(row.scope_units),
     observedProjectRequests:configuration.projectId===null?null:count(row.project_requests),
     observedScopeRequests:count(row.scope_requests),reservedRequests:count(row.reserved_requests),
     unknownRequests:count(row.unknown_requests),httpErrorResponses:count(row.http_errors),
     rateLimitedResponses:count(row.limited_responses)};
   });
   const drift=await client.query(`SELECT count(*) AS count FROM youtube_quota_requests WHERE quota_day=$1::date
    AND workspace_id=$2 AND channel_profile_id=$3 AND project_id IS DISTINCT FROM $4::text`,
    [input.quotaDay,input.scope.workspaceId,input.scope.channelProfileId,configuration.projectId]);
   const events=configuration.projectId===null?[]:(await client.query(`SELECT after_summary FROM audit_logs
    WHERE action='YOUTUBE_QUOTA_THRESHOLD_REACHED' AND after_summary->>'projectId'=$1
    AND after_summary->>'quotaDay'=$2 ORDER BY created_at,id`,[configuration.projectId,input.quotaDay])).rows;
   const buckets=YOUTUBE_QUOTA_BUCKETS.map(bucket=>{
    const row=rows.rows.find(r=>r.bucket===bucket);const units=count(row?.project_units??0);
    return {bucket,unit:bucket==="DATA_API"?"QUOTA_UNIT":"REQUEST",
     googleQuotaAttribution:bucket==="UPLOAD_TRANSPORT"?"UNKNOWN":"DOCUMENTED_ESTIMATE",
     budgetSource:configuration.budgetSources[bucket],
     localProjectUnits:configuration.projectId===null?null:units,localScopeUnits:count(row?.scope_units??0),
     observedProjectRequests:configuration.projectId===null?null:count(row?.project_requests??0),
     observedScopeRequests:count(row?.scope_requests??0),reservedRequests:count(row?.reserved_requests??0),
     unknownRequests:count(row?.unknown_requests??0),httpErrorResponses:count(row?.http_errors??0),
     rateLimitedResponses:count(row?.limited_responses??0),
     budget:youtubeQuotaBudget(units,configuration.budgets[bucket],configuration.thresholds)};
   });
   const alerts=events.map(row=>{
    const event=row.after_summary as YoutubeQuotaAlert;
    return {projectId:event.projectId,quotaDay:event.quotaDay,bucket:event.bucket,threshold:event.threshold,
     budget:event.budget,estimatedUnits:event.estimatedUnits,usageBasis:"LOCAL_ESTIMATE" as const};
   });
   await client.query("COMMIT");
   return {schemaVersion:"youtube-quota-report.v1",scope:input.scope,quotaDay:input.quotaDay,projectId:configuration.projectId,
    projectAssociation:configuration.projectId===null?"UNKNOWN" as const:"OPERATOR_DECLARED_UNVERIFIED" as const,
    usageBasis:"LOCAL_ESTIMATE" as const,googleCloudUsage:null,coverage:"INSTRUMENTED_REQUESTS_ONLY",
    otherClientsNotObserved:true,httpEvidenceOnly:true,otherProjectRequestsInScope:count(drift.rows[0]!.count),buckets,operations,alerts};
  }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}finally{client.release();}
 }
}
export function createConfiguredYoutubeQuotaMeter(pool:Pool,environment:Readonly<Record<string,string|undefined>>=process.env):YoutubeQuotaMeter|undefined {
 const configuration=readYoutubeQuotaConfiguration(environment);
 return configuration===null?undefined:new YoutubeQuotaMeter(new PostgresYoutubeQuotaStore(pool,event=>{
  console.warn(JSON.stringify({level:"warn",event:"youtube.quota.threshold",...event}));
 }),configuration);
}
