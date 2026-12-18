import {StepExecutionError,YoutubeAccessTokenCipher,YOUTUBE_ANALYTICS_REQUIRED_SCOPES,type YoutubeAccessTokenKeyRingConfig} from "@mediapilot/application";
import {PostgresYoutubeDataPrivacyRepository,PostgresYoutubeAccessTokenEnvelopeReader,PostgresYoutubeAuthorizedDataAccess} from "@mediapilot/db";
import {GoogleYoutubePrivateVideoVerifier} from "./google-youtube-private-video-verifier.js";
/** Reuses the bounded Analytics job. Construction never performs I/O or registers a timer. */
export function createYoutubeAuthorizedDataMaintenance(input:Readonly<{
 pool:ConstructorParameters<typeof PostgresYoutubeDataPrivacyRepository>[0];tokenKeyRing:YoutubeAccessTokenKeyRingConfig;
 options:{workspaceId:string;channelProfileId:string;batchSize:number;maintenanceExecutionAuthorized?:boolean};fetchImplementation?:typeof fetch;
 quotaMeter?:import("@mediapilot/application").YoutubeQuotaMeter;
}>){
 const store=new PostgresYoutubeDataPrivacyRepository(input.pool);
 const tokens=new PostgresYoutubeAccessTokenEnvelopeReader(input.pool,false,YOUTUBE_ANALYTICS_REQUIRED_SCOPES);
 const cipher=new YoutubeAccessTokenCipher(input.tokenKeyRing);
 const verifier=new GoogleYoutubePrivateVideoVerifier(input.fetchImplementation,input.quotaMeter,new PostgresYoutubeAuthorizedDataAccess(input.pool));
 return async(signal:AbortSignal)=>{
  if(input.options.maintenanceExecutionAuthorized!==true||signal.aborted)return;
  await store.expireSnapshots(input.options);
  // Purge missed deadlines before a new proof could refresh checked_at.
  await store.eraseDueConnections(input.options,input.options.batchSize);
  const targets=await store.verificationTargets(input.options,input.options.batchSize);
  for(const target of targets){
   if(signal.aborted)return;
   let valid:boolean|undefined;
   try{
    const token=await tokens.findActive({workspaceId:target.workspaceId,platformConnectionId:target.platformConnectionId,expectedExternalChannelId:target.externalChannelId,occurredAt:new Date()});
    if(token){
     const video=await verifier.verifyAuthorization({accessToken:cipher.decrypt(token.encryptedAccessToken),videoId:target.videoId,signal,quotaScope:target});
     valid=video.videoId===target.videoId&&video.channelId===target.externalChannelId;
    }
   }catch(error){
    if(signal.aborted)return;
    if(error instanceof StepExecutionError && (error.code==="YOUTUBE_OAUTH_REAUTH_REQUIRED"
      || (error.code==="YOUTUBE_PUBLICATION_VERIFICATION_FAILED" && error.classification==="PERMANENT")))valid=false;
   }
   // A transient transport/quota failure is not proof of revocation. It cannot
   // refresh the last verification; the existing thirty-day deadline still applies.
   if(valid===undefined)continue;
   // Current exact scope is checked again after I/O; a late response cannot revive a withdrawn target.
   await store.recordVerification(target,valid);
  }
  await store.eraseDueConnections(input.options,input.options.batchSize);
 };
}
