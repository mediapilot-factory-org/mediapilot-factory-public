import { createHash } from "node:crypto";
import { assertWorkflowDefinitionIsValid, JobIdentityV1, type WorkflowDefinition } from "@mediapilot/domain";
import { computeWorkflowContentHash } from "./workflow-content-hash.js";
import type { BootstrappedStepJobV1 } from "../production-bootstrap/production-bootstrap.repository.js";

// Candidate authority for the first M0 pilot. No production, media or platform
// steps. Publishing this definition and admitting its rows are separate Core
// operations; building a plan is NOT an acknowledgement or a dispatch.
const steps = [
  {order:1,key:"specialist.execute",kind:"ASYNC",dependencies:[],expectedOutput:"Attested draft delivery",maxAttempts:1},
  {order:2,key:"specialist.review",kind:"ASYNC",dependencies:["specialist.execute"],expectedOutput:"Independent verdict on exact draft",maxAttempts:1},
  {order:3,key:"specialist.correct",kind:"ASYNC",dependencies:["specialist.review"],expectedOutput:"Correction after rejection, or skipped after approval",maxAttempts:1},
  {order:4,key:"specialist.recheck",kind:"ASYNC",dependencies:["specialist.correct"],expectedOutput:"Independent final verdict, or skipped if no correction required",maxAttempts:1},
] as const;
for (const step of steps) { Object.freeze(step.dependencies); Object.freeze(step); }
export const academyPilotWorkflowV1 = Object.freeze({
  key:"specialist-mission",versionNumber:1,status:"PUBLISHED",
  graph:Object.freeze({steps:Object.freeze(steps)}),
} as const satisfies WorkflowDefinition);
export const academyPilotStepQueue = "mediapilot-steps";
export const academyPilotMandateVersion = "mp-agent-mandates-v1";
export const academyPilotInputVersion = "pilot-m0-v1";

type Role = "PENELOPE" | "OSCAR";
export interface AcademyPilotAdmissionRequest {
  readonly requestId:string;
  readonly workspaceId:string;
  readonly channelProfileId:string;
  readonly requestedBy:string;
  readonly correlationId:string;
  readonly fixtureCase:"A"|"B";
  readonly inputSha256:string;
}
export interface AcademyPilotExecutorAuthorization {
  readonly roleId:Role;
  readonly executorId:string;
  readonly authorizationRef:string;
  readonly billingMode:"INCLUDED_QUOTA";
  readonly additionalBudgetMicros:0;
  readonly quotaAvailable:true;
  readonly paidFallbackAllowed:false;
}
/** Must be loaded by Core from trusted authority, never accepted from a
 * request body or a model response. The transaction that admits the plan
 * must revalidate this exact evidence and its expiry before any write. */
export interface AcademyPilotAdmissionAuthority {
  readonly requestFingerprint:string;
  readonly workspaceId:string;
  readonly channelProfileId:string;
  readonly ownerUserId:string;
  readonly ownerAuthorized:true;
  readonly isolatedPedagogicalContext:true;
  readonly channelActive:true;
  readonly workflowPublished:true;
  readonly workflowContentHash:string;
  readonly inputSha256:string;
  readonly fixtureCase:"A"|"B";
  readonly mandateVersion:typeof academyPilotMandateVersion;
  readonly inputVersion:typeof academyPilotInputVersion;
  readonly authorizationRef:string;
  readonly expiresAt:string;
  readonly executors:readonly AcademyPilotExecutorAuthorization[];
}
export interface AcademyPilotAdmissionPlan {
  readonly scope:"SPECIALIST_MISSION";
  readonly request:Readonly<AcademyPilotAdmissionRequest>;
  readonly fingerprint:string;
  readonly authorityRef:string;
  readonly expiresAt:string;
  readonly workflowRunId:string;
  readonly workflow:typeof academyPilotWorkflowV1;
  readonly workflowContentHash:string;
  readonly additionalBudgetMicros:0;
  readonly stepRuns:readonly Readonly<{
    id:string; stepKey:string; roleId:Role; executorId:string; executorAuthorizationRef:string;
    maxAttempts:1; status:"QUEUED"|"BLOCKED";
  }>[];
  readonly initialJob:Readonly<BootstrappedStepJobV1>;
}

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const sha=/^[a-f0-9]{64}$/u;
const reference=/^[A-Za-z0-9._:-]{1,128}$/u;
function fail(reason:string):never {
  throw new Error("ACADEMY_MISSION_ADMISSION_DENIED:"+reason);
}
function valid(value:unknown,pattern:RegExp):value is string {
  return typeof value==="string" && pattern.test(value);
}
export function academyPilotRequestFingerprint(input:AcademyPilotAdmissionRequest):string {
  if (!input || ![input.requestId,input.workspaceId,input.channelProfileId,input.requestedBy,input.correlationId].every(v=>valid(v,uuid)) ||
      (input.fixtureCase!=="A"&&input.fixtureCase!=="B") || !valid(input.inputSha256,sha)) fail("INVALID_REQUEST");
  return createHash("sha256").update(JSON.stringify([
    "academy-m0-admission.v1",input.requestId,input.workspaceId,input.channelProfileId,
    input.requestedBy,input.correlationId,input.fixtureCase,input.inputSha256,
    academyPilotMandateVersion,academyPilotInputVersion,
  ])).digest("hex");
}
// The supplied immutable UUID is the workflow identity. Step IDs are derived
// from it and the exact step key, so retries cannot allocate a second set.
function stepId(workflowId:string,key:string):string {
  const b=createHash("sha256").update(JSON.stringify(["academy-step.v1",workflowId,key])).digest().subarray(0,16);
  b[6]=(b[6]! & 0x0f)|0x80; b[8]=(b[8]! & 0x3f)|0x80;
  const h=b.toString("hex");
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join("-");
}
/** Prepare the existing Core workflow/step/job payloads, with no side effect.
 * A PostgreSQL admission implementation must reject replay with a different
 * fingerprint, atomically persist the exact plan and recheck the authority.
 * Until that implementation and scheduler routing are tested, B5a stays closed.
 */
