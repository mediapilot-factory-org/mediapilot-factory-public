import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import { approvedVarietyPolicyV1, createRenderPlanFreezeV1, createRenderPlanV1, evaluateVarietyV1, validateRenderPlanFreezeV1, type RenderPlanFreezeV1, type RenderPlanValidationReportV1 } from "@mediapilot/domain";
import { computeSegmentRenderIdentityV1, createSegmentRenderRequestV1, rehydrateSegmentManifestV1, rehydrateSegmentRenderRequestV1, rehydrateSegmentRenderResultV1, RenderSegment, SegmentRenderError, type SegmentRenderer, type SegmentRenderRequestV1, type VideoFfmpegRuntimeProofV1 } from "../src/index.js";

const evidence = resolve(import.meta.dirname, "../../../docs/evidence/s8-007");
const segmentEvidence = resolve(import.meta.dirname, "../../../docs/evidence/s9-001");
const capabilities = ["encoder:libx264", "filter:crop", "filter:format", "filter:scale", "filter:zoompan", "format:lavfi", "protocol:file"];
const runtime: VideoFfmpegRuntimeProofV1 = Object.freeze({ schemaVersion: "video-ffmpeg-runtime-proof.v1", runtimeVersion: "test-runtime-v1", ffmpegVersion: "8.1.2", ffprobeVersion: "8.1.2", imageReference: "registry.invalid/ffmpeg:8.1.2@sha256:" + "1".repeat(64), imageDigest: "1".repeat(64), platform: "linux", architecture: "amd64", capabilities: Object.freeze(capabilities), capabilitiesHash: createHash("sha256").update(JSON.stringify(capabilities)).digest("hex"), reportHash: "2".repeat(64) });

async function load(name: string): Promise<unknown> { return JSON.parse(await readFile(resolve(evidence, name), "utf8")); }
async function templateInput() { return { freeze: await load("02-template-only-pass.freeze.json") as RenderPlanFreezeV1, validationReport: await load("02-template-only-pass.report.json") as RenderPlanValidationReportV1, sceneId: "validation-scene", runtime }; }
function media(frameCount = 30) { return { codecName: "h264" as const, profile: "High" as const, level: 40 as const, pixelFormat: "yuv420p" as const, width: 1920 as const, height: 1080 as const, frameRate: "30/1" as const, timeBase: "1/90000" as const, frameCount, durationMs: Math.round(frameCount * 1_000 / 30), audioStreamCount: 0 as const }; }

test("prepares a deterministic TEMPLATE_ONLY request from an exact S8 PASS", async () => {
  const input = await templateInput(); const first = createSegmentRenderRequestV1(input); const second = createSegmentRenderRequestV1(input);
  assert.deepEqual(first.request, second.request); assert.equal(first.sourceBytes, null); assert.equal(first.request.source.kind, "TEMPLATE_ONLY"); assert.equal(first.request.movement, "STATIC");
  assert.match(first.request.renderIdentity, /^segment-render\.v1:[0-9a-f]{64}$/u); assert(Object.isFrozen(first.request.scene));
  assert.deepEqual(rehydrateSegmentRenderRequestV1(JSON.parse(JSON.stringify(first.request))), first.request);
});

test("render identity covers every normative family and ignores object insertion order", async () => {
  const request = createSegmentRenderRequestV1(await templateInput()).request; const { renderIdentity: _ignored, ...payload } = request;
  const reversed = Object.fromEntries(Object.entries(payload).reverse()) as Omit<SegmentRenderRequestV1, "renderIdentity">;
  assert.equal(computeSegmentRenderIdentityV1(payload), computeSegmentRenderIdentityV1(reversed));
  const variants: Array<Omit<SegmentRenderRequestV1, "renderIdentity">> = [
    { ...payload, freezeContentHash: "3".repeat(64) }, { ...payload, validationReportContentHash: "4".repeat(64) }, { ...payload, sourceRenderPlanContentHash: "5".repeat(64) },
    { ...payload, frozenRenderPlanContentHash: "6".repeat(64) }, { ...payload, scene: { ...payload.scene, frameCount: payload.scene.frameCount + 1 } },
    { ...payload, templateContentHash: "7".repeat(64) }, { ...payload, varietyPolicyHash: "8".repeat(64) }, { ...payload, renderProfileContentHash: "9".repeat(64) },
    { ...payload, segmentPolicyContentHash: "a".repeat(64) }, { ...payload, runtime: { ...payload.runtime, reportHash: "b".repeat(64) } },
  ];
  for (const variant of variants) assert.notEqual(computeSegmentRenderIdentityV1(variant), request.renderIdentity);
});

