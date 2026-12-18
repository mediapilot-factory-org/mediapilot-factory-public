import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";
import {
  scriptUnitTypes,
  type ScriptUnitType,
} from "../script/script.js";

export const narrativeTimingStatuses =
  Object.freeze(["CREATING", "READY", "INVALID"] as const);
export const narrativeTimingProvenances =
  Object.freeze(["PROVIDER_MARKS", "SEGMENT_ESTIMATE"] as const);

export type NarrativeTimingStatus =
  (typeof narrativeTimingStatuses)[number];
export type NarrativeTimingProvenance =
  (typeof narrativeTimingProvenances)[number];

export interface NarrativeTimingUnit {
  readonly scriptUnitId: string;
  readonly position: number;
  readonly unitType: ScriptUnitType;
  readonly markName: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly provenance: NarrativeTimingProvenance;
  readonly providerTimeMs: number | null;
}

export interface NarrativeTiming {
  readonly timingId: string;
  readonly workspaceId: string;
  readonly generationId: string;
  readonly artifactId: string;
  readonly scriptVersionId: string;
  readonly schemaVersion: string;
  readonly mapperVersion: string;
  readonly estimationAlgorithmVersion: string;
  readonly ssmlBuilderVersion: string;
  readonly provenance: NarrativeTimingProvenance;
  readonly audioDurationMs: number;
  readonly unitCount: number;
  readonly timingHash: string;
  readonly status: NarrativeTimingStatus;
  readonly units: readonly NarrativeTimingUnit[];
  readonly createdAt: Date;
  readonly readyAt: Date | null;
  readonly invalidAt: Date | null;
  readonly invalidCode: string | null;
}

type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

function canonicalize(value: CanonicalValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  return `{${Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => `${JSON.stringify(key)}:${canonicalize(child)}`)
    .join(",")}}`;
}

/** Authoritative content hash used by persisted NarrativeTiming evidence. */
export function computeNarrativeTimingContentHashV1(
  input: Pick<
    NarrativeTiming,
    | "schemaVersion"
    | "mapperVersion"
    | "estimationAlgorithmVersion"
    | "ssmlBuilderVersion"
    | "provenance"
    | "audioDurationMs"
    | "units"
  >,
): string {
  const payload: CanonicalValue = {
    schemaVersion: input.schemaVersion,
    mapperVersion: input.mapperVersion,
    estimationAlgorithmVersion: input.estimationAlgorithmVersion,
    ssmlBuilderVersion: input.ssmlBuilderVersion,
    provenance: input.provenance,
    audioDurationMs: input.audioDurationMs,
    units: input.units.map((unit) => ({
      scriptUnitId: unit.scriptUnitId,
      position: unit.position,
      unitType: unit.unitType,
      markName: unit.markName,
      startMs: unit.startMs,
      endMs: unit.endMs,
      durationMs: unit.durationMs,
      provenance: unit.provenance,
      providerTimeMs: unit.providerTimeMs,
    })),
  };
  return createHash("sha256").update(canonicalize(payload), "utf8").digest("hex");
}

function invalid(message: string): never {
  throw new DomainError("NARRATIVE_TIMING_INVALID", message);
}

function text(value: string, field: string): string {
  return value.trim() !== "" && value === value.trim()
    ? value
    : invalid(`${field} must be canonical non-blank text.`);
}

function positive(value: number, field: string): number {
  return Number.isSafeInteger(value) && value >= 1
    ? value
    : invalid(`${field} must be a positive safe integer.`);
}

function instant(value: Date, field: string): Date {
  return value instanceof Date && Number.isFinite(value.getTime())
    ? new Date(value.getTime())
    : invalid(`${field} must be a valid Date.`);
}

