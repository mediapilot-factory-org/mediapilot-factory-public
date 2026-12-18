import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import {
  createFinalMediaIdentityV1,
  prepareFinalMediaManifestV1,
  ProductionThumbnailStepHandler,
  QualityRunStepHandler,
  ReviewProductionStepHandler,
  type FfprobeQualityInspector,
  type ProductionObjectStorage,
} from "@mediapilot/application";
import { officialVideoFfmpegRuntimeProofV1 } from "@mediapilot/video-ffmpeg";

import { createQcThumbnailProductionReviewHandlers } from "../../src/handlers/qc-thumbnail-production-review-handler-composition.js";
import { PostgresQualityRunAuthorityReader } from "../../src/handlers/postgres-qc-thumbnail-authority-readers.js";

const storage: ProductionObjectStorage = {
  async putIfAbsent() { throw new Error("composition must not write"); },
  async head() { throw new Error("composition must not read"); },
  async download() { throw new Error("composition must not download"); },
  async verifyObject() { throw new Error("composition must not verify"); },
  async delete() { throw new Error("composition must not delete"); },
};

test("S10BIS-014 composition exposes exactly the three real final PRE-S11 handlers", () => {
  const handlers = createQcThumbnailProductionReviewHandlers({
    pool: {} as Parameters<typeof createQcThumbnailProductionReviewHandlers>[0]["pool"],
    storage,
    qualityAuthorities: { async findForQualityRun() { return null; } },
    qualityPolicyMaterializer: { async materializeForQualityRun() {} },
    qualityPolicyAuthorities: { async findForQualityRun() { return null; } },
    thumbnailAuthorities: { async findRuntimeForThumbnail() { return null; }, async findForThumbnail() { return null; } },
    reviewAuthorities: { async findForHumanDecision() { return null; }, async findForStep() { return null; }, async findReviewerRole() { return null; } },
  });
  assert.deepEqual(handlers.map(({ jobType, stepKey }) => ({ jobType, stepKey })), [
    { jobType: "quality.run", stepKey: "quality.run" },
    { jobType: "media.thumbnail", stepKey: "media.thumbnail" },
    { jobType: "review.production", stepKey: "review.production" },
  ]);
  assert.ok(handlers[0]?.handler instanceof QualityRunStepHandler);
  assert.ok(handlers[1]?.handler instanceof ProductionThumbnailStepHandler);
  assert.ok(handlers[2]?.handler instanceof ReviewProductionStepHandler);
});

test("quality.run accepts an explicit deterministic inspector without changing the production subset", () => {
  const qualityInspector = {} as FfprobeQualityInspector;
  const handlers = createQcThumbnailProductionReviewHandlers({
    pool: {} as Parameters<typeof createQcThumbnailProductionReviewHandlers>[0]["pool"],
    storage,
    qualityAuthorities: { async findForQualityRun() { return null; } },
    qualityPolicyMaterializer: { async materializeForQualityRun() {} },
    qualityPolicyAuthorities: { async findForQualityRun() { return null; } },
    qualityInspector,
  });
  const qualityHandler = handlers[0]?.handler as unknown as Record<string, unknown>;

  assert.equal(qualityHandler["inspector"], qualityInspector);
  assert.deepEqual(handlers.map((item) => item.stepKey), [
    "quality.run",
    "media.thumbnail",
    "review.production",
  ]);
});

test("quality.run PostgreSQL/Object Storage authority streams FinalMedia to a controlled file and cleans it", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "mpf-quality-reader-test-")));
  try {
    const bytes = new Uint8Array(64);
    bytes.set(new TextEncoder().encode("ftyp"), 4);
    const identity = createFinalMediaIdentityV1({
      workspaceId: "workspace-stream", productionRunId: "production-stream", workflowRunId: "workflow-stream", renderPlanId: "render-plan-stream",
      renderPlanFreezeIdentity: "freeze-stream", renderPlanFreezeHash: "1".repeat(64), validationReportHash: "2".repeat(64), videoMasterIdentity: "video-stream", videoMasterManifestHash: "3".repeat(64), videoMasterSha256: "4".repeat(64), subtitleBurnIdentity: "subtitle-stream", subtitleBurnManifestHash: "5".repeat(64), subtitleBurnSha256: "6".repeat(64), audioMixIdentity: "audio-stream", audioMixManifestHash: "7".repeat(64), audioMixSha256: "8".repeat(64), runtimeReportHash: officialVideoFfmpegRuntimeProofV1.reportHash,
    });
    const manifest = prepareFinalMediaManifestV1(identity, bytes, { container: "mp4", durationMs: 1_000, videoStreamCount: 1, audioStreamCount: 1, subtitleStreamCount: 0, video: { codecName: "h264", profile: "High", pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000" }, audio: { codecName: "aac", profile: "LC", sampleRateHertz: 48_000, channels: 2, channelLayout: "stereo" } });
    const manifestKey = `${manifest.objectKey}.manifest.json`;
    const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
    const pool = { async query() { return { rowCount: 1, rows: [{ workspace_id: identity.workspaceId, production_run_id: identity.productionRunId, workflow_run_id: identity.workflowRunId, step_run_id: "quality-step-stream", object_key: manifest.objectKey, size_bytes: bytes.byteLength, sha256: manifest.outputSha256, metadata: { finalMediaIdentity: identity.identity, manifestObjectKey: manifestKey, finalMediaManifestContentHash: manifest.contentHash } }] }; } };
    const downloaded: string[] = [];
    const streamedStorage: ProductionObjectStorage = {
      async putIfAbsent() { throw new Error("not called"); }, async head() { throw new Error("not called"); }, async verifyObject() { throw new Error("not called"); }, async delete() { throw new Error("not called"); },
      async download(objectKey) { downloaded.push(objectKey); const value = objectKey === manifestKey ? manifestBytes : bytes; return Readable.from([value.subarray(0, 7), value.subarray(7, 23), value.subarray(23)]); },
    };
    const authority = await new PostgresQualityRunAuthorityReader(pool as never, streamedStorage, root).findForQualityRun({ workflowRunId: identity.workflowRunId, stepRunId: "quality-step-stream" });
    assert.ok(authority);
    assert.deepEqual(downloaded, [manifestKey, manifest.objectKey]);
    assert.equal(authority.finalMediaFile.bytes, bytes.byteLength);
    assert.equal(authority.finalMediaFile.sha256, manifest.outputSha256);
    assert.equal((await stat(authority.finalMediaFile.path)).isFile(), true);
    assert.equal("finalMediaBytes" in authority, false);
    await authority.finalMediaFile.cleanup();
    assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});
