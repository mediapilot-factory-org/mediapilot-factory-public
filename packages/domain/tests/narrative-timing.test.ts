import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  createNarrativeTiming,
} from "../src/index.js";

const base = {
  timingId: "72000000-0000-4000-8000-000000000001",
  workspaceId: "72000000-0000-4000-8000-000000000002",
  generationId: "72000000-0000-4000-8000-000000000003",
  artifactId: "72000000-0000-4000-8000-000000000004",
  scriptVersionId: "72000000-0000-4000-8000-000000000005",
  schemaVersion: "narrative-timing-v1",
  mapperVersion: "narrative-timing-mapper-v1",
  estimationAlgorithmVersion: "estimate-v1",
  ssmlBuilderVersion: "audio-master-ssml-v2",
  provenance: "SEGMENT_ESTIMATE" as const,
  audioDurationMs: 10,
  unitCount: 2,
  timingHash: "a".repeat(64),
  status: "CREATING" as const,
  units: [
    {
      scriptUnitId: "72000000-0000-4000-8000-000000000011",
      position: 1,
      unitType: "HOOK" as const,
      markName: "nt-v1-p000001-aaaaaaaaaaaaaaaa",
      startMs: 0,
      endMs: 4,
      durationMs: 4,
      provenance: "SEGMENT_ESTIMATE" as const,
      providerTimeMs: null,
    },
    {
      scriptUnitId: "72000000-0000-4000-8000-000000000012",
      position: 2,
      unitType: "OUTRO" as const,
      markName: "nt-v1-p000002-bbbbbbbbbbbbbbbb",
      startMs: 4,
      endMs: 10,
      durationMs: 6,
      provenance: "SEGMENT_ESTIMATE" as const,
      providerTimeMs: null,
    },
  ],
  createdAt: new Date("2026-07-29T10:00:00.000Z"),
  readyAt: null,
  invalidAt: null,
  invalidCode: null,
};

test("creates a provider-neutral timing with exact contiguous coverage", () => {
  const timing = createNarrativeTiming(base);
  assert.equal(timing.units.at(-1)?.endMs, timing.audioDurationMs);
  assert.equal(JSON.stringify(timing).includes("Google"), false);
});

test("rejects gaps, non-positive units, and incomplete coverage", () => {
  for (const units of [
    [{ ...base.units[0]!, endMs: 0, durationMs: 0 }, base.units[1]!],
    [base.units[0]!, { ...base.units[1]!, startMs: 5, durationMs: 5 }],
    [base.units[0]!, { ...base.units[1]!, endMs: 9, durationMs: 5 }],
  ]) {
    assert.throws(
      () => createNarrativeTiming({ ...base, units }),
      (error: unknown) =>
        error instanceof DomainError &&
        error.code === "NARRATIVE_TIMING_INVALID",
    );
  }
});

test("requires bounded provider evidence and forbids it for estimates", () => {
  const providerBase = {
    ...base,
    provenance: "PROVIDER_MARKS" as const,
    units: base.units.map((unit, index) => ({
      ...unit,
      provenance: "PROVIDER_MARKS" as const,
      providerTimeMs: index * 4,
    })),
  };

  for (const providerTimeMs of [null, 10, 11]) {
    assert.throws(
      () =>
        createNarrativeTiming({
          ...providerBase,
          units: providerBase.units.map((unit, index) =>
            index === 1 ? { ...unit, providerTimeMs } : unit,
          ),
        }),
      (error: unknown) =>
        error instanceof DomainError &&
        error.code === "NARRATIVE_TIMING_INVALID",
    );
  }

  assert.throws(
    () =>
      createNarrativeTiming({
        ...base,
        units: base.units.map((unit, index) =>
          index === 0 ? { ...unit, providerTimeMs: 0 } : unit,
        ),
      }),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "NARRATIVE_TIMING_INVALID",
  );
});

test("rejects timestamps before creation and non-canonical invalid codes", () => {
  const before = new Date("2026-07-29T09:59:59.999Z");
  const readyAt = new Date("2026-07-29T10:00:01.000Z");

  for (const candidate of [
    {
      ...base,
      status: "READY" as const,
      readyAt: before,
    },
    {
      ...base,
      status: "INVALID" as const,
      invalidAt: before,
      invalidCode: "TIMING_INVALID",
    },
    {
      ...base,
      status: "INVALID" as const,
      invalidAt: readyAt,
      invalidCode: "   ",
    },
    {
      ...base,
      status: "INVALID" as const,
      invalidAt: readyAt,
      invalidCode: " TIMING_INVALID ",
    },
    {
      ...base,
      status: "INVALID" as const,
      invalidAt: readyAt,
      invalidCode: "timing_invalid",
    },
    {
      ...base,
      status: "INVALID" as const,
      invalidAt: readyAt,
      invalidCode: "TIMING INVALID",
    },
    {
      ...base,
      status: "INVALID" as const,
      invalidAt: readyAt,
      invalidCode: "TIMING-INVALID",
    },
    {
      ...base,
      status: "INVALID" as const,
      invalidAt: readyAt,
      invalidCode: `T${"I".repeat(128)}`,
    },
  ]) {
    assert.throws(
      () => createNarrativeTiming(candidate),
      (error: unknown) =>
        error instanceof DomainError &&
      error.code === "NARRATIVE_TIMING_INVALID",
    );
  }
});
