import {
  academyPilotWorkflowV1,
  AttestedSpecialistStepHandler,
  type SpecialistExecutor,
  type SpecialistStepAuthority,
} from "@mediapilot/application";
import { PostgresSpecialistStepAuthority } from "@mediapilot/db";
import {
  StepJobHandlerRegistry,
  type StepJobHandlerRegistration,
} from "../bullmq/bullmq-pre-s11-step-worker.js";
import { assertCompletePreS11StepHandlerRegistry } from "../bullmq/pre-s11-production-step-handler-registry.js";

export interface CandidateAcademyPilotRuntimeInput {
  readonly pool: ConstructorParameters<typeof PostgresSpecialistStepAuthority>[0];
  /** A qualified trusted implementation is required at composition, not a
   * prompt, caller assertion, or model's own claim of authority. */
  readonly authority: SpecialistStepAuthority;
  readonly executor: SpecialistExecutor;
}

/** Compose exact M0 registrations into the existing worker registry.
 * NOT called by the production server: migration 0069 must stay closed
 * until admission, progression, executor quota and attestation qualify.
 * Neither construction nor resolution invokes a provider or queues a job.
 */
export function createCandidateAcademyPilotStepRegistry(
  production: readonly StepJobHandlerRegistration[],
  input: CandidateAcademyPilotRuntimeInput,
): StepJobHandlerRegistry {
  // Retain the full strict production allowlist; never replace or relax it.
  assertCompletePreS11StepHandlerRegistry(production);
  const academy: readonly StepJobHandlerRegistration[] =
    academyPilotWorkflowV1.graph.steps.map(step => Object.freeze({
      jobType: step.key,
      stepKey: step.key,
      handler: new AttestedSpecialistStepHandler(
        new PostgresSpecialistStepAuthority(input.pool,input.authority,step.key),
        input.executor,
      ),
    }));
  return new StepJobHandlerRegistry([...production,...academy]);
}
