import { DomainError } from "../errors.js";
import type {
  RenderPlanAudioMasterRefV1,
  RenderPlanNarrativeTimingRefV1,
  RenderPlanNarrativeUnitRefV1,
} from "../render-plan/render-plan.js";

const MINIMUM_SCENE_DURATION_MS = 4_000;
const MAXIMUM_SCENE_DURATION_MS = 7_000;
const MAX_SCENES = 1_000;
const MAX_NARRATIVE_UNITS = 10_000;

export const sceneDurationExceptionCodes = Object.freeze([
  "NARRATIVE_BOUNDARY_BELOW_TARGET",
  "NARRATIVE_BOUNDARY_ABOVE_TARGET",
] as const);

export type SceneDurationExceptionCode =
  (typeof sceneDurationExceptionCodes)[number];

export interface ScenePlanSceneV1 {
  readonly sceneId: string;
  readonly position: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly narrativeUnitIds: readonly string[];
  readonly durationException: SceneDurationExceptionCode | null;
}

export interface ScenePlanV1 {
  readonly schemaVersion: "scene-plan.v1";
  readonly plannerVersion: "scene-planner.v1";
  readonly audioMaster: RenderPlanAudioMasterRefV1;
  readonly narrativeTiming: RenderPlanNarrativeTimingRefV1;
  readonly scenes: readonly ScenePlanSceneV1[];
}

export interface PlanScenesV1Input {
  readonly audioMaster: RenderPlanAudioMasterRefV1;
  readonly narrativeTiming: RenderPlanNarrativeTimingRefV1;
}

type JsonRecord = Record<string, unknown>;

function invalid(message: string): never {
  throw new DomainError("SCENE_PLAN_INVALID", message);
}

function object(value: unknown, field: string): JsonRecord {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    return invalid(`${field} must be a plain object.`);
  }
  return value as JsonRecord;
}

function exactKeys(
  value: JsonRecord,
  expected: readonly string[],
  field: string,
): void {
  const actual = Reflect.ownKeys(value);
  if (
    actual.some((key) => typeof key !== "string") ||
    actual.length !== expected.length ||
    actual.some((key) => {
      if (typeof key !== "string" || !expected.includes(key)) {
        return true;
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor?.enumerable !== true || !("value" in descriptor);
    })
  ) {
    invalid(`${field} properties are invalid.`);
  }
}

function text(value: unknown, field: string, maximum = 256): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > maximum
  ) {
    return invalid(`${field} must be canonical bounded text.`);
  }
  return value;
}

function sha256(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/u.test(value)) {
    return invalid(`${field} must be a lowercase SHA-256.`);
  }
  return value;
}

function positive(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    return invalid(`${field} must be a positive safe integer.`);
  }
  return value as number;
}

function nonNegative(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    return invalid(`${field} must be a non-negative safe integer.`);
  }
  return value as number;
}

function freeze<T>(value: T): T {
  return Object.freeze(value);
}

function normalizedAudioMaster(
  value: unknown,
): RenderPlanAudioMasterRefV1 {
  const input = object(value, "ScenePlan audioMaster");
  exactKeys(
    input,
    ["generationId", "artifactId", "artifactSha256", "durationMs"],
    "ScenePlan audioMaster",
  );
  return freeze({
    generationId: text(input.generationId, "ScenePlan audioMaster generationId"),
    artifactId: text(input.artifactId, "ScenePlan audioMaster artifactId"),
    artifactSha256: sha256(
      input.artifactSha256,
      "ScenePlan audioMaster artifactSha256",
    ),
    durationMs: positive(input.durationMs, "ScenePlan audioMaster durationMs"),
  });
}