export function createNarrativeTiming(
  input: NarrativeTiming,
): NarrativeTiming {
  const duration = positive(input.audioDurationMs, "audioDurationMs");
  const units = input.units.map((unit, index) => {
    const position = positive(unit.position, "unit.position");
    const startMs = unit.startMs;
    const endMs = unit.endMs;

    if (
      position !== index + 1 ||
      !Number.isSafeInteger(startMs) ||
      startMs < 0 ||
      !Number.isSafeInteger(endMs) ||
      endMs <= startMs ||
      unit.durationMs !== endMs - startMs ||
      !scriptUnitTypes.includes(unit.unitType) ||
      !/^nt-v1-p[0-9]{6}-[0-9a-f]{16}$/u.test(unit.markName) ||
      unit.markName.length > 64 ||
      unit.provenance !== input.provenance ||
      (index === 0 ? startMs !== 0 : startMs !== input.units[index - 1]?.endMs)
    ) {
      return invalid("Narrative Timing units must be ordered, positive, and contiguous.");
    }

    if (
      (
        input.provenance === "PROVIDER_MARKS" &&
        (
          unit.providerTimeMs === null ||
          !Number.isSafeInteger(unit.providerTimeMs) ||
          unit.providerTimeMs < 0 ||
          unit.providerTimeMs >= duration
        )
      ) ||
      (
        input.provenance === "SEGMENT_ESTIMATE" &&
        unit.providerTimeMs !== null
      )
    ) {
      return invalid("Narrative Timing provider evidence is invalid.");
    }

    return Object.freeze({
      ...unit,
      scriptUnitId: text(unit.scriptUnitId, "unit.scriptUnitId"),
      markName: text(unit.markName, "unit.markName"),
    });
  });

  if (
    !narrativeTimingStatuses.includes(input.status) ||
    !narrativeTimingProvenances.includes(input.provenance) ||
    input.unitCount !== units.length ||
    units.length < 1 ||
    units.at(-1)?.endMs !== duration ||
    !/^[0-9a-f]{64}$/u.test(input.timingHash)
  ) {
    return invalid("Narrative Timing identity or coverage is invalid.");
  }
  if (
    new Set(units.map((unit) => unit.scriptUnitId)).size !== units.length ||
    new Set(units.map((unit) => unit.markName)).size !== units.length
  ) {
    return invalid("Narrative Timing unit identities must be bijective.");
  }

  const createdAt = instant(input.createdAt, "createdAt");
  const readyAt = input.readyAt === null ? null : instant(input.readyAt, "readyAt");
  const invalidAt = input.invalidAt === null ? null : instant(input.invalidAt, "invalidAt");
  const invalidCode =
    input.invalidCode === null
      ? null
      : text(input.invalidCode, "invalidCode");

  if (
    (invalidCode !== null &&
      !/^[A-Z][A-Z0-9_]{0,127}$/u.test(invalidCode)) ||
    (readyAt !== null && readyAt.getTime() < createdAt.getTime()) ||
    (invalidAt !== null && invalidAt.getTime() < createdAt.getTime()) ||
    (input.status === "CREATING" &&
      (readyAt !== null || invalidAt !== null || input.invalidCode !== null)) ||
    (input.status === "READY" &&
      (readyAt === null || invalidAt !== null || input.invalidCode !== null)) ||
    (input.status === "INVALID" &&
      (readyAt !== null || invalidAt === null || invalidCode === null))
  ) {
    return invalid("Narrative Timing state evidence is inconsistent.");
  }

  return Object.freeze({
    ...input,
    timingId: text(input.timingId, "timingId"),
    workspaceId: text(input.workspaceId, "workspaceId"),
    generationId: text(input.generationId, "generationId"),
    artifactId: text(input.artifactId, "artifactId"),
    scriptVersionId: text(input.scriptVersionId, "scriptVersionId"),
    schemaVersion: text(input.schemaVersion, "schemaVersion"),
    mapperVersion: text(input.mapperVersion, "mapperVersion"),
    estimationAlgorithmVersion: text(
      input.estimationAlgorithmVersion,
      "estimationAlgorithmVersion",
    ),
    ssmlBuilderVersion: text(input.ssmlBuilderVersion, "ssmlBuilderVersion"),
    audioDurationMs: duration,
    units: Object.freeze(units),
    createdAt,
    readyAt,
    invalidAt,
    invalidCode,
  });
}
