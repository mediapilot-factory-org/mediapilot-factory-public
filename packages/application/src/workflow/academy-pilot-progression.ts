import { JobIdentityV1 } from "@mediapilot/domain";
import { isDeepStrictEqual } from "node:util";
import {
  academyPilotInputVersion, academyPilotMandateVersion, academyPilotStepQueue,
  academyPilotWorkflowV1, type AcademyPilotAdmissionPlan,
} from "./academy-pilot-admission.js";
import type { DurableDagQueuedJobV1, DurableStepRunStatus } from "../dag-progression/dag-progression.repository.js";
import type { StepRunJson } from "./step-worker.repository.js";
import { computeWorkflowContentHash } from "./workflow-content-hash.js";

type StepKey = typeof academyPilotWorkflowV1.graph.steps[number]["key"];
export interface AcademyPilotCompletedAttempt {
  readonly id: string;
  readonly jobId: string;
  readonly queueName: string;
  readonly workerId: string;
  readonly status: string;
  readonly attemptNumber: number;
}
export interface AcademyPilotProgressionStep {
  readonly stepRunId: string;
  readonly stepKey: string;
  readonly status: DurableStepRunStatus;
  readonly version: number;
  readonly attemptCount: number;
  readonly completedAttempt: AcademyPilotCompletedAttempt | null;
  readonly outputRef: StepRunJson | null;
}
export interface AcademyPilotProgressionSnapshot {
  readonly workflowRunId: string;
  readonly workspaceId: string;
  readonly channelId: string;
  readonly workflowContentHash: string;
  readonly scope: string;
  readonly currentStage: string;
  readonly workflowStatus: string;
  readonly steps: readonly AcademyPilotProgressionStep[];
}
export interface AcademyPilotArtifactIdentity {
  readonly missionId: string;
  readonly roleId: string;
  readonly executorId: string;
  readonly executionId: string;
  readonly artifactRef: string;
  readonly artifactSha256: string;
}
export type AcademyPilotProgressionDecision =
  | { readonly outcome: "QUEUE_NEXT"; readonly job: DurableDagQueuedJobV1;
      readonly source: AcademyPilotArtifactIdentity;
      readonly rejectedReview: AcademyPilotArtifactIdentity | null }
  | { readonly outcome: "FINISH"; readonly workflowStatus: "SUCCEEDED" | "FAILED";
      readonly skipStepRunIds: readonly string[];
      readonly finalReview: AcademyPilotArtifactIdentity };

