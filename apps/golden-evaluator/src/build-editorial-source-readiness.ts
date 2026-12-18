import {
  createEditorialSourceReadinessV1,
  type EditorialSourceReadinessV1,
} from "@mediapilot/domain";

import type {
  GoldenPreflightResultV1,
} from "./golden-story-fixtures.js";

export interface BuildEditorialSourceReadinessV1Input {
  readonly storyId: string;
  readonly preflight: GoldenPreflightResultV1;
}

/** Converts an existing Golden preflight result without repeating its eligibility logic. */
export function buildEditorialSourceReadinessV1(
  input: BuildEditorialSourceReadinessV1Input,
): EditorialSourceReadinessV1 {
  return createEditorialSourceReadinessV1({
    schemaVersion: "editorial-source-readiness.v1",
    subject: { storyId: input.storyId },
    authority: {
      evaluatorId: "mediapilot.golden-evaluator",
      evaluatorVersion: 1,
      preflightSchemaVersion: 1,
    },
    execution: input.preflight.execution,
    reasonCode: input.preflight.reasonCode,
    verifiedFactIds: input.preflight.verifiedFactIds,
  });
}
