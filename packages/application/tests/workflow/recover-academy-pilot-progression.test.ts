import assert from "node:assert/strict";
import test from "node:test";
import { RecoverAcademyPilotProgression } from "../../src/workflow/recover-academy-pilot-progression.js";
import type { AcademyPilotAdmissionRequest } from "../../src/workflow/academy-pilot-admission.js";
import type { AcademyPilotProgressionDecision } from "../../src/workflow/academy-pilot-progression.js";

const a: AcademyPilotAdmissionRequest = {
  requestId: "fixture-a", workspaceId: "workspace", channelProfileId: "channel-a",
  requestedBy: "owner", correlationId: "correlation-a", fixtureCase: "A", inputSha256: "a".repeat(64),
};
const b: AcademyPilotAdmissionRequest = {
  ...a, requestId: "fixture-b", channelProfileId: "channel-b", correlationId: "correlation-b", fixtureCase: "B",
};

test("a transaction refusal cannot prevent another isolated mission from progressing", async () => {
  const calls: AcademyPilotAdmissionRequest[] = [];
  const refusal = new Error("AUTHORITY_EXPIRED");
  const recover = new RecoverAcademyPilotProgression({
    async listProgressable(size) { assert.equal(size, 2); return [a, b]; },
    async progress(request) {
      calls.push(request);
      if (request === a) throw refusal;
      return {outcome: "QUEUE_NEXT"} as AcademyPilotProgressionDecision;
    },
  });
  assert.deepEqual(await recover.execute({batchSize: 2}), {
    selectedCount: 2, progressedCount: 1, queuedJobCount: 1, terminalizedCount: 0,
    failures: [{workflowRunId: a.requestId, error: refusal}],
  });
  assert.deepEqual(calls, [a, b]);
});

test("bounded recovery distinguishes committed terminalization, empty discovery and invalid batches", async () => {
  let selected: readonly AcademyPilotAdmissionRequest[] = [a];
  let calls = 0;
  const recover = new RecoverAcademyPilotProgression({
    async listProgressable() { return selected; },
    async progress() { calls++; return {outcome: "FINISH"} as AcademyPilotProgressionDecision; },
  });
  assert.deepEqual(await recover.execute({batchSize: 1}), {
    selectedCount: 1, progressedCount: 1, queuedJobCount: 0, terminalizedCount: 1, failures: [],
  });
  selected = [];
  assert.deepEqual(await recover.execute({batchSize: 1}), {
    selectedCount: 0, progressedCount: 0, queuedJobCount: 0, terminalizedCount: 0, failures: [],
  });
  selected = [a,a];
  await assert.rejects(recover.execute({batchSize: 2}), /CANDIDATES_INVALID/);
  selected = [a,b];
  await assert.rejects(recover.execute({batchSize: 1}), /CANDIDATES_INVALID/);
  for (const size of [0,101,1.5,NaN]) {
    await assert.rejects(recover.execute({batchSize: size}), /BATCH_SIZE_INVALID/);
  }
  assert.equal(calls, 1);
});
