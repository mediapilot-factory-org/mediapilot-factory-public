import assert from "node:assert/strict";
import test from "node:test";

import { parseSchedulerBooleanEnvironmentFlag } from "../src/config.js";

test("strictly parses the direct IMAGE inspection feature flag", () => {
  const name = "MEDIAPILOT_DIRECT_IMAGE_INSPECTION_ENABLED";
  assert.equal(parseSchedulerBooleanEnvironmentFlag(name, undefined), false);
  assert.equal(parseSchedulerBooleanEnvironmentFlag(name, "false"), false);
  assert.equal(parseSchedulerBooleanEnvironmentFlag(name, "true"), true);
  for (const malformed of ["TRUE", "False", "1", "0", "", " true", "false "]) {
    assert.throws(() => parseSchedulerBooleanEnvironmentFlag(name, malformed), /must be exactly true or false/u);
  }
});
