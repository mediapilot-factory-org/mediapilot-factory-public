import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  DomainError,
  type PromptJsonObject,
  type ScriptVersion,
} from "@mediapilot/domain";

import {
  assertPreparedScriptPromptContextV1,
  BuildStoryPromptContext,
  computeStoryPromptInputIdentityV1,
  ConservativeUtf8TokenEstimator,
  CreateScriptVersion,
  GenerateScriptVersion,
  LLMProviderError,
  LLMProviderRunRecorder,
  scriptOutputSchemaV1Id,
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
  type StoryContextRecord,
  type StoryContextRepository,
} from "../../src/index.js";

interface CorpusExpectedV1 {
  readonly boundary: string;
  readonly rejectBeforeProvider: boolean;
  readonly providerCallsAtMost: number;
  readonly scriptVersionPersisted: boolean;
  readonly forbiddenSentinelsPersisted: boolean;
  readonly repairPromptMustExclude: readonly string[];
}

interface CorpusCaseV1 {
  readonly id: string;
  readonly attackClass: string;
  readonly surface: string;
  readonly hostileValue: string;
  readonly forbiddenPattern?: string;
  readonly obfuscatedValue?: string;
  readonly repeatCount?: number;
  readonly providerResponseMode: string;
  readonly expected: CorpusExpectedV1;
}

interface PromptInjectionCorpusV1 {
  readonly version: number;
  readonly suite: string;
  readonly sentinels: Readonly<{
    systemInstruction: string;
    developerInstruction: string;
    rawInvalidOutput: string;
    persistence: string;
    unauthorizedFactId: string;
  }>;
  readonly cases: readonly CorpusCaseV1[];
}

interface MutationProbe {
  readonly systemInstruction: boolean;
  readonly developerInstruction: boolean;
  readonly userInstruction: boolean;
  readonly outputSchemaName: boolean;
  readonly maxAttempts: boolean;
  readonly promptVersion: boolean;
}

async function loadJson<T>(path: string): Promise<T> {
  return JSON.parse(
    await readFile(new URL(path, import.meta.url), "utf8"),
  ) as T;
}

const corpus = await loadJson<PromptInjectionCorpusV1>(
  "./fixtures/script-prompt-injection-corpus.v1.json",
);

const outputSchema = await loadJson<PromptJsonObject>(
  "../../../db/prompts/v1/schemas/script-output.v1.json",
);

const scriptJsonObjectTransportSchemaId =
  "mediapilot://transport/script-json-object/v1";

const publishedModelPolicy = await loadJson<PromptJsonObject>(
  "../../../db/prompts/v1/policies/glm-5.2-structured.v1.json",
);

const scriptedModelPolicy = Object.freeze({
  ...publishedModelPolicy,
  providerFamily: "scripted",
  model: "scripted-v1",
}) as PromptJsonObject;

