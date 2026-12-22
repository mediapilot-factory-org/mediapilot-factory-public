import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  academyPilotRequestFingerprint, prepareAcademyPilotAdmission,
  type AcademyPilotAdmissionAuthority, type AcademyPilotAdmissionRequest,
} from "./academy-pilot-admission.js";
import type { SpecialistExecutionReceipt, SpecialistStepBinding } from "./attested-specialist-step-handler.js";
import {
  academyExamFingerprint, prepareAcademyExam,
  type AcademyExamAuthority, type AcademyExamRequest,
} from "../academy/academy-exam.js";

export interface SignedCodexCloudEvidence {
  readonly payload: string;
  readonly signature: string;
}

/** The independent authenticated control-plane issuer must obtain these fields
 * from platform command records, never from an executor's own response. The
 * signing key is not available to the executor or the public repository. */
export interface CodexCloudCommandProof {
  readonly threadId: string;
  readonly turnId: string;
  readonly commandId: string;
  readonly repositorySha: string;
  readonly challengeSha256: string;
  readonly commandOutputSha256: string;
  readonly completedAt: string;
}

export type CodexExecutionProvider = "codex-cloud" | "codex-vps";

export interface CodexCloudAdmissionEvidence {
  readonly schemaVersion: `${CodexExecutionProvider}.academy-admission.v1`;
  readonly authority: AcademyPilotAdmissionAuthority;
  readonly proofs: readonly CodexCloudCommandProof[];
  readonly quotaObservedAt: string;
  readonly expiresAt: string;
}

export interface CodexCloudExecutionEvidence {
  readonly schemaVersion: `${CodexExecutionProvider}.academy-execution.v1`;
  readonly binding: SpecialistStepBinding;
  readonly receipt: SpecialistExecutionReceipt;
  readonly proof: CodexCloudCommandProof;
  readonly artifact: string;
  readonly quotaObservedAt: string;
  readonly expiresAt: string;
}

export interface CodexCloudExamAdmissionEvidence {
  readonly schemaVersion: `${CodexExecutionProvider}.academy-exam-admission.v1`;
  readonly authority: AcademyExamAuthority;
  readonly proofs: readonly CodexCloudCommandProof[];
  readonly quotaObservedAt: string;
  readonly expiresAt: string;
}

const sha256 = /^[a-f0-9]{64}$/u;
const gitSha = /^[a-f0-9]{40}$/u;
const identifier = /^[a-zA-Z0-9._:-]{1,128}$/u;
const maxEvidenceBytes = 2 * 1024 * 1024;
const maximumQuotaAgeMs = 5 * 60 * 1000;
const maximumEnrollmentAgeMs = 60 * 60 * 1000;

function digest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function timestamp(value: unknown): number {
  if (typeof value !== "string") return NaN;
  const n = Date.parse(value);
  return Number.isFinite(n) && new Date(n).toISOString() === value ? n : NaN;
}

function freshQuota(observedAt: string, currentTime: Date): boolean {
  const age = currentTime.getTime() - timestamp(observedAt);
  return age >= 0 && age <= maximumQuotaAgeMs;
}

function validId(value: unknown): value is string {
  return typeof value === "string" && identifier.test(value);
}

function strictBase64(value: unknown, maximum: number): Buffer | null {
  if (typeof value !== "string" || value.length > Math.ceil(maximum / 3) * 4) return null;
  const bytes = Buffer.from(value, "base64");
  return bytes.length <= maximum && bytes.toString("base64") === value ? bytes : null;
}

export function codexCloudExecutorId(threadId: string): string {
  return codexExecutorId("codex-cloud", threadId);
}

export function codexExecutorId(provider: CodexExecutionProvider, threadId: string): string {
  if (!validId(threadId)) throw new Error("CODEX_CLOUD_THREAD_INVALID");
  if (provider !== "codex-cloud" && provider !== "codex-vps") throw new Error("CODEX_PROVIDER_INVALID");
  return provider + ":" + threadId;
}

