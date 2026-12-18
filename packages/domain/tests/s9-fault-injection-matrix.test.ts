import assert from "node:assert/strict";
import test from "node:test";

import {
  createS9FaultInjectionMatrixV1,
  rehydrateS9FaultInjectionMatrixV1,
  s9FaultInjectionMatrixV1,
  s9FaultScenarioIdsV1,
} from "../src/index.js";

test("S9 fault matrix publishes sixteen ordered deterministic recovery scenarios", () => {
  const matrix = createS9FaultInjectionMatrixV1();
  assert.deepEqual(matrix, s9FaultInjectionMatrixV1);
  assert.equal(matrix.schemaVersion, "s9-fault-injection-matrix.v1");
  assert.equal(matrix.matrixVersion, "1.0.0");
  assert.match(matrix.contentHash, /^[0-9a-f]{64}$/u);
  assert.deepEqual(matrix.scenarios.map((scenario) => scenario.scenarioId), s9FaultScenarioIdsV1);
  assert.equal(new Set(matrix.scenarios.map((scenario) => scenario.proofFile)).size, 16);
  assert(matrix.scenarios.every((scenario) => scenario.identityAssertions.length > 0 && scenario.duplicationAssertions.length > 0));
  assert.deepEqual(rehydrateS9FaultInjectionMatrixV1(JSON.parse(JSON.stringify(matrix))), matrix);
});

test("S9 fault matrix rejects missing, reordered, foreign and forged evidence", () => {
  const missing = structuredClone(s9FaultInjectionMatrixV1) as unknown as { scenarios: unknown[] };
  missing.scenarios.pop();
  assert.throws(() => rehydrateS9FaultInjectionMatrixV1(missing));

  const reordered = structuredClone(s9FaultInjectionMatrixV1) as unknown as { scenarios: unknown[] };
  [reordered.scenarios[0], reordered.scenarios[1]] = [reordered.scenarios[1], reordered.scenarios[0]];
  assert.throws(() => rehydrateS9FaultInjectionMatrixV1(reordered));

  const foreign = structuredClone(s9FaultInjectionMatrixV1) as unknown as { token?: string };
  foreign.token = "forbidden";
  assert.throws(() => rehydrateS9FaultInjectionMatrixV1(foreign));

  const forged = structuredClone(s9FaultInjectionMatrixV1) as unknown as { contentHash: string };
  forged.contentHash = "0".repeat(64);
  assert.throws(() => rehydrateS9FaultInjectionMatrixV1(forged));
});
