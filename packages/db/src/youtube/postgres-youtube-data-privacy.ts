import type {Pool} from "pg";
import {YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1,YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1,StepExecutionError,type YoutubeAuthorizedDataScope,type YoutubeAuthorizedDataAccess,type YoutubeDataErasureRequest,
 type YoutubeAuthorizedDataErasureStore,type YoutubeQuotaOperation,type YoutubeQuotaScope,type EncryptedYoutubeAccessTokenV1,type EncryptedYoutubeRefreshTokenV1} from "@mediapilot/application";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
function blocked(){return new StepExecutionError({code:"YOUTUBE_DATA_ACCESS_BLOCKED",classification:"PERMANENT",message:"YouTube authorized data access is blocked."});}
function scopeValues(scope:YoutubeAuthorizedDataScope){if([scope.workspaceId,scope.channelProfileId,scope.platformConnectionId].some(v=>!uuid.test(v)))throw blocked();
 return [scope.workspaceId,scope.channelProfileId,scope.platformConnectionId];}

/** Short shared dispatch lease, independent of whether quota accounting is enabled.
 * Withdrawal takes its exclusive counterpart before accepting the request. */
export class PostgresYoutubeAuthorizedDataAccess implements YoutubeAuthorizedDataAccess {
 public constructor(private readonly pool:Pool){}
 public async withAccess<T>(scope:YoutubeQuotaScope|undefined,operation:(signal:AbortSignal)=>Promise<T>):Promise<T>{
  if(scope?.channelPrivateTestId!==undefined)throw blocked();
  return this.withScopedAccess(scope,operation);
 }

 public async withPrivateTestAccess<T>(
  scope:YoutubeQuotaScope|undefined,operation:(signal:AbortSignal)=>Promise<T>,providerOperation?:YoutubeQuotaOperation,
 ):Promise<T>{
  if(scope?.channelPrivateTestId===undefined||!uuid.test(scope.channelPrivateTestId)||scope.analyticsPublicationId!==undefined)throw blocked();
  const status=providerOperation==="videos.list"?"UNKNOWN":
   providerOperation==="videos.insert"||providerOperation==="upload.chunk"?"RUNNING":null;
  if(status===null)throw blocked();
  return this.withScopedAccess(scope,operation,{testId:scope.channelPrivateTestId,status});
 }

