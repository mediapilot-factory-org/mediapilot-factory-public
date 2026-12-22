import {
  codexCloudExecutionChallenge, CodexCloudAttestationVerifier,
  type SignedCodexCloudEvidence, type SpecialistExecutionReceipt, type CodexExecutionProvider,
  type SpecialistExecutor, type SpecialistStepBinding,
} from "@mediapilot/application";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";

interface ActiveClaim {
  correlation_id: string;
  expires_at: Date;
  now: Date;
}
async function currentClaim(client: Pick<PoolClient,"query">, binding: SpecialistStepBinding): Promise<ActiveClaim|null> {
  const result=await client.query<ActiveClaim>(
    `SELECT workflow.correlation_id,(step.input_ref->>'admissionExpiresAt')::timestamptz AS expires_at,
      clock_timestamp() AS now FROM step_runs step JOIN workflow_runs workflow ON workflow.id=step.workflow_run_id
      JOIN job_attempts attempt ON attempt.step_run_id=step.id
      WHERE workflow.id=$1 AND workflow.workspace_id=$2 AND workflow.mission_channel_profile_id=$3
        AND workflow.workflow_scope='SPECIALIST_MISSION' AND workflow.status='RUNNING'
        AND workflow.current_stage=step.step_key AND step.id=$4 AND attempt.id=$5
        AND step.status='RUNNING' AND step.lease_owner=$6 AND step.version=$7
        AND step.lease_expires_at>clock_timestamp() AND attempt.status='ACTIVE' AND attempt.worker_id=$6
        AND step.input_ref->>'executorId'=$8 AND step.input_ref->>'roleId'=$9
        AND step.input_ref->>'mandateVersion'=$10 AND step.input_ref->>'inputVersion'=$11`,
    [binding.workflowRunId,binding.workspaceId,binding.channelId,binding.stepRunId,binding.attemptId,
      binding.leaseOwner,binding.claimVersion,binding.executorId,binding.roleId,binding.mandateVersion,binding.inputVersion]);
  const row=result.rows[0];
  return result.rowCount===1 && !!row && row.expires_at instanceof Date && row.now instanceof Date &&
    row.expires_at>row.now ? row : null;
}

/** Durable request/receipt boundary for an authenticated Codex Cloud connector.
 * The connector receives the exact claim and uses its independently
 * authenticated provider access. This worker never holds the provider credential,
 * runs an API fallback, or treats a queued request as completed execution.
 */
