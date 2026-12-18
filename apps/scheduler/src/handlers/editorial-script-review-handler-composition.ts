import {
  BuildCanonicalEditorialScriptContext,
  BuildStoryPromptContext,
  ConservativeUtf8TokenEstimator,
  CreateScriptVersion,
  SelectEditorialScriptVersion,
  type EditorialFallbackPolicy,
  EnsureStoryStepHandler,
  GenerateScriptStepHandler,
  GenerateScriptVersion,
  LLMProviderRunRecorder,
  ResolveApprovedStoryAuthorities,
  ReviewScriptStepHandler,
  ensureStoryStepKey,
  generateScriptStepKey,
  reviewScriptStepKey,
  scriptPromptVersionNumberV1,
  type GenerateScriptStepLimits,
  type LLMPricingPolicyV1,
  type LLMProvider,
  type StepHandlerInput,
  type StepHandlerResult,
} from "@mediapilot/application";
import {
  PostgresEditorialGoldenEvaluationRepository,
  PostgresProviderRunRepository,
  PostgresEditorialRuntimeAuthorityReader,
  PostgresScriptVersionRepository,
  PostgresStoryContextRepository,
  PostgresStoryRepository,
  PostgresEditorialDossierRepository,
  PostgresStrategyVersionRepository,
  PostgresTemplateVersionAuthorityRepository,
} from "@mediapilot/db";
import {
  MaterializeProductionEditorialGoldenEvaluation,
} from "@mediapilot/golden-evaluator/production";

import type {
  StepJobHandlerRegistration,
} from "../bullmq/bullmq-pre-s11-step-worker.js";
import {
  withDurableScriptRepairDiagnostics,
} from "./durable-script-repair-diagnostics.js";
import {
  createManualScriptValidationReplayReader,
} from "./manual-script-validation-replay.js";

type EditorialDatabasePool =
  ConstructorParameters<typeof PostgresStoryRepository>[0];

export const productionScriptPromptVersionNumberV2 = 2;
export const productionScriptPromptVersionNumberV3 = 3;

export interface CreateEditorialScriptReviewHandlersInput {
  readonly pool: EditorialDatabasePool;
  readonly llmProvider: LLMProvider;
  readonly pricingPolicy: LLMPricingPolicyV1;
  readonly limits: GenerateScriptStepLimits;
  readonly editorialFallbackPolicy?: EditorialFallbackPolicy;
  readonly scriptPromptVersionNumber?: number;
}

function positiveInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive safe integer.`);
  }
}

class ManualReplayAwareGenerateScriptStepHandler
  extends GenerateScriptStepHandler {
  public constructor(
    private readonly createManualReplayHandler:
      () => GenerateScriptStepHandler,
    ...baseArguments:
      ConstructorParameters<typeof GenerateScriptStepHandler>
  ) {
    super(...baseArguments);
  }

  public override execute(
    input: StepHandlerInput,
  ): Promise<StepHandlerResult> {
    if (!input.stepRun.manualRetry) {
      return super.execute(input);
    }

    return this.createManualReplayHandler().execute(input);
  }
}

/**
 * Production composition owned by S10BIS-011 only. The returned subset is
 * deliberately not wired into server activation until all ten PRE-S11
 * production handlers exist and the exact-complete registry guard passes.
 */
export function createEditorialScriptReviewProductionHandlers(
  input: CreateEditorialScriptReviewHandlersInput,
): readonly StepJobHandlerRegistration[] {
  positiveInteger(
    "limits.targetDurationMinutes",
    input.limits.targetDurationMinutes,
  );
  positiveInteger(
    "limits.maxOutputTokens",
    input.limits.maxOutputTokens,
  );
  positiveInteger("limits.timeoutMs", input.limits.timeoutMs);
  const scriptPromptVersionNumber =
    input.scriptPromptVersionNumber ?? scriptPromptVersionNumberV1;
  positiveInteger(
    "scriptPromptVersionNumber",
    scriptPromptVersionNumber,
  );

  if (
    input.limits.targetDurationMinutes < 6 ||
    input.limits.targetDurationMinutes > 8
  ) {
    throw new Error(
      "limits.targetDurationMinutes must be between 6 and 8.",
    );
  }

  const stories = new PostgresStoryRepository(input.pool);
  const scriptVersions =
    new PostgresScriptVersionRepository(input.pool);
  const providerRuns =
    new PostgresProviderRunRepository(input.pool);
  const runtimeAuthorities =
    new PostgresEditorialRuntimeAuthorityReader(input.pool);
  const authorities = new ResolveApprovedStoryAuthorities(
    runtimeAuthorities,
    stories,
    new PostgresStrategyVersionRepository(input.pool),
    new PostgresTemplateVersionAuthorityRepository(input.pool),
  );
  const buildContext = new BuildStoryPromptContext(
    new PostgresStoryContextRepository(input.pool),
    new ConservativeUtf8TokenEstimator(),
  );
  const canonicalContext =
    new BuildCanonicalEditorialScriptContext(
      buildContext,
      input.limits.targetDurationMinutes,
      false,
      scriptPromptVersionNumber,
    );
  const goldenEvaluations =
    new MaterializeProductionEditorialGoldenEvaluation(
      new BuildCanonicalEditorialScriptContext(
        buildContext,
        input.limits.targetDurationMinutes,
        true,
        scriptPromptVersionNumber,
      ),
      new PostgresEditorialGoldenEvaluationRepository(input.pool),
    );
  const generateScript = new GenerateScriptVersion(
    input.llmProvider,
    new LLMProviderRunRecorder(
      providerRuns,
      input.pricingPolicy,
    ),
    new CreateScriptVersion(scriptVersions),
  );
  const selectedScript = new SelectEditorialScriptVersion(
    new PostgresEditorialDossierRepository(input.pool), new CreateScriptVersion(scriptVersions),
    generateScript, input.pricingPolicy, input.editorialFallbackPolicy ?? { maximumMinor: 0, currency: input.pricingPolicy.currency },
  );
  const generateScriptWithDurableDiagnostics =
    withDurableScriptRepairDiagnostics(selectedScript);
  const generateScriptHandlerArguments = [
    authorities,
    canonicalContext,
    scriptVersions,
    providerRuns,
    generateScriptWithDurableDiagnostics,
    input.limits,
    scriptPromptVersionNumber,
  ] satisfies ConstructorParameters<typeof GenerateScriptStepHandler>;
  const generateScriptHandler =
    new ManualReplayAwareGenerateScriptStepHandler(
      () => new GenerateScriptStepHandler(
        authorities,
        canonicalContext,
        scriptVersions,
        createManualScriptValidationReplayReader(
          providerRuns,
          true,
        ),
        generateScriptWithDurableDiagnostics,
        input.limits,
        scriptPromptVersionNumber,
      ),
      ...generateScriptHandlerArguments,
    );

  return Object.freeze([
    Object.freeze({
      jobType: ensureStoryStepKey,
      stepKey: ensureStoryStepKey,
      handler: new EnsureStoryStepHandler(authorities),
    }),
    Object.freeze({
      jobType: generateScriptStepKey,
      stepKey: generateScriptStepKey,
      handler: generateScriptHandler,
    }),
    Object.freeze({
      jobType: reviewScriptStepKey,
      stepKey: reviewScriptStepKey,
      handler: new ReviewScriptStepHandler(
        authorities,
        scriptVersions,
        providerRuns,
        goldenEvaluations,
        scriptPromptVersionNumber,
      ),
    }),
  ]);
}
