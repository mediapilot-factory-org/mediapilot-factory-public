import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";

export const audioQualityDecisions = Object.freeze([
  "PASS",
  "WARNING",
  "FAIL",
] as const);
export const audioQualityAssessmentStatuses = Object.freeze([
  "CREATING",
  "READY",
  "INVALID",
] as const);
export const audioQualityRuleImpacts = Object.freeze([
  "EVIDENCE",
  "REVIEW",
  "BLOCKING",
] as const);

export type AudioQualityDecision =
  (typeof audioQualityDecisions)[number];
export type AudioQualityAssessmentStatus =
  (typeof audioQualityAssessmentStatuses)[number];
export type AudioQualityRuleImpact =
  (typeof audioQualityRuleImpacts)[number];
export type AudioQualityMeasurementPhase = "INPUT" | "OUTPUT";

export interface AudioQualitySilenceInterval {
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
}

export interface AudioQualityMeasurements {
  readonly durationMs: number;
  readonly sampleFrames: number;
  readonly samplePeakDbfs: number | null;
  readonly truePeakDbtp: number | null;
  readonly integratedLoudnessLufs: number | null;
  readonly loudnessRangeLu: number | null;
  readonly silenceThresholdDbfs: number;
  readonly silenceWindowMs: number;
  readonly leadingSilenceMs: number;
  readonly trailingSilenceMs: number;
  readonly internalSilences:
    readonly AudioQualitySilenceInterval[];
  readonly totalSilenceMs: number;
  readonly silenceRatio: number;
  readonly fullScaleSampleCount: number;
  readonly clippedSampleCount: number;
  readonly entirelySilent: boolean;
}

export interface AudioQualityPolicyV1 {
  readonly schemaVersion: "audio-quality-policy.v1";
  readonly policyId: string;
  readonly policyVersion: string;
  readonly status: "PUBLISHED";
  readonly expectedFormat: Readonly<{
    encoding: "WAV_PCM_S16LE";
    sampleRateHertz: 24_000;
    channels: 1;
    bitsPerSample: 16;
  }>;
  readonly loudness: Readonly<{
    measurementStandard: "ITU-R_BS_1770_4_EBU_R128";
    integratedTargetLufs: -23;
    integratedToleranceLu: 1;
    maximumTruePeakDbtp: -1;
    loudnessRangeTargetLu: 7;
  }>;
  readonly silence: Readonly<{
    thresholdDbfs: -50;
    minimumWindowMs: 100;
    leadingWarningAboveMs: 500;
    leadingFailAboveMs: 1_000;
    trailingWarningAboveMs: 500;
    trailingFailAboveMs: 1_000;
    internalWarningAboveMs: 1_000;
    internalFailAboveMs: 1_500;
    maximumPersistedInternalSilences: 16;
  }>;
  readonly duration: Readonly<{
    formatClass: "STANDARD";
    minimumDesiredMs: 510_000;
    targetMs: 555_000;
    maximumDesiredMs: 600_000;
    maximumNormalizationDeltaMs: 1;
    maximumNormalizationFrameDelta: 24;
  }>;
  readonly clipping: Readonly<{
    maximumFullScaleSampleCount: 0;
  }>;
  readonly limits: Readonly<{
    maximumRuleResults: 32;
  }>;
  readonly provenance: Readonly<{
    sourceTicket: "S6-006";
    sourceIssueNumber: 59;
    adr: "ADR-026";
    addendum:
      "VOLUME-2-ADDENDUM-002-S6-006-AUDIO-QUALITY";
    ssmlMaximumBreakMs: 1_000;
  }>;
  readonly publishedAt: string;
  readonly contentHash: string;
}

export interface AudioQualityRuleResult {
  readonly ruleKey: string;
  readonly ruleVersion: "audio-quality-rule.v1";
  readonly phase: AudioQualityMeasurementPhase;
  readonly impact: AudioQualityRuleImpact;
  readonly decision: AudioQualityDecision;
  readonly explanationCode: string;
  readonly measured: Readonly<
    Record<string, string | number | boolean | null>
  >;
  readonly threshold: Readonly<
    Record<string, string | number | boolean | null>
  >;
}