test("strict request parser rejects foreign data, accessors, prototypes, sparse arrays, and non-finite values", async () => {
  const request = JSON.parse(JSON.stringify(createSegmentRenderRequestV1(await templateInput()).request)) as Record<string, unknown>;
  assert.throws(() => rehydrateSegmentRenderRequestV1({ ...request, foreign: true }), SegmentRenderError);
  const accessor = { ...request }; Object.defineProperty(accessor, "workspaceId", { enumerable: true, get: () => "workspace" }); assert.throws(() => rehydrateSegmentRenderRequestV1(accessor), SegmentRenderError);
  assert.throws(() => rehydrateSegmentRenderRequestV1(Object.assign(Object.create({ inherited: true }), request)), SegmentRenderError);
  const sparse = structuredClone(request) as { runtime: { capabilities: string[] } }; sparse.runtime.capabilities = new Array(2); sparse.runtime.capabilities[1] = "filter:scale"; assert.throws(() => rehydrateSegmentRenderRequestV1(sparse), SegmentRenderError);
  const infinite = structuredClone(request) as { scene: { durationMs: number } }; infinite.scene.durationMs = Number.POSITIVE_INFINITY; assert.throws(() => rehydrateSegmentRenderRequestV1(infinite), SegmentRenderError);
  const malformedRuntime = structuredClone(request) as { runtime: { capabilities: unknown } }; malformedRuntime.runtime.capabilities = null; assert.throws(() => rehydrateSegmentRenderRequestV1(malformedRuntime), SegmentRenderError);
  const invalidMovement = structuredClone(request) as unknown as SegmentRenderRequestV1; const { renderIdentity: _identity, ...payload } = invalidMovement; const divergent = { ...payload, movement: "SLOW_ZOOM_IN" as const }; assert.throws(() => rehydrateSegmentRenderRequestV1({ ...divergent, renderIdentity: computeSegmentRenderIdentityV1(divergent) }), SegmentRenderError);
});

