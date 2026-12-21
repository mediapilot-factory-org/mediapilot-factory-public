import { createHash } from "node:crypto";
import { assertWorkflowDefinitionIsValid, JobIdentityV1, type WorkflowDefinition } from "@mediapilot/domain";
import { checkAcademyRubricV1 } from "./academy-rubric.js";
import { computeWorkflowContentHash } from "../workflow/workflow-content-hash.js";
import { academyPilotMandateVersion, academyPilotStepQueue } from "../workflow/academy-pilot-admission.js";

export const academyExamVersion = "academy-v1.0.0";
export const academyExamInputVersion = "academy-exam-v1";
export const academyExamPassingHundredths = 9500;
const examReviewers = {
  PENELOPE: ["OSCAR"],
  OSCAR: ["ATHENA", "EDITORIAL_EVALUATOR"],
  ORPHEE: ["JUSTICE"],
  JUSTICE: ["ATHENA", "AUDIOVISUAL_EVALUATOR"],
  CLIO: ["OSCAR"],
  HERODOTE: ["OSCAR"],
  STELLA: ["JUSTICE"],
  HERMES: ["JUSTICE"],
  HEPHAISTOS: ["JUSTICE"],
  IRIS: ["OSCAR", "EDITORIAL_EVALUATOR"],
  MARCUS: ["ATHENA", "OPERATIONS_EVALUATOR"],
  APOLLO: ["ATHENA"],
  // The owner's production authority remains human. These are distinct
  // pedagogical assessors for the supervisor's official examination.
  ATHENA: ["GOVERNANCE_EVALUATOR", "OPERATIONS_EVALUATOR"],
} as const;
export type AcademyExamCandidate = keyof typeof examReviewers;
export type AcademyExamId = `${AcademyExamCandidate}-${"A" | "B" | "DEMO"}`;
export type AcademyExamRole = AcademyExamCandidate | (typeof examReviewers)[AcademyExamCandidate][number];
export interface AcademyExamRequest {
  readonly requestId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly requestedBy: string;
  readonly correlationId: string;
  readonly examId: AcademyExamId;
  readonly packetSha256: string;
}

export interface AcademyExamExecutor {
  readonly roleId: AcademyExamRole;
  readonly executorId: string;
  readonly authorizationRef: string;
  readonly billingMode: "INCLUDED_QUOTA";
  readonly additionalBudgetMicros: 0;
  readonly quotaAvailable: true;
  readonly paidFallbackAllowed: false;
}

