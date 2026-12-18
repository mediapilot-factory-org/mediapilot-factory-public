import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import type { RenderPlanFreezeV1, RenderPlanValidationReportV1 } from "@mediapilot/domain";
import {
  ConcatenateVideoMaster,
  VideoConcatError,
  createSegmentRenderRequestV1,
  prepareSegmentManifestV1,
  type ObjectStorageObject,
  type ObjectStoragePutIfAbsentRequest,
  type VideoConcatSegmentV1,
  type VideoConcatenator,
  type VideoFfmpegRuntimeProofV1,
  type VideoMasterFilePutIfAbsentRequest,
  type VideoMasterStorage,
} from "../src/index.js";

const evidence = resolve(import.meta.dirname, "../../../docs/evidence/s8-007");
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const capabilities = ["encoder:libx264", "filter:crop", "filter:format", "filter:scale", "filter:zoompan", "format:lavfi", "protocol:file"];
const runtime: VideoFfmpegRuntimeProofV1 = Object.freeze({
  schemaVersion: "video-ffmpeg-runtime-proof.v1",
  runtimeVersion: "test-runtime-v1",
  ffmpegVersion: "8.1.2",
  ffprobeVersion: "8.1.2",
  imageReference: `registry.invalid/ffmpeg:8.1.2@sha256:${"1".repeat(64)}`,
  imageDigest: "1".repeat(64),
  platform: "linux",
  architecture: "amd64",
  capabilities: Object.freeze(capabilities),
  capabilitiesHash: hash(JSON.stringify(capabilities)),
  reportHash: "2".repeat(64),
});

class Store implements VideoMasterStorage {
  public readonly objects = new Map<string, Readonly<{ object: ObjectStorageObject; bytes: Uint8Array }>>();

  public async putIfAbsent(request: ObjectStoragePutIfAbsentRequest) {
    return this.putBytes(request.objectKey, request.bytes, request.mimeType, request.sha256, request.metadata);
  }

  public async putFileIfAbsent(request: VideoMasterFilePutIfAbsentRequest) {
    const bytes = new Uint8Array(await readFile(request.filePath));
    assert.equal(bytes.byteLength, request.sizeBytes);
    assert.equal(hash(bytes), request.sha256);
    return this.putBytes(request.objectKey, bytes, request.mimeType, request.sha256, request.metadata);
  }

  public async head(key: string) {
    const value = this.objects.get(key);
    return value === undefined
      ? { exists: false as const }
      : { exists: true as const, object: value.object };
  }

  public async get(key: string) {
    const value = this.objects.get(key);
    if (value === undefined) throw new Error("missing");
    return { object: value.object, bytes: Uint8Array.from(value.bytes) };
  }

  public async verify(expected: Parameters<VideoMasterStorage["verify"]>[0]) {
    const value = this.objects.get(expected.objectKey);
    if (
      value === undefined ||
      value.object.mimeType !== expected.mimeType ||
      value.object.sizeBytes !== expected.sizeBytes ||
      value.object.sha256 !== expected.sha256 ||
      value.object.metadata["artifact-id"] !== expected.artifactId ||
      value.object.metadata["generation-key"] !== expected.generationKey
    ) throw new Error("verification mismatch");
    return value.object;
  }

  public async materialize(): ReturnType<VideoMasterStorage["materialize"]> {
    throw new Error("not used");
  }

  private putBytes(
    objectKey: string,
    bytes: Uint8Array,
    mimeType: string,
    sha256: string,
    metadata: ObjectStoragePutIfAbsentRequest["metadata"],
  ) {
    const existing = this.objects.get(objectKey);
    if (existing !== undefined) return Promise.resolve({ outcome: "ALREADY_EXISTS" as const, object: existing.object });
    const object = Object.freeze({ objectKey, mimeType, sizeBytes: bytes.byteLength, sha256, metadata });
    this.objects.set(objectKey, Object.freeze({ object, bytes: Uint8Array.from(bytes) }));
    return Promise.resolve({ outcome: "CREATED" as const, object });
  }
}

