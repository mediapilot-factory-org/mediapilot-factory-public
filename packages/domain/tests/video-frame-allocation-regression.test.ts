import assert from "node:assert/strict";
import test from "node:test";

import {
  computeSegmentFrameCountV1,
  officialVideoRenderProfileV1,
} from "../src/index.js";

test("contiguous scene frame allocation does not accumulate per-scene ceiling drift", () => {
  // First 10 real S10BIS-019 frozen-scene durations.
  const durationsMs = [
    3579,
    4738,
    4084,
    4362,
    4530,
    4562,
    4034,
    4271,
    3627,
    4066,
  ] as const;

  let startMs = 0;

  const allocatedFrames = durationsMs.map((durationMs) => {
    const frameCount = computeSegmentFrameCountV1(
      durationMs,
      officialVideoRenderProfileV1,
      startMs,
    );

    startMs += durationMs;
    return frameCount;
  });

  const actualTotalFrames = allocatedFrames.reduce(
    (total, value) => total + value,
    0,
  );

  const expectedTotalFrames = Math.ceil(
    startMs *
      officialVideoRenderProfileV1.frameRate.numerator /
      (
        1_000 *
        officialVideoRenderProfileV1.frameRate.denominator
      ),
  );

  assert.equal(startMs, 41_853);
  assert.equal(expectedTotalFrames, 1_256);

  assert.equal(
    actualTotalFrames,
    expectedTotalFrames,
    "contiguous scenes must quantize cumulative boundaries instead of ceiling each duration independently",
  );
});
