import { createHash } from "node:crypto";

import { officialNarrationAudioQualityPolicyV1 } from "../audio-quality/audio-quality.js";
import { DomainError } from "../errors.js";

export interface AudioMixPolicyV1 {
  readonly schemaVersion: "audio-mix-policy.v1";
  readonly policyVersion: "mediapilot.audio-mix.v2";
  readonly status: "PUBLISHED";
  readonly modes: Readonly<{
    readonly musicPresence: "OPTIONAL_EXPLICIT_EVIDENCE";
    readonly narrationOnly: "NORMALIZE_AND_REMEASURE";
    readonly narrationWithMusic: "DUCK_MIX_NORMALIZE_AND_REMEASURE";
  }>;
  readonly acceptedInputs: Readonly<{
    readonly narrationMimeTypes: readonly ["audio/wav"];
    readonly narrationEncoding: "WAV_PCM_S16LE";
    readonly musicMimeTypes: readonly ["audio/wav"];
  }>;
  readonly output: Readonly<{
    readonly encoding: "WAV_PCM_S16LE";
    readonly sampleRateHertz: 24_000;
    readonly channels: 1;
    readonly bitsPerSample: 16;
    readonly channelLayout: "mono";
    readonly qualityPolicyId: string;
    readonly qualityPolicyVersion: string;
    readonly qualityPolicyContentHash: string;
  }>;
  readonly music: Readonly<{
    readonly gainDb: -20;
    readonly fadeScope: "MUSIC_STEM";
    readonly fadeInMs: 250;
    readonly fadeOutMs: 500;
    readonly durationStrategy: "LOOP_THEN_TRIM_EXACT";
    readonly shorterThanTarget: "LOOP_FROM_START";
    readonly equalToTarget: "TRIM_EXACT";
    readonly longerThanTarget: "TRIM_END";
    readonly padding: "FORBIDDEN";
  }>;
  readonly ducking: Readonly<{
    readonly algorithm: "FFMPEG_SIDECHAINCOMPRESS";
    readonly sidechain: "NARRATION";
    readonly target: "MUSIC_STEM";
    readonly threshold: 0.02;
    readonly ratio: 8;
    readonly attackMs: 20;
    readonly releaseMs: 250;
    readonly detectorWindowMs: 20;
    readonly narrationActiveThresholdDbfs: -35;
    readonly stableWindowMs: 100;
    readonly minimumAttenuationDb: 6;
    readonly maximumObservedAttackMs: 100;
    readonly maximumObservedReleaseMs: 500;
    readonly returnToleranceDb: 2;
    readonly compressorTailStrategy: "ZERO_EXTEND_FILTER_LATENCY_THEN_TRIM_EXACT";
  }>;
  readonly normalization: Readonly<{
    readonly strategy: "TWO_PASS_EBU_R128_AFTER_MIX";
    readonly analysis: "FFMPEG_AUDIO_QUALITY_PROCESSOR";
    readonly finalConversion: "PCM_S16LE_MONO_24000HZ";
  }>;
  readonly duration: Readonly<{
    readonly source: "VERIFIED_RENDER_PLAN_VIDEO_MASTER";
    readonly musicAlignment: "START_AT_ZERO";
    readonly toleranceMs: 1;
  }>;
  readonly silence: Readonly<{
    readonly entirelySilent: "FORBIDDEN";
    readonly maximumLeadingMs: number;
    readonly maximumTrailingMs: number;
    readonly maximumInternalMs: number;
  }>;
  readonly qualityAcceptance: Readonly<{
    readonly decisions: readonly ["PASS", "WARNING"];
    readonly maximumClippedSampleCount: 0;
    readonly minimumLoudnessRangeLu: 0;
    readonly maximumLoudnessRangeLu: 14;
    readonly normalizationIntegratedToleranceLu: 1;
    readonly normalizationTruePeakToleranceDb: 1;
    readonly normalizationLoudnessRangeToleranceLu: 1;
  }>;
  readonly rights: Readonly<{
    readonly usePurpose: "PUBLICATION";
    readonly platform: "YOUTUBE";
    readonly territory: "WORLDWIDE";
    readonly transformations: readonly ["AUDIO_MIX", "DUCKING", "GAIN", "LOOP", "NORMALIZE", "TRIM"];
    readonly attributionApplied: false;
  }>;
  readonly bounds: Readonly<{
    readonly maximumInputBytes: 134_217_728;
    readonly maximumOutputBytes: 134_217_728;
    readonly maximumManifestBytes: 4_194_304;
    readonly processTimeoutMs: 120_000;
    readonly maximumCapturedOutputBytes: 65_536;
    readonly globalConcurrency: 1;
  }>;
  readonly contentHash: string;
}

type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };

function invalid(message: string): never {
  throw new DomainError("AUDIO_MIX_POLICY_INVALID", message);
}

function canonical(value: Canonical): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : invalid("Audio mix policy numbers must be finite.");
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function safeJson(value: unknown, field: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) invalid(`${field} contains a non-finite number.`);
    return;
  }
  if (typeof value !== "object") invalid(`${field} must be JSON data.`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) invalid(`${field} has a foreign prototype.`);
  const keys = Reflect.ownKeys(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (keys.some((key) => typeof key !== "string")) invalid(`${field} contains symbol properties.`);
  const dataKeys = Array.isArray(value) ? (keys as string[]).filter((key) => key !== "length") : keys as string[];
  for (const key of dataKeys) {
    const descriptor = descriptors[key];
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) invalid(`${field}.${key} must be an enumerable data property.`);
    safeJson(descriptor.value, `${field}.${key}`);
  }
  if (Array.isArray(value) && (keys.length !== value.length + 1 || keys.some((key, index) => index < value.length ? key !== String(index) : key !== "length"))) invalid(`${field} arrays must be dense.`);
}

