import assert from "node:assert/strict";
import test from "node:test";

import type {
  Story,
  StrategyVersionV1,
  TemplateVersionAuthorityV1,
} from "@mediapilot/domain";

import {
  BuildCanonicalEditorialScriptContext,
  GenerateScriptStepHandler,
  generateScriptStepKey,
  scriptPromptKeyV1,
  type ApprovedStoryAuthorities,
  type EditorialRuntimeAuthority,
} from "../../src/editorial/editorial-script-review-step-handlers.js";
import {
  LLMPricingPolicyError,
  llmPricingPolicyMismatchCode,
} from "../../src/llm/llm-pricing-policy.js";
import {
  createPromptVersionId,
} from "../../src/prompt/prompt-identity.js";
import type {
  PreparedStoryPromptContextV1,
} from "../../src/story/story-prompt-context.js";
import type {
  StepHandlerInput,
} from "../../src/workflow/execute-step-job.js";
import {
  StepExecutionError,
} from "../../src/workflow/step-retry-policy.js";

const workspaceId = "93000000-0000-4000-8000-000000000001";
const storyId = "93000000-0000-4000-8000-000000000002";
const profileId = "93000000-0000-4000-8000-000000000003";
const strategyId = "93000000-0000-4000-8000-000000000004";
const templateId = "93000000-0000-4000-8000-000000000005";
const actorId = "93000000-0000-4000-8000-000000000006";
const workflowRunId = "workflow-run-v2";
const productionRunId = "production-run-v2";
const correlationId = "correlation-v2";
const scriptPromptVersionNumber = 2;
const promptVersionId = createPromptVersionId(
  workspaceId,
  scriptPromptKeyV1,
  scriptPromptVersionNumber,
);

function approvedAuthorities(): ApprovedStoryAuthorities {
  const now = new Date("2026-08-30T22:00:00.000Z");
  const story = {
    id: storyId,
    workspaceId,
    channelProfileId: profileId,
    status: "APPROVED",
    version: 10,
    factsVersion: 6,
    approvedBy: actorId,
    approvedAt: now,
    frozenStrategyVersionId: strategyId,
    frozenTemplateVersionId: templateId,
  } as unknown as Story;
  const strategy = {
    strategyVersionId: strategyId,
    workspaceId,
    channelProfileId: profileId,
    content: {
      editorialLanguage: "fr-FR",
      editorialStyle: "Clair et précis",
      editorialConstraints: ["Pas de spéculation"],
    },
  } as unknown as StrategyVersionV1;
  const template = {
    templateVersionId: templateId,
    workspaceId,
    channelProfileId: profileId,
    content: { duration: { formatClass: "STANDARD" } },
  } as unknown as TemplateVersionAuthorityV1;
  return { story, strategy, template };
}

function runtime(): EditorialRuntimeAuthority {
  return {
    workflowRunId,
    productionRunId,
    workspaceId,
    storyId,
    correlationId,
    strategyVersionId: strategyId,
    templateVersionId: templateId,
  };
}

function stepInput(): StepHandlerInput {
  return {
    stepRun: {
      id: "step-run-v2",
      workflowRunId,
      stepKey: generateScriptStepKey,
      status: "RUNNING",
      attemptCount: 1,
      maxAttempts: 1,
      manualRetryCount: 0,
      manualRetry: false,
      leaseOwner: "worker-v2",
      leaseExpiresAt: new Date("2026-08-30T22:01:00.000Z"),
      inputRef: {
        productionRunId,
        workspaceId,
        storyId,
        correlationId,
        frozenStrategyVersionId: strategyId,
        frozenTemplateVersionId: templateId,
      },
      version: 1,
      jobAttemptId: "job-attempt-v2",
    },
    signal: new AbortController().signal,
  };
}

function preparedContext(): PreparedStoryPromptContextV1 {
  return {
    snapshot: {
      workspaceId,
      story: { id: storyId },
    },
    storyVersion: 10,
    factsVersion: 6,
    language: "fr-FR",
    promptVersionId,
    inputHash: "c".repeat(64),
  } as unknown as PreparedStoryPromptContextV1;
}

test("canonical Script context can select the immutable PromptVersion v2 explicitly", async () => {
  let capturedPromptVersionId: string | undefined;
  const context = preparedContext();
  const canonical = new BuildCanonicalEditorialScriptContext(
    {
      execute: async (input) => {
        capturedPromptVersionId = input.promptVersionId;
        return context;
      },
    },
    8,
    false,
    scriptPromptVersionNumber,
  );

  await canonical.execute({
    workspaceId,
    storyId,
    authorities: approvedAuthorities(),
  });

  assert.equal(capturedPromptVersionId, promptVersionId);
});

test("generate_script preserves LLM pricing identity mismatch instead of masking it", async () => {
  let lineagePromptVersionId: string | undefined;
  const authorities = approvedAuthorities();
  const handler = new GenerateScriptStepHandler(
    {
      resolve: async () => authorities,
      resolveForStep: async () => ({
        runtime: runtime(),
        approved: authorities,
      }),
    },
    { execute: async () => preparedContext() },
    { findGenerated: async () => null },
    {
      findById: async () => null,
      findForGeneration: async (input) => {
        lineagePromptVersionId = input.promptVersionId;
        return [];
      },
    },
    {
      execute: async () => {
        throw new LLMPricingPolicyError(
          llmPricingPolicyMismatchCode,
          "Published provider/model identity does not match the active pricing policy.",
        );
      },
    },
    {
      targetDurationMinutes: 8,
      maxOutputTokens: 4_096,
      timeoutMs: 120_000,
    },
    scriptPromptVersionNumber,
  );

  await assert.rejects(handler.execute(stepInput()), (error: unknown) => {
    assert.ok(error instanceof StepExecutionError);
    assert.equal(error.code, llmPricingPolicyMismatchCode);
    assert.equal(error.classification, "PERMANENT");
    return true;
  });
  assert.equal(lineagePromptVersionId, promptVersionId);
});