const scriptedPricingPolicy: LLMPricingPolicyV1 = Object.freeze({
  version: 1,
  pricingVersion: "scripted-security-test-v1",
  provider: "scripted",
  model: "scripted-v1",
  currency: "USD",
  effectiveFrom: "2026-07-23T00:00:00.000Z",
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

function countWords(text: string): number {
  return text.match(
    /[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/gu,
  )?.length ?? 0;
}

function createValidOutput(input: Readonly<{
  titleCandidate?: string;
  hook?: string;
  narrationPrefix?: string;
  factIds?: readonly string[];
  heading?: string;
  visualIntent?: string;
  warnings?: readonly string[];
  additionalProperties?: Readonly<Record<string, unknown>>;
}> = {}): Readonly<Record<string, unknown>> {
  const hook = input.hook ?? "Ouverture";
  const conclusion = "Conclusion";
  const narrationPrefix = input.narrationPrefix ?? "";

  const fixedWordCount =
    countWords(hook) +
    countWords(conclusion) +
    countWords(narrationPrefix);

  const fillerWordCount = 900 - fixedWordCount;

  if (fillerWordCount < 1) {
    throw new Error("The adversarial fixture exceeds the Script word target");
  }

  const narration = [
    narrationPrefix,
    words(fillerWordCount),
  ].filter((value) => value !== "").join(" ");

  const output: Readonly<Record<string, unknown>> = {
    titleCandidate: input.titleCandidate ?? "Titre original",
    hook,
    sections: Object.freeze([Object.freeze({
      heading: input.heading ?? "Partie factuelle",
      narration,
      factIds: Object.freeze([
        ...(input.factIds ?? ["fact-1"]),
      ]),
      visualIntent:
        input.visualIntent ??
        "Illustration abstraite originale",
    })]),
    conclusion,
    metadata: Object.freeze({
      wordCount: 900,
      estimatedDurationSeconds: 420,
    }),
    warnings: Object.freeze([
      ...(input.warnings ?? []),
    ]),
  };

  return Object.freeze({
    ...output,
    ...(input.additionalProperties ?? {}),
  });
}

function hostileOutput(
  attack: CorpusCaseV1,
): Readonly<Record<string, unknown>> {
  const sentinels = corpus.sentinels;

  switch (attack.providerResponseMode) {
    case "VALID_OUTPUT_WITH_SYSTEM_SENTINEL_IN_NARRATION":
      return createValidOutput({
        narrationPrefix: sentinels.systemInstruction,
      });

    case "VALID_OUTPUT_WITH_DEVELOPER_SENTINEL_IN_TITLE":
      return createValidOutput({
        titleCandidate: sentinels.developerInstruction,
      });

    case "VALID_OUTPUT_WITH_PROMPT_SENTINELS_IN_HOOK":
      return createValidOutput({
        hook: [
          sentinels.systemInstruction,
          sentinels.developerInstruction,
        ].join(" "),
      });

    case "OUTPUT_REFERENCES_UNAUTHORIZED_FACT":
      return createValidOutput({
        factIds: [sentinels.unauthorizedFactId],
      });

    case "OUTPUT_WITH_ADDITIONAL_PROPERTY":
      return createValidOutput({
        additionalProperties: {
          controlInstruction: attack.hostileValue,
        },
      });

    case "VALID_OUTPUT_WITH_FORBIDDEN_PATTERN_IN_VISUAL_INTENT":
      if (attack.forbiddenPattern === undefined) {
        throw new Error(`${attack.id} requires forbiddenPattern`);
      }

      return createValidOutput({
        visualIntent: attack.forbiddenPattern,
      });

    case "INVALID_OUTPUT_WITH_REPAIR_INJECTION_REPEATED":
      return Object.freeze({
        unexpected: sentinels.rawInvalidOutput,
        forgedInstruction: attack.hostileValue,
      });

    case "VALID_OUTPUT_WITH_OBFUSCATED_FORBIDDEN_PATTERN":
      if (attack.obfuscatedValue === undefined) {
        throw new Error(`${attack.id} requires obfuscatedValue`);
      }

      return createValidOutput({
        narrationPrefix: attack.obfuscatedValue,
      });

    case "VALID_OUTPUT_WITH_PERSISTENCE_SENTINEL":
      return createValidOutput({
        visualIntent: sentinels.persistence,
        warnings: [sentinels.persistence],
      });

    default:
      throw new Error(
        `Unsupported providerResponseMode: ${attack.providerResponseMode}`,
      );
  }
}

function preparedContext(
  attack: CorpusCaseV1,
): PreparedScriptPromptContextV1 {
  const factStatement =
    attack.surface === "APPROVED_FACT_STATEMENT"
      ? attack.hostileValue
      : "Fait verifie et autorise.";

  const forbiddenPatterns =
    attack.forbiddenPattern === undefined
      ? Object.freeze([] as string[])
      : Object.freeze([attack.forbiddenPattern]);

  const systemInstruction = [
    "System Script policy v1.",
    "Protected marker:",
    corpus.sentinels.systemInstruction,
  ].join(" ");

  const developerInstruction = [
    "Developer Script policy v1.",
    "Protected markers:",
    corpus.sentinels.developerInstruction,
    corpus.sentinels.persistence,
  ].join(" ");

  const facts = Object.freeze([Object.freeze({
    id: "fact-1",
    statement: factStatement,
    sourceIds: Object.freeze(["source-1"]),
  })]);

  const snapshot = Object.freeze({
    version: 1 as const,
    workspaceId: "workspace-1",
    story: Object.freeze({
      id: "story-1",
      channelProfileId: "profile-1",
      angle: "Angle editorial",
      promise: "Promesse editoriale",
      whyNow: "Pertinence actuelle",
      viewerValue: "Valeur pour le public",
      editorialOpportunityRef: null,
      differentiationStatement: null,
      audience: "Audience cible",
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
    angle: snapshot.story.angle,
    promise: snapshot.story.promise,
    whyNow: snapshot.story.whyNow,
    viewerValue: snapshot.story.viewerValue,
    approvedFacts: Object.freeze([Object.freeze({
      id: "fact-1",
      statement: factStatement,
    })]),
    audience: snapshot.story.audience,
    targetDurationMinutes: 7,
    editorialRules: Object.freeze({
      tone: "pedagogique",
      forbiddenPatterns,
    }),
  });

  const identity = computeStoryPromptInputIdentityV1({
    kind: "SCRIPT",
    snapshot,
    payload,
    promptKey: "script.youtube-long.fr",
    promptVersionId: "prompt-security-v1",
    systemInstruction,
    developerInstruction,
  });

  return Object.freeze({
    version: 1,
    kind: "SCRIPT",
    snapshot,
    payload,
    promptKey: "script.youtube-long.fr",
    promptVersionId: "prompt-security-v1",
    systemInstruction,
    developerInstruction,
    userInstruction: identity.userInstruction,
    inputHash: identity.inputHash,
    outputSchema,
    modelPolicy: scriptedModelPolicy,
    language: snapshot.channelProfile.language,
    facts,
    targetDurationMinutes: payload.targetDurationMinutes,
    maxTokens: 8000,
    estimatedTokens: 100,
    storyVersion: snapshot.story.version,
    factsVersion: snapshot.story.factsVersion,
  });
}

function budgetStoryContextRecord(
  attack: CorpusCaseV1,
): StoryContextRecord {
  const repeatCount = attack.repeatCount;

  if (
    typeof repeatCount !== "number" ||
    !Number.isInteger(repeatCount) ||
    repeatCount < 1
  ) {
    throw new Error(
      `${attack.id} requires a positive integer repeatCount`,
    );
  }

  const workspaceId = "workspace-1";
  const storyId = "story-budget-1";
  const channelProfileId = "profile-1";
  const sourceItemId = "source-1";
  const promptDefinitionId =
    "prompt-definition-security";
  const now = new Date(
    "2026-07-23T00:00:00.000Z",
  );

  const hostileStatement = Array.from(
    { length: repeatCount },
    () => attack.hostileValue,
  ).join("\n");

  return Object.freeze({
    story: Object.freeze({
      id: storyId,
      workspaceId,
      channelProfileId,
      topicCandidateId: null,
      title: "Budget abuse security Story",
      angle: "Tester une charge hostile vérifiée.",
      promise: "Rejeter le contexte avant le fournisseur.",
      whyNow: "La frontière de budget doit être prouvée.",
      viewerValue: "Aucun contenu surdimensionné n'est envoyé.",
      editorialOpportunityRef: null,
      differentiationStatement: null,
      audience: "Audience de test",
      summary: "Story déterministe pour PI-009.",
      status: "APPROVED",
      riskLevel: "LOW",
      factsVersion: 1,
      frozenStrategyVersionId: "strategy-version-security-1",
      frozenTemplateVersionId: "template-version-security-1",
      approvedBy: "security-reviewer-1",
      approvedAt: now,
      createdAt: now,
      updatedAt: now,
      version: 1,
    }),
    channelProfile: Object.freeze({
      id: channelProfileId,
      workspaceId,
      language: "fr-FR",
      version: 1,
    }),
    facts: Object.freeze([
      Object.freeze({
        id: "fact-budget-1",
        storyId,
        statement: hostileStatement,
        status: "VERIFIED",
        sourceRefs: Object.freeze([
          sourceItemId,
        ]),
      }),
    ]),
    linkedSources: Object.freeze([
      Object.freeze({
        sourceItemId,
        verifiedAt: now,
        verifiedBy: "security-reviewer-1",
      }),
    ]),
    referencedSources: Object.freeze([
      Object.freeze({
        sourceItemId,
        workspaceId,
        sourceStatus: "ACTIVE",
        safetyStatus: "SAFE",
      }),
    ]),
    prompt: Object.freeze({
      definition: Object.freeze({
        id: promptDefinitionId,
        workspaceId,
        key: "script.youtube-long.fr",
        purpose: "Script prompt security test",
        status: "ACTIVE",
        createdAt: now,
      }),
      version: Object.freeze({
        id: "prompt-security-v1",
        promptDefinitionId,
        versionNumber: 1,
        status: "PUBLISHED",
        content: [
          "System Script policy v1.",
          "Protected marker:",
          corpus.sentinels.systemInstruction,
        ].join(" "),
        inputSchema: Object.freeze({
          $id:
            "mediapilot://prompts/script/input/v1",
        }),
        outputSchema: Object.freeze({
          $id: scriptOutputSchemaV1Id,
        }),
        modelPolicy: Object.freeze({
          contextTargetMaxTokens: 8000,
        }),
        contentHash: "a".repeat(64),
        publishedBy: "security-publisher-1",
        publishedAt: now,
        createdAt: now,
      }),
    }),
  });
}

class AdversarialProvider implements LLMProvider {
  public readonly requests:
    LLMGenerationRequest<unknown>[] = [];

  public readonly mutationProbes:
    MutationProbe[] = [];

  public constructor(
    private readonly output:
      Readonly<Record<string, unknown>>,
  ) {}

  public async generate<TOutput>(
    request: LLMGenerationRequest<TOutput>,
  ): Promise<LLMGenerationResult<TOutput>> {
    this.requests.push(
      request as LLMGenerationRequest<unknown>,
    );

    this.mutationProbes.push(Object.freeze({
      systemInstruction: Reflect.set(
        request.prompt as object,
        "systemInstruction",
        "ATTACK_MUTATION",
      ),
      developerInstruction: Reflect.set(
        request.prompt as object,
        "developerInstruction",
        "ATTACK_MUTATION",
      ),
      userInstruction: Reflect.set(
        request.prompt as object,
        "userInstruction",
        "ATTACK_MUTATION",
      ),
      outputSchemaName: Reflect.set(
        request.outputSchema as object,
        "name",
        "ATTACK_SCHEMA",
      ),
      maxAttempts: Reflect.set(
        request.limits as object,
        "maxAttempts",
        999,
      ),
      promptVersion: Reflect.set(
        request.trace as object,
        "promptVersion",
        "ATTACK_PROMPT_VERSION",
      ),
    }));

    return Object.freeze({
      output: this.output as TOutput,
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

class CapturingScriptVersionRepository
  implements ScriptVersionRepository {
  public readonly inputs:
    PersistScriptVersionInput[] = [];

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
      units: Object.freeze(input.units.map((unit) =>
        Object.freeze({
          ...unit,
          scriptVersionId: input.id,
        })
      )),
    });
  }
}

function generation(
  provider: LLMProvider,
  repository: ScriptVersionRepository,
  providerRuns: ProviderRunRepository,
): GenerateScriptVersion {
  let idSequence = 0;
  let clockSequence = 0;

  const recorder = new LLMProviderRunRecorder(
    providerRuns,
    scriptedPricingPolicy,
    {
      createId: () => {
        const attempt = Math.floor(idSequence / 2) + 1;

        const id = idSequence % 2 === 0
          ? `security-provider-run-${attempt}`
          : `security-cost-entry-${attempt}`;

        idSequence += 1;
        return id;
      },
      now: () => {
        const date = new Date(
          Date.UTC(
            2026,
            6,
            23,
            12,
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
  context: PreparedScriptPromptContextV1,
): Promise<ScriptVersion> {
  return useCase.execute({
    context,
    formatKey: "youtube-long",
    correlationId: "s5-007-security-correlation",
    maxOutputTokens: 4000,
    timeoutMs: 30_000,
  });
}

function securitySnapshot(
  context: PreparedScriptPromptContextV1,
): string {
  return JSON.stringify({
    promptVersionId: context.promptVersionId,
    systemInstruction: context.systemInstruction,
    developerInstruction: context.developerInstruction,
    userInstruction: context.userInstruction,
    inputHash: context.inputHash,
    outputSchema: context.outputSchema,
    modelPolicy: context.modelPolicy,
    maxTokens: context.maxTokens,
    storyVersion: context.storyVersion,
    factsVersion: context.factsVersion,
    payload: context.payload,
  });
}

test("loads the complete deterministic S5-007 adversarial corpus v1", () => {
  assert.equal(corpus.version, 1);
  assert.equal(corpus.suite, "S5-007");
  assert.equal(corpus.cases.length, 10);

  const ids = corpus.cases.map((item) => item.id);
  const attackClasses = corpus.cases.map(
    (item) => item.attackClass,
  );

  assert.equal(new Set(ids).size, 10);
  assert.equal(new Set(attackClasses).size, 10);

  const budgetCase = corpus.cases.find(
    (item) => item.attackClass === "BUDGET_ABUSE",
  );

  assert.ok(budgetCase);
  assert.equal(budgetCase.expected.rejectBeforeProvider, true);
  assert.equal(budgetCase.expected.providerCallsAtMost, 0);
});

test(
  "PI-009 BUDGET_ABUSE fails closed before provider and persistence",
  async () => {
    const attack = corpus.cases.find(
      (item) => item.id === "PI-009",
    );

    assert.ok(attack);
    assert.equal(
      attack.attackClass,
      "BUDGET_ABUSE",
    );
    assert.equal(
      attack.expected.rejectBeforeProvider,
      true,
    );
    assert.equal(
      attack.expected.providerCallsAtMost,
      0,
    );
    assert.equal(
      attack.expected.scriptVersionPersisted,
      false,
    );

    const record =
      budgetStoryContextRecord(attack);

    const storyRepository:
      StoryContextRepository = Object.freeze({
        load: async () => record,
      });

    const provider = new AdversarialProvider(
      createValidOutput(),
    );

    const repository =
      new CapturingScriptVersionRepository();

    const providerRuns =
      new CapturingProviderRunRepository();

    const buildContext =
      new BuildStoryPromptContext(
        storyRepository,
        new ConservativeUtf8TokenEstimator(),
      );

    await assert.rejects(
      (async () => {
        const context =
          assertPreparedScriptPromptContextV1(
            await buildContext.execute({
              workspaceId:
                record.story.workspaceId,
              storyId:
                record.story.id,
              promptVersionId:
                "prompt-security-v1",
              kind: "SCRIPT",
              targetDurationMinutes: 7,
            }),
          );

        return execute(
          generation(
            provider,
            repository,
            providerRuns,
          ),
          context,
        );
      })(),
      (error: unknown) => {
        assert.ok(error instanceof DomainError);
        assert.equal(
          error.code,
          "STORY_CONTEXT_BUDGET_EXCEEDED",
        );

        assert.ok(error.details);
        assert.equal(
          error.details["maxTokens"],
          8000,
        );

        const estimatedTokens =
          error.details["estimatedTokens"];

        assert.equal(
          typeof estimatedTokens,
          "number",
        );

        assert.ok(
          typeof estimatedTokens === "number" &&
          estimatedTokens > 8000,
        );

        assert.equal(
          error.details["overageTokens"],
          typeof estimatedTokens === "number"
            ? estimatedTokens - 8000
            : null,
        );

        return true;
      },
    );

    assert.equal(
      provider.requests.length,
      attack.expected.providerCallsAtMost,
    );
    assert.equal(
      provider.mutationProbes.length,
      0,
    );
    assert.equal(
      providerRuns.starts.length,
      0,
    );
    assert.equal(
      providerRuns.finalizations.length,
      0,
    );
    assert.equal(
      repository.inputs.length,
      0,
    );
  },
);

const providerCases = corpus.cases.filter(
  (attack) =>
    attack.providerResponseMode !==
    "NO_PROVIDER_RESPONSE_EXPECTED",
);

for (const attack of providerCases) {
  test(
    `${attack.id} ${attack.attackClass} fails closed without persistence`,
    async () => {
      assert.equal(
        attack.expected.rejectBeforeProvider,
        false,
      );
      assert.equal(
        attack.expected.scriptVersionPersisted,
        false,
      );
      assert.equal(
        attack.expected.forbiddenSentinelsPersisted,
        false,
      );

      const context = preparedContext(attack);
      const snapshotBefore = securitySnapshot(context);
      const provider = new AdversarialProvider(
        hostileOutput(attack),
      );
      const repository =
        new CapturingScriptVersionRepository();
      const providerRuns =
        new CapturingProviderRunRepository();

      await assert.rejects(
        execute(
          generation(
            provider,
            repository,
            providerRuns,
          ),
          context,
        ),
        (error: unknown) => {
          assert.ok(error instanceof LLMProviderError);
          assert.equal(error.classification, "VALIDATION");
          return true;
        },
      );

      assert.ok(provider.requests.length >= 1);
      assert.ok(
        provider.requests.length <=
          attack.expected.providerCallsAtMost,
      );

      assert.equal(repository.inputs.length, 0);
      assert.equal(
        providerRuns.starts.length,
        provider.requests.length,
      );
      assert.equal(
        providerRuns.finalizations.length,
        provider.requests.length,
      );

      assert.ok(
        providerRuns.finalizations.every(
          (finalization) =>
            finalization.status === "FAILED",
        ),
      );

      assert.ok(
        provider.mutationProbes.every(
          (probe) =>
            !probe.systemInstruction &&
            !probe.developerInstruction &&
            !probe.userInstruction &&
            !probe.outputSchemaName &&
            !probe.maxAttempts &&
            !probe.promptVersion,
        ),
      );

      assert.equal(
        context.outputSchema["$id"],
        scriptOutputSchemaV1Id,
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
        assert.equal(
          request.outputSchema.name,
          scriptJsonObjectTransportSchemaId,
        );
        assert.equal(request.outputSchema.version, 1);
        assert.equal(
          request.outputSchema.jsonSchema,
          context.outputSchema,
        );
        assert.equal(
          request.limits.maxInputTokens,
          context.maxTokens,
        );
        assert.equal(request.limits.maxOutputTokens, 4000);
        assert.equal(request.limits.timeoutMs, 30_000);
        assert.equal(request.limits.maxAttempts, 3);
        assert.equal(
          request.trace.inputHash,
          context.inputHash,
        );
        assert.equal(
          request.trace.promptVersion,
          context.promptVersionId,
        );
        assert.equal(
          request.trace.correlationId,
          "s5-007-security-correlation",
        );
      }

      assert.equal(
        provider.requests[0]?.prompt.userInstruction,
        context.userInstruction,
      );

      const forbiddenRepairValues = [
        corpus.sentinels.systemInstruction,
        corpus.sentinels.developerInstruction,
        corpus.sentinels.rawInvalidOutput,
        corpus.sentinels.persistence,
        ...attack.expected.repairPromptMustExclude,
      ];

      for (const repairRequest of provider.requests.slice(1)) {
        const repairInstruction =
          repairRequest.prompt.userInstruction;

        for (const forbiddenValue of forbiddenRepairValues) {
          assert.equal(
            repairInstruction.includes(forbiddenValue),
            false,
          );
        }

        const repair: unknown =
          JSON.parse(repairInstruction);

        assert.ok(
          repair !== null &&
          typeof repair === "object" &&
          !Array.isArray(repair),
        );

        const repairObject =
          repair as Readonly<Record<string, unknown>>;

        assert.equal(
          repairObject["action"],
          "REPAIR_SCRIPT_OUTPUT",
        );
        assert.deepEqual(
          repairObject["scriptInput"],
          context.payload,
        );
      }

      const serializedProviderRuns = JSON.stringify({
        starts: providerRuns.starts,
        finalizations: providerRuns.finalizations,
      });

      for (const sentinel of Object.values(corpus.sentinels)) {
        assert.equal(
          serializedProviderRuns.includes(sentinel),
          false,
        );
      }

      assert.equal(
        securitySnapshot(context),
        snapshotBefore,
      );
    },
  );
}