 private async withScopedAccess<T>(
  scope:YoutubeQuotaScope|undefined,operation:(signal:AbortSignal)=>Promise<T>,
  privateTest?:Readonly<{testId:string;status:"RUNNING"|"UNKNOWN"}>,
 ):Promise<T>{
  if(!scope?.platformConnectionId)throw blocked();
  const input={...scope,platformConnectionId:scope.platformConnectionId};const values=scopeValues(input);
  if(scope.analyticsPublicationId!==undefined&&!uuid.test(scope.analyticsPublicationId))throw blocked();
  const client=await this.pool.connect(),controller=new AbortController();let locked=false,destroy=false;
  const lost=()=>controller.abort();client.on("error",lost);
  const key="youtube-authorized-data.v1:"+input.platformConnectionId;
  try{
   await client.query("SELECT pg_advisory_lock_shared(hashtextextended($1,0))",[key]);locked=true;
   const privateTestCondition=privateTest===undefined?"":`
    AND c.token_expires_at>clock_timestamp()
    AND c.external_channel_id=profile.provisioning_settings->>'expectedYoutubeChannelId'
    AND EXISTS(
      SELECT 1 FROM channel_private_test_receipts test
      JOIN workspace_memberships membership ON membership.workspace_id=test.workspace_id
        AND membership.user_id=test.authorized_by AND membership.role='OWNER'
      JOIN users actor ON actor.id=membership.user_id AND actor.status='ACTIVE'
      JOIN strategy_versions strategy ON strategy.id=test.strategy_version_id
        AND strategy.workspace_id=test.workspace_id AND strategy.channel_profile_id=test.channel_profile_id AND strategy.status='PUBLISHED'
      JOIN template_versions template ON template.id=test.template_version_id
        AND template.workspace_id=test.workspace_id AND template.channel_profile_id=test.channel_profile_id AND template.status='PUBLISHED'
      WHERE test.id=$5 AND test.status=$6 AND test.workspace_id=c.workspace_id
        AND test.channel_profile_id=c.channel_profile_id AND test.platform_connection_id=c.id
        AND test.profile_version=profile.version AND strategy.id=profile.current_strategy_version_id
        AND template.id=profile.current_template_version_id
        AND ($6='RUNNING' OR test.video_identity_hash IS NOT NULL))`;
   const profileStatus=privateTest===undefined?"ACTIVE":"ONBOARDING";
   const allowed=await client.query(`SELECT 1 FROM platform_connections c
    JOIN workspaces w ON w.id=c.workspace_id AND w.status='ACTIVE'
    JOIN channel_profiles profile ON profile.id=c.channel_profile_id AND profile.workspace_id=c.workspace_id AND profile.status='${profileStatus}'
    WHERE c.workspace_id=$1 AND c.channel_profile_id=$2 AND c.id=$3
    AND c.status='ACTIVE' AND c.google_data_erased_at IS NULL
    AND NOT youtube_data_erasure_due($1,$2,c.id)
    AND NOT EXISTS(SELECT 1 FROM youtube_data_erasure_requests r WHERE r.platform_connection_id=c.id)
    AND ($4::uuid IS NULL OR EXISTS(SELECT 1 FROM publications p WHERE p.id=$4 AND p.workspace_id=c.workspace_id
      AND p.channel_profile_id=c.channel_profile_id AND p.platform_connection_id=c.id AND youtube_analytics_is_authorized(p.id)))
    ${privateTestCondition}`,
    [...values,scope.analyticsPublicationId??null,...(privateTest===undefined?[]:[privateTest.testId,privateTest.status])]);
   if(allowed.rowCount!==1)throw blocked();
   controller.signal.throwIfAborted();
   const result=await operation(controller.signal);controller.signal.throwIfAborted();return result;
  }finally{if(locked){try{await client.query("SELECT pg_advisory_unlock_shared(hashtextextended($1,0))",[key]);}catch{destroy=true;}}client.removeListener("error",lost);client.release(destroy||controller.signal.aborted);}
 }
}

