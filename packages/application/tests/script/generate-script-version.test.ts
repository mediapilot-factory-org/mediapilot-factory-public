import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type {
  PromptJsonObject,
  ScriptVersion,
} from "@mediapilot/domain";

import {
  computeStoryPromptInputIdentityV1,
  CreateScriptVersion,
  GenerateScriptVersion,
  LLMProviderError,
  LLMProviderRunRecorder,
  ScriptRepairPolicyError,
  llmPricingPolicyMismatchCode,
  llmRepairAttemptsExhaustedCode,
  type FinalizeProviderRunInput,
  type LLMGenerationRequest,
  type LLMGenerationResult,
  type LLMProvider,
  type LLMPricingPolicyV1,
  type PersistScriptVersionInput,
  type PreparedScriptPromptContextV1,
  type ProviderRunRepository,
  type ScriptVersionRepository,
  type StartProviderRunInput,
} from "../../src/index.js";

function isObject(value: unknown): value is PromptJsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function loadObject(path: string): Promise<PromptJsonObject> {
  const value: unknown = JSON.parse(
    await readFile(new URL(path, import.meta.url), "utf8"),
  );
  if (!isObject(value)) {
    throw new Error("Fixture must be an object");
  }
  return value;
}

const outputSchema = await loadObject(
  "../../../db/prompts/v1/schemas/script-output.v1.json",
);
const publishedModelPolicy = await loadObject(
  "../../../db/prompts/v1/policies/glm-5.2-structured.v1.json",
);

const scriptedPublishedModelPolicy =
  Object.freeze({
    ...publishedModelPolicy,
    providerFamily: "scripted",
    model: "scripted-v1",
  }) as PromptJsonObject;

const scriptedPricingPolicy:
  LLMPricingPolicyV1 = Object.freeze({
    version: 1,
    pricingVersion: "scripted-test-v1",
    provider: "scripted",
    model: "scripted-v1",
    currency: "USD",
    effectiveFrom:
      "2026-07-23T00:00:00.000Z",
    inputPriceMinorPerMillionTokens: 100,
    outputPriceMinorPerMillionTokens: 200,
    rounding: "CEIL_TOTAL_TO_MINOR",
  });

function words(count: number): string {
  return Array.from(
    { length: count },
    (_, index) => `mot${index + 1}`,
  ).join(" ");
}

function validOutput(): Readonly<Record<string, unknown>> {
  return Object.freeze({
    titleCandidate: "Titre original",
    hook: "Ouverture",
    sections: Object.freeze([Object.freeze({
      heading: "Partie factuelle",
      narration: words(898),
      factIds: Object.freeze(["fact-1"]),
      visualIntent: "Illustration abstraite originale",
    })]),
    conclusion: "Conclusion",
    metadata: Object.freeze({
      wordCount: 900,
      estimatedDurationSeconds: 420,
    }),
    warnings: Object.freeze([]),
  });
}

function invalidOutput(secret = "SECRET_RAW_OUTPUT"):
Readonly<Record<string, unknown>> {
  return Object.freeze({ unexpected: secret });
}

function manyInvalidDiagnosticsOutput(): Readonly<Record<string, unknown>> {
  return Object.freeze({
    titleCandidate: "SECRET_RAW_OUTPUT",
    hook: "Ouverture",
    sections: Object.freeze(Array.from(
      { length: 30 },
      (_, index) => Object.freeze({
        heading: " ",
        narration: `narration${index}`,
        factIds: Object.freeze([`SECRET_FACT_${index}`]),
        visualIntent: " ",
      }),
    )),
    conclusion: "Conclusion",
    metadata: Object.freeze({
      wordCount: 32,
      estimatedDurationSeconds: 420,
    }),
    warnings: Object.freeze([]),
  });
}

function modelPolicyWith(
  maxRepairAttempts: string | number | null,
): PromptJsonObject {
  return Object.freeze({
    ...scriptedPublishedModelPolicy,
    maxRepairAttempts,
  }) as PromptJsonObject;
}

function modelPolicyWithoutRepairLimit(): PromptJsonObject {
  return Object.freeze(Object.fromEntries(
    Object.entries(scriptedPublishedModelPolicy).filter(
      ([key]) => key !== "maxRepairAttempts",
    ),
  )) as PromptJsonObject;
}

