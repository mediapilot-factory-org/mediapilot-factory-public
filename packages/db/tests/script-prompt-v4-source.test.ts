import assert from "node:assert/strict";
import test from "node:test";

import {
  createPromptDefinitionId,
  createPromptVersionId,
} from "@mediapilot/application";

import {
  loadScriptPromptSourceV3,
} from "../src/prompt/publish-script-prompt-v3.js";
import {
  loadScriptPromptSourceV4,
  scriptPromptV4Key,
  scriptPromptV4MaximumSections,
  scriptPromptV4Model,
  scriptPromptV4NarrativeMaximumCharacters,
  scriptPromptV4NarrativeMinimumCharacters,
  scriptPromptV4NarrativeMinimumTokens,
  scriptPromptV4NarrativePattern,
  scriptPromptV4ProviderFamily,
  scriptPromptV4VersionNumber,
} from "../src/prompt/publish-script-prompt-v4.js";

const workspaceId = "91000000-0000-4000-8000-000000000001";

function object(value: unknown): Readonly<Record<string, unknown>> {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Readonly<Record<string, unknown>>;
}

function assertNarrativeSchema(value: unknown): void {
  const schema = object(value);
  assert.equal(schema["minLength"], scriptPromptV4NarrativeMinimumCharacters);
  assert.equal(schema["maxLength"], scriptPromptV4NarrativeMaximumCharacters);
  assert.equal(schema["pattern"], scriptPromptV4NarrativePattern);
}

test("Script PromptVersion v4 preserves render-safe bounds and strengthens editorial coherence", async () => {
  const source = await loadScriptPromptSourceV4();

  assert.equal(source.key, scriptPromptV4Key);
  assert.equal(source.version, scriptPromptV4VersionNumber);
  assert.equal(source.status, "REVIEW");
  assert.equal(source.modelPolicy["providerFamily"], scriptPromptV4ProviderFamily);
  assert.equal(source.modelPolicy["model"], scriptPromptV4Model);
  assert.equal(source.modelPolicy["contextTargetMaxTokens"], 8_000);
  assert.equal(source.modelPolicy["maxRepairAttempts"], 2);
  assert.match(source.content, /cluster narratif continu/u);
  assert.match(source.content, /ne reviens pas cycliquement/u);
  assert.match(source.content, /français naturel, grammatical et idiomatique/u);

  const properties = object(source.outputSchema["properties"]);
  const sections = object(properties["sections"]);
  const section = object(sections["items"]);
  const sectionProperties = object(section["properties"]);

  assertNarrativeSchema(properties["hook"]);
  assertNarrativeSchema(properties["conclusion"]);
  assertNarrativeSchema(sectionProperties["narration"]);
  assert.equal(sections["maxItems"], scriptPromptV4MaximumSections);
  assert.equal(scriptPromptV4NarrativeMinimumTokens, 5);
});

test("Script PromptVersion v4 preserves immutable definition identity and remains distinct from v3", async () => {
  const v3 = await loadScriptPromptSourceV3();
  const v4 = await loadScriptPromptSourceV4();

  assert.equal(v3.version, 3);
  assert.equal(v4.version, 4);
  assert.equal(v4.key, v3.key);
  assert.equal(v4.purpose, v3.purpose);
  assert.equal(
    createPromptDefinitionId(workspaceId, v4.key),
    createPromptDefinitionId(workspaceId, v3.key),
  );
  assert.notEqual(
    createPromptVersionId(workspaceId, v3.key, v3.version),
    createPromptVersionId(workspaceId, v4.key, v4.version),
  );
});
