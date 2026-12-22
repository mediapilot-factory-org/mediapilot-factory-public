import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import test from "node:test";
import { CodexCloudAttestationVerifier, codexCloudExecutionChallenge, type SpecialistStepBinding } from "@mediapilot/application";
import type { Pool } from "pg";
import { PostgresCodexCloudDispatchRepository, PostgresCodexCloudSpecialistExecutor } from "../src/workflow/postgres-codex-cloud-specialist-executor.js";
import { PostgresCodexAcademyTransactionAuthority } from "../src/workflow/postgres-codex-cloud-academy-authority.js";

const repositorySha="a".repeat(40);
function dispatch() {
  const binding:SpecialistStepBinding={
    missionId:randomUUID(),stepRunId:randomUUID(),workflowRunId:randomUUID(),
    workspaceId:randomUUID(),channelId:randomUUID(),attemptId:randomUUID(),claimVersion:2,
    leaseOwner:"fixture-worker",roleId:"PENELOPE",executorId:"codex-cloud:fixture-executor",
    mandateVersion:"mp-agent-mandates-v1",inputVersion:"pilot-m0-v1",
  };
  return {id:randomUUID(),workspace_id:binding.workspaceId,correlation_id:randomUUID(),
    after_summary:{schemaVersion:"codex-cloud.dispatch.v1",binding,repositorySha,challengeSha256:codexCloudExecutionChallenge(binding,repositorySha)}};
}

test("a dispatch selected on a stale snapshot is rechecked under its row lock and the next eligible one is claimed",async()=>{
  const stale=dispatch(), next=dispatch();
  const candidates=[stale,next];
  const claimId=randomUUID();
  const claimed:string[]=[];
  const checked:string[]=[];
  const statements:string[]=[];
  let released=false;
  const client={
    async query(sql:string,params:unknown[]=[]){
      statements.push(sql);
      if(sql==="BEGIN ISOLATION LEVEL READ COMMITTED" || sql==="COMMIT")return {rowCount:null,rows:[]};
      if(sql.includes("FOR UPDATE OF dispatch SKIP LOCKED")){
        const row=candidates.shift();
        return {rowCount:row?1:0,rows:row?[row]:[]};
      }
      if(sql.includes("SELECT 1 FROM audit_logs audit")){
        checked.push(String(params[3]));
        assert.match(sql,/codex-cloud-attestor.*codex-vps-attestor/);
        return {rowCount:params[3]===stale.id?1:0,rows:params[3]===stale.id?[{}]:[]};
      }
      if(sql.includes("SELECT workflow.correlation_id")){
        return {rowCount:1,rows:[{correlation_id:next.correlation_id,expires_at:new Date(Date.now()+60000),now:new Date()}]};
      }
      if(sql.includes("INSERT INTO audit_logs")){
        const summary=params[4] as {dispatchId:string};
        claimed.push(summary.dispatchId);
        return {rowCount:1,rows:[{id:claimId}]};
      }
      throw new Error("Unexpected SQL");
    },
    release(){released=true;},
  };
  const pool={connect:async()=>client} as unknown as Pool;
  const result=await new PostgresCodexCloudDispatchRepository(pool).claimNext();
  assert.equal(result?.dispatchId,next.id);
  assert.equal(result?.claimId,claimId);
  assert.deepEqual(checked,[stale.id,next.id]);
  assert.deepEqual(claimed,[next.id]);
  assert.equal(statements[0],"BEGIN ISOLATION LEVEL READ COMMITTED");
  assert(released);
});

test("a receipt or claim that appeared since discovery is never reissued",async()=>{
  const stale=dispatch();
  let selected=false;
  const client={
    async query(sql:string){
      if(sql==="BEGIN ISOLATION LEVEL READ COMMITTED" || sql==="COMMIT")return {rowCount:null,rows:[]};
      if(sql.includes("FOR UPDATE OF dispatch SKIP LOCKED")){
        if(selected)return {rowCount:0,rows:[]};
        selected=true;
        return {rowCount:1,rows:[stale]};
      }
      if(sql.includes("SELECT 1 FROM audit_logs audit")){
        assert.match(sql,/ACADEMY_M0_CODEX_EXECUTED/);
        return {rowCount:1,rows:[{}]};
      }
      throw new Error("A resolved dispatch must never be inserted again or executed");
    },
    release(){},
  };
  const pool={connect:async()=>client} as unknown as Pool;
  assert.equal(await new PostgresCodexCloudDispatchRepository(pool).claimNext(),null);
});

