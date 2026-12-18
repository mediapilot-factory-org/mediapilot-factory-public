import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  AudioMasterError,
  inspectPcmS16leWav,
} from "../../src/index.js";

interface CreateWavFixtureInput {
  readonly sampleRateHertz?: number;
  readonly channels?: number;
  readonly bitsPerSample?: number;
  readonly audioFormat?: number;
  readonly sampleFrames?: number;
  readonly includeOddJunkChunk?: boolean;
}

function createChunk(
  id: string,
  payload: Buffer,
): Buffer {
  const header = Buffer.alloc(8);

  header.write(id, 0, 4, "ascii");
  header.writeUInt32LE(payload.byteLength, 4);

  const padding =
    payload.byteLength % 2 === 1
      ? Buffer.from([0])
      : Buffer.alloc(0);

  return Buffer.concat([
    header,
    payload,
    padding,
  ]);
}

function createWavFixture(
  input: CreateWavFixtureInput = {},
): Uint8Array {
  const sampleRateHertz =
    input.sampleRateHertz ?? 24_000;

  const channels = input.channels ?? 1;
  const bitsPerSample =
    input.bitsPerSample ?? 16;

  const audioFormat = input.audioFormat ?? 1;
  const sampleFrames =
    input.sampleFrames ?? 2_400;

  const bytesPerSample =
    bitsPerSample / 8;

  const blockAlign =
    channels * bytesPerSample;

  const byteRate =
    sampleRateHertz * blockAlign;

  const formatPayload = Buffer.alloc(16);

  formatPayload.writeUInt16LE(
    audioFormat,
    0,
  );

  formatPayload.writeUInt16LE(
    channels,
    2,
  );

  formatPayload.writeUInt32LE(
    sampleRateHertz,
    4,
  );

  formatPayload.writeUInt32LE(
    byteRate,
    8,
  );

  formatPayload.writeUInt16LE(
    blockAlign,
    12,
  );

  formatPayload.writeUInt16LE(
    bitsPerSample,
    14,
  );

  const audioPayload = Buffer.alloc(
    sampleFrames * blockAlign,
  );

  if (bitsPerSample === 16) {
    for (
      let offset = 0;
      offset < audioPayload.byteLength;
      offset += 2
    ) {
      const sampleIndex = offset / 2;
      const sample =
        ((sampleIndex % 200) - 100) * 100;

      audioPayload.writeInt16LE(
        sample,
        offset,
      );
    }
  }
  else {
    audioPayload.fill(128);
  }

  const chunks = [
    createChunk("fmt ", formatPayload),
  ];

  if (input.includeOddJunkChunk) {
    chunks.push(
      createChunk(
        "JUNK",
        Buffer.from([1, 2, 3]),
      ),
    );
  }

  chunks.push(
    createChunk("data", audioPayload),
  );

  const riffBody = Buffer.concat([
    Buffer.from("WAVE", "ascii"),
    ...chunks,
  ]);

  const riffHeader = Buffer.alloc(8);

  riffHeader.write("RIFF", 0, 4, "ascii");
  riffHeader.writeUInt32LE(
    riffBody.byteLength,
    4,
  );

  return new Uint8Array(
    Buffer.concat([
      riffHeader,
      riffBody,
    ]),
  );
}

function assertWavError(
  operation: () => unknown,
  expectedCode:
    AudioMasterError["code"],
): void {
  assert.throws(
    operation,
    (error: unknown) =>
      error instanceof AudioMasterError &&
      error.code === expectedCode,
  );
}

test(
  "validates deterministic mono PCM 16-bit 24 kHz WAV metadata",
  () => {
    const bytes = createWavFixture();

    const metadata =
      inspectPcmS16leWav({
        bytes,
        expectedSampleRateHertz: 24_000,
        expectedChannels: 1,
      });

    assert.deepEqual(
      metadata,
      {
        mimeType: "audio/wav",
        encoding: "WAV_PCM_S16LE",
        sizeBytes: bytes.byteLength,
        sha256: createHash("sha256")
          .update(bytes)
          .digest("hex"),
        channels: 1,
        sampleRateHertz: 24_000,
        bitsPerSample: 16,
        audioDataBytes: 4_800,
        sampleFrames: 2_400,
        durationMs: 100,
      },
    );

    assert.equal(
      Object.isFrozen(metadata),
      true,
    );
  },
);

test(
  "accepts bounded ancillary chunks and odd-byte padding",
  () => {
    const bytes = createWavFixture({
      includeOddJunkChunk: true,
    });

    const first =
      inspectPcmS16leWav({
        bytes,
        expectedSampleRateHertz: 24_000,
        expectedChannels: 1,
      });

    const second =
      inspectPcmS16leWav({
        bytes: Uint8Array.from(bytes),
        expectedSampleRateHertz: 24_000,
        expectedChannels: 1,
      });

    assert.equal(first.durationMs, 100);
    assert.equal(first.sha256, second.sha256);
    assert.equal(
      first.sizeBytes,
      bytes.byteLength,
    );
  },
);

test(
  "rejects a non-PCM WAV encoding",
  () => {
    const bytes = createWavFixture({
      audioFormat: 3,
    });

    assertWavError(
      () =>
        inspectPcmS16leWav({
          bytes,
          expectedSampleRateHertz: 24_000,
          expectedChannels: 1,
        }),
      "AUDIO_MASTER_WAV_ENCODING_MISMATCH",
    );
  },
);

test(
  "rejects a WAV that is not signed 16-bit PCM",
  () => {
    const bytes = createWavFixture({
      bitsPerSample: 8,
    });

    assertWavError(
      () =>
        inspectPcmS16leWav({
          bytes,
          expectedSampleRateHertz: 24_000,
          expectedChannels: 1,
        }),
      "AUDIO_MASTER_WAV_ENCODING_MISMATCH",
    );
  },
);

test(
  "rejects an unexpected sample rate",
  () => {
    const bytes = createWavFixture({
      sampleRateHertz: 22_050,
    });

    assertWavError(
      () =>
        inspectPcmS16leWav({
          bytes,
          expectedSampleRateHertz: 24_000,
          expectedChannels: 1,
        }),
      "AUDIO_MASTER_WAV_SAMPLE_RATE_MISMATCH",
    );
  },
);

test(
  "rejects an unexpected channel count",
  () => {
    const bytes = createWavFixture({
      channels: 2,
    });

    assertWavError(
      () =>
        inspectPcmS16leWav({
          bytes,
          expectedSampleRateHertz: 24_000,
          expectedChannels: 1,
        }),
      "AUDIO_MASTER_WAV_CHANNEL_MISMATCH",
    );
  },
);

test(
  "rejects an empty WAV data chunk",
  () => {
    const bytes = createWavFixture({
      sampleFrames: 0,
    });

    assertWavError(
      () =>
        inspectPcmS16leWav({
          bytes,
          expectedSampleRateHertz: 24_000,
          expectedChannels: 1,
        }),
      "AUDIO_MASTER_WAV_INVALID",
    );
  },
);

test(
  "rejects a RIFF size inconsistent with persisted bytes",
  () => {
    const bytes = createWavFixture();
    const malformed = Uint8Array.from(bytes);

    const view = new DataView(
      malformed.buffer,
      malformed.byteOffset,
      malformed.byteLength,
    );

    view.setUint32(
      4,
      malformed.byteLength,
      true,
    );

    assertWavError(
      () =>
        inspectPcmS16leWav({
          bytes: malformed,
          expectedSampleRateHertz: 24_000,
          expectedChannels: 1,
        }),
      "AUDIO_MASTER_WAV_INVALID",
    );
  },
);
