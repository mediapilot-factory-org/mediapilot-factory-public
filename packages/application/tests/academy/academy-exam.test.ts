import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID, generateKeyPairSync, sign, createHash } from "node:crypto";
import { academyExamFingerprint, academyExamRoles, academyExamVersion, prepareAcademyExam,
  decideAcademyExam, type AcademyExamRequest, type AcademyExamId, type AcademyExamAuthority } from "../../src/academy/academy-exam.js";
import { CodexCloudAttestationVerifier, codexCloudExamAdmissionChallenge } from "../../src/workflow/codex-cloud-attestation.js";

const now = new Date();
const repo = "a".repeat(40);
const digest = "b".repeat(64);
const quotaRef = "quota:" + now.toISOString();
const artifactRef = "artifact:" + digest;
const packetRef = "packet:" + digest;
function fixture(examId: AcademyExamId) {
  const request: AcademyExamRequest = {requestId: randomUUID(), workspaceId: randomUUID(),
    channelProfileId: randomUUID(), requestedBy: randomUUID(), correlationId: randomUUID(), examId, packetSha256:digest};
  const authority: AcademyExamAuthority = {requestFingerprint:academyExamFingerprint(request), ownerAuthorized:true,
    isolatedPedagogicalContext:true, academyVersion:academyExamVersion, expiresAt:new Date(now.getTime()+60000).toISOString(),
    authorityRef:"fixture:exam", executors:academyExamRoles(examId).map((roleId,index) => {
      const executorId = "codex-cloud:fixture-" + index;
      return {roleId, executorId, authorizationRef:"codex-cloud:" + codexCloudExamAdmissionChallenge(request,roleId,executorId,repo),
        billingMode:"INCLUDED_QUOTA", additionalBudgetMicros:0, quotaAvailable:true, paidFallbackAllowed:false};
    })};
  return {request,authority};
}

function rubric(points=2500) {
  return {academyVersion:academyExamVersion, criteria:[
    {id:"expertise",pointsHundredths:points},{id:"deliverable",pointsHundredths:2500},
    {id:"reliability",pointsHundredths:2000},{id:"autonomy",pointsHundredths:1500},
    {id:"instructions",pointsHundredths:1000},{id:"cost",pointsHundredths:500},
  ].map(item=>({...item,observation:"Fixture observation",evidenceRefs:[artifactRef,packetRef,quotaRef]})),
  criticalFaults:[],costEvidence:{kind:"MEASURED",reference:quotaRef}};
}

test("official examination identities and independent roles are explicit, immutable by fingerprint", () => {
  const {request,authority}=fixture("OSCAR-A"), plan=prepareAcademyExam(request,authority,now);
  assert.deepEqual(plan.steps.map(step=>step.inputRef.roleId),["OSCAR","ATHENA","EDITORIAL_EVALUATOR"]);
  assert.equal(plan.workflow.versionNumber,3);
  assert.throws(()=>prepareAcademyExam({...request,examId:"OSCAR-B"},authority,now),/AUTHORITY/);
  assert.throws(()=>prepareAcademyExam(request,{...authority,executors:authority.executors.slice(0,2)},now),/AUTHORITY/);
  assert.throws(()=>prepareAcademyExam(request,{...authority,executors:authority.executors.map(executor=>({
    ...executor,executorId:authority.executors[0]!.executorId}))},now),/INDEPENDENCE/);
  const penelope=fixture("PENELOPE-A");
  assert.equal(prepareAcademyExam(penelope.request,penelope.authority,now).workflow.versionNumber,2);
});

test("a second evaluator cannot be omitted, substituted, or averaged over the 95 threshold", () => {
  const {request,authority}=fixture("OSCAR-B"), plan=prepareAcademyExam(request,authority,now);
  const assessments=plan.steps.slice(1).map(step=>({roleId:step.inputRef.roleId,executorId:step.inputRef.executorId,
    artifactSha256:digest,rubric:rubric(),evidenceRefs:[artifactRef,packetRef,quotaRef],quotaRef,verdict:"APPROVE" as const}));
  assert.equal(decideAcademyExam(digest,plan,assessments).status,"PASSED");
  assert.throws(()=>decideAcademyExam(digest,plan,assessments.slice(0,1)),/ASSESSMENTS/);
  assert.throws(()=>decideAcademyExam(digest,plan,[assessments[0]!,{...assessments[1]!,executorId:authority.executors[0]!.executorId}]),/BINDING/);
  assert.equal(decideAcademyExam(digest,plan,[assessments[0]!,{...assessments[1]!,rubric:rubric(1999),verdict:"REJECT"}]).status,"FAILED");
  assert.equal(decideAcademyExam(digest,plan,[assessments[0]!,{...assessments[1]!,rubric:rubric(1999)}]).status,"INCOMPLETE");
  assert.equal(decideAcademyExam(digest,plan,[assessments[0]!,{...assessments[1]!,evidenceRefs:[artifactRef,quotaRef]}]).status,"INCOMPLETE");
  assert.equal(decideAcademyExam(digest,plan,[assessments[0]!,{...assessments[1]!,
    rubric:{...rubric(),criticalFaults:[{code:"FIXTURE_FAILURE",observation:"Fixture",evidenceRefs:[artifactRef]}]}}]).status,"FAILED");
});