export class PostgresCodexCloudSpecialistExecutor implements SpecialistExecutor {
  constructor(private readonly pool:Pick<Pool,"connect"|"query">,
    private readonly verifier:CodexCloudAttestationVerifier, private readonly repositorySha:string,
    private readonly pollIntervalMs=1000) {
    if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs<1 || !/^[a-f0-9]{40}$/u.test(repositorySha)) {
      throw new Error("CODEX_CLOUD_EXECUTOR_CONFIGURATION_INVALID");
    }
  }

  private async request(binding:SpecialistStepBinding):Promise<void> {
    const client=await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        ["codex-cloud-dispatch:"+binding.attemptId]);
      const claim=await currentClaim(client,binding);
      if(!claim) throw new Error("CODEX_CLOUD_CLAIM_UNAVAILABLE");
      const summary={schemaVersion:this.verifier.provider+".dispatch.v1",binding,
        challengeSha256:codexCloudExecutionChallenge(binding,this.repositorySha),repositorySha:this.repositorySha};
      const previous=await client.query<{after_summary:unknown}>(
        `SELECT after_summary FROM audit_logs WHERE workspace_id=$1 AND resource_id=$2
          AND correlation_id=$3 AND actor_type='SYSTEM' AND actor_id='scheduler'
          AND action='ACADEMY_M0_CODEX_DISPATCH_REQUESTED' AND after_summary#>>'{binding,attemptId}'=$4`,
        [binding.workspaceId,binding.stepRunId,claim.correlation_id,binding.attemptId]);
      if(previous.rowCount===0){
        await client.query(
          `INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
            VALUES(gen_random_uuid(),$1,'SYSTEM','scheduler','ACADEMY_M0_CODEX_DISPATCH_REQUESTED','STEP_RUN',$2,$3,$4::jsonb)`,
          [binding.workspaceId,binding.stepRunId,claim.correlation_id,summary]);
      }else if(previous.rowCount!==1 || !isDeepStrictEqual(previous.rows[0]?.after_summary,summary)){
        throw new Error("CODEX_CLOUD_DISPATCH_CONFLICT");
      }
      await client.query("COMMIT");
    }catch(error){
      try{await client.query("ROLLBACK");}catch{ /* retain original error */ }
      throw error;
    }finally{client.release();}
  }

  async execute(binding:SpecialistStepBinding,signal:AbortSignal):Promise<SpecialistExecutionReceipt> {
    signal.throwIfAborted();
    if (!this.verifier.acceptsExecutor(binding.executorId)) throw new Error("CODEX_PROVIDER_BINDING_MISMATCH");
    await this.request(binding);
    // Expiration belongs to the durable admission and existing claim, not an
    // arbitrary provider timer. ExecuteStepJob maintains the actual lease.
    while(!signal.aborted){
      const claim=await currentClaim(this.pool,binding);
      if(!claim) throw new Error("CODEX_CLOUD_CLAIM_EXPIRED");
      const result=await this.pool.query<{evidence:SignedCodexCloudEvidence; now:Date}>(
        `SELECT after_summary->'evidence' AS evidence,clock_timestamp() AS now FROM audit_logs WHERE workspace_id=$1
          AND resource_id=$2 AND correlation_id=$3 AND resource_type='STEP_RUN'
          AND actor_type='SYSTEM' AND actor_id=$4 AND action='ACADEMY_M0_CODEX_EXECUTED'
          AND after_summary->>'attemptId'=$5 LIMIT 2`,
        [binding.workspaceId,binding.stepRunId,claim.correlation_id,this.verifier.issuer,binding.attemptId]);
      if(result.rowCount!==0){
        if(result.rowCount!==1) throw new Error("CODEX_CLOUD_RECEIPT_CONFLICT");
        const row=result.rows[0];
        const signed=row?.evidence;
        let receipt:SpecialistExecutionReceipt;
        try{
          if(!signed || typeof signed.payload!=="string" || signed.payload.length>3*1024*1024) throw new Error();
          receipt=JSON.parse(Buffer.from(signed.payload,"base64").toString("utf8")).receipt;
        }catch{throw new Error("CODEX_CLOUD_RECEIPT_INVALID");}
        // The receipt can commit after the claim lookup. Verify against the
        // database clock of the receipt read, not the earlier claim snapshot.
        if(!receipt || !(row?.now instanceof Date) || !this.verifier.execution(signed,binding,receipt,row.now)) throw new Error("CODEX_CLOUD_RECEIPT_INVALID");
        signal.throwIfAborted();
        return receipt;
      }
      await delay(this.pollIntervalMs,undefined,{signal});
    }
    throw signal.reason;
  }
}
export interface CodexCloudDispatchClaim {
  readonly dispatchId:string;
  readonly claimId:string;
  readonly binding:SpecialistStepBinding;
  readonly challengeSha256:string;
  readonly repositorySha:string;
}

/** Connector-side durable claim. Multiple consumers can drain all eligible
 * requests, but an uncertain external result must be reconciled before another
 * provider turn is started. A claimed request is never silently reissued. */
export class PostgresCodexCloudDispatchRepository {
  constructor(private readonly pool:Pick<Pool,"connect"|"query">,
    private readonly provider:CodexExecutionProvider="codex-cloud") {
    if(provider!=="codex-cloud"&&provider!=="codex-vps")throw new Error("CODEX_PROVIDER_INVALID");
  }