function normalizedTiming(
  value: unknown,
  audioMaster: RenderPlanAudioMasterRefV1,
): RenderPlanNarrativeTimingRefV1 {
  const input = object(value, "ScenePlan narrativeTiming");
  exactKeys(
    input,
    [
      "timingId",
      "timingHash",
      "scriptVersionId",
      "generationId",
      "artifactId",
      "durationMs",
      "units",
    ],
    "ScenePlan narrativeTiming",
  );
  const rawUnits = input.units;
  if (!Array.isArray(rawUnits) || rawUnits.length < 1 || rawUnits.length > MAX_NARRATIVE_UNITS) {
    return invalid("ScenePlan narrativeTiming units must be a bounded non-empty array.");
  }

  const units = rawUnits.map((candidate, index) => {
    const unit = object(candidate, `ScenePlan narrativeTiming units[${index}]`);
    exactKeys(
      unit,
      ["scriptUnitId", "position", "startMs", "endMs"],
      `ScenePlan narrativeTiming units[${index}]`,
    );
    const position = positive(
      unit.position,
      `ScenePlan narrativeTiming units[${index}] position`,
    );
    const startMs = nonNegative(
      unit.startMs,
      `ScenePlan narrativeTiming units[${index}] startMs`,
    );
    const endMs = positive(
      unit.endMs,
      `ScenePlan narrativeTiming units[${index}] endMs`,
    );
    if (
      position !== index + 1 ||
        endMs <= startMs ||
      (index === 0
        ? startMs !== 0
        : startMs !== (rawUnits[index - 1] as JsonRecord).endMs)
    ) {
      return invalid("ScenePlan narrativeTiming units must be ordered and contiguous.");
    }
    return freeze({
      scriptUnitId: text(
        unit.scriptUnitId,
        `ScenePlan narrativeTiming units[${index}] scriptUnitId`,
      ),
      position,
      startMs,
      endMs,
    });
  });

  const durationMs = positive(input.durationMs, "ScenePlan narrativeTiming durationMs");
  if (
    input.generationId !== audioMaster.generationId ||
    input.artifactId !== audioMaster.artifactId ||
    durationMs !== audioMaster.durationMs ||
    units.at(-1)?.endMs !== durationMs ||
    new Set(units.map((unit) => unit.scriptUnitId)).size !== units.length
  ) {
    return invalid("ScenePlan narrativeTiming does not match its Audio Master.");
  }

  return freeze({
    timingId: text(input.timingId, "ScenePlan narrativeTiming timingId"),
    timingHash: sha256(input.timingHash, "ScenePlan narrativeTiming timingHash"),
    scriptVersionId: text(
      input.scriptVersionId,
      "ScenePlan narrativeTiming scriptVersionId",
    ),
    generationId: audioMaster.generationId,
    artifactId: audioMaster.artifactId,
    durationMs,
    units: freeze(units),
  });
}

function createScene(
  position: number,
  units: readonly RenderPlanNarrativeUnitRefV1[],
): ScenePlanSceneV1 {
  const startMs = units[0]!.startMs;
  const endMs = units.at(-1)!.endMs;
  const durationMs = endMs - startMs;
  const durationException = durationMs < MINIMUM_SCENE_DURATION_MS
    ? "NARRATIVE_BOUNDARY_BELOW_TARGET"
    : durationMs > MAXIMUM_SCENE_DURATION_MS
      ? "NARRATIVE_BOUNDARY_ABOVE_TARGET"
      : null;
  return freeze({
    sceneId: `scene-v1-${String(position).padStart(6, "0")}`,
    position,
    startMs,
    endMs,
    durationMs,
    narrativeUnitIds: freeze(units.map((unit) => unit.scriptUnitId)),
    durationException,
  });
}

export function planScenesV1(input: PlanScenesV1Input): ScenePlanV1 {
  const raw = object(input, "ScenePlan");
  exactKeys(raw, ["audioMaster", "narrativeTiming"], "ScenePlan");
  const audioMaster = normalizedAudioMaster(raw.audioMaster);
  const narrativeTiming = normalizedTiming(raw.narrativeTiming, audioMaster);
  if (audioMaster.durationMs < MINIMUM_SCENE_DURATION_MS) {
    return invalid("ScenePlan Audio Master is too short for the minimum scene duration.");
  }

  const scenes: ScenePlanSceneV1[] = [];
  let pending: RenderPlanNarrativeUnitRefV1[] = [];
  for (const unit of narrativeTiming.units) {
    pending.push(unit);
    const durationMs = unit.endMs - pending[0]!.startMs;
    if (durationMs >= MINIMUM_SCENE_DURATION_MS) {
      scenes.push(createScene(scenes.length + 1, pending));
      pending = [];
    }
  }
  if (pending.length > 0) {
    scenes.push(createScene(scenes.length + 1, pending));
  }
  if (scenes.length > MAX_SCENES || scenes.at(-1)?.endMs !== audioMaster.durationMs) {
    return invalid("ScenePlan scenes cannot completely cover the Audio Master.");
  }

  return freeze({
    schemaVersion: "scene-plan.v1",
    plannerVersion: "scene-planner.v1",
    audioMaster,
    narrativeTiming,
    scenes: freeze(scenes),
  });
}
