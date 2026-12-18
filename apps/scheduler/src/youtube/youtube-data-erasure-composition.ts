import {YoutubeAccessTokenCipher,YoutubeRefreshTokenCipher,WithdrawYoutubeAuthorizedData,type YoutubeAccessTokenKeyRingConfig} from "@mediapilot/application";
import {PostgresYoutubeDataPrivacyRepository} from "@mediapilot/db";
/** Callable only. No route, timer or provider call on construction; policy and live GO remain required. */
export function createYoutubeDataErasure(input:Readonly<{
 pool:ConstructorParameters<typeof PostgresYoutubeDataPrivacyRepository>[0];tokenKeyRing:YoutubeAccessTokenKeyRingConfig;
 fetchImplementation?:typeof fetch;
}>){
 const store=new PostgresYoutubeDataPrivacyRepository(input.pool),access=new YoutubeAccessTokenCipher(input.tokenKeyRing),refresh=new YoutubeRefreshTokenCipher(input.tokenKeyRing);
 return new WithdrawYoutubeAuthorizedData(store,{async revoke(scope,signal){
  const token=await store.revocationToken(scope);if(!token)return "UNKNOWN";
  const plaintext=token.kind==="REFRESH"?refresh.decrypt(token.encrypted):access.decrypt(token.encrypted);
  const response=await (input.fetchImplementation??fetch)("https://oauth2.googleapis.com/revoke",{
   method:"POST",redirect:"error",headers:{"content-type":"application/x-www-form-urlencoded"},
   body:new URLSearchParams({token:plaintext}),signal:AbortSignal.any([signal,AbortSignal.timeout(30_000)])
  });
  await response.body?.cancel().catch(()=>undefined);
  return response.status===200?"CONFIRMED":"UNKNOWN";
 }});
}
