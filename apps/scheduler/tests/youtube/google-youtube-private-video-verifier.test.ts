import {withSyntheticDisclosure} from "../../../../packages/domain/tests/synthetic-disclosure-fixture.js";
import { YoutubeAccessTokenCipher, YoutubePublicationReconciliation, publicationUploadKey, type YoutubePublicationAuthority, type PublicationAttemptRepository } from "@mediapilot/application";
import assert from "node:assert/strict";
import test from "node:test";
import { GoogleYoutubePrivateVideoVerifier } from "../../src/youtube/google-youtube-private-video-verifier.js";

const videoId="abc123_DEF-";
const channelId="UC"+"a".repeat(22);
const command={accessToken:"synthetic-token",videoId,signal:new AbortController().signal};
test("looks up only the exact persisted video ID and accepts private scope",async()=>{
  const verifier=new GoogleYoutubePrivateVideoVerifier((async(url,init)=>{
    const parsed=new URL(String(url));
    assert.equal(parsed.origin,"https://www.googleapis.com");
    assert.equal(parsed.searchParams.get("id"),videoId);
    assert.equal(parsed.searchParams.get("part"),"snippet,status");
    assert.equal(init?.method,"GET");
    assert.equal(init?.redirect,"error");
    return Response.json({items:[{id:videoId,snippet:{channelId},status:{privacyStatus:"private",containsSyntheticMedia:false}}]});
  }) as typeof fetch);
  assert.deepEqual(await verifier.verify(command),{videoId,channelId,privacyStatus:"private",containsSyntheticMedia:false});
});
test("rejects missing, duplicate, public, malformed and divergent video results",async()=>{
  const valid={id:videoId,snippet:{channelId},status:{privacyStatus:"private"}};
  for(const body of [
    {items:[]},{items:[valid,valid]}, {items:[{...valid,id:"def123_ABC-"}]},
    {items:[{...valid,status:{privacyStatus:"public"}}]},
    {items:[{...valid,snippet:{channelId:"wrong"}}]},null,
  ]){
    const verifier=new GoogleYoutubePrivateVideoVerifier((async()=>Response.json(body)) as typeof fetch);
    await assert.rejects(verifier.verify(command),(e:unknown)=>e instanceof Error&&
      "code" in e&&e.code==="YOUTUBE_PUBLICATION_VERIFICATION_FAILED"&&!e.message.includes(command.accessToken));
  }
});
test("bounds provider response and redacts network/authentication errors",async()=>{
  for(const response of [new Response("sensitive-provider-body",{status:401}),new Response("x".repeat(65537))]){
    const verifier=new GoogleYoutubePrivateVideoVerifier((async()=>response) as typeof fetch);
    await assert.rejects(verifier.verify(command),/could not be verified/);
  }
  const verifier=new GoogleYoutubePrivateVideoVerifier((async()=>{throw new Error(command.accessToken)}) as typeof fetch);
  await assert.rejects(verifier.verify(command),(e:unknown)=>e instanceof Error&&!e.message.includes(command.accessToken));
});

test("actual private readback distinguishes unauthorized 401 from forbidden 403",async()=>{
 for(const status of [401,403]){
  const verifier=new GoogleYoutubePrivateVideoVerifier(async()=>new Response("synthetic-sensitive-body",{status}));
  await assert.rejects(verifier.verify(command),(error:unknown)=>error instanceof Error&&"code" in error
   &&error.code===(status===401?"YOUTUBE_OAUTH_REAUTH_REQUIRED":"YOUTUBE_PUBLICATION_VERIFICATION_FAILED")
   &&!error.message.includes("synthetic"));
 }
});