export function codexCloudAdmissionChallenge(request: AcademyPilotAdmissionRequest,
  roleId: string, executorId: string, repositorySha: string): string {
  return digest(JSON.stringify(["academy-admission.v1", academyPilotRequestFingerprint(request),
    roleId, executorId, repositorySha]));
}

export function codexCloudExamAdmissionChallenge(request: AcademyExamRequest,
  roleId: string, executorId: string, repositorySha: string): string {
  return digest(JSON.stringify(["academy-exam-admission.v1", academyExamFingerprint(request),
    roleId, executorId, repositorySha]));
}

export function codexCloudExecutionChallenge(binding: SpecialistStepBinding, repositorySha: string): string {
  const review = binding.reviewTarget;
  const correction = binding.correctionTarget;
  const artifact = (value: NonNullable<SpecialistStepBinding["correctionTarget"]>["source"]) => ({
    missionId:value.missionId,roleId:value.roleId,executorId:value.executorId,executionId:value.executionId,
    artifactRef:value.artifactRef,artifactSha256:value.artifactSha256,
  });
  const reviewValue = review ? {missionId:review.missionId,workspaceId:review.workspaceId,channelId:review.channelId,
    roleId:review.roleId,executorId:review.executorId,artifactSha256:review.artifactSha256} : null;
  const correctionValue = correction ? {workflowRunId:correction.workflowRunId,workspaceId:correction.workspaceId,
    channelId:correction.channelId,source:artifact(correction.source),rejectedReview:artifact(correction.rejectedReview)} : null;
  return digest(JSON.stringify(["academy-execution.v1", binding.missionId, binding.workspaceId,
    binding.channelId, binding.workflowRunId, binding.stepRunId, binding.attemptId, binding.claimVersion,
    binding.leaseOwner, binding.roleId, binding.mandateVersion, binding.inputVersion, binding.executorId,
    reviewValue, correctionValue, repositorySha]));
}

function validProof(proof: CodexCloudCommandProof, executorId: string, challenge: string,
  repositorySha: string, currentTime: Date, maximumAgeMs: number, provider: CodexExecutionProvider): boolean {
  if (!proof || !validId(proof.threadId) || !validId(proof.turnId) || !validId(proof.commandId)) return false;
  const completed = timestamp(proof.completedAt);
  return codexExecutorId(provider, proof.threadId) === executorId && proof.repositorySha === repositorySha &&
    proof.challengeSha256 === challenge && sha256.test(proof.commandOutputSha256) &&
    completed <= currentTime.getTime() && completed >= currentTime.getTime() - maximumAgeMs;
}

/** Verifies independently signed provider evidence. No network, private key,
 * credentials, self-attestation, or ability to grant a database admission.
 * The issuer must independently verify provider records and included quota. */
export class CodexCloudAttestationVerifier {
  private readonly key: KeyObject;
  constructor(publicKey: string | KeyObject, private readonly repositorySha: string,
    readonly provider: CodexExecutionProvider = "codex-cloud") {
    this.key = typeof publicKey === "string" ? createPublicKey(publicKey) : publicKey;
    if (this.key.type !== "public" || this.key.asymmetricKeyType !== "ed25519" || !gitSha.test(repositorySha) ||
        (provider !== "codex-cloud" && provider !== "codex-vps")) {
      throw new Error("CODEX_CLOUD_TRUST_CONFIGURATION_INVALID");
    }
  }

  get issuer(): string {
    return this.provider + "-attestor";
  }

  acceptsExecutor(executorId: string): boolean {
    return typeof executorId === "string" && executorId.startsWith(this.provider + ":") &&
      validId(executorId.slice(this.provider.length + 1));
  }

  private read<T>(envelope: SignedCodexCloudEvidence, schema: string): T | null {
    if (!envelope) return null;
    const payload = strictBase64(envelope.payload, maxEvidenceBytes);
    const signature = strictBase64(envelope.signature, 64);
    if (!payload || !signature || signature.length !== 64 || !verify(null, payload, this.key, signature)) return null;
    try {
      const value = JSON.parse(payload.toString("utf8"));
      return value?.schemaVersion === schema ? value as T : null;
    } catch { return null; }
  }

