import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import {
  RenderVideoStepHandler,
  type ClaimedStepRun,
  type ObjectStorageObject,
  type ProductionObjectStorage,
  type ProductionObjectStoragePutIfAbsentRequest,
  type ReadyRenderVideoArtifact,
  type AudioMixer,
  type FinalMediaMuxer,
  type RenderPipelineAuthorityReader,
  type RenderVideoArtifactIdentity,
  type RenderVideoArtifactRepository,
  type RenderVideoAuthority,
  type SegmentRenderer,
  type SubtitleBurner,
  type VideoConcatenator,
} from "@mediapilot/application";
import {
  rehydrateTemplateVersionV1,
  rehydrateRenderPlanFreezeV1,
  rehydrateRenderPlanValidationReportV1,
} from "@mediapilot/domain";

import {
  generateS9007AudioMasterFixture,
  rehydrateS9007NarrativeTiming,
} from "../application/tests/fixtures/s9-007-audio-master.js";

import { createS9003FixtureV1 } from "./s9-003-fixture.js";
import {
  FfmpegSegmentRenderer,
  FfmpegVideoConcatenator,
  FfmpegAudioMixer,
  FfmpegFinalMediaMuxer,
  FfmpegSubtitleBurner,
  PinnedVideoFfmpegDockerRunner,
  officialVideoFfmpegRuntimeProofV1,
  videoFfmpegDockerContainerNamePrefixes,
} from "./src/index.js";

const enabled = process.env.MEDIAPILOT_VIDEO_REAL_TESTS === "1" && process.env.MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT === "1";
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

class PhysicalStore implements ProductionObjectStorage {
  public readonly objects = new Map<string, Readonly<{ object: ObjectStorageObject; bytes: Uint8Array }>>();
  public verified = 0;

  public async putIfAbsent(request: ProductionObjectStoragePutIfAbsentRequest) {
    const existing = this.objects.get(request.objectKey);
    if (existing !== undefined) return { outcome: "ALREADY_EXISTS" as const, object: existing.object };
    const chunks: Buffer[] = [];
    for await (const chunk of request.body) chunks.push(Buffer.from(chunk as Uint8Array));
    const bytes = new Uint8Array(Buffer.concat(chunks));
    assert.equal(bytes.byteLength, request.sizeBytes);
    assert.equal(sha(bytes), request.sha256);
    const object = Object.freeze({ objectKey: request.objectKey, mimeType: request.mimeType, sizeBytes: request.sizeBytes, sha256: request.sha256, metadata: request.metadata });
    this.objects.set(request.objectKey, Object.freeze({ object, bytes }));
    return { outcome: "CREATED" as const, object };
  }

  public async head(key: string) {
    const stored = this.objects.get(key);
    return stored === undefined ? { exists: false as const } : { exists: true as const, object: stored.object };
  }

  public async download(key: string) {
    const stored = this.objects.get(key);
    if (stored === undefined) throw new Error("object absent");
    return Readable.from([stored.bytes]);
  }

  public async verifyObject(expected: Readonly<{ objectKey: string; mimeType: string; sizeBytes: number; sha256: string; artifactId: string; generationKey: string }>) {
    this.verified += 1;
    const stored = this.objects.get(expected.objectKey);
    if (
      stored === undefined || stored.object.mimeType !== expected.mimeType || stored.object.sizeBytes !== expected.sizeBytes ||
      stored.object.sha256 !== expected.sha256 || stored.object.metadata["artifact-id"] !== expected.artifactId ||
      stored.object.metadata["generation-key"] !== expected.generationKey || sha(stored.bytes) !== expected.sha256
    ) throw new Error("physical object evidence mismatch");
    return stored.object;
  }

  public async delete(key: string) { this.objects.delete(key); }
}

