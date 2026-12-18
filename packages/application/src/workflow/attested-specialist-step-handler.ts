import type { StepHandler, StepHandlerInput, StepHandlerResult } from "./execute-step-job.js";
import { StepExecutionError } from "./step-retry-policy.js";
import type { AcademyPilotArtifactIdentity } from "./academy-pilot-progression.js";
import { isDeepStrictEqual } from "node:util";

export interface SpecialistCorrectionTarget {
  readonly workflowRunId: string;
  readonly workspaceId: string;
  readonly channelId: string;
  readonly source: AcademyPilotArtifactIdentity;
  readonly rejectedReview: AcademyPilotArtifactIdentity;
}

/** Only an authority-loaded binding may admit a specialist execution.
 * No inference from step keys, prompts, or historical job success.
 * This adapter is not registered in the production handler registry yet.
 */
export interface SpecialistStepBinding {
  readonly missionId: string;
  readonly workspaceId: string;
  readonly channelId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly attemptId: string;
  /** Fence the exact claim, including a recovered attempt with the same id. */
  readonly claimVersion: number;
  readonly leaseOwner: string;
  readonly roleId: string;
  readonly mandateVersion: string;
  readonly inputVersion: string;
  readonly executorId: string;
  readonly correctionTarget?: SpecialistCorrectionTarget;
  readonly reviewTarget?: {
    readonly missionId: string;
    readonly workspaceId: string;
    readonly channelId: string;
    readonly roleId: string;
    readonly executorId: string;
    readonly artifactSha256: string;
  };
}

export interface SpecialistExecutionReceipt {
  readonly missionId: string;
  readonly workspaceId: string;
  readonly channelId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly attemptId: string;
  /** Fence the exact claim, including a recovered attempt with the same id. */
  readonly claimVersion: number;
  readonly leaseOwner: string;
  readonly roleId: string;
  readonly mandateVersion: string;
  readonly inputVersion: string;
  readonly executorId: string;
  readonly executionId: string;
  readonly artifactRef: string;
  readonly artifactSha256: string;
  readonly correctionTarget?: SpecialistCorrectionTarget;
  readonly review?: {
    readonly targetMissionId: string;
    readonly targetSha256: string;
    readonly verdict: "APPROVE" | "REJECT";
    readonly rationale: string;
  };
}

/** Implementations must verify the exact authorized identity, scope and
 * actual execution receipt/artifact via trusted infrastructure; merely echoing
 * a model response or providing an always-true verifier is not admissible.
 */
export interface SpecialistStepAuthority {
  resolve(input: StepHandlerInput): Promise<SpecialistStepBinding | null>;
  verify(binding: SpecialistStepBinding, receipt: SpecialistExecutionReceipt): Promise<boolean>;
}

export interface SpecialistExecutor {
  execute(binding: SpecialistStepBinding, signal: AbortSignal): Promise<SpecialistExecutionReceipt>;
}

const sha256 = /^[a-f0-9]{64}$/u;
const identityKeys = [
  "missionId", "workspaceId", "channelId", "workflowRunId", "stepRunId",
  "attemptId", "leaseOwner", "roleId", "mandateVersion", "inputVersion", "executorId",
] as const;

function deny(code: string): never {
  throw new StepExecutionError({
    classification: "PERMANENT",
    code,
    message: "Specialist execution evidence is missing, mismatched, or unauthorized.",
  });
}
function nonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

const artifactKeys = ["missionId","roleId","executorId","executionId","artifactRef","artifactSha256"] as const;
function artifactIdentity(value: AcademyPilotArtifactIdentity): AcademyPilotArtifactIdentity {
  return {missionId:value.missionId,roleId:value.roleId,executorId:value.executorId,
    executionId:value.executionId,artifactRef:value.artifactRef,artifactSha256:value.artifactSha256};
}
function validArtifact(value: AcademyPilotArtifactIdentity | null | undefined): value is AcademyPilotArtifactIdentity {
  return !!value && artifactKeys.every(key=>nonBlank(value[key])) && sha256.test(value.artifactSha256);
}
/** Only the exact original writer may correct a distinct independent rejection.
 * Database authority must still prove both artifact identities and Core audit. */
export function hasValidSpecialistCorrectionTarget(binding: SpecialistStepBinding): boolean {
  const t=binding.correctionTarget;
  return !!t && !binding.reviewTarget && binding.roleId==="PENELOPE" &&
    t.workflowRunId===binding.workflowRunId && t.workspaceId===binding.workspaceId &&
    t.channelId===binding.channelId && validArtifact(t.source) && validArtifact(t.rejectedReview) &&
    t.source.roleId===binding.roleId && t.source.executorId===binding.executorId &&
    t.rejectedReview.roleId==="OSCAR" && t.rejectedReview.executorId!==binding.executorId &&
    t.source.missionId!==binding.missionId && t.rejectedReview.missionId!==binding.missionId &&
    t.source.missionId!==t.rejectedReview.missionId && t.source.executionId!==t.rejectedReview.executionId &&
    t.source.artifactRef!==t.rejectedReview.artifactRef && t.source.artifactSha256!==t.rejectedReview.artifactSha256;
}
function canonicalCorrection(t: SpecialistCorrectionTarget): SpecialistCorrectionTarget {
  return {workflowRunId:t.workflowRunId,workspaceId:t.workspaceId,channelId:t.channelId,
    source:artifactIdentity(t.source),rejectedReview:artifactIdentity(t.rejectedReview)};
}

