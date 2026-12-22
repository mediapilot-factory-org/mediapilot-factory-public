import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import test from "node:test";
import {
  academyPilotInputVersion, academyPilotMandateVersion, academyPilotRequestFingerprint, academyPilotWorkflowV1,
  type AcademyPilotAdmissionAuthority, type AcademyPilotAdmissionRequest,
} from "../../src/workflow/academy-pilot-admission.js";
import { computeWorkflowContentHash } from "../../src/workflow/workflow-content-hash.js";
import {
  CodexCloudAttestationVerifier, codexCloudExecutorId, codexCloudAdmissionChallenge, codexCloudExecutionChallenge,
  type CodexCloudAdmissionEvidence, type CodexCloudExecutionEvidence,
} from "../../src/workflow/codex-cloud-attestation.js";
import type { SpecialistStepBinding, SpecialistExecutionReceipt } from "../../src/workflow/attested-specialist-step-handler.js";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const now = new Date();
const expiresAt = new Date(now.getTime() + 120000).toISOString();
const sha = "a".repeat(40);
const verifier = new CodexCloudAttestationVerifier(publicKey, sha);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
function signed(payload: unknown) {
  const bytes = Buffer.from(JSON.stringify(payload));
  return { payload: bytes.toString("base64"), signature: sign(null, bytes, privateKey).toString("base64") };
}
const request: AcademyPilotAdmissionRequest = {
  requestId: randomUUID(), workspaceId: randomUUID(), channelProfileId: randomUUID(),
  requestedBy: randomUUID(), correlationId: randomUUID(), fixtureCase: "A", inputSha256: hash("fixture"),
};
const threads = [randomUUID(), randomUUID()];
const roles = ["PENELOPE", "OSCAR"] as const;
const executors = roles.map((roleId, i) => {
  const executorId = codexCloudExecutorId(threads[i]!);
  return { roleId, executorId, authorizationRef: "codex-cloud:" + codexCloudAdmissionChallenge(request, roleId, executorId, sha),
    billingMode: "INCLUDED_QUOTA" as const, quotaAvailable: true as const, additionalBudgetMicros: 0 as const, paidFallbackAllowed: false as const };
});
const authority: AcademyPilotAdmissionAuthority = {
  requestFingerprint: academyPilotRequestFingerprint(request), workspaceId: request.workspaceId,
  channelProfileId: request.channelProfileId, ownerUserId: request.requestedBy, ownerAuthorized: true,
  isolatedPedagogicalContext: true, channelActive: true, workflowPublished: true,
  workflowContentHash: computeWorkflowContentHash(academyPilotWorkflowV1.graph),
  inputSha256: request.inputSha256, fixtureCase: "A", mandateVersion: academyPilotMandateVersion,
  inputVersion: academyPilotInputVersion, authorizationRef: "fixture:issuer", expiresAt, executors,
};
const proofs = executors.map((executor, i) => ({
  threadId: threads[i]!, turnId: randomUUID(), commandId: randomUUID(), repositorySha: sha,
  challengeSha256: codexCloudAdmissionChallenge(request, executor.roleId, executor.executorId, sha),
  commandOutputSha256: hash("fixture-provider-output-" + i), completedAt: now.toISOString(),
}));
const admission: CodexCloudAdmissionEvidence = {
  schemaVersion: "codex-cloud.academy-admission.v1", authority, proofs,
  quotaObservedAt: now.toISOString(), expiresAt,
};

test("signed admission is scoped to the exact request, two sessions and current included quota", () => {
  assert.deepEqual(verifier.admission(signed(admission), request, now), authority);
  assert.equal(verifier.admission(signed(admission), {...request, channelProfileId: randomUUID()}, now), null);
  const tampered = {...signed(admission), payload: signed({...admission, expiresAt: now.toISOString()}).payload};
  assert.equal(verifier.admission(tampered, request, now), null);
  assert.equal(verifier.admission(signed({...admission, proofs: [proofs[0], proofs[0]]}), request, now), null);
  assert.equal(verifier.admission(signed({...admission, proofs: [{...proofs[0],repositorySha:"b".repeat(40)}, proofs[1]]}), request, now), null);
  assert.equal(verifier.admission(signed({...admission, quotaObservedAt: "2000-01-01T00:00:00.000Z"}), request, now), null);
  assert.equal(verifier.admission(signed(admission), request, new Date(expiresAt)), null);
  const foreign = new CodexCloudAttestationVerifier(generateKeyPairSync("ed25519").publicKey, sha);
  assert.equal(foreign.admission(signed(admission), request, now), null);
});

