import assert from "node:assert/strict";
import test from "node:test";

import type {
  ScriptVersion,
  Story,
  StrategyVersionV1,
  TemplateVersionAuthorityV1,
} from "@mediapilot/domain";

import {
  BuildCanonicalEditorialScriptContext,
  EnsureStoryStepHandler,
  GenerateScriptStepHandler,
  ResolveApprovedStoryAuthorities,
  ReviewScriptStepHandler,
  ensureStoryStepKey,
  generateScriptStepKey,
  reviewScriptStepKey,
  type EditorialRuntimeAuthority,
  type FindScriptVersionForReviewInput,
  type MaterializeEditorialGoldenEvaluationInput,
  type ProductionScriptProviderRunEvidence,
  type ProductionScriptProviderRunReader,
} from "../../src/editorial/editorial-script-review-step-handlers.js";
import {
  LLMProviderError,
} from "../../src/llm/llm-provider-error.js";
import type {
  BuildStoryPromptContextInput,
} from "../../src/story/build-story-prompt-context.js";
import type {
  PreparedStoryPromptContextV1,
} from "../../src/story/story-prompt-context.js";
import type {
  GenerateScriptVersionInput,
} from "../../src/script/generate-script-version.js";
import type {
  StepHandlerInput,
} from "../../src/workflow/execute-step-job.js";
import {
  StepExecutionError,
} from "../../src/workflow/step-retry-policy.js";

const workspaceId = "91000000-0000-4000-8000-000000000001";
const storyId = "91000000-0000-4000-8000-000000000002";
const profileId = "91000000-0000-4000-8000-000000000003";
const strategyId = "91000000-0000-4000-8000-000000000004";
const templateId = "91000000-0000-4000-8000-000000000005";
const actorId = "91000000-0000-4000-8000-000000000006";
const promptVersionId = "dfc9fa97-ab39-8c94-93f3-2febe6270492";
const workflowRunId = "workflow-run-1";
const productionRunId = "production-run-1";
const correlationId = "correlation-1";

function runtimeAuthority(
  overrides: Partial<EditorialRuntimeAuthority> = {},
): EditorialRuntimeAuthority {
  return {
    workflowRunId,
    productionRunId,
    workspaceId,
    storyId,
    correlationId,
    strategyVersionId: strategyId,
    templateVersionId: templateId,
    ...overrides,
  };
}

function runtimeAuthorityReader(
  value: EditorialRuntimeAuthority | null = runtimeAuthority(),
) {
  return { findForStep: async () => value };
}

function story(overrides: Partial<Story> = {}): Story {
  const now = new Date("2026-08-23T10:00:00.000Z");
  return {
    id: storyId,
    workspaceId,
    channelProfileId: profileId,
    topicCandidateId: null,
    title: "Une Story approuvée",
    angle: "Un angle sourcé",
    promise: "Une promesse éditoriale",
    whyNow: "Maintenant",
    viewerValue: "Comprendre",
    editorialOpportunityRef: null,
    differentiationStatement: null,
    audience: "Audience",
    summary: "Résumé",
    status: "APPROVED",
    riskLevel: "LOW",
    factsVersion: 2,
    frozenStrategyVersionId: strategyId,
    frozenTemplateVersionId: templateId,
    approvedBy: actorId,
    approvedAt: now,
    createdAt: now,
    updatedAt: now,
    version: 3,
    ...overrides,
  };
}

function strategy(
  overrides: Partial<StrategyVersionV1> = {},
): StrategyVersionV1 {
  return {
    schemaVersion: "strategy-version.v1",
    strategyVersionId: strategyId,
    workspaceId,
    channelProfileId: profileId,
    versionNumber: 1,
    status: "PUBLISHED",
    content: {
      editorialLanguage: "fr-FR",
      targetAudience: "Audience",
      editorialPromise: "Promesse",
      contentPillars: ["Faits"],
      editorialStyle: "Clair et précis",
      editorialConstraints: ["Pas de spéculation"],
    },
    contentHash: "a".repeat(64),
    createdAt: "2026-08-23T09:00:00.000Z",
    createdBy: actorId,
    publishedAt: "2026-08-23T09:30:00.000Z",
    publishedBy: actorId,
    ...overrides,
  };
}

