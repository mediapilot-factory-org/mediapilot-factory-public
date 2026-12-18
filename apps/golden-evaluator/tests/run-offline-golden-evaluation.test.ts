import assert from "node:assert/strict";
import { test } from "node:test";

import {
  runOfflineGoldenEvaluation,
} from "../src/index.js";

test("builds the deterministic offline proof report", async () => {
  const report =
    await runOfflineGoldenEvaluation();

  assert.equal(report.mode, "OFFLINE");

  assert.deepEqual(report.summary, {
    total: 10,
    generated: 8,
    blocked: 2,
    pass: 4,
    review: 4,
    fail: 2,
    expectedMatched: 10,
    minimumGeneratedScore: 75,
    editorialThresholdReached: true,
  });
});