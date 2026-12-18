import assert from "node:assert/strict";
import test from "node:test";

import {
  assessAudioQuality,
  markAudioQualityAssessmentReady,
  officialNarrationAudioQualityPolicyV1,
  publishAudioQualityPolicyV1,
  type AudioQualityMeasurements,
} from "../src/index.js";

function measurements(
  overrides: Partial<AudioQualityMeasurements> = {},
): AudioQualityMeasurements {
  return Object.freeze({
    durationMs: 555_000,
    sampleFrames: 13_320_000,
    samplePeakDbfs: -3,
    truePeakDbtp: -1,
    integratedLoudnessLufs: -23,
    loudnessRangeLu: 7,
    silenceThresholdDbfs: -50,
    silenceWindowMs: 100,
    leadingSilenceMs: 500,
    trailingSilenceMs: 500,
    internalSilences: Object.freeze([
      Object.freeze({
        startMs: 10_000,
        endMs: 11_000,
        durationMs: 1_000,
      }),
    ]),
    totalSilenceMs: 2_000,
    silenceRatio: 2_000 / 555_000,
    fullScaleSampleCount: 0,
    clippedSampleCount: 0,
    entirelySilent: false,
    ...overrides,
  });
}

function assessment(
  outputOverrides: Partial<AudioQualityMeasurements> = {},
  inputOverrides: Partial<AudioQualityMeasurements> = {},
) {
  return assessAudioQuality({
    assessmentId:
      "a1000000-0000-4000-8000-000000000001",
    workspaceId:
      "a1000000-0000-4000-8000-000000000002",
    generationId:
      "a1000000-0000-4000-8000-000000000003",
    artifactId:
      "a1000000-0000-4000-8000-000000000004",
    policy: officialNarrationAudioQualityPolicyV1,
    inputMeasurements: measurements(inputOverrides),
    outputMeasurements: measurements(outputOverrides),
    scriptEstimatedDurationMs: 555_000,
    normalizationApplied: true,
    createdAt: new Date("2026-07-30T12:30:00.000Z"),
  });
}

test("publishes the exact S6-006 policy thresholds", () => {
  const policy = officialNarrationAudioQualityPolicyV1;
  assert.equal(policy.loudness.integratedTargetLufs, -23);
  assert.equal(policy.loudness.integratedToleranceLu, 1);
  assert.equal(policy.loudness.maximumTruePeakDbtp, -1);
  assert.equal(policy.loudness.loudnessRangeTargetLu, 7);
  assert.equal(policy.silence.thresholdDbfs, -50);
  assert.equal(policy.silence.leadingWarningAboveMs, 500);
  assert.equal(policy.silence.leadingFailAboveMs, 1_000);
  assert.equal(policy.silence.internalWarningAboveMs, 1_000);
  assert.equal(policy.silence.internalFailAboveMs, 1_500);
  assert.equal(policy.duration.minimumDesiredMs, 510_000);
  assert.equal(policy.duration.targetMs, 555_000);
  assert.equal(policy.duration.maximumDesiredMs, 600_000);
  assert.equal(policy.clipping.maximumFullScaleSampleCount, 0);
  assert.match(policy.contentHash, /^[0-9a-f]{64}$/u);
  assert.ok(Object.isFrozen(policy));
  assert.ok(Object.isFrozen(policy.silence));
  const { contentHash: _hash, ...payload } = policy;
  assert.equal(
    publishAudioQualityPolicyV1(payload).contentHash,
    policy.contentHash,
  );
  assert.throws(() =>
    publishAudioQualityPolicyV1({
      ...payload,
      silence: {
        ...payload.silence,
        internalWarningAboveMs:
          1_501 as typeof payload.silence.internalWarningAboveMs,
      },
    }),
  );
  assert.throws(() =>
    publishAudioQualityPolicyV1({
      ...payload,
      duration: {
        ...payload.duration,
        maximumNormalizationDeltaMs:
          0.5 as typeof payload.duration.maximumNormalizationDeltaMs,
      },
    }),
  );
});

test("rejects forged runtime booleans and inconsistent silence evidence", () => {
  assert.throws(() =>
    assessAudioQuality({
      assessmentId: "a1000000-0000-4000-8000-000000000001",
      workspaceId: "a1000000-0000-4000-8000-000000000002",
      generationId: "a1000000-0000-4000-8000-000000000003",
      artifactId: "a1000000-0000-4000-8000-000000000004",
      policy: officialNarrationAudioQualityPolicyV1,
      inputMeasurements: measurements(),
      outputMeasurements: measurements(),
      scriptEstimatedDurationMs: 555_000,
      normalizationApplied: "true" as unknown as boolean,
      createdAt: new Date("2026-07-30T12:30:00.000Z"),
    }),
  );
  assert.throws(() =>
    assessment({ silenceRatio: 0.5 }),
  );
  assert.throws(() =>
    assessment({
      entirelySilent: true,
      totalSilenceMs: 555_000,
      silenceRatio: 1,
      leadingSilenceMs: 555_000,
      trailingSilenceMs: 555_000,
    }),
  );
});

test("accepts exact boundaries and produces deterministic PASS evidence", () => {
  const first = assessment();
  const second = assessment();
  assert.equal(first.decision, "PASS");
  assert.equal(first.requiresReview, false);
  assert.equal(first.assessmentHash, second.assessmentHash);
  assert.equal(
    markAudioQualityAssessmentReady(
      first,
      new Date("2026-07-30T12:31:00.000Z"),
    ).status,
    "READY",
  );
});

test("marks STANDARD duration outside 510-600 seconds as reviewable WARNING", () => {
  const duration = {
    durationMs: 509_999,
    sampleFrames: 12_239_976,
    silenceRatio: 2_000 / 509_999,
  };
  const warning = assessment(duration, duration);
  assert.equal(warning.decision, "WARNING");
  assert.equal(warning.requiresReview, true);
  assert.equal(
    warning.ruleResults.find(
      (rule) => rule.ruleKey === "audio.duration.standard",
    )?.explanationCode,
    "AUDIO_DURATION_STANDARD_REVIEW_REQUIRED",
  );
});

test("fails on clipping, excessive peak, loudness and silence", () => {
  for (const overrides of [
    { fullScaleSampleCount: 1, clippedSampleCount: 1 },
    { truePeakDbtp: -0.99 },
    { integratedLoudnessLufs: -24.01 },
    { leadingSilenceMs: 1_001 },
    {
      internalSilences: Object.freeze([
        Object.freeze({
          startMs: 10_000,
          endMs: 11_501,
          durationMs: 1_501,
        }),
      ]),
      totalSilenceMs: 2_501,
      silenceRatio: 2_501 / 555_000,
    },
  ] satisfies readonly Partial<AudioQualityMeasurements>[]) {
    assert.equal(assessment(overrides).decision, "FAIL");
  }
});

test("fails when normalization changes authoritative duration", () => {
  const failed = assessment({
    durationMs: 555_002,
    sampleFrames: 13_320_048,
    silenceRatio: 2_000 / 555_002,
  });
  assert.equal(failed.decision, "FAIL");
  assert.equal(
    failed.ruleResults.find(
      (rule) =>
        rule.ruleKey ===
        "audio.duration.normalization_preservation",
    )?.explanationCode,
    "AUDIO_DURATION_DIVERGENT",
  );
});