function template(
  overrides: Partial<TemplateVersionAuthorityV1> = {},
): TemplateVersionAuthorityV1 {
  return {
    schemaVersion: "template-version-authority.v1",
    templateVersionId: templateId,
    workspaceId,
    channelProfileId: profileId,
    versionNumber: 1,
    status: "PUBLISHED",
    content: { duration: { formatClass: "STANDARD" } } as TemplateVersionAuthorityV1["content"],
    contentHash: "b".repeat(64),
    createdAt: "2026-08-23T09:00:00.000Z",
    createdBy: actorId,
    publishedAt: "2026-08-23T09:30:00.000Z",
    publishedBy: actorId,
    ...overrides,
  };
}

function resolver(
  storyValue: Story | null = story(),
  strategyValue: StrategyVersionV1 | null = strategy(),
  templateValue: TemplateVersionAuthorityV1 | null = template(),
  runtimeValue: EditorialRuntimeAuthority | null = runtimeAuthority(),
): ResolveApprovedStoryAuthorities {
  return new ResolveApprovedStoryAuthorities(
    runtimeAuthorityReader(runtimeValue),
    { findById: async () => storyValue },
    { getExact: async () => strategyValue },
    { getExact: async () => templateValue },
  );
}

function goldenEvaluationMaterializer() {
  return { async materialize() {} };
}

function stepInput(stepKey: string): StepHandlerInput {
  return {
    stepRun: {
      id: "step-run-1",
      workflowRunId,
      stepKey,
      status: "RUNNING",
      attemptCount: 1,
      maxAttempts: 3,
      manualRetryCount: 0,
      manualRetry: false,
      leaseOwner: "worker-1",
      leaseExpiresAt: new Date("2026-08-23T10:01:00.000Z"),
      inputRef: {
        productionRunId,
        workspaceId,
        storyId,
        correlationId,
        frozenStrategyVersionId: strategyId,
        frozenTemplateVersionId: templateId,
      },
      version: 1,
      jobAttemptId: "job-attempt-1",
    },
    signal: new AbortController().signal,
  };
}

function scriptVersion(
  overrides: Partial<ScriptVersion> = {},
): ScriptVersion {
  return {
    id: "script-version-1",
    storyId,
    versionNumber: 1,
    formatKey: "youtube-long",
    promptVersionId,
    providerRunId: "provider-run-1",
    language: "fr-FR",
    storyVersion: 3,
    factsVersion: 2,
    outputSchemaId: "script-output-v1",
    inputHash: "c".repeat(64),
    outputHash: "d".repeat(64),
    structuredOutput: {} as ScriptVersion["structuredOutput"],
    titleCandidate: "Titre",
    scriptText: "Script",
    wordCount: 100,
    estimatedDurationMs: 360_000,
    factMap: { version: 1, units: [] },
    status: "REVIEW",
    approvedBy: null,
    approvedAt: null,
    createdAt: new Date("2026-08-23T10:00:00.000Z"),
    units: [],
    ...overrides,
  };
}

function preparedContext(
  overrides: Partial<PreparedStoryPromptContextV1> = {},
): PreparedStoryPromptContextV1 {
  return {
    snapshot: {
      workspaceId,
      story: { id: storyId },
    },
    storyVersion: 3,
    factsVersion: 2,
    language: "fr-FR",
    promptVersionId,
    inputHash: "c".repeat(64),
    ...overrides,
  } as unknown as PreparedStoryPromptContextV1;
}

