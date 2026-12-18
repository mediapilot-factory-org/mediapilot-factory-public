import type {
  AudioQualityMeasurements,
  AudioQualityPolicyV1,
} from "@mediapilot/domain";

export const audioProcessingErrorCodes = Object.freeze([
  "AUDIO_QUALITY_ANALYSIS_FAILED",
  "AUDIO_QUALITY_PROCESS_UNAVAILABLE",
  "AUDIO_QUALITY_PROCESS_TIMEOUT",
  "AUDIO_QUALITY_PROCESS_FAILED",
  "AUDIO_QUALITY_PROCESS_OUTPUT_INVALID",
  "AUDIO_QUALITY_METRICS_INVALID",
  "AUDIO_QUALITY_NORMALIZATION_FAILED",
] as const);

export type AudioProcessingErrorCode =
  (typeof audioProcessingErrorCodes)[number];
export type AudioProcessingErrorClassification =
  | "TRANSIENT"
  | "PERMANENT";

export class AudioProcessingError extends Error {
  public constructor(
    public readonly code: AudioProcessingErrorCode,
    public readonly classification:
      AudioProcessingErrorClassification,
    message: string,
  ) {
    super(message);
    this.name = "AudioProcessingError";
  }
}

export interface AudioProcessingLimits {
  readonly timeoutMs: number;
  readonly maximumInputBytes: number;
  readonly maximumOutputBytes: number;
  readonly maximumCapturedOutputBytes: number;
}

export interface AudioProcessorProof {
  readonly implementationVersion: string;
  readonly commandPolicyVersion: string;
  readonly measurementStandard: string;
}

export interface AudioLoudnessPassEvidence {
  readonly integratedLoudnessLufs: number;
  readonly truePeakDbtp: number;
  readonly loudnessRangeLu: number;
  readonly thresholdLufs: number;
  readonly targetOffsetLu: number;
}

export interface AnalyzeAudioQualityInput {
  readonly bytes: Uint8Array;
  readonly policy: AudioQualityPolicyV1;
  readonly limits: AudioProcessingLimits;
}

export interface AnalyzeAudioQualityResult {
  readonly measurements: AudioQualityMeasurements;
  readonly processorProof: AudioProcessorProof;
}

export interface NormalizeAudioQualityInput {
  readonly bytes: Uint8Array;
  readonly policy: AudioQualityPolicyV1;
  readonly limits: AudioProcessingLimits;
}

export interface NormalizeAudioQualityResult {
  readonly bytes: Uint8Array;
  readonly processorProof: AudioProcessorProof;
  readonly normalizationMode:
    | "TWO_PASS"
    | "SKIPPED_SILENT_INPUT";
  readonly firstPass: AudioLoudnessPassEvidence | null;
  readonly secondPass: AudioLoudnessPassEvidence | null;
}

export interface AudioQualityProcessor {
  analyze(
    input: AnalyzeAudioQualityInput,
  ): Promise<AnalyzeAudioQualityResult>;

  normalize(
    input: NormalizeAudioQualityInput,
  ): Promise<NormalizeAudioQualityResult>;
}
