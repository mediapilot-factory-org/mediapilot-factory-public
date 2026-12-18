import { randomUUID, createHash } from "node:crypto";
import type { WorkflowDefinitionGraph } from "@mediapilot/domain";
import type { YoutubeUploadPrivacyStatus } from "./youtube-approved-upload.js";
import { DomainError, youtubeLongformS11PrivateWorkflowV1, youtubeLongformS11UploadWorkflowV2 } from "@mediapilot/domain";
import { PRE_S11_STEP_QUEUE_NAME } from "../production-bootstrap/bootstrap-pre-s11-production.js";
import type { ProductionBootstrapRepository } from "../production-bootstrap/production-bootstrap.repository.js";
import type { ProductionAdmissionGate } from "../production-admission/production-admission.js";
import type { DurableDagProgressionRepository, DurableDagProgressionResult } from "../dag-progression/dag-progression.repository.js";
import type { RecoverPreS11DagProgressionResult } from "../dag-progression/recover-pre-s11-dag-progression.js";
import type { RecoverProductionBootstrapsResult } from "../production-bootstrap/recover-production-bootstraps.js";
import { computeWorkflowContentHash } from "../workflow/workflow-content-hash.js";
import type { StepHandler, StepHandlerInput, StepHandlerResult } from "../workflow/execute-step-job.js";
import { StepExecutionError } from "../workflow/step-retry-policy.js";
import type { YoutubePublicationReconciliation } from "./youtube-publication-reconciliation.js";

