import { isDeepStrictEqual } from "node:util";
import {
  academyExamInputVersion, academyExamVersion, academyPilotStepQueue, academyExamFingerprint,
  decideAcademyExam, prepareAcademyExam, type AcademyExamPlan, type AcademyExamRequest,
  type CodexCloudAttestationVerifier, type SignedCodexCloudEvidence, type CodexCloudExecutionEvidence, type CodexExecutionProvider,
  type SpecialistExecutionReceipt, type SpecialistStepAuthority, type SpecialistStepBinding,
  type StepHandlerInput,
} from "@mediapilot/application";
import type { Pool, PoolClient } from "pg";

type Client = Pick<PoolClient, "query">;
type Step = AcademyExamPlan["steps"][number];
const denied = (reason: string): never => { throw new Error("ACADEMY_EXAM_TRANSACTION_DENIED:" + reason); };

function grant(plan: AcademyExamPlan, provider: CodexExecutionProvider) {
  return {schemaVersion: provider + ".academy-exam-verified.v1", request: plan.request,
    fingerprint: plan.fingerprint, authorityRef: plan.authorityRef, expiresAt: plan.expiresAt,
    workflowContentHash: plan.workflowContentHash,
    steps: plan.steps.map(({id, stepKey, status, maxAttempts, inputRef}) => ({id, stepKey, status, maxAttempts, inputRef}))};
}

interface ReceiptRow {
  evidence: SignedCodexCloudEvidence;
  created_at: Date;
}

export class PostgresAcademyExamRepository implements SpecialistStepAuthority {
  constructor(private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly verifier: CodexCloudAttestationVerifier) {}

