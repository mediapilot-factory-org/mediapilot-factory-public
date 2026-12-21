import {
  CodexCloudAttestationVerifier, prepareAcademyPilotAdmission,
  type AcademyPilotAdmissionAuthority, type AcademyPilotAdmissionRequest,
  type SignedCodexCloudEvidence, type SpecialistExecutionReceipt,
  type SpecialistStepAuthority, type SpecialistStepBinding, type StepHandlerInput,
  type AcademyPilotArtifactIdentity,
} from "@mediapilot/application";
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { academyPilotStepInput, type AcademyPilotTransactionAuthority } from "./postgres-academy-pilot-admission.repository.js";

type Client = Pick<PoolClient, "query">;

/** Reuse the same admission and recovery transaction for both provider routes.
 * The chosen provider is derived from the durable issuer record, not from a
 * caller-supplied preference. Conflicting authorization records fail closed. */
export class PostgresCodexAcademyTransactionAuthority implements AcademyPilotTransactionAuthority {
  constructor(private readonly cloud: AcademyPilotTransactionAuthority,
    private readonly vps: AcademyPilotTransactionAuthority) {}

  async load(client: Client, request: AcademyPilotAdmissionRequest): Promise<AcademyPilotAdmissionAuthority | null> {
    const result = await client.query<{actor_id: string}>(
      `SELECT DISTINCT actor_id FROM audit_logs WHERE workspace_id=$1 AND resource_id=$2 AND correlation_id=$3
        AND actor_type='SYSTEM' AND resource_type='WORKFLOW_RUN' AND action='ACADEMY_M0_CODEX_AUTHORIZED'
        AND actor_id IN ('codex-cloud-attestor','codex-vps-attestor')`,
      [request.workspaceId,request.requestId,request.correlationId]);
    if(result.rowCount!==1) return null;
    return (result.rows[0]?.actor_id==="codex-vps-attestor" ? this.vps : this.cloud).load(client,request);
  }
}

/** A private authenticated connector writes independently signed attestations
 * to the existing Core audit journal. A model or HTTP request cannot supply
 * an authority to this adapter. Configuration pins the issuer's public key.
 * Core stores the verified admission in the same transaction as the workflow. */