function canonicalContext(
  value: PreparedStoryPromptContextV1 = preparedContext(),
): { execute: () => Promise<PreparedStoryPromptContextV1> } {
  return { execute: async () => value };
}

function providerRun(
  overrides: Partial<ProductionScriptProviderRunEvidence> = {},
): ProductionScriptProviderRunEvidence {
  return {
    id: "provider-run-1",
    workspaceId,
    providerType: "LLM",
    operation: "script.generate-version",
    status: "SUCCEEDED",
    errorClassification: null,
    correlationId: "correlation-1",
    inputHash: "c".repeat(64),
    promptVersionId,
    ...overrides,
  };
}

function providerRunReader(
  options: Readonly<{
    byId?: ProductionScriptProviderRunEvidence | null;
    prior?: readonly ProductionScriptProviderRunEvidence[];
  }> = {},
): ProductionScriptProviderRunReader {
  const byId = options.byId === undefined
    ? providerRun()
    : options.byId;
  return {
    findById: async () => byId,
    findForGeneration: async () => options.prior ?? [],
  };
}

async function rejectsWithCode(
  operation: Promise<unknown>,
  code: string,
  classification: "PERMANENT" | "TRANSIENT" = "PERMANENT",
): Promise<void> {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(error instanceof StepExecutionError);
    assert.equal(error.code, code);
    assert.equal(error.classification, classification);
    return true;
  });
}

test("ensure_story proves the exact approved Story and frozen immutable authorities idempotently", async () => {
  const handler = new EnsureStoryStepHandler(resolver());
  const first = await handler.execute(stepInput(ensureStoryStepKey));
  const second = await handler.execute(stepInput(ensureStoryStepKey));

  assert.deepEqual(second, first);
  assert.deepEqual(first.outputRef, {
    schemaVersion: "editorial-authority-ref.v1",
    storyId,
    storyVersion: 3,
    factsVersion: 2,
    strategyVersionId: strategyId,
    strategyContentHash: "a".repeat(64),
    templateVersionId: templateId,
    templateContentHash: "b".repeat(64),
  });
});

test("ensure_story accepts an exact retired authority carrying publication evidence", async () => {
  const handler = new EnsureStoryStepHandler(
    resolver(
      story(),
      strategy({ status: "RETIRED" }),
      template({ status: "RETIRED" }),
    ),
  );

  await handler.execute(stepInput(ensureStoryStepKey));
});

test("ensure_story fails closed for absent, unapproved, cross-workspace, or divergent frozen authority", async () => {
  const cases: readonly [
    ResolveApprovedStoryAuthorities,
    string,
  ][] = [
    [resolver(null), "EDITORIAL_STORY_NOT_FOUND"],
    [
      resolver(story({ status: "READY_FOR_REVIEW" })),
      "EDITORIAL_STORY_NOT_APPROVED",
    ],
    [
      resolver(story({ workspaceId: `${workspaceId}-other` })),
      "EDITORIAL_STORY_AUTHORITY_MISMATCH",
    ],
    [
      resolver(story({ frozenStrategyVersionId: actorId })),
      "EDITORIAL_FROZEN_AUTHORITY_MISMATCH",
    ],
    [resolver(story(), null), "EDITORIAL_STRATEGY_AUTHORITY_UNAVAILABLE"],
    [resolver(story(), strategy(), null), "EDITORIAL_TEMPLATE_AUTHORITY_UNAVAILABLE"],
  ];

  for (const [authorityResolver, code] of cases) {
    await rejectsWithCode(
      new EnsureStoryStepHandler(authorityResolver).execute(
        stepInput(ensureStoryStepKey),
      ),
      code,
    );
  }
});

test("handlers reject wrong step keys and incomplete immutable input refs", async () => {
  const handler = new EnsureStoryStepHandler(resolver());
  await rejectsWithCode(
    handler.execute(stepInput(generateScriptStepKey)),
    "EDITORIAL_STEP_KEY_MISMATCH",
  );

  const missing = stepInput(ensureStoryStepKey);
  missing.stepRun.inputRef = { workspaceId, storyId };
  await rejectsWithCode(
    handler.execute(missing),
    "EDITORIAL_STEP_INPUT_INVALID",
  );
});