async function segment(): Promise<Readonly<{ freeze: RenderPlanFreezeV1; report: RenderPlanValidationReportV1; segment: VideoConcatSegmentV1 }>> {
  const freeze = JSON.parse(await readFile(resolve(evidence, "02-template-only-pass.freeze.json"), "utf8")) as RenderPlanFreezeV1;
  const report = JSON.parse(await readFile(resolve(evidence, "02-template-only-pass.report.json"), "utf8")) as RenderPlanValidationReportV1;
  const prepared = createSegmentRenderRequestV1({ freeze, validationReport: report, sceneId: "validation-scene", runtime });
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const media = {
    codecName: "h264" as const,
    profile: "High" as const,
    level: 40 as const,
    pixelFormat: "yuv420p" as const,
    width: 1920 as const,
    height: 1080 as const,
    frameRate: "30/1" as const,
    timeBase: "1/90000" as const,
    frameCount: 30,
    durationMs: 1000,
    audioStreamCount: 0 as const,
  };
  const manifest = prepareSegmentManifestV1(prepared.request, { bytes, media });
  return {
    freeze,
    report,
    segment: {
      request: prepared.request,
      result: { schemaVersion: "segment-render-result.v1", renderIdentity: prepared.request.renderIdentity, manifest },
      bytes,
    },
  };
}

async function masterFile(bytes: Uint8Array, cleanupCounter: { count: number }) {
  const directory = await mkdtemp(join(tmpdir(), "mpf-concat-test-"));
  const filePath = join(directory, "master.mp4");
  await writeFile(filePath, bytes);
  return Object.freeze({
    filePath,
    sizeBytes: bytes.byteLength,
    sha256: hash(bytes),
    cleanup: async () => {
      cleanupCounter.count += 1;
      await rm(directory, { recursive: true, force: true });
    },
  });
}

test("concatenation promotes an immutable master and reuses it on deterministic retry", async () => {
  const value = await segment();
  const store = new Store();
  let calls = 0;
  const cleanupCounter = { count: 0 };
  const output = new Uint8Array([9, 8, 7]);
  const concatenator: VideoConcatenator = {
    async concatenate(input) {
      calls += 1;
      assert.equal(input.segments.length, 1);
      return {
        file: await masterFile(output, cleanupCounter),
        media: {
          ...input.segments[0]!.result.manifest.media,
          startTimeMs: 0 as const,
          timeline: {
            schemaVersion: "video-master-timeline-proof.v1",
            timeBase: "1/90000",
            packetCount: 30,
            firstDtsTicks: -6_000,
            lastDtsTicks: 81_000,
            packetDtsMonotonic: true,
            frameDurationTicks: 3_000,
            frameCount: 30,
            firstFrame: { index: 0, timestampTicks: 0, durationTicks: 3_000 },
            lastFrame: { index: 29, timestampTicks: 87_000, durationTicks: 3_000 },
            presentationContinuous: true,
            boundaries: [],
          },
        },
      };
    },
  };
  const useCase = new ConcatenateVideoMaster(concatenator, store);
  const first = await useCase.execute({ freeze: value.freeze, validationReport: value.report, segments: [value.segment], runtimeReportHash: runtime.reportHash });
  const second = await useCase.execute({ freeze: value.freeze, validationReport: value.report, segments: [value.segment], runtimeReportHash: runtime.reportHash });
  assert.equal(first.outcome, "CREATED");
  assert.equal(second.outcome, "REUSED");
  assert.equal(calls, 1);
  assert.equal(cleanupCounter.count, 1);
  assert.equal(first.manifest.outputSha256, hash(output));
});

test("concatenation refuses missing or duplicated frozen scenes before any FFmpeg call", async () => {
  const value = await segment();
  let calls = 0;
  const concatenator: VideoConcatenator = {
    async concatenate() {
      calls += 1;
      throw new Error("must not run");
    },
  };
  const useCase = new ConcatenateVideoMaster(concatenator, new Store());
  await assert.rejects(
    () => useCase.execute({ freeze: value.freeze, validationReport: value.report, segments: [], runtimeReportHash: runtime.reportHash }),
    (error: unknown) => error instanceof VideoConcatError && error.code === "VIDEO_CONCAT_SEGMENT_INVALID",
  );
  await assert.rejects(
    () => useCase.execute({ freeze: value.freeze, validationReport: value.report, segments: [value.segment, value.segment], runtimeReportHash: runtime.reportHash }),
    (error: unknown) => error instanceof VideoConcatError && error.code === "VIDEO_CONCAT_SEGMENT_INVALID",
  );
  assert.equal(calls, 0);
});
