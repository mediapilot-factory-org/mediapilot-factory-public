import assert from "node:assert/strict";
import test from "node:test";
import { PreS11DagProgressionRecoveryRunner } from "../src/recovery/pre-s11-dag-progression-recovery-runner.js";

const result = {selectedCount: 1, progressedCount: 1, queuedJobCount: 1, terminalizedCount: 0, failures: []};

test("Academy shares the existing DAG poll, with separately reported results and bounds", async () => {
  const controller = new AbortController();
  const events: string[] = [];
  const runner = new PreS11DagProgressionRecoveryRunner({
    async execute(input) { events.push("production:" + input.batchSize); return result; },
  }, {
    batchSize: 200, pollIntervalMs: 1000,
    onResult: value => { assert.equal(value, result); events.push("production-result"); },
    academy: {
      batchSize: 10,
      executor: {async execute(input) { events.push("academy:" + input.batchSize); return result; }},
      onResult: value => { assert.equal(value, result); events.push("academy-result"); },
      onError: () => assert.fail("unexpected Academy error"),
    },
    sleep: async () => { events.push("sleep"); controller.abort(); },
  });
  await runner.run(controller.signal);
  assert.deepEqual(events, ["production:200","production-result","academy:10","academy-result","sleep"]);
});

test("each recovery error is reported without blocking the other scope or adding a poll", async () => {
  const controller = new AbortController();
  const events: string[] = [];
  const runner = new PreS11DagProgressionRecoveryRunner({
    async execute() { throw new Error("production fixture"); },
  }, {
    batchSize: 20, pollIntervalMs: 1,
    onError: error => { assert.match(String(error), /production fixture/); events.push("production-error"); },
    academy: {
      batchSize: 2,
      executor: {async execute() { throw new Error("academy fixture"); }},
      onError: error => { assert.match(String(error), /academy fixture/); events.push("academy-error"); },
      onResult: () => assert.fail("unexpected Academy success"),
    },
    sleep: async () => { events.push("sleep"); controller.abort(); },
  });
  await runner.run(controller.signal);
  assert.deepEqual(events, ["production-error","academy-error","sleep"]);
});

test("stopping the poll before Academy prevents a new transaction", async () => {
  const controller = new AbortController();
  const runner = new PreS11DagProgressionRecoveryRunner({async execute() {return result;}}, {
    batchSize: 20, pollIntervalMs: 1,
    onResult: () => controller.abort(),
    academy: {
      batchSize: 2, executor: {async execute() {return assert.fail("unexpected Academy transaction");}},
      onError: () => assert.fail(), onResult: () => assert.fail(),
    },
    sleep: async () => assert.fail("unexpected sleep"),
  });
  await runner.run(controller.signal);
});