const quality = officialNarrationAudioQualityPolicyV1;
const payload = freeze({
  schemaVersion: "audio-mix-policy.v1" as const,
  policyVersion: "mediapilot.audio-mix.v2" as const,
  status: "PUBLISHED" as const,
  modes: {
    musicPresence: "OPTIONAL_EXPLICIT_EVIDENCE" as const,
    narrationOnly: "NORMALIZE_AND_REMEASURE" as const,
    narrationWithMusic: "DUCK_MIX_NORMALIZE_AND_REMEASURE" as const,
  },
  acceptedInputs: {
    narrationMimeTypes: ["audio/wav"] as const,
    narrationEncoding: "WAV_PCM_S16LE" as const,
    musicMimeTypes: ["audio/wav"] as const,
  },
  output: {
    encoding: quality.expectedFormat.encoding,
    sampleRateHertz: quality.expectedFormat.sampleRateHertz,
    channels: quality.expectedFormat.channels,
    bitsPerSample: quality.expectedFormat.bitsPerSample,
    channelLayout: "mono" as const,
    qualityPolicyId: quality.policyId,
    qualityPolicyVersion: quality.policyVersion,
    qualityPolicyContentHash: quality.contentHash,
  },
  music: {
    gainDb: -20 as const,
    fadeScope: "MUSIC_STEM" as const,
    fadeInMs: 250 as const,
    fadeOutMs: 500 as const,
    durationStrategy: "LOOP_THEN_TRIM_EXACT" as const,
    shorterThanTarget: "LOOP_FROM_START" as const,
    equalToTarget: "TRIM_EXACT" as const,
    longerThanTarget: "TRIM_END" as const,
    padding: "FORBIDDEN" as const,
  },
  ducking: {
    algorithm: "FFMPEG_SIDECHAINCOMPRESS" as const,
    sidechain: "NARRATION" as const,
    target: "MUSIC_STEM" as const,
    threshold: 0.02 as const,
    ratio: 8 as const,
    attackMs: 20 as const,
    releaseMs: 250 as const,
    detectorWindowMs: 20 as const,
    narrationActiveThresholdDbfs: -35 as const,
    stableWindowMs: 100 as const,
    minimumAttenuationDb: 6 as const,
    maximumObservedAttackMs: 100 as const,
    maximumObservedReleaseMs: 500 as const,
    returnToleranceDb: 2 as const,
    compressorTailStrategy: "ZERO_EXTEND_FILTER_LATENCY_THEN_TRIM_EXACT" as const,
  },
  normalization: {
    strategy: "TWO_PASS_EBU_R128_AFTER_MIX" as const,
    analysis: "FFMPEG_AUDIO_QUALITY_PROCESSOR" as const,
    finalConversion: "PCM_S16LE_MONO_24000HZ" as const,
  },
  duration: {
    source: "VERIFIED_RENDER_PLAN_VIDEO_MASTER" as const,
    musicAlignment: "START_AT_ZERO" as const,
    toleranceMs: 1 as const,
  },
  silence: {
    entirelySilent: "FORBIDDEN" as const,
    maximumLeadingMs: quality.silence.leadingWarningAboveMs,
    maximumTrailingMs: quality.silence.trailingWarningAboveMs,
    maximumInternalMs: quality.silence.internalWarningAboveMs,
  },
  qualityAcceptance: {
    decisions: ["PASS", "WARNING"] as const,
    maximumClippedSampleCount: 0 as const,
    minimumLoudnessRangeLu: 0 as const,
    maximumLoudnessRangeLu: 14 as const,
    normalizationIntegratedToleranceLu: 1 as const,
    normalizationTruePeakToleranceDb: 1 as const,
    normalizationLoudnessRangeToleranceLu: 1 as const,
  },
  rights: {
    usePurpose: "PUBLICATION" as const,
    platform: "YOUTUBE" as const,
    territory: "WORLDWIDE" as const,
    transformations: ["AUDIO_MIX", "DUCKING", "GAIN", "LOOP", "NORMALIZE", "TRIM"] as const,
    attributionApplied: false as const,
  },
  bounds: {
    maximumInputBytes: 134_217_728 as const,
    maximumOutputBytes: 134_217_728 as const,
    maximumManifestBytes: 4_194_304 as const,
    processTimeoutMs: 120_000 as const,
    maximumCapturedOutputBytes: 65_536 as const,
    globalConcurrency: 1 as const,
  },
});

export const officialAudioMixPolicyV1: AudioMixPolicyV1 = freeze({
  ...payload,
  contentHash: createHash("sha256").update(canonical(payload as unknown as Canonical), "utf8").digest("hex"),
});

export function rehydrateAudioMixPolicyV1(value: unknown): AudioMixPolicyV1 {
  safeJson(value, "AudioMixPolicyV1");
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid("AudioMixPolicyV1 must be an object.");
  if (canonical(value as Canonical) !== canonical(officialAudioMixPolicyV1 as unknown as Canonical)) invalid("AudioMixPolicyV1 is not the published canonical policy.");
  return officialAudioMixPolicyV1;
}
