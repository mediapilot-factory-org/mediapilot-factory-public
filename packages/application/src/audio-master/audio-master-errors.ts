export const audioMasterErrorCodes = Object.freeze([
  "AUDIO_MASTER_INPUT_INVALID",
  "AUDIO_MASTER_SCRIPT_DIVERGENCE",
  "AUDIO_MASTER_SSML_POLICY_INVALID",
  "AUDIO_MASTER_INPUT_TOO_LONG",
  "AUDIO_MASTER_MANIFEST_INVALID",
  "AUDIO_MASTER_WAV_INVALID",
  "AUDIO_MASTER_WAV_ENCODING_MISMATCH",
  "AUDIO_MASTER_WAV_SAMPLE_RATE_MISMATCH",
  "AUDIO_MASTER_WAV_CHANNEL_MISMATCH",
] as const);

export type AudioMasterErrorCode =
  (typeof audioMasterErrorCodes)[number];

export type AudioMasterErrorDetails = Readonly<
  Record<string, string | number | boolean | null>
>;

export class AudioMasterError extends Error {
  public readonly code: AudioMasterErrorCode;
  public readonly details?: AudioMasterErrorDetails;

  public constructor(
    code: AudioMasterErrorCode,
    message: string,
    details?: AudioMasterErrorDetails,
  ) {
    super(message);
    this.name = "AudioMasterError";
    this.code = code;

    if (details !== undefined) {
      this.details = Object.freeze({ ...details });
    }
  }
}