test("signed execution binds the exact attempt, lease, session and artifact bytes", () => {
  const binding: SpecialistStepBinding = {
    missionId: randomUUID(), workspaceId: request.workspaceId, channelId: request.channelProfileId,
    workflowRunId: request.requestId, stepRunId: randomUUID(), attemptId: randomUUID(), claimVersion: 1,
    leaseOwner: "fixture-worker", roleId: "PENELOPE", mandateVersion: academyPilotMandateVersion,
    inputVersion: academyPilotInputVersion, executorId: executors[0]!.executorId,
  };
  const proof = {...proofs[0]!, turnId: randomUUID(), commandId: randomUUID(),
    challengeSha256: codexCloudExecutionChallenge(binding, sha)};
  const artifact = "fixture article";
  const receipt: SpecialistExecutionReceipt = {...binding, executionId: "codex-cloud:" + proof.turnId,
    artifactRef: "codex-cloud:" + proof.threadId + ":" + proof.turnId, artifactSha256: hash(artifact)};
  const evidence: CodexCloudExecutionEvidence = {
    schemaVersion: "codex-cloud.academy-execution.v1", binding, receipt, proof,
    artifact: Buffer.from(artifact).toString("base64"), quotaObservedAt: now.toISOString(), expiresAt,
  };
  assert.equal(verifier.execution(signed(evidence), binding, receipt, now), true);
  assert.equal(verifier.execution(signed(evidence), {...binding, claimVersion: 2}, receipt, now), false);
  assert.equal(verifier.execution(signed(evidence), {...binding, attemptId: randomUUID()}, receipt, now), false);
  assert.equal(verifier.execution(signed({...evidence, artifact: Buffer.from("altered").toString("base64")}), binding, receipt, now), false);
  assert.equal(verifier.execution(signed({...evidence, proof: {...proof, threadId: threads[1]}}), binding, receipt, now), false);
  assert.equal(verifier.execution(signed(evidence), binding, {...receipt, artifactSha256: hash("altered")}, now), false);
});

test("the explicitly configured VPS verifier rejects Cloud evidence and provider/key substitution",()=>{
  const keys=generateKeyPairSync("ed25519");
  const local=new CodexCloudAttestationVerifier(keys.publicKey,sha,"codex-vps");
  const localExecutors=executors.map((executor,i)=>{
    const executorId="codex-vps:"+threads[i];
    return {...executor,executorId,authorizationRef:"codex-vps:"+codexCloudAdmissionChallenge(request,executor.roleId,executorId,sha)};
  });
  const localAuthority={...authority,executors:localExecutors};
  const localProofs=proofs.map((proof,i)=>({...proof,challengeSha256:codexCloudAdmissionChallenge(
    request,localExecutors[i]!.roleId,localExecutors[i]!.executorId,sha)}));
  const payload={...admission,schemaVersion:"codex-vps.academy-admission.v1",authority:localAuthority,proofs:localProofs};
  const seal=(value:unknown)=>{const bytes=Buffer.from(JSON.stringify(value));
    return {payload:bytes.toString("base64"),signature:sign(null,bytes,keys.privateKey).toString("base64")};};
  assert.deepEqual(local.admission(seal(payload),request,now),localAuthority);
  assert.equal(verifier.admission(seal(payload),request,now),null);
  assert.equal(local.admission(signed(admission),request,now),null);
  assert.equal(local.admission(seal({...payload,authority}),request,now),null);
  assert.equal(local.acceptsExecutor(executors[0]!.executorId),false);
  assert.equal(local.acceptsExecutor(localExecutors[0]!.executorId),true);
});
