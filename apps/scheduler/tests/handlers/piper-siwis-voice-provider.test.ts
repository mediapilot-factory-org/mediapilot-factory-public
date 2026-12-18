import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { piperSiwisQualificationVoiceConfigV1, PiperSiwisVoiceProvider } from "../../src/handlers/piper-siwis-voice-provider.js";
import { NativePiperSiwisRunner } from "../../src/handlers/native-piper-siwis-runner.js";
import { createVoiceSynthesisRequest } from "@mediapilot/application";

const productionRunId = "9fc80229-0447-45d7-833b-f7fc853879bd";
const ssml = '<speak><mark name="first"/>L’alarme &amp; le radar.<break time="250ms"/><mark name="second"/>Eagle poursuit.</speak>';
const localRights = { productionRunId, use: "INTERNAL_QUALIFICATION" as const };

function request(content = ssml, runId: string | undefined = productionRunId) {
  const config = piperSiwisQualificationVoiceConfigV1;
  return createVoiceSynthesisRequest({
    input: { kind: "SSML", content },
    config,
    limits: { maxInputCharacters: 1000, maxAudioBytes: 150_000, timeoutMs: 2000, attemptNumber: 1, maxAttempts: 2 },
    trace: { operationName: "media.generate_voice", correlationId: "test-correlation", scriptVersionId: "test-script",
      inputHash: createHash("sha256").update(content).digest("hex"), voiceConfigVersion: config.version,
      ...(runId === undefined ? {} : { productionRunId: runId }) },
  });
}

function silenceWav(samples = 24_000): Buffer {
  const result = Buffer.alloc(44 + samples * 2);
  result.write("RIFF", 0);
  result.writeUInt32LE(result.length - 8, 4);
  result.write("WAVEfmt ", 8);
  result.writeUInt32LE(16, 16);
  result.writeUInt16LE(1, 20);
  result.writeUInt16LE(1, 22);
  result.writeUInt32LE(24_000, 24);
  result.writeUInt32LE(48_000, 28);
  result.writeUInt16LE(2, 32);
  result.writeUInt16LE(16, 34);
  result.write("data", 36);
  result.writeUInt32LE(samples * 2, 40);
  return result;
}

test("Piper renders the exact Core marks and pauses only within its qualified production", async () => {
  const provider = new PiperSiwisVoiceProvider({
    async qualification() { return localRights; },
    async render(input) {
      assert.deepEqual(input.units, [
        { markName: "first", text: "L’alarme & le radar.", pauseAfterMs: 250 },
        { markName: "second", text: "Eagle poursuit.", pauseAfterMs: 0 },
      ]);
      assert.equal(input.timeoutMs, 2000);
      return { wav: silenceWav(), startSamples: [0, 12_000] };
    },
  });
  const result = await provider.synthesize(request());
  assert.equal(result.audio.encoding, "WAV_PCM_S16LE");
  assert.equal(result.audio.durationMs, 1000);
  assert.deepEqual(result.timepoints, [{ markName: "first", timeMs: 0 }, { markName: "second", timeMs: 500 }]);
  assert.equal(result.usage.billableCharacters, 0);
  assert.equal(result.metadata.provider, "PIPER");
});

test("Piper refuses an absent or foreign internal rights grant before invoking the runner", async () => {
  for (const grant of [null, { ...localRights, productionRunId: "other-run" }]) {
    let calls = 0;
    const provider = new PiperSiwisVoiceProvider({
      async qualification() { return grant; },
      async render() { calls++; return { wav: silenceWav(), startSamples: [0, 12_000] }; },
    });
    await assert.rejects(() => provider.synthesize(request()), { code: "PIPER_QUALIFICATION_REQUIRED" });
    assert.equal(calls, 0);
  }
});

test("Piper refuses SSML outside the canonical mark, text and break subset", async () => {
  const provider = new PiperSiwisVoiceProvider({
    async qualification() { return localRights; },
    async render() { assert.fail("Malformed SSML reached native Piper"); },
  });
  for (const body of [
    '<speak><mark name="x"/>Teste<prosody rate="x-fast">ceci</prosody></speak>',
    '<speak><mark name="x"/>Texte &evil; inconnu.</speak>',
    '<speak><mark name="x"/>Premier.<break time="250ms"/><mark name="x"/>Second.</speak>',
  ]) {
    await assert.rejects(() => provider.synthesize(request(body)), { code: "PIPER_SSML_INVALID" });
  }
});

test("Piper refuses evidence mismatches instead of emitting estimated provider marks", async () => {
  const provider = new PiperSiwisVoiceProvider({
    async qualification() { return localRights; },
    async render() { return { wav: silenceWav(), startSamples: [0, 24_000] }; },
  });
  await assert.rejects(() => provider.synthesize(request()), { code: "PIPER_AUDIO_INVALID" });
});

test("Piper rejects a different voice config without attempting a paid or local synthesis", async () => {
  const provider = new PiperSiwisVoiceProvider({
    async qualification() { assert.fail("Wrong voice config reached qualification"); },
    async render() { assert.fail("Wrong voice config reached native Piper"); },
  });
  const original = request();
  await assert.rejects(() => provider.synthesize({ ...original, config: { ...original.config, speakingRate: 1.2 } }),
    { code: "PIPER_VOICE_CONFIG_INVALID" });
});

test("Missing native runtime returns a stable permanent error", async () => {
  const runner = new NativePiperSiwisRunner({
    pythonPath: resolve(tmpdir(), randomUUID()),
    ffmpegPath: process.execPath,
    modelDirectory: resolve(tmpdir()),
  });
  await assert.rejects(() => runner.render({
    units: [{ markName: "local", text: "Contrôle du moteur.", pauseAfterMs: 0 }],
    maxAudioBytes: 32_000,
    timeoutMs: 1000,
  }), { code: "PIPER_NATIVE_UNAVAILABLE", classification: "PERMANENT" });
});
