import type {
  FindProductionScriptProviderRunsInput,
  ProductionScriptProviderRunEvidence,
  ProductionScriptProviderRunReader,
} from "@mediapilot/application";

function manualReplayEvidence(
  run: ProductionScriptProviderRunEvidence,
): ProductionScriptProviderRunEvidence {
  if (
    run.status !== "FAILED" ||
    run.errorClassification !== "VALIDATION"
  ) {
    return run;
  }

  return Object.freeze({
    ...run,
    errorClassification: "TRANSIENT",
  });
}

/**
 * A manual StepRun retry is explicit operator authority to replay a provider
 * call whose previous result was durably known to be a validation failure.
 *
 * This adapter never changes PostgreSQL evidence. It only presents FAILED /
 * VALIDATION lineage as replayable to the existing generation handler for the
 * lifetime of that one manual StepRun execution. STARTED, UNKNOWN, AUTH and
 * other permanent evidence remain fail-closed.
 */
export function createManualScriptValidationReplayReader(
  delegate: ProductionScriptProviderRunReader,
  manualRetry: boolean,
): ProductionScriptProviderRunReader {
  if (!manualRetry) {
    return delegate;
  }

  return Object.freeze({
    findById(
      providerRunId: string,
    ): Promise<ProductionScriptProviderRunEvidence | null> {
      return delegate.findById(providerRunId);
    },

    async findForGeneration(
      input: FindProductionScriptProviderRunsInput,
    ): Promise<readonly ProductionScriptProviderRunEvidence[]> {
      const runs = await delegate.findForGeneration(input);
      return Object.freeze(runs.map(manualReplayEvidence));
    },
  });
}
