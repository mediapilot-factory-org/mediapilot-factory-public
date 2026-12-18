import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createVoiceSynthesisRequest, supertonicF1ModelV1 } from "@mediapilot/application";
import { NativeSupertonicF1Runner } from "../dist/handlers/native-supertonic-f1-runner.js";
import { SupertonicF1VoiceProvider, supertonicF1VoiceSynthesisConfigV1 } from "../dist/handlers/supertonic-f1-voice-provider.js";

const options = {
  pythonPath: "/opt/mediapilot/supertonic/venv/bin/python",
  ffmpegPath: "/usr/bin/ffmpeg",
  modelDirectory: "/opt/mediapilot/supertonic/model",
};
const config = supertonicF1VoiceSynthesisConfigV1;
const content = '<speak><mark name="first"/>Houston reçoit une alarme.<break time="250ms"/><mark name="second"/>Eagle poursuit la descente.</speak>';
const limits = { maxInputCharacters: 300, maxAudioBytes: 1_048_576, timeoutMs: 120_000, attemptNumber: 1, maxAttempts: 1 };
const productionRunId = "9fc80229-0447-45d7-833b-f7fc853879bd";
const request = createVoiceSynthesisRequest({
  input: { kind: "SSML", content }, config, limits,
  trace: { operationName: "media.generate_voice", correlationId: "image-smoke", scriptVersionId: "image-smoke",
    inputHash: createHash("sha256").update(content).digest("hex"), voiceConfigVersion: config.version, productionRunId },
});

assert.equal(process.env.MEDIAPILOT_SUPERTONIC_MODEL_DIRECTORY, options.modelDirectory);
assert.equal(config.sampleRateHertz, 24_000);
assert.equal(supertonicF1ModelV1.voice, "F1");
const absentAdmission = new SupertonicF1VoiceProvider({
  async authorize() { return false; },
  async render() { assert.fail("Missing production authority reached the native runner"); },
});
await assert.rejects(() => absentAdmission.synthesize(request), { code: "SUPERTONIC_AUTHORITY_REQUIRED" });

const runner = new NativeSupertonicF1Runner(options);
const missingModel = new NativeSupertonicF1Runner({ ...options, modelDirectory: "/opt/mediapilot/supertonic" });
await assert.rejects(() => missingModel.render({
  maxAudioBytes: limits.maxAudioBytes, timeoutMs: limits.timeoutMs,
  units: [{ markName: "missing-model", text: "Vérification.", pauseAfterMs: 0 }],
}), { code: "SUPERTONIC_RUNTIME_PIN_MISMATCH" });

// Isolation fixture exercises the actual VoiceProvider entry point. Production still requires the durable authority.
const provider = new SupertonicF1VoiceProvider({
  async authorize(input) { return input.trace.productionRunId === productionRunId; },
  render: (input) => runner.render(input),
});
const startedAt = performance.now();
const result = await provider.synthesize(request);
const audio = Buffer.from(result.audio.bytes);
assert.equal(result.metadata.provider, "SUPERTONIC");
assert.equal(result.usage.billableCharacters, 0);
assert.equal(result.timepoints.length, 2);
assert.deepEqual(result.timepoints[0], { markName: "first", timeMs: 0 });
assert(result.timepoints[1].timeMs >= 250 && result.timepoints[1].timeMs < result.audio.durationMs);
assert(audio.subarray(44).some((byte) => byte !== 0), "Supertonic F1 produced only silence");
const proof = { kind: "supertonic-f1-image-smoke.v1", scope: "ISOLATED_PROVIDER_AND_RUNNER", model: supertonicF1ModelV1,
  disclosure: "Narration de synthèse par Supertonic 3 de Supertone Inc., voix F1, variante INT8 Sherpa-ONNX.",
  weightsLicense: "BigScience OpenRAIL-M",
  sampleRate: config.sampleRateHertz, audioBytes: audio.length, durationMs: result.audio.durationMs,
  synthesisWallMs: Math.round(performance.now() - startedAt),
  sha256: createHash("sha256").update(audio).digest("hex"), timepoints: result.timepoints,
  billableCharacters: result.usage.billableCharacters, authorityAbsentRefused: true, modelAbsentRefused: true };
const directory = "/tmp/supertonic-f1-evidence";
await mkdir(directory, { recursive: false });
await Promise.all([
  writeFile(`${directory}/supertonic-f1-smoke.wav`, audio, { flag: "wx" }),
  writeFile(`${directory}/supertonic-f1-smoke.json`, `${JSON.stringify(proof, null, 2)}\n`, { flag: "wx" }),
]);
console.log(JSON.stringify(proof));
