import assert from "node:assert/strict";
import test from "node:test";

import {
  createAudioMasterGeneration,
} from "../src/index.js";

test("creates a provider-neutral Audio Master generation identity", () => {
  const generation = createAudioMasterGeneration({
    id: "20000000-0000-4000-8000-000000000001",
    workspaceId: "20000000-0000-4000-8000-000000000002",
    productionRunId:
      "20000000-0000-4000-8000-000000000003",
    workflowRunId:
      "20000000-0000-4000-8000-000000000004",
    stepRunId: "20000000-0000-4000-8000-000000000005",
    scriptVersionId:
      "20000000-0000-4000-8000-000000000006",
    generationKey: `amg-v1-${"a".repeat(64)}`,
    voiceConfigVersion: "voice-config-fr-mvp-v1",
    voiceConfigContentHash: "b".repeat(64),
    voiceProfileKey: "french-mvp-v1",
    ssmlBuilderVersion: "audio-master-ssml-v1",
    ssmlHash: "c".repeat(64),
    inputCharacters: 123,
    correlationId:
      "20000000-0000-4000-8000-000000000007",
    attemptNumber: 1,
    createdAt: new Date("2026-07-29T10:00:00.000Z"),
  });

  assert.equal(generation.status, "CREATING");
  assert.equal(generation.artifactId, null);
  assert.equal(generation.billableCharacters, null);
  assert.equal(
    JSON.stringify(generation).includes("Neural"),
    false,
  );
});
