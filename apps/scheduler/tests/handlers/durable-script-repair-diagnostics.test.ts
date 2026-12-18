import assert from "node:assert/strict";
import test from "node:test";

import {
  LLMProviderError,
  StepExecutionError,
  llmRepairAttemptsExhaustedCode,
} from "@mediapilot/application";

import {
  withDurableScriptRepairDiagnostics,
} from "../../src/handlers/durable-script-repair-diagnostics.js";
import {
  openAIScriptTokenBudgetExhaustedCode,
} from "../../src/handlers/openai-script-budget-guard.js";

test("preserves bounded Script repair diagnostics for durable StepRun evidence", async () => {
  const diagnostics = Object.freeze({
    attemptCount: 3,
    maxRepairAttempts: 2,
    schemaId: "mediapilot://prompts/script/output/v1",
    issues: Object.freeze([
      Object.freeze({
        path: "$.metadata.wordCount",
        code: "SCRIPT_WORD_COUNT_OUT_OF_RANGE",
        message:
          "The locally validated Script output violates this constraint.",
      }),
    ]),
    issuesTruncated: false,
  });

  const delegate = withDurableScriptRepairDiagnostics({
    execute: async (_input: { readonly storyId: string }) => {
      throw new LLMProviderError({
        classification: "VALIDATION",
        code: llmRepairAttemptsExhaustedCode,
        message:
          "The Script output remained invalid after the bounded repair sequence.",
        details: diagnostics,
      });
    },
  });

  await assert.rejects(
    delegate.execute({ storyId: "story-1" }),
    (error: unknown) => {
      assert.ok(error instanceof StepExecutionError);
      assert.equal(error.classification, "PERMANENT");
      assert.equal(error.code, llmRepairAttemptsExhaustedCode);
      assert.deepEqual(error.details, diagnostics);
      return true;
    },
  );
});

test("preserves bounded OpenAI token-budget evidence without raw output", async () => {
  const diagnostics = Object.freeze({
    reason: "max_output_tokens",
    maxOutputTokens: 8_192,
  });
  const delegate = withDurableScriptRepairDiagnostics({
    execute: async (_input: { readonly storyId: string }) => {
      throw new LLMProviderError({
        classification: "PERMANENT",
        code: openAIScriptTokenBudgetExhaustedCode,
        message:
          "OpenAI exhausted the configured Script output token budget before completing the structured response.",
        details: diagnostics,
      });
    },
  });

  await assert.rejects(
    delegate.execute({ storyId: "story-1" }),
    (error: unknown) => {
      assert.ok(error instanceof StepExecutionError);
      assert.equal(error.classification, "PERMANENT");
      assert.equal(error.code, openAIScriptTokenBudgetExhaustedCode);
      assert.deepEqual(error.details, diagnostics);
      return true;
    },
  );
});

test("does not broaden durable details for unrelated LLM failures", async () => {
  const delegate = withDurableScriptRepairDiagnostics({
    execute: async (_input: { readonly storyId: string }) => {
      throw new LLMProviderError({
        classification: "VALIDATION",
        code: "OPENAI_JSON_SCHEMA_REQUIRED",
        message: "Structured Outputs require a JSON Schema.",
        details: {
          diagnostic: "provider-local-detail",
        },
      });
    },
  });

  await assert.rejects(
    delegate.execute({ storyId: "story-1" }),
    (error: unknown) => {
      assert.ok(error instanceof StepExecutionError);
      assert.equal(error.classification, "PERMANENT");
      assert.equal(error.code, "OPENAI_JSON_SCHEMA_REQUIRED");
      assert.equal(error.details, undefined);
      return true;
    },
  );
});
