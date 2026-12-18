import assert from "node:assert/strict";
import test from "node:test";

import {
  prepareAudioMasterManifest,
} from "../../src/index.js";

function manifestInput() {
  return {
    artifactId: "artifact-1",
    workspaceId: "workspace-1",
    productionRunId: "production-1",
    workflowRunId: "workflow-1",
    stepRunId: "step-1",
    scriptVersionId: "script-1",
    scriptOutputHash: "a".repeat(64),
    generationKey: `amg-v1-${"b".repeat(64)}`,
    voiceConfigVersion: "voice-config-fr-mvp-v1",
    voiceConfigContentHash: "c".repeat(64),
    voiceProfileKey: "french-mvp-v1",
    ssmlBuilderVersion: "audio-master-ssml-v1",
    ssmlHash: "d".repeat(64),
    inputCharacters: 120,
    billableCharacters: 100,
    providerRequestId: "provider-request-1",
    providerAudioSha256: "1".repeat(64),
    audioQualityAssessmentId: "assessment-1",
    audioQualityAssessmentHash: "2".repeat(64),
    audioQualityPolicyId: "audio-quality-narration",
    audioQualityPolicyVersion: "1.0.0",
    audioQualityPolicyHash: "3".repeat(64),
    audioQualityManifestSha256: "4".repeat(64),
    audioQualityDecision: "PASS" as const,
    audioQualityRequiresReview: false,
    normalizationMode: "TWO_PASS" as const,
    objectKey: "workspaces/workspace-1/audio/artifact-1.wav",
    mimeType: "audio/wav" as const,
    encoding: "WAV_PCM_S16LE" as const,
    sizeBytes: 48_044,
    sha256: "e".repeat(64),
    durationMs: 1_000,
    sampleRateHertz: 24_000,
    channels: 1,
    bitsPerSample: 16 as const,
    sampleFrames: 24_000,
    correlationId: "correlation-1",
    attemptNumber: 1,
    createdAt: "2026-07-29T10:00:00.000Z",
  };
}

test("Audio Master manifest and hash are canonical", () => {
  const first = prepareAudioMasterManifest(manifestInput());
  const second = prepareAudioMasterManifest({
    ...manifestInput(),
  });

  assert.equal(first.canonicalJson, second.canonicalJson);
  assert.equal(first.sha256, second.sha256);
  assert.match(first.sha256, /^[0-9a-f]{64}$/u);
  assert.equal(
    first.manifest.schemaVersion,
    "audio-master-manifest-v2",
  );
  assert.equal(
    first.canonicalJson.includes("Neural2"),
    false,
  );
});
