import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import {
  approvedVarietyPolicyV1,
  computeNarrativeTimingContentHashV1,
  createAudioMixIdentityV1,
  createNarrativeTiming,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  createSubtitleTrackV1,
  createTemplateVersionV1,
  createVideoMasterIdentityV1,
  evaluateVarietyV1,
  renderSubtitleTrackAssV1,
  validateRenderPlanFreezeV1,
  type RenderPlanFreezeV1,
  type RenderPlanValidationReportV1,
} from "@mediapilot/domain";

import {
  BuildRenderPlanStepHandler,
  audioMixObjectKeysV1,
  createFinalMediaIdentityV1,
  createSubtitleBurnIdentityV1,
  deriveFinalMediaQualityPolicyV1,
  finalMediaObjectKeysV1,
  prepareFinalMediaManifestV1,
  prepareAudioMixManifestV1,
  prepareSubtitleBurnManifestV1,
  prepareVideoMasterManifestV1,
  RenderSegmentWithCache,
  rehydrateFinalMediaManifestV1,
  RenderVideoArtifactReconciliationError,
  RenderVideoStepHandler,
  StepExecutionError,
  type ClaimedStepRun,
  type ObjectStorageObject,
  type ProductionObjectStorage,
  type ProductionObjectStoragePutIfAbsentRequest,
  type ReadyRenderVideoArtifact,
  type RenderPipelineAuthorityReader,
  type RenderPipelineRuntimeAuthority,
  type RenderPlanBuildAuthority,
  type RenderPlanFreezeRepository,
  type RenderVideoArtifactIdentity,
  type RenderVideoArtifactRepository,
  type RenderVideoAuthority,
  type SegmentRenderer,
  type StepHandlerInput,
  type VideoConcatenator,
  type VideoFfmpegRuntimeProofV1,
  type AudioMixer,
  type SubtitleBurner,
  type FinalMediaMuxer,
  type FinalMediaIdentityV1,
  type FinalMediaManifestV1,
  subtitleBurnObjectKeysV1,
  videoMasterObjectKeysV1,
} from "../../src/index.js";
import { ProductionVideoMasterStorage } from "../../src/render-pipeline/production-video-master-storage.js";
import { prepareAudioDuckingReportV1 } from "../../src/index.js";
import { createCanonicalSubtitleBurnInput, fixtureMp4, subtitleTestRuntime } from "../subtitle-burning-fixture.js";
import { generateS9007AudioMasterFixture } from "../fixtures/s9-007-audio-master.js";
import { measurements, pass, processorProof, wav } from "../audio-mixing-test-fixtures.js";

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function runtime(stepKey: "render.build_plan" | "render.video", freeze: RenderPlanFreezeV1): RenderPipelineRuntimeAuthority {
  return Object.freeze({
    workflowRunId: "workflow-v1",
    productionRunId: freeze.productionRunId,
    workspaceId: freeze.workspaceId,
    channelProfileId: freeze.channelProfileId,
    storyId: freeze.storyId,
    stepRunId: `${stepKey}-step-v1`,
    stepKey,
    correlationId: "correlation-v1",
    frozenStrategyVersionId: "strategy-v1",
    frozenTemplateVersionId: freeze.frozenRenderPlan.templateVersion.templateVersionId,
    productionCreatedAt: "2026-08-09T10:00:00.000Z",
    workflowStatus: "RUNNING",
    productionStatus: "RUNNING",
  });
}

function handlerInput(authority: RenderPipelineRuntimeAuthority, override: Readonly<Record<string, unknown>> = {}): StepHandlerInput {
  const stepRun: ClaimedStepRun = {
    id: authority.stepRunId,
    workflowRunId: authority.workflowRunId,
    stepKey: authority.stepKey,
    status: "RUNNING",
    attemptCount: 1,
    maxAttempts: 3,
    manualRetryCount: 0,
    manualRetry: false,
    leaseOwner: "worker-v1",
    leaseExpiresAt: new Date("2026-08-09T10:30:00.000Z"),
    inputRef: {
      workspaceId: authority.workspaceId,
      productionRunId: authority.productionRunId,
      storyId: authority.storyId,
      correlationId: authority.correlationId,
      frozenStrategyVersionId: authority.frozenStrategyVersionId,
      frozenTemplateVersionId: authority.frozenTemplateVersionId,
      ...override,
    },
    version: 1,
    jobAttemptId: "attempt-v1",
  };
  return { stepRun, signal: new AbortController().signal };
}

class MemoryFreezes implements RenderPlanFreezeRepository {
  public stored: RenderPlanFreezeV1 | null = null;
  public writes = 0;

  public async freeze(snapshot: RenderPlanFreezeV1) {
    if (this.stored === null) {
      this.stored = snapshot;
      this.writes += 1;
      return { outcome: "FROZEN" as const, freeze: snapshot };
    }
    if (this.stored.freezeIdentity !== snapshot.freezeIdentity || this.stored.freezeContentHash !== snapshot.freezeContentHash) {
      throw new Error("immutable freeze conflict");
    }
    return { outcome: "REPLAYED" as const, freeze: this.stored };
  }

  public async findByRenderPlan(input: Readonly<{ workspaceId: string; renderPlanId: string }>) {
    return this.stored?.workspaceId === input.workspaceId && this.stored.renderPlanId === input.renderPlanId ? this.stored : null;
  }
}

function buildFixture(): Readonly<{ authority: Extract<RenderPlanBuildAuthority, { outcome: "READY_TO_BUILD" }>; freezes: MemoryFreezes }> {
  const fixture = createCanonicalSubtitleBurnInput();
  const authorityRuntime = runtime("render.build_plan", fixture.freeze);
  const authority: Extract<RenderPlanBuildAuthority, { outcome: "READY_TO_BUILD" }> = Object.freeze({
    outcome: "READY_TO_BUILD",
    runtime: authorityRuntime,
    script: Object.freeze({
      id: fixture.scriptVersion.id,
      workspaceId: authorityRuntime.workspaceId,
      storyId: fixture.scriptVersion.storyId,
      status: "APPROVED",
      outputHash: fixture.scriptVersion.outputHash,
      units: fixture.scriptVersion.units.map(({ id, position }) => Object.freeze({ id, position })),
    }),
    audioMaster: Object.freeze({
      status: "READY",
      workspaceId: authorityRuntime.workspaceId,
      productionRunId: authorityRuntime.productionRunId,
      workflowRunId: authorityRuntime.workflowRunId,
      scriptVersionId: fixture.scriptVersion.id,
      generationId: fixture.narrativeTiming.generationId,
      artifactId: fixture.narrativeTiming.artifactId,
      artifactSha256: fixture.freeze.frozenRenderPlan.audioMaster.artifactSha256,
      artifactObjectKey: "workspaces/workspace-v1/audio/audio-master.wav",
      artifactSizeBytes: 256,
      durationMs: fixture.narrativeTiming.audioDurationMs,
      voiceConfigVersion: "voice-v1",
    }),
    narrativeTiming: fixture.narrativeTiming,
    template: fixture.templateVersion,
    resolvedAssets: Object.freeze({
      resolvedAt: fixture.freeze.frozenAt,
      scenes: fixture.freeze.frozenRenderPlan.scenes,
      sceneSelections: fixture.freeze.sceneSelections,
      assets: fixture.freeze.assets,
    }),
    historicalRenderPlans: Object.freeze([]),
  });
  return Object.freeze({ authority, freezes: new MemoryFreezes() });
}

function readerForBuild(authority: RenderPlanBuildAuthority): RenderPipelineAuthorityReader {
  return {
    async findForBuildStep() { return authority; },
    async findForVideoStep() { throw new Error("not used"); },
  };
}