export const S11_PRIVATE_WORKFLOW_DEFINITION_ID = "00000000-0000-4000-8000-000000000747";
export const S11_PRIVATE_WORKFLOW_AUTHORITY = Object.freeze({
  definitionId: S11_PRIVATE_WORKFLOW_DEFINITION_ID,
  key: youtubeLongformS11PrivateWorkflowV1.key,
  version: youtubeLongformS11PrivateWorkflowV1.versionNumber,
  contentHash: computeWorkflowContentHash(youtubeLongformS11PrivateWorkflowV1.graph),
  graph: youtubeLongformS11PrivateWorkflowV1.graph,
});
export interface S11WorkflowAuthority {
  readonly definitionId: string; readonly key: string; readonly version: number;
  readonly contentHash: string; readonly graph: WorkflowDefinitionGraph;
}
export const S11_UPLOAD_WORKFLOW_DEFINITION_ID_V2 = "00000000-0000-4000-8000-000000000750";
export const S11_UPLOAD_WORKFLOW_AUTHORITY_V2: S11WorkflowAuthority = Object.freeze({
  definitionId: S11_UPLOAD_WORKFLOW_DEFINITION_ID_V2,
  key: youtubeLongformS11UploadWorkflowV2.key, version: youtubeLongformS11UploadWorkflowV2.versionNumber,
  contentHash: computeWorkflowContentHash(youtubeLongformS11UploadWorkflowV2.graph),
  graph: youtubeLongformS11UploadWorkflowV2.graph,
});
export function resolveS11UploadWorkflowAuthority(version: unknown): S11WorkflowAuthority {
  if (version === undefined || version === "1" || version === 1) return S11_PRIVATE_WORKFLOW_AUTHORITY;
  if (version === "2" || version === 2) return S11_UPLOAD_WORKFLOW_AUTHORITY_V2;
  throw new Error("S11 upload workflow version must be exactly 1 or 2.");
}
export interface S11PrivateUploadTarget {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly storyId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly platformConnectionId: string;
  readonly externalChannelId: string;
  readonly artifactId: string;
  readonly artifactSha256: string;
  readonly privacyStatus: "private";
}
export interface S11PrivateUploadAuthorization extends S11PrivateUploadTarget {
  readonly schemaVersion: "s11-private-upload-authorization.v1";
  readonly authorizedBy: string;
  readonly authorizedAt: string;
  readonly correlationId: string;
  readonly jobId: string;
  readonly authorizationHash: string;
}
export function s11PrivateUploadAuthorizationHash(value: Omit<S11PrivateUploadAuthorization, "authorizationHash">): string {
  return createHash("sha256").update(JSON.stringify([
    value.schemaVersion, value.workspaceId, value.channelProfileId, value.storyId,
    value.productionRunId, value.workflowRunId, value.stepRunId, value.platformConnectionId,
    value.externalChannelId, value.artifactId, value.artifactSha256, value.privacyStatus,
    value.authorizedBy, value.authorizedAt, value.correlationId, value.jobId,
  ])).digest("hex");
}
export interface S11UploadTargetV2 extends Omit<S11PrivateUploadTarget, "privacyStatus"> {
  readonly privacyStatus: YoutubeUploadPrivacyStatus;
  readonly metadataApprovalId: string;
  readonly metadataApprovalHash: string;
  readonly operationConsent: "UPLOAD_EXACT_APPROVED_VIDEO";
  readonly nonPrivateAuthorization: boolean;
}
export interface S11UploadAuthorizationV2 extends S11UploadTargetV2 {
  readonly schemaVersion: "s11-upload-authorization.v2";
  readonly authorizedBy: string; readonly authorizedAt: string;
  readonly correlationId: string; readonly jobId: string; readonly authorizationHash: string;
}
export type S11UploadAuthorization = S11PrivateUploadAuthorization | S11UploadAuthorizationV2;
export function s11UploadAuthorizationHashV2(value: Omit<S11UploadAuthorizationV2, "authorizationHash">): string {
  return createHash("sha256").update(JSON.stringify([
    value.schemaVersion, value.workspaceId, value.channelProfileId, value.storyId,
    value.productionRunId, value.workflowRunId, value.stepRunId, value.platformConnectionId,
    value.externalChannelId, value.artifactId, value.artifactSha256, value.privacyStatus,
    value.metadataApprovalId, value.metadataApprovalHash, value.operationConsent, value.nonPrivateAuthorization,
    value.authorizedBy, value.authorizedAt, value.correlationId, value.jobId,
  ])).digest("hex");
}
export interface S11PrivateUploadAdmissionRepository {
  admit(input: (S11PrivateUploadTarget | S11UploadTargetV2) & Readonly<{ actorId: string; correlationId: string; occurredAt: Date }>): Promise<S11UploadAuthorization>;
  authorizeExecution(input: Readonly<{ workflowRunId: string; stepRunId: string }>): Promise<S11UploadAuthorization>;
}
export class BootstrapS11PrivateProduction {
  public constructor(private readonly repository: ProductionBootstrapRepository, private readonly admission: ProductionAdmissionGate,
    private readonly createId: () => string = randomUUID,
    private readonly authority: S11WorkflowAuthority = S11_PRIVATE_WORKFLOW_AUTHORITY) {}
  public async execute(input: Readonly<{ kickoffReceiptId: string }>) {
    if (input.kickoffReceiptId.trim() === "") throw new DomainError("PRODUCTION_BOOTSTRAP_INVALID", "A durable kickoff receipt is required.");
    await this.admission.assert(input);
    const authority = this.authority;
    return this.repository.bootstrap({
      kickoffReceiptId: input.kickoffReceiptId,
      productionRunId: this.createId(), workflowRunId: this.createId(),
      workflowDefinitionId: authority.definitionId, workflowKey: authority.key,
      workflowVersion: authority.version, workflowContentHash: authority.contentHash,
      workflowGraph: authority.graph, stepQueueName: PRE_S11_STEP_QUEUE_NAME,
      stepRuns: authority.graph.steps.map(step => {
        if (step.maxAttempts === undefined) throw new DomainError("PRODUCTION_BOOTSTRAP_INVALID", "S11 steps require an explicit retry budget.");
        return { id: this.createId(), stepKey: step.key, maxAttempts: step.maxAttempts };
      }),
    });
  }
}
export class RecoverS11PrivateProductionBootstraps {
  public constructor(private readonly repository: ProductionBootstrapRepository, private readonly admission: ProductionAdmissionGate,
    private readonly authority: S11WorkflowAuthority = S11_PRIVATE_WORKFLOW_AUTHORITY) {}
  public async execute(input: Readonly<{ batchSize: number }>): Promise<RecoverProductionBootstrapsResult> {
    assertBatch(input.batchSize);
    const ids = await this.repository.listPendingReceiptIds(this.authority.definitionId===S11_UPLOAD_WORKFLOW_AUTHORITY_V2.definitionId
      ? {...input,includeSuccessors:true} : input);
    const failures: { kickoffReceiptId: string; error: unknown }[] = [];
    let bootstrappedCount = 0;
    for (const kickoffReceiptId of ids) {
      try { await new BootstrapS11PrivateProduction(this.repository, this.admission, randomUUID, this.authority).execute({ kickoffReceiptId }); bootstrappedCount++; }
      catch (error) { failures.push({ kickoffReceiptId, error }); }
    }
    return { selectedCount: ids.length, bootstrappedCount, failures };
  }
}
export class ProgressS11PrivateWorkflow {
  public constructor(private readonly repository: DurableDagProgressionRepository,
    private readonly authority: S11WorkflowAuthority = S11_PRIVATE_WORKFLOW_AUTHORITY) {}
  public execute(input: Readonly<{ workflowRunId: string }>): Promise<DurableDagProgressionResult> {
    const a = this.authority;
    return this.repository.progress({
      workflowRunId: input.workflowRunId, workflowDefinitionId: a.definitionId,
      workflowKey: a.key, workflowVersion: a.version, workflowContentHash: a.contentHash,
      workflowGraph: a.graph, stepQueueName: PRE_S11_STEP_QUEUE_NAME,
    });
  }
}
export class RecoverS11PrivateDagProgression {
  public constructor(private readonly repository: DurableDagProgressionRepository,
    private readonly authorities: readonly S11WorkflowAuthority[] = [S11_PRIVATE_WORKFLOW_AUTHORITY]) {}
  public async execute(input: Readonly<{ batchSize: number }>): Promise<RecoverPreS11DagProgressionResult> {
    assertBatch(input.batchSize);
    const pending: { id: string; authority: S11WorkflowAuthority }[] = [];
    for (const authority of this.authorities) {
      if (pending.length >= input.batchSize) break;
      const ids = await this.repository.listProgressableWorkflowRunIds({ workflowDefinitionId: authority.definitionId, batchSize: input.batchSize - pending.length });
      pending.push(...ids.map(id => ({ id, authority })));
    }
    const failures: { workflowRunId: string; error: unknown }[] = [];
    let queuedJobCount = 0, terminalizedCount = 0, progressedCount = 0;
    for (const { id: workflowRunId, authority } of pending) {
      try {
        const result = await new ProgressS11PrivateWorkflow(this.repository, authority).execute({ workflowRunId });
        queuedJobCount += result.newlyQueuedJobs.length;
        terminalizedCount += result.terminal ? 1 : 0;
        progressedCount += result.newlyQueuedJobs.length || result.terminal ? 1 : 0;
      } catch (error) { failures.push({ workflowRunId, error }); }
    }
    return { selectedCount: pending.length, progressedCount, queuedJobCount, terminalizedCount, failures };
  }
}
function assertBatch(batchSize: number): void {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000) throw new Error("Invalid S11 recovery batch size.");
}
export class S11PrivateUploadStepHandler implements StepHandler {
  public constructor(private readonly admissions: S11PrivateUploadAdmissionRepository,
    private readonly upload: Pick<YoutubePublicationReconciliation, "execute">) {}
  public async execute(input: StepHandlerInput): Promise<StepHandlerResult> {
    const initial = input.stepRun.attemptCount === 1 && input.stepRun.manualRetryCount === 0;
    const confirmedCompletion = input.stepRun.attemptCount === 2 && input.stepRun.manualRetryCount === 1;
    if (input.stepRun.stepKey !== "platform.upload" || (!initial && !confirmedCompletion) || input.stepRun.maxAttempts !== 1) {
      throw new StepExecutionError({ code: "S11_UPLOAD_ADMISSION_INVALID", classification: "PERMANENT", message: "Exact human-authorized upload admission is required." });
    }
    const a = await this.admissions.authorizeExecution({ stepRunId: input.stepRun.id, workflowRunId: input.stepRun.workflowRunId });
    const result = await this.upload.execute({
      workspaceId: a.workspaceId, productionRunId: a.productionRunId,
      platformConnectionId: a.platformConnectionId, stepRunId: a.stepRunId, signal: input.signal,
    });
    return { outputRef: { status: result.status, videoId: result.videoId, privacyStatus: a.privacyStatus } };
  }
}
