import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { RenderSegment, createSegmentRenderRequestV1, type ObjectStorageObject, type ObjectStoragePutIfAbsentRequest, type VideoConcatSegmentV1, type VideoMasterFilePutIfAbsentRequest, type VideoMasterStorage } from "@mediapilot/application";
import { approvedVarietyPolicyV1, createRenderPlanFreezeV1, createRenderPlanV1, evaluateVarietyV1, validateRenderPlanFreezeV1 } from "@mediapilot/domain";

import { FfmpegSegmentRenderer, officialVideoFfmpegRuntimeProofV1, type VideoProcessRunner } from "./src/index.js";

export function createS9003FixtureV1() {
  const prefix = "s9-003-flow"; const positions = [1, 2, 3] as const;
  const scenes = positions.map((position) => ({ sceneId: `${prefix}-scene-${position}`, position, startMs: (position - 1) * 1_000, endMs: position * 1_000, durationMs: 1_000, narrativeUnitIds: [`${prefix}-unit-${position}`], layoutId: null, assets: [] }));
  const sourceRenderPlan = createRenderPlanV1({ renderPlanId: `${prefix}-plan`, workspaceId: `${prefix}-workspace`, channelProfileId: `${prefix}-channel`, productionRunId: `${prefix}-run`, versionNumber: 1, status: "VALIDATED", scriptVersionId: `${prefix}-script`, scriptContentHash: "1".repeat(64), audioMaster: { generationId: `${prefix}-audio`, artifactId: `${prefix}-audio-artifact`, artifactSha256: "2".repeat(64), durationMs: 3_000 }, narrativeTiming: { timingId: `${prefix}-timing`, timingHash: "3".repeat(64), scriptVersionId: `${prefix}-script`, generationId: `${prefix}-audio`, artifactId: `${prefix}-audio-artifact`, durationMs: 3_000, units: positions.map((position) => ({ scriptUnitId: `${prefix}-unit-${position}`, position, startMs: (position - 1) * 1_000, endMs: position * 1_000 })) }, templateVersion: { templateVersionId: `${prefix}-template`, templateVersion: "1.0.0", contentHash: "4".repeat(64) }, varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds }, scenes, createdAt: "2026-08-06T10:00:00.000Z", validatedAt: "2026-08-06T10:00:01.000Z", frozenAt: null, supersededAt: null });
  const sceneSelections = scenes.map((scene) => ({ sceneId: scene.sceneId, outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null })); const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] }); const freeze = createRenderPlanFreezeV1({ sourceRenderPlan, varietyReport, sceneSelections, historicalRenderPlans: [], assets: [], storyId: `${prefix}-story`, frozenAt: "2026-08-06T10:00:02.000Z" }); const report = validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: [] }); if (report.verdict !== "PASS") throw new Error("S9-003 full-flow fixture is not a PASS freeze."); return Object.freeze({ freeze, report });
}

export async function renderS9003SegmentsV1(runner: VideoProcessRunner, ffmpegPath = "ffmpeg", ffprobePath = "ffprobe"): Promise<readonly VideoConcatSegmentV1[]> { const fixture = createS9003FixtureV1(); const renderer = new RenderSegment(new FfmpegSegmentRenderer({ ffmpegPath, ffprobePath, runner })); const segments: VideoConcatSegmentV1[] = []; for (const scene of fixture.freeze.frozenRenderPlan.scenes) { const rendered = await renderer.execute({ freeze: fixture.freeze, validationReport: fixture.report, sceneId: scene.sceneId, runtime: officialVideoFfmpegRuntimeProofV1 }); const request = createSegmentRenderRequestV1({ freeze: fixture.freeze, validationReport: fixture.report, sceneId: scene.sceneId, runtime: officialVideoFfmpegRuntimeProofV1 }).request; segments.push(Object.freeze({ request, result: rendered.result, bytes: rendered.bytes })); } return Object.freeze(segments); }

export class S9003MemoryStore implements VideoMasterStorage {
  public readonly objects = new Map<string, Readonly<{ readonly object: ObjectStorageObject; readonly bytes: Uint8Array }>>();
  public putAttempts = 0;
  public committedWrites = 0;
  public reuseCount = 0;
  public overwrites = 0;

  public async putIfAbsent(request: ObjectStoragePutIfAbsentRequest) {
    return await this.putBytes(request.objectKey, request.bytes, request.mimeType, request.sha256, request.metadata);
  }

  public async putFileIfAbsent(request: VideoMasterFilePutIfAbsentRequest) {
    const bytes = new Uint8Array(await readFile(request.filePath));
    if (bytes.byteLength !== request.sizeBytes || sha256Bytes(bytes) !== request.sha256) {
      throw new Error("File-backed object evidence mismatch.");
    }
    return await this.putBytes(request.objectKey, bytes, request.mimeType, request.sha256, request.metadata);
  }

  public async head(objectKey: string) {
    const stored = this.objects.get(objectKey);
    return stored === undefined ? { exists: false as const } : { exists: true as const, object: stored.object };
  }

  public async get(objectKey: string) {
    const stored = this.objects.get(objectKey);
    if (stored === undefined) throw new Error("Object is absent.");
    return { object: stored.object, bytes: Uint8Array.from(stored.bytes) };
  }

  public async verify(expected: Parameters<VideoMasterStorage["verify"]>[0]) {
    const stored = this.objects.get(expected.objectKey);
    if (
      stored === undefined ||
      stored.object.mimeType !== expected.mimeType ||
      stored.object.sizeBytes !== expected.sizeBytes ||
      stored.object.sha256 !== expected.sha256 ||
      stored.object.metadata["artifact-id"] !== expected.artifactId ||
      stored.object.metadata["generation-key"] !== expected.generationKey ||
      stored.bytes.byteLength !== expected.sizeBytes ||
      sha256Bytes(stored.bytes) !== expected.sha256
    ) throw new Error("Object verification mismatch.");
    return stored.object;
  }

  public async materialize(): ReturnType<VideoMasterStorage["materialize"]> {
    throw new Error("Not used by the S9-003 concat fixture.");
  }

  private async putBytes(
    objectKey: string,
    bytes: Uint8Array,
    mimeType: string,
    sha256: string,
    metadata: ObjectStoragePutIfAbsentRequest["metadata"],
  ) {
    this.putAttempts += 1;
    const existing = this.objects.get(objectKey);
    if (existing !== undefined) {
      this.reuseCount += 1;
      return { outcome: "ALREADY_EXISTS" as const, object: existing.object };
    }
    const object = Object.freeze({ objectKey, mimeType, sizeBytes: bytes.byteLength, sha256, metadata });
    this.objects.set(objectKey, Object.freeze({ object, bytes: Uint8Array.from(bytes) }));
    this.committedWrites += 1;
    return { outcome: "CREATED" as const, object };
  }
}

export const sha256Bytes = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
