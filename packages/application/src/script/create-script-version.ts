import { createHash } from "node:crypto";

import type {
  ScriptFactMapV1,
  ScriptOutputV1,
  ScriptUnitType,
  ScriptVersion,
} from "@mediapilot/domain";

import { parseLLMStructuredOutput } from "../llm/llm-provider.js";
import { canonicalizeJsonValue } from "../prompt/prompt-content-hash.js";
import {
  assertPreparedScriptPromptContextV1,
} from "../story/build-story-prompt-context.js";
import type {
  PreparedStoryPromptContextV1,
} from "../story/story-prompt-context.js";
import {
  countScriptWords,
  createScriptOutputSchemaV1,
  createScriptOutputValidationContextV1,
  scriptOutputSchemaV1Id,
} from "./script-output-schema-v1.js";
import type {
  PersistScriptUnitInput,
  ScriptVersionRepository,
} from "./script-version.repository.js";

export interface CreateScriptVersionInput {
  readonly context: PreparedStoryPromptContextV1;
  readonly rawOutput: unknown;
  readonly formatKey: string;
  readonly providerRunId?: string | null;
  readonly editorialRevisionKey?: string;
}

export interface DeriveScriptVersionContentInput {
  readonly workspaceId: string;
  readonly storyId: string;
  readonly promptVersionId: string;
  readonly formatKey: string;
  readonly inputHash: string;
  readonly output: ScriptOutputV1;
  readonly editorialRevisionKey?: string;
}

export interface DerivedScriptVersionContent {
  readonly id: string;
  readonly outputHash: string;
  readonly structuredOutput: ScriptOutputV1;
  readonly titleCandidate: string;
  readonly scriptText: string;
  readonly wordCount: number;
  readonly estimatedDurationMs: number;
  readonly factMap: ScriptFactMapV1;
  readonly units: readonly PersistScriptUnitInput[];
}

// Stable, internal and non-secret namespace for S5 Script aggregate identities.
const scriptIdentityNamespace =
  "mediapilot-factory:script-aggregate:sha256:v1";

function deterministicUuid(
  components: readonly string[],
): string {
  const digest = createHash("sha256")
    .update(scriptIdentityNamespace, "utf8")
    .update("\0", "utf8")
    .update(JSON.stringify(components), "utf8")
    .digest();
  const versionByte = digest[6];
  const variantByte = digest[8];

  if (versionByte === undefined || variantByte === undefined) {
    throw new Error("Unable to derive a deterministic Script UUID");
  }

  // UUID version 8 carries application-defined SHA-256 bytes; variant is RFC 4122.
  digest[6] = (versionByte & 0x0f) | 0x80;
  digest[8] = (variantByte & 0x3f) | 0x80;
  const hexadecimal = digest.subarray(0, 16).toString("hex");

  return [
    hexadecimal.slice(0, 8),
    hexadecimal.slice(8, 12),
    hexadecimal.slice(12, 16),
    hexadecimal.slice(16, 20),
    hexadecimal.slice(20, 32),
  ].join("-");
}

function allocateDurations(
  weights: readonly number[],
  totalMs: number,
): readonly number[] {
  const totalWeight = weights.reduce((total, weight) => total + weight, 0);
  if (totalWeight < 1 || weights.some((weight) => weight < 1)) {
    throw new Error("Every Script unit must contain narrated words");
  }

  const values = weights.map((weight) =>
    Math.floor((totalMs * weight) / totalWeight),
  );
  let remainder = totalMs - values.reduce((total, value) => total + value, 0);

  for (let index = 0; remainder > 0; index += 1) {
    const position = index % values.length;
    const current = values[position];
    if (current === undefined) {
      throw new Error("Duration allocation failed");
    }
    values[position] = current + 1;
    remainder -= 1;
  }

  return Object.freeze(values);
}

function buildUnits(
  output: ScriptOutputV1,
  scriptVersionId: string,
): readonly PersistScriptUnitInput[] {
  const candidates: Array<Readonly<{
    unitType: ScriptUnitType;
    text: string;
    visualIntent: string;
    factIds: readonly string[];
  }>> = [
    {
      unitType: "HOOK",
      text: output.hook,
      visualIntent: "Neutral editorial opening",
      factIds: Object.freeze([]),
    },
    ...output.sections.map((section) => ({
      unitType: section.factIds.length > 0 ? "FACT" as const : "EXPLANATION" as const,
      text: section.narration,
      visualIntent: section.visualIntent,
      factIds: Object.freeze([...section.factIds].sort()),
    })),
    {
      unitType: "OUTRO",
      text: output.conclusion,
      visualIntent: "Neutral editorial closing",
      factIds: Object.freeze([]),
    },
  ];
  const totalMs = output.metadata.estimatedDurationSeconds * 1000;
  const durations = allocateDurations(
    candidates.map((candidate) => countScriptWords(candidate.text)),
    totalMs,
  );

  return Object.freeze(candidates.map((candidate, index) => {
    const duration = durations[index];
    if (duration === undefined) {
      throw new Error("Duration allocation failed");
    }
    return Object.freeze({
      id: deterministicUuid([
        "script-unit",
        scriptVersionId,
        String(index + 1),
        candidate.unitType,
      ]),
      position: index + 1,
      unitType: candidate.unitType,
      text: candidate.text,
      visualIntent: candidate.visualIntent,
      factIds: candidate.factIds,
      estimatedDurationMs: duration,
    });
  }));
}

