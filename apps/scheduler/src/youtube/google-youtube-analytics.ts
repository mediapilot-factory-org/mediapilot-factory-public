import { observeAuthorizedYoutubeRequest, type YoutubeAuthorizedDataAccess, type YoutubeQuotaMeter } from "@mediapilot/application";
import {
  analyticsFailure, assertAnalyticsDate, normalizeAnalyticsMetrics, YOUTUBE_ANALYTICS_METRICS,
  type PlatformAnalytics, type YoutubeAnalyticsMetric, type YoutubeAnalyticsValues,
} from "@mediapilot/application";

/** Read-only adapter. Construction performs no network operation. */
export class GoogleYoutubeAnalytics implements PlatformAnalytics {
  public constructor(private readonly fetchImplementation:typeof fetch=fetch,private readonly quotaMeter?:YoutubeQuotaMeter,private readonly authorizedData?:YoutubeAuthorizedDataAccess) {}
  public async collect(input:Parameters<PlatformAnalytics["collect"]>[0]):Promise<YoutubeAnalyticsValues|null> {
    assertAnalyticsDate(input.startDate);assertAnalyticsDate(input.endDate);
    if(!/^UC[A-Za-z0-9_-]{22}$/u.test(input.externalChannelId)||!/^[A-Za-z0-9_-]{11}$/u.test(input.videoId)
      ||input.startDate>input.endDate||typeof input.accessToken!=="string"||input.accessToken.length<1
      ||input.accessToken.length>8192||/[\u0000-\u0020\u007f]/u.test(input.accessToken)||input.signal.aborted)throw analyticsFailure();
    try {
      const url=new URL("https://youtubeanalytics.googleapis.com/v2/reports");
      url.searchParams.set("ids","channel=="+input.externalChannelId);
      url.searchParams.set("filters","video=="+input.videoId);
      url.searchParams.set("startDate",input.startDate);url.searchParams.set("endDate",input.endDate);
      url.searchParams.set("metrics",YOUTUBE_ANALYTICS_METRICS.join(","));url.searchParams.set("maxResults","1");
      const response=await observeAuthorizedYoutubeRequest(this.authorizedData,this.quotaMeter,input.quotaScope,"analytics.reports.query",(ownershipSignal)=>this.fetchImplementation(url,{method:"GET",redirect:"error",
        headers:{authorization:"Bearer "+input.accessToken},signal:AbortSignal.any([input.signal,...(ownershipSignal?[ownershipSignal]:[]),AbortSignal.timeout(30_000)])}));
      if(!response.ok){
        await response.body?.cancel().catch(()=>undefined);
        const code=response.status===401?"YOUTUBE_OAUTH_REAUTH_REQUIRED":response.status===403?"YOUTUBE_ANALYTICS_FORBIDDEN":
          response.status===429?"YOUTUBE_ANALYTICS_RATE_LIMIT":"YOUTUBE_ANALYTICS_UNAVAILABLE";
        throw analyticsFailure(code,response.status===429?"RATE_LIMIT":response.status>=500?"TRANSIENT":"PERMANENT");
      }
      if(!response.body)throw analyticsFailure();
      const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
      try{for(;;){const next=await reader.read();if(next.done)break;size+=next.value.length;
        if(size>65536)throw analyticsFailure();chunks.push(next.value);}}
      finally{await reader.cancel().catch(()=>undefined);}
      const body:unknown=JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if(!body||typeof body!=="object"||!("kind" in body)||body.kind!=="youtubeAnalytics#resultTable"
        ||!("columnHeaders" in body)||!Array.isArray(body.columnHeaders)||body.columnHeaders.length<1
        ||body.columnHeaders.length>YOUTUBE_ANALYTICS_METRICS.length)throw analyticsFailure();
      const keys:YoutubeAnalyticsMetric[]=[];
      for(const header of body.columnHeaders){
        if(!header||typeof header!=="object"||!YOUTUBE_ANALYTICS_METRICS.includes(header.name)
          ||keys.includes(header.name)||header.columnType!=="METRIC"||!["INTEGER","FLOAT"].includes(header.dataType))throw analyticsFailure();
        keys.push(header.name);
      }
      if(!("rows" in body))return null;
      if(!Array.isArray(body.rows)||body.rows.length>1)throw analyticsFailure();
      if(body.rows.length===0)return null;
      const row=body.rows[0];if(!Array.isArray(row)||row.length>keys.length)throw analyticsFailure();
      const values:YoutubeAnalyticsValues={};
      keys.forEach((key,index)=>{values[key]=(row[index]??null) as number|null;});
      normalizeAnalyticsMetrics(values);
      return values;
    }catch(error){
      if(error instanceof Error && "code" in error && typeof error.code==="string"
        && ["YOUTUBE_OAUTH_REAUTH_REQUIRED","YOUTUBE_ANALYTICS_FORBIDDEN","YOUTUBE_ANALYTICS_RATE_LIMIT",
          "YOUTUBE_ANALYTICS_UNAVAILABLE","YOUTUBE_ANALYTICS_INVALID"].includes(error.code))throw analyticsFailure(error.code,error.code==="YOUTUBE_ANALYTICS_RATE_LIMIT"?"RATE_LIMIT":error.code==="YOUTUBE_ANALYTICS_UNAVAILABLE"?"TRANSIENT":"PERMANENT");
      throw analyticsFailure("YOUTUBE_ANALYTICS_UNAVAILABLE","TRANSIENT");
    }
  }
}