export class PostgresCodexCloudAcademyAuthority
  implements AcademyPilotTransactionAuthority, SpecialistStepAuthority {
  constructor(private readonly pool: Pick<Pool, "query">,
    private readonly verifier: CodexCloudAttestationVerifier) {}

  private async readAuthority(client: Client, request: AcademyPilotAdmissionRequest):
    Promise<AcademyPilotAdmissionAuthority | null> {
    const result = await client.query<{ evidence: SignedCodexCloudEvidence; now: Date }>(
      `SELECT after_summary->'evidence' AS evidence, clock_timestamp() AS now
       FROM audit_logs WHERE workspace_id=$1 AND resource_id=$2 AND correlation_id=$3
         AND actor_type='SYSTEM' AND actor_id=$4 AND action='ACADEMY_M0_CODEX_AUTHORIZED'
         AND resource_type='WORKFLOW_RUN'
       ORDER BY created_at DESC,id DESC LIMIT 1`,
      [request.workspaceId, request.requestId, request.correlationId, this.verifier.issuer]);
    const row = result.rows[0];
    return row && row.now instanceof Date ? this.verifier.admission(row.evidence,request,row.now) : null;
  }

  async load(client: Client, request: AcademyPilotAdmissionRequest): Promise<AcademyPilotAdmissionAuthority | null> {
    const authority = await this.readAuthority(client,request);
    if (!authority) return null;
    const time = await client.query<{ now: Date }>("SELECT clock_timestamp() AS now");
    const now = time.rows[0]?.now;
    if (!(now instanceof Date)) return null;
    const plan = prepareAcademyPilotAdmission(request,authority,now);
    const summary = {
      schemaVersion: this.verifier.provider + ".academy-verified.v1",
      request: plan.request, fingerprint: plan.fingerprint, authorityRef:plan.authorityRef,
      expiresAt: plan.expiresAt, workflowContentHash:plan.workflowContentHash,
      steps: plan.stepRuns.map(step=>({id:step.id, stepKey:step.stepKey, status:step.status,
        maxAttempts:step.maxAttempts, inputRef:academyPilotStepInput(plan,step)})),
    };
    const previous = await client.query<{ after_summary: unknown }>(
      `SELECT after_summary FROM audit_logs WHERE workspace_id=$1 AND resource_id=$2
         AND correlation_id=$3 AND actor_type='SYSTEM' AND actor_id=$4
         AND action='ACADEMY_M0_CODEX_ADMISSION_VERIFIED' AND resource_type='WORKFLOW_RUN'
       FOR SHARE`,
      [request.workspaceId,request.requestId,request.correlationId,this.verifier.issuer]);
    if (previous.rowCount !== 0) {
      return previous.rowCount === 1 && isDeepStrictEqual(previous.rows[0]?.after_summary,summary) ? authority : null;
    }
    await client.query(
      `INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
       VALUES(gen_random_uuid(),$1,'SYSTEM',$2,'ACADEMY_M0_CODEX_ADMISSION_VERIFIED','WORKFLOW_RUN',$3,$4,$5::jsonb)`,
      [request.workspaceId,this.verifier.issuer,request.requestId,request.correlationId,summary]);
    return authority;
  }

  async resolve(input: StepHandlerInput): Promise<SpecialistStepBinding | null> {
    const step = input.stepRun, ref = step.inputRef;
    if (input.signal.aborted || !ref || ref.scope !== "SPECIALIST_MISSION" || ref.schemaVersion !== "academy-m0-step-input.v1") return null;
    const request = {
      requestId:step.workflowRunId, workspaceId:ref.workspaceId, channelProfileId:ref.channelId,
      requestedBy:ref.requestedBy, correlationId:ref.correlationId, fixtureCase:ref.fixtureCase, inputSha256:ref.inputSha256,
    } as AcademyPilotAdmissionRequest;
    let plan;
    try {
      const authority = await this.readAuthority(this.pool,request);
      const time = await this.pool.query<{now:Date}>("SELECT clock_timestamp() AS now");
      const now = time.rows[0]?.now;
      if (!(now instanceof Date)) return null;
      plan = prepareAcademyPilotAdmission(request,authority,now);
    } catch { return null; }
    const admitted = plan.stepRuns.find(s=>s.id===step.id && s.stepKey===step.stepKey);
    if (!admitted || !isDeepStrictEqual(ref,academyPilotStepInput(plan,admitted))) return null;
    const binding: SpecialistStepBinding = {
      missionId:step.id,stepRunId:step.id,workflowRunId:step.workflowRunId,attemptId:step.jobAttemptId,
      workspaceId:request.workspaceId,channelId:request.channelProfileId,claimVersion:step.version,leaseOwner:step.leaseOwner,
      roleId:admitted.roleId,executorId:admitted.executorId,mandateVersion:String(ref.mandateVersion),inputVersion:String(ref.inputVersion),
    };
    if (step.stepKey === "specialist.execute") return binding;
    // The existing progression audit is the authority for source and rejected
    // review. PostgresSpecialistStepAuthority additionally fences the completed
    // attempts, artifact identities, job payload and current claim.
    const result = await this.pool.query<{source:AcademyPilotArtifactIdentity; rejected_review:AcademyPilotArtifactIdentity|null}>(
      `SELECT after_summary->'decision'->'source' AS source,
        after_summary->'decision'->'rejectedReview' AS rejected_review
       FROM audit_logs WHERE workspace_id=$1 AND resource_id=$2 AND correlation_id=$3
       AND action='ACADEMY_M0_PROGRESSED' AND actor_type='SYSTEM' AND actor_id='scheduler'
       AND after_summary->>'requestFingerprint'=$4
       AND after_summary->'decision'->'job'->>'stepRunId'=$5 LIMIT 2`,
      [request.workspaceId,request.requestId,request.correlationId,plan.fingerprint,step.id]);
    const row = result.rows[0];
    if (result.rowCount!==1 || !row?.source) return null;
    if (step.stepKey==="specialist.correct") return row.rejected_review ? {...binding,correctionTarget:{
      workflowRunId:binding.workflowRunId,workspaceId:binding.workspaceId,channelId:binding.channelId,
      source:row.source,rejectedReview:row.rejected_review,
    }} : null;
    return {...binding, reviewTarget:{missionId:row.source.missionId,workspaceId:binding.workspaceId,
      channelId:binding.channelId,roleId:row.source.roleId,executorId:row.source.executorId,
      artifactSha256:row.source.artifactSha256}};
  }

  async verify(binding: SpecialistStepBinding, receipt: SpecialistExecutionReceipt): Promise<boolean> {
    const result = await this.pool.query<{ evidence:SignedCodexCloudEvidence; now:Date }>(
      `SELECT audit.after_summary->'evidence' AS evidence,clock_timestamp() AS now
       FROM audit_logs audit JOIN workflow_runs workflow
         ON workflow.id=$1 AND workflow.workspace_id=audit.workspace_id AND workflow.correlation_id=audit.correlation_id
       WHERE audit.workspace_id=$2 AND audit.resource_id=$3 AND audit.resource_type='STEP_RUN'
         AND audit.actor_type='SYSTEM' AND audit.actor_id=$4 AND audit.action='ACADEMY_M0_CODEX_EXECUTED'
         AND audit.after_summary->>'attemptId'=$5 LIMIT 2`,
      [binding.workflowRunId,binding.workspaceId,binding.stepRunId,this.verifier.issuer,binding.attemptId]);
    const row = result.rows[0];
    return result.rowCount===1 && !!row && row.now instanceof Date && this.verifier.execution(row.evidence,binding,receipt,row.now);
  }
}
