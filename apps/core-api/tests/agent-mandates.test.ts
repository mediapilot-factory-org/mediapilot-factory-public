import assert from "node:assert/strict";
import test from "node:test";
import { agentMandates, mandateVersion, projectAgentWork, proposedRole } from "../src/modules/cockpit/agent-mandates.js";

test("the Factory has thirteen unique, versioned shared mandates with deliverables and independent review", () => {
  assert.equal(mandateVersion, "mp-agent-mandates-v1");
  assert.deepEqual(agentMandates.map(role=>role.id), ["ATHENA","CLIO","HERODOTE","PENELOPE","OSCAR","STELLA","ORPHEE","HERMES","HEPHAISTOS","JUSTICE","IRIS","MARCUS","APOLLO"]);
  assert.equal(new Set(agentMandates.map(role=>role.id)).size,13);
  for(const role of agentMandates) {
    assert.ok(role.skills && role.deliverable && role.reviewer && role.limits);
    assert.ok(!role.reviewer.split(" / ").includes(role.id));
  }
});

test("only exact known step keys have a proposed role; none identify the real executor", () => {
  assert.equal(proposedRole("render.video"),"HEPHAISTOS");
  assert.equal(proposedRole("review.script"),"OSCAR");
  assert.equal(proposedRole("render.unrecognized"),null);
  assert.equal(proposedRole("toString"),null);
  assert.equal(proposedRole(null),null);
  const completed=projectAgentWork({stepKey:"render.video",stepStatus:"SUCCEEDED"},new Date("2026-12-14T01:00:00Z"));
  assert.equal(completed.engineState,"SUCCEEDED");
  assert.equal(completed.specialistExecution,"UNATTESTED");
});

test("running engine work requires an active attempt and valid timestamps; expired and missing evidence never become live specialist activity", () => {
  const now=new Date("2026-12-14T01:00:00Z");
  const evidence={stepKey:"media.generate_voice",stepStatus:"RUNNING",attemptStatus:"ACTIVE",attemptStartedAt:"2026-12-14T00:58:00Z",leaseExpiresAt:"2026-12-14T01:01:00Z"};
  const result=projectAgentWork(evidence,now);
  assert.equal(result.engineState,"ENGINE_LEASE_ACTIVE");
  assert.equal(result.specialistExecution,"UNATTESTED");
  for(const change of [{leaseExpiresAt:"2026-12-14T01:00:00Z"},{leaseExpiresAt:null},{attemptStartedAt:null},{attemptStartedAt:"2026-12-14T01:01:00Z"},{attemptStatus:"FAILED"}]) {
    assert.equal(projectAgentWork({...evidence,...change},now).engineState,"ENGINE_UNCERTAIN");
  }
  assert.equal(projectAgentWork({stepStatus:"PENDING"},now).engineState,"PENDING");
  assert.equal(projectAgentWork({},now).engineState,"UNKNOWN");
});