function preparedContext(
  modelPolicy:
    PromptJsonObject =
      scriptedPublishedModelPolicy,
): PreparedScriptPromptContextV1 {
  const facts = Object.freeze([Object.freeze({
    id: "fact-1",
    statement: "Fait vérifié",
    sourceIds: Object.freeze(["source-1"]),
  })]);
  const snapshot = Object.freeze({
    version: 1 as const,
    workspaceId: "workspace-1",
    story: Object.freeze({
      id: "story-1",
      channelProfileId: "profile-1",
      angle: "Angle",
      promise: "Promesse",
      whyNow: "Maintenant",
      viewerValue: "Valeur",
      editorialOpportunityRef: null,
      differentiationStatement: null,
      audience: "Audience",
      version: 2,
      factsVersion: 3,
    }),
    channelProfile: Object.freeze({
      id: "profile-1",
      language: "fr-FR",
      version: 1,
    }),
    facts,
    authorizedSources: Object.freeze(["source-1"]),
  });
  const payload = Object.freeze({
    angle: "Angle",
    promise: "Promesse",
    whyNow: "Maintenant",
    viewerValue: "Valeur",
    approvedFacts: Object.freeze([Object.freeze({
      id: "fact-1",
      statement: "Fait vérifié",
    })]),
    audience: "Audience",
    targetDurationMinutes: 7,
    editorialRules: Object.freeze({
      tone: "pédagogique",
      forbiddenPatterns: Object.freeze(["motif interdit"]),
    }),
  });
  const identity = computeStoryPromptInputIdentityV1({
    kind: "SCRIPT",
    snapshot,
    payload,
    promptKey: "script.youtube-long.fr",
    promptVersionId: "prompt-1",
    systemInstruction: "Instruction système",
    developerInstruction: "Instruction développeur",
  });

  return Object.freeze({
    version: 1,
    kind: "SCRIPT",
    snapshot,
    payload,
    promptKey: "script.youtube-long.fr",
    promptVersionId: "prompt-1",
    systemInstruction: "Instruction système",
    developerInstruction: "Instruction développeur",
    userInstruction: identity.userInstruction,
    inputHash: identity.inputHash,
    outputSchema,
    modelPolicy,
    language: "fr-FR",
    facts,
    targetDurationMinutes: 7,
    maxTokens: 8000,
    estimatedTokens: 100,
    storyVersion: 2,
    factsVersion: 3,
  });
}

type ProviderStep =
  | Readonly<{ output: unknown }>
  | Readonly<{ error: Error }>;

class ScriptedProvider implements LLMProvider {
  public readonly requests: LLMGenerationRequest<unknown>[] = [];
  private position = 0;

  public constructor(
    private readonly steps: readonly ProviderStep[],
  ) {}

  public async generate<TOutput>(
    request: LLMGenerationRequest<TOutput>,
  ): Promise<LLMGenerationResult<TOutput>> {
    this.requests.push(
      request as LLMGenerationRequest<unknown>,
    );
    const step = this.steps[this.position];
    this.position += 1;

    if (step === undefined) {
      throw new Error("Unexpected provider call");
    }
    if ("error" in step) {
      throw step.error;
    }

    return Object.freeze({
      output: step.output as TOutput,
      usage: Object.freeze({
        inputTokens: 100,
        outputTokens: 200,
      }),
      metadata: Object.freeze({
        provider: "scripted",
        model: "scripted-v1",
      }),
    });
  }
}

class CapturingProviderRunRepository
  implements ProviderRunRepository {
  public readonly starts:
    StartProviderRunInput[] = [];

  public readonly finalizations:
    FinalizeProviderRunInput[] = [];

  public async start(
    input: StartProviderRunInput,
  ): Promise<void> {
    this.starts.push(input);
  }

  public async finalize(
    input: FinalizeProviderRunInput,
  ): Promise<void> {
    this.finalizations.push(input);
  }
}

class CapturingRepository implements ScriptVersionRepository {
  public readonly inputs: PersistScriptVersionInput[] = [];

  public async persist(
    input: PersistScriptVersionInput,
  ): Promise<ScriptVersion> {
    this.inputs.push(input);
    return Object.freeze({
      ...input,
      versionNumber: 1,
      approvedBy: null,
      approvedAt: null,
      createdAt: new Date("2026-07-23T00:00:00.000Z"),
      units: Object.freeze(input.units.map((unit) => Object.freeze({
        ...unit,
        scriptVersionId: input.id,
      }))),
    });
  }
}

class FailingRepository implements ScriptVersionRepository {
  public calls = 0;

