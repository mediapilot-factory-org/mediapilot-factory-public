import { readFile } from "node:fs/promises";
import type { ScriptOutputV1, ScriptVersion, PromptJsonObject } from "@mediapilot/domain";
import { computeStoryPromptInputIdentityV1, type PreparedScriptPromptContextV1, type LLMPricingPolicyV1, type ScriptVersionRepository, type PersistScriptVersionInput } from "../../src/index.js";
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

export const scriptedPricingPolicy:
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

export function validOutput(): ScriptOutputV1 {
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

export function preparedContext(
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


export class CapturingScriptVersionRepository implements ScriptVersionRepository {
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

