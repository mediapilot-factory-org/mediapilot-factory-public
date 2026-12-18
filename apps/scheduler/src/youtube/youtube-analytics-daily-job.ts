import type { YoutubeAnalyticsDiscovery, YoutubeAnalyticsResult, CollectYoutubeAnalytics } from "@mediapilot/application";
type Executor=Pick<CollectYoutubeAnalytics,"execute">;
export interface YoutubeAnalyticsDailyOptions {
  readonly workspaceId:string; readonly channelProfileId:string; readonly batchSize:number;
  readonly collectEnabled?:boolean;
  readonly maintenanceExecutionAuthorized?:boolean;
}
/** Same bounded, cancellable polling pattern as Scheduler recovery runners; never registered at startup. */
export class YoutubeAnalyticsDailyJob {
  public constructor(private readonly discovery:YoutubeAnalyticsDiscovery,private readonly collector:Executor,
    private readonly options:YoutubeAnalyticsDailyOptions,private readonly now:()=>Date=()=>new Date(),
    private readonly sleep:(ms:number,signal:AbortSignal)=>Promise<void>=sleepWithSignal,private readonly maintain?:(signal:AbortSignal)=>Promise<void>) {
    if(!Number.isSafeInteger(options.batchSize)||options.batchSize<1||options.batchSize>1000)throw new Error("Invalid analytics batch size.");
  }
  public async execute(signal:AbortSignal):Promise<readonly YoutubeAnalyticsResult[]> {
    if(signal.aborted)return [];
    if(this.options.maintenanceExecutionAuthorized===true)await this.maintain?.(signal);
    if(signal.aborted||this.options.collectEnabled===false)return [];
    const captureDate=this.now().toISOString().slice(0,10);
    const candidates=await this.discovery.listEligible({...this.options,captureDate});
    const results:YoutubeAnalyticsResult[]=[];
    for(const candidate of candidates){
      if(signal.aborted)break;
      results.push(await this.collector.execute({...this.options,publicationId:candidate.publicationId,captureDate,signal}));
    }
    return results;
  }
  public async run(signal:AbortSignal):Promise<void> {
    while(!signal.aborted){
      await this.execute(signal);
      if(!signal.aborted)await this.sleep(60_000,signal);
    }
  }
}
function sleepWithSignal(ms:number,signal:AbortSignal):Promise<void>{
  if(signal.aborted)return Promise.resolve();
  return new Promise(resolve=>{
    const finish=()=>{clearTimeout(timer);signal.removeEventListener("abort",finish);resolve();};
    const timer=setTimeout(finish,ms);signal.addEventListener("abort",finish,{once:true});
  });
}
