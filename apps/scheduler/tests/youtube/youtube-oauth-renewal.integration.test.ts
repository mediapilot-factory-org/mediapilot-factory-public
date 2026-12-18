import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import test from "node:test";
import {YoutubeAccessTokenCipher,YoutubeRefreshTokenCipher,YOUTUBE_DATA_SCOPES,YOUTUBE_COMBINED_SCOPES,
 legalTextHash,parseApprovedGoogleLegalNotice, type ApiActorRepository} from "@mediapilot/application";
import {createDatabasePool,PILOT_FIXTURES,PostgresYoutubeConnectionRepository,
 PostgresYoutubeAccessTokenEnvelopeReader,PostgresGoogleLegalGate} from "@mediapilot/db";
import {runMigrations} from "../../../../packages/db/src/migrations/migration-runner.js";
import {seedPilotProfile} from "../../../../packages/db/src/seed/seed-pilot-profile.js";
import {buildApp} from "../../../core-api/src/app.js";
import {YoutubeConnectionRenewal,YoutubeConnectionCompletion} from "../../../core-api/src/modules/youtube/youtube-connection.js";
import {GoogleYoutubeOAuthCodeExchanger,YoutubeOAuthStateCodec} from "../../../core-api/src/modules/youtube/youtube-oauth.js";
import {GoogleYoutubeChannelVerifier} from "../../../core-api/src/modules/youtube/youtube-channel-verifier.js";
import {YOUTUBE_OAUTH_REDIRECT_URI_V1,requestedYoutubeOAuthScopes,type YoutubeOAuthConfig} from "../../../core-api/src/youtube-oauth-config.js";

import {waitForPostgresFixtureDisconnect} from "../postgres-fixture-cleanup.js";

const enabled=process.env.MEDIAPILOT_DB_TESTS==="1";
const now=new Date("2099-01-01T00:00:00Z"),verifiedAt=new Date("2098-12-31T22:00:00Z");
const channelId="UCyeALrKVuzlN_O-sPZV6HjQ";
const keyRing={activeKeyVersion:"test",keys:{test:Buffer.alloc(32,83).toString("base64url")}};
const access=new YoutubeAccessTokenCipher(keyRing),refresh=new YoutubeRefreshTokenCipher(keyRing);
const bearer="synthetic-owner-credential-0000000000000000000000000000";
const config:YoutubeOAuthConfig={clientId:"synthetic-client.apps.googleusercontent.com",clientSecret:"synthetic-client-secret",
 redirectUri:YOUTUBE_OAUTH_REDIRECT_URI_V1};
const tokenBody=()=>({access_token:"synthetic-renewed-access",token_type:"Bearer",expires_in:3600});
const channelBody=()=>({items:[{id:channelId}]});

