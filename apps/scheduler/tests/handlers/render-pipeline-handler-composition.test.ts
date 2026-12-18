import assert from "node:assert/strict";
import test from "node:test";

import {
  BuildRenderPlanStepHandler,
  RenderVideoStepHandler,
  type AudioMixer,
  type FinalMediaMuxer,
  type ProductionObjectStorage,
  type SegmentRenderer,
  type SubtitleBurner,
  type VideoConcatenator,
  type VideoFfmpegRuntimeProofV1,
} from "@mediapilot/application";

import {
  IncompletePreS11StepHandlerRegistryError,
  assertCompletePreS11StepHandlerRegistry,
} from "../../src/bullmq/pre-s11-production-step-handler-registry.js";
import { createRenderPipelineProductionHandlers } from "../../src/handlers/render-pipeline-handler-composition.js";

const storage: ProductionObjectStorage = {
  async putIfAbsent() { throw new Error("composition test does not write"); },
  async head() { throw new Error("composition test does not read"); },
  async download() { throw new Error("composition test does not download"); },
  async verifyObject() { throw new Error("composition test does not verify"); },
  async delete() { throw new Error("composition test does not delete"); },
};

function registrations() {
  return createRenderPipelineProductionHandlers({
    pool: {} as Parameters<typeof createRenderPipelineProductionHandlers>[0]["pool"],
    storage,
  });
}

test("production composition exposes only the two real S10BIS-013 handlers", () => {
  const result = registrations();
  assert.deepEqual(result.map(({ jobType, stepKey }) => ({ jobType, stepKey })), [
    { jobType: "render.build_plan", stepKey: "render.build_plan" },
    { jobType: "render.video", stepKey: "render.video" },
  ]);
  assert.ok(result[0]?.handler instanceof BuildRenderPlanStepHandler);
  assert.ok(result[1]?.handler instanceof RenderVideoStepHandler);
});

test("the exact S10BIS-013 subset remains fail-closed while PRE-S11 is incomplete", () => {
  assert.throws(
    () => assertCompletePreS11StepHandlerRegistry(registrations()),
    IncompletePreS11StepHandlerRegistryError,
  );
});

test("the production composition accepts an explicit deterministic media runtime without changing its registry", () => {
  const runtime = {
    segmentRenderer: {} as SegmentRenderer,
    videoConcatenator: {} as VideoConcatenator,
    audioMixer: {} as AudioMixer,
    subtitleBurner: {} as SubtitleBurner,
    finalMediaMuxer: {} as FinalMediaMuxer,
    runtimeProof: {} as VideoFfmpegRuntimeProofV1,
  };
  const result = createRenderPipelineProductionHandlers({
    pool: {} as Parameters<typeof createRenderPipelineProductionHandlers>[0]["pool"],
    storage,
    mediaRuntime: runtime,
  });
  assert.deepEqual(result.map((item) => item.stepKey), [
    "render.build_plan",
    "render.video",
  ]);
});
