import {
  PRE_S11_PRODUCTION_STEP_JOBS,
} from "@mediapilot/application";

import type {
  StepJobHandlerRegistration,
} from "./bullmq-pre-s11-step-worker.js";

export class IncompletePreS11StepHandlerRegistryError
  extends Error {
  public constructor(message: string) {
    super(message);
    this.name =
      "IncompletePreS11StepHandlerRegistryError";
  }
}

function registrationKey(
  jobType: string,
  stepKey: string,
): string {
  return `${jobType}\u0000${stepKey}`;
}

/**
 * The PRE-S11 runtime persists jobType as the authoritative workflow step key
 * in both bootstrap and DAG progression. Derive the complete allowed set from
 * that immutable workflow definition instead of duplicating it in scheduler.
 */
export const requiredPreS11ProductionStepJobs = Object.freeze(
  PRE_S11_PRODUCTION_STEP_JOBS,
);

/**
 * Production activation is allowed only for an exact, complete handler set.
 * Missing, duplicate, mismatched, and extra entries all fail closed.
 */
export function assertCompletePreS11StepHandlerRegistry(
  registrations: readonly StepJobHandlerRegistration[],
): void {
  const required = new Set(
    requiredPreS11ProductionStepJobs.map((step) =>
      registrationKey(step.jobType, step.stepKey),
    ),
  );
  const registered = new Set<string>();

  for (const registration of registrations) {
    const key = registrationKey(
      registration.jobType,
      registration.stepKey,
    );

    if (!required.has(key)) {
      throw new IncompletePreS11StepHandlerRegistryError(
        `Unsupported PRE-S11 StepJob handler registration ${registration.jobType}/${registration.stepKey}.`,
      );
    }

    if (registered.has(key)) {
      throw new IncompletePreS11StepHandlerRegistryError(
        `Duplicate PRE-S11 StepJob handler registration ${registration.jobType}/${registration.stepKey}.`,
      );
    }

    if (
      registration.handler === null ||
      typeof registration.handler !== "object" ||
      typeof registration.handler.execute !== "function"
    ) {
      throw new IncompletePreS11StepHandlerRegistryError(
        `PRE-S11 StepJob handler ${registration.jobType}/${registration.stepKey} is invalid.`,
      );
    }

    registered.add(key);
  }

  if (registered.size !== required.size) {
    const missing = requiredPreS11ProductionStepJobs.filter(
      (step) =>
        !registered.has(
          registrationKey(step.jobType, step.stepKey),
        ),
    );

    throw new IncompletePreS11StepHandlerRegistryError(
      `Incomplete PRE-S11 StepJob handler registry; missing ${missing.map((step) => `${step.jobType}/${step.stepKey}`).join(", ")}.`,
    );
  }
}
