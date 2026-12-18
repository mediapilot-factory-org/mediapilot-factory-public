import assert from "node:assert/strict";
import test from "node:test";

import {
  createPromptDefinitionId,
  createPromptVersionId,
} from "@mediapilot/application";

import {
  loadScriptPromptSourceV2,
} from "../src/prompt/publish-script-prompt-v2.js";
import {
  loadScriptPromptSourceV3,
  scriptPromptV3Key,
  scriptPromptV3MaximumSections,
  scriptPromptV3Model,
  scriptPromptV3NarrativeMaximumCharacters,
  scriptPromptV3NarrativeMinimumCharacters,
  scriptPromptV3NarrativeMinimumTokens,
  scriptPromptV3NarrativePattern,
  scriptPromptV3ProviderFamily,
  scriptPromptV3VersionNumber,
} from "../src/prompt/publish-script-prompt-v3.js";

const workspaceId = "91000000-0000-4000-8000-000000000001";

function object(value: unknown): Readonly<Record<string, unknown>> {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Readonly<Record<string, unknown>>;
}

function assertNarrativeSchema(value: unknown): void {
  const schema = object(value);
  assert.equal(schema["minLength"], scriptPromptV3NarrativeMinimumCharacters);
  assert.equal(schema["maxLength"], scriptPromptV3NarrativeMaximumCharacters);
  assert.equal(schema["pattern"], scriptPromptV3NarrativePattern);
}

test("Script PromptVersion v3 preserves OpenAI identity and adds render/subtitle-safe narrated blocks", async () => {
  const source = await loadScriptPromptSourceV3();

  assert.equal(source.key, scriptPromptV3Key);
  assert.equal(source.version, scriptPromptV3VersionNumber);
  assert.equal(source.status, "REVIEW");
  assert.equal(source.modelPolicy["providerFamily"], scriptPromptV3ProviderFamily);
  assert.equal(source.modelPolicy["model"], scriptPromptV3Model);
  assert.equal(source.modelPolicy["contextTargetMaxTokens"], 8_000);
  assert.equal(source.modelPolicy["maxRepairAttempts"], 2);

  const properties = object(source.outputSchema["properties"]);
  const sections = object(properties["sections"]);
  const section = object(sections["items"]);
  const sectionProperties = object(section["properties"]);

  assertNarrativeSchema(properties["hook"]);
  assertNarrativeSchema(properties["conclusion"]);
  assertNarrativeSchema(sectionProperties["narration"]);
  assert.equal(sections["maxItems"], scriptPromptV3MaximumSections);
});

test("Script PromptVersion v3 preserves immutable definition identity and remains distinct from v2", async () => {
  const v2 = await loadScriptPromptSourceV2();
  const v3 = await loadScriptPromptSourceV3();

  assert.equal(v2.version, 2);
  assert.equal(v3.version, 3);
  assert.equal(v3.key, v2.key);
  assert.equal(v3.purpose, v2.purpose);
  assert.equal(
    createPromptDefinitionId(workspaceId, v3.key),
    createPromptDefinitionId(workspaceId, v2.key),
  );
  assert.notEqual(
    createPromptVersionId(workspaceId, v2.key, v2.version),
    createPromptVersionId(workspaceId, v3.key, v3.version),
  );
});

test("the v3 character bound keeps the ScriptVersion estimated allocation below the official 30 second scene ceiling", () => {
  // This proves only the deterministic pre-TTS ScriptVersion estimate. The
  // authoritative render scene duration still comes from NarrativeTiming after
  // Google TTS. With 110 characters, the densest possible narrated unit has at
  // most 55 one-character words separated by one-character spaces.
  const maximumWordsInOneBoundedNarrative = 55;
  const maximumScriptDurationMs = 480_000;
  const minimumScriptWords = 900;
  const maximumAllocatedMs =
    Math.floor(
      maximumScriptDurationMs *
        maximumWordsInOneBoundedNarrative /
        minimumScriptWords,
    ) + 1;

  assert.equal(scriptPromptV3NarrativeMaximumCharacters, 110);
  assert.ok(maximumAllocatedMs < 30_000);
});

test("the v3 narration contract provides enough word-boundary cues for a 30 second subtitle unit", () => {
  const maximumSceneDurationMs = 30_000;
  const maximumSubtitleCueDurationMs = 7_000;
  const requiredWords = Math.ceil(
    maximumSceneDurationMs / maximumSubtitleCueDurationMs,
  );

  assert.equal(scriptPromptV3NarrativeMinimumTokens, 5);
  assert.equal(requiredWords, scriptPromptV3NarrativeMinimumTokens);
});

test("the v3 narration regex is compatible with the pinned French subtitle repertoire and requires five bounded tokens", () => {
  const expression = new RegExp(scriptPromptV3NarrativePattern, "u");

  assert.equal(
    expression.test("Pourquoi le ciel paraît bleu quand la lumière traverse notre atmosphère ?"),
    true,
  );
  assert.equal(expression.test("Seulement quatre mots ici"), false);
  assert.equal(expression.test("Le symbole CO₂ est volontairement refusé ici."), false);
  assert.equal(expression.test("Une narration avec un emoji 🚀 est refusée."), false);
  assert.equal(
    expression.test("Cette narration contient unmotbeaucouptroplongpourlecontrat final correct"),
    false,
  );
});
