import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { createVoiceSynthesisRequest, piperSiwisModelV1, piperSiwisQualificationV1 } from "@mediapilot/application";
import { NativePiperSiwisRunner } from "../dist/handlers/native-piper-siwis-runner.js";
import { PiperSiwisVoiceProvider, piperSiwisQualificationVoiceConfigV1 } from "../dist/handlers/piper-siwis-voice-provider.js";

const options = {
  pythonPath: "/opt/mediapilot/piper/venv/bin/python",
  ffmpegPath: "/usr/bin/ffmpeg",
  modelDirectory: "/opt/mediapilot/piper/model",
};
const limits = { maxInputCharacters: 300, maxAudioBytes: 512_000, timeoutMs: 30_000, attemptNumber: 1, maxAttempts: 1 };
const content = '<speak><mark name="first"/>Houston reçoit une alarme.<break time="250ms"/><mark name="second"/>Eagle poursuit la descente.</speak>';
const config = piperSiwisQualificationVoiceConfigV1;
const request = createVoiceSynthesisRequest({
  input: { kind: "SSML", content }, config, limits,
  trace: { operationName: "media.generate_voice", correlationId: "image-smoke", scriptVersionId: "image-smoke",
    inputHash: createHash("sha256").update(content).digest("hex"), voiceConfigVersion: config.version,
    productionRunId: "9fc80229-0447-45d7-833b-f7fc853879bd" },
});

assert.equal(piperSiwisQualificationV1.use, "INTERNAL_QUALIFICATION");
assert.equal(piperSiwisModelV1.lengthScale, 1);
assert.equal(process.env.MEDIAPILOT_PIPER_MODEL_DIRECTORY, options.modelDirectory);
const absentAdmission = new PiperSiwisVoiceProvider({
  async qualification() { return null; },
  async render() { assert.fail("Missing durable admission reached the packaged renderer"); },
});
await assert.rejects(() => absentAdmission.synthesize(request), { code: "PIPER_QUALIFICATION_REQUIRED" });

const input = { maxAudioBytes: limits.maxAudioBytes, timeoutMs: limits.timeoutMs,
  units: [{ markName: "first", text: "Houston reçoit une alarme.", pauseAfterMs: 250 },
    { markName: "second", text: "Eagle poursuit la descente.", pauseAfterMs: 0 }] };
const missingModel = new NativePiperSiwisRunner({ ...options, modelDirectory: "/opt/mediapilot/piper" });
await assert.rejects(() => missingModel.render(input), { code: "PIPER_RUNTIME_PIN_MISMATCH" });

// Diagnostic only. The Scheduler's real production entry point still requires a durable grant.
const output = await new NativePiperSiwisRunner(options).render(input);
const bytes = Buffer.from(output.wav);
assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
assert.equal(bytes.readUInt32LE(24), config.sampleRateHertz);
assert.equal(bytes.readUInt16LE(22), 1);
assert.equal(bytes.readUInt16LE(34), 16);
assert.equal(output.startSamples.length, 2);
assert.equal(output.startSamples[0], 0);
assert(output.startSamples[1] > 0 && output.startSamples[1] < (bytes.length - 44) / 2);
assert(bytes.subarray(44).some((byte) => byte !== 0), "Piper smoke produced only silence");
console.log(JSON.stringify({ kind: "piper-internal-image-smoke.v1", use: piperSiwisQualificationV1.use,
  modelRevision: piperSiwisModelV1.modelRevision, sampleRate: config.sampleRateHertz,
  audioBytes: bytes.length, sampleStarts: output.startSamples, grantAbsentRefused: true, modelAbsentRefused: true }));