  public async persist(
    _input: PersistScriptVersionInput,
  ): Promise<ScriptVersion> {
    this.calls += 1;
    throw new LLMProviderError({
      classification: "VALIDATION",
      code: "LLM_OUTPUT_VALIDATION_FAILED",
      message: "Repository failure must not be repaired",
      details: { secret: "REPOSITORY_SECRET" },
    });
  }
}

function generation(
  provider: LLMProvider,
  repository: ScriptVersionRepository,
  providerRuns:
    ProviderRunRepository =
      new CapturingProviderRunRepository(),
): GenerateScriptVersion {
  let idSequence = 0;
  let clockSequence = 0;

  const recorder =
    new LLMProviderRunRecorder(
      providerRuns,
      scriptedPricingPolicy,
      {
        createId: () => {
          const attempt =
            Math.floor(idSequence / 2) + 1;

          const id =
            idSequence % 2 === 0
              ? `provider-run-${attempt}`
              : `cost-entry-${attempt}`;

          idSequence += 1;
          return id;
        },
        now: () => {
          const date = new Date(
            Date.UTC(
              2026,
              6,
              23,
              10,
              0,
              0,
              clockSequence * 10,
            ),
          );

          clockSequence += 1;
          return date;
        },
      },
    );

  return new GenerateScriptVersion(
    provider,
    recorder,
    new CreateScriptVersion(repository),
  );
}

function execute(
  useCase: GenerateScriptVersion,
  context: PreparedScriptPromptContextV1 = preparedContext(),
): Promise<ScriptVersion> {
  return useCase.execute({
    context,
    formatKey: "youtube-long",
    correlationId: "correlation-1",
    maxOutputTokens: 4000,
    timeoutMs: 30_000,
  });
}

test("persists the deterministic word count without a repair", async () => {
  const providerMetadata = Object.freeze({
    wordCount: 7,
    estimatedDurationSeconds: 420,
  });
  const providerOutput = Object.freeze({
    ...validOutput(),
    metadata: providerMetadata,
  });
  const provider = new ScriptedProvider([
    { output: providerOutput },
  ]);
  const repository = new CapturingRepository();
  const providerRuns =
    new CapturingProviderRunRepository();
  const context = preparedContext();

  const result = await execute(
    generation(
      provider,
      repository,
      providerRuns,
    ),
    context,
  );

  assert.equal(result.status, "REVIEW");
  assert.equal(provider.requests.length, 1);
  assert.equal(repository.inputs.length, 1);
  assert.equal(providerRuns.starts.length, 1);
  assert.equal(
    providerRuns.finalizations.length,
    1,
  );
  assert.equal(
    providerRuns.finalizations[0]?.status,
    "SUCCEEDED",
  );
  assert.equal(
    repository.inputs[0]?.providerRunId,
    "provider-run-1",
  );
  assert.equal(
    result.structuredOutput.metadata.wordCount,
    900,
  );
  assert.equal(
    repository.inputs[0]?.structuredOutput
      .metadata.wordCount,
    900,
  );
  assert.equal(
    repository.inputs[0]?.wordCount,
    900,
  );
  assert.equal(
    providerMetadata.wordCount,
    7,
  );
  assert.equal(
    providerOutput.metadata,
    providerMetadata,
  );
  assert.notEqual(
    result.structuredOutput,
    providerOutput,
  );
  assert.deepEqual(
    {
      ...result.structuredOutput,
      metadata: {
        ...result.structuredOutput.metadata,
        wordCount:
          providerMetadata.wordCount,
      },
    },
    providerOutput,
  );

  const request = provider.requests[0];
  assert.ok(request);
  assert.equal(request.limits.attemptNumber, 1);
  assert.equal(request.limits.maxAttempts, 3);
  assert.equal(request.prompt.userInstruction, context.userInstruction);
  assert.equal(request.trace.correlationId, "correlation-1");
  assert.equal(request.trace.inputHash, context.inputHash);
  assert.equal(request.trace.promptVersion, context.promptVersionId);
  assert.equal(
    request.outputSchema.jsonSchema,
    context.outputSchema,
  );
});

