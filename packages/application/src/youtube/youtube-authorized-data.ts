import { StepExecutionError } from "../workflow/step-retry-policy.js";
import type { YoutubeQuotaMeter, YoutubeQuotaScope, YoutubeQuotaOperation } from "./youtube-quota.js";
import { observeYoutubeRequest } from "./youtube-quota.js";

export interface YoutubeAuthorizedDataScope {
 readonly workspaceId:string; readonly channelProfileId:string; readonly platformConnectionId:string;
}
export interface YoutubeAuthorizedDataAccess {
 withAccess<T>(scope:YoutubeQuotaScope|undefined,operation:(signal:AbortSignal)=>Promise<T>,providerOperation?:YoutubeQuotaOperation):Promise<T>;
}
export function observeAuthorizedYoutubeRequest<T extends {readonly status:number}>(
 access:YoutubeAuthorizedDataAccess|undefined,meter:YoutubeQuotaMeter|undefined,scope:YoutubeQuotaScope|undefined,
 operation:YoutubeQuotaOperation,send:(ownershipSignal?:AbortSignal)=>Promise<T>):Promise<T> {
 if(access&&operation==="analytics.reports.query"&&!scope?.analyticsPublicationId)
  return Promise.reject(new StepExecutionError({code:"YOUTUBE_DATA_ACCESS_BLOCKED",classification:"PERMANENT",message:"Analytics requires exact publication consent."}));
 const guardedSend=()=>access?access.withAccess(scope,signal=>send(signal),operation):send();
 // A slow quota reservation must not precede the final consent/deadline check.
 return observeYoutubeRequest(meter,scope,operation,guardedSend);
}
export type YoutubeErasureReason="USER_WITHDRAWAL"|"USER_DELETION"|"EXTERNAL_REVOCATION";
export interface YoutubeDataErasureRequest extends YoutubeAuthorizedDataScope {
 readonly actorId:string; readonly reason:YoutubeErasureReason; readonly effectiveAt:Date;
}
export interface YoutubeAuthorizedDataErasureStore {
 request(input:YoutubeDataErasureRequest):Promise<Readonly<{requestId:string;localErased:boolean;revocation:"PENDING"|"CONFIRMED"|"UNKNOWN"|"NOT_REQUIRED"}>>;
 recordRevocation(scope:YoutubeAuthorizedDataScope,status:"CONFIRMED"|"UNKNOWN"):Promise<"CONFIRMED"|"UNKNOWN">;
 erase(scope:YoutubeAuthorizedDataScope):Promise<void>;
}
export interface YoutubeTokenRevoker { revoke(scope:YoutubeAuthorizedDataScope,signal:AbortSignal):Promise<"CONFIRMED"|"UNKNOWN">; }
/** Callable human command only. The adapter must supply the authenticated actor.
 * A durably recorded unknown acknowledgement allows local erasure; persistence
 * failures remain visible and never clear the fence. */
export class WithdrawYoutubeAuthorizedData {
 public constructor(private readonly store:YoutubeAuthorizedDataErasureStore,private readonly revoker:YoutubeTokenRevoker){}
 public async execute(input:YoutubeDataErasureRequest,signal:AbortSignal){
  const receipt=await this.store.request(input),requestId=receipt.requestId;
  if(receipt.localErased)return {requestId,localErased:true as const,revocation:receipt.revocation,backupsVerified:false as const};
  let revocation:"CONFIRMED"|"UNKNOWN"|"NOT_REQUIRED"=receipt.revocation==="CONFIRMED"?"CONFIRMED":receipt.revocation==="UNKNOWN"?"UNKNOWN":"NOT_REQUIRED";
  if(receipt.revocation!=="CONFIRMED" && (input.reason==="USER_WITHDRAWAL"||receipt.revocation==="PENDING"||receipt.revocation==="UNKNOWN")){
   try{revocation=await this.revoker.revoke(input,signal);}catch{revocation="UNKNOWN";}
   try {revocation=await this.store.recordRevocation(input,revocation);} catch(error){await this.store.erase(input);throw error;}
  }
  await this.store.erase(input);
  return {requestId,localErased:true as const,revocation,backupsVerified:false as const};
 }
}