export function deriveScriptVersionContent(
  input: DeriveScriptVersionContentInput,
): DerivedScriptVersionContent {
  if (input.editorialRevisionKey !== undefined && !/^[0-9a-f]{64}$/u.test(input.editorialRevisionKey)) throw new Error("Invalid audited editorial revision identity");
  const outputHash = createHash("sha256")
    .update(canonicalizeJsonValue(input.output), "utf8")
    .digest("hex");
  const id = deterministicUuid([
    "script-version",
    input.workspaceId,
    input.storyId,
    input.promptVersionId,
    input.formatKey,
    input.inputHash,
    outputHash,
    ...(input.editorialRevisionKey === undefined ? [] : ["editorial-revision", input.editorialRevisionKey]),
  ]);
  const units = buildUnits(input.output, id);
  const factMap: ScriptFactMapV1 = Object.freeze({
    version: 1,
    units: Object.freeze(units.map((unit) => Object.freeze({
      position: unit.position,
      factIds: unit.factIds,
    }))),
  });

  return Object.freeze({
    id,
    outputHash,
    structuredOutput: input.output,
    titleCandidate: input.output.titleCandidate,
    scriptText: units.map((unit) => unit.text).join("\n\n"),
    wordCount: input.output.metadata.wordCount,
    estimatedDurationMs:
      input.output.metadata.estimatedDurationSeconds * 1000,
    factMap,
    units,
  });
}

export class CreateScriptVersion {
  public constructor(
    private readonly repository: ScriptVersionRepository,
  ) {}

  public async execute(
    input: CreateScriptVersionInput,
  ): Promise<ScriptVersion> {
    const context = assertPreparedScriptPromptContextV1(
      input.context,
    );
    if (typeof input.formatKey !== "string") {
      throw new Error("formatKey must be a string");
    }
    const formatKey = input.formatKey.trim();
    if (formatKey === "") {
      throw new Error("formatKey must not be blank");
    }

    let providerRunId: string | null = null;
    if (
      input.providerRunId !== undefined &&
      input.providerRunId !== null
    ) {
      if (
        typeof input.providerRunId !== "string" ||
        input.providerRunId.trim() === ""
      ) {
        throw new Error(
          "providerRunId must not be blank",
        );
      }

      providerRunId = input.providerRunId.trim();
    }

    const validationContext =
      createScriptOutputValidationContextV1(
        context.payload.editorialRules?.forbiddenPatterns,
        [
          context.systemInstruction,
          context.developerInstruction,
        ],
      );
    const output = parseLLMStructuredOutput(
      createScriptOutputSchemaV1({
        outputSchema: context.outputSchema,
        modelPolicy: context.modelPolicy,
        allowedFactIds: context.facts.map((fact) => fact.id),
        forbiddenPatterns: validationContext.forbiddenPatterns,
        documentary: context.documentaryDuration !== undefined,
      }),
      input.rawOutput,
    );
    const derived = deriveScriptVersionContent({
      workspaceId: context.snapshot.workspaceId,
      storyId: context.snapshot.story.id,
      promptVersionId: context.promptVersionId,
      formatKey,
      inputHash: context.inputHash,
      output,
      ...(input.editorialRevisionKey === undefined ? {} : {editorialRevisionKey: input.editorialRevisionKey}),
    });

    return this.repository.persist({
      id: derived.id,
      workspaceId: context.snapshot.workspaceId,
      storyId: context.snapshot.story.id,
      formatKey,
      promptVersionId: context.promptVersionId,
      providerRunId,
      ...(input.editorialRevisionKey === undefined ? {} : {editorialRevisionKey: input.editorialRevisionKey}),
      language: context.language,
      storyVersion: context.storyVersion,
      factsVersion: context.factsVersion,
      verifiedFactIds: Object.freeze(context.facts.map((fact) => fact.id).sort()),
      promptContext: context,
      outputSchemaId: scriptOutputSchemaV1Id,
      inputHash: context.inputHash,
      outputHash: derived.outputHash,
      structuredOutput: derived.structuredOutput,
      titleCandidate: derived.titleCandidate,
      scriptText: derived.scriptText,
      wordCount: derived.wordCount,
      estimatedDurationMs: derived.estimatedDurationMs,
      factMap: derived.factMap,
      status: "REVIEW",
      units: derived.units,
    });
  }
}
