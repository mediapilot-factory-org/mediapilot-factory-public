import { randomUUID } from "node:crypto";
import { StepExecutionError } from "../workflow/step-retry-policy.js";

export const YOUTUBE_QUOTA_POLICY_VERSION="youtube-quota-policy.2026-06-03.v1";
export const YOUTUBE_QUOTA_BUCKETS=["DATA_API","VIDEOS_INSERT","SEARCH_LIST","ANALYTICS_REQUESTS","UPLOAD_TRANSPORT"] as const;
export type YoutubeQuotaBucket=typeof YOUTUBE_QUOTA_BUCKETS[number];
export type YoutubeQuotaOperation="videos.insert"|"search.list"|"videos.list"|"channels.list"|"videos.update"|"thumbnails.set"|"analytics.reports.query"|"upload.chunk"|"upload.probe";
export interface YoutubeQuotaScope {readonly workspaceId:string;readonly channelProfileId:string;readonly platformConnectionId?:string;readonly analyticsPublicationId?:string;readonly channelPrivateTestId?:string;}
export type YoutubeQuotaBudgetSource="DOCUMENTED_DEFAULT"|"OPERATOR_CONFIGURED"|"UNCONFIGURED";
export interface YoutubeQuotaConfiguration {
 readonly projectId:string|null;
 readonly budgets:Readonly<Record<YoutubeQuotaBucket,number|null>>;
 readonly budgetSources:Readonly<Record<YoutubeQuotaBucket,YoutubeQuotaBudgetSource>>;
 readonly thresholds:readonly number[];
}
export interface YoutubeQuotaCharge {
 readonly bucket:YoutubeQuotaBucket;readonly units:number;readonly unit:"QUOTA_UNIT"|"REQUEST";
 readonly basis:"DOCUMENTED_ESTIMATE"|"TRANSPORT_REQUEST_ONLY";
}
export interface YoutubeQuotaReservation extends YoutubeQuotaScope,YoutubeQuotaCharge {
 readonly requestId:string;readonly projectId:string|null;readonly operation:YoutubeQuotaOperation;
 readonly policyVersion:string;readonly quotaDay:string;readonly startedAt:Date;
 readonly budget:number|null;readonly budgetSource:YoutubeQuotaBudgetSource;readonly thresholds:readonly number[];
}
export interface YoutubeQuotaCompletion extends YoutubeQuotaScope {
 readonly requestId:string;readonly outcome:"HTTP_RESPONSE"|"UNKNOWN";readonly httpStatus:number|null;readonly finishedAt:Date;
}
export interface YoutubeQuotaStore {
 reserve(input:YoutubeQuotaReservation):Promise<"RESERVED"|"EXISTING">;
 finish(input:YoutubeQuotaCompletion):Promise<void>;
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export function youtubeQuotaFailure(code="YOUTUBE_QUOTA_INVALID"):StepExecutionError {
 return new StepExecutionError({code,classification:"PERMANENT",message:"YouTube quota observation requires a valid scoped configuration and durable evidence."});
}
export function assertYoutubeQuotaScope(scope:YoutubeQuotaScope|undefined):asserts scope is YoutubeQuotaScope {
 if(!scope||!uuid.test(scope.workspaceId)||!uuid.test(scope.channelProfileId))throw youtubeQuotaFailure();
}
export function youtubeQuotaCharge(operation:unknown):YoutubeQuotaCharge {
 if(operation==="videos.insert"||operation==="search.list")
  return {bucket:operation==="videos.insert"?"VIDEOS_INSERT":"SEARCH_LIST",units:1,unit:"REQUEST",basis:"DOCUMENTED_ESTIMATE"};
 if(operation==="videos.list"||operation==="channels.list"||operation==="videos.update"||operation==="thumbnails.set")
  return {bucket:"DATA_API",units:operation==="videos.update"||operation==="thumbnails.set"?50:1,unit:"QUOTA_UNIT",basis:"DOCUMENTED_ESTIMATE"};
 if(operation==="analytics.reports.query")return {bucket:"ANALYTICS_REQUESTS",units:1,unit:"REQUEST",basis:"DOCUMENTED_ESTIMATE"};
 if(operation==="upload.chunk"||operation==="upload.probe")return {bucket:"UPLOAD_TRANSPORT",units:1,unit:"REQUEST",basis:"TRANSPORT_REQUEST_ONLY"};
 throw youtubeQuotaFailure();
}
export function pacificQuotaDay(at:Date):string {
 if(!Number.isFinite(at.getTime()))throw youtubeQuotaFailure();
 const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Los_Angeles",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(at);
 const value=(type:string)=>parts.find(p=>p.type===type)!.value;
 return value("year")+"-"+value("month")+"-"+value("day");
}
export function assertYoutubeQuotaDay(day:string):void {
 if(!/^\d{4}-\d{2}-\d{2}$/u.test(day)||!Number.isFinite(Date.parse(day+"T12:00:00Z"))
  ||new Date(day+"T12:00:00Z").toISOString().slice(0,10)!==day)throw youtubeQuotaFailure();
}
function thresholdsValid(value:unknown):value is number[] {
 return Array.isArray(value)&&value.length>0&&value.length<=10&&value.every((n,i)=>Number.isInteger(n)&&n>0&&n<=100&&(i===0||n>value[i-1]));
}
export function parseYoutubeQuotaConfiguration(raw:string):YoutubeQuotaConfiguration {
 let value:unknown;try{value=JSON.parse(raw);}catch{throw youtubeQuotaFailure();}
 if(!value||typeof value!=="object"||Array.isArray(value))throw youtubeQuotaFailure();
 const input=value as Record<string,unknown>;
 if(Object.keys(input).some(k=>!["projectId","budgets","thresholds"].includes(k))
  ||(input.projectId!==null&&(typeof input.projectId!=="string"||!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u.test(input.projectId))))throw youtubeQuotaFailure();
 const thresholds=input.thresholds??[80,90,100];if(!thresholdsValid(thresholds))throw youtubeQuotaFailure();
 const overrides=input.budgets??{};
 if(!overrides||typeof overrides!=="object"||Array.isArray(overrides)||Object.keys(overrides).some(k=>!YOUTUBE_QUOTA_BUCKETS.includes(k as YoutubeQuotaBucket)))throw youtubeQuotaFailure();
 const budgets:Record<YoutubeQuotaBucket,number|null>={DATA_API:10000,VIDEOS_INSERT:100,SEARCH_LIST:100,ANALYTICS_REQUESTS:null,UPLOAD_TRANSPORT:null};
 const sources:Record<YoutubeQuotaBucket,YoutubeQuotaBudgetSource>={DATA_API:"DOCUMENTED_DEFAULT",VIDEOS_INSERT:"DOCUMENTED_DEFAULT",SEARCH_LIST:"DOCUMENTED_DEFAULT",ANALYTICS_REQUESTS:"UNCONFIGURED",UPLOAD_TRANSPORT:"UNCONFIGURED"};
 for(const [bucket,budget] of Object.entries(overrides)) {
  if(!Number.isSafeInteger(budget)||(budget as number)<1||(budget as number)>1_000_000_000)throw youtubeQuotaFailure();
  budgets[bucket as YoutubeQuotaBucket]=budget as number;sources[bucket as YoutubeQuotaBucket]="OPERATOR_CONFIGURED";
 }
 if(input.projectId===null)for(const bucket of YOUTUBE_QUOTA_BUCKETS){budgets[bucket]=null;sources[bucket]="UNCONFIGURED";}
 return Object.freeze({projectId:input.projectId as string|null,budgets:Object.freeze(budgets),budgetSources:Object.freeze(sources),thresholds:Object.freeze([...thresholds])});
}
export function readYoutubeQuotaConfiguration(env:Readonly<Record<string,string|undefined>>):YoutubeQuotaConfiguration|null {
 const enabled=env.MEDIAPILOT_YOUTUBE_QUOTA_ENABLED;
 if(enabled===undefined||enabled==="0"||enabled==="false")return null;
 if(enabled!=="1"&&enabled!=="true")throw youtubeQuotaFailure();
 if(env.MEDIAPILOT_YOUTUBE_QUOTA_CONFIG===undefined)throw youtubeQuotaFailure();
 return parseYoutubeQuotaConfiguration(env.MEDIAPILOT_YOUTUBE_QUOTA_CONFIG);
}
export function youtubeQuotaBudget(units:number,budget:number|null,thresholds:readonly number[]) {
 if(!Number.isSafeInteger(units)||units<0||!thresholdsValid(thresholds)
  ||(budget!==null&&(!Number.isSafeInteger(budget)||budget<1||budget>1_000_000_000)))throw youtubeQuotaFailure();
 const reachedThresholds=budget===null?[]:thresholds.filter(n=>units>=Math.ceil(budget*n/100));
 return {status:budget===null?"UNCONFIGURED" as const:units>=budget?"EXHAUSTED" as const:reachedThresholds.length?"ALERT" as const:"OK" as const,
  configuredDailyBudget:budget,usedPercent:budget===null?null:units/budget*100,reachedThresholds};
}
/** Observes HTTP transport evidence, never a successful business action or official Cloud usage. */
export class YoutubeQuotaMeter {
 public constructor(private readonly store:YoutubeQuotaStore,private readonly configuration:YoutubeQuotaConfiguration,
  private readonly now:()=>Date=()=>new Date(),private readonly nextRequestId:()=>string=randomUUID){}
 public async observe<T extends {readonly status:number}>(scope:YoutubeQuotaScope|undefined,operation:YoutubeQuotaOperation,send:()=>Promise<T>):Promise<T> {
  assertYoutubeQuotaScope(scope);const requestId=this.nextRequestId();if(!uuid.test(requestId))throw youtubeQuotaFailure();
  const at=this.now(),charge=youtubeQuotaCharge(operation);
  const reserved=await this.store.reserve({workspaceId:scope.workspaceId,channelProfileId:scope.channelProfileId,requestId,
   projectId:this.configuration.projectId,operation,...charge,policyVersion:YOUTUBE_QUOTA_POLICY_VERSION,
   quotaDay:pacificQuotaDay(at),startedAt:at,budget:this.configuration.budgets[charge.bucket],
   budgetSource:this.configuration.budgetSources[charge.bucket],thresholds:this.configuration.thresholds});
  if(reserved!=="RESERVED")throw youtubeQuotaFailure("YOUTUBE_QUOTA_REQUEST_ALREADY_RECORDED");
  let response:T;
  try{response=await send();}
  catch(error){await this.store.finish({workspaceId:scope.workspaceId,channelProfileId:scope.channelProfileId,requestId,outcome:"UNKNOWN",httpStatus:null,finishedAt:this.now()}).catch(()=>undefined);throw error;}
  const valid=Number.isInteger(response.status)&&response.status>=100&&response.status<=599;
  await this.store.finish({workspaceId:scope.workspaceId,channelProfileId:scope.channelProfileId,requestId,
   outcome:valid?"HTTP_RESPONSE":"UNKNOWN",httpStatus:valid?response.status:null,finishedAt:this.now()});
  return response;
 }
}
export function observeYoutubeRequest<T extends {readonly status:number}>(meter:YoutubeQuotaMeter|undefined,scope:YoutubeQuotaScope|undefined,
 operation:YoutubeQuotaOperation,send:()=>Promise<T>):Promise<T> {
 return meter?meter.observe(scope,operation,send):send();
}