test("simulated HTTP readback 401 durably fences the used credential before another business call; 403 does not",async()=>{
 const authority:YoutubePublicationAuthority=withSyntheticDisclosure({workspaceId:"95000000-0000-4000-8000-000000000001",
  channelProfileId:"95000000-0000-4000-8000-000000000002",productionRunId:"95000000-0000-4000-8000-000000000003",
  platformConnectionId:"95000000-0000-4000-8000-000000000004",artifactId:"95000000-0000-4000-8000-000000000005",
  storyId:"95000000-0000-4000-8000-000000000006",externalChannelId:channelId,storyTitle:"Synthetic title",
  objectKey:"synthetic/final.mp4",artifactSha256:"a".repeat(64),totalBytes:100});
 const cipher=new YoutubeAccessTokenCipher({activeKeyVersion:"test",keys:{test:Buffer.alloc(32,71).toString("base64url")}});
 for(const status of [401,403]){
  let active=true,marked=0,requests=0;
  const encrypted=cipher.encrypt("synthetic-readback-access");
  const repository:PublicationAttemptRepository={
   async reserve(){return {outcome:"EXISTING",attempt:{id:"attempt",publicationId:"publication",
    stepRunId:"95000000-0000-4000-8000-000000000007",idempotencyKey:publicationUploadKey(authority),
    status:"UPLOADED",externalVideoId:videoId,transportScopeVerified:true}};},
   async recordUploaded(){throw Error("must not upload");},
   async recordUnknown(){return "UNKNOWN";},
   async confirm(){throw Error("must not confirm");}};
  const engine=new YoutubePublicationReconciliation({async findForPublication(){return authority;}},
   {async withExclusive(_a,fn){return fn(repository,new AbortController().signal);}},
   {async execute(){throw Error("must not upload");},async reconcile(){throw Error("must not reconcile");}},
   {async findActive(){return active?{platformConnectionId:authority.platformConnectionId,encryptedAccessToken:encrypted,tokenExpiresAt:new Date("2099-01-01")}:null;},
    async markReauthRequired(input){assert.equal(input.workspaceId,authority.workspaceId);assert.equal(input.encryptedAccessToken,encrypted);marked++;active=false;}},
   cipher,new GoogleYoutubePrivateVideoVerifier(async()=>{requests++;return new Response("synthetic-provider-body",{status});}));
  const input={workspaceId:authority.workspaceId,productionRunId:authority.productionRunId,platformConnectionId:authority.platformConnectionId,
   stepRunId:"95000000-0000-4000-8000-000000000007",signal:new AbortController().signal};
  await assert.rejects(engine.execute(input),{code:status===401?"YOUTUBE_OAUTH_REAUTH_REQUIRED":"YOUTUBE_PUBLICATION_VERIFICATION_FAILED"});
  assert.equal(marked,status===401?1:0);assert.equal(requests,1);
  if(status===401){await assert.rejects(engine.execute(input));assert.equal(requests,1);}
 }
});

test("G04 private video proof includes the exact returned synthetic disclosure",async()=>{
 const verifier=new GoogleYoutubePrivateVideoVerifier(async()=>Response.json({items:[{
  id:"abc123_DEF-",snippet:{channelId:"UC"+"a".repeat(22)},status:{privacyStatus:"private",containsSyntheticMedia:true}
 }]}));
 const proof=await verifier.verify({accessToken:"synthetic-token",videoId:"abc123_DEF-",signal:new AbortController().signal});
 assert.equal((proof as unknown as {containsSyntheticMedia?:boolean}).containsSyntheticMedia,true);
});

