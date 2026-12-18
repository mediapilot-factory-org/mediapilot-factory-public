import assert from "node:assert/strict";
import test from "node:test";

import {
  createVoiceSynthesisRequest,
} from "@mediapilot/application";

import {
  GoogleVoiceProvider,
  googleVoiceProviderName,
} from "../src/index.js";

const liveSmokeEnabled =
  process.env["MEDIAPILOT_GOOGLE_TTS_LIVE_SMOKE"] === "1";

function requiredEnvironment(name: string): string {
  const value = process.env[name];

  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(
      `${name} is required when the live Google TTS smoke test is enabled`,
    );
  }

  return value;
}

function liveTimeoutMs(): number {
  const raw = process.env[
    "MEDIAPILOT_GOOGLE_TTS_LIVE_TIMEOUT_MS"
  ];

  if (raw === undefined) {
    return 30_000;
  }

  const value = Number(raw);

  if (
    !Number.isInteger(value) ||
    value < 1_000 ||
    value > 60_000
  ) {
    throw new Error(
      "MEDIAPILOT_GOOGLE_TTS_LIVE_TIMEOUT_MS must be an integer between 1000 and 60000",
    );
  }

  return value;
}

test(
  "performs an opt-in bounded live Google TTS smoke test",
  {
    skip: !liveSmokeEnabled,
    timeout: 65_000,
  },
  async () => {
    const provider = new GoogleVoiceProvider({
      accessToken: requiredEnvironment(
        "GOOGLE_TTS_ACCESS_TOKEN",
      ),
      quotaProjectId: requiredEnvironment(
        "GOOGLE_CLOUD_QUOTA_PROJECT",
      ),
      voiceNameByProfileKey: {
        "s6-002-live-smoke": "fr-FR-Neural2-F",
      },
    });

    const result = await provider.synthesize(
      createVoiceSynthesisRequest({
        input: {
          kind: "SSML",
          content:
            '<speak><mark name="start"/>Bonjour depuis MediaPilot Factory.</speak>',
        },
        config: {
          version: "s6-002-live-smoke-v1",
          profileKey: "s6-002-live-smoke",
          languageCode: "fr-FR",
          speakingRate: 1,
          pitchSemitones: 0,
          volumeGainDb: 0,
          audioEncoding: "WAV_PCM_S16LE",
          sampleRateHertz: 24_000,
        },
        limits: {
          maxInputCharacters: 1_024,
          maxAudioBytes: 4 * 1024 * 1024,
          timeoutMs: liveTimeoutMs(),
          attemptNumber: 1,
          maxAttempts: 1,
        },
        trace: {
          operationName: "GoogleTtsLiveSmokeTest",
          correlationId: "google-tts-live-smoke-v1",
          inputHash: "0".repeat(64),
          scriptVersionId: "google-tts-live-smoke-v1",
          voiceConfigVersion: "s6-002-live-smoke-v1",
        },
      }),
    );

    assert.equal(
      result.metadata.provider,
      googleVoiceProviderName,
    );
    assert.equal(result.audio.encoding, "WAV_PCM_S16LE");
    assert.equal(result.audio.sampleRateHertz, 24_000);
    assert.ok(result.audio.bytes.byteLength > 44);
    assert.ok(result.audio.durationMs > 0);
    assert.equal(
      result.usage.billableCharacters,
      result.usage.inputCharacters,
    );
    assert.ok(
      result.timepoints.some(
        (timepoint) => timepoint.markName === "start",
      ),
    );
  },
);
