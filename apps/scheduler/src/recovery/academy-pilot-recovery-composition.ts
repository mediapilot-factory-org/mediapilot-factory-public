import { RecoverAcademyPilotProgression } from "@mediapilot/application";
import { PostgresAcademyPilotProgressionRepository, type AcademyPilotTransactionAuthority } from "@mediapilot/db";
import {
  PreS11DagProgressionRecoveryRunner,
  type PreS11DagProgressionRecoveryExecutor,
  type PreS11DagProgressionRecoveryRunnerOptions,
} from "./pre-s11-dag-progression-recovery-runner.js";

type AcademyOptions = NonNullable<PreS11DagProgressionRecoveryRunnerOptions["academy"]>;

/** Qualification composition using the SAME permanent recovery runner and
 * the existing PostgreSQL transaction. No provider, loop or Redis publisher
 * is constructed here. The production server cannot call this until the
 * admission/runtime authorities are qualified and B5a activation is authorized. */
export function createCandidateAcademyPilotRecoveryRunner(
  production: PreS11DagProgressionRecoveryExecutor,
  options: Omit<PreS11DagProgressionRecoveryRunnerOptions, "academy">,
  input: {
    readonly pool: ConstructorParameters<typeof PostgresAcademyPilotProgressionRepository>[0];
    readonly authority: AcademyPilotTransactionAuthority;
    readonly academy: Omit<AcademyOptions, "executor">;
  },
): PreS11DagProgressionRecoveryRunner {
  if (!Number.isSafeInteger(input.academy.batchSize) ||
      input.academy.batchSize < 1 || input.academy.batchSize > 100) {
    throw new Error("ACADEMY_M0_RECOVERY_BATCH_SIZE_INVALID");
  }
  return new PreS11DagProgressionRecoveryRunner(production, {
    ...options,
    academy: {
      ...input.academy,
      executor: new RecoverAcademyPilotProgression(
        new PostgresAcademyPilotProgressionRepository(input.pool, input.authority),
      ),
    },
  });
}
