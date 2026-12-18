import {
  StepExecutionError,
} from "../workflow/step-retry-policy.js";
import type {
  StepHandler,
  StepHandlerInput,
  StepHandlerResult,
} from "../workflow/execute-step-job.js";
import {
  GenerateAudioMaster,
  GenerateAudioMasterError,
  type GenerateAudioMasterLimits,
} from "./generate-audio-master.js";

export const generateAudioMasterStepKey =
  "media.generate_voice";

export const generateAudioMasterRecoveryPolicy =
  "RECONCILE_BEFORE_REPLAY";

export type GenerateAudioMasterStepLimits = Readonly<
  Omit<GenerateAudioMasterLimits, "maxAttempts">
>;

function requiredInputRefString(
  inputRef: Readonly<Record<string, unknown>> | null,
  field: string,
): string {
  const value = inputRef?.[field];

  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > 1_024
  ) {
    throw new StepExecutionError({
      classification: "PERMANENT",
      code: "AUDIO_MASTER_STEP_INPUT_INVALID",
      message: `Audio Master step input ${field} is invalid.`,
    });
  }

  return value;
}

function mapFailure(error: unknown): never {
  if (error instanceof StepExecutionError) {
    throw error;
  }

  if (error instanceof GenerateAudioMasterError) {
    throw new StepExecutionError({
      classification:
        error.retryable ? "TRANSIENT" : "PERMANENT",
      code: error.code,
      message: error.message,
      ...(error.retryAfterMs === undefined
        ? {}
        : { retryAfterMs: error.retryAfterMs }),
      ...(error.reconcileBeforeReplay
        ? {
            details: Object.freeze({
              recoveryPolicy:
                generateAudioMasterRecoveryPolicy,
            }),
          }
        : {}),
    });
  }

  throw new StepExecutionError({
    classification: "PERMANENT",
    code: "AUDIO_MASTER_STEP_UNEXPECTED_ERROR",
    message:
      "Audio Master step failed with an unexpected error.",
    details: Object.freeze({
      recoveryPolicy: generateAudioMasterRecoveryPolicy,
    }),
  });
}

export class GenerateAudioMasterStepHandler
  implements StepHandler {
  public readonly stepKey = generateAudioMasterStepKey;
  public readonly recoveryPolicy =
    generateAudioMasterRecoveryPolicy;

  public constructor(
    private readonly generateAudioMaster:
      Pick<GenerateAudioMaster, "execute">,
    private readonly limits:
      GenerateAudioMasterStepLimits,
  ) {}

  public async execute(
    input: StepHandlerInput,
  ): Promise<StepHandlerResult> {
    if (input.stepRun.stepKey !== this.stepKey) {
      throw new StepExecutionError({
        classification: "PERMANENT",
        code: "AUDIO_MASTER_STEP_KEY_MISMATCH",
        message:
          "Audio Master handler received an incompatible step key.",
      });
    }

    if (input.signal.aborted) {
      throw new StepExecutionError({
        classification: "TRANSIENT",
        code: "AUDIO_MASTER_STEP_ABORTED",
        message:
          "Audio Master step was aborted before execution.",
      });
    }

    try {
      const result = await this.generateAudioMaster.execute({
        workspaceId: requiredInputRefString(
          input.stepRun.inputRef,
          "workspaceId",
        ),
        productionRunId: requiredInputRefString(
          input.stepRun.inputRef,
          "productionRunId",
        ),
        workflowRunId: input.stepRun.workflowRunId,
        stepRunId: input.stepRun.id,
        scriptVersionId: requiredInputRefString(
          input.stepRun.inputRef,
          "scriptVersionId",
        ),
        correlationId: requiredInputRefString(
          input.stepRun.inputRef,
          "correlationId",
        ),
        attemptNumber: input.stepRun.attemptCount,
        leaseOwner: input.stepRun.leaseOwner,
        limits: Object.freeze({
          ...this.limits,
          maxAttempts: input.stepRun.maxAttempts,
        }),
      });

      return Object.freeze({
        outputRef: Object.freeze({
          artifactId: result.artifactId,
          generationId: result.generationId,
          generationKey: result.generationKey,
          objectKey: result.objectKey,
          manifestSha256: result.manifestSha256,
          audioSha256: result.audioSha256,
          durationMs: result.durationMs,
          audioDurationMs: result.audioDurationMs,
          timingId: result.timingId,
          timingHash: result.timingHash,
          provenance: result.provenance,
          audioQualityAssessmentId:
            result.audioQualityAssessmentId,
          audioQualityAssessmentHash:
            result.audioQualityAssessmentHash,
          audioQualityPolicyHash:
            result.audioQualityPolicyHash,
          audioQualityDecision:
            result.audioQualityDecision,
          requiresReview: result.requiresReview,
          sizeBytes: result.sizeBytes,
          disposition: result.disposition,
        }),
      });
    } catch (error) {
      return mapFailure(error);
    }
  }
}