test("repairs once and preserves the canonical request identity", async () => {
  const provider = new ScriptedProvider([
    { output: invalidOutput() },
    { output: validOutput() },
  ]);
  const repository = new CapturingRepository();
  const providerRuns =
    new CapturingProviderRunRepository();
  const context = preparedContext();

  await execute(
    generation(
      provider,
      repository,
      providerRuns,
    ),
    context,
  );

  assert.deepEqual(
    provider.requests.map((request) => request.limits.attemptNumber),
    [1, 2],
  );
  assert.deepEqual(
    provider.requests.map((request) => request.limits.maxAttempts),
    [3, 3],
  );
  assert.deepEqual(
    provider.requests.map(
      (request) => request.outputSchema.name,
    ),
    [
      "mediapilot://transport/script-json-object/v1",
      "mediapilot://transport/script-json-object/v1",
    ],
  );
  assert.equal(repository.inputs.length, 1);
  assert.deepEqual(
    providerRuns.finalizations.map(
      (run) => run.status,
    ),
    ["FAILED", "SUCCEEDED"],
  );
  assert.deepEqual(
    providerRuns.finalizations.map(
      (run) => run.cost.status,
    ),
    ["CONFIRMED", "CONFIRMED"],
  );
  assert.equal(
    repository.inputs[0]?.providerRunId,
    "provider-run-2",
  );

  const repairRequest = provider.requests[1];
  assert.ok(repairRequest);
  const repair = JSON.parse(repairRequest.prompt.userInstruction);
  assert.equal(repair.action, "REPAIR_SCRIPT_OUTPUT");
  assert.equal(repair.repairAttempt, 1);
  assert.equal(repair.maxRepairAttempts, 2);
  assert.deepEqual(repair.scriptInput, context.payload);
  assert.doesNotMatch(
    repairRequest.prompt.userInstruction,
    /SECRET_RAW_OUTPUT/,
  );

  for (const request of provider.requests) {
    assert.equal(
      request.prompt.systemInstruction,
      context.systemInstruction,
    );
    assert.equal(
      request.prompt.developerInstruction,
      context.developerInstruction,
    );
    assert.equal(request.trace.inputHash, context.inputHash);
    assert.equal(
      request.trace.promptVersion,
      context.promptVersionId,
    );
    assert.equal(request.trace.correlationId, "correlation-1");
    assert.equal(
      request.outputSchema.jsonSchema,
      context.outputSchema,
    );
  }
});

test(
  "provider JSON Schema metadata remains invalid in the local business output",
  async () => {
    const provider = new ScriptedProvider([
      {
        output: Object.freeze({
          ...validOutput(),
          $id: "PROVIDER_OUTPUT_ID",
          $schema: "PROVIDER_OUTPUT_SCHEMA",
        }),
      },
      { output: validOutput() },
    ]);

    await execute(
      generation(
        provider,
        new CapturingRepository(),
      ),
    );

    const repairRequest = provider.requests[1];
    assert.ok(repairRequest);

    const repair = JSON.parse(
      repairRequest.prompt.userInstruction,
    );

    assert.deepEqual(
      repair.diagnostics.issues,
      [
        {
          path: "$.$id",
          code: "SCHEMA_ADDITIONAL_PROPERTY",
          message:
            "The locally validated Script output violates this constraint.",
        },
        {
          path: "$.$schema",
          code: "SCHEMA_ADDITIONAL_PROPERTY",
          message:
            "The locally validated Script output violates this constraint.",
        },
      ],
    );
    assert.doesNotMatch(
      repairRequest.prompt.userInstruction,
      /PROVIDER_OUTPUT_/u,
    );
  },
);

test("uses the second and final repair without changing trace identity", async () => {
  const provider = new ScriptedProvider([
    { output: invalidOutput("FIRST_SECRET") },
    { output: invalidOutput("SECOND_SECRET") },
    { output: validOutput() },
  ]);
  const repository = new CapturingRepository();

  await execute(generation(provider, repository));

  assert.deepEqual(
    provider.requests.map((request) => request.limits.attemptNumber),
    [1, 2, 3],
  );
  assert.deepEqual(
    provider.requests.slice(1).map((request) =>
      JSON.parse(request.prompt.userInstruction).repairAttempt
    ),
    [1, 2],
  );
  assert.equal(repository.inputs.length, 1);
});

test("exhausts after three calls and never performs a fourth call", async () => {
  const provider = new ScriptedProvider([
    { output: invalidOutput("SECRET_1") },
    { output: invalidOutput("SECRET_2") },
    { output: invalidOutput("SECRET_3") },
  ]);
  const repository = new CapturingRepository();

  await assert.rejects(
    execute(generation(provider, repository)),
    (error: unknown) => {
      assert.ok(error instanceof LLMProviderError);
      assert.equal(error.classification, "VALIDATION");
      assert.equal(error.code, llmRepairAttemptsExhaustedCode);
      assert.equal(error.details?.["attemptCount"], 3);
      assert.equal(error.details?.["maxRepairAttempts"], 2);
      assert.doesNotMatch(JSON.stringify(error.details), /SECRET_/);
      return true;
    },
  );

  assert.equal(provider.requests.length, 3);
  assert.equal(repository.inputs.length, 0);
});