  async claimNext():Promise<CodexCloudDispatchClaim|null>{
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      for(;;){
        const result=await client.query<{id:string; correlation_id:string; workspace_id:string;
          after_summary:{schemaVersion:string;binding:SpecialistStepBinding;challengeSha256:string;repositorySha:string}}>(
          `SELECT dispatch.id,dispatch.correlation_id,dispatch.workspace_id,dispatch.after_summary
            FROM audit_logs dispatch JOIN step_runs step ON step.id::text=dispatch.resource_id
            JOIN workflow_runs workflow ON workflow.id=step.workflow_run_id AND workflow.workspace_id=dispatch.workspace_id
            JOIN job_attempts attempt ON attempt.step_run_id=step.id AND attempt.id::text=dispatch.after_summary#>>'{binding,attemptId}'
            WHERE dispatch.action='ACADEMY_M0_CODEX_DISPATCH_REQUESTED' AND dispatch.actor_type='SYSTEM'
              AND dispatch.actor_id='scheduler' AND dispatch.resource_type='STEP_RUN'
              AND workflow.correlation_id=dispatch.correlation_id AND workflow.workflow_scope='SPECIALIST_MISSION'
              AND workflow.status='RUNNING' AND workflow.current_stage=step.step_key
              AND step.status='RUNNING' AND step.lease_expires_at>clock_timestamp()
              AND step.version::text=dispatch.after_summary#>>'{binding,claimVersion}'
              AND step.lease_owner=dispatch.after_summary#>>'{binding,leaseOwner}'
              AND step.input_ref->>'executorId'=dispatch.after_summary#>>'{binding,executorId}'
              AND left(dispatch.after_summary#>>'{binding,executorId}',length($1::text))=$1
              AND dispatch.after_summary->>'schemaVersion'=$2
              AND attempt.status='ACTIVE' AND attempt.worker_id=step.lease_owner
              AND (step.input_ref->>'admissionExpiresAt')::timestamptz>clock_timestamp()
              AND NOT EXISTS(SELECT 1 FROM audit_logs claimed WHERE claimed.workspace_id=dispatch.workspace_id
                AND claimed.action='ACADEMY_M0_CODEX_DISPATCH_CLAIMED'
                AND claimed.after_summary->>'dispatchId'=dispatch.id::text)
              AND NOT EXISTS(SELECT 1 FROM audit_logs executed WHERE executed.workspace_id=dispatch.workspace_id
                AND executed.resource_id=dispatch.resource_id AND executed.correlation_id=dispatch.correlation_id
                AND executed.actor_type='SYSTEM' AND executed.actor_id IN ('codex-cloud-attestor','codex-vps-attestor')
                AND executed.action='ACADEMY_M0_CODEX_EXECUTED'
                AND executed.after_summary->>'attemptId'=dispatch.after_summary#>>'{binding,attemptId}')
            ORDER BY dispatch.created_at,dispatch.id FOR UPDATE OF dispatch SKIP LOCKED LIMIT 1`,[this.provider+":",this.provider+".dispatch.v1"]);
        const row=result.rows[0];
        if(!row){await client.query("COMMIT");return null;}
        const {binding,challengeSha256,repositorySha}=row.after_summary;
        if(!binding || !binding.executorId.startsWith(this.provider+":") ||
            row.after_summary.schemaVersion!==this.provider+".dispatch.v1")throw new Error("CODEX_CLOUD_DISPATCH_SCOPE_INVALID");
        // SKIP LOCKED only serializes the dispatch row. The original statement
        // snapshot can predate a concurrent claimant's newly inserted audit row.
        // Read it again in a separate READ COMMITTED statement under the lock.
        const existing=await client.query(
          `SELECT 1 FROM audit_logs audit WHERE audit.workspace_id=$1
            AND audit.resource_id=$2 AND audit.correlation_id=$3
            AND audit.actor_type='SYSTEM' AND audit.actor_id IN ('codex-cloud-attestor','codex-vps-attestor')
            AND ((audit.action='ACADEMY_M0_CODEX_DISPATCH_CLAIMED'
              AND audit.after_summary->>'dispatchId'=$4)
              OR (audit.action='ACADEMY_M0_CODEX_EXECUTED'
              AND audit.after_summary->>'attemptId'=$5)) LIMIT 1`,
          [row.workspace_id,binding.stepRunId,row.correlation_id,row.id,binding.attemptId]);
        if(existing.rowCount!==0)continue;
        if(!await currentClaim(client,binding) ||
            challengeSha256!==codexCloudExecutionChallenge(binding,repositorySha)){
          throw new Error("CODEX_CLOUD_DISPATCH_SCOPE_INVALID");
        }
        const claimResult=await client.query<{id:string}>(
          `INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
            VALUES(gen_random_uuid(),$1,'SYSTEM',$2,'ACADEMY_M0_CODEX_DISPATCH_CLAIMED','STEP_RUN',$3,$4,$5::jsonb)
            RETURNING id`,
          [row.workspace_id,this.provider+"-attestor",binding.stepRunId,row.correlation_id,
            {schemaVersion:this.provider+".dispatch-claim.v1",dispatchId:row.id,attemptId:binding.attemptId,challengeSha256}]);
        const claimId=claimResult.rows[0]?.id;
        if(!claimId)throw new Error("CODEX_CLOUD_DISPATCH_CLAIM_FAILED");
        await client.query("COMMIT");
        return {dispatchId:row.id,claimId,binding,challengeSha256,repositorySha};
      }
    }catch(error){
      try{await client.query("ROLLBACK");}catch{ /* retain original error */ }
      throw error;
    }finally{client.release();}
  }
}