test("G03 periodic verification distinguishes unavailable transport/quota from a definitive invalid proof",async()=>{
 for(const status of [403,429,500,503]){
  const verifier=new GoogleYoutubePrivateVideoVerifier(async()=>new Response(null,{status}));
  await assert.rejects(verifier.verifyAuthorization(command),{code:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED",classification:"TRANSIENT"});
 }
 const lost=new GoogleYoutubePrivateVideoVerifier((async()=>{throw Error("synthetic transport");}) as typeof fetch);
 await assert.rejects(lost.verifyAuthorization(command),{code:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED",classification:"TRANSIENT"});
 for(const status of [401,404])await assert.rejects(new GoogleYoutubePrivateVideoVerifier(async()=>new Response(null,{status})).verifyAuthorization(command),
  {code:status===401?"YOUTUBE_OAUTH_REAUTH_REQUIRED":"YOUTUBE_PUBLICATION_VERIFICATION_FAILED",classification:"PERMANENT"});
});

test("G03 existence check accepts public and unlisted without weakening private upload proof",async()=>{
 for(const privacyStatus of ["private","public","unlisted"] as const){
  const verifier=new GoogleYoutubePrivateVideoVerifier(async()=>Response.json({items:[{id:videoId,snippet:{channelId},status:{privacyStatus}}]}));
  assert.equal((await verifier.verifyAuthorization(command)).privacyStatus,privacyStatus);
  if(privacyStatus!=="private")await assert.rejects(verifier.verify(command),{code:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED"});
 }
 for(const items of [[]]){
  const verifier=new GoogleYoutubePrivateVideoVerifier(async()=>Response.json({items}));
  await assert.rejects(verifier.verifyAuthorization(command),{classification:"PERMANENT"});
 }
});

test("G03 malformed readback is not evidence of revoked consent",async()=>{
 for(const body of [null,{}, {items:[{id:videoId,snippet:{channelId:"malformed"},status:{privacyStatus:"public"}}]}]){
  await assert.rejects(new GoogleYoutubePrivateVideoVerifier(async()=>Response.json(body)).verifyAuthorization(command),{classification:"TRANSIENT"});
 }
});

test("private upload readback preserves baseline permanent failure classification",async()=>{
 for(const status of [403,429,500,503]){
  await assert.rejects(new GoogleYoutubePrivateVideoVerifier(async()=>new Response(null,{status})).verify(command),
   {code:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED",classification:"PERMANENT"});
 }
 await assert.rejects(new GoogleYoutubePrivateVideoVerifier((async()=>{throw Error("synthetic transport");}) as typeof fetch).verify(command),
  {code:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED",classification:"PERMANENT"});
});

test("G05 readback proves exact approved title description and each selected visibility",async()=>{
  for(const privacyStatus of ["private","unlisted","public"] as const){
    const expectedMetadata={title:"Titre validé",description:"Description validée 🎬"};
    const verifier=new GoogleYoutubePrivateVideoVerifier(async()=>Response.json({items:[{
      id:videoId,snippet:{channelId,...expectedMetadata},status:{privacyStatus,containsSyntheticMedia:true},
    }]}));
    assert.deepEqual(await verifier.verify({...command,expectedPrivacyStatus:privacyStatus,expectedMetadata}),
      {videoId,channelId,privacyStatus,containsSyntheticMedia:true,...expectedMetadata});
    for(const changed of [{title:"Autre",description:expectedMetadata.description},{title:expectedMetadata.title,description:"Autre"}])
      await assert.rejects(verifier.verify({...command,expectedPrivacyStatus:privacyStatus,expectedMetadata:changed}),
        {code:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED"});
    const other=privacyStatus==="private"?"public":"private";
    await assert.rejects(verifier.verify({...command,expectedPrivacyStatus:other,expectedMetadata}),
      {code:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED"});
  }
});

test("only an omitted disclosure is eligible for OWNER evidence",async()=>{
  const omitted=new GoogleYoutubePrivateVideoVerifier(async()=>Response.json({items:[
    {id:videoId,snippet:{channelId},status:{privacyStatus:"private"}},
  ]}));
  assert.equal((await omitted.verify(command)).containsSyntheticMedia,null);
  for(const containsSyntheticMedia of [null,"true",1]){
    const verifier=new GoogleYoutubePrivateVideoVerifier(async()=>Response.json({items:[
      {id:videoId,snippet:{channelId},status:{privacyStatus:"private",containsSyntheticMedia}},
    ]}));
    await assert.rejects(verifier.verify(command),{code:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED"});
  }
});
