import assert from "node:assert/strict";
import test from "node:test";

import { AudioMixError, MixNarrationAndMusic } from "../src/index.js";
import { baseFixture, measurements, mixerFor, pass, processorProof, Store, wavFrames } from "./audio-mixing-test-fixtures.js";

test("narration-only is promoted once and reused without a second mixer call", async () => { const input = await baseFixture(false); const calls = { value: 0 }; const useCase = new MixNarrationAndMusic(mixerFor(input, calls), new Store()); const first = await useCase.execute(input); const second = await useCase.execute(input); assert.equal(first.outcome, "CREATED"); assert.equal(second.outcome, "REUSED"); assert.equal(calls.value, 1); });
test("corrupt narration is refused before FFmpeg", async () => { const input = await baseFixture(false); const calls = { value: 0 }; const corrupt = { ...input, narration: { ...input.narration, bytes: Uint8Array.from(input.narration.bytes, (value, index) => index === 50 ? value ^ 1 : value) } }; await assert.rejects(() => new MixNarrationAndMusic(mixerFor(input, calls), new Store()).execute(corrupt), (error: unknown) => error instanceof AudioMixError && error.code === "AUDIO_MIX_NARRATION_INVALID"); assert.equal(calls.value, 0); });
test("ceil-quantized narration frames remain valid AudioMaster evidence", async () => {
  const durationMs = 3_000;
  const sampleFrames = 71_996;
  const evidence = {
    bytes: wavFrames(sampleFrames),
    inputMeasurements: measurements(durationMs, { sampleFrames }),
    outputMeasurements: measurements(durationMs, { sampleFrames }),
    processorProof,
    firstPass: pass,
    secondPass: pass,
  };
  const input = await baseFixture(false, 1_000, evidence);
  const calls = { value: 0 };
  const result = await new MixNarrationAndMusic(mixerFor(input, calls), new Store()).execute(input);
  assert.equal(result.outcome, "CREATED");
  assert.equal(calls.value, 1);
});

test("ceil-quantized mixed output frames remain valid for the target duration", async () => {
  const input = await baseFixture(false);
  const calls = { value: 0 };
  const result = await new MixNarrationAndMusic(mixerFor(input, calls, { sampleFrames: 71_996 }), new Store()).execute(input);
  assert.equal(result.outcome, "CREATED");
  assert.equal(result.manifest.media.sampleFrames, 71_996);
  assert.equal(calls.value, 1);
});