export interface AudioQualityAssessment {
  readonly assessmentId: string;
  readonly schemaVersion: "audio-quality-assessment.v1";
  readonly workspaceId: string;
  readonly generationId: string;
  readonly artifactId: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly policyHash: string;
  readonly inputMeasurements: AudioQualityMeasurements;
  readonly outputMeasurements: AudioQualityMeasurements;
  readonly scriptEstimatedDurationMs: number | null;
  readonly normalizationApplied: boolean;
  readonly ruleResults: readonly AudioQualityRuleResult[];
  readonly decision: AudioQualityDecision;
  readonly requiresReview: boolean;
  readonly assessmentHash: string;
  readonly status: AudioQualityAssessmentStatus;
  readonly createdAt: Date;
  readonly readyAt: Date | null;
  readonly invalidAt: Date | null;
  readonly invalidCode: string | null;
}

export interface AssessAudioQualityInput {
  readonly assessmentId: string;
  readonly workspaceId: string;
  readonly generationId: string;
  readonly artifactId: string;
  readonly policy: AudioQualityPolicyV1;
  readonly inputMeasurements: AudioQualityMeasurements;
  readonly outputMeasurements: AudioQualityMeasurements;
  readonly scriptEstimatedDurationMs: number | null;
  readonly normalizationApplied: boolean;
  readonly createdAt: Date;
}

type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

function invalid(message: string): never {
  throw new DomainError("AUDIO_QUALITY_INVALID", message);
}

function invalidPolicy(message: string): never {
  throw new DomainError(
    "AUDIO_QUALITY_POLICY_INVALID",
    message,
  );
}

function invalidTransition(message: string): never {
  throw new DomainError(
    "AUDIO_QUALITY_INVALID_TRANSITION",
    message,
  );
}