  private async transaction<T>(operation: (client: Client) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ }
      throw error;
    } finally { client.release(); }
  }

  private async lock(client: Client, requestId: string) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["academy-exam:" + requestId]);
  }

  private async loadPlan(client: Client, request: AcademyExamRequest, admission: boolean): Promise<AcademyExamPlan> {
    academyExamFingerprint(request);
    const evidence = await client.query<ReceiptRow & {now: Date}>(
      `SELECT after_summary->'evidence' AS evidence,created_at,clock_timestamp() AS now FROM audit_logs
       WHERE workspace_id=$1 AND resource_id=$2 AND correlation_id=$3 AND resource_type='WORKFLOW_RUN'
         AND actor_type='SYSTEM' AND actor_id=$4 AND action='ACADEMY_EXAM_CODEX_AUTHORIZED' LIMIT 2`,
      [request.workspaceId, request.requestId, request.correlationId, this.verifier.issuer]);
    const row = evidence.rows[0];
    if (evidence.rowCount !== 1 || !row) return denied("AUTHORITY_MISSING");
    const authority = this.verifier.examAdmission(row.evidence, request, admission ? row.now : row.created_at);
    const plan = prepareAcademyExam(request, authority, row.now);
    if (!admission) {
      const saved = await client.query<{after_summary: unknown}>(
        `SELECT after_summary FROM audit_logs WHERE workspace_id=$1 AND resource_id=$2 AND correlation_id=$3
          AND resource_type='WORKFLOW_RUN' AND actor_type='SYSTEM' AND actor_id=$4
          AND action='ACADEMY_EXAM_CODEX_ADMISSION_VERIFIED' LIMIT 2`,
        [request.workspaceId, request.requestId, request.correlationId, this.verifier.issuer]);
      if (saved.rowCount !== 1 || !isDeepStrictEqual(saved.rows[0]?.after_summary, grant(plan,this.verifier.provider))) return denied("GRANT_MISMATCH");
    }
    return plan;
  }

  private async insertJob(client: Client, step: Step) {
    await client.query(
      `INSERT INTO job_attempts(id,step_run_id,job_id,queue_name,attempt_number,status,recovery_policy,job_payload)
       VALUES(gen_random_uuid(),$1,$2,$3,1,'QUEUED','RECONCILE_BEFORE_REPLAY',$4::jsonb)`,
      [step.id, step.job.jobId, academyPilotStepQueue, step.job]);
  }

  async admit(request: AcademyExamRequest) {
    return this.transaction(async client => {
      academyExamFingerprint(request);
      await this.lock(client, request.requestId);
      const existing = await client.query("SELECT id FROM workflow_runs WHERE id=$1 FOR UPDATE", [request.requestId]);
      const plan = await this.loadPlan(client, request, existing.rowCount === 0);
      const scope = await client.query(
        `SELECT channel.id FROM channel_profiles channel JOIN workspaces workspace ON workspace.id=channel.workspace_id
         JOIN workspace_memberships membership ON membership.workspace_id=workspace.id
         JOIN users owner ON owner.id=membership.user_id
         WHERE workspace.id=$1 AND channel.id=$2 AND owner.id=$3 AND membership.role='OWNER'
           AND workspace.status='ACTIVE' AND channel.status='ACTIVE' AND owner.status='ACTIVE'
         FOR SHARE OF channel,workspace,membership,owner`,
        [request.workspaceId, request.channelProfileId, request.requestedBy]);
      if (scope.rowCount !== 1) return denied("SCOPE");
      const definition = await client.query<{id: string}>(
        `SELECT id FROM workflow_definitions WHERE key=$1 AND version_number=$2 AND status='PUBLISHED'
           AND content_hash=$3 AND graph=$4::jsonb FOR SHARE`,
        [plan.workflow.key, plan.workflow.versionNumber, plan.workflowContentHash, plan.workflow.graph]);
      const definitionId = definition.rows[0]?.id;
      if (definition.rowCount !== 1 || !definitionId) return denied("DEFINITION");
      if (existing.rowCount !== 0) {
        const replay = await client.query(
          `SELECT run.id FROM workflow_runs run JOIN audit_logs audit ON audit.resource_id=run.id::text
           AND audit.workspace_id=run.workspace_id AND audit.correlation_id=run.correlation_id
           WHERE run.id=$1 AND run.workspace_id=$2 AND run.mission_channel_profile_id=$3
             AND run.workflow_scope='SPECIALIST_MISSION' AND run.workflow_definition_id=$4 AND run.correlation_id=$5
             AND audit.actor_type='USER' AND audit.actor_id=$6 AND audit.action='ACADEMY_EXAM_ADMITTED'
             AND audit.resource_type='WORKFLOW_RUN' AND audit.after_summary=$7::jsonb`,
          [request.requestId, request.workspaceId, request.channelProfileId, definitionId,
            request.correlationId, request.requestedBy, grant(plan,this.verifier.provider)]);
        if (replay.rowCount !== 1) return denied("REPLAY_CONFLICT");
        const steps = await client.query<{id: string; input_ref: unknown}>(
          "SELECT id,input_ref FROM step_runs WHERE workflow_run_id=$1", [request.requestId]);
        if (steps.rowCount !== plan.steps.length || plan.steps.some(step => !steps.rows.some(row =>
          row.id === step.id && isDeepStrictEqual(row.input_ref, step.inputRef)))) return denied("REPLAY_STEPS");
        return {created: false, workflowRunId: request.requestId};
      }
      await client.query(
        `INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
         VALUES(gen_random_uuid(),$1,'SYSTEM',$2,'ACADEMY_EXAM_CODEX_ADMISSION_VERIFIED','WORKFLOW_RUN',$3,$4,$5::jsonb)`,
        [request.workspaceId, this.verifier.issuer, request.requestId, request.correlationId, grant(plan,this.verifier.provider)]);
      await client.query(
        `INSERT INTO workflow_runs(id,workspace_id,workflow_definition_id,production_run_id,status,
           correlation_id,workflow_scope,mission_channel_profile_id)
         VALUES($1,$2,$3,NULL,'PENDING',$4,'SPECIALIST_MISSION',$5)`,
        [request.requestId, request.workspaceId, definitionId, request.correlationId, request.channelProfileId]);
      for (const step of plan.steps) {
        await client.query(
          `INSERT INTO step_runs(id,workflow_run_id,step_key,status,max_attempts,max_manual_retries,input_ref)
           VALUES($1,$2,$3,$4,1,0,$5::jsonb)`, [step.id, request.requestId, step.stepKey, step.status, step.inputRef]);
      }
      await this.insertJob(client, plan.steps[0]!);
      await client.query(
        `INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
         VALUES(gen_random_uuid(),$1,'USER',$2,'ACADEMY_EXAM_ADMITTED','WORKFLOW_RUN',$3,$4,$5::jsonb)`,
        [request.workspaceId, request.requestedBy, request.requestId, request.correlationId, grant(plan,this.verifier.provider)]);
      await client.query("UPDATE workflow_runs SET status='RUNNING',current_stage=$2,started_at=now(),version=version+1 WHERE id=$1",
        [request.requestId, plan.steps[0]!.stepKey]);
      return {created: true, workflowRunId: request.requestId};
    });
  }

  private async signedReceipt(client: Client, binding: SpecialistStepBinding): Promise<CodexCloudExecutionEvidence> {
    const result = await client.query<ReceiptRow>(
      `SELECT audit.after_summary->'evidence' AS evidence,audit.created_at
       FROM audit_logs audit JOIN workflow_runs workflow ON workflow.id=$1 AND workflow.workspace_id=audit.workspace_id
         AND workflow.correlation_id=audit.correlation_id
       WHERE audit.resource_id=$2 AND audit.resource_type='STEP_RUN' AND audit.actor_type='SYSTEM'
         AND audit.actor_id=$3 AND audit.action='ACADEMY_M0_CODEX_EXECUTED'
         AND audit.after_summary->>'attemptId'=$4 LIMIT 2`,
      [binding.workflowRunId, binding.stepRunId, this.verifier.issuer, binding.attemptId]);
    const row = result.rows[0];
    if (result.rowCount !== 1 || !row || row.evidence.payload.length > 3 * 1024 * 1024) return denied("RECEIPT");
    const receipt = JSON.parse(Buffer.from(row.evidence.payload, "base64").toString("utf8")) as CodexCloudExecutionEvidence;
    if (!this.verifier.execution(row.evidence, binding, receipt.receipt, row.created_at)) return denied("RECEIPT_SIGNATURE");
    return receipt;
  }

  private async completed(client: Client, plan: AcademyExamPlan, step: Step) {
    const result = await client.query<{output_ref: Record<string, unknown>; id: string; worker_id: string; version: number}>(
      `SELECT step.output_ref,attempt.id,attempt.worker_id,step.version FROM step_runs step
       JOIN job_attempts attempt ON attempt.step_run_id=step.id AND attempt.id::text=step.output_ref->>'attemptId'
       WHERE step.id=$1 AND step.workflow_run_id=$2 AND step.status='SUCCEEDED' AND step.attempt_count=1
         AND attempt.status='COMPLETED' AND attempt.attempt_number=1 AND attempt.job_id=$3
         AND attempt.queue_name=$4 AND step.input_ref=$5::jsonb AND attempt.job_payload=$6::jsonb`,
      [step.id, plan.request.requestId, step.job.jobId, academyPilotStepQueue, step.inputRef, step.job]);
    const row = result.rows[0];
    if (result.rowCount !== 1 || !row || !row.output_ref) return denied("COMPLETED_ATTEMPT");
    const binding = await this.binding(client, plan, step, row.id, row.worker_id, row.version - 1);
    const evidence = await this.signedReceipt(client, binding);
    const receipt = evidence.receipt;
    if (row.output_ref.artifactSha256 !== receipt.artifactSha256 ||
        row.output_ref.executionId !== receipt.executionId || row.output_ref.artifactRef !== receipt.artifactRef ||
        row.output_ref.executorId !== binding.executorId || row.output_ref.roleId !== binding.roleId ||
        row.output_ref.inputVersion !== academyExamInputVersion) return denied("COMPLETED_RECEIPT");
    return evidence;
  }

  private async binding(client: Client, plan: AcademyExamPlan, step: Step, attemptId: string,
    workerId: string, version: number): Promise<SpecialistStepBinding> {
    const ref = step.inputRef, request = plan.request;
    const base: SpecialistStepBinding = {missionId: step.id, workspaceId: request.workspaceId, channelId: request.channelProfileId,
      workflowRunId: request.requestId, stepRunId: step.id, attemptId, claimVersion: version,
      leaseOwner: workerId, roleId: ref.roleId, mandateVersion: ref.mandateVersion, inputVersion: ref.inputVersion, executorId: ref.executorId};
    if (step.stepKey === "specialist.execute") return base;
    const writer = plan.steps[0]!;
    const evidence = await this.completed(client, plan, writer);
    return {...base, reviewTarget: {missionId: writer.id, workspaceId: request.workspaceId,
      channelId: request.channelProfileId, roleId: writer.inputRef.roleId, executorId: writer.inputRef.executorId,
      artifactSha256: evidence.receipt.artifactSha256}};
  }

  private request(ref: Record<string, unknown>): AcademyExamRequest {
    return {requestId: ref.workflowRunId, workspaceId: ref.workspaceId, channelProfileId: ref.channelId,
      requestedBy: ref.requestedBy, correlationId: ref.correlationId, examId: ref.examId,
      packetSha256: ref.packetSha256} as AcademyExamRequest;
  }

  async resolve(input: StepHandlerInput): Promise<SpecialistStepBinding | null> {
    if (input.signal.aborted || input.stepRun.inputRef?.schemaVersion !== "academy-exam-step-input.v1") return null;
    try {
      const claimed = input.stepRun;
      const request = this.request(claimed.inputRef!);
      const plan = await this.loadPlan(this.pool, request, false);
      const step = plan.steps.find(candidate => candidate.id === claimed.id && candidate.stepKey === claimed.stepKey);
      if (!step || !isDeepStrictEqual(step.inputRef, claimed.inputRef)) return null;
      const fence = await this.pool.query(
        `SELECT step.id FROM step_runs step JOIN workflow_runs run ON run.id=step.workflow_run_id
          JOIN job_attempts attempt ON attempt.step_run_id=step.id
          WHERE step.id=$1 AND run.id=$2 AND run.status='RUNNING' AND run.current_stage=step.step_key
          AND step.status='RUNNING' AND step.version=$3 AND step.lease_owner=$4
          AND step.lease_expires_at>clock_timestamp() AND attempt.id=$5 AND attempt.status='ACTIVE'
          AND attempt.worker_id=$4 AND attempt.job_payload=$6::jsonb`,
        [step.id, request.requestId, claimed.version, claimed.leaseOwner, claimed.jobAttemptId, step.job]);
      if (fence.rowCount !== 1) return null;
      return await this.binding(this.pool, plan, step, claimed.jobAttemptId, claimed.leaseOwner, claimed.version);
    } catch { return null; }
  }

  async verify(binding: SpecialistStepBinding, receipt: SpecialistExecutionReceipt): Promise<boolean> {
    try {
      const evidence = await this.signedReceipt(this.pool, binding);
      return isDeepStrictEqual(receipt, evidence.receipt);
    } catch { return false; }
  }

  /** Progress only existing completed Core attempts. A crash before this call
   * leaves the same completed step eligible for recovery, with no second job. */
  async progress(request: AcademyExamRequest) {
    return this.transaction(async client => {
      await this.lock(client, request.requestId);
      const plan = await this.loadPlan(client, request, false);
      const runs = await client.query<{status: string; current_stage: string}>(
        "SELECT status,current_stage FROM workflow_runs WHERE id=$1 AND workspace_id=$2 FOR UPDATE",
        [request.requestId, request.workspaceId]);
      const run = runs.rows[0];
      if (!run || run.status !== "RUNNING") return {status: "UNCHANGED" as const};
      const index = plan.steps.findIndex(step => step.stepKey === run.current_stage);
      if (index < 0) return denied("STAGE");
      const evidence: CodexCloudExecutionEvidence[] = [];
      for (const step of plan.steps.slice(0, index + 1)) evidence.push(await this.completed(client, plan, step));
      const next = plan.steps[index + 1];
      if (next) {
        const update = await client.query(
          "UPDATE step_runs SET status='QUEUED',version=version+1 WHERE id=$1 AND status='BLOCKED' AND attempt_count=0",
          [next.id]);
        if (update.rowCount !== 1) return denied("NEXT_STEP");
        await this.insertJob(client, next);
        await client.query("UPDATE workflow_runs SET current_stage=$2,version=version+1 WHERE id=$1",
          [request.requestId, next.stepKey]);
        return {status: "QUEUED" as const, job: next.job};
      }
      const candidate = evidence[0]!;
      const assessments = evidence.slice(1).map(assessment => {
        const artifact = JSON.parse(Buffer.from(assessment.artifact, "base64").toString("utf8"));
        if (artifact.academyVersion !== academyExamVersion || artifact.examId !== request.examId ||
            artifact.packetSha256 !== request.packetSha256 ||
            artifact.artifactSha256 !== candidate.receipt.artifactSha256 ||
            assessment.receipt.review?.targetSha256 !== candidate.receipt.artifactSha256 ||
            assessment.receipt.review.targetMissionId !== candidate.binding.missionId)
          return denied("ASSESSMENT_ARTIFACT");
        const quotaRef = "quota:" + candidate.quotaObservedAt;
        const evidenceRefs = ["packet:" + request.packetSha256, "artifact:" + candidate.receipt.artifactSha256,
          "execution:" + candidate.receipt.executionId, "command:" + candidate.proof.commandId,
          quotaRef, "review-command:" + assessment.proof.commandId];
        return {roleId: assessment.binding.roleId, executorId: assessment.binding.executorId,
          artifactSha256: artifact.artifactSha256 as string, rubric: artifact.rubric as unknown,
          verdict: assessment.receipt.review.verdict, evidenceRefs, quotaRef};
      });
      const decision = decideAcademyExam(candidate.receipt.artifactSha256, plan, assessments);
      await client.query(
        `INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
         VALUES(gen_random_uuid(),$1,'SYSTEM','scheduler',$5,'WORKFLOW_RUN',$2,$3,$4::jsonb)`,
        [request.workspaceId, request.requestId, request.correlationId, {examId: request.examId,
          fingerprint: plan.fingerprint, candidateArtifactSha256: candidate.receipt.artifactSha256, decision,
          assessments: evidence.slice(1).map(item => ({roleId: item.binding.roleId, artifactSha256: item.receipt.artifactSha256,
            attemptId: item.binding.attemptId, executionId: item.receipt.executionId}))},
          request.examId.endsWith("-DEMO") ? "ACADEMY_DEMO_GRADED" : "ACADEMY_EXAM_GRADED"]);
      await client.query("UPDATE workflow_runs SET status=$2,finished_at=now(),version=version+1 WHERE id=$1",
        [request.requestId, decision.status === "PASSED" ? "SUCCEEDED" : "FAILED"]);
      return {status: "GRADED" as const, decision};
    });
  }

  async listProgressable(batchSize: number): Promise<readonly AcademyExamRequest[]> {
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100) return denied("RECOVERY_BATCH_SIZE");
    const result = await this.pool.query<{request: AcademyExamRequest}>(
      `SELECT audit.after_summary->'request' AS request FROM workflow_runs run
        JOIN workflow_definitions definition ON definition.id=run.workflow_definition_id
        JOIN step_runs step ON step.workflow_run_id=run.id AND step.step_key=run.current_stage
        JOIN audit_logs audit ON audit.workspace_id=run.workspace_id AND audit.resource_id=run.id::text
          AND audit.correlation_id=run.correlation_id
        WHERE run.workflow_scope='SPECIALIST_MISSION' AND run.status='RUNNING' AND step.status='SUCCEEDED'
          AND definition.key='specialist-mission' AND definition.version_number IN (2,3)
          AND audit.actor_type='USER' AND audit.action='ACADEMY_EXAM_ADMITTED'
          AND left(step.input_ref->>'executorId',length($2::text))=$2
        ORDER BY run.created_at,run.id LIMIT $1`, [batchSize,this.verifier.provider+":"]);
    return result.rows.map(row => row.request);
  }
}