test("the Cloud dispatcher must not claim a VPS binding and a second provider grant is refused",async()=>{
  const vps=dispatch();
  vps.after_summary.binding={...vps.after_summary.binding,executorId:"codex-vps:fixture-executor"};
  vps.after_summary.schemaVersion="codex-vps.dispatch.v1";
  vps.after_summary.challengeSha256=codexCloudExecutionChallenge(vps.after_summary.binding,repositorySha);
  let claimed=false;
  const client={async query(sql:string,params:unknown[]=[]){
    if(sql==="BEGIN ISOLATION LEVEL READ COMMITTED" || sql==="COMMIT")return {rowCount:null,rows:[]};
    if(sql.includes("FOR UPDATE OF dispatch SKIP LOCKED")){
      assert.match(sql,/left\(dispatch.after_summary#>>/);
      assert.match(sql,/dispatch.after_summary->>'schemaVersion'=\$2/);
      const row=!claimed&&params[0]==="codex-vps:"&&params[1]==="codex-vps.dispatch.v1"?vps:null;
      return {rowCount:row?1:0,rows:row?[row]:[]};
    }
    if(sql.includes("SELECT 1 FROM audit_logs audit"))return {rowCount:0,rows:[]};
    if(sql.includes("SELECT workflow.correlation_id"))return {rowCount:1,rows:[{correlation_id:vps.correlation_id,expires_at:new Date(Date.now()+60000),now:new Date()}]};
    if(sql.includes("INSERT INTO audit_logs")){
      assert.equal(params[1],"codex-vps-attestor");claimed=true;
      return {rowCount:1,rows:[{id:randomUUID()}]};
    }
    throw new Error("Unexpected SQL");
  },release(){}};
  const pool={connect:async()=>client} as unknown as Pool;
  const cloud=new PostgresCodexCloudDispatchRepository(pool),local=new PostgresCodexCloudDispatchRepository(pool,"codex-vps");
  assert.equal(await cloud.claimNext(),null);
  assert.equal((await local.claimNext())?.dispatchId,vps.id);
  assert.equal(await local.claimNext(),null);assert.equal(await cloud.claimNext(),null);
  const forbidden={async load(){throw Error("A conflicting provider must never be selected");}};
  const router=new PostgresCodexAcademyTransactionAuthority(forbidden,forbidden);
  const conflicting={query:async()=>({rowCount:2,rows:[{actor_id:"codex-cloud-attestor"},{actor_id:"codex-vps-attestor"}]})};
  assert.equal(await router.load(conflicting as never,{requestId:randomUUID(),workspaceId:randomUUID(),
    channelProfileId:randomUUID(),requestedBy:randomUUID(),correlationId:randomUUID(),fixtureCase:"A",inputSha256:"b".repeat(64)}),null);
});
test("receipt verification uses the database time of the receipt read, not the earlier claim",async()=>{
  const {binding}=dispatch().after_summary;
  const actualNow=new Date(),earlier=new Date(actualNow.getTime()-2000);
  const {privateKey,publicKey}=generateKeyPairSync("ed25519");
  const threadId=randomUUID();
  const realBinding={...binding,executorId:"codex-cloud:"+threadId};
  const turnId=randomUUID(),artifact=Buffer.from("synthetic receipt");
  const hash=(value:string|Buffer)=>createHash("sha256").update(value).digest("hex");
  const receipt={...realBinding,executionId:"codex-cloud:"+turnId,
    artifactRef:"codex-cloud:"+threadId+":"+turnId,artifactSha256:hash(artifact)};
  const payload=Buffer.from(JSON.stringify({
    schemaVersion:"codex-cloud.academy-execution.v1",binding:realBinding,receipt,artifact:artifact.toString("base64"),
    quotaObservedAt:actualNow.toISOString(),expiresAt:new Date(actualNow.getTime()+60000).toISOString(),
    proof:{threadId,turnId,commandId:randomUUID(),repositorySha,
      challengeSha256:codexCloudExecutionChallenge(realBinding,repositorySha),
      commandOutputSha256:hash("synthetic command"),completedAt:actualNow.toISOString()},
  }));
  const evidence={payload:payload.toString("base64"),signature:sign(null,payload,privateKey).toString("base64")};
  const claim={rowCount:1,rows:[{correlation_id:randomUUID(),expires_at:new Date(actualNow.getTime()+120000),now:earlier}]};
  const client={async query(sql:string){
    if(sql==="BEGIN" || sql==="COMMIT" || sql.includes("pg_advisory_xact_lock"))return {rowCount:null,rows:[]};
    if(sql.includes("SELECT workflow.correlation_id"))return claim;
    if(sql.includes("SELECT id,after_summary FROM audit_logs")){
      assert.match(sql,/ACADEMY_M0_CODEX_DISPATCH_REQUESTED/);
      assert.match(sql,/attemptId/);
      return {rowCount:0,rows:[]};
    }
    if(sql.includes("INSERT INTO audit_logs")){
      assert.match(sql,/RETURNING id/);
      return {rowCount:1,rows:[{id:randomUUID()}]};
    }
    throw new Error("Unexpected SQL");
  },release(){}};
  const pool={connect:async()=>client,async query(sql:string){
    if(sql.includes("SELECT workflow.correlation_id"))return claim;
    if(sql.includes("after_summary->'evidence' AS evidence")){
      assert.match(sql,/clock_timestamp\(\) AS now/);
      return {rowCount:1,rows:[{evidence,now:actualNow}]};
    }
    throw new Error("Unexpected SQL");
  }} as unknown as Pool;
  const executor=new PostgresCodexCloudSpecialistExecutor(pool,
    new CodexCloudAttestationVerifier(publicKey,repositorySha),repositorySha,1);
  assert.deepEqual(await executor.execute(realBinding,new AbortController().signal),receipt);
});
