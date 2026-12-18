import assert from "node:assert/strict";
import { test } from "node:test";

import { goldenEvaluatorVersion } from "../src/index.js";

test("exposes the golden evaluator contract version", () => {
  assert.equal(goldenEvaluatorVersion, 1);
});