test("generate_script rejects replacement input correlation or Story before durable lineage and provider access", async () => {
  for (const replacement of [
    { correlationId: "correlation-2" },
    { storyId: "story-2" },
  ]) {
    let lineageReads = 0;
    let generationCalls = 0;
    const handler = new GenerateScriptStepHandler(
      resolver(),
      canonicalContext(),
      { findGenerated: async () => null },
      {
        findById: async () => null,
        findForGeneration: async () => {
          lineageReads += 1;
          return [providerRun({
            status: "UNKNOWN",
            errorClassification: "UNKNOWN_RESULT",
          })];
        },
      },
      {
        execute: async () => {
          generationCalls += 1;
          return scriptVersion();
        },
      },
      { targetDurationMinutes: 8, maxOutputTokens: 1, timeoutMs: 1 },
    );
    const input = stepInput(generateScriptStepKey);
    input.stepRun.inputRef = {
      ...input.stepRun.inputRef,
      ...replacement,
    };

    await rejectsWithCode(
      handler.execute(input),
      "EDITORIAL_STEP_INPUT_AUTHORITY_MISMATCH",
    );
    assert.equal(lineageReads, 0);
    assert.equal(generationCalls, 0);
  }
});

test("handlers reject replacement frozen authority and ProductionRun copies", async () => {
  for (const replacement of [
    { frozenStrategyVersionId: "strategy-2" },
    { frozenTemplateVersionId: "template-2" },
    { productionRunId: "production-run-2" },
  ]) {
    const input = stepInput(ensureStoryStepKey);
    input.stepRun.inputRef = {
      ...input.stepRun.inputRef,
      ...replacement,
    };
    await rejectsWithCode(
      new EnsureStoryStepHandler(resolver()).execute(input),
      "EDITORIAL_STEP_INPUT_AUTHORITY_MISMATCH",
    );
  }
});

test("generate_script uses the exact prompt v1 and Strategy editorial rules and returns REVIEW only", async () => {
  let contextInput: BuildStoryPromptContextInput | undefined;
  let generationInput: GenerateScriptVersionInput | undefined;
  const prepared = preparedContext();
  const canonical = new BuildCanonicalEditorialScriptContext(
    {
      execute: async (input) => {
        contextInput = input;
        return prepared;
      },
    },
    8,
  );
  const handler = new GenerateScriptStepHandler(
    resolver(),
    canonical,
    { findGenerated: async () => null },
    providerRunReader(),
    {
      execute: async (input) => {
        generationInput = input;
        return scriptVersion();
      },
    },
    {
      targetDurationMinutes: 8,
      maxOutputTokens: 4_096,
      timeoutMs: 60_000,
    },
  );

  const result = await handler.execute(
    stepInput(generateScriptStepKey),
  );

  assert.deepEqual(contextInput, {
    workspaceId,
    storyId,
    promptVersionId,
    kind: "SCRIPT",
    targetDurationMinutes: 8,
    editorialRules: {
      tone: "Clair et précis",
      forbiddenPatterns: ["Pas de spéculation"],
    },
  });
  assert.deepEqual(generationInput, {
    context: prepared,
    formatKey: "youtube-long",
    correlationId: "correlation-1",
    maxOutputTokens: 4_096,
    timeoutMs: 60_000,
  });
  assert.equal(result.outputRef["status"], "REVIEW");
  assert.equal(result.outputRef["scriptVersionId"], "script-version-1");
  assert.equal("approvedBy" in result.outputRef, false);
});

