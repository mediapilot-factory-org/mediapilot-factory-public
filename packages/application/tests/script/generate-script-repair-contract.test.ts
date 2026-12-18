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
  "../../../db/prompts/v3/schemas/script-output.v1.json",
);
const publishedModelPolicy = await loadObject(
  "../../../db/prompts/v3/policies/openai-gpt-5.6-luna-structured.v1.json",
);

const scriptedModelPolicy = Object.freeze({
  ...publishedModelPolicy,
  providerFamily: "scripted",
  model: "scripted-v1",
}) as PromptJsonObject;

const scriptedPricingPolicy: LLMPricingPolicyV1 = Object.freeze({
  version: 1,
  pricingVersion: "scripted-test-v1",
  provider: "scripted",
  model: "scripted-v1",
  currency: "USD",
  effectiveFrom: "2026-08-31T00:00:00.000Z",
  inputPriceMinorPerMillionTokens: 100,
  outputPriceMinorPerMillionTokens: 200,
  rounding: "CEIL_TOTAL_TO_MINOR",
});

function preparedContext(): PreparedScriptPromptContextV1 {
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
    promptVersionId: "prompt-v3",
    systemInstruction: "Instruction système",
    developerInstruction: "Instruction développeur",
  });

  return Object.freeze({
    version: 1,
    kind: "SCRIPT",
    snapshot,
    payload,
    promptKey: "script.youtube-long.fr",
    promptVersionId: "prompt-v3",
    systemInstruction: "Instruction système",
    developerInstruction: "Instruction développeur",
    userInstruction: identity.userInstruction,
    inputHash: identity.inputHash,
    outputSchema,
    modelPolicy: scriptedModelPolicy,
    language: "fr-FR",
    facts,
    targetDurationMinutes: 7,
    maxTokens: 8000,
    estimatedTokens: 100,
    storyVersion: 2,
    factsVersion: 3,
  });
}

class CapturingProvider implements LLMProvider {
  public readonly requests: LLMGenerationRequest<unknown>[] = [];
  private callCount = 0;

  public constructor(private readonly stopError: LLMProviderError) {}