test("refuses a non-PASS or mismatched report before calling the renderer", async () => {
  const input = await templateInput(); const report = await load("03-invalid-fail.report.json") as RenderPlanValidationReportV1; let called = false;
  const renderer: SegmentRenderer = { async render() { called = true; throw new Error("must not run"); } };
  await assert.rejects(() => new RenderSegment(renderer).execute({ ...input, validationReport: report }), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_EVIDENCE_INVALID"); assert.equal(called, false);
});

test("creates immutable canonical manifest/result and rejects tampering", async () => {
  const renderer: SegmentRenderer = { async render(input) { return { bytes: new Uint8Array([0, 1, 2, 3]), media: media(input.request.scene.frameCount) }; } };
  const rendered = await new RenderSegment(renderer).execute(await templateInput()); assert.equal(rendered.result.manifest.outputBytes, 4); assert(Object.isFrozen(rendered.result.manifest.media));
  assert.deepEqual(rehydrateSegmentManifestV1(JSON.parse(JSON.stringify(rendered.result.manifest))), rendered.result.manifest); assert.deepEqual(rehydrateSegmentRenderResultV1(JSON.parse(JSON.stringify(rendered.result))), rendered.result);
  assert.throws(() => rehydrateSegmentManifestV1({ ...rendered.result.manifest, outputBytes: 5 }), SegmentRenderError);
});

test("binds exact ASSET bytes to static and movement S8 PASS freezes", async () => {
  const bytes = new Uint8Array(await readFile(resolve(segmentEvidence, "reference.png")));
  const staticInput = { freeze: JSON.parse(await readFile(resolve(segmentEvidence, "asset-static.freeze.json"), "utf8")) as RenderPlanFreezeV1, validationReport: JSON.parse(await readFile(resolve(segmentEvidence, "asset-static.validation-report.json"), "utf8")) as RenderPlanValidationReportV1, sceneId: "s9-001-static-scene-1", runtime, asset: { fileName: "reference.png", mediaType: "image/png" as const, bytes } };
  const movementInput = { freeze: JSON.parse(await readFile(resolve(segmentEvidence, "asset-movement.freeze.json"), "utf8")) as RenderPlanFreezeV1, validationReport: JSON.parse(await readFile(resolve(segmentEvidence, "asset-movement.validation-report.json"), "utf8")) as RenderPlanValidationReportV1, sceneId: "s9-001-movement-scene-2", runtime, asset: { fileName: "reference.png", mediaType: "image/png" as const, bytes } };
  const staticRequest = createSegmentRenderRequestV1(staticInput).request; const movementRequest = createSegmentRenderRequestV1(movementInput).request;
  assert.equal(staticRequest.source.kind, "ASSET"); assert.equal(staticRequest.movement, "STATIC"); assert.equal(movementRequest.movement, "SLOW_ZOOM_IN"); assert.notEqual(staticRequest.renderIdentity, movementRequest.renderIdentity);
  assert.throws(() => createSegmentRenderRequestV1({ ...staticInput, asset: { ...staticInput.asset, bytes: new Uint8Array([1]) } }), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_INPUT_INVALID");
  for (const fileName of ["../reference.png", "C:\\reference.png", "reference.png\u0000", "reference.exe"]) assert.throws(() => createSegmentRenderRequestV1({ ...staticInput, asset: { ...staticInput.asset, fileName } }), SegmentRenderError);
});

for (const framing of [
  { name: "crop", cropNormalizedXYWH: [0.1, 0.1, 0.8, 0.8] as const },
  { name: "motion", cropNormalizedXYWH: [0, 0, 1, 1] as const, motion: {
    schemaVersion: "documentary-shot-motion.v1" as const,
    start: { zoom: 1.1, focusX: 0.2, focusY: 0.5 },
    end: { zoom: 1.5, focusX: 0.8, focusY: 0.5 },
  } },
]) test(`a direct storyboard render rejects unauthorized ${framing.name} or altered attribution`, async () => {
  const baseline = JSON.parse(await readFile(resolve(segmentEvidence, "asset-static.freeze.json"), "utf8")) as RenderPlanFreezeV1;
  const { schemaVersion: _schema, contentHash: _hash, ...planInput } = baseline.sourceRenderPlan;
  const plan = createRenderPlanV1({ ...planInput, scenes: planInput.scenes.map((scene, index) => index !== 0 ? scene : {
    ...scene,
    storyboard: { layout: "SUCCESSIVE_SHOTS", shots: [{
      usageSlot: "primary", durationMs: scene.durationMs, cropNormalizedXYWH: framing.cropNormalizedXYWH,
      ...(framing.motion === undefined ? {} : { motion: framing.motion }),
      scaleLabel: null, attribution: "Frozen institutional credit",
    }], manufactureDisclaimer: null },
  }) });
  const variety = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: plan, sceneSelections: baseline.sceneSelections, historicalRenderPlans: [] });
  const freeze = createRenderPlanFreezeV1({ sourceRenderPlan: plan, varietyReport: variety, sceneSelections: baseline.sceneSelections,
    historicalRenderPlans: [], assets: baseline.assets, storyId: baseline.storyId, frozenAt: baseline.frozenAt });
  const validationReport = validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: freeze.expectedUsageLedgerEntries });
  assert.equal(validationReport.verdict, "PASS");
  const bytes = new Uint8Array(await readFile(resolve(segmentEvidence, "reference.png")));
  const input = { freeze, validationReport, sceneId: plan.scenes[0]!.sceneId, runtime,
    storyboardAssets: [{ usageSlot: "primary", fileName: "shot-1.png", mediaType: "image/png" as const, bytes, attribution: "Frozen institutional credit" }] };
  assert.throws(() => createSegmentRenderRequestV1(input), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_EVIDENCE_INVALID");
  assert.throws(() => createSegmentRenderRequestV1({ ...input, storyboardAssets: input.storyboardAssets.map((asset) => ({ ...asset, attribution: "Substituted credit" })) }),
    (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_INPUT_INVALID");
});