const digest = /^[a-f0-9]{64}$/u;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
function invalid(reason: string): never {
  throw new Error("ACADEMY_M0_PROGRESSION_DENIED:" + reason);
}
function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
function jobFor(plan: AcademyPilotAdmissionPlan, index: number): DurableDagQueuedJobV1 {
  const step = plan.stepRuns[index];
  if (!step) return invalid("MISSING_STEP");
  const idempotencyKey = "workflow:" + plan.workflowRunId + ":step:" + step.stepKey;
  return Object.freeze({
    contractVersion: 1, jobType: step.stepKey, stepKey: step.stepKey,
    workspaceId: plan.request.workspaceId, workflowRunId: plan.workflowRunId,
    stepRunId: step.id, resourceId: plan.workflowRunId, attemptNumber: 1,
    correlationId: plan.request.correlationId, idempotencyKey,
    jobId: JobIdentityV1.derive({queueName: academyPilotStepQueue, jobType: step.stepKey,
      stepRunId: step.id, idempotencyKey, attemptNumber: 1}),
  });
}
function readCompleted(plan: AcademyPilotAdmissionPlan, step: AcademyPilotProgressionStep,
  index: number): AcademyPilotArtifactIdentity {
  const expected = plan.stepRuns[index]!;
  const attempt = step.completedAttempt;
  const receipt = step.outputRef;
  if (step.status !== "SUCCEEDED" || step.attemptCount !== 1 || !attempt || !receipt ||
      attempt.status !== "COMPLETED" || attempt.attemptNumber !== 1 ||
      attempt.queueName !== academyPilotStepQueue || attempt.jobId !== jobFor(plan,index).jobId ||
      !uuid.test(attempt.id) || !nonblank(attempt.workerId) ||
      !Number.isSafeInteger(step.version) || step.version < 2 ||
      receipt.schemaVersion !== "specialist-step-receipt.v1" ||
      receipt.missionId !== expected.id || receipt.stepRunId !== expected.id ||
      receipt.workflowRunId !== plan.workflowRunId ||
      receipt.workspaceId !== plan.request.workspaceId || receipt.channelId !== plan.request.channelProfileId ||
      receipt.roleId !== expected.roleId || receipt.executorId !== expected.executorId ||
      receipt.inputVersion !== academyPilotInputVersion || receipt.mandateVersion !== academyPilotMandateVersion ||
      receipt.attemptId !== attempt.id || receipt.leaseOwner !== attempt.workerId ||
      receipt.claimVersion !== step.version - 1 ||
      !nonblank(receipt.executionId) || !nonblank(receipt.artifactRef) ||
      typeof receipt.artifactSha256 !== "string" || !digest.test(receipt.artifactSha256)) {
    return invalid("COMPLETED_RECEIPT_MISMATCH");
  }
  return Object.freeze({missionId: expected.id, roleId: expected.roleId, executorId: expected.executorId,
    executionId: receipt.executionId, artifactRef: receipt.artifactRef, artifactSha256: receipt.artifactSha256});
}
function assertReview(step: AcademyPilotProgressionStep, target: AcademyPilotArtifactIdentity,
  reviewer: AcademyPilotArtifactIdentity): "APPROVE" | "REJECT" {
  const receipt = step.outputRef!;
  if (reviewer.executorId === target.executorId || reviewer.roleId === target.roleId ||
      reviewer.artifactRef === target.artifactRef || reviewer.artifactSha256 === target.artifactSha256 ||
      receipt.reviewedMissionId !== target.missionId || receipt.reviewedRoleId !== target.roleId ||
      receipt.reviewedExecutorId !== target.executorId ||
      receipt.reviewedArtifactSha256 !== target.artifactSha256 ||
      (receipt.reviewVerdict !== "APPROVE" && receipt.reviewVerdict !== "REJECT")) {
    return invalid("INDEPENDENT_REVIEW_MISMATCH");
  }
  return receipt.reviewVerdict;
}

/** Pure Core decision after a completed M0 step, not an orchestration loop.
 * Inputs must be reconstructed from the existing admission and locked durable
 * WorkflowRun/StepRun/JobAttempt rows, never from an HTTP payload or provider.
 * A repository must revalidate authority and atomically apply the decision
 * (including next-job uniqueness and predecessor bindings). No provider calls,
 * state writes or queue publishing here. B5a stays closed.
 */