test("canonical Script context requires exact Strategy language equality", async () => {
  const canonical = new BuildCanonicalEditorialScriptContext(
    {
      execute: async () =>
        preparedContext({ language: "fr-CA" }),
    },
    8,
  );
  const authorities = await resolver().resolve({
    workspaceId,
    storyId,
    strategyVersionId: strategyId,
    templateVersionId: templateId,
  });

  await rejectsWithCode(
    canonical.execute({ workspaceId, storyId, authorities }),
    "EDITORIAL_SCRIPT_CONTEXT_MISMATCH",
  );
});

test("generate_script rejects divergent durable results and never represents them as approved", async () => {
  const prepared = preparedContext();
  const handler = new GenerateScriptStepHandler(
    resolver(),
    canonicalContext(prepared),
    { findGenerated: async () => null },
    providerRunReader(),
    {
      execute: async () =>
        scriptVersion({
          status: "APPROVED",
          approvedBy: actorId,
          approvedAt: new Date(),
        }),
    },
    { targetDurationMinutes: 8, maxOutputTokens: 1, timeoutMs: 1 },
  );

  await rejectsWithCode(
    handler.execute(stepInput(generateScriptStepKey)),
    "EDITORIAL_SCRIPT_RESULT_MISMATCH",
  );
});

test("generate_script rejects a returned inputHash different from the canonical context", async () => {
  let generationCalls = 0;
  const handler = new GenerateScriptStepHandler(
    resolver(),
    canonicalContext(preparedContext({ inputHash: "c".repeat(64) })),
    { findGenerated: async () => null },
    providerRunReader(),
    {
      execute: async () => {
        generationCalls += 1;
        return scriptVersion({ inputHash: "e".repeat(64) });
      },
    },
    { targetDurationMinutes: 8, maxOutputTokens: 1, timeoutMs: 1 },
  );

  await rejectsWithCode(
    handler.execute(stepInput(generateScriptStepKey)),
    "EDITORIAL_SCRIPT_RESULT_MISMATCH",
  );
  assert.equal(generationCalls, 1);
});

test("generate_script reuses a durable canonical ScriptVersion without another provider execution", async () => {
  const prepared = preparedContext();
  let generationCalls = 0;
  const existing = scriptVersion();
  const handler = new GenerateScriptStepHandler(
    resolver(),
    canonicalContext(prepared),
    {
      findGenerated: async (input) => {
        assert.equal(input.providerRunId, "provider-run-1");
        return existing;
      },
    },
    providerRunReader({ prior: [providerRun()] }),
    {
      execute: async () => {
        generationCalls += 1;
        return existing;
      },
    },
    { targetDurationMinutes: 8, maxOutputTokens: 1, timeoutMs: 1 },
  );

  const result = await handler.execute(stepInput(generateScriptStepKey));
  assert.equal(generationCalls, 0);
  assert.equal(result.outputRef["scriptVersionId"], existing.id);
});

test("generate_script fails closed when an existing production Script lacks exact ProviderRun evidence", async () => {
  const cases: readonly [
    ScriptVersion,
    ProductionScriptProviderRunEvidence | null,
  ][] = [
    [scriptVersion({ providerRunId: null }), providerRun()],
    [scriptVersion(), null],
    [scriptVersion(), providerRun({ workspaceId: `${workspaceId}-other` })],
    [scriptVersion(), providerRun({ providerType: "TTS" })],
    [scriptVersion(), providerRun({ operation: "other.operation" })],
    [scriptVersion(), providerRun({ status: "FAILED" })],
    [scriptVersion(), providerRun({ inputHash: "e".repeat(64) })],
    [scriptVersion(), providerRun({ promptVersionId: actorId })],
  ];

  for (const [existing, evidence] of cases) {
    let generationCalls = 0;
    const handler = new GenerateScriptStepHandler(
      resolver(),
      canonicalContext(),
      { findGenerated: async () => existing },
      providerRunReader({
        byId: evidence,
        prior: [providerRun()],
      }),
      {
        execute: async () => {
          generationCalls += 1;
          return existing;
        },
      },
      { targetDurationMinutes: 8, maxOutputTokens: 1, timeoutMs: 1 },
    );

    await rejectsWithCode(
      handler.execute(stepInput(generateScriptStepKey)),
      "EDITORIAL_SCRIPT_PROVIDER_RUN_INVALID",
    );
    assert.equal(generationCalls, 0);
  }
});