class Artifacts implements RenderVideoArtifactRepository {
  public ready: ReadyRenderVideoArtifact | null = null;
  public async findReady(identity: RenderVideoArtifactIdentity) { return this.ready?.generationKey === identity.generationKey ? this.ready : null; }
  public async persistReady(artifact: ReadyRenderVideoArtifact) {
    if (this.ready === null) { this.ready = artifact; return { outcome: "CREATED" as const, artifact }; }
    assert.deepEqual(this.ready, artifact);
    return { outcome: "REPLAYED" as const, artifact: this.ready };
  }
}

test("render.video handler uses the pinned qualified FFmpeg runtime and reuses the verified physical master", { skip: !enabled, timeout: 600_000 }, async () => {
  const evidence = resolve(import.meta.dirname, "../../docs/evidence/s9-007");
  const [freezeText, reportText, templateText, audioFixture] = await Promise.all([
    readFile(resolve(evidence, "render-plan.freeze.json"), "utf8"),
    readFile(resolve(evidence, "render-plan.validation-report.json"), "utf8"),
    readFile(resolve(evidence, "template-version.json"), "utf8"),
    generateS9007AudioMasterFixture(),
  ]);
  const freeze = rehydrateRenderPlanFreezeV1(JSON.parse(freezeText));
  const report = rehydrateRenderPlanValidationReportV1(JSON.parse(reportText));
  const template = rehydrateTemplateVersionV1(JSON.parse(templateText));
  const narrativeTiming = rehydrateS9007NarrativeTiming(audioFixture);
  const runtime = Object.freeze({
    workflowRunId: audioFixture.identities.workflowRunId,
    productionRunId: freeze.productionRunId,
    workspaceId: freeze.workspaceId,
    channelProfileId: freeze.channelProfileId,
    storyId: freeze.storyId,
    stepRunId: "s9-007-render-video-step",
    stepKey: "render.video" as const,
    correlationId: audioFixture.identities.correlationId,
    frozenStrategyVersionId: "s9-007-strategy",
    frozenTemplateVersionId: freeze.frozenRenderPlan.templateVersion.templateVersionId,
    productionCreatedAt: "2026-08-06T10:00:00.000Z",
    workflowStatus: "RUNNING" as const,
    productionStatus: "RUNNING" as const,
  });
  const { bytes: _narrationBytes, ...audioMasterNarration } = audioFixture.narration;
  const videoAuthority: RenderVideoAuthority = Object.freeze({
    runtime,
    freeze,
    script: Object.freeze({
      id: audioFixture.scriptVersion.id,
      workspaceId: runtime.workspaceId,
      storyId: audioFixture.scriptVersion.storyId,
      status: "APPROVED",
      outputHash: audioFixture.scriptVersion.outputHash,
      units: audioFixture.scriptVersion.units.map(({ id, position }) => Object.freeze({ id, position })),
    }),
    scriptVersion: audioFixture.scriptVersion,
    audioMaster: Object.freeze({
      status: "READY",
      workspaceId: runtime.workspaceId,
      productionRunId: runtime.productionRunId,
      workflowRunId: runtime.workflowRunId,
      scriptVersionId: audioFixture.scriptVersion.id,
      generationId: audioFixture.generation.id,
      artifactId: audioFixture.artifact.id,
      artifactSha256: audioFixture.artifact.sha256,
      artifactObjectKey: audioFixture.artifact.objectKey,
      artifactSizeBytes: audioFixture.artifact.sizeBytes,
      durationMs: audioFixture.artifact.durationMs,
      voiceConfigVersion: audioFixture.audioMasterManifest.voiceConfigVersion,
    }),
    audioMasterNarration,
    narrativeTiming,
    template,
    physicalSources: Object.freeze([]),
  });
  const authorities: RenderPipelineAuthorityReader = {
    async findForBuildStep() { throw new Error("not used"); },
    async findForVideoStep() { return videoAuthority; },
  };
  const stepRun: ClaimedStepRun = {
    id: runtime.stepRunId, workflowRunId: runtime.workflowRunId, stepKey: runtime.stepKey, status: "RUNNING",
    attemptCount: 1, maxAttempts: 3, manualRetryCount: 0, manualRetry: false, leaseOwner: "worker-v1",
    leaseExpiresAt: new Date("2026-08-06T10:30:00.000Z"), version: 1, jobAttemptId: "attempt-v1",
    inputRef: { workspaceId: runtime.workspaceId, productionRunId: runtime.productionRunId, storyId: runtime.storyId, correlationId: runtime.correlationId, frozenStrategyVersionId: runtime.frozenStrategyVersionId, frozenTemplateVersionId: runtime.frozenTemplateVersionId },
  };
  const scratch = await mkdtemp(join(tmpdir(), "mpf-s10bis-013-video-"));
  const runner = new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: videoFfmpegDockerContainerNamePrefixes.smoke });
  const options = { ffmpegPath: "ffmpeg", ffprobePath: "ffprobe", runner, temporaryRoot: scratch, globalLockPath: join(scratch, "lock") };
  const realRenderer = new FfmpegSegmentRenderer(options);
  const realConcatenator = new FfmpegVideoConcatenator(options);
  const realMixer = new FfmpegAudioMixer({ ...options, audioProcessRunner: runner });
  const realBurner = new FfmpegSubtitleBurner(options);
  const realMuxer = new FfmpegFinalMediaMuxer(options);
  const calls = { render: 0, concatenate: 0, mix: 0, burn: 0, mux: 0 };
  const renderer: SegmentRenderer = { async render(input) { calls.render += 1; return await realRenderer.render(input); } };
  const concatenator: VideoConcatenator = { async concatenate(input) { calls.concatenate += 1; return await realConcatenator.concatenate(input); } };
  const mixer: AudioMixer = { async mix(input) { calls.mix += 1; return await realMixer.mix(input); } };
  const burner: SubtitleBurner = { async burn(input) { calls.burn += 1; return await realBurner.burn(input); } };
  const muxer: FinalMediaMuxer = { async mux(input) { calls.mux += 1; return await realMuxer.mux(input); } };
  const storage = new PhysicalStore();
  storage.objects.set(audioFixture.artifact.objectKey, Object.freeze({
    object: Object.freeze({
      objectKey: audioFixture.artifact.objectKey,
      mimeType: "audio/wav",
      sizeBytes: audioFixture.artifact.sizeBytes,
      sha256: audioFixture.artifact.sha256,
      metadata: Object.freeze({
        "artifact-id": audioFixture.artifact.id,
        "generation-key": audioFixture.generation.generationKey,
        sha256: audioFixture.artifact.sha256,
      }),
    }),
    bytes: Uint8Array.from(audioFixture.audioBytes),
  }));
  const artifacts = new Artifacts();
  const handler = new RenderVideoStepHandler(authorities, { async execute() { return report; } }, artifacts, storage, renderer, concatenator, mixer, burner, muxer, officialVideoFfmpegRuntimeProofV1);
  try {
    const first = await handler.execute({ stepRun, signal: new AbortController().signal });
    assert.equal(first.outputRef.outcome, "CREATED");
    assert.equal(calls.render, 3);
    assert.equal(calls.concatenate, 1);
    assert.equal(calls.mix, 1);
    assert.equal(calls.burn, 1);
    assert.equal(calls.mux, 1);
    assert.ok(artifacts.ready);
    const physical = storage.objects.get(artifacts.ready.objectKey);
    assert.ok(physical);
    assert.equal(physical.bytes.byteLength, artifacts.ready.sizeBytes);
    assert.equal(sha(physical.bytes), artifacts.ready.sha256);
    const before = { ...calls };
    const replay = await handler.execute({ stepRun, signal: new AbortController().signal });
    assert.equal(replay.outputRef.outcome, "REPLAYED");
    assert.deepEqual(calls, before);
    assert(storage.verified >= 2);
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