export function prepareAcademyPilotAdmission(input:AcademyPilotAdmissionRequest,
  authority:AcademyPilotAdmissionAuthority|null,now:Date):AcademyPilotAdmissionPlan {
  const fingerprint=academyPilotRequestFingerprint(input);
  assertWorkflowDefinitionIsValid(academyPilotWorkflowV1);
  const workflowContentHash=computeWorkflowContentHash(academyPilotWorkflowV1.graph);
  if (!authority || authority.requestFingerprint!==fingerprint ||
      authority.workspaceId!==input.workspaceId || authority.channelProfileId!==input.channelProfileId ||
      authority.ownerUserId!==input.requestedBy || authority.ownerAuthorized!==true ||
      authority.isolatedPedagogicalContext!==true || authority.channelActive!==true ||
      authority.workflowPublished!==true || authority.workflowContentHash!==workflowContentHash ||
      authority.inputSha256!==input.inputSha256 || authority.fixtureCase!==input.fixtureCase ||
      authority.mandateVersion!==academyPilotMandateVersion || authority.inputVersion!==academyPilotInputVersion ||
      !valid(authority.authorizationRef,reference)) fail("AUTHORITY_MISMATCH");
  const expiry=Date.parse(authority.expiresAt);
  if (!Number.isFinite(now.getTime()) || !Number.isFinite(expiry) ||
      new Date(expiry).toISOString()!==authority.expiresAt || expiry<=now.getTime()) fail("AUTHORITY_EXPIRED");
  if (!Array.isArray(authority.executors) || authority.executors.length!==2 ||
      authority.executors.some(e=>!e || !valid(e.executorId,reference) || !valid(e.authorizationRef,reference) ||
        e.billingMode!=="INCLUDED_QUOTA" || e.quotaAvailable!==true ||
        e.additionalBudgetMicros!==0 || e.paidFallbackAllowed!==false)) fail("EXECUTOR_QUOTA_UNVERIFIED");
  const writer=authority.executors.find(e=>e.roleId==="PENELOPE");
  const reviewer=authority.executors.find(e=>e.roleId==="OSCAR");
  if (!writer || !reviewer || writer.executorId===reviewer.executorId ||
      writer.authorizationRef===reviewer.authorizationRef) fail("INDEPENDENT_EXECUTORS_REQUIRED");
  const stepRuns=Object.freeze(steps.map((s,i)=>{
    const role=i%2===0?writer:reviewer;
    return Object.freeze({id:stepId(input.requestId,s.key),stepKey:s.key,roleId:role.roleId,
      executorId:role.executorId,executorAuthorizationRef:role.authorizationRef,maxAttempts:1 as const,
      status:i===0?"QUEUED" as const:"BLOCKED" as const});
  }));
  const first=stepRuns[0]!;
  const idempotencyKey="workflow:"+input.requestId+":step:"+first.stepKey;
  const initialJob=Object.freeze({contractVersion:1 as const,jobType:first.stepKey,stepKey:first.stepKey,
    workspaceId:input.workspaceId,workflowRunId:input.requestId,stepRunId:first.id,resourceId:input.requestId,
    attemptNumber:1,correlationId:input.correlationId,idempotencyKey,
    jobId:JobIdentityV1.derive({queueName:academyPilotStepQueue,jobType:first.stepKey,
      stepRunId:first.id,idempotencyKey,attemptNumber:1})});
  const request=Object.freeze({requestId:input.requestId,workspaceId:input.workspaceId,
    channelProfileId:input.channelProfileId,requestedBy:input.requestedBy,correlationId:input.correlationId,
    fixtureCase:input.fixtureCase,inputSha256:input.inputSha256});
  return Object.freeze({scope:"SPECIALIST_MISSION",request,fingerprint,authorityRef:authority.authorizationRef,
    expiresAt:authority.expiresAt,workflowRunId:input.requestId,workflow:academyPilotWorkflowV1,
    workflowContentHash,additionalBudgetMicros:0,stepRuns,initialJob});
}