  public async generate<TOutput>(
    request: LLMGenerationRequest<TOutput>,
  ): Promise<LLMGenerationResult<TOutput>> {
    this.requests.push(request as LLMGenerationRequest<unknown>);
    this.callCount += 1;

    if (this.callCount === 1) {
      return Object.freeze({
        output: Object.freeze({
          unexpected: "SECRET_RAW_OUTPUT",
          hook: "mot ".repeat(29).trim(),
          sections: Object.freeze([
            Object.freeze({ narration: "trois quatre" }),
          ]),
          conclusion: "cinq",
          metadata: Object.freeze({ wordCount: 999 }),
        }) as TOutput,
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

    throw this.stopError;
  }
}

class CapturingProviderRunRepository implements ProviderRunRepository {
  public readonly starts: StartProviderRunInput[] = [];
  public readonly finalizations: FinalizeProviderRunInput[] = [];

  public async start(input: StartProviderRunInput): Promise<void> {
    this.starts.push(input);
  }

  public async finalize(input: FinalizeProviderRunInput): Promise<void> {
    this.finalizations.push(input);
  }
}

class NeverPersistScriptVersionRepository implements ScriptVersionRepository {
  public async persist(
    _input: PersistScriptVersionInput,
  ): Promise<ScriptVersion> {
    throw new Error("ScriptVersion must not be persisted in this repair test");
  }
}

test(
  "includes the published v3 output contract in repair instructions without raw output",
  async () => {
    const stopError = new LLMProviderError({
      classification: "PERMANENT",
      code: "TEST_STOP_AFTER_REPAIR_REQUEST",
      message: "Stop after the repair request is captured.",
    });
    const provider = new CapturingProvider(stopError);
    const providerRuns = new CapturingProviderRunRepository();
    let idSequence = 0;
    let clockSequence = 0;
    const recorder = new LLMProviderRunRecorder(
      providerRuns,
      scriptedPricingPolicy,
      {
        createId: () => `repair-contract-${++idSequence}`,
        now: () => new Date(
          Date.UTC(2026, 7, 31, 12, 0, 0, clockSequence++ * 10),
        ),
      },
    );
    const context = preparedContext();
    const useCase = new GenerateScriptVersion(
      provider,
      recorder,
      new CreateScriptVersion(
        new NeverPersistScriptVersionRepository(),
      ),
    );

    await assert.rejects(
      useCase.execute({
        context,
        formatKey: "youtube-long",
        correlationId: "correlation-1",
        maxOutputTokens: 8000,
        timeoutMs: 30_000,
      }),
      (error: unknown) => error === stopError,
    );

    assert.equal(provider.requests.length, 2);
    const repairRequest = provider.requests[1];
    assert.ok(repairRequest);

    const repair = JSON.parse(
      repairRequest.prompt.userInstruction,
    ) as Readonly<Record<string, unknown>>;

    assert.equal(repair["action"], "REPAIR_SCRIPT_OUTPUT");
    assert.deepEqual(repair["outputContract"], context.outputSchema);
    assert.match(
      String(repair["instruction"]),
      /outputContract/u,
    );
    assert.doesNotMatch(
      repairRequest.prompt.userInstruction,
      /SECRET_RAW_OUTPUT/u,
    );

    const diagnostics = repair["diagnostics"] as {
      issues: readonly Readonly<Record<string, unknown>>[];
    };
    const maxLengthIssue = diagnostics.issues.find(
      (issue) =>
        issue["path"] === "$.hook" &&
        issue["code"] === "SCHEMA_MAX_LENGTH",
    );
    assert.deepEqual(
      maxLengthIssue?.["publishedConstraint"],
      {
        keyword: "maxLength",
        value: 110,
        observedValue: 115,
        adjustment: "SHORTEN_TO_MAXIMUM",
      },
    );
    assert.match(
      String(repair["instruction"]),
      /publishedConstraint/u,
    );

    const contract = repair["outputContract"] as {
      properties: {
        sections: {
          items: {
            properties: {
              narration: {
                maxLength: number;
              };
            };
          };
        };
      };
    };

    assert.equal(
      contract.properties.sections.items.properties.narration.maxLength,
      110,
    );

    const constraints = repair["constraints"] as Readonly<Record<string, unknown>>;
    assert.equal(constraints["includeRawInvalidOutput"], false);
    assert.equal(
      constraints["preserveTargetWordRange"],
      true,
    );

    const repairTargets =
      repair["repairTargets"] as Readonly<
        Record<string, unknown>
      >;
    assert.deepEqual(
      repairTargets["scriptTargetWords"],
      context.modelPolicy["scriptTargetWords"],
    );
    const narratedWordCount =
      repairTargets["narratedWordCount"] as Readonly<
        Record<string, unknown>
      >;
    assert.deepEqual(
      narratedWordCount["publishedRange"],
      context.modelPolicy["scriptTargetWords"],
    );
    assert.equal(
      narratedWordCount["targetNarratedWordCount"],
      1100,
    );
    assert.equal(
      narratedWordCount["observedNarratedWordCount"],
      32,
    );
    assert.equal(
      narratedWordCount["wordCountAdjustment"],
      "EXPAND_TO_TARGET",
    );
    assert.match(
      String(repair["instruction"]),
      /hook, sections\[\]\.narration and conclusion only/u,
    );
    assert.equal(
      repairTargets["targetDurationMinutes"],
      context.targetDurationMinutes,
    );
    assert.equal(providerRuns.starts.length, 2);
    assert.equal(providerRuns.finalizations.length, 2);
    assert.equal(providerRuns.finalizations[0]?.status, "FAILED");
    assert.equal(providerRuns.finalizations[1]?.status, "FAILED");
  },
);