test("does not repair non-repairable failures", async () => {
  const failures: readonly Error[] = [
    ...(["TRANSIENT", "RATE_LIMIT", "AUTH", "PERMANENT", "UNKNOWN_RESULT"] as const)
      .map((classification) => new LLMProviderError({
        classification,
        code: `TEST_${classification}`,
        message: "Not repairable",
      })),
    new LLMProviderError({
      classification: "VALIDATION",
      code: "OTHER_VALIDATION_FAILURE",
      message: "Not an output validation failure",
    }),
    new Error("Generic local failure"),
  ];

  for (const failure of failures) {
    const provider = new ScriptedProvider([{ error: failure }]);
    const repository = new CapturingRepository();

    await assert.rejects(
      execute(generation(provider, repository)),
      (error: unknown) => error === failure,
    );
    assert.equal(provider.requests.length, 1);
    assert.equal(repository.inputs.length, 0);
  }
});

test(
  "rejects an incompatible provider/model policy before the provider call",
  async () => {
    const provider =
      new ScriptedProvider([]);

    const repository =
      new CapturingRepository();

    const providerRuns =
      new CapturingProviderRunRepository();

    const incompatiblePolicy =
      Object.freeze({
        ...scriptedPublishedModelPolicy,
        model: "other-model",
      }) as PromptJsonObject;

    await assert.rejects(
      execute(
        generation(
          provider,
          repository,
          providerRuns,
        ),
        preparedContext(
          incompatiblePolicy,
        ),
      ),
      (error: unknown) =>
        error instanceof Error &&
        "code" in error &&
        error.code ===
          llmPricingPolicyMismatchCode,
    );

    assert.equal(
      provider.requests.length,
      0,
    );

    assert.equal(
      providerRuns.starts.length,
      0,
    );

    assert.equal(
      repository.inputs.length,
      0,
    );
  },
);

test("rejects an invalid repair policy before the provider call", async () => {
  const policies: readonly PromptJsonObject[] = [
    modelPolicyWithoutRepairLimit(),
    modelPolicyWith("2"),
    modelPolicyWith(-1),
    modelPolicyWith(1.5),
    modelPolicyWith(3),
    modelPolicyWith(null),
  ];

  for (const policy of policies) {
    const provider = new ScriptedProvider([]);
    const repository = new CapturingRepository();

    await assert.rejects(
      execute(
        generation(provider, repository),
        preparedContext(policy),
      ),
      ScriptRepairPolicyError,
    );
    assert.equal(provider.requests.length, 0);
    assert.equal(repository.inputs.length, 0);
  }
});

test("derives maxAttempts from policies allowing zero or one repair", async () => {
  const noRepairProvider = new ScriptedProvider([
    { output: invalidOutput() },
  ]);
  await assert.rejects(
    execute(
      generation(noRepairProvider, new CapturingRepository()),
      preparedContext(modelPolicyWith(0)),
    ),
    (error: unknown) =>
      error instanceof LLMProviderError &&
      error.code === llmRepairAttemptsExhaustedCode,
  );
  assert.deepEqual(
    noRepairProvider.requests.map((request) => [
      request.limits.attemptNumber,
      request.limits.maxAttempts,
    ]),
    [[1, 1]],
  );

  const oneRepairProvider = new ScriptedProvider([
    { output: invalidOutput() },
    { output: validOutput() },
  ]);
  await execute(
    generation(oneRepairProvider, new CapturingRepository()),
    preparedContext(modelPolicyWith(1)),
  );
  assert.deepEqual(
    oneRepairProvider.requests.map((request) => [
      request.limits.attemptNumber,
      request.limits.maxAttempts,
    ]),
    [[1, 2], [2, 2]],
  );
});