export interface AcademyExamAuthority {
  readonly requestFingerprint: string;
  readonly ownerAuthorized: true;
  readonly isolatedPedagogicalContext: true;
  readonly academyVersion: typeof academyExamVersion;
  readonly expiresAt: string;
  readonly authorityRef: string;
  readonly executors: readonly AcademyExamExecutor[];
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const sha = /^[a-f0-9]{64}$/u;
const id = /^[A-Za-z0-9._:-]{1,128}$/u;
const examIds = (Object.keys(examReviewers) as AcademyExamCandidate[]).flatMap(role => [ `${role}-A`, `${role}-B`, `${role}-DEMO` ] as const);
const stepKeys = ["specialist.execute", "specialist.review", "specialist.recheck"] as const;

function deny(reason: string): never {
  throw new Error("ACADEMY_EXAM_DENIED:" + reason);
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function academyExamRoles(examId: AcademyExamId): readonly AcademyExamRole[] {
  if (!examIds.includes(examId)) return deny("EXAM_ID");
  const candidate = examId.slice(0, examId.lastIndexOf("-")) as AcademyExamCandidate;
  return [candidate, ...examReviewers[candidate]];
}

export function academyExamFingerprint(request: AcademyExamRequest): string {
  if (!request || !examIds.includes(request.examId) || !sha.test(request.packetSha256) ||
      ![request.requestId, request.workspaceId, request.channelProfileId, request.requestedBy, request.correlationId]
        .every(value => typeof value === "string" && uuid.test(value))) return deny("REQUEST");
  return digest([academyExamInputVersion, academyExamVersion, academyPilotMandateVersion,
    request.requestId, request.workspaceId, request.channelProfileId, request.requestedBy,
    request.correlationId, request.examId, request.packetSha256]);
}

function stepId(requestId: string, key: string): string {
  const b = Buffer.from(digest([academyExamInputVersion, requestId, key]).slice(0, 32), "hex");
  b[6] = (b[6]! & 15) | 128;
  b[8] = (b[8]! & 63) | 128;
  const h = b.toString("hex");
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-");
}

export function prepareAcademyExam(request: AcademyExamRequest, authority: AcademyExamAuthority | null, now: Date) {
  const fingerprint = academyExamFingerprint(request);
  const roles = academyExamRoles(request.examId);
  const expiry = Date.parse(authority?.expiresAt ?? "");
  if (!authority || authority.requestFingerprint !== fingerprint ||
      authority.ownerAuthorized !== true || authority.isolatedPedagogicalContext !== true ||
      authority.academyVersion !== academyExamVersion || !id.test(authority.authorityRef) ||
      !Number.isFinite(now.getTime()) || !Number.isFinite(expiry) ||
      new Date(expiry).toISOString() !== authority.expiresAt || expiry <= now.getTime() ||
      authority.executors.length !== roles.length) return deny("AUTHORITY");
  const executors = roles.map(role => {
    const matches = authority.executors.filter(executor => executor.roleId === role);
    const executor = matches[0];
    if (matches.length !== 1 || !executor || !id.test(executor.executorId) ||
        !id.test(executor.authorizationRef) || executor.billingMode !== "INCLUDED_QUOTA" ||
        executor.additionalBudgetMicros !== 0 || executor.quotaAvailable !== true ||
        executor.paidFallbackAllowed !== false) return deny("EXECUTOR");
    return executor;
  });
  if (new Set(executors.map(executor => executor.executorId)).size !== roles.length ||
      new Set(executors.map(executor => executor.authorizationRef)).size !== roles.length) return deny("INDEPENDENCE");
  const workflow = {
    key: "specialist-mission", versionNumber: roles.length === 2 ? 2 : 3, status: "PUBLISHED",
    graph: { steps: roles.map((_, index) => ({
      order: index + 1, key: stepKeys[index]!, kind: "ASYNC",
      dependencies: index === 0 ? [] : [stepKeys[index - 1]!],
      expectedOutput: index === 0 ? "Attested official exam delivery" : "Independent official exam assessment",
      maxAttempts: 1,
    })) },
  } as const satisfies WorkflowDefinition;
  assertWorkflowDefinitionIsValid(workflow);
  const workflowContentHash = computeWorkflowContentHash(workflow.graph);
  const steps = executors.map((executor, index) => {
    const key = stepKeys[index]!;
    const stepRunId = stepId(request.requestId, key);
    const idempotencyKey = "workflow:" + request.requestId + ":step:" + key;
    const job = {
      contractVersion: 1 as const, jobType: key, stepKey: key, workspaceId: request.workspaceId,
      workflowRunId: request.requestId, stepRunId, resourceId: request.requestId, attemptNumber: 1,
      correlationId: request.correlationId, idempotencyKey,
      jobId: JobIdentityV1.derive({queueName: academyPilotStepQueue, jobType: key, stepRunId, idempotencyKey, attemptNumber: 1}),
    };
    const inputRef = {
      schemaVersion: "academy-exam-step-input.v1", scope: "SPECIALIST_MISSION",
      missionId: stepRunId, workflowRunId: request.requestId, stepRunId, stepKey: key,
      workspaceId: request.workspaceId, channelId: request.channelProfileId,
      requestedBy: request.requestedBy, correlationId: request.correlationId,
      examId: request.examId, packetSha256: request.packetSha256, academyVersion: academyExamVersion,
      requestFingerprint: fingerprint, workflowContentHash, roleId: executor.roleId,
      executorId: executor.executorId, mandateVersion: academyPilotMandateVersion,
      inputVersion: academyExamInputVersion, authorityRef: authority.authorityRef,
      executorAuthorizationRef: executor.authorizationRef, admissionExpiresAt: authority.expiresAt,
      additionalBudgetMicros: 0, billingMode: "INCLUDED_QUOTA", paidFallbackAllowed: false,
    };
    return {id: stepRunId, stepKey: key, status: index === 0 ? "QUEUED" as const : "BLOCKED" as const,
      maxAttempts: 1, inputRef, job};
  });
  return {request, fingerprint, workflow, workflowContentHash, authorityRef: authority.authorityRef,
    expiresAt: authority.expiresAt, steps};
}

export type AcademyExamPlan = ReturnType<typeof prepareAcademyExam>;

/** Grade an exact completed artifact after the trusted provider evidence has been
 * verified. Each required evaluator must supply a complete rubric. A lower
 * independent grade cannot be hidden by averaging it with another grade. */
export function decideAcademyExam(artifactSha256: string, plan: AcademyExamPlan,
  assessments: readonly {roleId: string; executorId: string; artifactSha256: string; rubric: unknown;
    evidenceRefs: readonly string[]; quotaRef: string; verdict: "APPROVE" | "REJECT"}[]) {
  if (!sha.test(artifactSha256) || assessments.length !== plan.steps.length - 1) return deny("ASSESSMENTS");
  const scores = plan.steps.slice(1).map(step => {
    const matches = assessments.filter(assessment => assessment.roleId === step.inputRef.roleId);
    const assessment = matches[0];
    if (matches.length !== 1 || !assessment || assessment.executorId !== step.inputRef.executorId ||
        assessment.artifactSha256 !== artifactSha256) return deny("ASSESSMENT_BINDING");
    const checked = checkAcademyRubricV1(assessment.rubric);
    if (checked.status === "STRUCTURALLY_COMPLETE") {
      const rubric = assessment.rubric as {criteria: {evidenceRefs: string[]}[];
        costEvidence: {kind: string; reference: string}};
      const trusted = new Set(assessment.evidenceRefs);
      const refs = rubric.criteria.flatMap(item => item.evidenceRefs);
      if (!trusted.has(assessment.quotaRef) || refs.some(ref => !trusted.has(ref)) ||
          rubric.costEvidence?.kind !== "MEASURED" || rubric.costEvidence.reference !== assessment.quotaRef)
        return {roleId: assessment.roleId, status: "INCOMPLETE" as const, scoreHundredths: null};
      if ((checked.scoreHundredths >= academyExamPassingHundredths) !== (assessment.verdict === "APPROVE"))
        return {roleId: assessment.roleId, status: "INCOMPLETE" as const, scoreHundredths: null};
    }
    return {roleId: assessment.roleId, ...checked};
  });
  if (scores.some(score => score.status === "CRITICAL_FAILURE")) return {status: "FAILED" as const, scores};
  if (scores.some(score => score.status !== "STRUCTURALLY_COMPLETE")) return {status: "INCOMPLETE" as const, scores};
  const passed = scores.every(score => score.scoreHundredths !== null && score.scoreHundredths >= academyExamPassingHundredths);
  return {status: passed ? "PASSED" as const : "FAILED" as const, scores};
}
