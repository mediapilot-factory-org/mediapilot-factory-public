import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  assertStepRunCanBeRetried,
  isOperableStepRun,
} from "../src/index.js";

test("a terminal transient failure is operable", () => {
  assert.equal(
    isOperableStepRun({
      status: "FAILED",
      errorCode: "MPF-DB-001",
      errorDetails: { retryable: false },
    }),
    true,
  );
});

test("a permanent operator block is operable", () => {
  assert.equal(
    isOperableStepRun({
      status: "BLOCKED",
      errorCode: "MPF-RENDER-002",
      errorDetails: { retryable: false },
    }),
    true,
  );
});

test("a scheduled retry and a dependency block are not operable", () => {
  assert.equal(
    isOperableStepRun({
      status: "FAILED",
      errorCode: "MPF-TTS-001",
      errorDetails: {
        retryable: true,
        retryAt: "2026-07-20T20:00:00.000Z",
      },
    }),
    false,
  );
  assert.equal(
    isOperableStepRun({
      status: "BLOCKED",
      errorCode: null,
      errorDetails: null,
    }),
    false,
  );
});

test("retrying a non-operable StepRun returns a stable error", () => {
  assert.throws(
    () => assertStepRunCanBeRetried({
      status: "SUCCEEDED",
      errorCode: null,
      errorDetails: null,
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "STEP_RUN_NOT_OPERABLE");
      return true;
    },
  );
});
