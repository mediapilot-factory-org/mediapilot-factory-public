import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import {
  createPromptVersionId,
} from "@mediapilot/application";

import {
  defaultPromptV1Directory,
  loadPromptSourceV1,
} from "../src/prompt/prompt-source.js";
import {
  loadScriptPromptSourceV2,
  scriptPromptV2Key,
  scriptPromptV2Model,
  scriptPromptV2ProviderFamily,
  scriptPromptV2VersionNumber,
} from "../src/prompt/publish-script-prompt-v2.js";

const workspaceId = "91000000-0000-4000-8000-000000000001";

test("Script PromptVersion v2 preserves v1 contracts and binds production OpenAI identity", async () => {
  const source = await loadScriptPromptSourceV2();

  assert.equal(source.key, scriptPromptV2Key);
  assert.equal(source.version, scriptPromptV2VersionNumber);
  assert.equal(source.status, "REVIEW");
  assert.equal(
    source.inputSchema["$id"],
    "mediapilot://prompts/script/input/v1",
  );
  assert.equal(
    source.outputSchema["$id"],
    "mediapilot://prompts/script/output/v1",
  );
  assert.equal(
    source.modelPolicy["providerFamily"],
    scriptPromptV2ProviderFamily,
  );
  assert.equal(source.modelPolicy["model"], scriptPromptV2Model);
  assert.equal(source.modelPolicy["contextTargetMaxTokens"], 8_000);
  assert.equal(source.modelPolicy["maxRepairAttempts"], 2);
  assert.equal(source.fixtures.length > 0, true);
});

test("Script PromptVersion v2 is a distinct immutable authority from the published v1 source", async () => {
  const v1 = await loadPromptSourceV1(
    join(defaultPromptV1Directory, "script.youtube-long.fr.md"),
  );
  const v2 = await loadScriptPromptSourceV2();

  assert.equal(v1.version, 1);
  assert.equal(v1.modelPolicy["providerFamily"], "Z.AI");
  assert.equal(v1.modelPolicy["model"], "GLM 5.2");
  assert.equal(v2.version, 2);
  assert.notEqual(
    createPromptVersionId(workspaceId, v1.key, v1.version),
    createPromptVersionId(workspaceId, v2.key, v2.version),
  );
});
