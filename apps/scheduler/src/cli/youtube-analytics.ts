import { resolve } from "node:path";
import { parseSchedulerBooleanEnvironmentFlag } from "../config.js";
import { fileURLToPath } from "node:url";
import { createDatabasePool } from "@mediapilot/db";
import { loadYoutubeTokenKeyRingConfig } from "./youtube-private-upload.js";
import { createYoutubeAnalyticsDailyJob } from "../youtube/youtube-analytics-composition.js";

/** Operational opt-in only; CLI mode flags never grant maintenance authority. */
export function loadYoutubeMaintenanceExecutionAuthorization(environment:NodeJS.ProcessEnv):boolean {
  return parseSchedulerBooleanEnvironmentFlag("MEDIAPILOT_S11_G03_MAINTENANCE_EXECUTION_AUTHORIZED",
    environment.MEDIAPILOT_S11_G03_MAINTENANCE_EXECUTION_AUTHORIZED);
}

export async function runYoutubeAnalyticsCommand(args:readonly string[],signal:AbortSignal,
  createRuntime:(scope:{workspaceId:string;channelProfileId:string;collectEnabled?:boolean;maintenanceExecutionAuthorized:boolean})=>Promise<{
    execute(signal:AbortSignal):Promise<unknown>;run(signal:AbortSignal):Promise<void>;close():Promise<void>;
  }>,environment:NodeJS.ProcessEnv={}):Promise<{status:"COMPLETED"|"FAILED"}>{
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
  if(args.length<2||args.length>4||!uuid.test(args[0]!)||!uuid.test(args[1]!)
    ||(args.slice(2).some(flag=>flag!=="--watch"&&flag!=="--maintenance-only")||new Set(args.slice(2)).size!==args.slice(2).length)||signal.aborted)return {status:"FAILED"};
  let runtime:Awaited<ReturnType<typeof createRuntime>>|undefined;
  try{
    const maintenanceExecutionAuthorized=loadYoutubeMaintenanceExecutionAuthorization(environment);
    if(args.includes("--maintenance-only")&&!maintenanceExecutionAuthorized)return {status:"FAILED"};
    runtime=await createRuntime({workspaceId:args[0]!,channelProfileId:args[1]!,...(args.includes("--maintenance-only")?{collectEnabled:false}:{}),maintenanceExecutionAuthorized});
    if(args.includes("--watch"))await runtime.run(signal);else { const results=await runtime.execute(signal);
      if(Array.isArray(results)&&results.some(r=>r?.status==="FAILED"))return {status:"FAILED"}; }
    return {status:"COMPLETED"};
  }catch{return {status:"FAILED"};}
  finally{try{await runtime?.close();}catch{return {status:"FAILED"};}}
}
async function main(){
  const abort=new AbortController();const stop=()=>abort.abort();
  process.once("SIGINT",stop);process.once("SIGTERM",stop);
  try{
    const result=await runYoutubeAnalyticsCommand(process.argv.slice(2),abort.signal,async scope=>{
      const tokenKeyRing=loadYoutubeTokenKeyRingConfig(process.env);
      const pool=createDatabasePool();
      const job=createYoutubeAnalyticsDailyJob({pool,tokenKeyRing,options:{...scope,batchSize:25}});
      return {execute:(signal:AbortSignal)=>job.execute(signal),run:(signal:AbortSignal)=>job.run(signal),close:()=>pool.end()};
    },process.env);
    process.stdout.write(JSON.stringify(result)+"\n");if(result.status==="FAILED")process.exitCode=1;
  }finally{process.removeListener("SIGINT",stop);process.removeListener("SIGTERM",stop);}
}
if(process.argv[1]!==undefined&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