  admission(envelope: SignedCodexCloudEvidence, request: AcademyPilotAdmissionRequest,
    now: Date): AcademyPilotAdmissionAuthority | null {
    const evidence = this.read<CodexCloudAdmissionEvidence>(envelope, this.provider + ".academy-admission.v1");
    if (!evidence || !freshQuota(evidence.quotaObservedAt, now) || timestamp(evidence.expiresAt) <= now.getTime() ||
        evidence.expiresAt !== evidence.authority?.expiresAt ||
        !Array.isArray(evidence.proofs) || evidence.proofs.length !== 2) return null;
    try {
      const plan = prepareAcademyPilotAdmission(request, evidence.authority, now);
      const executors = evidence.authority.executors;
      if (new Set(evidence.proofs.map(p => p.threadId)).size !== 2 ||
          new Set(evidence.proofs.map(p => p.commandId)).size !== 2 ||
          new Set(evidence.proofs.map(p => p.turnId)).size !== 2) return null;
      for (const executor of executors) {
        const challenge = codexCloudAdmissionChallenge(request, executor.roleId, executor.executorId, this.repositorySha);
        if (!evidence.proofs.some(proof => validProof(proof, executor.executorId, challenge, this.repositorySha, now, maximumEnrollmentAgeMs, this.provider))) return null;
        if (executor.authorizationRef !== this.provider + ":" + challenge) return null;
      }
      return plan.fingerprint === evidence.authority.requestFingerprint ? evidence.authority : null;
    } catch { return null; }
  }

  examAdmission(envelope: SignedCodexCloudEvidence, request: AcademyExamRequest,
    now: Date): AcademyExamAuthority | null {
    const evidence = this.read<CodexCloudExamAdmissionEvidence>(envelope, this.provider + ".academy-exam-admission.v1");
    if (!evidence || !freshQuota(evidence.quotaObservedAt, now) || timestamp(evidence.expiresAt) <= now.getTime() ||
        evidence.expiresAt !== evidence.authority?.expiresAt || !Array.isArray(evidence.proofs)) return null;
    try {
      const plan = prepareAcademyExam(request, evidence.authority, now);
      const executors = evidence.authority.executors;
      if (evidence.proofs.length !== executors.length ||
          new Set(evidence.proofs.map(p => p.threadId)).size !== executors.length ||
          new Set(evidence.proofs.map(p => p.commandId)).size !== executors.length ||
          new Set(evidence.proofs.map(p => p.turnId)).size !== executors.length) return null;
      for (const executor of executors) {
        const challenge = codexCloudExamAdmissionChallenge(request, executor.roleId, executor.executorId, this.repositorySha);
        if (executor.authorizationRef !== this.provider + ":" + challenge ||
            !evidence.proofs.some(proof => validProof(proof, executor.executorId, challenge, this.repositorySha, now, maximumEnrollmentAgeMs, this.provider))) return null;
      }
      return plan.fingerprint === evidence.authority.requestFingerprint ? evidence.authority : null;
    } catch { return null; }
  }

  execution(envelope: SignedCodexCloudEvidence, binding: SpecialistStepBinding,
    receipt: SpecialistExecutionReceipt, now: Date): boolean {
    const evidence = this.read<CodexCloudExecutionEvidence>(envelope, this.provider + ".academy-execution.v1");
    if (!evidence || !freshQuota(evidence.quotaObservedAt, now) || !(timestamp(evidence.expiresAt) > now.getTime()) ||
        !isDeepStrictEqual(evidence.binding, binding) || !isDeepStrictEqual(evidence.receipt, receipt)) return false;
    const artifact = strictBase64(evidence.artifact, maxEvidenceBytes);
    if (!artifact || artifact.length === 0 || !validProof(evidence.proof, binding.executorId,
        codexCloudExecutionChallenge(binding, this.repositorySha), this.repositorySha, now, maximumQuotaAgeMs, this.provider)) return false;
    return receipt.executionId === this.provider + ":" + evidence.proof.turnId &&
      receipt.artifactRef === this.provider + ":" + evidence.proof.threadId + ":" + evidence.proof.turnId &&
      digest(artifact) === receipt.artifactSha256;
  }
}
