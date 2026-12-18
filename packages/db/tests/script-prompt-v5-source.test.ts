import assert from "node:assert/strict";
import test from "node:test";

import {
  createPromptDefinitionId,
  createPromptVersionId,
} from "@mediapilot/application";

import {
  loadScriptPromptSourceV4,
} from "../src/prompt/publish-script-prompt-v4.js";
import {
  loadScriptPromptSourceV5,
  scriptPromptV5Key,
  scriptPromptV5MaximumSections,
  scriptPromptV5MinimumSections,
  scriptPromptV5Model,
  scriptPromptV5NarrativeMaximumCharacters,
  scriptPromptV5NarrativeMinimumCharacters,
  scriptPromptV5NarrativeMinimumTokens,
  scriptPromptV5NarrativePattern,
  scriptPromptV5ProviderFamily,
  scriptPromptV5VersionNumber,
} from "../src/prompt/publish-script-prompt-v5.js";

const workspaceId = "91000000-0000-4000-8000-000000000001";

function object(value: unknown): Readonly<Record<string, unknown>> {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Readonly<Record<string, unknown>>;
}

function assertNarrativeSchema(value: unknown): void {
  const schema = object(value);
  assert.equal(schema["minLength"], scriptPromptV5NarrativeMinimumCharacters);
  assert.equal(schema["maxLength"], scriptPromptV5NarrativeMaximumCharacters);
  assert.equal(schema["pattern"], scriptPromptV5NarrativePattern);
}

test("Script PromptVersion v5 makes the word target compatible with render-safe units", async () => {
  const source = await loadScriptPromptSourceV5();

  assert.equal(source.key, scriptPromptV5Key);
  assert.equal(source.version, scriptPromptV5VersionNumber);
  assert.equal(source.status, "REVIEW");
  assert.equal(source.modelPolicy["providerFamily"], scriptPromptV5ProviderFamily);
  assert.equal(source.modelPolicy["model"], scriptPromptV5Model);
  assert.equal(source.modelPolicy["contextTargetMaxTokens"], 8_000);
  assert.equal(source.modelPolicy["maxRepairAttempts"], 2);
  assert.match(source.content, /entre 64 et 80 éléments/u);
  assert.match(source.content, /fractionne-la avant la réponse/u);
  assert.match(source.content, /clusters narratifs contigus/u);

  const properties = object(source.outputSchema["properties"]);
  const sections = object(properties["sections"]);
  const section = object(sections["items"]);
  const sectionProperties = object(section["properties"]);

  assertNarrativeSchema(properties["hook"]);
  assertNarrativeSchema(properties["conclusion"]);
  assertNarrativeSchema(sectionProperties["narration"]);
  assert.equal(sections["minItems"], scriptPromptV5MinimumSections);
  assert.equal(sections["maxItems"], scriptPromptV5MaximumSections);
  assert.equal(scriptPromptV5NarrativeMinimumTokens, 5);
});

test("Script PromptVersion v5 preserves identity and leaves v4 immutable", async () => {
  const v4 = await loadScriptPromptSourceV4();
  const v5 = await loadScriptPromptSourceV5();

  assert.equal(v4.version, 4);
  assert.equal(v5.version, 5);
  assert.equal(v5.key, v4.key);
  assert.equal(v5.purpose, v4.purpose);
  assert.equal(
    createPromptDefinitionId(workspaceId, v5.key),
    createPromptDefinitionId(workspaceId, v4.key),
  );
  assert.notEqual(
    createPromptVersionId(workspaceId, v4.key, v4.version),
    createPromptVersionId(workspaceId, v5.key, v5.version),
  );
});