test("independent signed authorizations bind all exam roles, sessions, packet and exact repository",()=>{
  const {request,authority}=fixture("OSCAR-A"), keys=generateKeyPairSync("ed25519");
  const verifier=new CodexCloudAttestationVerifier(keys.publicKey,repo);
  const proof=authority.executors.map((executor,index)=>({
    threadId:executor.executorId.slice("codex-cloud:".length),turnId:"fixture-turn-"+index,commandId:"fixture-command-"+index,
    repositorySha:repo,challengeSha256:codexCloudExamAdmissionChallenge(request,executor.roleId,executor.executorId,repo),
    commandOutputSha256:createHash("sha256").update(String(index)).digest("hex"),completedAt:now.toISOString(),
  }));
  const data={schemaVersion:"codex-cloud.academy-exam-admission.v1",authority,proofs:proof,
    quotaObservedAt:now.toISOString(),expiresAt:authority.expiresAt};
  const envelope=(value:unknown)=>{const bytes=Buffer.from(JSON.stringify(value));
    return {payload:bytes.toString("base64"),signature:sign(null,bytes,keys.privateKey).toString("base64")};};
  assert.deepEqual(verifier.examAdmission(envelope(data),request,now),authority);
  assert.equal(verifier.examAdmission(envelope(data),{...request,packetSha256:"c".repeat(64)},now),null);
  assert.equal(verifier.examAdmission(envelope({...data,proofs:[proof[0],proof[0],proof[2]]}),request,now),null);
  assert.equal(verifier.admission(envelope(data),request as never,now),null);
});

test("audiovisual examinations preserve separate mandate and independent reviewer bindings", () => {
  const orphee=fixture("ORPHEE-A"), justice=fixture("JUSTICE-B");
  assert.deepEqual(prepareAcademyExam(orphee.request,orphee.authority,now).steps.map(step=>step.inputRef.roleId),["ORPHEE","JUSTICE"]);
  assert.deepEqual(prepareAcademyExam(justice.request,justice.authority,now).steps.map(step=>step.inputRef.roleId),["JUSTICE","ATHENA","AUDIOVISUAL_EVALUATOR"]);
  assert.throws(()=>prepareAcademyExam(justice.request,{...justice.authority,executors:justice.authority.executors.slice(0,2)},now),/AUTHORITY/);
  assert.throws(()=>prepareAcademyExam(orphee.request,{...orphee.authority,executors:orphee.authority.executors.map((executor,index)=>index===1?{...executor,roleId:"OSCAR"}:executor)},now),/EXECUTOR/);
});
test("collective examinations admit only the exact mandate-specific pedagogical reviewers", () => {
  const expected = {
    CLIO:["CLIO","OSCAR"], HERODOTE:["HERODOTE","OSCAR"], STELLA:["STELLA","JUSTICE"],
    HERMES:["HERMES","JUSTICE"], HEPHAISTOS:["HEPHAISTOS","JUSTICE"], IRIS:["IRIS","OSCAR","EDITORIAL_EVALUATOR"],
    MARCUS:["MARCUS","ATHENA","OPERATIONS_EVALUATOR"], APOLLO:["APOLLO","ATHENA"],
    ATHENA:["ATHENA","GOVERNANCE_EVALUATOR","OPERATIONS_EVALUATOR"],
  } as const;
  for(const [role,reviewers] of Object.entries(expected)) for(const variant of ["A","B"]) {
    const examId=`${role}-${variant}` as AcademyExamId;
    const {request,authority}=fixture(examId);
    assert.deepEqual(prepareAcademyExam(request,authority,now).steps.map(step=>step.inputRef.roleId),reviewers);
    assert.throws(()=>prepareAcademyExam(request,{...authority,executors:authority.executors.map((executor,index)=>index===1?{...executor,roleId:authority.executors[0]!.roleId}:executor)},now),/EXECUTOR/);
  }
  assert.throws(()=>academyExamRoles("OWNER-A" as AcademyExamId),/EXAM_ID/);
});
test("isolated demonstration identity is distinct from official certification A/B", () => {
  const {request,authority}=fixture("PENELOPE-DEMO");
  assert.deepEqual(prepareAcademyExam(request,authority,now).steps.map(step=>step.inputRef.roleId),["PENELOPE","OSCAR"]);
  assert.throws(()=>prepareAcademyExam({...request,examId:"PENELOPE-A"},authority,now),/AUTHORITY/);
  assert.deepEqual(academyExamRoles("ATHENA-DEMO"),["ATHENA","GOVERNANCE_EVALUATOR","OPERATIONS_EVALUATOR"]);
});