function buildHandler(authority: RenderPlanBuildAuthority, freezes: MemoryFreezes) {
  return new BuildRenderPlanStepHandler(readerForBuild(authority), freezes, {
    async execute(input) {
      const freeze = await freezes.findByRenderPlan(input);
      if (freeze === null) throw new Error("freeze missing");
      return validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: [] });
    },
  });
}

function stepError(code: string) {
  return (error: unknown): boolean => error instanceof StepExecutionError && error.code === code;
}

test("render.build_plan deterministically freezes render-plan.v1 and replays exact durable evidence", async () => {
  const fixture = buildFixture();
  const first = await buildHandler(fixture.authority, fixture.freezes).execute(handlerInput(fixture.authority.runtime));
  assert.equal(first.outputRef.schemaVersion, "render-plan-step-result.v1");
  assert.equal(first.outputRef.outcome, "FROZEN");
  assert.equal(fixture.freezes.writes, 1);
  assert.equal(fixture.freezes.stored?.frozenRenderPlan.schemaVersion, "render-plan.v1");
  assert.equal(fixture.freezes.stored?.frozenRenderPlan.scriptContentHash, fixture.authority.script.outputHash);

  const frozenAuthority: RenderPlanBuildAuthority = Object.freeze({ outcome: "FROZEN", runtime: fixture.authority.runtime, freeze: fixture.freezes.stored!, script: fixture.authority.script, audioMaster: fixture.authority.audioMaster, narrativeTiming: fixture.authority.narrativeTiming, template: fixture.authority.template });
  const replay = await buildHandler(frozenAuthority, fixture.freezes).execute(handlerInput(fixture.authority.runtime));
  assert.equal(replay.outputRef.outcome, "REPLAYED");
  assert.equal(replay.outputRef.freezeIdentity, first.outputRef.freezeIdentity);
  assert.equal(replay.outputRef.freezeContentHash, first.outputRef.freezeContentHash);
  assert.equal(fixture.freezes.writes, 1);
});

test("render.build_plan rejects retargeted input_ref and every mismatched durable authority before persistence", async () => {
  const retarget = buildFixture();
  await assert.rejects(
    () => buildHandler(retarget.authority, retarget.freezes).execute(handlerInput(retarget.authority.runtime, { productionRunId: "foreign-run" })),
    stepError("RENDER_PIPELINE_INPUT_AUTHORITY_MISMATCH"),
  );
  assert.equal(retarget.freezes.writes, 0);
  for (const override of [{ frozenStrategyVersionId: "foreign-strategy" }, { frozenTemplateVersionId: "foreign-template" }]) {
    const candidate = buildFixture();
    await assert.rejects(() => buildHandler(candidate.authority, candidate.freezes).execute(handlerInput(candidate.authority.runtime, override)), stepError("RENDER_PIPELINE_INPUT_AUTHORITY_MISMATCH"));
    assert.equal(candidate.freezes.writes, 0);
  }
  const wrongStep = buildFixture();
  const wrongStepInput = handlerInput(wrongStep.authority.runtime);
  await assert.rejects(() => buildHandler(wrongStep.authority, wrongStep.freezes).execute({ ...wrongStepInput, stepRun: { ...wrongStepInput.stepRun, id: "foreign-step" } }), stepError("RENDER_PIPELINE_INPUT_AUTHORITY_MISMATCH"));
  assert.equal(wrongStep.freezes.writes, 0);
  const wrongWorkflow = buildFixture();
  const wrongWorkflowAuthority: RenderPlanBuildAuthority = Object.freeze({
    ...wrongWorkflow.authority,
    runtime: Object.freeze({ ...wrongWorkflow.authority.runtime, workflowRunId: "foreign-workflow" }),
  });
  await assert.rejects(
    () => buildHandler(wrongWorkflowAuthority, wrongWorkflow.freezes).execute(handlerInput(wrongWorkflow.authority.runtime)),
    stepError("RENDER_PIPELINE_INPUT_AUTHORITY_MISMATCH"),
  );
  assert.equal(wrongWorkflow.freezes.writes, 0);

  const cases: readonly Readonly<{ code: string; mutate(value: Record<string, unknown>): void }>[] = [
    { code: "RENDER_PLAN_SCRIPT_NOT_APPROVED", mutate(value) { (value.script as Record<string, unknown>).status = "DRAFT"; } },
    { code: "RENDER_PLAN_AUDIO_MASTER_MISMATCH", mutate(value) { (value.audioMaster as Record<string, unknown>).durationMs = 9_999; } },
    { code: "RENDER_PLAN_NARRATIVE_TIMING_MISMATCH", mutate(value) { (value.narrativeTiming as Record<string, unknown>).timingHash = "f".repeat(64); } },
    { code: "RENDER_PLAN_TEMPLATE_MISMATCH", mutate(value) { (value.template as Record<string, unknown>).templateVersionId = "foreign-template"; } },
    { code: "RENDER_PLAN_ASSET_AUTHORITY_MISMATCH", mutate(value) { (value.resolvedAssets as Record<string, unknown>).sceneSelections = []; } },
  ];
  for (const scenario of cases) {
    const candidate = buildFixture();
    const altered = structuredClone(candidate.authority) as unknown as Record<string, unknown>;
    scenario.mutate(altered);
    await assert.rejects(
      () => buildHandler(altered as unknown as RenderPlanBuildAuthority, candidate.freezes).execute(handlerInput(candidate.authority.runtime)),
      stepError(scenario.code),
      scenario.code,
    );
    assert.equal(candidate.freezes.writes, 0, scenario.code);
  }
});

test("render.build_plan rejects a domain-valid frozen plan when durable Script authority drifts", async () => {
  const fixture = buildFixture();
  const built = await buildHandler(fixture.authority, fixture.freezes).execute(handlerInput(fixture.authority.runtime));
  assert.equal(built.outputRef.outcome, "FROZEN");
  const drifted: RenderPlanBuildAuthority = Object.freeze({ outcome: "FROZEN", runtime: fixture.authority.runtime, freeze: fixture.freezes.stored!, script: Object.freeze({ ...fixture.authority.script, outputHash: "f".repeat(64) }), audioMaster: fixture.authority.audioMaster, narrativeTiming: fixture.authority.narrativeTiming, template: fixture.authority.template });
  await assert.rejects(() => buildHandler(drifted, fixture.freezes).execute(handlerInput(fixture.authority.runtime)), stepError("RENDER_PLAN_FROZEN_AUTHORITY_MISMATCH"));
  assert.equal(fixture.freezes.writes, 1);
});

class MemoryProductionStorage implements ProductionObjectStorage {
  public readonly objects = new Map<string, Readonly<{ object: ObjectStorageObject; bytes: Uint8Array }>>();
  public puts = 0;
  public verifies = 0;
  public failBeforePut = false;

  public async putIfAbsent(request: ProductionObjectStoragePutIfAbsentRequest) {
    this.puts += 1;
    const existing = this.objects.get(request.objectKey);
    if (existing !== undefined) return { outcome: "ALREADY_EXISTS" as const, object: existing.object };
    if (this.failBeforePut) throw new Error("unknown write outcome");
    const chunks: Buffer[] = [];
    for await (const chunk of request.body) chunks.push(Buffer.from(chunk as Uint8Array));
    const bytes = new Uint8Array(Buffer.concat(chunks));
    assert.equal(bytes.byteLength, request.sizeBytes);
    assert.equal(sha(bytes), request.sha256);
    const object = Object.freeze({ objectKey: request.objectKey, mimeType: request.mimeType, sizeBytes: request.sizeBytes, sha256: request.sha256, metadata: request.metadata });
    this.objects.set(request.objectKey, Object.freeze({ object, bytes }));
    return { outcome: "CREATED" as const, object };
  }

  public async head(objectKey: string) {
    const value = this.objects.get(objectKey);
    return value === undefined ? { exists: false as const } : { exists: true as const, object: value.object };
  }

  public async download(objectKey: string) {
    const value = this.objects.get(objectKey);
    if (value === undefined) throw new Error("missing object");
    return Readable.from([value.bytes]);
  }