/** Reuses ExecuteStepJob's durable claim, heartbeat and completion boundary.
 * It only qualifies a receipt; a REJECT verdict is never an approval, and
 * correction admission remains the responsibility of Core.
 */
export class AttestedSpecialistStepHandler implements StepHandler {
  constructor(
    private readonly authority: SpecialistStepAuthority,
    private readonly executor: SpecialistExecutor,
  ) {}

  async execute(input: StepHandlerInput): Promise<StepHandlerResult> {
    const binding = await this.authority.resolve(input);
    if (!binding || identityKeys.some(key => !nonBlank(binding[key])) ||
        binding.workflowRunId !== input.stepRun.workflowRunId ||
        binding.stepRunId !== input.stepRun.id ||
        binding.attemptId !== input.stepRun.jobAttemptId ||
        binding.leaseOwner !== input.stepRun.leaseOwner ||
        !Number.isSafeInteger(binding.claimVersion) || binding.claimVersion < 1 ||
        binding.claimVersion !== input.stepRun.version) {
      return deny("SPECIALIST_BINDING_UNAVAILABLE");
    }
    const correction=binding.correctionTarget;
    if (input.stepRun.stepKey==="specialist.correct" ? !hasValidSpecialistCorrectionTarget(binding) : correction!==undefined) {
      return deny("SPECIALIST_CORRECTION_SCOPE_INVALID");
    }
    const target = binding.reviewTarget;
    if (target && (
      !nonBlank(target.missionId) ||
      !nonBlank(target.roleId) || !nonBlank(target.executorId) ||
      target.missionId === binding.missionId ||
      target.workspaceId !== binding.workspaceId ||
      target.channelId !== binding.channelId ||
      target.roleId === binding.roleId ||
      target.executorId === binding.executorId ||
      typeof target.artifactSha256 !== "string" || !sha256.test(target.artifactSha256)
    )) {
      return deny("SPECIALIST_REVIEW_SCOPE_INVALID");
    }
    if (input.signal.aborted) throw input.signal.reason;
    const receipt = await this.executor.execute(binding, input.signal);
    if (input.signal.aborted) throw input.signal.reason;
    if (!receipt || identityKeys.some(key => receipt[key] !== binding[key]) ||
        receipt.claimVersion !== binding.claimVersion ||
        !nonBlank(receipt.executionId) || !nonBlank(receipt.artifactRef) ||
        typeof receipt.artifactSha256 !== "string" || !sha256.test(receipt.artifactSha256)) {
      return deny("SPECIALIST_RECEIPT_MISMATCH");
    }
    if (correction ? (!isDeepStrictEqual(receipt.correctionTarget,canonicalCorrection(correction)) ||
        receipt.artifactRef===correction.source.artifactRef || receipt.artifactSha256===correction.source.artifactSha256 ||
        receipt.executionId===correction.source.executionId || receipt.executionId===correction.rejectedReview.executionId) :
        receipt.correctionTarget!==undefined) return deny("SPECIALIST_CORRECTION_EVIDENCE_INVALID");
    const review = receipt.review;
    if (target ? (!review || review.targetMissionId !== target.missionId ||
      review.targetSha256 !== target.artifactSha256 ||
      (review.verdict !== "APPROVE" && review.verdict !== "REJECT") ||
      !nonBlank(review.rationale)) : review !== undefined) {
      return deny("SPECIALIST_REVIEW_EVIDENCE_INVALID");
    }
    if (!(await this.authority.verify(binding, receipt))) {
      return deny("SPECIALIST_ATTESTATION_UNVERIFIED");
    }
    if (input.signal.aborted) throw input.signal.reason;
    // Whitelist the durable reference fields, not arbitrary provider output.
    return {
      outputRef: {
        schemaVersion: "specialist-step-receipt.v1",
        missionId: binding.missionId,
        workspaceId: binding.workspaceId,
        channelId: binding.channelId,
        workflowRunId: binding.workflowRunId,
        stepRunId: binding.stepRunId,
        attemptId: binding.attemptId,
        claimVersion: binding.claimVersion,
        leaseOwner: binding.leaseOwner,
        roleId: binding.roleId,
        mandateVersion: binding.mandateVersion,
        inputVersion: binding.inputVersion,
        executorId: binding.executorId,
        executionId: receipt.executionId,
        artifactRef: receipt.artifactRef,
        artifactSha256: receipt.artifactSha256,
        reviewVerdict: review?.verdict ?? null,
        ...(correction ? {correctionTarget:canonicalCorrection(correction)} : {}),
        ...(review && target ? {
          reviewedMissionId: target.missionId,
          reviewedRoleId: target.roleId,
          reviewedExecutorId: target.executorId,
          reviewedArtifactSha256: review.targetSha256,
        } : {}),
      },
    };
  }
}
