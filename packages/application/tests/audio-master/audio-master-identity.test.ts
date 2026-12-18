import assert from "node:assert/strict";
import test from "node:test";

import {
  createAudioMasterGenerationKey,
} from "../../src/index.js";

test("Audio Master identity is deterministic and input-sensitive", () => {
  const input = {
    scriptVersionId: "script-version-1",
    voiceConfigVersion: "voice-config-fr-mvp-v1",
    ssmlHash: "a".repeat(64),
  };

  const first = createAudioMasterGenerationKey(input);
  const second = createAudioMasterGenerationKey({
    ...input,
  });
  const changed = createAudioMasterGenerationKey({
    ...input,
    ssmlHash: "b".repeat(64),
  });

  assert.equal(first, second);
  assert.match(first, /^amg-v1-[0-9a-f]{64}$/u);
  assert.notEqual(first, changed);
});
test("a successor production has a distinct voice key and deterministic retries", () => {
  const input = {scriptVersionId:"same-script", voiceConfigVersion:"v1", ssmlHash:"a".repeat(64)};
  const original = createAudioMasterGenerationKey(input);
  const successor = createAudioMasterGenerationKey({...input,productionRunId:"successor"});
  assert.notEqual(successor,original);
  assert.equal(successor,createAudioMasterGenerationKey({...input,productionRunId:"successor"}));
  assert.notEqual(successor,createAudioMasterGenerationKey({...input,productionRunId:"next-successor"}));
});