test("generate_script never replays after an uncertain, orphan successful, or non-retryable ProviderRun", async () => {
  for (const prior of [
    providerRun({ providerType: "EDITORIAL_IMPORT", generationClaimStatus: "CLAIMED" }),
    providerRun({ providerType: "EDITORIAL_IMPORT", generationClaimStatus: "BLOCKED" }),
    providerRun({ providerType: "EDITORIAL_IMPORT" }),
    providerRun({ generationClaimStatus: "BLOCKED" }),
    providerRun({ status: "STARTED" }),
    providerRun({
      status: "UNKNOWN",
      errorClassification: "UNKNOWN_RESULT",
    }),
    providerRun({ status: "SUCCEEDED" }),
    providerRun({
      status: "FAILED",
      errorClassification: "VALIDATION",
    }),
  ]) {
    let generationCalls = 0;
    const handler = new GenerateScriptStepHandler(
      resolver(),
      canonicalContext(),
      { findGenerated: async () => null },
      providerRunReader({ prior: [prior] }),
      {
        execute: async () => {
          generationCalls += 1;
          return scriptVersion();
        },
      },
      { targetDurationMinutes: 8, maxOutputTokens: 1, timeoutMs: 1 },
    );

    await rejectsWithCode(
      handler.execute(stepInput(generateScriptStepKey)),
      "EDITORIAL_SCRIPT_PROVIDER_RECONCILIATION_REQUIRED",
    );
    assert.equal(generationCalls, 0);
  }
});

test("generate_script finds UNKNOWN by durable lineage before rebuilding a changed duration context", async () => {
  let contextCalls = 0;
  let generationCalls = 0;
  const handler = new GenerateScriptStepHandler(
    resolver(),
    {
      execute: async () => {
        contextCalls += 1;
        return preparedContext({ inputHash: "e".repeat(64) });
      },
    },
    { findGenerated: async () => null },
    providerRunReader({
      prior: [providerRun({
        status: "UNKNOWN",
        errorClassification: "UNKNOWN_RESULT",
        inputHash: "c".repeat(64),
      })],
    }),
    {
      execute: async () => {
        generationCalls += 1;
        return scriptVersion();
      },
    },
    { targetDurationMinutes: 8, maxOutputTokens: 1, timeoutMs: 1 },
  );

  await rejectsWithCode(
    handler.execute(stepInput(generateScriptStepKey)),
    "EDITORIAL_SCRIPT_PROVIDER_RECONCILIATION_REQUIRED",
  );
  assert.equal(contextCalls, 0);
  assert.equal(generationCalls, 0);
});

test("generate_script rejects transient retry input drift before the provider call", async () => {
  let generationCalls = 0;
  const handler = new GenerateScriptStepHandler(
    resolver(),
    canonicalContext(preparedContext({ inputHash: "e".repeat(64) })),
    { findGenerated: async () => null },
    providerRunReader({
      prior: [providerRun({
        status: "FAILED",
        errorClassification: "TRANSIENT",
        inputHash: "c".repeat(64),
      })],
    }),
    {
      execute: async () => {
        generationCalls += 1;
        return scriptVersion();
      },
    },
    { targetDurationMinutes: 8, maxOutputTokens: 1, timeoutMs: 1 },
  );

  await rejectsWithCode(
    handler.execute(stepInput(generateScriptStepKey)),
    "EDITORIAL_SCRIPT_INPUT_DRIFT",
  );
  assert.equal(generationCalls, 0);
});

