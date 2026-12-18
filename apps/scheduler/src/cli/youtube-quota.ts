import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertYoutubeQuotaDay, assertYoutubeQuotaScope, pacificQuotaDay, parseYoutubeQuotaConfiguration, readYoutubeQuotaConfiguration, type YoutubeQuotaScope } from "@mediapilot/application";
import { createDatabasePool, PostgresYoutubeQuotaStore } from "@mediapilot/db";

/** Read-only operator report. No token, HTTP client, worker or activation is constructed. */
export async function runYoutubeQuotaCommand(args:readonly string[],
 createRuntime:()=>Promise<{report(input:{scope:YoutubeQuotaScope;quotaDay:string}):Promise<unknown>;close():Promise<void>}>,
 now:()=>Date=()=>new Date()):Promise<{status:"COMPLETED";report:unknown}|{status:"FAILED"}>{
 let runtime:Awaited<ReturnType<typeof createRuntime>>|undefined;
 try{
  if(args.length<2||args.length>3)return {status:"FAILED"};
  const scope={workspaceId:args[0]!,channelProfileId:args[1]!};assertYoutubeQuotaScope(scope);
  const quotaDay=args[2]??pacificQuotaDay(now());assertYoutubeQuotaDay(quotaDay);
  runtime=await createRuntime();
  return {status:"COMPLETED",report:await runtime.report({scope,quotaDay})};
 }catch{return {status:"FAILED"};}
 finally{try{await runtime?.close();}catch{return {status:"FAILED"};}}
}
async function main(){
 const result=await runYoutubeQuotaCommand(process.argv.slice(2),async()=>{
  const configuration=parseYoutubeQuotaConfiguration(process.env.MEDIAPILOT_YOUTUBE_QUOTA_CONFIG || '{"projectId":null}');
  const meterEnabled=readYoutubeQuotaConfiguration(process.env)!==null;
  const pool=createDatabasePool();const store=new PostgresYoutubeQuotaStore(pool);
  return {report:async(input:{scope:YoutubeQuotaScope;quotaDay:string})=>({...await store.report({...input,configuration}),meterEnabled}),
   close:()=>pool.end()};
 });
 process.stdout.write(JSON.stringify(result)+"\n");if(result.status==="FAILED")process.exitCode=1;
}
if(process.argv[1]!==undefined&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
