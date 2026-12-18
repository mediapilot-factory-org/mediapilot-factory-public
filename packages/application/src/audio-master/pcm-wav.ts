import { createHash } from "node:crypto";

import {
  AudioMasterError,
  type AudioMasterErrorDetails,
} from "./audio-master-errors.js";

export const pcmWavMimeType = "audio/wav";

export interface InspectPcmWavInput {
  readonly bytes: Uint8Array;
  readonly expectedSampleRateHertz: number;
  readonly expectedChannels: number;
}

export interface PcmWavMetadata {
  readonly mimeType: typeof pcmWavMimeType;
  readonly encoding: "WAV_PCM_S16LE";
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly channels: number;
  readonly sampleRateHertz: number;
  readonly bitsPerSample: 16;
  readonly audioDataBytes: number;
  readonly sampleFrames: number;
  readonly durationMs: number;
}

function fail(
  code: AudioMasterError["code"],
  message: string,
  details?: AudioMasterErrorDetails,
): never {
  throw new AudioMasterError(code, message, details);
}

function fourCc(view: DataView, offset: number): string {
  if (offset < 0 || offset + 4 > view.byteLength) {
    return fail(
      "AUDIO_MASTER_WAV_INVALID",
      "WAV contains an invalid FourCC offset.",
    );
  }

  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

export function inspectPcmS16leWav(
  input: InspectPcmWavInput,
): PcmWavMetadata {
  if (
    !(input.bytes instanceof Uint8Array) ||
    input.bytes.byteLength < 44 ||
    !Number.isSafeInteger(input.expectedSampleRateHertz) ||
    input.expectedSampleRateHertz < 8_000 ||
    input.expectedSampleRateHertz > 192_000 ||
    !Number.isSafeInteger(input.expectedChannels) ||
    input.expectedChannels < 1 ||
    input.expectedChannels > 8
  ) {
    return fail(
      "AUDIO_MASTER_WAV_INVALID",
      "WAV input or expectations are invalid.",
    );
  }

  const bytes = Uint8Array.from(input.bytes);
  const view = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  );

  if (
    fourCc(view, 0) !== "RIFF" ||
    fourCc(view, 8) !== "WAVE" ||
    view.getUint32(4, true) + 8 !== bytes.byteLength
  ) {
    return fail(
      "AUDIO_MASTER_WAV_INVALID",
      "WAV must be an exact RIFF/WAVE payload.",
    );
  }

  let offset = 12;
  let formatSeen = false;
  let dataSeen = false;
  let channels = 0;
  let sampleRateHertz = 0;
  let blockAlign = 0;
  let audioDataBytes = 0;

  while (offset < bytes.byteLength) {
    if (offset + 8 > bytes.byteLength) {
      return fail(
        "AUDIO_MASTER_WAV_INVALID",
        "WAV chunk header is truncated.",
      );
    }

    const chunkId = fourCc(view, offset);
    const chunkSize = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + chunkSize;
    const paddedEnd = payloadEnd + (chunkSize % 2);

    if (paddedEnd > bytes.byteLength) {
      return fail(
        "AUDIO_MASTER_WAV_INVALID",
        "WAV chunk exceeds the payload.",
      );
    }

    if (chunkId === "fmt ") {
      if (formatSeen || chunkSize < 16) {
        return fail(
          "AUDIO_MASTER_WAV_INVALID",
          "WAV must contain one complete fmt chunk.",
        );
      }

      formatSeen = true;
      const audioFormat = view.getUint16(payloadStart, true);
      channels = view.getUint16(payloadStart + 2, true);
      sampleRateHertz = view.getUint32(
        payloadStart + 4,
        true,
      );
      const byteRate = view.getUint32(
        payloadStart + 8,
        true,
      );
      blockAlign = view.getUint16(
        payloadStart + 12,
        true,
      );
      const bitsPerSample = view.getUint16(
        payloadStart + 14,
        true,
      );

      if (audioFormat !== 1 || bitsPerSample !== 16) {
        return fail(
          "AUDIO_MASTER_WAV_ENCODING_MISMATCH",
          "WAV must use signed PCM 16-bit audio.",
        );
      }

      if (channels !== input.expectedChannels) {
        return fail(
          "AUDIO_MASTER_WAV_CHANNEL_MISMATCH",
          "WAV channel count does not match the authority.",
          {
            expectedChannels: input.expectedChannels,
            actualChannels: channels,
          },
        );
      }

      if (
        sampleRateHertz !== input.expectedSampleRateHertz
      ) {
        return fail(
          "AUDIO_MASTER_WAV_SAMPLE_RATE_MISMATCH",
          "WAV sample rate does not match the authority.",
          {
            expectedSampleRateHertz:
              input.expectedSampleRateHertz,
            actualSampleRateHertz: sampleRateHertz,
          },
        );
      }

      if (
        blockAlign !== channels * 2 ||
        byteRate !== sampleRateHertz * blockAlign
      ) {
        return fail(
          "AUDIO_MASTER_WAV_INVALID",
          "WAV byte rate or block alignment is inconsistent.",
        );
      }
    } else if (chunkId === "data") {
      if (dataSeen) {
        return fail(
          "AUDIO_MASTER_WAV_INVALID",
          "WAV must contain one data chunk.",
        );
      }

      dataSeen = true;
      audioDataBytes = chunkSize;
    }

    offset = paddedEnd;
  }

  if (
    !formatSeen ||
    !dataSeen ||
    audioDataBytes < 1 ||
    blockAlign < 1 ||
    audioDataBytes % blockAlign !== 0
  ) {
    return fail(
      "AUDIO_MASTER_WAV_INVALID",
      "WAV audio data is missing or misaligned.",
    );
  }

  const sampleFrames = audioDataBytes / blockAlign;
  // One duration rule for every provider: ceil prevents a
  // partial millisecond of authoritative PCM from being lost.
  const durationMs = Math.ceil(
    sampleFrames * 1_000 / sampleRateHertz,
  );

  return Object.freeze({
    mimeType: pcmWavMimeType,
    encoding: "WAV_PCM_S16LE",
    sizeBytes: bytes.byteLength,
    sha256: createHash("sha256")
      .update(bytes)
      .digest("hex"),
    channels,
    sampleRateHertz,
    bitsPerSample: 16,
    audioDataBytes,
    sampleFrames,
    durationMs,
  });
}