test("generate_script leaves a genuinely FAILED prior attempt to the StepRun retry authority", async () => {
  let generationCalls = 0;
  const handler = new GenerateScriptStepHandler(
    resolver(),
    canonicalContext(),
    { findGenerated: async () => null },
    providerRunReader({
      prior: [providerRun({
        status: "FAILED",
        errorClassification: "TRANSIENT",
      })],
    }),
    {
      execute: async () => {
        generationCalls += 1;
        return scriptVersion();
      },
    },
    { targetDurationMinutes: 8, maxOutputTokens: 1, timeoutMs: 1 },
  );

  await handler.execute(stepInput(generateScriptStepKey));
  assert.equal(generationCalls, 1);
});

test("generate_script maps provider retry classes without leaking unknown errors", async () => {
  const prepared = preparedContext();

  for (const [providerClassification, expectedClassification] of [
    ["RATE_LIMIT", "TRANSIENT"],
    ["VALIDATION", "PERMANENT"],
    ["UNKNOWN_RESULT", "PERMANENT"],
  ] as const) {
    const handler = new GenerateScriptStepHandler(
      resolver(),
      canonicalContext(prepared),
      { findGenerated: async () => null },
      providerRunReader(),
      {
        execute: async () => {
          throw new LLMProviderError({
            classification: providerClassification,
            code: `LLM_${providerClassification}`,
            message: "Provider failure",
            retryAfterMs: 12,
          });
        },
      },
      { targetDurationMinutes: 8, maxOutputTokens: 1, timeoutMs: 1 },
    );

    await rejectsWithCode(
      handler.execute(stepInput(generateScriptStepKey)),
      `LLM_${providerClassification}`,
      expectedClassification,
    );
  }
});

test("review_script blocks REVIEW and REJECTED versions without waiting or approval mutation", async () => {
  for (const [status, code] of [
    ["REVIEW", "SCRIPT_REVIEW_PENDING"],
    ["REJECTED", "SCRIPT_REVIEW_REJECTED"],
  ] as const) {
    let reads = 0;
    const handler = new ReviewScriptStepHandler(
      resolver(),
      {
        findForReview: async () => {
          reads += 1;
          return scriptVersion({ status });
        },
      },
      providerRunReader({ prior: [providerRun()] }),
      goldenEvaluationMaterializer(),
    );

    await rejectsWithCode(
      handler.execute(stepInput(reviewScriptStepKey)),
      code,
    );
    assert.equal(reads, 1);
  }
});

test("review_script rejects absent or inconsistent approval evidence", async () => {
  const cases: readonly [ScriptVersion | null, string][] = [
    [null, "SCRIPT_REVIEW_VERSION_NOT_FOUND"],
    [
      scriptVersion({ storyVersion: 4 }),
      "SCRIPT_REVIEW_AUTHORITY_MISMATCH",
    ],
    [
      scriptVersion({
        status: "APPROVED",
        approvedBy: null,
        approvedAt: null,
      }),
      "SCRIPT_REVIEW_APPROVAL_INVALID",
    ],
    [scriptVersion({ status: "DRAFT" }), "SCRIPT_REVIEW_APPROVAL_INVALID"],
  ];

  for (const [value, code] of cases) {
    const handler = new ReviewScriptStepHandler(
      resolver(),
      { findForReview: async () => value },
      providerRunReader({ prior: [providerRun()] }),
      goldenEvaluationMaterializer(),
    );
    await rejectsWithCode(
      handler.execute(stepInput(reviewScriptStepKey)),
      code,
    );
  }
});

