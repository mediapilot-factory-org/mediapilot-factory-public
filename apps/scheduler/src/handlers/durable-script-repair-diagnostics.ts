import {
  LLMProviderError,
  StepExecutionError,
  llmRepairAttemptsExhaustedCode,
} from "@mediapilot/application";

import {
  openAIScriptTokenBudgetExhaustedCode,
} from "./openai-script-budget-guard.js";

export interface ScriptGenerationDelegate<TInput, TResult> {
  execute(input: TInput): Promise<TResult>;
}

function durableDetails(error: LLMProviderError): boolean {
  return (
    error.details !== undefined &&
    (
      error.code === llmRepairAttemptsExhaustedCode ||
      error.code === openAIScriptTokenBudgetExhaustedCode
    )
  );
}

/**
 * Production boundary that preserves only bounded Script diagnostics needed
 * for durable operator evidence. Raw invalid model output is never copied into
 * the workflow failure.
 */
export function withDurableScriptRepairDiagnostics<TInput, TResult>(
  delegate: ScriptGenerationDelegate<TInput, TResult>,
): ScriptGenerationDelegate<TInput, TResult> {
  return Object.freeze({
    execute: async (input: TInput): Promise<TResult> => {
      try {
        return await delegate.execute(input);
      } catch (error) {
        if (!(error instanceof LLMProviderError)) {
          throw error;
        }

        throw new StepExecutionError({
          classification:
            error.classification === "TRANSIENT" ||
            error.classification === "RATE_LIMIT"
              ? "TRANSIENT"
              : "PERMANENT",
          code: error.code,
          message: error.message,
          ...(durableDetails(error)
            ? { details: error.details }
            : {}),
          ...(error.retryAfterMs === undefined
            ? {}
            : { retryAfterMs: error.retryAfterMs }),
        });
      }
    },
  });
}
