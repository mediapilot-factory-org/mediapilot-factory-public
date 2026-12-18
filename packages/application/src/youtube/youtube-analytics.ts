import type { YoutubeQuotaScope } from "./youtube-quota.js";
import type { YoutubeAccessTokenCipher } from "./youtube-access-token.js";
import type { YoutubeAccessTokenEnvelopeReader } from "./youtube-private-upload-authority.js";
import { StepExecutionError } from "../workflow/step-retry-policy.js";

export const YOUTUBE_ANALYTICS_REQUIRED_SCOPES = Object.freeze([
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
]);
export const YOUTUBE_ANALYTICS_METRICS = Object.freeze([
  "views","estimatedMinutesWatched","averageViewDuration","averageViewPercentage","likes","comments","subscribersGained",
] as const);
export type YoutubeAnalyticsMetric = typeof YOUTUBE_ANALYTICS_METRICS[number];
export type YoutubeAnalyticsValues = Partial<Record<YoutubeAnalyticsMetric, number | null>>;
export interface PlatformAnalytics {
  collect(input: Readonly<{
    externalChannelId: string; videoId: string; accessToken: string;
    startDate: string; endDate: string; signal: AbortSignal; quotaScope?: YoutubeQuotaScope | undefined;
  }>): Promise<YoutubeAnalyticsValues | null>;
}
export interface AnalyticsMetrics {
  readonly views: number | null;
  readonly watchTimeMinutes: number | null;
  readonly averageViewDurationSeconds: number | null;
  readonly averageViewPercentage: number | null;
  readonly likes: number | null;
  readonly comments: number | null;
  readonly subscribersGained: number | null;
  readonly impressions: null;
  readonly ctr: null;
  readonly estimatedRevenueMinor: null;
}
export interface AnalyticsSnapshotData {
  readonly schemaVersion: "youtube-analytics-snapshot.v1";
  readonly capturedAt: string;
  readonly window: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly coverage: "PROVIDER_AVAILABLE";
  readonly availability: "COLLECTED" | "PARTIAL" | "NO_DATA";
  readonly metrics: AnalyticsMetrics;
}
export interface YoutubeAnalyticsTarget {
  readonly workspaceId: string; readonly channelProfileId: string; readonly publicationId: string;
  readonly platformConnectionId: string; readonly externalChannelId: string; readonly videoId: string;
  readonly confirmedAt: Date;
}
export interface YoutubeAnalyticsCapture {
  readonly workspaceId: string; readonly channelProfileId: string; readonly publicationId: string;
  readonly captureDate: string; readonly signal: AbortSignal;
}
export interface YoutubeAnalyticsResult {
  readonly status: "COLLECTED" | "PARTIAL" | "NO_DATA" | "FAILED" | "NOT_ELIGIBLE" | "BUSY";
  readonly snapshotId?: string;
  readonly errorCode?: string;
}
export interface YoutubeAnalyticsDiscovery {
  listEligible(input: Readonly<{
    workspaceId: string; channelProfileId: string; captureDate: string; batchSize: number;
  }>): Promise<readonly YoutubeAnalyticsTarget[]>;
}
export interface YoutubeAnalyticsStore extends YoutubeAnalyticsDiscovery {
  withCollection(input: YoutubeAnalyticsCapture,
    collect: (target: YoutubeAnalyticsTarget, ownershipSignal: AbortSignal) => Promise<AnalyticsSnapshotData>,
  ): Promise<YoutubeAnalyticsResult>;
}
export function analyticsFailure(code = "YOUTUBE_ANALYTICS_INVALID", classification: "PERMANENT" | "TRANSIENT" | "RATE_LIMIT" = "PERMANENT"): StepExecutionError {
  return new StepExecutionError({code,classification:classification==="RATE_LIMIT"?"TRANSIENT":classification,message:"YouTube analytics collection is unavailable."});
}
export function assertAnalyticsDate(value: string): void {
  if(typeof value!=="string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)
    || !Number.isFinite(Date.parse(value+"T00:00:00Z"))
    || new Date(value+"T00:00:00Z").toISOString().slice(0,10)!==value) throw analyticsFailure();
}
export function pacificDate(value: Date): string {
  if(!Number.isFinite(value.getTime())) throw analyticsFailure();
  const parts=new Intl.DateTimeFormat("en-US",{timeZone:"America/Los_Angeles",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(value);
  const get=(type:string)=>parts.find(p=>p.type===type)!.value;
  return get("year")+"-"+get("month")+"-"+get("day");
}
export function analyticsPeriod(captureDate: string, confirmedAt: Date) {
  assertAnalyticsDate(captureDate);
  const end=new Date(captureDate+"T00:00:00Z");end.setUTCDate(end.getUTCDate()-2);
  return {startDate:pacificDate(confirmedAt),endDate:end.toISOString().slice(0,10)};
}
export function normalizeAnalyticsMetrics(value: YoutubeAnalyticsValues | null): AnalyticsMetrics {
  if(value!==null && (typeof value!=="object" || Array.isArray(value)
    || Object.keys(value).some(k=>!YOUTUBE_ANALYTICS_METRICS.includes(k as YoutubeAnalyticsMetric)))) throw analyticsFailure();
  const get=(key:YoutubeAnalyticsMetric):number|null=>{
    const v=value?.[key];if(v===undefined||v===null)return null;
    const count=["views","likes","comments","subscribersGained"].includes(key);
    if(typeof v!=="number" || !Number.isFinite(v) || v<0 || v>Number.MAX_SAFE_INTEGER
      || (count&&!Number.isSafeInteger(v)))throw analyticsFailure();
    return v;
  };
  return Object.freeze({views:get("views"),watchTimeMinutes:get("estimatedMinutesWatched"),
    averageViewDurationSeconds:get("averageViewDuration"),averageViewPercentage:get("averageViewPercentage"),
    likes:get("likes"),comments:get("comments"),subscribersGained:get("subscribersGained"),
    impressions:null,ctr:null,estimatedRevenueMinor:null});
}
export class CollectYoutubeAnalytics {
  public constructor(private readonly store:YoutubeAnalyticsStore,
    private readonly tokens:YoutubeAccessTokenEnvelopeReader,
    private readonly cipher:Pick<YoutubeAccessTokenCipher,"decrypt">,
    private readonly provider:PlatformAnalytics,private readonly now:()=>Date=()=>new Date()) {}
  public async execute(input:YoutubeAnalyticsCapture):Promise<YoutubeAnalyticsResult> {
    assertAnalyticsDate(input.captureDate);
    if([input.workspaceId,input.channelProfileId,input.publicationId].some(v=>typeof v!=="string"||! /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(v))
      || input.captureDate>this.now().toISOString().slice(0,10) || input.signal.aborted)throw analyticsFailure();
    return this.store.withCollection(input,async(target,ownershipSignal)=>{
      const signal=ownershipSignal?AbortSignal.any([input.signal,ownershipSignal]):input.signal;
      const occurredAt=this.now();
      if(signal.aborted || target.workspaceId!==input.workspaceId || target.channelProfileId!==input.channelProfileId
        || target.publicationId!==input.publicationId)throw analyticsFailure();
      const period=analyticsPeriod(input.captureDate,target.confirmedAt);
      if(period.startDate>period.endDate)throw analyticsFailure();
      const token=await this.tokens.findActive({workspaceId:target.workspaceId,platformConnectionId:target.platformConnectionId,
        expectedExternalChannelId:target.externalChannelId,occurredAt});
      if(!token || token.platformConnectionId!==target.platformConnectionId || token.tokenExpiresAt<=occurredAt)
        throw analyticsFailure("YOUTUBE_OAUTH_REAUTH_REQUIRED");
      const accessToken=this.cipher.decrypt(token.encryptedAccessToken);
      let values:YoutubeAnalyticsValues|null;
      try { values=await this.provider.collect({...period,externalChannelId:target.externalChannelId,videoId:target.videoId,accessToken,signal,quotaScope:{workspaceId:target.workspaceId,channelProfileId:target.channelProfileId,platformConnectionId:target.platformConnectionId,analyticsPublicationId:target.publicationId}}); }
      catch(error) {
        if(error instanceof StepExecutionError && error.code==="YOUTUBE_OAUTH_REAUTH_REQUIRED")
          await this.tokens.markReauthRequired?.({workspaceId:target.workspaceId,platformConnectionId:target.platformConnectionId,
            encryptedAccessToken:token.encryptedAccessToken,occurredAt:this.now()});
        throw error;
      }
      const metrics=normalizeAnalyticsMetrics(values);
      const availability=values===null?"NO_DATA":YOUTUBE_ANALYTICS_METRICS.every(k=>values[k]!==undefined&&values[k]!==null)?"COLLECTED":"PARTIAL";
      return Object.freeze({schemaVersion:"youtube-analytics-snapshot.v1",capturedAt:this.now().toISOString(),
        window:"PERIOD:"+period.startDate+"/"+period.endDate,periodStart:period.startDate,periodEnd:period.endDate,
        coverage:"PROVIDER_AVAILABLE",availability,metrics});
    });
  }
}