test("P2 real repository and OWNER API qualify deferred refresh and known-scope inheritance",
 {skip:!enabled,timeout:90_000},async t=>{
 const configured=process.env.DATABASE_URL;
 assert.ok(configured);assert.notEqual(process.env.NODE_ENV,"production");
 const source=new URL(configured);assert.match(source.pathname,/test/iu);
 const databaseName="oauth_p2_"+randomUUID().replaceAll("-","")+"_test";
 assert.match(databaseName,/^oauth_p2_[0-9a-f]{32}_test$/u);
 const adminUrl=new URL(source);adminUrl.pathname="/postgres";
 const testUrl=new URL(source);testUrl.pathname="/"+databaseName;
 const admin=createDatabasePool({connectionString:adminUrl.toString(),maxConnections:1});
 let created=false;let pool:ReturnType<typeof createDatabasePool>|undefined;
 try{
  await admin.query('CREATE DATABASE "'+databaseName+'"');created=true;
  await runMigrations({connectionString:testUrl.toString(),direction:"up"});
  await seedPilotProfile({connectionString:testUrl.toString()});
  pool=createDatabasePool({connectionString:testUrl.toString(),maxConnections:4});
  const database=pool,repository=new PostgresYoutubeConnectionRepository(database);
  const reader=new PostgresYoutubeAccessTokenEnvelopeReader(database);
  const workspaceId=PILOT_FIXTURES.workspace.id,channelProfileId=PILOT_FIXTURES.channelProfile.id;
  const actors:ApiActorRepository={
   async authenticateTokenHash(){return {credentialId:"95000000-0000-4000-8000-000000000009",userId:PILOT_FIXTURES.owner.id};},
   async findWorkspaceRole(input){return input.workspaceId===workspaceId?"OWNER":null;},
   async findChannelRole(input){return input.workspaceId===workspaceId&&input.channelProfileId===channelProfileId?"OWNER":null;}
  };
  const notice=parseApprovedGoogleLegalNotice({privacyVersion:"integration-v1",privacyText:"Synthetic privacy notice",
   privacyHash:legalTextHash("Synthetic privacy notice"),termsVersion:"integration-v1",termsText:"Synthetic terms",
   termsHash:legalTextHash("Synthetic terms"),ownerApprovalReference:"synthetic-owner-approval"});
  const legal=new PostgresGoogleLegalGate(database,notice);
  const legalScope=(oauthConfig:YoutubeOAuthConfig)=>({workspaceId,channelProfileId,actorId:PILOT_FIXTURES.owner.id,
   scopes:requestedYoutubeOAuthScopes(oauthConfig)});
  const acceptance={accepted:true as const,privacyVersion:notice.privacyVersion,termsVersion:notice.termsVersion};
  async function setup(scopes:readonly string[]=YOUTUBE_DATA_SCOPES){
   await database.query("DELETE FROM audit_logs WHERE resource_type='CHANNEL_PROFILE' AND action LIKE 'GOOGLE_LEGAL_%'");
   await database.query("DELETE FROM audit_logs WHERE resource_type='PLATFORM_CONNECTION'");
   await database.query("DELETE FROM channel_capabilities");
   await database.query("DELETE FROM platform_connections");
   const saved=await repository.createVerified({workspaceId,channelProfileId,actorId:PILOT_FIXTURES.owner.id,
    externalChannelId:channelId,scopes,encryptedAccessToken:access.encrypt("synthetic-old-access"),
    encryptedRefreshToken:refresh.encrypt("synthetic-existing-refresh"),verifiedAt,
    tokenExpiresAt:new Date("2098-12-31T23:00:00Z")});
   const input={workspaceId,channelProfileId,platformConnectionId:saved.connectionId};
   const before=(await database.query("SELECT * FROM platform_connections WHERE id=$1",[saved.connectionId])).rows[0]!;
   const old=await reader.findActive({...input,occurredAt:verifiedAt});assert.ok(old);
   return {saved,input,before,old};
  }
  async function appFor(fetchToken:typeof fetch,fetchChannel:typeof fetch,enableAnalytics=false){
   await legal.accept(legalScope({...config,enableAnalytics}),acceptance);
   return buildApp({logger:false,apiActorRepository:actors,youtubeOAuth:{legal,config:{...config,enableAnalytics},completion:{async complete(){throw Error("consent must not run");}},
    renewal:new YoutubeConnectionRenewal({repository,accessTokenCipher:access,refreshTokenCipher:refresh,now:()=>now,
     exchanger:new GoogleYoutubeOAuthCodeExchanger({...config,enableAnalytics},fetchToken,()=>now),
     verifier:new GoogleYoutubeChannelVerifier(fetchChannel)})}});
  }
  async function identity(input:{platformConnectionId:string},before:Record<string,unknown>){
   const after=(await database.query("SELECT * FROM platform_connections WHERE id=$1",[input.platformConnectionId])).rows[0]!;
   for(const field of ["id","workspace_id","channel_profile_id","external_channel_id","scopes"])assert.deepEqual(after[field],before[field]);
   assert.equal((await database.query("SELECT count(*)::int AS n FROM platform_connections")).rows[0]!.n,1);
   return after;
  }
  async function safeAudits(id:string){
   const audit=(await database.query("SELECT action,before_summary,after_summary FROM audit_logs WHERE resource_id=$1",[id])).rows;
   assert.doesNotMatch(JSON.stringify(audit),/synthetic-|ciphertext|auth_tag|sensitive/);return audit;
  }
  for(const mode of ["network","timeout","5xx","body400"] as const)await t.test(mode+" permits a fresh explicit OWNER attempt",async()=>{
   const {input,before,old}=await setup();let tokenCalls=0,channelCalls=0;
   const app=await appFor(async(_url,init)=>{
    assert.equal(new URLSearchParams(String(init?.body)).get("refresh_token"),"synthetic-existing-refresh");
    if(++tokenCalls===1){
     if(mode==="5xx")return new Response("synthetic-sensitive-provider",{status:503});
     if(mode==="body400")return new Response(new ReadableStream({start(controller){
      controller.error(new TypeError("synthetic-interrupted-error-body"));
     }}),{status:400});
     if(mode==="timeout")throw new DOMException("synthetic-sensitive-timeout","TimeoutError");
     throw new TypeError("synthetic-sensitive-network");
    }
    return Response.json(tokenBody());
   },async()=>{channelCalls++;return Response.json(channelBody());},true);
   try{
    const first=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",headers:{authorization:"Bearer "+bearer},payload:input});
    assert.equal(first.statusCode,503);
    assert.equal(first.json().oauthState,mode==="5xx"?"RETRY_LATER":"REFRESH_UNCERTAIN");
    assert.doesNotMatch(first.body,/synthetic|sensitive/);
    assert.equal(await reader.findActive({...input,occurredAt:now}),null);
    const failed=await identity(input,before);assert.equal(failed.status,"EXPIRED");
    assert.deepEqual(failed.access_token_ciphertext,before.access_token_ciphertext);
    assert.deepEqual(failed.refresh_token_ciphertext,before.refresh_token_ciphertext);
    const deferred=await safeAudits(input.platformConnectionId);
    assert.ok(deferred.some(a=>a.action==="YOUTUBE_ACCESS_TOKEN_RENEWAL_DEFERRED"));
    for(const foreign of [{...input,workspaceId:randomUUID()},{...input,channelProfileId:randomUUID()}]){
     const denied=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",
      headers:{authorization:"Bearer "+bearer},payload:foreign});
     assert.equal(denied.statusCode,403);
    }
    assert.equal(tokenCalls,1);assert.equal(channelCalls,0);
    const results=await Promise.all([1,2].map(()=>app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",
     headers:{authorization:"Bearer "+bearer},payload:input})));
    assert.ok(results.every(r=>r.statusCode===200&&r.json().oauthState==="READY"));
    assert.equal(results.filter(r=>r.json().refreshed===true).length,1);
    assert.equal(tokenCalls,2);assert.equal(channelCalls,1);
    await reader.markReauthRequired({...input,encryptedAccessToken:old.encryptedAccessToken,occurredAt:now});
    assert.equal((await identity(input,before)).status,"ACTIVE");
    assert.ok(await reader.findActive({...input,occurredAt:now}));await safeAudits(input.platformConnectionId);
   }finally{await app.close();}
  });
  for(const mode of ["network","timeout","5xx","quota403"] as const)await t.test("Channel ID "+mode+" retains a received refresh rotation while blocking business",async()=>{
   const {input,before}=await setup();let tokenCalls=0,channelCalls=0;
   const app=await appFor(async(_url,init)=>{
    tokenCalls++;assert.equal(new URLSearchParams(String(init?.body)).get("refresh_token"),
     tokenCalls===1?"synthetic-existing-refresh":"synthetic-rotated-refresh");
    return Response.json({...tokenBody(),...(tokenCalls===1?{refresh_token:"synthetic-rotated-refresh"}:{})});
   },async()=>{
    if(++channelCalls===1){
     if(mode==="network")throw new TypeError("synthetic-sensitive-channel");
     if(mode==="timeout")throw new DOMException("synthetic-sensitive-channel","TimeoutError");
     return new Response("synthetic-sensitive-channel",{status:mode==="quota403"?403:503});
    }
    return Response.json(channelBody());
   });
   try{
    const first=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",headers:{authorization:"Bearer "+bearer},payload:input});
    assert.equal(first.statusCode,503);assert.equal(first.json().oauthState,"RETRY_LATER");
    assert.equal(await reader.findActive({...input,occurredAt:now}),null);
    const held=await identity(input,before);assert.equal(held.status,"EXPIRED");
    assert.deepEqual(held.access_token_ciphertext,before.access_token_ciphertext);
    assert.equal(refresh.decrypt({schemaVersion:"youtube-refresh-token-envelope.v1",keyVersion:held.refresh_token_key_version,
     ciphertext:held.refresh_token_ciphertext.toString("base64url"),iv:held.refresh_token_iv.toString("base64url"),
     authTag:held.refresh_token_auth_tag.toString("base64url")}),"synthetic-rotated-refresh");
    const second=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",headers:{authorization:"Bearer "+bearer},payload:input});
    assert.equal(second.statusCode,200);assert.equal(second.json().oauthState,"READY");
    assert.equal(tokenCalls,2);assert.equal(channelCalls,2);assert.equal((await identity(input,before)).status,"ACTIVE");
    await safeAudits(input.platformConnectionId);
   }finally{await app.close();}
  });
  for(const scopes of [YOUTUBE_DATA_SCOPES,YOUTUBE_COMBINED_SCOPES])await t.test("omitted scope retains "+scopes.length+" previously established scopes",async()=>{
   const {input,before}=await setup(scopes);let calls=0;
   const app=await appFor(async(_url,init)=>{calls++;
    assert.equal(new URLSearchParams(String(init?.body)).get("scope"),scopes.join(" "));
    return Response.json(tokenBody());},async()=>Response.json(channelBody()),scopes.length===3);
   try{
    const response=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",headers:{authorization:"Bearer "+bearer},payload:input});
    assert.equal(response.statusCode,200);assert.equal(response.json().oauthState,"READY");assert.equal(calls,1);
    assert.deepEqual((await identity(input,before)).scopes,scopes);
   }finally{await app.close();}
  });
  await t.test("a lost rotation stays uncertain until one explicit probe confirms invalid_grant",async()=>{
   const {input,before}=await setup();let calls=0;
   const app=await appFor(async()=>{
    if(++calls===1)throw new TypeError("synthetic-lost-rotation-response");
    return Response.json({error:"invalid_grant",error_description:"synthetic-sensitive-provider"},{status:400});
   },async()=>{throw Error("must not verify rejected refresh");});
   try{
    const first=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",headers:{authorization:"Bearer "+bearer},payload:input});
    assert.equal(first.statusCode,503);assert.equal(first.json().oauthState,"REFRESH_UNCERTAIN");assert.equal(calls,1);
    assert.deepEqual((await identity(input,before)).refresh_token_ciphertext,before.refresh_token_ciphertext);
    const second=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",headers:{authorization:"Bearer "+bearer},payload:input});
    assert.equal(second.statusCode,401);assert.equal(second.json().connectionStatus,"REVOKED");assert.equal(calls,2);
    const third=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",headers:{authorization:"Bearer "+bearer},payload:input});
    assert.equal(third.statusCode,401);assert.equal(calls,2);
    assert.equal(await reader.findActive({...input,occurredAt:now}),null);await safeAudits(input.platformConnectionId);
   }finally{await app.close();}
  });
  for(const scope of [YOUTUBE_DATA_SCOPES.slice(0,2).join(" "),YOUTUBE_DATA_SCOPES.join(" ")+" https://www.googleapis.com/auth/youtube",
   YOUTUBE_DATA_SCOPES.join(" ")+" "+YOUTUBE_DATA_SCOPES[0],"",null,[],123])await t.test("explicit invalid scope stays blocked: "+JSON.stringify(scope),async()=>{
   const {input}=await setup();let calls=0;
   const app=await appFor(async()=>{calls++;return Response.json({...tokenBody(),scope});},async()=>{throw Error("must not verify invalid grant");});
   try{
    for(let i=0;i<2;i++){
     const response=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",headers:{authorization:"Bearer "+bearer},payload:input});
     assert.equal(response.statusCode,401);assert.equal(response.json().connectionStatus,"ERROR");
    }
    assert.equal(calls,1);assert.equal(await reader.findActive({...input,occurredAt:now}),null);
   }finally{await app.close();}
  });
  for(const reason of ["unverified","ERROR","REVOKED"] as const)await t.test("no implicit recovery without eligible verified grant: "+reason,async()=>{
   const {input}=await setup();let calls=0;
   if(reason==="unverified")await database.query("UPDATE platform_connections SET last_verified_at=NULL WHERE id=$1",[input.platformConnectionId]);
   else await database.query("UPDATE platform_connections SET status=$2 WHERE id=$1",[input.platformConnectionId,reason]);
   const app=await appFor(async()=>{calls++;return Response.json(tokenBody());},async()=>Response.json(channelBody()));
   try{
    const response=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",headers:{authorization:"Bearer "+bearer},payload:input});
    assert.equal(response.statusCode,401);assert.equal(calls,0);
    assert.equal(await reader.findActive({...input,occurredAt:now}),null);
   }finally{await app.close();}
  });

  await t.test("G06 rejects absent, insufficient and stale consent before any provider call",async()=>{
   const {input}=await setup();let calls=0;
   const oauthConfig={...config,enableAnalytics:true};
   const app=buildApp({logger:false,apiActorRepository:actors,youtubeOAuth:{legal,config:oauthConfig,
    completion:{async complete(){calls++;throw Error("must not exchange");}},
    renewal:{async execute(){calls++;throw Error("must not refresh");}}}});
   const denied=async()=>{
    const start=await app.inject({method:"GET",url:"/api/v1/connections/youtube/start?"+
     new URLSearchParams({workspaceId,channelProfileId}),headers:{authorization:"Bearer "+bearer}});
    assert.equal(start.statusCode,403);
    const response=await app.inject({method:"POST",url:"/api/v1/connections/youtube/refresh",
     headers:{authorization:"Bearer "+bearer},payload:input});
    assert.equal(response.statusCode,403);assert.equal(calls,0);
   };
   try{
    await denied();
    await legal.accept(legalScope(config),acceptance); // Three scopes cannot authorize Analytics.
    await denied();
    const stale=new PostgresGoogleLegalGate(database,{...notice,privacyVersion:"integration-old"});
    await stale.accept(legalScope(oauthConfig),{...acceptance,privacyVersion:"integration-old"});
    await denied();
    await assert.rejects(legal.accept(legalScope(oauthConfig),{...acceptance,termsVersion:"integration-old"}),/GOOGLE_LEGAL_ACCEPTANCE_REQUIRED/);
    await legal.accept(legalScope(oauthConfig),acceptance);
    await legal.require(legalScope(oauthConfig));
   }finally{await app.close();}
  });
  for(const scopes of [YOUTUBE_DATA_SCOPES,YOUTUBE_COMBINED_SCOPES])await t.test(
   "G07 concurrent PKCE callbacks preserve one real connection and its refresh credential for "+scopes.length+" scopes",async()=>{
   const {input,before,saved}=await setup(scopes);
   const oauthConfig={...config,enableAnalytics:scopes.length===4};
   const codec=new YoutubeOAuthStateCodec(config.clientSecret,()=>new Date(now.getTime()-1000));
   let expectedChallenge:string|undefined,tokenCalls=0,successfulExchanges=0;
   let release!:()=>void;
   const bothRequests=new Promise<void>(resolve=>{release=resolve;});
   const exchanger=new GoogleYoutubeOAuthCodeExchanger(oauthConfig,async(url,init)=>{
    assert.equal(String(url),"https://oauth2.googleapis.com/token");
    const form=new URLSearchParams(String(init?.body));
    assert.equal(form.get("client_secret")===config.clientSecret,true);
    assert.equal(form.get("code")==="synthetic-g07-single-use-code",true);
    const verifier=form.get("code_verifier")??"";
    // Check the outgoing request independently, against the actual authorization URL.
    assert.equal(createHash("sha256").update(verifier,"ascii").digest("base64url")===expectedChallenge,true);
    const order=++tokenCalls;
    if(order===2)release();
    if(order<=2)await bothRequests;
    if(order!==1)return Response.json({error:"invalid_grant",error_description:"synthetic-sensitive-replay"},{status:400});
    successfulExchanges++;
    return Response.json({access_token:"synthetic-g07-new-access",token_type:"Bearer",
     expires_in:3600,scope:scopes.join(" ")});
   },()=>now);
   await legal.accept(legalScope(oauthConfig),acceptance);
   const app=buildApp({logger:false,apiActorRepository:actors,youtubeOAuth:{legal,config:oauthConfig,stateCodec:codec,
    completion:new YoutubeConnectionCompletion({exchanger,repository,accessTokenCipher:access,refreshTokenCipher:refresh,
     verifier:{async verify(){return channelId;}},now:()=>now})}});
   try{
    const auditsBefore=(await database.query("SELECT count(*)::int AS n FROM audit_logs WHERE resource_id=$1",[saved.connectionId])).rows[0]!.n;
    const start=await app.inject({method:"GET",url:"/api/v1/connections/youtube/start?"+
     new URLSearchParams({workspaceId,channelProfileId}),headers:{authorization:"Bearer "+bearer}});
    assert.equal(start.statusCode,302);
    const authorization=new URL(start.headers.location!);
    assert.equal(authorization.searchParams.get("code_challenge_method"),"S256");
    expectedChallenge=authorization.searchParams.get("code_challenge")??undefined;
    assert.ok(expectedChallenge);
    const state=authorization.searchParams.get("state")!;
    const verifier=codec.verify(state).codeVerifier;
    const setCookie=String(start.headers["set-cookie"]);
    assert.equal((authorization.href+setCookie).includes(verifier),false);
    const cookie=setCookie.split(";")[0]!;
    const callback="/api/v1/connections/youtube/callback?"+new URLSearchParams({state,code:"synthetic-g07-single-use-code"});
    const responses=await Promise.all([1,2].map(()=>app.inject({method:"GET",url:callback,headers:{cookie}})));
    assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,502]);
    assert.equal(tokenCalls,2);assert.equal(successfulExchanges,1);
    for(const response of responses){
     assert.equal((response.body+JSON.stringify(response.headers)).includes(verifier),false);
     assert.doesNotMatch(response.body,/synthetic-|codeVerifier|accessToken|refreshToken/);
    }
    const after=await identity(input,before);
    assert.equal(after.status,"ACTIVE");
    assert.deepEqual(after.refresh_token_ciphertext,before.refresh_token_ciphertext);
    assert.deepEqual(after.refresh_token_iv,before.refresh_token_iv);
    assert.deepEqual(after.refresh_token_auth_tag,before.refresh_token_auth_tag);
    assert.equal(after.refresh_token_key_version,before.refresh_token_key_version);
    const credential=await reader.findActive({...input,occurredAt:now});assert.ok(credential);
    assert.equal(access.decrypt(credential.encryptedAccessToken)==="synthetic-g07-new-access",true);
    assert.equal((await database.query("SELECT id FROM channel_capabilities WHERE platform_connection_id=$1",[saved.connectionId])).rows[0]!.id,saved.capabilityId);
    const auditRows=(await database.query("SELECT action,before_summary,after_summary FROM audit_logs WHERE resource_id=$1",[saved.connectionId])).rows;
    assert.equal(auditRows.length,auditsBefore+1);
    assert.equal(JSON.stringify(auditRows).includes(verifier),false);
    assert.doesNotMatch(JSON.stringify(auditRows),/codeVerifier|synthetic-|code_verifier/);
    const replay=await app.inject({method:"GET",url:callback,headers:{cookie}});
    assert.equal(replay.statusCode,502);assert.equal(tokenCalls,3);assert.equal(successfulExchanges,1);
    const withoutCookie=await app.inject({method:"GET",url:callback});
    assert.equal(withoutCookie.statusCode,400);assert.equal(tokenCalls,3);
    const unchanged=await identity(input,before);
    assert.deepEqual(unchanged,after);
    assert.equal((await database.query("SELECT count(*)::int AS n FROM audit_logs WHERE resource_id=$1",[saved.connectionId])).rows[0]!.n,auditsBefore+1);
   }finally{await app.close();}
  });
  await t.test("G06 withdrawal is atomic on audit failure and fences repeated withdrawal after reacceptance",async()=>{
   const {input}=await setup();const scope=legalScope(config);
   await legal.accept(scope,acceptance);await legal.require(scope);
   await database.query(`CREATE FUNCTION synthetic_reject_legal_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action='GOOGLE_LEGAL_WITHDRAWN' THEN RAISE EXCEPTION 'synthetic legal audit failure'; END IF; RETURN NEW; END $$`);
   await database.query("CREATE TRIGGER synthetic_legal_audit_failure BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION synthetic_reject_legal_audit()");
   try{
    await assert.rejects(legal.withdraw({...input,actorId:scope.actorId}),/synthetic legal audit failure/);
    assert.equal((await database.query("SELECT count(*)::int AS n FROM youtube_data_erasure_requests")).rows[0]!.n,0);
    assert.equal((await database.query("SELECT status FROM platform_connections WHERE id=$1",[input.platformConnectionId])).rows[0]!.status,"ACTIVE");
    await legal.require(scope);
   }finally{
    await database.query("DROP TRIGGER synthetic_legal_audit_failure ON audit_logs");
    await database.query("DROP FUNCTION synthetic_reject_legal_audit()");
   }
   await legal.withdraw({...input,actorId:scope.actorId});
   await assert.rejects(legal.require(scope),/GOOGLE_LEGAL_ACCEPTANCE_REQUIRED/);
   const requestedAt=(await database.query("SELECT requested_at FROM youtube_data_erasure_requests")).rows[0]!.requested_at;
   // Fresh consent permits a new OAuth flow, never reactivates the old connection.
   await legal.accept(scope,acceptance);await legal.require(scope);
   assert.equal((await database.query("SELECT status FROM platform_connections WHERE id=$1",[input.platformConnectionId])).rows[0]!.status,"REVOKED");
   assert.equal(await reader.findActive({...input,occurredAt:now}),null);
   await legal.withdraw({...input,actorId:scope.actorId});
   assert.deepEqual((await database.query("SELECT requested_at FROM youtube_data_erasure_requests")).rows[0]!.requested_at,requestedAt);
   await assert.rejects(legal.require(scope),/GOOGLE_LEGAL_ACCEPTANCE_REQUIRED/);
   assert.equal((await database.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='GOOGLE_LEGAL_WITHDRAWN'")).rows[0]!.n,2);
  });
 }finally{
  await pool?.end();
  if(created){
   await waitForPostgresFixtureDisconnect(admin,databaseName);
   await admin.query('DROP DATABASE "'+databaseName+'"');
  }
  await admin.end();
 }
});
