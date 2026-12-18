import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { createVoiceSynthesisRequest } from "@mediapilot/application";
import { NativeSupertonicF1Runner } from "../../src/handlers/native-supertonic-f1-runner.js";
import { SupertonicF1VoiceProvider, supertonicF1VoiceSynthesisConfigV1 } from "../../src/handlers/supertonic-f1-voice-provider.js";

const ssml = '<speak><mark name="first"/>L’alarme &amp; le radar.<break time="250ms"/><mark name="second"/>Eagle poursuit.</speak>';
const runId = "9fc80229-0447-45d7-833b-f7fc853879bd";

function request(content = ssml) {
  const config = supertonicF1VoiceSynthesisConfigV1;
  return createVoiceSynthesisRequest({
    input: { kind: "SSML", content }, config,
    limits: { maxInputCharacters: 1000, maxAudioBytes: 150_000, timeoutMs: 2000, attemptNumber: 1, maxAttempts: 2 },
    trace: { operationName: "media.generate_voice", correlationId: "test", scriptVersionId: "script",
      inputHash: createHash("sha256").update(content).digest("hex"), voiceConfigVersion: config.version,
      productionRunId: runId },
  });
}

function fixtureWav(samples = 24_000): Buffer {
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(24_000, 24);
  wav.writeUInt32LE(48_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  wav.writeInt16LE(1024, 44);
  return wav;
}

test("Supertonic F1 produces AudioMaster WAV and actual marks with no billable characters", async () => {
  const provider = new SupertonicF1VoiceProvider({
    async authorize(input) { return input.trace.productionRunId === runId; },
    async render(input) {
      assert.deepEqual(input.units, [
        { markName: "first", text: "L’alarme & le radar.", pauseAfterMs: 250 },
        { markName: "second", text: "Eagle poursuit.", pauseAfterMs: 0 },
      ]);
      assert.equal(input.timeoutMs, 2000);
      return { wav: fixtureWav(), startSamples: [0, 12_000] };
    },
  });
  const result = await provider.synthesize(request());
  assert.equal(result.audio.encoding, "WAV_PCM_S16LE");
  assert.equal(result.audio.sampleRateHertz, 24_000);
  assert.equal(result.audio.durationMs, 1000);
  assert.deepEqual(result.timepoints, [{ markName: "first", timeMs: 0 }, { markName: "second", timeMs: 500 }]);
  assert.equal(result.usage.billableCharacters, 0);
  assert.equal(result.metadata.provider, "SUPERTONIC");
});

test("Supertonic F1 refuses missing production authority, a divergent profile, or noncanonical SSML before rendering", async () => {
  const provider = new SupertonicF1VoiceProvider({
    async authorize(input) { return input.trace.productionRunId === runId; },
    async render() { assert.fail("An inadmissible request reached the renderer"); },
  });
  const input = request();
  await assert.rejects(() => provider.synthesize({ ...input, trace: { ...input.trace, productionRunId: "foreign-run" } }),
    { code: "SUPERTONIC_AUTHORITY_REQUIRED", classification: "AUTH" });
  await assert.rejects(() => provider.synthesize({ ...input, config: { ...input.config, speakingRate: 1.2 } }),
    { code: "SUPERTONIC_VOICE_CONFIG_INVALID" });
  await assert.rejects(() => provider.synthesize({ ...input, trace: { ...input.trace, inputHash: "a".repeat(64) } }),
    { code: "SUPERTONIC_SSML_INVALID" });
  for (const content of [
    '<speak><mark name="first"/>L’alarme est <audio src="media.wav"/>signalée.</speak>',
    '<speak><mark name="first"/>L’alarme &invalid; le radar.</speak>',
    '<speak><mark name="first"/>Texte.<break time="250ms"/><mark name="first"/>Encore.</speak>',
    '<speak><mark name="first"/>Texte.<break time="1001ms"/><mark name="second"/>Encore.</speak>',
  ]) await assert.rejects(() => provider.synthesize(request(content)), { code: "SUPERTONIC_SSML_INVALID" });
});

test("Supertonic F1 rejects divergent sample offsets and malformed PCM", async () => {
  for (const badOutput of [
    { wav: fixtureWav(), startSamples: [0, 24_000] },
    { wav: fixtureWav(), startSamples: [0, 0] },
    { wav: fixtureWav().subarray(0, 64), startSamples: [0, 12_000] },
  ]) {
    const provider = new SupertonicF1VoiceProvider({ async authorize() { return true; }, async render() { return badOutput; } });
    await assert.rejects(() => provider.synthesize(request()), { code: "SUPERTONIC_AUDIO_INVALID" });
  }
});

test("Supertonic F1 requires an explicit canonical runtime path and fails closed on a missing executable", async () => {
  const options = { pythonPath: resolve(tmpdir(), randomUUID()), ffmpegPath: process.execPath, modelDirectory: resolve(tmpdir()) };
  assert.throws(() => new NativeSupertonicF1Runner({ ...options, pythonPath: "python" }), { code: "SUPERTONIC_NATIVE_UNAVAILABLE" });
  const runner = new NativeSupertonicF1Runner(options);
  const input = { units: [{ markName: "first", text: "Vérification.", pauseAfterMs: 0 }], maxAudioBytes: 32_000, timeoutMs: 1000 };
  await assert.rejects(() => runner.render({ ...input, maxAudioBytes: 44 }), { code: "SUPERTONIC_NATIVE_INVALID" });
  await assert.rejects(() => runner.render(input), { code: "SUPERTONIC_NATIVE_UNAVAILABLE", classification: "PERMANENT" });
});
