import assert from "node:assert/strict";
import test from "node:test";
import { createCandidateAcademyPilotRecoveryRunner } from "../src/recovery/academy-pilot-recovery-composition.js";

type Input = Parameters<typeof createCandidateAcademyPilotRecoveryRunner>[2];
const empty = {selectedCount: 0, progressedCount: 0, queuedJobCount: 0, terminalizedCount: 0, failures: []};

test("candidate composition connects durable discovery to the existing runner without admitting or dispatching", async () => {
  const events: string[] = [];
  const controller = new AbortController();
  const client = {
    async query(sql: string, parameters: readonly unknown[]) {
      assert.match(sql, /workflow\.workflow_scope='SPECIALIST_MISSION'/);
      assert.match(sql, /ACADEMY_M0_ADMITTED/);
      assert.equal(parameters[0], 3);
      events.push("discovery"); return {rows: []};
    },
    release() { events.push("release"); },
  };
  const input: Input = {
    // Query spy only, never a qualified runtime or a proof of execution.
    pool: {async connect() { events.push("connect"); return client; }} as unknown as Input["pool"],
    authority: {async load() { return assert.fail("no admission or progression authority call"); }},
    academy: {
      batchSize: 3,
      onResult: result => { assert.deepEqual(result, empty); events.push("academy"); controller.abort(); },
      onError: error => assert.fail(String(error)),
    },
  };
  const runner = createCandidateAcademyPilotRecoveryRunner({
    async execute() { events.push("production"); return empty; },
  }, {batchSize: 20, pollIntervalMs: 1, sleep: async () => assert.fail()}, input);
  assert.deepEqual(events, []);
  await runner.run(controller.signal);
  assert.deepEqual(events, ["production","connect","discovery","release","academy"]);
  assert.throws(() => createCandidateAcademyPilotRecoveryRunner(
    {async execute() {return empty;}}, {batchSize: 20, pollIntervalMs: 1},
    {...input, academy: {...input.academy, batchSize: 101}},
  ), /BATCH_SIZE_INVALID/);
});