test("review_script rejects a ScriptVersion outside the durable ProviderRun inputHash", async () => {
  let readerInput: FindScriptVersionForReviewInput | undefined;
  const handler = new ReviewScriptStepHandler(
    resolver(),
    {
      findForReview: async (input) => {
        readerInput = input;
        return scriptVersion({
          inputHash: "e".repeat(64),
          status: "APPROVED",
          approvedBy: actorId,
          approvedAt: new Date("2026-08-23T11:00:00.000Z"),
        });
      },
    },
    providerRunReader({ prior: [providerRun()] }),
    goldenEvaluationMaterializer(),
  );

  await rejectsWithCode(
    handler.execute(stepInput(reviewScriptStepKey)),
    "SCRIPT_REVIEW_AUTHORITY_MISMATCH",
  );
  assert.equal(readerInput?.providerRunId, "provider-run-1");
});

test("review_script rejects APPROVED content without matching production ProviderRun evidence", async () => {
  const handler = new ReviewScriptStepHandler(
    resolver(),
    {
      findForReview: async () =>
        scriptVersion({
          providerRunId: null,
          status: "APPROVED",
          approvedBy: actorId,
          approvedAt: new Date("2026-08-23T11:00:00.000Z"),
        }),
    },
    providerRunReader({ prior: [providerRun()] }),
    goldenEvaluationMaterializer(),
  );

  await rejectsWithCode(
    handler.execute(stepInput(reviewScriptStepKey)),
    "EDITORIAL_SCRIPT_PROVIDER_RUN_INVALID",
  );
});

test("review_script advances only an exact durably APPROVED ScriptVersion", async () => {
  let readerInput: FindScriptVersionForReviewInput | undefined;
  let goldenInput: MaterializeEditorialGoldenEvaluationInput | undefined;
  const approvedAt = new Date("2026-08-23T11:00:00.000Z");
  const approvedScript = scriptVersion({
    status: "APPROVED",
    approvedBy: actorId,
    approvedAt,
  });
  const handler = new ReviewScriptStepHandler(
    resolver(),
    {
      findForReview: async (input) => {
        readerInput = input;
        return approvedScript;
      },
    },
    providerRunReader({ prior: [providerRun()] }),
    {
      materialize: async (input) => {
        goldenInput = input;
      },
    },
  );

  const retry = stepInput(reviewScriptStepKey);
  retry.stepRun.manualRetry = true;
  retry.stepRun.manualRetryCount = 1;
  const result = await handler.execute(retry);
  assert.deepEqual(readerInput, {
    workspaceId,
    storyId,
    formatKey: "youtube-long",
    promptVersionId,
    storyVersion: 3,
    factsVersion: 2,
    providerRunId: "provider-run-1",
  });
  assert.equal(result.outputRef["status"], "APPROVED");
  assert.equal(result.outputRef["approvedBy"], actorId);
  assert.equal(result.outputRef["approvedAt"], approvedAt.toISOString());
  assert.equal(goldenInput?.workspaceId, workspaceId);
  assert.equal(goldenInput?.storyId, storyId);
  assert.equal(goldenInput?.scriptVersion, approvedScript);
  assert.equal(goldenInput?.authorities.story.id, storyId);
});

test("a corrected successor imports a new REVIEW script but an ordinary successor cannot generate replacement content",async()=>{
 for(const corrected of [false,true]) {
  let generated=0;
  const runtime=runtimeAuthority({previousKickoffReceiptId:"prior-receipt",...(corrected?{previousEditorialDossierContentHash:"a".repeat(64)}:{})});
  const handler=new GenerateScriptStepHandler(resolver(story(),strategy(),template(),runtime),canonicalContext(preparedContext()),
    {findGenerated:async()=>null},providerRunReader(),{execute:async()=>{generated++;return scriptVersion();}},
    {targetDurationMinutes:8,maxOutputTokens:4096,timeoutMs:60000});
  if(corrected)assert.equal((await handler.execute(stepInput(generateScriptStepKey))).outputRef["status"],"REVIEW");
  else await rejectsWithCode(handler.execute(stepInput(generateScriptStepKey)),"EDITORIAL_SCRIPT_PROVIDER_RUN_INVALID");
  assert.equal(generated,corrected?1:0);
 }
});
