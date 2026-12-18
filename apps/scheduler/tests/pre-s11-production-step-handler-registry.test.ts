import assert from "node:assert/strict";
import test from "node:test";

import type {
  StepHandler,
} from "@mediapilot/application";

import {
  assertCompletePreS11StepHandlerRegistry,
  IncompletePreS11StepHandlerRegistryError,
  requiredPreS11ProductionStepJobs,
  type StepJobHandlerRegistration,
} from "../src/index.js";

const handler: StepHandler = {
  async execute() {
    return { outputRef: {} };
  },
};

function completeRegistry(): StepJobHandlerRegistration[] {
  return requiredPreS11ProductionStepJobs.map(
    (step) => ({
      ...step,
      handler,
    }),
  );
}

test(
  "the exact complete PRE-S11 handler registry is admissible for activation",
  () => {
    assert.doesNotThrow(() =>
      assertCompletePreS11StepHandlerRegistry(
        completeRegistry(),
      ),
    );
  },
);

test(
  "an empty or partial PRE-S11 handler registry is refused",
  () => {
    assert.throws(
      () => assertCompletePreS11StepHandlerRegistry([]),
      IncompletePreS11StepHandlerRegistryError,
    );
    assert.throws(
      () =>
        assertCompletePreS11StepHandlerRegistry(
          completeRegistry().slice(0, -1),
        ),
      IncompletePreS11StepHandlerRegistryError,
    );
  },
);

test(
  "a mismatched, duplicate, or extra PRE-S11 handler registration is refused",
  () => {
    const complete = completeRegistry();
    const first = complete[0];

    assert.ok(first);

    assert.throws(
      () =>
        assertCompletePreS11StepHandlerRegistry([
          ...complete.slice(1),
          {
            ...first,
            jobType: "wrong.job.type",
          },
        ]),
      IncompletePreS11StepHandlerRegistryError,
    );

    assert.throws(
      () =>
        assertCompletePreS11StepHandlerRegistry([
          ...complete,
          first,
        ]),
      IncompletePreS11StepHandlerRegistryError,
    );

    assert.throws(
      () =>
        assertCompletePreS11StepHandlerRegistry([
          ...complete,
          {
            jobType: "extra.step",
            stepKey: "extra.step",
            handler,
          },
        ]),
      IncompletePreS11StepHandlerRegistryError,
    );
  },
);