  public async verifyObject(expected: Readonly<{ objectKey: string; mimeType: string; sizeBytes: number; sha256: string; artifactId: string; generationKey: string }>) {
    this.verifies += 1;
    const value = this.objects.get(expected.objectKey);
    if (
      value === undefined || value.object.mimeType !== expected.mimeType || value.object.sizeBytes !== expected.sizeBytes ||
      value.object.sha256 !== expected.sha256 || value.object.metadata["artifact-id"] !== expected.artifactId ||
      value.object.metadata["generation-key"] !== expected.generationKey || value.bytes.byteLength !== expected.sizeBytes ||
      sha(value.bytes) !== expected.sha256
    ) throw new Error("physical object mismatch");
    return value.object;
  }

  public async delete(objectKey: string) { this.objects.delete(objectKey); }
}

class MemoryArtifacts implements RenderVideoArtifactRepository {
  public value: ReadyRenderVideoArtifact | null = null;
  public writes = 0;
  public failPersist = false;

  public async findReady(identity: RenderVideoArtifactIdentity) {
    return this.value?.generationKey === identity.generationKey ? this.value : null;
  }

  public async persistReady(artifact: ReadyRenderVideoArtifact) {
    if (this.failPersist) throw new RenderVideoArtifactReconciliationError("durable promotion outcome is uncertain");
    if (this.value === null) {
      this.value = artifact;
      this.writes += 1;
      return { outcome: "CREATED" as const, artifact };
    }
    assert.deepEqual(this.value, artifact);
    return { outcome: "REPLAYED" as const, artifact: this.value };
  }
}

async function createVideoFixture(): Promise<Readonly<{ authority: RenderVideoAuthority; report: RenderPlanValidationReportV1; audioBytes: Uint8Array }>> {
  const audio = await generateS9007AudioMasterFixture({ identities: { workspaceId: "workspace-v1", productionRunId: "run-v1", workflowRunId: "workflow-v1", stepRunId: "audio-step-v1", scriptVersionId: "script-v1", storyId: "story-v1", correlationId: "correlation-v1", scriptUnitIds: ["unit-1", "unit-2", "unit-3"] } });
  const timingBase = { timingId: audio.narrativeTiming.timingId, workspaceId: "workspace-v1", generationId: audio.generation.id, artifactId: audio.artifact.id, scriptVersionId: audio.scriptVersion.id, schemaVersion: audio.narrativeTiming.schemaVersion, mapperVersion: audio.narrativeTiming.mapperVersion, estimationAlgorithmVersion: audio.narrativeTiming.estimationAlgorithmVersion, ssmlBuilderVersion: audio.narrativeTiming.ssmlBuilderVersion, provenance: audio.narrativeTiming.units[0]!.provenance, audioDurationMs: audio.artifact.durationMs, unitCount: audio.narrativeTiming.units.length, status: "READY" as const, units: audio.narrativeTiming.units, createdAt: new Date("2026-08-09T10:00:02.000Z"), readyAt: new Date("2026-08-09T10:00:03.000Z"), invalidAt: null, invalidCode: null };
  const narrativeTiming = createNarrativeTiming({ ...timingBase, timingHash: computeNarrativeTimingContentHashV1(timingBase) });
  const template = createTemplateVersionV1({ templateVersionId: "template-v1", workspaceId: "workspace-v1", channelProfileId: "channel-v1", versionNumber: 1, templateVersion: "1.0.0", status: "PUBLISHED", canvas: { width: 1920, height: 1080, aspectRatio: "16:9" }, duration: { formatClass: "STANDARD", minimumDesiredMs: 510_000, targetMs: 555_000, maximumDesiredMs: 600_000, audioMasterAuthoritative: true }, maximumConcurrentAssets: 3, zones: [{ name: "INTRO", layoutId: "layout-intro", typographyId: "type-intro", minimumDurationMs: 170_000, maximumDurationMs: 200_000 }, { name: "BODY", layoutId: "layout-body", typographyId: "type-body", minimumDurationMs: 170_000, maximumDurationMs: 200_000 }, { name: "OUTRO", layoutId: "layout-outro", typographyId: "type-outro", minimumDurationMs: 170_000, maximumDurationMs: 200_000 }], createdAt: "2026-08-09T10:00:00.000Z", publishedBy: "reviewer", publishedAt: "2026-08-09T10:00:01.000Z" });
  const scenes = narrativeTiming.units.map((unit) => ({ sceneId: `scene-${unit.position}`, position: unit.position, startMs: unit.startMs, endMs: unit.endMs, durationMs: unit.durationMs, narrativeUnitIds: [unit.scriptUnitId], layoutId: null, assets: [] }));
  const source = createRenderPlanV1({ renderPlanId: "plan-v1", workspaceId: "workspace-v1", channelProfileId: "channel-v1", productionRunId: "run-v1", versionNumber: 1, status: "VALIDATED", scriptVersionId: audio.scriptVersion.id, scriptContentHash: audio.scriptVersion.outputHash, audioMaster: { generationId: audio.generation.id, artifactId: audio.artifact.id, artifactSha256: audio.artifact.sha256, durationMs: audio.artifact.durationMs }, narrativeTiming: { timingId: narrativeTiming.timingId, timingHash: narrativeTiming.timingHash, scriptVersionId: narrativeTiming.scriptVersionId, generationId: narrativeTiming.generationId, artifactId: narrativeTiming.artifactId, durationMs: narrativeTiming.audioDurationMs, units: narrativeTiming.units.map((unit) => ({ scriptUnitId: unit.scriptUnitId, position: unit.position, startMs: unit.startMs, endMs: unit.endMs })) }, templateVersion: { templateVersionId: template.templateVersionId, templateVersion: template.templateVersion, contentHash: template.contentHash }, varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds }, scenes, createdAt: "2026-08-09T10:00:04.000Z", validatedAt: "2026-08-09T10:00:05.000Z", frozenAt: null, supersededAt: null });
  const selections = scenes.map((scene) => ({ sceneId: scene.sceneId, outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null }));
  const variety = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: source, sceneSelections: selections, historicalRenderPlans: [] });
  const freeze = createRenderPlanFreezeV1({ sourceRenderPlan: source, varietyReport: variety, sceneSelections: selections, historicalRenderPlans: [], assets: [], storyId: "story-v1", frozenAt: "2026-08-09T10:00:06.000Z" });
  const report = validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: [] });
  if (report.verdict !== "PASS") throw new Error("video fixture must pass");
  const authorityRuntime = runtime("render.video", freeze);
  const authority: RenderVideoAuthority = Object.freeze({ runtime: authorityRuntime, freeze, script: { id: audio.scriptVersion.id, workspaceId: "workspace-v1", storyId: "story-v1", status: "APPROVED" as const, outputHash: audio.scriptVersion.outputHash, units: audio.scriptVersion.units.map(({ id, position }) => ({ id, position })) }, scriptVersion: audio.scriptVersion, audioMaster: { status: "READY" as const, workspaceId: "workspace-v1", productionRunId: "run-v1", workflowRunId: "workflow-v1", scriptVersionId: audio.scriptVersion.id, generationId: audio.generation.id, artifactId: audio.artifact.id, artifactSha256: audio.artifact.sha256, artifactObjectKey: audio.artifact.objectKey, artifactSizeBytes: audio.artifact.sizeBytes, durationMs: audio.artifact.durationMs, voiceConfigVersion: audio.audioMasterManifest.voiceConfigVersion }, audioMasterNarration: { generation: audio.narration.generation, manifest: audio.narration.manifest, artifact: audio.narration.artifact, assessment: audio.narration.assessment }, narrativeTiming, template, physicalSources: [] });
  return Object.freeze({ authority, report, audioBytes: audio.audioBytes });
}

