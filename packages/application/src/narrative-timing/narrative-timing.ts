import { createHash } from "node:crypto";

import {
  computeNarrativeTimingContentHashV1,
  createNarrativeTiming,
  type NarrativeTiming,
  type NarrativeTimingProvenance,
  type NarrativeTimingUnit,
} from "@mediapilot/domain";

import type {
  ApprovedScriptForAudio,
} from "../audio-master/approved-script-for-audio.reader.js";
import type {
  PreparedAudioMasterSsml,
} from "../audio-master/audio-master-ssml.js";
import {
  createNarrativeTimingMarkName,
} from "../audio-master/audio-master-ssml.js";
import type { VoiceTimepoint } from "../voice/voice-provider.js";
import { canonicalizeJsonValue } from "../prompt/prompt-content-hash.js";

export const narrativeTimingSchemaVersion = "narrative-timing-v1";
export const narrativeTimingMapperVersion = "narrative-timing-mapper-v1";
export const narrativeTimingEstimationAlgorithmVersion =
  "segment-estimate-codepoints-pauses-largest-remainder-v1";
export const narrativeTimingManifestSchemaVersion =
  "narrative-timing-manifest-v1";

export class NarrativeTimingError extends Error {
  public constructor(
    public readonly code:
      | "NARRATIVE_TIMING_AUDIO_TOO_SHORT"
      | "NARRATIVE_TIMING_INVALID",
    message: string,
  ) {
    super(message);
    this.name = "NarrativeTimingError";
  }
}

export interface NarrativeTimingManifestV1 {
  readonly schemaVersion: typeof narrativeTimingManifestSchemaVersion;
  readonly timingId: string;
  readonly workspaceId: string;
  readonly generationId: string;
  readonly artifactId: string;
  readonly scriptVersionId: string;
  readonly timingSchemaVersion: typeof narrativeTimingSchemaVersion;
  readonly mapperVersion: typeof narrativeTimingMapperVersion;
  readonly estimationAlgorithmVersion:
    typeof narrativeTimingEstimationAlgorithmVersion;
  readonly ssmlBuilderVersion: string;
  readonly provenance: NarrativeTimingProvenance;
  readonly audioDurationMs: number;
  readonly unitCount: number;
  readonly timingHash: string;
  readonly units: readonly NarrativeTimingUnit[];
  readonly correlationId: string;
  readonly stepRunId: string;
  readonly attemptNumber: number;
  readonly createdAt: string;
}

export interface PreparedNarrativeTiming {
  readonly timing: NarrativeTiming;
  readonly manifest: NarrativeTimingManifestV1;
  readonly manifestSha256: string;
}

interface PrepareInput {
  readonly timingId: string;
  readonly workspaceId: string;
  readonly generationId: string;
  readonly artifactId: string;
  readonly script: ApprovedScriptForAudio;
  readonly preparedSsml: PreparedAudioMasterSsml;
  readonly timepoints: readonly VoiceTimepoint[];
  readonly audioDurationMs: number;
  readonly correlationId: string;
  readonly stepRunId: string;
  readonly attemptNumber: number;
  readonly createdAt: Date;
}

function hash(value: unknown): string {
  return createHash("sha256")
    .update(canonicalizeJsonValue(value), "utf8")
    .digest("hex");
}

export function computeNarrativeTimingHash(
  input: Readonly<{
    schemaVersion: string;
    mapperVersion: string;
    estimationAlgorithmVersion: string;
    ssmlBuilderVersion: string;
    provenance: NarrativeTimingProvenance;
    audioDurationMs: number;
    units: readonly NarrativeTimingUnit[];
  }>,
): string {
  return computeNarrativeTimingContentHashV1(input);
}

export function computeNarrativeTimingManifestSha256(
  manifest: NarrativeTimingManifestV1,
): string {
  return hash(manifest);
}

function assertScriptMatchesPreparedSsml(
  script: ApprovedScriptForAudio,
  prepared: PreparedAudioMasterSsml,
): void {
  if (
    prepared.scriptVersionId !== script.id ||
    prepared.scriptOutputHash !== script.outputHash ||
    prepared.unitCount !== script.units.length ||
    prepared.units.length !== script.units.length
  ) {
    throw new NarrativeTimingError(
      "NARRATIVE_TIMING_INVALID",
      "Prepared SSML does not match the approved ScriptVersion.",
    );
  }

  for (let index = 0; index < script.units.length; index += 1) {
    const scriptUnit = script.units[index];
    const preparedUnit = prepared.units[index];
    if (
      scriptUnit === undefined ||
      preparedUnit === undefined ||
      preparedUnit.scriptUnitId !== scriptUnit.id ||
      preparedUnit.position !== scriptUnit.position ||
      preparedUnit.markName !== createNarrativeTimingMarkName({
        scriptVersionId: script.id,
        scriptUnitId: scriptUnit.id,
        position: scriptUnit.position,
      })
    ) {
      throw new NarrativeTimingError(
        "NARRATIVE_TIMING_INVALID",
        "Prepared SSML unit evidence diverges from the approved ScriptVersion.",
      );
    }
  }
}