test("builds deterministic bounded diagnostics without raw output", async () => {
  async function repairInstruction(): Promise<string> {
    const provider = new ScriptedProvider([
      { output: manyInvalidDiagnosticsOutput() },
      { output: validOutput() },
    ]);
    await execute(generation(provider, new CapturingRepository()));
    const repairRequest = provider.requests[1];
    assert.ok(repairRequest);
    return repairRequest.prompt.userInstruction;
  }

  const first = await repairInstruction();
  const second = await repairInstruction();
  assert.equal(second, first);
  assert.doesNotMatch(first, /SECRET_RAW_OUTPUT|SECRET_FACT_/);

  const repair = JSON.parse(first);
  assert.equal(repair.diagnostics.issues.length, 20);
  assert.equal(repair.diagnostics.issuesTruncated, true);
  assert.ok(repair.diagnostics.issues.every(
    (issue: Readonly<Record<string, unknown>>) =>
      issue.message ===
        "The locally validated Script output violates this constraint.",
  ));
  const keys = repair.diagnostics.issues.map(
    (issue: Readonly<Record<string, string>>) =>
      `${issue.path}\u0000${issue.code}`,
  );
  assert.deepEqual(keys, [...keys].sort());
});

test("drops provider error details from the repair instruction", async () => {
  const provider = new ScriptedProvider([
    {
      error: new LLMProviderError({
        classification: "VALIDATION",
        code: "LLM_OUTPUT_VALIDATION_FAILED",
        message: "PROVIDER_RAW_MESSAGE",
        details: {
          schemaId: "mediapilot://prompts/script/output/v1",
          providerSecret: "PROVIDER_SECRET",
          issues: [{
            path: "$.titleCandidate",
            code: "PROVIDER_FORGED_CODE",
            message: "PROVIDER_FORGED_MESSAGE",
          }],
        },
      }),
    },
    { output: validOutput() },
  ]);

  await execute(generation(provider, new CapturingRepository()));

  const repairRequest = provider.requests[1];
  assert.ok(repairRequest);
  assert.doesNotMatch(
    repairRequest.prompt.userInstruction,
    /PROVIDER_RAW_MESSAGE|PROVIDER_SECRET|PROVIDER_FORGED/,
  );
  const repair = JSON.parse(repairRequest.prompt.userInstruction);
  assert.deepEqual(repair.diagnostics.issues, []);
  assert.equal(repair.diagnostics.issuesTruncated, true);
});

test("never converts a repository failure into an LLM repair", async () => {
  const provider = new ScriptedProvider([
    { output: validOutput() },
    { output: validOutput() },
  ]);
  const repository = new FailingRepository();

  await assert.rejects(
    execute(generation(provider, repository)),
    (error: unknown) => {
      assert.ok(error instanceof LLMProviderError);
      assert.equal(error.code, "LLM_OUTPUT_VALIDATION_FAILED");
      return true;
    },
  );

  assert.equal(provider.requests.length, 1);
  assert.equal(repository.calls, 1);
});

test("explicit single-attempt fallback never repairs an invalid provider response", async () => {
  const provider = new ScriptedProvider([{ output: invalidOutput() }, { output: validOutput() }]);
  await assert.rejects(generation(provider, new CapturingRepository()).execute({
    context: preparedContext(), formatKey: "youtube-long", correlationId: "fallback-test",
    maxOutputTokens: 8192, timeoutMs: 1000, singleAttempt: true,
  }));
  assert.equal(provider.requests.length, 1);
  assert.equal(provider.requests[0]?.limits.maxAttempts, 1);
});

test("fallback usage over the reservation retains exact usage and confirmed cost before STOP", async () => {
  let calls=0;
  const provider:LLMProvider={async generate<TOutput>(){calls++;return {output:validOutput() as TOutput,
    usage:{inputTokens:9000,outputTokens:5000},metadata:{provider:"scripted",model:"scripted-v1",providerRequestId:"synthetic-over-budget-request"}};}};
  const runs=new CapturingProviderRunRepository(),scripts=new CapturingRepository();
  await assert.rejects(generation(provider,scripts,runs).execute({context:preparedContext(),formatKey:"youtube-long",
    correlationId:"budget-test",maxOutputTokens:4000,timeoutMs:1000,singleAttempt:true}));
  assert.equal(calls,1);assert.equal(scripts.inputs.length,0);
  assert.equal(runs.finalizations[0]?.inputUnits,9000);assert.equal(runs.finalizations[0]?.outputUnits,5000);
  assert.equal(runs.finalizations[0]?.externalRequestId,"synthetic-over-budget-request");
  assert.equal(runs.finalizations[0]?.status,"UNKNOWN");assert.equal(runs.finalizations[0]?.cost.status,"CONFIRMED");
  assert.equal(runs.finalizations[0]?.cost.amountMinor,2);
});