async function videoAuthority(freeze: RenderPlanFreezeV1, physicalSources: RenderVideoAuthority["physicalSources"]): Promise<RenderVideoAuthority> {
  const fallback = await createVideoFixture();
  return Object.freeze({
    ...fallback.authority,
    runtime: runtime("render.video", freeze),
    freeze,
    physicalSources,
  });
}

function videoReader(authority: RenderVideoAuthority): RenderPipelineAuthorityReader {
  return {
    async findForBuildStep() { throw new Error("not used"); },
    async findForVideoStep() { return authority; },
  };
}

function mediaForSegments(segments: Parameters<VideoConcatenator["concatenate"]>[0]["segments"]) {
  const frameCount = segments.reduce((total, segment) => total + segment.result.manifest.media.frameCount, 0);
  const durationMs = segments.reduce((total, segment) => total + segment.request.scene.durationMs, 0);
  const boundaries = segments.slice(0, -1).map((_, index) => {
    const frame = segments.slice(0, index + 1).reduce((total, segment) => total + segment.result.manifest.media.frameCount, 0);
    return { afterScenePosition: index + 1, expectedCumulativeFrame: frame, expectedTimestampTicks: frame * 3_000, observedFrameBefore: { index: frame - 1, timestampTicks: (frame - 1) * 3_000, durationTicks: 3_000 as const }, observedFrameAfter: { index: frame, timestampTicks: frame * 3_000, durationTicks: 3_000 as const }, deviationTicks: 0 as const, verdict: "PASS" as const };
  });
  return { codecName: "h264" as const, profile: "High" as const, level: 40 as const, pixelFormat: "yuv420p" as const, width: 1920 as const, height: 1080 as const, frameRate: "30/1" as const, timeBase: "1/90000" as const, frameCount, durationMs, audioStreamCount: 0 as const, startTimeMs: 0 as const, timeline: { schemaVersion: "video-master-timeline-proof.v1" as const, timeBase: "1/90000" as const, packetCount: frameCount, firstDtsTicks: -6_000, lastDtsTicks: (frameCount - 3) * 3_000, packetDtsMonotonic: true as const, frameDurationTicks: 3_000 as const, frameCount, firstFrame: { index: 0, timestampTicks: 0, durationTicks: 3_000 as const }, lastFrame: { index: frameCount - 1, timestampTicks: (frameCount - 1) * 3_000, durationTicks: 3_000 as const }, presentationContinuous: true as const, boundaries } };
}