function providerStarts(
  marks: readonly string[],
  timepoints: readonly VoiceTimepoint[],
  durationMs: number,
): readonly number[] | null {
  if (timepoints.length !== marks.length) return null;
  const seen = new Set<string>();
  let prior = -1;

  for (let index = 0; index < timepoints.length; index += 1) {
    const point = timepoints[index];
    if (
      point === undefined ||
      point.markName !== marks[index] ||
      seen.has(point.markName) ||
      !Number.isSafeInteger(point.timeMs) ||
      point.timeMs < 0 ||
      point.timeMs >= durationMs ||
      point.timeMs <= prior
    ) {
      return null;
    }
    seen.add(point.markName);
    prior = point.timeMs;
  }

  return Object.freeze([
    0,
    ...timepoints.slice(1).map((point) => point.timeMs),
  ]);
}

function estimatedDurations(
  prepared: PreparedAudioMasterSsml,
  durationMs: number,
): readonly number[] {
  if (durationMs < prepared.units.length) {
    throw new NarrativeTimingError(
      "NARRATIVE_TIMING_AUDIO_TOO_SHORT",
      "Audio duration cannot allocate one millisecond per ScriptUnit.",
    );
  }

  const remaining = durationMs - prepared.units.length;
  const weights = prepared.units.map(
    (unit) => Math.max(1, unit.spokenCodePoints * 1_000 + unit.pauseAfterMs),
  );
  const total = weights.reduce((sum, value) => sum + value, 0);
  const shares = weights.map((weight, position) => {
    const numerator = remaining * weight;
    return {
      position,
      floor: Math.floor(numerator / total),
      remainder: numerator % total,
    };
  });
  let undistributed =
    remaining - shares.reduce((sum, share) => sum + share.floor, 0);

  for (
    const share of [...shares].sort(
      (left, right) =>
        right.remainder - left.remainder ||
        left.position - right.position,
    )
  ) {
    if (undistributed === 0) break;
    share.floor += 1;
    undistributed -= 1;
  }

  return Object.freeze(shares.map((share) => share.floor + 1));
}

export function prepareNarrativeTiming(
  input: PrepareInput,
): PreparedNarrativeTiming {
  assertScriptMatchesPreparedSsml(
    input.script,
    input.preparedSsml,
  );
  const marks = input.preparedSsml.units.map((unit) => unit.markName);
  const starts = providerStarts(
    marks,
    input.timepoints,
    input.audioDurationMs,
  );
  const provenance: NarrativeTimingProvenance =
    starts === null ? "SEGMENT_ESTIMATE" : "PROVIDER_MARKS";
  const durations =
    starts === null
      ? estimatedDurations(input.preparedSsml, input.audioDurationMs)
      : starts.map((start, index) =>
          (starts[index + 1] ?? input.audioDurationMs) - start,
        );
  let cursor = 0;
  const units = input.script.units.map((scriptUnit, index) => {
    const startMs = starts?.[index] ?? cursor;
    const durationMs = durations[index] ?? 0;
    const endMs = startMs + durationMs;
    cursor = endMs;
    return Object.freeze({
      scriptUnitId: scriptUnit.id,
      position: scriptUnit.position,
      unitType: scriptUnit.unitType,
      markName: marks[index] ?? "",
      startMs,
      endMs,
      durationMs,
      provenance,
      providerTimeMs:
        provenance === "PROVIDER_MARKS"
          ? input.timepoints[index]?.timeMs ?? null
          : null,
    });
  });
  const timingHash = computeNarrativeTimingHash({
    schemaVersion: narrativeTimingSchemaVersion,
    mapperVersion: narrativeTimingMapperVersion,
    estimationAlgorithmVersion:
      narrativeTimingEstimationAlgorithmVersion,
    ssmlBuilderVersion: input.preparedSsml.builderVersion,
    provenance,
    audioDurationMs: input.audioDurationMs,
    units,
  });
  const timing = createNarrativeTiming({
    timingId: input.timingId,
    workspaceId: input.workspaceId,
    generationId: input.generationId,
    artifactId: input.artifactId,
    scriptVersionId: input.script.id,
    schemaVersion: narrativeTimingSchemaVersion,
    mapperVersion: narrativeTimingMapperVersion,
    estimationAlgorithmVersion:
      narrativeTimingEstimationAlgorithmVersion,
    ssmlBuilderVersion: input.preparedSsml.builderVersion,
    provenance,
    audioDurationMs: input.audioDurationMs,
    unitCount: units.length,
    timingHash,
    status: "CREATING",
    units,
    createdAt: input.createdAt,
    readyAt: null,
    invalidAt: null,
    invalidCode: null,
  });
  const manifest: NarrativeTimingManifestV1 = Object.freeze({
    schemaVersion: narrativeTimingManifestSchemaVersion,
    timingId: timing.timingId,
    workspaceId: timing.workspaceId,
    generationId: timing.generationId,
    artifactId: timing.artifactId,
    scriptVersionId: timing.scriptVersionId,
    timingSchemaVersion: narrativeTimingSchemaVersion,
    mapperVersion: narrativeTimingMapperVersion,
    estimationAlgorithmVersion:
      narrativeTimingEstimationAlgorithmVersion,
    ssmlBuilderVersion: timing.ssmlBuilderVersion,
    provenance,
    audioDurationMs: timing.audioDurationMs,
    unitCount: timing.unitCount,
    timingHash,
    units,
    correlationId: input.correlationId,
    stepRunId: input.stepRunId,
    attemptNumber: input.attemptNumber,
    createdAt: input.createdAt.toISOString(),
  });

  return Object.freeze({
    timing,
    manifest,
    manifestSha256:
      computeNarrativeTimingManifestSha256(manifest),
  });
}
