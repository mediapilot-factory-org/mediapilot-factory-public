import assert from "node:assert/strict";
import test from "node:test";
import {YoutubeAccessTokenCipher,YoutubeRefreshTokenCipher,YOUTUBE_DATA_SCOPES,YOUTUBE_COMBINED_SCOPES} from "@mediapilot/application";
import {YoutubeConnectionRenewal} from "../src/modules/youtube/youtube-connection.js";
import {GoogleYoutubeOAuthCodeExchanger,YoutubeOAuthRefreshError} from "../src/modules/youtube/youtube-oauth.js";
const now=new Date("2099-01-01T00:00:00Z"),expiresAt=new Date("2099-01-01T01:00:00Z");
const ring={activeKeyVersion:"v1",keys:{v1:Buffer.alloc(32,51).toString("base64url")}};
const access=new YoutubeAccessTokenCipher(ring),refresh=new YoutubeRefreshTokenCipher(ring);
const channel="UCyeALrKVuzlN_O-sPZV6HjQ",command={workspaceId:"11111111-1111-4111-8111-111111111111",
 channelProfileId:"22222222-2222-4222-8222-222222222222",platformConnectionId:"33333333-3333-4333-8333-333333333333",actorId:"44444444-4444-4444-8444-444444444444"};
test("renewal checks exact channel and encrypts only successful compatible credentials",async()=>{
 let seen:unknown;
 const renewal=new YoutubeConnectionRenewal({accessTokenCipher:access,refreshTokenCipher:refresh,now:()=>now,
  exchanger:{async refresh(token,scopes){assert.equal(token,"synthetic-existing-refresh");return {accessToken:"synthetic-new-access",scopes,expiresAt};}},
  verifier:{async verify(token){assert.equal(token,"synthetic-new-access");return channel;}},
  repository:{async renewVerified(input,renew){assert.equal(input.workspaceId,command.workspaceId);
   const result=await renew({externalChannelId:channel,scopes:YOUTUBE_DATA_SCOPES,encryptedRefreshToken:refresh.encrypt("synthetic-existing-refresh")});
   seen=result;assert.equal(result.kind,"REFRESHED");
   if(result.kind==="REFRESHED"){assert.equal(access.decrypt(result.encryptedAccessToken),"synthetic-new-access");assert.equal(result.encryptedRefreshToken,undefined);}
   return {status:"ACTIVE",oauthState:"READY",refreshed:true};}}});
 assert.deepEqual(await renewal.execute(command),{status:"ACTIVE",oauthState:"READY",refreshed:true});
 assert.doesNotMatch(JSON.stringify(seen),/synthetic/);
});
test("wrong channel, incompatible scopes, revoked grant or unclassified adapter error yield durable reauth mutations",async()=>{
 for(const kind of ["channel","scope","revoked","unclassified"]){
  let mutation:unknown;let verifies=0;
  const renewal=new YoutubeConnectionRenewal({accessTokenCipher:access,refreshTokenCipher:refresh,now:()=>now,
   exchanger:{async refresh(_token,scopes){if(kind==="revoked")throw new YoutubeOAuthRefreshError("REVOKED");
    if(kind==="unclassified")throw Error("synthetic-sensitive-error");
    return {accessToken:"synthetic-new-access",scopes:kind==="scope"?YOUTUBE_COMBINED_SCOPES:scopes,expiresAt};}},
   verifier:{async verify(){verifies++;return kind==="channel"?"UCaaaaaaaaaaaaaaaaaaaaaa":channel;}},
   repository:{async renewVerified(_input,renew){const r=await renew({externalChannelId:channel,scopes:YOUTUBE_DATA_SCOPES,encryptedRefreshToken:refresh.encrypt("synthetic-existing-refresh")});
    mutation=r;assert.equal(r.kind,"REAUTH_REQUIRED");return {status:kind==="revoked"?"REVOKED":"ERROR",oauthState:"NEEDS_REAUTH",refreshed:false};}}});
  assert.equal((await renewal.execute(command)).oauthState,"NEEDS_REAUTH");
  assert.doesNotMatch(JSON.stringify(mutation),/synthetic/);
  if(kind!=="channel")assert.equal(verifies,0);
 }
});

test("renewal replaces both encrypted credentials when Google returns a new refresh token",async()=>{
 const renewal=new YoutubeConnectionRenewal({accessTokenCipher:access,refreshTokenCipher:refresh,now:()=>now,
  exchanger:{async refresh(_old,scopes){return {accessToken:"synthetic-new-access",refreshToken:"synthetic-new-refresh",scopes,expiresAt};}},
  verifier:{async verify(){return channel;}},
  repository:{async renewVerified(_input,renew){const result=await renew({externalChannelId:channel,scopes:YOUTUBE_COMBINED_SCOPES,
   encryptedRefreshToken:refresh.encrypt("synthetic-existing-refresh")});
   assert.equal(result.kind,"REFRESHED");if(result.kind==="REFRESHED"){
    assert.ok(result.encryptedRefreshToken);assert.equal(refresh.decrypt(result.encryptedRefreshToken),"synthetic-new-refresh");
    assert.equal(access.decrypt(result.encryptedAccessToken),"synthetic-new-access");}
   return {status:"ACTIVE",oauthState:"READY",refreshed:true};}}});
 assert.equal((await renewal.execute(command)).refreshed,true);
});

test("renewal dependencies cannot expose a credential through object serialization",()=>{
 const renewal=new YoutubeConnectionRenewal({accessTokenCipher:access,refreshTokenCipher:refresh,
  exchanger:{async refresh(){throw Error("must not refresh");},clientSecret:"synthetic-sensitive-dependency"} as never,
  verifier:{async verify(){throw Error("must not verify");}},
  repository:{async renewVerified(){throw Error("must not access database");}}});
 assert.equal(JSON.stringify(renewal),"{}");
});

test("P2-1 transport uncertainty and temporary provider failure defer renewal without requiring browser consent",async()=>{
 for(const mode of ["network","timeout","5xx"]){
  let calls=0;
  const exchanger=new GoogleYoutubeOAuthCodeExchanger({clientId:"synthetic-client",clientSecret:"synthetic-secret",
   redirectUri:"https://api.example.invalid/api/v1/connections/youtube/callback"},async()=>{
    calls++;if(mode==="5xx")return new Response("synthetic-sensitive-body",{status:503});
    if(mode==="timeout")throw new DOMException("synthetic-sensitive-timeout","TimeoutError");
    throw new TypeError("synthetic-sensitive-network");
   },()=>now);
  const renewal=new YoutubeConnectionRenewal({exchanger,accessTokenCipher:access,refreshTokenCipher:refresh,now:()=>now,
   verifier:{async verify(){throw Error("must not verify an unconfirmed token");}},
   repository:{async renewVerified(_input,renew){
    const mutation=await renew({externalChannelId:channel,scopes:YOUTUBE_DATA_SCOPES,
     encryptedRefreshToken:refresh.encrypt("synthetic-known-refresh")});
    assert.deepEqual(mutation,{kind:"DEFERRED",outcome:mode==="5xx"?"TEMPORARY":"UNKNOWN"});
    assert.doesNotMatch(JSON.stringify(mutation),/synthetic/);
    return {status:"EXPIRED",oauthState:"NEEDS_REAUTH",refreshed:false};
   }}});
  await renewal.execute(command);assert.equal(calls,1);
 }
});
