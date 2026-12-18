import assert from "node:assert/strict";
import test from "node:test";
import { createDatabasePool } from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import type { AudioQualityMeasurements } from "@mediapilot/domain";

const connectionString = process.env.DATABASE_URL;
if (!connectionString || process.env.MEDIAPILOT_DB_TESTS !== "1" ||
    !new URL(connectionString).pathname.endsWith("_test")) {
  throw new Error("Audio Quality validation tests require disposable test PostgreSQL.");
}
const pool = createDatabasePool({ connectionString, maxConnections: 2 });
test.before(async () => { await runMigrations({ connectionString, direction: "up" }); });
test.after(async () => { await pool.end(); });

function measurements(
  internalSilences: AudioQualityMeasurements["internalSilences"] = [],
): AudioQualityMeasurements {
  const totalSilenceMs = internalSilences.reduce((sum, item) => sum + item.durationMs, 0);
  return {
    durationMs: 10_000, sampleFrames: 240_000,
    samplePeakDbfs: -3, truePeakDbtp: -2, integratedLoudnessLufs: -23,
    loudnessRangeLu: 7, silenceThresholdDbfs: -50, silenceWindowMs: 100,
    leadingSilenceMs: 0, trailingSilenceMs: 0, internalSilences,
    totalSilenceMs, silenceRatio: totalSilenceMs / 10_000,
    fullScaleSampleCount: 0, clippedSampleCount: 0, entirelySilent: false,
  };
}
async function valid(value: unknown): Promise<boolean | null> {
  const result = await pool.query<{ valid: boolean | null }>(
    "SELECT audio_quality_measurements_valid($1::jsonb) AS valid", [JSON.stringify(value)]);
  return result.rows[0]?.valid ?? null;
}

test("silence-boundary: accepts positive-start pauses against the complete audio duration", async () => {
  assert.equal(await valid(measurements()), true, "no internal silence");
  assert.equal(await valid(measurements([
    { startMs: 1_000, endMs: 1_200, durationMs: 200 },
  ])), true, "reported 10-second regression");
  assert.equal(await valid(measurements([
    { startMs: 1_000, endMs: 1_200, durationMs: 200 },
    { startMs: 3_000, endMs: 3_200, durationMs: 200 },
  ])), true, "multiple valid pauses");
  assert.equal(await valid(measurements([{ startMs: 200, endMs: 350, durationMs: 150 }])), true);
  const sixteen = Array.from({ length: 16 }, (_, index) => ({
    startMs: 200 + index * 600, endMs: 350 + index * 600, durationMs: 150,
  }));
  assert.equal(await valid(measurements(sixteen)), true);
  assert.equal(await valid(measurements([{ startMs: 9_850, endMs: 10_000, durationMs: 150 }])), true);
});

test("silence-boundary: rejects a zero-start interval beyond the audio boundary", async () => {
  const value = measurements([{ startMs: 0, endMs: 10_001, durationMs: 10_001 }]);
  assert.equal(await valid({ ...value, totalSilenceMs: 10_000, silenceRatio: 1 }), false);
});

test("silence-boundary: retains interval shape, integer, ordering and count guards", async () => {
  const base = measurements();
  const cases = [
    [{ startMs: 9_850, endMs: 10_001, durationMs: 151 }],
    [{ startMs: 200, endMs: 350, durationMs: 149 }],
    [{ startMs: 200.5, endMs: 350.5, durationMs: 150 }],
    [{ startMs: -1, endMs: 149, durationMs: 150 }],
    [{ startMs: 200, endMs: 200, durationMs: 0 }],
    [{ startMs: 200, endMs: 400, durationMs: 200 }, { startMs: 350, endMs: 500, durationMs: 150 }],
    [{ startMs: 400, endMs: 550, durationMs: 150 }, { startMs: 200, endMs: 350, durationMs: 150 }],
    Array.from({ length: 17 }, (_, index) => ({ startMs: index * 200, endMs: index * 200 + 100, durationMs: 100 })),
    [{ startMs: 200, endMs: 350 }],
    [{ startMs: 200, endMs: 350, durationMs: 150, unexpected: true }],
  ];
  for (const [index, internalSilences] of cases.entries()) {
    assert.equal(await valid({ ...base, internalSilences }), false, `invalid interval case ${index}`);
  }
});

test("silence-boundary: retains measurement and ratio validation", async () => {
  const base = measurements();
  for (const delta of [
    { silenceRatio: -0.1 }, { silenceRatio: 1.1 }, { silenceRatio: 0.5 },
    { durationMs: 0 }, { sampleFrames: 0 }, { samplePeakDbfs: 2 },
    { truePeakDbtp: 13 }, { integratedLoudnessLufs: -121 },
    { loudnessRangeLu: 101 }, { totalSilenceMs: 10_001 },
    { fullScaleSampleCount: 0, clippedSampleCount: 1 },
  ]) {
    assert.equal(await valid({ ...base, ...delta }), false, JSON.stringify(delta));
  }
  assert.equal(await valid({ ...base, entirelySilent: true,
    leadingSilenceMs: 10_000, trailingSilenceMs: 10_000,
    totalSilenceMs: 10_000, silenceRatio: 1,
    samplePeakDbfs: null, truePeakDbtp: null,
    integratedLoudnessLufs: null, loudnessRangeLu: null }), true);
});
