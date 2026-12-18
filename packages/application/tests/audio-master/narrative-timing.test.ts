import assert from "node:assert/strict";
import test from "node:test";

import {
  NarrativeTimingError,
  buildAudioMasterSsml,
  createApprovedScriptForAudio,
  officialFrenchMvpVoiceConfigV1,
  prepareNarrativeTiming,
} from "../../src/index.js";

const script = createApprovedScriptForAudio({
  id: "71000000-0000-4000-8000-000000000001",
  workspaceId: "71000000-0000-4000-8000-000000000002",
  outputHash: "a".repeat(64),
  language: "fr-FR",
  estimatedDurationMs: 555_000,
  scriptText: "API ici.\n\nUn fait vérifié.\n\nMerci.",
  units: [
    { id: "71000000-0000-4000-8000-000000000011", position: 1, unitType: "HOOK", text: "API ici." },
    { id: "71000000-0000-4000-8000-000000000012", position: 2, unitType: "FACT", text: "Un fait vérifié." },
    { id: "71000000-0000-4000-8000-000000000013", position: 3, unitType: "OUTRO", text: "Merci." },
  ],
});
const ssml = buildAudioMasterSsml({
  scriptVersion: script,
  voiceConfig: officialFrenchMvpVoiceConfigV1,
  maxInputCharacters: 5_000,
});
const base = {
  timingId: "71000000-0000-4000-8000-000000000021",
  workspaceId: script.workspaceId,
  generationId: "71000000-0000-4000-8000-000000000022",
  artifactId: "71000000-0000-4000-8000-000000000023",
  script,
  preparedSsml: ssml,
  audioDurationMs: 1_001,
  correlationId: "71000000-0000-4000-8000-000000000024",
  stepRunId: "71000000-0000-4000-8000-000000000025",
  attemptNumber: 1,
  createdAt: new Date("2026-07-29T10:00:00.000Z"),
};

test("maps a complete bijective provider mark set to exact WAV coverage", () => {
  const prepared = prepareNarrativeTiming({
    ...base,
    timepoints: ssml.units.map((unit, index) => ({
      markName: unit.markName,
      timeMs: [20, 301, 702][index]!,
    })),
  });
  assert.equal(prepared.timing.provenance, "PROVIDER_MARKS");
  assert.deepEqual(
    prepared.timing.units.map((unit) => [unit.startMs, unit.endMs]),
    [[0, 301], [301, 702], [702, 1_001]],
  );
  assert.deepEqual(
    prepared.timing.units.map((unit) => unit.providerTimeMs),
    [20, 301, 702],
  );
});

test("falls back deterministically for absent, partial, duplicate, disordered, unknown, or unbounded marks", () => {
  const invalidSets = [
    [],
    [{ markName: ssml.units[0]!.markName, timeMs: 0 }],
    ssml.units.map((unit) => ({ markName: unit.markName, timeMs: 10 })),
    [
      { markName: ssml.units[1]!.markName, timeMs: 0 },
      { markName: ssml.units[0]!.markName, timeMs: 100 },
      { markName: ssml.units[2]!.markName, timeMs: 200 },
    ],
    [
      { markName: ssml.units[0]!.markName, timeMs: 0 },
      { markName: "nt-v1-p999999-aaaaaaaaaaaaaaaa", timeMs: 100 },
      { markName: ssml.units[2]!.markName, timeMs: 200 },
    ],
    ssml.units.map((unit, index) => ({
      markName: unit.markName,
      timeMs: [0, 100, 1_001][index]!,
    })),
  ];
  const timings = invalidSets.map((timepoints) =>
    prepareNarrativeTiming({ ...base, timepoints }),
  );

  for (const prepared of timings) {
    assert.equal(prepared.timing.provenance, "SEGMENT_ESTIMATE");
    assert.equal(prepared.timing.units[0]?.startMs, 0);
    assert.equal(prepared.timing.units.at(-1)?.endMs, 1_001);
    assert.equal(
      prepared.timing.units.every(
        (unit, index) =>
          unit.durationMs > 0 &&
          (index === 0 ||
            unit.startMs === prepared.timing.units[index - 1]?.endMs),
      ),
      true,
    );
  }
  assert.equal(
    new Set(timings.map((value) => value.timing.timingHash)).size,
    1,
  );
});

test("distributes remaining milliseconds and rejects audio shorter than unit count", () => {
  const exact = prepareNarrativeTiming({
    ...base,
    audioDurationMs: 4,
    timepoints: [],
  });
  assert.equal(
    exact.timing.units.reduce((sum, unit) => sum + unit.durationMs, 0),
    4,
  );
  assert.throws(
    () =>
      prepareNarrativeTiming({
        ...base,
        audioDurationMs: 2,
        timepoints: [],
      }),
    (error: unknown) =>
      error instanceof NarrativeTimingError &&
      error.code === "NARRATIVE_TIMING_AUDIO_TOO_SHORT",
  );
});

test("rejects every ScriptVersion and prepared SSML identity divergence before mapping", () => {
  const divergentInputs = [
    {
      script: { ...script, id: "71000000-0000-4000-8000-000000000099" },
    },
    {
      script: { ...script, outputHash: "b".repeat(64) },
    },
    {
      preparedSsml: {
        ...ssml,
        units: ssml.units.map((unit, index) =>
          index === 1
            ? { ...unit, scriptUnitId: "71000000-0000-4000-8000-000000000099" }
            : unit,
        ),
      },
    },
    {
      preparedSsml: {
        ...ssml,
        units: ssml.units.map((unit, index) =>
          index === 1 ? { ...unit, position: 9 } : unit,
        ),
      },
    },
    {
      preparedSsml: {
        ...ssml,
        unitCount: 2,
      },
    },
    {
      preparedSsml: {
        ...ssml,
        units: ssml.units.slice(0, 2),
      },
    },
    {
      preparedSsml: {
        ...ssml,
        units: ssml.units.map((unit, index) =>
          index === 1 ? { ...unit, markName: "nt-v1-p000002-aaaaaaaaaaaaaaaa" } : unit,
        ),
      },
    },
  ];

  for (const divergence of divergentInputs) {
    assert.throws(
      () =>
        prepareNarrativeTiming({
          ...base,
          ...divergence,
          timepoints: [],
        }),
      (error: unknown) =>
        error instanceof NarrativeTimingError &&
        error.code === "NARRATIVE_TIMING_INVALID",
    );
  }

  assert.equal(
    prepareNarrativeTiming({ ...base, timepoints: [] }).timing.unitCount,
    script.units.length,
  );
});