export function decideAcademyPilotAfterCompletion(plan: AcademyPilotAdmissionPlan,
  snapshot: AcademyPilotProgressionSnapshot): AcademyPilotProgressionDecision {
  const keys = academyPilotWorkflowV1.graph.steps.map(step => step.key);
  const current = keys.indexOf(snapshot.currentStage as StepKey);
  if (plan.scope !== "SPECIALIST_MISSION" || snapshot.scope !== plan.scope ||
      snapshot.workflowRunId !== plan.workflowRunId || snapshot.workspaceId !== plan.request.workspaceId ||
      snapshot.channelId !== plan.request.channelProfileId ||
      snapshot.workflowContentHash !== plan.workflowContentHash ||
      plan.workflowContentHash !== computeWorkflowContentHash(academyPilotWorkflowV1.graph) ||
      snapshot.workflowStatus !== "RUNNING" || current < 0 ||
      snapshot.steps.length !== keys.length || plan.stepRuns.length !== keys.length ||
      new Set(snapshot.steps.map(step => step.stepRunId)).size !== keys.length) return invalid("SCOPE_OR_GRAPH_MISMATCH");
  const [writer,reviewer,corrector,rechecker] = plan.stepRuns;
  if (!writer || !reviewer || !corrector || !rechecker ||
      writer.executorId === reviewer.executorId || writer.executorAuthorizationRef === reviewer.executorAuthorizationRef ||
      writer.executorId !== corrector.executorId || reviewer.executorId !== rechecker.executorId ||
      writer.executorAuthorizationRef !== corrector.executorAuthorizationRef ||
      reviewer.executorAuthorizationRef !== rechecker.executorAuthorizationRef) return invalid("EXECUTOR_BINDING_MISMATCH");
  const ordered = keys.map((key,index) => {
    const matches = snapshot.steps.filter(step => step.stepKey === key);
    const step = matches[0], expected = plan.stepRuns[index];
    if (matches.length !== 1 || !step || !expected || expected.stepKey !== key ||
        expected.id !== step.stepRunId || expected.roleId !== (index%2===0?"PENELOPE":"OSCAR") ||
        (index > current && (step.status !== "BLOCKED" || step.attemptCount !== 0 ||
          step.completedAttempt !== null || step.outputRef !== null))) return invalid("STEP_STATE_MISMATCH");
    return step;
  });
  const receipts = ordered.slice(0,current+1).map((step,index) => readCompleted(plan,step,index));
  if (new Set(receipts.map(r => r.executionId)).size !== receipts.length) return invalid("EXECUTION_REUSE");
  const draft = receipts[0]!;
  if (ordered[0]!.outputRef?.reviewVerdict !== null) return invalid("WRITER_VERDICT");
  const queue = (index:number, source:AcademyPilotArtifactIdentity,
    rejectedReview:AcademyPilotArtifactIdentity|null):AcademyPilotProgressionDecision =>
    Object.freeze({outcome:"QUEUE_NEXT",job:jobFor(plan,index),source,rejectedReview});
  const finish = (status:"SUCCEEDED"|"FAILED", skipStepRunIds:readonly string[],
    finalReview:AcademyPilotArtifactIdentity):AcademyPilotProgressionDecision =>
    Object.freeze({outcome:"FINISH",workflowStatus:status,skipStepRunIds:Object.freeze(skipStepRunIds),finalReview});
  if (current === 0) return queue(1,draft,null);
  const firstReview = receipts[1]!;
  const verdict = assertReview(ordered[1]!,draft,firstReview);
  if (verdict === "APPROVE") {
    if (current !== 1) return invalid("CORRECTION_AFTER_APPROVAL");
    return finish("SUCCEEDED",[ordered[2]!.stepRunId,ordered[3]!.stepRunId],firstReview);
  }
  if (current === 1) return queue(2,draft,firstReview);
  const corrected = receipts[2]!;
  if (!isDeepStrictEqual(ordered[2]!.outputRef?.correctionTarget,{
    workflowRunId:plan.workflowRunId,workspaceId:plan.request.workspaceId,channelId:plan.request.channelProfileId,
    source:draft,rejectedReview:firstReview,
  })) return invalid("CORRECTION_INPUT_MISMATCH");
  if (ordered[2]!.outputRef?.reviewVerdict !== null ||
      corrected.executorId !== draft.executorId || corrected.artifactSha256 === draft.artifactSha256 ||
      corrected.artifactRef === draft.artifactRef) return invalid("CORRECTION_NOT_DISTINCT");
  if (current === 2) return queue(3,corrected,firstReview);
  const lastReview = receipts[3]!;
  if (lastReview.executorId !== firstReview.executorId) return invalid("REVIEWER_MISMATCH");
  return finish(assertReview(ordered[3]!,corrected,lastReview)==="APPROVE"?"SUCCEEDED":"FAILED",[],lastReview);
}