export class PostgresYoutubeDataPrivacyRepository implements YoutubeAuthorizedDataErasureStore {
 public constructor(private readonly pool:Pool){}
 public async request(input:YoutubeDataErasureRequest){
  const values=scopeValues(input);
  if(!uuid.test(input.actorId)||!Number.isFinite(input.effectiveAt.getTime()))throw blocked();
  await this.pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,$5,$6)",[...values,input.actorId,input.reason,input.effectiveAt]);
  const r=await this.pool.query<{id:string;local_erased_at:Date|null;revocation_status:"PENDING"|"CONFIRMED"|"UNKNOWN"|"NOT_REQUIRED"}>(
   "SELECT id,local_erased_at,revocation_status FROM youtube_data_erasure_requests WHERE workspace_id=$1 AND channel_profile_id=$2 AND platform_connection_id=$3",values);
  if(r.rowCount!==1)throw blocked();const row=r.rows[0]!;
  return {requestId:row.id,localErased:row.local_erased_at!==null,revocation:row.revocation_status};
 }
 public async erase(input:YoutubeAuthorizedDataScope){await this.pool.query("SELECT erase_youtube_authorized_data($1,$2,$3)",scopeValues(input));}
 public async recordRevocation(input:YoutubeAuthorizedDataScope,status:"CONFIRMED"|"UNKNOWN"){
  const values=scopeValues(input);if(status!=="CONFIRMED"&&status!=="UNKNOWN")throw blocked();
  await this.pool.query(`WITH changed AS (
    UPDATE youtube_data_erasure_requests SET revocation_status=$4 WHERE workspace_id=$1 AND channel_profile_id=$2 AND platform_connection_id=$3
     AND revocation_status IN ('PENDING','UNKNOWN') AND revocation_status IS DISTINCT FROM $4 RETURNING *
   ) INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary)
    SELECT gen_random_uuid(),workspace_id,'SYSTEM','youtube-data-erasure','YOUTUBE_REVOCATION_RECORDED','PLATFORM_CONNECTION',platform_connection_id::text,
     jsonb_build_object('requestId',id,'status',revocation_status) FROM changed`,[...values,status]);
  const r=await this.pool.query<{revocation_status:"CONFIRMED"|"UNKNOWN"}>(`SELECT revocation_status FROM youtube_data_erasure_requests
   WHERE workspace_id=$1 AND channel_profile_id=$2 AND platform_connection_id=$3 AND revocation_status IN ('CONFIRMED','UNKNOWN')`,values);
  if(r.rowCount!==1)throw blocked();return r.rows[0]!.revocation_status;
 }
 /** Only the explicit revocation adapter can use this credential after withdrawal;
  * business token readers are fenced. Nothing is returned after local erasure. */
 public async revocationToken(input:YoutubeAuthorizedDataScope):Promise<
  {kind:"REFRESH";encrypted:EncryptedYoutubeRefreshTokenV1}|{kind:"ACCESS";encrypted:EncryptedYoutubeAccessTokenV1}|null>{
  const r=await this.pool.query(`SELECT c.* FROM platform_connections c JOIN youtube_data_erasure_requests r ON r.platform_connection_id=c.id
   WHERE c.workspace_id=$1 AND c.channel_profile_id=$2 AND c.id=$3 AND r.reason='USER_WITHDRAWAL' AND r.local_erased_at IS NULL
    AND r.revocation_status IN ('PENDING','UNKNOWN') AND c.status='REVOKED' AND c.google_data_erased_at IS NULL`,scopeValues(input));
  const row=r.rows[0];if(!row)return null;
  const refresh=row.refresh_token_ciphertext!==null,stem=refresh?"refresh_token":"access_token";
  if(!row[stem+"_ciphertext"]||!row[stem+"_key_version"]||!row[stem+"_iv"]||!row[stem+"_auth_tag"])return null;
  const encrypted={schemaVersion:refresh?YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1:YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1,
   keyVersion:row[stem+"_key_version"] as string,ciphertext:(row[stem+"_ciphertext"] as Buffer).toString("base64url"),
   iv:(row[stem+"_iv"] as Buffer).toString("base64url"),authTag:(row[stem+"_auth_tag"] as Buffer).toString("base64url")};
  return refresh?{kind:"REFRESH",encrypted:encrypted as EncryptedYoutubeRefreshTokenV1}:{kind:"ACCESS",encrypted:encrypted as EncryptedYoutubeAccessTokenV1};
 }
 public async authorizeAnalytics(input:YoutubeAuthorizedDataScope&{publicationId:string;actorId:string;purpose:string;policyReference:string}){
  await this.pool.query("SELECT authorize_youtube_analytics($1,$2,$3,$4,$5,$6,$7)",[...scopeValues(input),input.publicationId,input.actorId,input.purpose,input.policyReference]);
 }
 public async listSnapshots(input:{workspaceId:string;channelProfileId:string}){
  return (await this.pool.query("SELECT * FROM youtube_retained_analytics WHERE workspace_id=$1 AND channel_profile_id=$2 ORDER BY captured_at,id",[input.workspaceId,input.channelProfileId])).rows;
 }
 public async expireSnapshots(scope:{workspaceId:string;channelProfileId:string}){
  await this.pool.query("SELECT expire_youtube_analytics($1,$2)",[scope.workspaceId,scope.channelProfileId]);
 }
 public async verificationTargets(scope:{workspaceId:string;channelProfileId:string},limit:number){
  if(!Number.isSafeInteger(limit)||limit<1||limit>1000)throw blocked();
  const r=await this.pool.query<{workspaceId:string;channelProfileId:string;platformConnectionId:string;publicationId:string;videoId:string;externalChannelId:string}>(`SELECT p.workspace_id AS "workspaceId",p.channel_profile_id AS "channelProfileId",
   p.platform_connection_id AS "platformConnectionId",p.id AS "publicationId",p.external_video_id AS "videoId",p.external_channel_id AS "externalChannelId"
   FROM youtube_analytics_authorizations a JOIN publications p ON p.id=a.publication_id
   JOIN platform_connections connection ON connection.id=p.platform_connection_id
   WHERE p.workspace_id=$1 AND p.channel_profile_id=$2 AND p.google_data_erased_at IS NULL AND connection.status='ACTIVE'
    AND a.invalid_at IS NULL AND p.external_video_id IS NOT NULL
    AND NOT youtube_data_erasure_due(p.workspace_id,p.channel_profile_id,p.platform_connection_id)
    AND COALESCE(a.checked_at,a.consented_at,p.created_at)+interval '720 hours'>clock_timestamp()
    AND (a.checked_at IS NULL OR a.checked_at+interval '696 hours'<=clock_timestamp())
    AND NOT EXISTS(SELECT 1 FROM youtube_data_erasure_requests r WHERE r.platform_connection_id=p.platform_connection_id)
   ORDER BY a.checked_at NULLS FIRST,p.id LIMIT $3`,[scope.workspaceId,scope.channelProfileId,limit]);
  return r.rows;
 }
 public async recordVerification(input:YoutubeAuthorizedDataScope&{publicationId:string;videoId:string;externalChannelId:string},valid:boolean){
  const values=scopeValues(input),client=await this.pool.connect();
  const key="youtube-authorized-data.v1:"+input.platformConnectionId;let locked=false,destroy=false;
  try{
   // Same dispatch barrier as withdrawal; no SQL transaction spans provider I/O.
   await client.query("SELECT pg_advisory_lock(hashtextextended($1,0))",[key]);locked=true;
   const r=await client.query(`UPDATE youtube_analytics_authorizations a
   SET checked_at=CASE WHEN $7 THEN clock_timestamp() ELSE a.checked_at END,
    invalid_at=CASE WHEN $7 THEN NULL ELSE clock_timestamp() END
   FROM publications p,platform_connections connection
   WHERE a.publication_id=p.id AND p.platform_connection_id=connection.id
    AND p.workspace_id=$1 AND p.channel_profile_id=$2 AND connection.id=$3 AND p.id=$4
    AND p.external_video_id=$5 AND p.external_channel_id=$6 AND a.invalid_at IS NULL
    AND (NOT $7 OR (COALESCE(a.checked_at,a.consented_at,p.created_at)+interval '720 hours'>clock_timestamp()
     AND NOT youtube_data_erasure_due(p.workspace_id,p.channel_profile_id,p.platform_connection_id)))
    AND p.google_data_erased_at IS NULL AND connection.status='ACTIVE'
    AND NOT EXISTS(SELECT 1 FROM youtube_data_erasure_requests request WHERE request.platform_connection_id=connection.id)`,
   [...values,input.publicationId,input.videoId,input.externalChannelId,valid]);
   if(r.rowCount!==1)throw blocked();
  }finally{
   if(locked){try{await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[key]);}catch{destroy=true;}}
   client.release(destroy);
  }
 }
 public async eraseDueConnections(scope:{workspaceId:string;channelProfileId:string},limit:number){
  if(!Number.isSafeInteger(limit)||limit<1||limit>1000)throw blocked();
  const r=await this.pool.query<{id:string}>(`SELECT c.id FROM platform_connections c
   WHERE c.workspace_id=$1 AND c.channel_profile_id=$2 AND c.google_data_erased_at IS NULL
    AND youtube_data_erasure_due($1,$2,c.id) AND NOT EXISTS(SELECT 1 FROM youtube_data_erasure_requests pending WHERE pending.platform_connection_id=c.id
       AND pending.revocation_status='PENDING' AND pending.deadline_at>clock_timestamp()
       AND NOT youtube_data_erasure_due($1,$2,c.id,clock_timestamp(),false))
    ORDER BY c.id LIMIT $3`,[scope.workspaceId,scope.channelProfileId,limit]);
  for(const row of r.rows){
   await this.pool.query("SELECT request_youtube_data_erasure($1,$2,$3,NULL,'POLICY_EXPIRY',clock_timestamp())",[scope.workspaceId,scope.channelProfileId,row.id]);
   await this.erase({...scope,platformConnectionId:row.id});
  }
 }
}