function canonical(value: CanonicalValue): string {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return invalid("Canonical numbers must be finite.");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((child) => canonical(child)).join(",")}]`;
  }
  return `{${Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([key, child]) =>
        `${JSON.stringify(key)}:${canonical(child)}`,
    )
    .join(",")}}`;
}

function hash(value: CanonicalValue): string {
  return createHash("sha256")
    .update(canonical(value), "utf8")
    .digest("hex");
}

function text(value: unknown, field: string): string {
  return typeof value === "string" &&
    value.trim() !== "" &&
    value === value.trim() &&
    value.length <= 1_024
    ? value
    : invalid(`${field} must be canonical bounded text.`);
}

function finite(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number,
): number {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= minimum &&
    value <= maximum
    ? value
    : invalid(`${field} is outside its finite range.`);
}

function integer(
  value: unknown,
  field: string,
  minimum = 0,
): number {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= minimum
    ? value
    : invalid(`${field} must be a bounded safe integer.`);
}

function instant(value: unknown, field: string): Date {
  return value instanceof Date && Number.isFinite(value.getTime())
    ? new Date(value.getTime())
    : invalid(`${field} must be a valid Date.`);
}

function freezeRecord(
  value: Readonly<
    Record<string, string | number | boolean | null>
  >,
): Readonly<
  Record<string, string | number | boolean | null>
> {
  const normalized = Object.fromEntries(
    Object.entries(value).sort(([left], [right]) =>
      left.localeCompare(right),
    ),
  );
  for (const [key, child] of Object.entries(normalized)) {
    text(key, "Audio Quality evidence key");
    if (typeof child === "number" && !Number.isFinite(child)) {
      return invalid("Audio Quality evidence must be finite.");
    }
  }
  return Object.freeze(normalized);
}

function normalizeMeasurements(
  input: AudioQualityMeasurements,
  policy: AudioQualityPolicyV1,
  field: string,
): AudioQualityMeasurements {
  if (
    typeof input.entirelySilent !== "boolean" ||
    !Array.isArray(input.internalSilences)
  ) {
    return invalid(`${field} contains invalid runtime types.`);
  }
  const durationMs = integer(
    input.durationMs,
    `${field}.durationMs`,
    1,
  );
  const sampleFrames = integer(
    input.sampleFrames,
    `${field}.sampleFrames`,
    1,
  );
  const entirelySilent = input.entirelySilent;
  const nullableMetric = (
    value: number | null,
    name: string,
    minimum: number,
    maximum: number,
  ): number | null =>
    value === null
      ? entirelySilent
        ? null
        : invalid(`${field}.${name} cannot be null.`)
      : finite(value, `${field}.${name}`, minimum, maximum);

  const intervals = input.internalSilences.map(
    (interval, index) => {
      const startMs = integer(
        interval.startMs,
        `${field}.internalSilences[${index}].startMs`,
      );
      const endMs = integer(
        interval.endMs,
        `${field}.internalSilences[${index}].endMs`,
        1,
      );
      if (
        endMs <= startMs ||
        endMs > durationMs ||
        interval.durationMs !== endMs - startMs
      ) {
        return invalid(
          `${field}.internalSilences contains invalid bounds.`,
        );
      }
      return Object.freeze({
        startMs,
        endMs,
        durationMs: endMs - startMs,
      });
    },
  );

  if (
    intervals.length >
      policy.silence.maximumPersistedInternalSilences ||
    intervals.some(
      (interval, index) =>
        index > 0 &&
        interval.startMs <
          (intervals[index - 1]?.endMs ?? 0),
    )
  ) {
    return invalid(
      `${field}.internalSilences must be ordered and bounded.`,
    );
  }

  const leadingSilenceMs = integer(
    input.leadingSilenceMs,
    `${field}.leadingSilenceMs`,
  );
  const trailingSilenceMs = integer(
    input.trailingSilenceMs,
    `${field}.trailingSilenceMs`,
  );
  const totalSilenceMs = integer(
    input.totalSilenceMs,
    `${field}.totalSilenceMs`,
  );
  const fullScaleSampleCount = integer(
    input.fullScaleSampleCount,
    `${field}.fullScaleSampleCount`,
  );
  const clippedSampleCount = integer(
    input.clippedSampleCount,
    `${field}.clippedSampleCount`,
  );
  const silenceRatio = finite(
    input.silenceRatio,
    `${field}.silenceRatio`,
    0,
    1,
  );

  if (
    leadingSilenceMs > durationMs ||
    trailingSilenceMs > durationMs ||
    totalSilenceMs > durationMs ||
    totalSilenceMs < leadingSilenceMs ||
    totalSilenceMs < trailingSilenceMs ||
    clippedSampleCount > fullScaleSampleCount ||
    input.silenceThresholdDbfs !==
      policy.silence.thresholdDbfs ||
    input.silenceWindowMs !==
      policy.silence.minimumWindowMs ||
    Math.abs(
      silenceRatio - totalSilenceMs / durationMs,
    ) > 1e-12 ||
    (entirelySilent &&
      (totalSilenceMs !== durationMs ||
        leadingSilenceMs !== durationMs ||
        trailingSilenceMs !== durationMs ||
        fullScaleSampleCount !== 0 ||
        clippedSampleCount !== 0 ||
        input.samplePeakDbfs !== null ||
        input.truePeakDbtp !== null ||
        input.integratedLoudnessLufs !== null ||
        input.loudnessRangeLu !== null ||
        intervals.length !== 0))
  ) {
    return invalid(`${field} contains inconsistent evidence.`);
  }

  return Object.freeze({
    durationMs,
    sampleFrames,
    samplePeakDbfs: nullableMetric(
      input.samplePeakDbfs,
      "samplePeakDbfs",
      -120,
      1,
    ),
    truePeakDbtp: nullableMetric(
      input.truePeakDbtp,
      "truePeakDbtp",
      -120,
      12,
    ),
    integratedLoudnessLufs: nullableMetric(
      input.integratedLoudnessLufs,
      "integratedLoudnessLufs",
      -120,
      12,
    ),
    loudnessRangeLu: nullableMetric(
      input.loudnessRangeLu,
      "loudnessRangeLu",
      0,
      100,
    ),
    silenceThresholdDbfs: input.silenceThresholdDbfs,
    silenceWindowMs: input.silenceWindowMs,
    leadingSilenceMs,
    trailingSilenceMs,
    internalSilences: Object.freeze(intervals),
    totalSilenceMs,
    silenceRatio,
    fullScaleSampleCount,
    clippedSampleCount,
    entirelySilent,
  });
}

function policyPayload(
  policy: Omit<AudioQualityPolicyV1, "contentHash">,
): CanonicalValue {
  return policy as unknown as CanonicalValue;
}

export function publishAudioQualityPolicyV1(
  input: Omit<AudioQualityPolicyV1, "contentHash">,
): AudioQualityPolicyV1 {
  const numericThresholds = [
    input.loudness.integratedTargetLufs,
    input.loudness.integratedToleranceLu,
    input.loudness.maximumTruePeakDbtp,
    input.loudness.loudnessRangeTargetLu,
    input.silence.thresholdDbfs,
    input.silence.minimumWindowMs,
    input.silence.leadingWarningAboveMs,
    input.silence.leadingFailAboveMs,
    input.silence.trailingWarningAboveMs,
    input.silence.trailingFailAboveMs,
    input.silence.internalWarningAboveMs,
    input.silence.internalFailAboveMs,
    input.silence.maximumPersistedInternalSilences,
    input.duration.minimumDesiredMs,
    input.duration.targetMs,
    input.duration.maximumDesiredMs,
    input.duration.maximumNormalizationDeltaMs,
    input.duration.maximumNormalizationFrameDelta,
    input.clipping.maximumFullScaleSampleCount,
    input.limits.maximumRuleResults,
    input.provenance.ssmlMaximumBreakMs,
  ];
  const integerThresholds = [
    input.silence.minimumWindowMs,
    input.silence.leadingWarningAboveMs,
    input.silence.leadingFailAboveMs,
    input.silence.trailingWarningAboveMs,
    input.silence.trailingFailAboveMs,
    input.silence.internalWarningAboveMs,
    input.silence.internalFailAboveMs,
    input.silence.maximumPersistedInternalSilences,
    input.duration.minimumDesiredMs,
    input.duration.targetMs,
    input.duration.maximumDesiredMs,
    input.duration.maximumNormalizationDeltaMs,
    input.duration.maximumNormalizationFrameDelta,
    input.clipping.maximumFullScaleSampleCount,
    input.limits.maximumRuleResults,
    input.provenance.sourceIssueNumber,
    input.provenance.ssmlMaximumBreakMs,
  ];
  if (
    input.schemaVersion !== "audio-quality-policy.v1" ||
    input.status !== "PUBLISHED" ||
    input.expectedFormat.encoding !== "WAV_PCM_S16LE" ||
    input.expectedFormat.sampleRateHertz !== 24_000 ||
    input.expectedFormat.channels !== 1 ||
    input.expectedFormat.bitsPerSample !== 16 ||
    !numericThresholds.every(Number.isFinite) ||
    !integerThresholds.every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    ) ||
    input.loudness.integratedToleranceLu <= 0 ||
    input.loudness.maximumTruePeakDbtp > 0 ||
    input.loudness.loudnessRangeTargetLu < 0 ||
    input.silence.minimumWindowMs < 1 ||
    input.silence.maximumPersistedInternalSilences < 1 ||
    !Number.isSafeInteger(
      input.silence.maximumPersistedInternalSilences,
    ) ||
    input.duration.maximumNormalizationDeltaMs < 0 ||
    input.duration.maximumNormalizationFrameDelta < 0 ||
    !Number.isSafeInteger(
      input.duration.maximumNormalizationFrameDelta,
    ) ||
    input.clipping.maximumFullScaleSampleCount < 0 ||
    !Number.isSafeInteger(
      input.clipping.maximumFullScaleSampleCount,
    ) ||
    input.limits.maximumRuleResults < 1 ||
    !Number.isSafeInteger(
      input.limits.maximumRuleResults,
    ) ||
    input.silence.leadingWarningAboveMs >=
      input.silence.leadingFailAboveMs ||
    input.silence.trailingWarningAboveMs >=
      input.silence.trailingFailAboveMs ||
    input.silence.internalWarningAboveMs >=
      input.silence.internalFailAboveMs ||
    input.duration.minimumDesiredMs >=
      input.duration.targetMs ||
    input.duration.targetMs >=
      input.duration.maximumDesiredMs ||
    input.provenance.ssmlMaximumBreakMs !== 1_000 ||
    input.silence.internalWarningAboveMs !==
      input.provenance.ssmlMaximumBreakMs
  ) {
    return invalidPolicy(
      "Audio Quality policy thresholds are invalid or unordered.",
    );
  }
  const publishedAt = new Date(input.publishedAt);
  if (
    Number.isNaN(publishedAt.getTime()) ||
    publishedAt.toISOString() !== input.publishedAt
  ) {
    return invalidPolicy(
      "Audio Quality policy publishedAt must be canonical UTC.",
    );
  }
  text(input.policyId, "Audio Quality policyId");
  text(input.policyVersion, "Audio Quality policyVersion");

  const normalized = structuredClone(input);
  const contentHash = hash(
    policyPayload(
      normalized as Omit<AudioQualityPolicyV1, "contentHash">,
    ),
  );
  return deepFreeze({
    ...normalized,
    contentHash,
  }) as AudioQualityPolicyV1;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

export const officialNarrationAudioQualityPolicyV1 =
  publishAudioQualityPolicyV1({
    schemaVersion: "audio-quality-policy.v1",
    policyId: "audio-quality-narration",
    policyVersion: "1.0.0",
    status: "PUBLISHED",
    expectedFormat: {
      encoding: "WAV_PCM_S16LE",
      sampleRateHertz: 24_000,
      channels: 1,
      bitsPerSample: 16,
    },
    loudness: {
      measurementStandard: "ITU-R_BS_1770_4_EBU_R128",
      integratedTargetLufs: -23,
      integratedToleranceLu: 1,
      maximumTruePeakDbtp: -1,
      loudnessRangeTargetLu: 7,
    },
    silence: {
      thresholdDbfs: -50,
      minimumWindowMs: 100,
      leadingWarningAboveMs: 500,
      leadingFailAboveMs: 1_000,
      trailingWarningAboveMs: 500,
      trailingFailAboveMs: 1_000,
      internalWarningAboveMs: 1_000,
      internalFailAboveMs: 1_500,
      maximumPersistedInternalSilences: 16,
    },
    duration: {
      formatClass: "STANDARD",
      minimumDesiredMs: 510_000,
      targetMs: 555_000,
      maximumDesiredMs: 600_000,
      maximumNormalizationDeltaMs: 1,
      maximumNormalizationFrameDelta: 24,
    },
    clipping: {
      maximumFullScaleSampleCount: 0,
    },
    limits: {
      maximumRuleResults: 32,
    },
    provenance: {
      sourceTicket: "S6-006",
      sourceIssueNumber: 59,
      adr: "ADR-026",
      addendum:
        "VOLUME-2-ADDENDUM-002-S6-006-AUDIO-QUALITY",
      ssmlMaximumBreakMs: 1_000,
    },
    publishedAt: "2026-07-30T12:00:00.000Z",
  });

function rule(
  ruleKey: string,
  phase: AudioQualityMeasurementPhase,
  impact: AudioQualityRuleImpact,
  decision: AudioQualityDecision,
  explanationCode: string,
  measured: AudioQualityRuleResult["measured"],
  threshold: AudioQualityRuleResult["threshold"],
): AudioQualityRuleResult {
  return Object.freeze({
    ruleKey,
    ruleVersion: "audio-quality-rule.v1",
    phase,
    impact,
    decision,
    explanationCode,
    measured: freezeRecord(measured),
    threshold: freezeRecord(threshold),
  });
}

function silenceDecision(
  value: number,
  warningAbove: number,
  failAbove: number,
): AudioQualityDecision {
  return value > failAbove
    ? "FAIL"
    : value > warningAbove
      ? "WARNING"
      : "PASS";
}

function silenceExplanation(
  prefix: string,
  decision: AudioQualityDecision,
): string {
  return `${prefix}_${decision}`;
}

function measurementValue(
  value: number | null,
  fallback: number,
): number {
  return value ?? fallback;
}

function buildRules(
  policy: AudioQualityPolicyV1,
  input: AudioQualityMeasurements,
  output: AudioQualityMeasurements,
  scriptEstimatedDurationMs: number | null,
): readonly AudioQualityRuleResult[] {
  const rules: AudioQualityRuleResult[] = [];
  for (const [phase, metrics] of [
    ["INPUT", input],
    ["OUTPUT", output],
  ] as const) {
    const impact =
      phase === "INPUT" ? "EVIDENCE" : "BLOCKING";
    const fullScaleDecision: AudioQualityDecision =
      metrics.fullScaleSampleCount >
      policy.clipping.maximumFullScaleSampleCount
        ? "FAIL"
        : "PASS";
    rules.push(
      rule(
        "audio.full_scale_samples",
        phase,
        impact,
        fullScaleDecision,
        `AUDIO_FULL_SCALE_${fullScaleDecision}`,
        { count: metrics.fullScaleSampleCount },
        {
          maximum:
            policy.clipping.maximumFullScaleSampleCount,
        },
      ),
    );
    const truePeak = measurementValue(
      metrics.truePeakDbtp,
      -120,
    );
    const truePeakDecision: AudioQualityDecision =
      truePeak > policy.loudness.maximumTruePeakDbtp
        ? "FAIL"
        : "PASS";
    rules.push(
      rule(
        "audio.true_peak",
        phase,
        impact,
        truePeakDecision,
        `AUDIO_TRUE_PEAK_${truePeakDecision}`,
        { truePeakDbtp: metrics.truePeakDbtp },
        {
          maximumDbtp:
            policy.loudness.maximumTruePeakDbtp,
        },
      ),
    );
  }

  const loudness = output.integratedLoudnessLufs;
  const loudnessPass =
    loudness !== null &&
    Math.abs(
      loudness - policy.loudness.integratedTargetLufs,
    ) <= policy.loudness.integratedToleranceLu;
  rules.push(
    rule(
      "audio.integrated_loudness",
      "OUTPUT",
      "BLOCKING",
      loudnessPass ? "PASS" : "FAIL",
      loudnessPass
        ? "AUDIO_LOUDNESS_PASS"
        : "AUDIO_LOUDNESS_FAIL",
      { integratedLoudnessLufs: loudness },
      {
        targetLufs:
          policy.loudness.integratedTargetLufs,
        toleranceLu:
          policy.loudness.integratedToleranceLu,
      },
    ),
  );

  for (const [key, value, warning, failAt] of [
    [
      "leading",
      output.leadingSilenceMs,
      policy.silence.leadingWarningAboveMs,
      policy.silence.leadingFailAboveMs,
    ],
    [
      "trailing",
      output.trailingSilenceMs,
      policy.silence.trailingWarningAboveMs,
      policy.silence.trailingFailAboveMs,
    ],
    [
      "internal",
      Math.max(
        0,
        ...output.internalSilences.map(
          (interval) => interval.durationMs,
        ),
      ),
      policy.silence.internalWarningAboveMs,
      policy.silence.internalFailAboveMs,
    ],
  ] as const) {
    const decision = silenceDecision(
      value,
      warning,
      failAt,
    );
    rules.push(
      rule(
        `audio.silence.${key}`,
        "OUTPUT",
        "BLOCKING",
        decision,
        silenceExplanation(
          `AUDIO_SILENCE_${key.toUpperCase()}`,
          decision,
        ),
        { durationMs: value },
        { warningAboveMs: warning, failAboveMs: failAt },
      ),
    );
  }

  const durationPass =
    output.durationMs >= policy.duration.minimumDesiredMs &&
    output.durationMs <= policy.duration.maximumDesiredMs;
  rules.push(
    rule(
      "audio.duration.standard",
      "OUTPUT",
      "REVIEW",
      durationPass ? "PASS" : "WARNING",
      durationPass
        ? "AUDIO_DURATION_STANDARD_PASS"
        : "AUDIO_DURATION_STANDARD_REVIEW_REQUIRED",
      { durationMs: output.durationMs },
      {
        minimumDesiredMs:
          policy.duration.minimumDesiredMs,
        maximumDesiredMs:
          policy.duration.maximumDesiredMs,
      },
    ),
  );
  if (scriptEstimatedDurationMs !== null) {
    rules.push(
      rule(
        "audio.duration.script_estimate_delta",
        "OUTPUT",
        "EVIDENCE",
        "PASS",
        "AUDIO_DURATION_SCRIPT_ESTIMATE_RECORDED",
        {
          estimatedDurationMs:
            scriptEstimatedDurationMs,
          actualDurationMs: output.durationMs,
          absoluteDeltaMs: Math.abs(
            output.durationMs -
              scriptEstimatedDurationMs,
          ),
          actualToEstimateRatio:
            output.durationMs /
            scriptEstimatedDurationMs,
        },
        {
          decisionThreshold: null,
        },
      ),
    );
  }

  const durationDelta = Math.abs(
    output.durationMs - input.durationMs,
  );
  const frameDelta = Math.abs(
    output.sampleFrames - input.sampleFrames,
  );
  const preserved =
    durationDelta <=
      policy.duration.maximumNormalizationDeltaMs &&
    frameDelta <=
      policy.duration.maximumNormalizationFrameDelta;
  rules.push(
    rule(
      "audio.duration.normalization_preservation",
      "OUTPUT",
      "BLOCKING",
      preserved ? "PASS" : "FAIL",
      preserved
        ? "AUDIO_DURATION_PRESERVED"
        : "AUDIO_DURATION_DIVERGENT",
      { durationDeltaMs: durationDelta, frameDelta },
      {
        maximumDurationDeltaMs:
          policy.duration.maximumNormalizationDeltaMs,
        maximumFrameDelta:
          policy.duration.maximumNormalizationFrameDelta,
      },
    ),
  );
  return Object.freeze(rules);
}

function measurementsForHash(
  value: AudioQualityMeasurements,
): CanonicalValue {
  return {
    ...value,
    internalSilences: value.internalSilences,
  } as unknown as CanonicalValue;
}

export function computeAudioQualityAssessmentHash(
  input: Readonly<
    Pick<
      AudioQualityAssessment,
      | "schemaVersion"
      | "workspaceId"
      | "generationId"
      | "artifactId"
      | "policyId"
      | "policyVersion"
      | "policyHash"
      | "inputMeasurements"
      | "outputMeasurements"
      | "scriptEstimatedDurationMs"
      | "normalizationApplied"
      | "ruleResults"
      | "decision"
      | "requiresReview"
    >
  >,
): string {
  return hash({
    schemaVersion: input.schemaVersion,
    workspaceId: input.workspaceId,
    generationId: input.generationId,
    artifactId: input.artifactId,
    policyId: input.policyId,
    policyVersion: input.policyVersion,
    policyHash: input.policyHash,
    inputMeasurements: measurementsForHash(
      input.inputMeasurements,
    ),
    outputMeasurements: measurementsForHash(
      input.outputMeasurements,
    ),
    scriptEstimatedDurationMs:
      input.scriptEstimatedDurationMs,
    normalizationApplied: input.normalizationApplied,
    ruleResults:
      input.ruleResults as unknown as CanonicalValue,
    decision: input.decision,
    requiresReview: input.requiresReview,
  });
}

export function assessAudioQuality(
  input: AssessAudioQualityInput,
): AudioQualityAssessment {
  if (typeof input.normalizationApplied !== "boolean") {
    return invalid(
      "normalizationApplied must be a boolean.",
    );
  }
  const {
    contentHash: declaredPolicyHash,
    ...policyPayloadInput
  } = input.policy;
  const policy = publishAudioQualityPolicyV1(
    policyPayloadInput,
  );
  if (policy.contentHash !== declaredPolicyHash) {
    return invalidPolicy(
      "Audio Quality policy content hash diverges.",
    );
  }
  const inputMeasurements = normalizeMeasurements(
    input.inputMeasurements,
    policy,
    "inputMeasurements",
  );
  const outputMeasurements = normalizeMeasurements(
    input.outputMeasurements,
    policy,
    "outputMeasurements",
  );
  const scriptEstimatedDurationMs =
    input.scriptEstimatedDurationMs === null
      ? null
      : integer(
          input.scriptEstimatedDurationMs,
          "scriptEstimatedDurationMs",
          1,
        );
  const ruleResults = buildRules(
    policy,
    inputMeasurements,
    outputMeasurements,
    scriptEstimatedDurationMs,
  );
  if (ruleResults.length > policy.limits.maximumRuleResults) {
    return invalid("Audio Quality rule list exceeds policy limits.");
  }
  const hasBlockingFailure = ruleResults.some(
    (result) =>
      result.impact === "BLOCKING" &&
      result.decision === "FAIL",
  );
  const hasReview = ruleResults.some(
    (result) =>
      result.impact !== "EVIDENCE" &&
      result.decision === "WARNING",
  );
  const decision: AudioQualityDecision = hasBlockingFailure
    ? "FAIL"
    : hasReview
      ? "WARNING"
      : "PASS";
  const requiresReview = decision === "WARNING";
  const createdAt = instant(input.createdAt, "createdAt");
  const hashInput = {
    schemaVersion: "audio-quality-assessment.v1" as const,
    workspaceId: text(input.workspaceId, "workspaceId"),
    generationId: text(input.generationId, "generationId"),
    artifactId: text(input.artifactId, "artifactId"),
    policyId: policy.policyId,
    policyVersion: policy.policyVersion,
    policyHash: policy.contentHash,
    inputMeasurements,
    outputMeasurements,
    scriptEstimatedDurationMs,
    normalizationApplied: input.normalizationApplied,
    ruleResults,
    decision,
    requiresReview,
  };
  return Object.freeze({
    assessmentId: text(
      input.assessmentId,
      "assessmentId",
    ),
    ...hashInput,
    assessmentHash:
      computeAudioQualityAssessmentHash(hashInput),
    status: "CREATING",
    createdAt,
    readyAt: null,
    invalidAt: null,
    invalidCode: null,
  });
}

function transition(
  assessment: AudioQualityAssessment,
  status: "READY" | "INVALID",
  at: Date,
  invalidCode: string | null,
): AudioQualityAssessment {
  if (assessment.status !== "CREATING") {
    return invalidTransition(
      "Only a CREATING Audio Quality assessment can become terminal.",
    );
  }
  const timestamp = instant(at, "transitionAt");
  if (timestamp < assessment.createdAt) {
    return invalidTransition(
      "Audio Quality transition cannot precede creation.",
    );
  }
  return Object.freeze({
    ...assessment,
    status,
    readyAt: status === "READY" ? timestamp : null,
    invalidAt: status === "INVALID" ? timestamp : null,
    invalidCode:
      status === "INVALID"
        ? text(invalidCode, "invalidCode")
        : null,
  });
}

export function markAudioQualityAssessmentReady(
  assessment: AudioQualityAssessment,
  readyAt: Date,
): AudioQualityAssessment {
  return transition(assessment, "READY", readyAt, null);
}

export function markAudioQualityAssessmentInvalid(
  assessment: AudioQualityAssessment,
  invalidCode: string,
  invalidAt: Date,
): AudioQualityAssessment {
  return transition(
    assessment,
    "INVALID",
    invalidAt,
    invalidCode,
  );
}
