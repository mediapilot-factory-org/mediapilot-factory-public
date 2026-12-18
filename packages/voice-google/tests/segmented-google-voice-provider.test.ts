import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";

import {
  countGoogleSsmlBillableCharacters,
  createVoiceSynthesisRequest,
  createVoiceSynthesisResult,
  inspectPcmS16leWav,
  officialGoogleNeural2SsmlBillingPolicyV1,
  VoiceProviderError,
  type VoiceProvider,
  type VoiceSynthesisRequest,
  type VoiceSynthesisResult,
} from "@mediapilot/application";

import {
  SegmentedGoogleVoiceProvider,
  googleMaximumInputBytes,
  googleVoiceProviderName,
} from "../src/index.js";

function createLinear16Wav(
  sampleRateHertz = 24_000,
  durationMs = 100,
): Uint8Array {
  const channels = 1;
  const bitsPerSample = 16;
  const blockAlign = channels * 2;
  const sampleFrames = Math.round(
    sampleRateHertz * durationMs / 1_000,
  );
  const dataBytes = sampleFrames * blockAlign;
  const byteRate = sampleRateHertz * blockAlign;
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(buffer.byteLength - 8, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRateHertz, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);

  return new Uint8Array(buffer);
}

function logicalRequest(content: string): VoiceSynthesisRequest {
  return createVoiceSynthesisRequest({
    input: {
      kind: "SSML",
      content,
    },
    config: {
      version: "voice-config-fr-mvp-v1",
      profileKey: "french-mvp-v1",
      languageCode: "fr-FR",
      speakingRate: 1,
      pitchSemitones: 0,
      volumeGainDb: 0,
      audioEncoding: "WAV_PCM_S16LE",
      sampleRateHertz: 24_000,
    },
    limits: {
      maxInputCharacters: 128_000,
      maxAudioBytes: 32 * 1_024 * 1_024,
      timeoutMs: 120_000,
      attemptNumber: 1,
      maxAttempts: 1,
    },
    trace: {
      operationName: "media.generate_voice",
      correlationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      inputHash: "f".repeat(64),
      scriptVersionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      voiceConfigVersion: "voice-config-fr-mvp-v1",
    },
  });
}

function innerBody(content: string): string {
  assert.ok(content.startsWith("<speak>"));
  assert.ok(content.endsWith("</speak>"));
  return content.slice("<speak>".length, -"</speak>".length);
}

class CapturingVoiceProvider implements VoiceProvider {
  public readonly requests: VoiceSynthesisRequest[] = [];

  public async synthesize(
    request: VoiceSynthesisRequest,
  ): Promise<VoiceSynthesisResult> {
    this.requests.push(request);
    const marks = [
      ...request.input.content.matchAll(
        /<mark name="([^"]+)"\/>/gu,
      ),
    ].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    );

    return createVoiceSynthesisResult({
      request,
      audio: {
        bytes: createLinear16Wav(),
        encoding: "WAV_PCM_S16LE",
        sampleRateHertz: 24_000,
        durationMs: 100,
      },
      timepoints: marks.map((markName, index) => ({
        markName,
        timeMs: Math.min(99, 25 + index * 25),
      })),
      usage: {
        inputCharacters: request.inputCharacters,
        billableCharacters: request.inputCharacters,
      },
      metadata: {
        provider: googleVoiceProviderName,
      },
    });
  }
}

test(
  "keeps one short canonical AudioMaster v2 document as one physical request",
  async () => {
    const content =
      '<speak><mark name="mark-1"/>Bonjour.</speak>';
    const request = logicalRequest(content);
    const delegate = new CapturingVoiceProvider();
    const provider = new SegmentedGoogleVoiceProvider(delegate);

    const result = await provider.synthesize(request);
    const billing = countGoogleSsmlBillableCharacters(
      content,
      officialGoogleNeural2SsmlBillingPolicyV1,
    );

    assert.equal(delegate.requests.length, 1);
    assert.equal(delegate.requests[0]?.input.content, content);
    assert.equal(
      result.usage.billableCharacters,
      billing.billableCharacters,
    );
    assert.deepEqual(result.timepoints, [
      { markName: "mark-1", timeMs: 25 },
    ]);
  },
);

test(
  "segments one long canonical AudioMaster v2 document only at mark boundaries and reconstructs it exactly",
  async () => {
    const firstBlock =
      `<mark name="mark-1"/>${"Bonjour le monde. ".repeat(170)}`;
    const secondBlock =
      `<mark name="mark-2"/>${"Voici la suite. ".repeat(190)}`;
    const content = `<speak>${firstBlock}${secondBlock}</speak>`;
    const request = logicalRequest(content);
    const delegate = new CapturingVoiceProvider();
    const provider = new SegmentedGoogleVoiceProvider(delegate);

    const result = await provider.synthesize(request);

    assert.equal(delegate.requests.length, 2);
    assert.equal(
      delegate.requests.every(
        (item) =>
          Buffer.byteLength(item.input.content, "utf8") <=
          googleMaximumInputBytes,
      ),
      true,
    );
    assert.equal(
      delegate.requests.map((item) => innerBody(item.input.content)).join(""),
      innerBody(content),
    );

    const inspection = inspectPcmS16leWav({
      bytes: result.audio.bytes,
      expectedSampleRateHertz: 24_000,
      expectedChannels: 1,
    });
    assert.equal(inspection.durationMs, 200);
    assert.equal(result.audio.durationMs, 200);
    assert.deepEqual(result.timepoints, [
      { markName: "mark-1", timeMs: 25 },
      { markName: "mark-2", timeMs: 125 },
    ]);

    const billing = countGoogleSsmlBillableCharacters(
      request.input.content,
      officialGoogleNeural2SsmlBillingPolicyV1,
    );
    assert.deepEqual(result.usage, {
      inputCharacters: request.inputCharacters,
      billableCharacters: billing.billableCharacters,
    });
    assert.ok(
      result.usage.billableCharacters <
        result.usage.inputCharacters,
    );
    assert.deepEqual(result.metadata, {
      provider: googleVoiceProviderName,
    });
  },
);

test(
  "fails before transport when one ScriptUnit block cannot fit one synchronous Google request",
  async () => {
    const content =
      `<speak><mark name="mark-1"/>${"é".repeat(2_501)}</speak>`;
    const request = logicalRequest(content);
    const delegate = new CapturingVoiceProvider();
    const provider = new SegmentedGoogleVoiceProvider(delegate);

    await assert.rejects(
      provider.synthesize(request),
      (error: unknown) =>
        error instanceof VoiceProviderError &&
        error.classification === "VALIDATION" &&
        error.code === "GOOGLE_TTS_INPUT_TOO_LARGE",
    );
    assert.equal(delegate.requests.length, 0);
  },
);

test(
  "rejects concatenated speak documents because transport segmentation must not change logical AudioMaster authority",
  async () => {
    const request = logicalRequest(
      '<speak><mark name="mark-1"/>Un.</speak>' +
      '<speak><mark name="mark-2"/>Deux.</speak>',
    );
    const delegate = new CapturingVoiceProvider();
    const provider = new SegmentedGoogleVoiceProvider(delegate);

    await assert.rejects(
      provider.synthesize(request),
      (error: unknown) =>
        error instanceof VoiceProviderError &&
        error.classification === "VALIDATION" &&
        error.code === "GOOGLE_TTS_SEGMENTATION_INVALID",
    );
    assert.equal(delegate.requests.length, 0);
  },
);
