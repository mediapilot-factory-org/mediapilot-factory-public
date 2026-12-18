import assert from "node:assert/strict";
import test from "node:test";

import {
  assessAudioQuality,
  officialNarrationAudioQualityPolicyV1,
  type AudioQualityMeasurements,
} from "@mediapilot/domain";

import {
  prepareAudioQualityManifest,
  type AudioQualityManifestV1,
} from "../../src/index.js";

function measurements(): AudioQualityMeasurements {
  return Object.freeze({
    durationMs: 555_000,
    sampleFrames: 13_320_000,
    samplePeakDbfs: -3,
    truePeakDbtp: -1,
    integratedLoudnessLufs: -23,
    loudnessRangeLu: 7,
    silenceThresholdDbfs: -50,
    silenceWindowMs: 100,
    leadingSilenceMs: 0,
    trailingSilenceMs: 0,
    internalSilences: Object.freeze([]),
    totalSilenceMs: 0,
    silenceRatio: 0,
    fullScaleSampleCount: 0,
    clippedSampleCount: 0,
    entirelySilent: false,
  });
}

function manifestInput(): Omit<
  AudioQualityManifestV1,
  "schemaVersion"
> {
  const assessment = assessAudioQuality({
    assessmentId: "a1000000-0000-4000-8000-000000000001",
    workspaceId: "a1000000-0000-4000-8000-000000000002",
    generationId: "a1000000-0000-4000-8000-000000000003",
    artifactId: "a1000000-0000-4000-8000-000000000004",
    policy: officialNarrationAudioQualityPolicyV1,
    inputMeasurements: measurements(),
    outputMeasurements: measurements(),
    scriptEstimatedDurationMs: 555_000,
    normalizationApplied: true,
    createdAt: new Date("2026-07-30T12:30:00.000Z"),
  });
  const pass = Object.freeze({
    integratedLoudnessLufs: -23,
    truePeakDbtp: -1,
    loudnessRangeLu: 7,
    thresholdLufs: -33,
    targetOffsetLu: 0,
  });
  return {
    assessmentId: assessment.assessmentId,
    assessmentSchemaVersion: assessment.schemaVersion,
    assessmentHash: assessment.assessmentHash,
    workspaceId: assessment.workspaceId,
    generationId: assessment.generationId,
    artifactId: assessment.artifactId,
    policyId: assessment.policyId,
    policyVersion: assessment.policyVersion,
    policyHash: assessment.policyHash,
    inputMeasurements: assessment.inputMeasurements,
    outputMeasurements: assessment.outputMeasurements,
    scriptEstimatedDurationMs:
      assessment.scriptEstimatedDurationMs,
    normalizationApplied: assessment.normalizationApplied,
    normalizationMode: "TWO_PASS",
    processorProof: {
      implementationVersion: "fixture/1",
      commandPolicyVersion: "fixture-command/1",
      measurementStandard: "ITU-R_BS_1770-4",
    },
    firstPass: pass,
    secondPass: pass,
    ruleResults: assessment.ruleResults,
    decision: assessment.decision,
    requiresReview: assessment.requiresReview,
    audioSha256: "a".repeat(64),
    audioSizeBytes: 1024,
    audioDurationMs: 555_000,
    correlationId: "correlation-1",
    stepRunId: "step-run-1",
    attemptNumber: 1,
    createdAt: "2026-07-30T12:30:00.000Z",
  };
}

test("prepares a manifest only when assessment and audio evidence agree", () => {
  const input = manifestInput();
  assert.match(
    prepareAudioQualityManifest(input).sha256,
    /^[0-9a-f]{64}$/u,
  );
  assert.throws(() =>
    prepareAudioQualityManifest({
      ...input,
      assessmentHash: "b".repeat(64),
    }),
  );
  assert.throws(() =>
    prepareAudioQualityManifest({
      ...input,
      audioDurationMs: input.audioDurationMs + 1,
    }),
  );
  assert.throws(() =>
    prepareAudioQualityManifest({
      ...input,
      normalizationMode: "SKIPPED_SILENT_INPUT",
    }),
  );
});