function renderHarness(
  authority: RenderVideoAuthority,
  report: RenderPlanValidationReportV1,
  audioBytes: Uint8Array,
  storage = new MemoryProductionStorage(),
  runtimeProof: VideoFfmpegRuntimeProofV1 = subtitleTestRuntime,
  videoDurationOffsetMs = 0,
  segmentDurationOffsetMs = 0,
  predecessorReport?: RenderPlanValidationReportV1,
) {
  const artifacts = new MemoryArtifacts();
  const calls = { render: 0, concatenate: 0, mix: 0, burn: 0, mux: 0 };
  storage.objects.set(authority.audioMaster.artifactObjectKey, { object: { objectKey: authority.audioMaster.artifactObjectKey, mimeType: "audio/wav", sizeBytes: audioBytes.byteLength, sha256: sha(audioBytes), metadata: { "artifact-id": authority.audioMaster.artifactId, "generation-key": authority.audioMasterNarration.generation.generationKey, sha256: sha(audioBytes) } }, bytes: audioBytes });
  const renderer: SegmentRenderer = { async render(input) { calls.render += 1; const bytes = new TextEncoder().encode(input.request.renderIdentity); return { bytes, media: { codecName: "h264", profile: "High", level: 40, pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000", frameCount: input.request.scene.frameCount, durationMs: input.request.scene.durationMs + segmentDurationOffsetMs, audioStreamCount: 0 } }; } };
  const concatenator: VideoConcatenator = {
    async concatenate(input) {
      calls.concatenate += 1;

      const media =
        mediaForSegments(input.segments);

      const bytes = fixtureMp4(4);
      const directory = await mkdtemp(join(tmpdir(), "mpf-video-master-"));
      const filePath = join(directory, "video-master.mp4");
      await writeFile(filePath, bytes);
      let cleaned = false;

      return {
        file: Object.freeze({
          filePath,
          sizeBytes: bytes.byteLength,
          sha256: sha(bytes),
          async cleanup() {
            if (cleaned) return;
            cleaned = true;
            await rm(directory, { recursive: true, force: true });
          },
        }),
        media: Object.freeze({
          ...media,
          durationMs:
            media.durationMs +
            videoDurationOffsetMs,
        }),
      };
    },
  };
  const mixer: AudioMixer = { async mix(input) { calls.mix += 1; const durationMs = input.identity.targetDurationMs; return { bytes: wav(durationMs), quality: { inputMeasurements: measurements(durationMs), outputMeasurements: measurements(durationMs), processorProof, normalizationMode: "TWO_PASS", firstPass: pass, secondPass: pass }, ducking: prepareAudioDuckingReportV1({ mode: "NOT_APPLICABLE", beforeNarration: null, narrationRise: null, duringNarration: null, narrationEndMs: null, afterNarration: null, observedAttackMs: null, observedReleaseMs: null }, durationMs) }; } };
  const burner: SubtitleBurner = { async burn(input) { calls.burn += 1; return { bytes: fixtureMp4(5), ass: renderSubtitleTrackAssV1(input.track), media: { codecName: "h264", profile: "High", pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000", durationMs:
      authority.freeze.frozenRenderPlan.audioMaster.durationMs +
      videoDurationOffsetMs,
    audioStreamCount: 0 }, font: { family: "DejaVu Sans", style: "Book", filePath: "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", fileSha256: "ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280", fallbackUsed: false } }; } };
  const muxer: FinalMediaMuxer = { async mux(input) { calls.mux += 1; return { bytes: fixtureMp4(6), media: { container: "mp4", durationMs: input.targetDurationMs, videoStreamCount: 1, audioStreamCount: 1, subtitleStreamCount: 0, video: { codecName: "h264", profile: "High", pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000" }, audio: { codecName: "aac", profile: "LC", sampleRateHertz: 48_000, channels: 2, channelLayout: "stereo" } } }; } };
  const handler = new RenderVideoStepHandler(videoReader(authority), { async execute(input) { return input.renderPlanId === predecessorReport?.renderPlanId ? predecessorReport : report; } }, artifacts, storage, renderer, concatenator, mixer, burner, muxer, runtimeProof);
  return { handler, artifacts, storage, calls };
}

test("render.video persists and hash-verifies the exact physical master, then replays with zero runtime calls", async () => {
  const fixture = await createVideoFixture();
  const authority = fixture.authority;
  const harness = renderHarness(authority, fixture.report, fixture.audioBytes);
  const first = await harness.handler.execute(handlerInput(authority.runtime));
  assert.equal(first.outputRef.outcome, "CREATED");
  assert.equal(harness.calls.render, authority.freeze.frozenRenderPlan.scenes.length);
  assert.equal(harness.calls.concatenate, 1);
  assert.equal(harness.artifacts.writes, 1);
  assert.ok(harness.artifacts.value);
  assert.equal(harness.artifacts.value.sha256, sha(harness.storage.objects.get(harness.artifacts.value.objectKey)!.bytes));
  assert.equal(harness.artifacts.value.freezeContentHash, authority.freeze.freezeContentHash);
  assert.equal(harness.artifacts.value.frozenRenderPlanContentHash, authority.freeze.frozenRenderPlanContentHash);

  const calls = { ...harness.calls };
  const replay = await harness.handler.execute(handlerInput(authority.runtime));
  assert.equal(replay.outputRef.outcome, "REPLAYED");
  assert.deepEqual(harness.calls, calls);
  assert.equal(harness.artifacts.writes, 1);
  assert.equal(replay.outputRef.sha256, first.outputRef.sha256);
});

test("render.video assembles the current master with unchanged segments from its predecessor", async () => {
  const { authority, report, audioBytes } = await createVideoFixture();
  const { schemaVersion: _schema, contentHash: _hash, ...base } = authority.freeze.sourceRenderPlan;
  const correctedPosition = base.scenes[1]!.position;
  const previousPlan = createRenderPlanV1({
    ...base, renderPlanId: "predecessor-plan", productionRunId: "predecessor-run",
    scenes: base.scenes.map((scene) => scene.position === correctedPosition ? { ...scene, layoutId: "previous-layout" } : scene),
  });
  const sceneSelections = authority.freeze.sceneSelections;
  const historicalRenderPlans: readonly [] = [];
  const predecessorFreeze = createRenderPlanFreezeV1({
    sourceRenderPlan: previousPlan, sceneSelections, historicalRenderPlans, assets: [], storyId: authority.freeze.storyId,
    varietyReport: evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: previousPlan, sceneSelections, historicalRenderPlans }),
    frozenAt: "2026-08-09T10:00:05.500Z",
  });
  const predecessorReport = validateRenderPlanFreezeV1({ freeze: predecessorFreeze, persistedUsageLedgerEntries: [] });
  const storage = new MemoryProductionStorage();
  const seed = new RenderSegmentWithCache({
    async render({ request }) {
      return {
        bytes: fixtureMp4(request.scene.position),
        media: { codecName: "h264", profile: "High", level: 40, pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000", frameCount: request.scene.frameCount, durationMs: Math.round(request.scene.frameCount * 1_000 / 30), audioStreamCount: 0 },
      };
    },
  }, new ProductionVideoMasterStorage(storage));
  for (const { sceneId } of previousPlan.scenes) {
    await seed.execute({ sceneId, freeze: predecessorFreeze, validationReport: predecessorReport, runtime: subtitleTestRuntime });
  }
  const harness = renderHarness({ ...authority, predecessorFreeze }, report, audioBytes, storage, subtitleTestRuntime, 0, 0, predecessorReport);
  const first = await harness.handler.execute(handlerInput(authority.runtime));
  assert.equal(first.outputRef.outcome, "CREATED");
  assert.deepEqual(harness.calls, { render: 1, concatenate: 1, mix: 1, burn: 1, mux: 1 });
  const manifests = [...storage.objects].filter(([key]) => key.endsWith("/segment-manifest.json"))
    .map(([, object]) => JSON.parse(new TextDecoder().decode(object.bytes)));
  assert.equal(manifests.filter((manifest) => manifest.reusedFrom?.freezeIdentity === predecessorFreeze.freezeIdentity).length, base.scenes.length - 1);
  const calls = { ...harness.calls };
  assert.equal((await harness.handler.execute(handlerInput(authority.runtime))).outputRef.outcome, "REPLAYED");
  assert.deepEqual(harness.calls, calls);
});

test("render.video rejects unauthorized plans, asset hash/rights divergence, and uncertain promotion without accepting output", async () => {
  const fixture = await createVideoFixture();
  const authority = fixture.authority;
  const retargeted = renderHarness(authority, fixture.report, fixture.audioBytes);
  await assert.rejects(
    () => retargeted.handler.execute(handlerInput(authority.runtime, { productionRunId: "foreign-run" })),
    stepError("RENDER_PIPELINE_INPUT_AUTHORITY_MISMATCH"),
  );
  assert.deepEqual(retargeted.calls, { render: 0, concatenate: 0, mix: 0, burn: 0, mux: 0 });
  const failedReport = { ...fixture.report, verdict: "FAIL" as const };
  const unauthorized = renderHarness(authority, failedReport as RenderPlanValidationReportV1, fixture.audioBytes);
  await assert.rejects(() => unauthorized.handler.execute(handlerInput(authority.runtime)), stepError("RENDER_VIDEO_PLAN_NOT_AUTHORIZED"));
  assert.deepEqual(unauthorized.calls, { render: 0, concatenate: 0, mix: 0, burn: 0, mux: 0 });

  const evidence = resolve(import.meta.dirname, "../../../../docs/evidence/s8-007");
  const assetFreeze = JSON.parse(await readFile(resolve(evidence, "01-multi-slot-pass.freeze.json"), "utf8")) as RenderPlanFreezeV1;
  const assetReport = JSON.parse(await readFile(resolve(evidence, "01-multi-slot-pass.report.json"), "utf8")) as RenderPlanValidationReportV1;
  const selected = assetFreeze.sceneSelections[0]!.asset!;
  const mismatched = await videoAuthority(assetFreeze, [Object.freeze({
    sceneId: assetFreeze.sceneSelections[0]!.sceneId,
    assetId: selected.assetId,
    assetVersionId: selected.assetVersionId,
    assetSha256: "f".repeat(64),
    rightsDecisionId: selected.rightsDecisionId,
    rightsDecisionHash: "e".repeat(64),
    objectKey: "workspaces/validation-multi-workspace/assets/wrong.png",
    mimeType: "image/png",
    sizeBytes: 64,
  })]);
  const divergent = renderHarness(mismatched, assetReport, new Uint8Array([1]));
  await assert.rejects(() => divergent.handler.execute(handlerInput(mismatched.runtime)), stepError("RENDER_VIDEO_ASSET_MISMATCH"));
  assert.deepEqual(divergent.calls, { render: 0, concatenate: 0, mix: 0, burn: 0, mux: 0 });

  const uncertainStorage = new MemoryProductionStorage();
  uncertainStorage.failBeforePut = true;
  const uncertain = renderHarness(authority, fixture.report, fixture.audioBytes, uncertainStorage);
  await assert.rejects(() => uncertain.handler.execute(handlerInput(authority.runtime)), stepError("RENDER_VIDEO_RECONCILIATION_REQUIRED"));
  assert.equal(uncertain.artifacts.writes, 0);
  assert.deepEqual([...uncertainStorage.objects.keys()], [authority.audioMaster.artifactObjectKey]);
});

test("a durable READY artifact with missing physical evidence fails closed before FFmpeg", async () => {
  const fixture = await createVideoFixture();
  const authority = fixture.authority;
  const initial = renderHarness(authority, fixture.report, fixture.audioBytes);
  await initial.handler.execute(handlerInput(authority.runtime));
  assert.ok(initial.artifacts.value);
  initial.storage.objects.delete(initial.artifacts.value.objectKey);
  const calls = { ...initial.calls };
  await assert.rejects(() => initial.handler.execute(handlerInput(authority.runtime)), stepError("RENDER_VIDEO_RECONCILIATION_REQUIRED"));
  assert.deepEqual(initial.calls, calls);
});

test("an exact physical final pair without a durable READY row requires S10BIS-015 reconciliation", async () => {
  const fixture = await createVideoFixture();
  const harness = renderHarness(fixture.authority, fixture.report, fixture.audioBytes);
  harness.artifacts.failPersist = true;
  await assert.rejects(
    () => harness.handler.execute(handlerInput(fixture.authority.runtime)),
    stepError("RENDER_VIDEO_RECONCILIATION_REQUIRED"),
  );
  assert.equal(harness.artifacts.value, null);
  assert.equal(harness.calls.mux, 1);
  const callsAfterCrash = { ...harness.calls };
  harness.artifacts.failPersist = false;
  await assert.rejects(
    () => harness.handler.execute(handlerInput(fixture.authority.runtime)),
    stepError("RENDER_VIDEO_RECONCILIATION_REQUIRED"),
  );
  assert.deepEqual(harness.calls, callsAfterCrash);
  assert.equal(harness.artifacts.writes, 0);
});

test("READY replay requires exact VideoMaster, SubtitleBurn, AudioMix, and final media manifest pairs", async () => {
  const fixture = await createVideoFixture();
  const scenarios: readonly ((artifact: ReadyRenderVideoArtifact, storage: MemoryProductionStorage) => void)[] = [
    (artifact, storage) => { storage.objects.delete(artifact.videoMasterManifestObjectKey); },
    (artifact, storage) => { const stored = storage.objects.get(artifact.videoMasterManifestObjectKey)!; storage.objects.set(artifact.videoMasterManifestObjectKey, { object: stored.object, bytes: new TextEncoder().encode("not-json") }); },
    (artifact, storage) => { const stored = storage.objects.get(artifact.videoMasterManifestObjectKey)!; const parsed = JSON.parse(new TextDecoder().decode(stored.bytes)) as Record<string, unknown>; parsed.masterIdentity = `video-master.v1:${"f".repeat(64)}`; const bytes = new TextEncoder().encode(JSON.stringify(parsed)); storage.objects.set(artifact.videoMasterManifestObjectKey, { object: { ...stored.object, sizeBytes: bytes.byteLength, sha256: sha(bytes), metadata: { ...stored.object.metadata, sha256: sha(bytes) } }, bytes }); },
    (artifact, storage) => { const stored = storage.objects.get(artifact.videoMasterObjectKey)!; storage.objects.set(artifact.videoMasterObjectKey, { object: stored.object, bytes: Uint8Array.from([...stored.bytes, 1]) }); },
    (artifact, storage) => { storage.objects.delete(artifact.audioMixManifestObjectKey); },
    (artifact, storage) => { const stored = storage.objects.get(artifact.audioMixManifestObjectKey)!; const parsed = JSON.parse(new TextDecoder().decode(stored.bytes)) as { identityContent: { videoMaster: { outputSha256: string } } }; parsed.identityContent.videoMaster.outputSha256 = "f".repeat(64); const bytes = new TextEncoder().encode(JSON.stringify(parsed)); storage.objects.set(artifact.audioMixManifestObjectKey, { object: { ...stored.object, sizeBytes: bytes.byteLength, sha256: sha(bytes), metadata: { ...stored.object.metadata, sha256: sha(bytes) } }, bytes }); },
    (artifact, storage) => { storage.objects.delete(artifact.subtitleBurnManifestObjectKey); },
    (artifact, storage) => { const stored = storage.objects.get(artifact.subtitleBurnManifestObjectKey)!; const parsed = JSON.parse(new TextDecoder().decode(stored.bytes)) as { identity: { videoMasterSha256: string } }; parsed.identity.videoMasterSha256 = "f".repeat(64); const bytes = new TextEncoder().encode(JSON.stringify(parsed)); storage.objects.set(artifact.subtitleBurnManifestObjectKey, { object: { ...stored.object, sizeBytes: bytes.byteLength, sha256: sha(bytes), metadata: { ...stored.object.metadata, sha256: sha(bytes) } }, bytes }); },
    (artifact, storage) => { storage.objects.delete(artifact.manifestObjectKey); },
  ];
  for (const mutate of scenarios) {
    const harness = renderHarness(fixture.authority, fixture.report, fixture.audioBytes);
    await harness.handler.execute(handlerInput(fixture.authority.runtime));
    const artifact = harness.artifacts.value!; const calls = { ...harness.calls };
    mutate(artifact, harness.storage);
    await assert.rejects(() => harness.handler.execute(handlerInput(fixture.authority.runtime)), stepError("RENDER_VIDEO_RECONCILIATION_REQUIRED"));
    assert.deepEqual(harness.calls, calls);
  }
});

function installCoordinatedFinalMediaForgery(
  artifact: ReadyRenderVideoArtifact,
  storage: MemoryProductionStorage,
  overrides: Partial<Omit<FinalMediaIdentityV1, "schemaVersion" | "identity">>,
): ReadyRenderVideoArtifact {
  const media = storage.objects.get(artifact.objectKey)!;
  const storedManifest = storage.objects.get(artifact.manifestObjectKey)!;
  const currentManifest = JSON.parse(new TextDecoder().decode(storedManifest.bytes)) as FinalMediaManifestV1;
  const { schemaVersion: _schemaVersion, identity: _identity, ...currentIdentity } = currentManifest.identityContent;
  const forgedIdentity = createFinalMediaIdentityV1({ ...currentIdentity, ...overrides });
  const forgedManifest = prepareFinalMediaManifestV1(forgedIdentity, media.bytes, currentManifest.media);
  const forgedManifestBytes = new TextEncoder().encode(JSON.stringify(forgedManifest));
  const keys = finalMediaObjectKeysV1(forgedIdentity);

  assert.equal(
    rehydrateFinalMediaManifestV1(forgedManifest, {
      identity: forgedIdentity,
      bytes: media.bytes,
      targetDurationMs: artifact.durationMs,
    }).contentHash,
    forgedManifest.contentHash,
  );

  storage.objects.delete(artifact.objectKey);
  storage.objects.delete(artifact.manifestObjectKey);
  storage.objects.set(keys.media, {
    object: Object.freeze({
      objectKey: keys.media,
      mimeType: "video/mp4",
      sizeBytes: media.bytes.byteLength,
      sha256: sha(media.bytes),
      metadata: Object.freeze({ "artifact-id": "final-media-video-v1", "generation-key": forgedIdentity.identity, sha256: sha(media.bytes) }),
    }),
    bytes: media.bytes,
  });
  storage.objects.set(keys.manifest, {
    object: Object.freeze({
      objectKey: keys.manifest,
      mimeType: "application/json",
      sizeBytes: forgedManifestBytes.byteLength,
      sha256: sha(forgedManifestBytes),
      metadata: Object.freeze({ "artifact-id": "final-media-manifest-v1", "generation-key": forgedIdentity.identity, sha256: sha(forgedManifestBytes) }),
    }),
    bytes: forgedManifestBytes,
  });
  return Object.freeze({
    ...artifact,
    finalMediaIdentity: forgedIdentity.identity,
    finalMediaManifestContentHash: forgedManifest.contentHash,
    objectKey: keys.media,
    manifestObjectKey: keys.manifest,
  });
}

function installCoordinatedUpstreamForgery(
  artifact: ReadyRenderVideoArtifact,
  authority: RenderVideoAuthority,
  storage: MemoryProductionStorage,
  input: Readonly<{
    readonly master?: Partial<Omit<ReturnType<typeof createVideoMasterIdentityV1>, "schemaVersion" | "identity">>;
    readonly subtitle?: Partial<Omit<ReturnType<typeof createSubtitleBurnIdentityV1>, "schemaVersion" | "identity">>;
    readonly audio?: Partial<Omit<ReturnType<typeof createAudioMixIdentityV1>, "schemaVersion" | "identity">>;
    readonly finalDurationMs?: number;
  }>,
): ReadyRenderVideoArtifact {
  const masterMedia = storage.objects.get(artifact.videoMasterObjectKey)!;
  const masterJson = JSON.parse(new TextDecoder().decode(storage.objects.get(artifact.videoMasterManifestObjectKey)!.bytes)) as { identityContent: ReturnType<typeof createVideoMasterIdentityV1>; media: Parameters<typeof prepareVideoMasterManifestV1>[1]["media"] };
  const { schemaVersion: _masterSchema, identity: _masterIdentity, ...masterBase } = masterJson.identityContent;
  const masterIdentity = createVideoMasterIdentityV1({ ...masterBase, ...input.master });
  const masterManifest = prepareVideoMasterManifestV1(masterIdentity, { file: { sizeBytes: masterMedia.bytes.byteLength, sha256: sha(masterMedia.bytes) }, media: masterJson.media });

  const subtitleMedia = storage.objects.get(artifact.subtitleBurnObjectKey)!;
  const subtitleJson = JSON.parse(new TextDecoder().decode(storage.objects.get(artifact.subtitleBurnManifestObjectKey)!.bytes)) as { identity: ReturnType<typeof createSubtitleBurnIdentityV1>; media: Parameters<typeof prepareSubtitleBurnManifestV1>[4]; font: Parameters<typeof prepareSubtitleBurnManifestV1>[5] };
  const { schemaVersion: _subtitleSchema, identity: _subtitleIdentity, ...subtitleBase } = subtitleJson.identity;
  const subtitleIdentity = createSubtitleBurnIdentityV1({ ...subtitleBase, videoMasterIdentity: masterIdentity.identity, videoMasterManifestHash: masterManifest.contentHash, videoMasterSha256: masterManifest.outputSha256, videoMasterBytes: masterManifest.outputBytes, videoMasterDurationMs: masterManifest.media.durationMs, ...input.subtitle });
  const track = createSubtitleTrackV1({ scriptVersion: authority.scriptVersion, narrativeTiming: authority.narrativeTiming, templateVersion: authority.template });
  const subtitleManifest = prepareSubtitleBurnManifestV1(subtitleIdentity, track, subtitleMedia.bytes, renderSubtitleTrackAssV1(track), subtitleJson.media, subtitleJson.font);

  const audioMedia = storage.objects.get(artifact.audioMixObjectKey)!;
  const audioJson = JSON.parse(new TextDecoder().decode(storage.objects.get(artifact.audioMixManifestObjectKey)!.bytes)) as { identityContent: ReturnType<typeof createAudioMixIdentityV1>; media: { quality: Parameters<typeof prepareAudioMixManifestV1>[1]["quality"]; ducking: Parameters<typeof prepareAudioMixManifestV1>[1]["ducking"] } };
  const { schemaVersion: _audioSchema, identity: _audioIdentity, ...audioBase } = audioJson.identityContent;
  const audioIdentity = createAudioMixIdentityV1({ ...audioBase, videoMaster: { ...audioBase.videoMaster, identity: masterIdentity.identity, manifestContentHash: masterManifest.contentHash, outputSha256: masterManifest.outputSha256, outputBytes: masterManifest.outputBytes, durationMs: masterManifest.media.durationMs }, ...input.audio });
  const audioManifest = prepareAudioMixManifestV1(audioIdentity, { bytes: audioMedia.bytes, quality: audioJson.media.quality, ducking: audioJson.media.ducking });

  const finalMedia = storage.objects.get(artifact.objectKey)!;
  const finalJson = JSON.parse(new TextDecoder().decode(storage.objects.get(artifact.manifestObjectKey)!.bytes)) as FinalMediaManifestV1;
  const { schemaVersion: _finalSchema, identity: _finalIdentity, ...finalBase } = finalJson.identityContent;
  const finalIdentity = createFinalMediaIdentityV1({ ...finalBase, videoMasterIdentity: masterIdentity.identity, videoMasterManifestHash: masterManifest.contentHash, videoMasterSha256: masterManifest.outputSha256, subtitleBurnIdentity: subtitleIdentity.identity, subtitleBurnManifestHash: subtitleManifest.contentHash, subtitleBurnSha256: subtitleManifest.outputSha256, audioMixIdentity: audioIdentity.identity, audioMixManifestHash: audioManifest.contentHash, audioMixSha256: audioManifest.outputSha256 });
  const finalManifest = prepareFinalMediaManifestV1(finalIdentity, finalMedia.bytes, { ...finalJson.media, durationMs: input.finalDurationMs ?? finalJson.media.durationMs });

  const masterKeys = videoMasterObjectKeysV1(masterIdentity);
  const subtitleKeys = subtitleBurnObjectKeysV1(subtitleIdentity);
  const audioKeys = audioMixObjectKeysV1(audioIdentity);
  const finalKeys = finalMediaObjectKeysV1(finalIdentity);
  for (const key of [artifact.videoMasterObjectKey, artifact.videoMasterManifestObjectKey, artifact.subtitleBurnObjectKey, artifact.subtitleBurnManifestObjectKey, artifact.audioMixObjectKey, artifact.audioMixManifestObjectKey, artifact.objectKey, artifact.manifestObjectKey]) storage.objects.delete(key);
  const write = (key: string, mimeType: string, artifactId: string, generationKey: string, bytes: Uint8Array) => storage.objects.set(key, { object: Object.freeze({ objectKey: key, mimeType, sizeBytes: bytes.byteLength, sha256: sha(bytes), metadata: Object.freeze({ "artifact-id": artifactId, "generation-key": generationKey, sha256: sha(bytes) }) }), bytes });
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const masterManifestBytes = json(masterManifest); const subtitleManifestBytes = json(subtitleManifest); const audioManifestBytes = json(audioManifest); const finalManifestBytes = json(finalManifest);
  write(masterKeys.media, "video/mp4", "video-master-media-v1", masterIdentity.identity, masterMedia.bytes); write(masterKeys.manifest, "application/json", "video-master-manifest-v1", masterIdentity.identity, masterManifestBytes);
  write(subtitleKeys.media, "video/mp4", "subtitle-burn-video-v1", subtitleIdentity.identity, subtitleMedia.bytes); write(subtitleKeys.manifest, "application/json", "subtitle-burn-manifest-v1", subtitleIdentity.identity, subtitleManifestBytes);
  write(audioKeys.media, "audio/wav", "audio-mix-media-v1", audioIdentity.identity, audioMedia.bytes); write(audioKeys.manifest, "application/json", "audio-mix-manifest-v1", audioIdentity.identity, audioManifestBytes);
  write(finalKeys.media, "video/mp4", "final-media-video-v1", finalIdentity.identity, finalMedia.bytes); write(finalKeys.manifest, "application/json", "final-media-manifest-v1", finalIdentity.identity, finalManifestBytes);
  return Object.freeze({ ...artifact, videoMasterIdentity: masterIdentity.identity, videoMasterManifestContentHash: masterManifest.contentHash, videoMasterObjectKey: masterKeys.media, videoMasterManifestObjectKey: masterKeys.manifest, videoMasterSha256: masterManifest.outputSha256, videoMasterSizeBytes: masterManifest.outputBytes, subtitleBurnIdentity: subtitleIdentity.identity, subtitleBurnManifestContentHash: subtitleManifest.contentHash, subtitleBurnObjectKey: subtitleKeys.media, subtitleBurnManifestObjectKey: subtitleKeys.manifest, subtitleBurnSha256: subtitleManifest.outputSha256, subtitleBurnSizeBytes: subtitleManifest.outputBytes, audioMixIdentity: audioIdentity.identity, audioMixManifestContentHash: audioManifest.contentHash, audioMixObjectKey: audioKeys.media, audioMixManifestObjectKey: audioKeys.manifest, audioMixSha256: audioManifest.outputSha256, audioMixSizeBytes: audioManifest.outputBytes, finalMediaIdentity: finalIdentity.identity, finalMediaManifestContentHash: finalManifest.contentHash, objectKey: finalKeys.media, manifestObjectKey: finalKeys.manifest, durationMs: finalManifest.media.durationMs });
}

test("READY replay rebinds a self-consistent final identity to every current upstream authority before media runtime", async () => {
  const fixture = await createVideoFixture();
  const digest = (character: string): string => character.repeat(64);
  const scenarios: ReadonlyArray<Readonly<{ name: string; overrides: Partial<Omit<FinalMediaIdentityV1, "schemaVersion" | "identity">> }>> = [
    { name: "RenderPlan freeze identity/hash", overrides: { renderPlanFreezeIdentity: "forged-freeze-v1", renderPlanFreezeHash: digest("f") } },
    { name: "PASS report hash", overrides: { validationReportHash: digest("e") } },
    { name: "VideoMaster identity/manifest/hash", overrides: { videoMasterIdentity: "forged-video-master-v1", videoMasterManifestHash: digest("d"), videoMasterSha256: digest("c") } },
    { name: "SubtitleBurn identity/manifest/hash", overrides: { subtitleBurnIdentity: "forged-subtitle-burn-v1", subtitleBurnManifestHash: digest("b"), subtitleBurnSha256: digest("a") } },
    { name: "AudioMix identity/manifest/hash", overrides: { audioMixIdentity: "forged-audio-mix-v1", audioMixManifestHash: digest("9"), audioMixSha256: digest("8") } },
    { name: "FFmpeg runtime report hash", overrides: { runtimeReportHash: digest("7") } },
    { name: "Workspace", overrides: { workspaceId: "forged-workspace-v1" } },
    { name: "ProductionRun", overrides: { productionRunId: "forged-production-run-v1" } },
    { name: "WorkflowRun", overrides: { workflowRunId: "forged-workflow-run-v1" } },
  ];

  for (const scenario of scenarios) {
    const harness = renderHarness(fixture.authority, fixture.report, fixture.audioBytes);
    await harness.handler.execute(handlerInput(fixture.authority.runtime));
    const artifact = harness.artifacts.value!;
    const callsBeforeReplay = { ...harness.calls };
    harness.artifacts.value = installCoordinatedFinalMediaForgery(artifact, harness.storage, scenario.overrides);

    await assert.rejects(
      () => harness.handler.execute(handlerInput(fixture.authority.runtime)),
      stepError("RENDER_VIDEO_RECONCILIATION_REQUIRED"),
      scenario.name,
    );
    assert.deepEqual(harness.calls, callsBeforeReplay, `${scenario.name} invoked media runtime`);
  }
});

test("READY replay rejects coordinated VideoMaster, SubtitleBurn, AudioMix, and duration substitutions before media runtime", async () => {
  const digest = (character: string): string => character.repeat(64);
  const scenarios: ReadonlyArray<Readonly<{ name: string; input: Parameters<typeof installCoordinatedUpstreamForgery>[3] }>> = [
    { name: "VideoMaster channel", input: { master: { channelProfileId: "forged-channel-v1" } } },
    { name: "VideoMaster ordered segment graph", input: {} },
    { name: "SubtitleBurn authority", input: { subtitle: { workspaceId: "forged-workspace-v1" } } },
    { name: "AudioMix narration authority", input: {} },
    { name: "Artifact and final duration", input: { finalDurationMs: 555_001 } },
  ];
  for (const scenario of scenarios) {
    const fixture = await createVideoFixture();
    const harness = renderHarness(fixture.authority, fixture.report, fixture.audioBytes);
    await harness.handler.execute(handlerInput(fixture.authority.runtime));
    const artifact = harness.artifacts.value!;
    const calls = { ...harness.calls };
    const input = scenario.name === "VideoMaster ordered segment graph"
      ? { master: { segments: (JSON.parse(new TextDecoder().decode(harness.storage.objects.get(artifact.videoMasterManifestObjectKey)!.bytes)) as { identityContent: ReturnType<typeof createVideoMasterIdentityV1> }).identityContent.segments.map((segment, index) => index === 0 ? { ...segment, outputSha256: digest("f") } : segment) } }
      : scenario.name === "AudioMix narration authority"
        ? { audio: { narration: { ...(JSON.parse(new TextDecoder().decode(harness.storage.objects.get(artifact.audioMixManifestObjectKey)!.bytes)) as { identityContent: ReturnType<typeof createAudioMixIdentityV1> }).identityContent.narration, generationKey: ["forged", "generation", "key", "v1"].join("-") } } }
        : scenario.input;
    harness.artifacts.value = installCoordinatedUpstreamForgery(artifact, fixture.authority, harness.storage, input);
    await assert.rejects(() => harness.handler.execute(handlerInput(fixture.authority.runtime)), stepError("RENDER_VIDEO_RECONCILIATION_REQUIRED"), scenario.name);
    assert.deepEqual(harness.calls, calls, `${scenario.name} invoked media runtime`);
  }
});

test("final playable media exposes an existing QC-compatible one-video/one-audio policy", async () => {
  const fixture = await createVideoFixture(); const harness = renderHarness(fixture.authority, fixture.report, fixture.audioBytes);
  await harness.handler.execute(handlerInput(fixture.authority.runtime));
  const artifact = harness.artifacts.value!; const stored = harness.storage.objects.get(artifact.manifestObjectKey)!;
  const policy = deriveFinalMediaQualityPolicyV1(JSON.parse(new TextDecoder().decode(stored.bytes)));
  assert.deepEqual(policy.videoStreamCount, { minimum: 1, maximum: 1 });
  assert.deepEqual(policy.audioStreamCount, { minimum: 1, maximum: 1 });
  assert.deepEqual(policy.duration, { expectedMs: artifact.durationMs, toleranceMs: 0 });
});

test("the handler's runtime identity is normative", async () => {
  const fixture = await createVideoFixture();
  const authority = fixture.authority;
  const changedRuntime: VideoFfmpegRuntimeProofV1 = Object.freeze({ ...subtitleTestRuntime, reportHash: "a".repeat(64) });
  const harness = renderHarness(authority, fixture.report, fixture.audioBytes, new MemoryProductionStorage(), changedRuntime);
  const result = await harness.handler.execute(handlerInput(authority.runtime));
  assert.equal(result.outputRef.runtimeReportHash, changedRuntime.reportHash);
  assert.equal(harness.artifacts.value?.runtimeReportHash, changedRuntime.reportHash);
  assert.equal(harness.calls.render, authority.freeze.frozenRenderPlan.scenes.length);
  assert.equal(harness.calls.concatenate, 1);
  assert.equal(harness.calls.mix, 1);
  assert.equal(harness.calls.burn, 1);
  assert.equal(harness.calls.mux, 1);
});


test(
  "render.video accepts a frame-bounded CFR VideoMaster tail while FinalMedia remains AudioMaster-exact",
  async () => {
    const fixture =
      await createVideoFixture();

    const audioDurationMs =
      fixture.authority.freeze
        .frozenRenderPlan
        .audioMaster
        .durationMs;

    const videoDurationOffsetMs = 13;

    assert.ok(
      videoDurationOffsetMs <
        1_000 / 30,
    );

    const harness =
      renderHarness(
        fixture.authority,
        fixture.report,
        fixture.audioBytes,
        new MemoryProductionStorage(),
        subtitleTestRuntime,
        videoDurationOffsetMs,
      );

    const first =
      await harness.handler.execute(
        handlerInput(
          fixture.authority.runtime,
        ),
      );

    assert.equal(
      first.outputRef.outcome,
      "CREATED",
    );

    assert.equal(
      harness.artifacts.value?.durationMs,
      audioDurationMs,
    );

    const callsAfterCreate = {
      ...harness.calls,
    };

    await harness.handler.execute(
      handlerInput(
        fixture.authority.runtime,
      ),
    );

    assert.deepEqual(
      harness.calls,
      callsAfterCreate,
      "READY replay must not invoke FFmpeg again",
    );
  },
);


test("READY replay accepts frame-valid cached segment duration distinct from logical scene duration", async () => {
  const fixture = await createVideoFixture();
  const harness = renderHarness(fixture.authority, fixture.report, fixture.audioBytes, new MemoryProductionStorage(), subtitleTestRuntime, 0, 1);
  const first = await harness.handler.execute(handlerInput(fixture.authority.runtime));
  assert.equal(first.outputRef.outcome, "CREATED");
  const calls = { ...harness.calls };
  await harness.handler.execute(handlerInput(fixture.authority.runtime));
  assert.deepEqual(harness.calls, calls);
});


test("build handler never ignores supplied pedagogical admission evidence",async()=>{
 const f=buildFixture();
 const authority={...f.authority,varietyReview:{set:{} as never,history:[]}};
 await assert.rejects(buildHandler(authority,f.freezes).execute(handlerInput(authority.runtime)),(e:unknown)=>e instanceof StepExecutionError && e.code==="EDITORIAL_REVIEW_INVALID");
 assert.equal(f.freezes.writes,0);
});
