import assert from "node:assert/strict";
import test from "node:test";

import {
  createPromptDefinitionId,
  createPromptVersionId,
} from "@mediapilot/application";

import {
  loadScriptPromptSourceV5,
} from "../src/prompt/publish-script-prompt-v5.js";
import {
  loadScriptPromptSourceV6,
  scriptPromptV6Key,
  scriptPromptV6MaximumSections,
  scriptPromptV6MinimumSections,
  scriptPromptV6Model,
  scriptPromptV6NarrativeMaximumCharacters,
  scriptPromptV6NarrativeMinimumCharacters,
  scriptPromptV6NarrativeMinimumTokens,
  scriptPromptV6NarrativePattern,
  scriptPromptV6ProviderFamily,
  scriptPromptV6VersionNumber,
} from "../src/prompt/publish-script-prompt-v6.js";

const workspaceId = "91000000-0000-4000-8000-000000000001";

function object(value: unknown): Readonly<Record<string, unknown>> {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Readonly<Record<string, unknown>>;
}

function assertNarrativeSchema(value: unknown): void {
  const schema = object(value);
  assert.equal(schema["minLength"], scriptPromptV6NarrativeMinimumCharacters);
  assert.equal(schema["maxLength"], scriptPromptV6NarrativeMaximumCharacters);
  assert.equal(schema["pattern"], scriptPromptV6NarrativePattern);
}

test("Script PromptVersion v6 enforces fact contiguity while retaining render-safe units", async () => {
  const source = await loadScriptPromptSourceV6();

  assert.equal(source.key, scriptPromptV6Key);
  assert.equal(source.version, scriptPromptV6VersionNumber);
  assert.equal(source.status, "REVIEW");
  assert.equal(source.modelPolicy["providerFamily"], scriptPromptV6ProviderFamily);
  assert.equal(source.modelPolicy["model"], scriptPromptV6Model);
  assert.equal(source.modelPolicy["contextTargetMaxTokens"], 8_000);
  assert.equal(source.modelPolicy["maxRepairAttempts"], 2);
  assert.match(source.content, /entre 64 et 80 éléments/u);
  assert.match(source.content, /fractionne-la avant la réponse/u);
  assert.match(source.content, /un seul intervalle continu/u);
  assert.match(source.content, /définitivement clos/u);
  assert.match(source.content, /audit interne/u);
  assert.match(source.content, /SCRIPT_FACT_FRAGMENTED/u);

  const properties = object(source.outputSchema["properties"]);
  const sections = object(properties["sections"]);
  const section = object(sections["items"]);
  const sectionProperties = object(section["properties"]);

  assertNarrativeSchema(properties["hook"]);
  assertNarrativeSchema(properties["conclusion"]);
  assertNarrativeSchema(sectionProperties["narration"]);
  assert.equal(sections["minItems"], scriptPromptV6MinimumSections);
  assert.equal(sections["maxItems"], scriptPromptV6MaximumSections);
  assert.equal(scriptPromptV6NarrativeMinimumTokens, 5);
});

test("Script PromptVersion v6 preserves identity and leaves v5 immutable", async () => {
  const v5 = await loadScriptPromptSourceV5();
  const v6 = await loadScriptPromptSourceV6();

  assert.equal(v5.version, 5);
  assert.equal(v6.version, 6);
  assert.equal(v6.key, v5.key);
  assert.equal(v6.purpose, v5.purpose);
  assert.equal(
    createPromptDefinitionId(workspaceId, v6.key),
    createPromptDefinitionId(workspaceId, v5.key),
  );
  assert.notEqual(
    createPromptVersionId(workspaceId, v5.key, v5.version),
    createPromptVersionId(workspaceId, v6.key, v6.version),
  );
});
