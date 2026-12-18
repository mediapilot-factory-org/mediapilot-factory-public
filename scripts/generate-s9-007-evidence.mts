import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertArtifactManifestSafeJsonV1,
  BurnSubtitles,
  ConcatenateVideoMaster,
  CreateArtifactManifest,
  createSegmentRenderRequestV1,
  deriveSubtitleBurnQualityPolicyV1,
  InspectMediaQuality,
  MixNarrationAndMusic,
  RenderSegment,
  type ArtifactManifestStorage,
  type AudioMixer,
  type ObjectStorageObject,
  type ObjectStoragePutIfAbsentRequest,
  type SubtitleBurner,
  type VideoConcatenator,
  type VideoMasterFilePutIfAbsentRequest,
  type VideoMasterStorage,
  type VideoConcatSegmentV1,
} from "../packages/application/src/index.js";
import {
  approvedVarietyPolicyV1,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  createSubtitleTrackV1,
  createTemplateVersionV1,
  evaluateVarietyV1,
  renderSubtitleTrackAssV1,
  validateRenderPlanFreezeV1,
} from "../packages/domain/src/index.js";
import { generateS9007AudioMasterFixture, rehydrateS9007NarrativeTiming } from "../packages/application/tests/fixtures/s9-007-audio-master.js";
import {
  FfmpegAudioMixer,
  FfmpegQualityInspector,
  FfmpegSegmentRenderer,
  FfmpegSubtitleBurner,
  FfmpegVideoConcatenator,
  officialVideoFfmpegRuntimeProofV1,
  officialVideoFfmpegRuntimeReportV1,
  PinnedVideoFfmpegDockerRunner,
  videoFfmpegDockerContainerNamePrefixes,
} from "../packages/video-ffmpeg/src/index.js";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const officialEvidence = resolve(repository, "docs/evidence/s9-007");
const replayRoot = resolve(repository, ".tmp-s9-007-evidence-runs");
const evidence = process.env.MEDIAPILOT_S9_007_EVIDENCE_DIRECTORY === undefined
  ? officialEvidence
  : resolve(process.env.MEDIAPILOT_S9_007_EVIDENCE_DIRECTORY);
if (evidence !== officialEvidence && !evidence.startsWith(`${replayRoot}${sep}`)) throw new Error(`Unsafe S9-007 evidence target: ${evidence}`);
if (process.env.MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT !== "1") throw new Error("S9-007 evidence requires the digest-pinned Docker-direct runtime; host fallback is forbidden.");

const compare = (left: string, right: string): -1 | 0 | 1 => left < right ? -1 : left > right ? 1 : 0;
const sha = (value: Uint8Array | string): string => createHash("sha256").update(value).digest("hex");
const jsonBytes = (value: unknown): Uint8Array => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
const putJson = async (name: string, value: unknown): Promise<void> => await writeFile(resolve(evidence, name), jsonBytes(value));

class EvidenceStore implements ArtifactManifestStorage, VideoMasterStorage {
  public readonly values = new Map<string, Readonly<{ readonly object: ObjectStorageObject; readonly bytes: Uint8Array }>>();
  public throwAfterWrite = false;
  public throwBeforeWrite = false;

  public async putIfAbsent(request: ObjectStoragePutIfAbsentRequest) {
    if (this.throwBeforeWrite) throw new Error("deterministic-uncertain-before-write");
    const existing = this.values.get(request.objectKey);
    if (existing !== undefined) return { outcome: "ALREADY_EXISTS" as const, object: existing.object };
    const object = Object.freeze({
      objectKey: request.objectKey,
      mimeType: request.mimeType,
      sizeBytes: request.bytes.byteLength,
      sha256: request.sha256,
      metadata: request.metadata,
    });
    this.values.set(request.objectKey, Object.freeze({ object, bytes: Uint8Array.from(request.bytes) }));
    if (this.throwAfterWrite) throw new Error("deterministic-uncertain-after-write");
    return { outcome: "CREATED" as const, object };
  }

  public async putFileIfAbsent(request: VideoMasterFilePutIfAbsentRequest) {
    const bytes = new Uint8Array(await readFile(request.filePath));
    if (bytes.byteLength !== request.sizeBytes || sha(bytes) !== request.sha256) {
      throw new Error("File-backed evidence differs from the declared identity.");
    }
    return await this.putIfAbsent({ ...request, bytes });
  }

  public async verify(expected: Parameters<VideoMasterStorage["verify"]>[0]) {
    const { object, bytes } = await this.get(expected.objectKey);
    if (object.mimeType !== expected.mimeType || object.sizeBytes !== expected.sizeBytes ||
      object.sha256 !== expected.sha256 || object.metadata["artifact-id"] !== expected.artifactId ||
      object.metadata["generation-key"] !== expected.generationKey || bytes.byteLength !== expected.sizeBytes || sha(bytes) !== expected.sha256) {
      throw new Error("Stored evidence differs from the declared identity.");
    }
    return object;
  }

  public async materialize(objectKey: string) {
    const { object, bytes } = await this.get(objectKey);
    const filePath = join(scratch, `materialized-${sha(objectKey)}.mp4`);
    await writeFile(filePath, bytes, { flag: "wx" });
    return { object, file: { filePath, sizeBytes: bytes.byteLength, sha256: sha(bytes), cleanup: async () => { await rm(filePath, { force: true }); } } };
  }

  public async head(objectKey: string) {
    const stored = this.values.get(objectKey);
    return stored === undefined ? { exists: false as const } : { exists: true as const, object: stored.object };
  }

  public async get(objectKey: string) {
    const stored = this.values.get(objectKey);
    if (stored === undefined) throw new Error("missing deterministic evidence object");
    return Object.freeze({ object: stored.object, bytes: Uint8Array.from(stored.bytes) });
  }
}

await rm(evidence, { recursive: true, force: true });
await mkdir(evidence, { recursive: true });
const scratch = evidence === officialEvidence
  ? resolve(repository, ".tmp-s9-007-evidence")
  : resolve(replayRoot, `${basename(evidence)}-scratch`);
await rm(scratch, { recursive: true, force: true });
await mkdir(scratch, { recursive: true });

try {
  const audio = await generateS9007AudioMasterFixture();
  const script = audio.scriptVersion;
  const narrativeTiming = rehydrateS9007NarrativeTiming(audio);
  if (audio.result.disposition !== "CREATED" || audio.retryResult.disposition !== "REUSED" || audio.generation.status !== "READY" || narrativeTiming.status !== "READY") throw new Error("S9-007 Audio Master creation/retry authorities are not READY and converged.");
  if (audio.artifact.sha256 !== sha(audio.audioBytes) || audio.artifact.sizeBytes !== audio.audioBytes.byteLength || audio.artifact.durationMs !== narrativeTiming.audioDurationMs) throw new Error("S9-007 Audio Master bytes diverge from the real use-case authorities.");

  const templateVersion = createTemplateVersionV1({
    templateVersionId: "s9-007-template",
    workspaceId: "s9-007-workspace",
    channelProfileId: "s9-007-channel",
    versionNumber: 1,
    templateVersion: "1.0.0",
    status: "PUBLISHED",
    canvas: { width: 1920, height: 1080, aspectRatio: "16:9" },
    duration: { formatClass: "STANDARD", minimumDesiredMs: 510_000, targetMs: 555_000, maximumDesiredMs: 600_000, audioMasterAuthoritative: true },
    maximumConcurrentAssets: 3,
    zones: [
      { name: "INTRO", layoutId: "layout-intro", typographyId: "type-intro", minimumDurationMs: 170_000, maximumDurationMs: 200_000 },
      { name: "BODY", layoutId: "layout-body", typographyId: "type-body", minimumDurationMs: 170_000, maximumDurationMs: 200_000 },
      { name: "OUTRO", layoutId: "layout-outro", typographyId: "type-outro", minimumDurationMs: 170_000, maximumDurationMs: 200_000 },
    ],
    createdAt: "2026-08-09T10:10:00.000Z",
    publishedBy: "s9-007-evidence-reviewer",
    publishedAt: "2026-08-09T10:10:01.000Z",
  });
  const scenes = narrativeTiming.units.map((unit) => Object.freeze({
    sceneId: `s9-007-scene-${String(unit.position).padStart(2, "0")}`,
    position: unit.position,
    startMs: unit.startMs,
    endMs: unit.endMs,
    durationMs: unit.durationMs,
    narrativeUnitIds: [unit.scriptUnitId],
    layoutId: null,
    assets: [],
  }));
  const renderPlan = createRenderPlanV1({
    renderPlanId: "s9-007-render-plan",
    workspaceId: "s9-007-workspace",
    channelProfileId: templateVersion.channelProfileId,
    productionRunId: "s9-007-run",
    versionNumber: 1,
    status: "VALIDATED",
    scriptVersionId: script.id,
    scriptContentHash: script.outputHash,
    audioMaster: { generationId: audio.generation.id, artifactId: audio.artifact.id, artifactSha256: audio.artifact.sha256, durationMs: audio.artifact.durationMs },
    narrativeTiming: {
      timingId: narrativeTiming.timingId,
      timingHash: narrativeTiming.timingHash,
      scriptVersionId: narrativeTiming.scriptVersionId,
      generationId: narrativeTiming.generationId,
      artifactId: narrativeTiming.artifactId,
      durationMs: narrativeTiming.audioDurationMs,
      units: narrativeTiming.units.map((unit) => ({ scriptUnitId: unit.scriptUnitId, position: unit.position, startMs: unit.startMs, endMs: unit.endMs })),
    },
    templateVersion: { templateVersionId: templateVersion.templateVersionId, templateVersion: templateVersion.templateVersion, contentHash: templateVersion.contentHash },
    varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
    scenes,
    createdAt: "2026-08-09T10:10:02.000Z",
    validatedAt: "2026-08-09T10:10:03.000Z",
    frozenAt: null,
    supersededAt: null,
  });
  const sceneSelections = scenes.map((scene) => Object.freeze({ sceneId: scene.sceneId, outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null }));
  const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan, sceneSelections, historicalRenderPlans: [] });
  const freeze = createRenderPlanFreezeV1({ sourceRenderPlan: renderPlan, varietyReport, sceneSelections, historicalRenderPlans: [], assets: [], storyId: script.storyId, frozenAt: "2026-08-09T10:10:04.000Z" });
  const validationReport = validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: [] });
  if (validationReport.verdict !== "PASS") throw new Error("The coherent S9-007 RenderPlan freeze must pass validation.");

  const runner = new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: videoFfmpegDockerContainerNamePrefixes.evidence });
  const store = new EvidenceStore();
  const renderer = new RenderSegment(new FfmpegSegmentRenderer({ ffmpegPath: "ffmpeg", ffprobePath: "ffprobe", runner, temporaryRoot: scratch, globalLockPath: join(scratch, "render.lock") }));
  const segments: VideoConcatSegmentV1[] = [];
  for (const scene of freeze.frozenRenderPlan.scenes) {
    const rendered = await renderer.execute({ freeze, validationReport, sceneId: scene.sceneId, runtime: officialVideoFfmpegRuntimeProofV1 });
    const request = createSegmentRenderRequestV1({ freeze, validationReport, sceneId: scene.sceneId, runtime: officialVideoFfmpegRuntimeProofV1 }).request;
    segments.push(Object.freeze({ request, result: rendered.result, bytes: rendered.bytes }));
  }

  let concatCalls = 0;
  const concatAdapter = new FfmpegVideoConcatenator({ ffmpegPath: "ffmpeg", ffprobePath: "ffprobe", runner, temporaryRoot: scratch, globalLockPath: join(scratch, "concat.lock") });
  const concatenator: VideoConcatenator = { async concatenate(input) { concatCalls += 1; return await concatAdapter.concatenate(input); } };
  const concatenate = new ConcatenateVideoMaster(concatenator, store);
  const videoInput = { freeze, validationReport, segments: [...segments].reverse(), runtimeReportHash: officialVideoFfmpegRuntimeProofV1.reportHash };
  const videoMaster = await concatenate.execute(videoInput);
  const videoRetry = await concatenate.execute(videoInput);
  if (videoMaster.outcome !== "CREATED" || videoRetry.outcome !== "REUSED" || concatCalls !== 1) throw new Error("S9-007 Video Master promotion did not converge.");

  const masterBytes = (await store.get(videoMaster.mediaObjectKey)).bytes;
  const masterFile = (await store.materialize(videoMaster.mediaObjectKey)).file;
  const narration = audio.narration;
  let mixerCalls = 0;
  const mixAdapter = new FfmpegAudioMixer({ ffmpegPath: "ffmpeg", ffprobePath: "ffprobe", runner, audioProcessRunner: runner, temporaryRoot: scratch, globalLockPath: join(scratch, "mix.lock") });
  const mixer: AudioMixer = { async mix(input) { mixerCalls += 1; return await mixAdapter.mix(input); } };
  const mix = new MixNarrationAndMusic(mixer, store);
  const mixInput = { freeze, validationReport, videoMaster: { manifest: videoMaster.manifest }, narration, music: null, runtime: officialVideoFfmpegRuntimeProofV1 };
  const audioMix = await mix.execute(mixInput);
  const audioMixRetry = await mix.execute(mixInput);
  if (audioMix.outcome !== "CREATED" || audioMixRetry.outcome !== "REUSED" || mixerCalls !== 1) throw new Error("S9-007 Audio Mix promotion did not converge.");

  const subtitleTrack = createSubtitleTrackV1({ scriptVersion: script, narrativeTiming, templateVersion });
  let burnCalls = 0;
  const burnAdapter = new FfmpegSubtitleBurner({ ffmpegPath: "ffmpeg", ffprobePath: "ffprobe", runner, temporaryRoot: scratch, globalLockPath: join(scratch, "subtitle.lock") });
  const burner: SubtitleBurner = { async burn(input) { burnCalls += 1; return await burnAdapter.burn(input); } };
  const burn = new BurnSubtitles(burner, store);
  const burnInput = { freeze, validationReport, scriptVersion: script, narrativeTiming, templateVersion, videoMaster: { manifest: videoMaster.manifest, file: masterFile }, runtime: officialVideoFfmpegRuntimeProofV1 };
  const subtitleBurn = await burn.execute(burnInput);
  const subtitleRetry = await burn.execute(burnInput);
  if (subtitleBurn.outcome !== "CREATED" || subtitleRetry.outcome !== "REUSED" || burnCalls !== 1) throw new Error("S9-007 Subtitle Burn promotion did not converge.");

  const inspector = new FfmpegQualityInspector({ ffmpegPath: "ffmpeg", ffprobePath: "ffprobe", runner, temporaryRoot: scratch });
  const qualityPolicy = deriveSubtitleBurnQualityPolicyV1(subtitleBurn.manifest);
  const qualityReport = await new InspectMediaQuality(inspector).execute({
    workspaceId: freeze.workspaceId,
    bytes: subtitleBurn.bytes,
    mediaSha256: subtitleBurn.manifest.outputSha256,
    runtime: officialVideoFfmpegRuntimeProofV1,
    policy: qualityPolicy,
    authority: { kind: "SUBTITLE_BURN", manifest: subtitleBurn.manifest },
  });
  if (qualityReport.verdict !== "PASS") throw new Error("The real S9-007 ffprobe quality report must PASS.");

  const artifactInput = {
    freeze,
    validationReport,
    scriptVersion: script,
    narrativeTiming,
    templateVersion,
    audioMaster: narration,
    segments,
    videoMaster: { manifest: videoMaster.manifest },
    audioMix: { manifest: audioMix.manifest, bytes: audioMix.bytes },
    subtitleBurn: { manifest: subtitleBurn.manifest, bytes: subtitleBurn.bytes },
    qualityReport,
  };
  const createManifest = new CreateArtifactManifest(store);
  const artifactManifest = await createManifest.execute(artifactInput);
  const artifactRetry = await createManifest.execute(artifactInput);
  if (artifactManifest.outcome !== "CREATED" || artifactRetry.outcome !== "REUSED") throw new Error("S9-007 Artifact Manifest promotion did not converge.");
  assertArtifactManifestSafeJsonV1(artifactManifest.manifest);

  const uncertain = new EvidenceStore();
  uncertain.throwAfterWrite = true;
  const reconciled = await new CreateArtifactManifest(uncertain).execute(artifactInput);
  if (reconciled.outcome !== "REUSED" || uncertain.values.size !== 1) throw new Error("S9-007 uncertain-write reconciliation did not converge.");
  const absent = new EvidenceStore();
  absent.throwBeforeWrite = true;
  let absentCode: string | null = null;
  try { await new CreateArtifactManifest(absent).execute(artifactInput); }
  catch (error) { absentCode = error instanceof Error && "code" in error ? String((error as Error & { code: unknown }).code) : null; }
  if (absentCode !== "ARTIFACT_MANIFEST_RECONCILIATION_REQUIRED") throw new Error("S9-007 absent-object reconciliation proof diverged.");

  await putJson("script-version.json", script);
  await putJson("audio-master.generation.json", audio.generation);
  await putJson("audio-master.artifact.json", audio.artifact);
  await putJson("audio-master.manifest.json", audio.audioMasterManifest);
  await putJson("audio-master.quality-assessment.json", audio.qualityAssessment);
  await putJson("audio-master.quality-manifest.json", audio.qualityAssessment.manifest);
  await putJson("audio-master.promotion.json", {
    schemaVersion: "s9-007-audio-master-promotion.v1",
    firstDisposition: audio.result.disposition,
    retryDisposition: audio.retryResult.disposition,
    generationId: audio.result.generationId,
    artifactId: audio.result.artifactId,
    generationKey: audio.result.generationKey,
    objectKey: audio.result.objectKey,
    manifestSha256: audio.result.manifestSha256,
    audioSha256: audio.result.audioSha256,
    storage: audio.storageProof,
    repository: {
      acquireCalls: audio.repository.acquireCalls,
      prepareCalls: audio.repository.prepareCalls,
      finalizeCalls: audio.repository.finalizeCalls,
      reconcileTimingCalls: audio.repository.reconcileTimingCalls,
      invalidateCalls: audio.repository.invalidateCalls,
      qualityFailureCalls: audio.repository.qualityFailureCalls,
    },
    providerCalls: audio.provider.calls,
    scriptReaderCalls: audio.reader.calls,
  });
  await writeFile(resolve(evidence, "audio-master.wav"), audio.audioBytes);
  await putJson("narrative-timing.json", narrativeTiming);
  await putJson("narrative-timing.evidence.json", audio.narrativeTiming);
  await putJson("template-version.json", templateVersion);
  await putJson("render-plan.json", renderPlan);
  await putJson("render-plan.freeze.json", freeze);
  await putJson("render-plan.validation-report.json", validationReport);
  for (const segment of segments) {
    const suffix = String(segment.request.scene.position).padStart(2, "0");
    await putJson(`segment-${suffix}.request.json`, segment.request);
    await putJson(`segment-${suffix}.manifest.json`, segment.result.manifest);
    await writeFile(resolve(evidence, `segment-${suffix}.mp4`), segment.bytes);
  }
  await putJson("video-master.manifest.json", videoMaster.manifest);
  await writeFile(resolve(evidence, "video-master.mp4"), masterBytes);
  await putJson("audio-mix.manifest.json", audioMix.manifest);
  await writeFile(resolve(evidence, "audio-mix.wav"), audioMix.bytes);
  await putJson("subtitle-track.json", subtitleTrack);
  await writeFile(resolve(evidence, "subtitles.ass"), renderSubtitleTrackAssV1(subtitleTrack), "utf8");
  await putJson("subtitle-burn.manifest.json", subtitleBurn.manifest);
  await writeFile(resolve(evidence, "subtitle-burn.mp4"), subtitleBurn.bytes);
  await putJson("qc.policy.json", qualityPolicy);
  await putJson("qc.observations.json", qualityReport.observations);
  await putJson("qc.report.json", qualityReport);
  await writeFile(resolve(evidence, "artifact-manifest.json"), artifactManifest.bytes);
  await putJson("artifact-manifest.promotion.json", {
    schemaVersion: "s9-007-artifact-manifest-promotion.v1",
    firstOutcome: artifactManifest.outcome,
    retryOutcome: artifactRetry.outcome,
    objectKey: artifactManifest.objectKey,
    storedSha256: sha(artifactManifest.bytes),
    uncertainWriteThenExactHeadGet: { outcome: reconciled.outcome, storedObjectCount: uncertain.values.size },
    uncertainWriteThenAbsent: { code: absentCode, classification: "RECONCILIATION_REQUIRED" },
    stages: {
      videoMaster: { firstOutcome: videoMaster.outcome, retryOutcome: videoRetry.outcome, processCalls: concatCalls, mediaObjectKey: videoMaster.mediaObjectKey, manifestObjectKey: videoMaster.manifestObjectKey },
      audioMix: { firstOutcome: audioMix.outcome, retryOutcome: audioMixRetry.outcome, processCalls: mixerCalls, mediaObjectKey: audioMix.mediaObjectKey, manifestObjectKey: audioMix.manifestObjectKey },
      subtitleBurn: { firstOutcome: subtitleBurn.outcome, retryOutcome: subtitleRetry.outcome, processCalls: burnCalls, mediaObjectKey: subtitleBurn.mediaObjectKey, manifestObjectKey: subtitleBurn.manifestObjectKey },
    },
  });
  await putJson("bundle.json", {
    schemaVersion: "s9-007-retained-bundle.v1",
    bundleIdentity: artifactManifest.manifest.bundleIdentity,
    contentHash: artifactManifest.manifest.contentHash,
    artifactManifestObjectKey: artifactManifest.objectKey,
    authorities: {
      renderPlanId: renderPlan.renderPlanId,
      freezeIdentity: freeze.freezeIdentity,
      validationReportContentHash: validationReport.contentHash,
      scriptVersionId: script.id,
      narrativeTimingId: narrativeTiming.timingId,
      templateVersionId: templateVersion.templateVersionId,
      videoMasterIdentity: videoMaster.manifest.masterIdentity,
      audioMixIdentity: audioMix.manifest.mixIdentity,
      subtitleBurnIdentity: subtitleBurn.manifest.identity.identity,
      qualityReportContentHash: qualityReport.contentHash,
    },
    objectStorageKeys: {
      audioMaster: audio.artifact.objectKey,
      videoMaster: videoMaster.mediaObjectKey,
      videoMasterManifest: videoMaster.manifestObjectKey,
      audioMix: audioMix.mediaObjectKey,
      audioMixManifest: audioMix.manifestObjectKey,
      subtitleBurn: subtitleBurn.mediaObjectKey,
      subtitleBurnManifest: subtitleBurn.manifestObjectKey,
      artifactManifest: artifactManifest.objectKey,
    },
  });
  await putJson("security-scan.json", { schemaVersion: "s9-007-security-scan.v1", verdict: "PASS", scanner: "assertArtifactManifestSafeJsonV1", manifestContentHash: artifactManifest.manifest.contentHash });
  await putJson("video-runtime-proof.json", officialVideoFfmpegRuntimeProofV1);
  await putJson("video-runtime-report.json", officialVideoFfmpegRuntimeReportV1);
  for (const name of ["runtime-proof-ffmpeg-version.txt", "runtime-proof-ffprobe-version.txt", "runtime-proof-ffmpeg-encoders.txt", "runtime-proof-ffmpeg-filters.txt", "runtime-proof-ffmpeg-formats.txt", "runtime-proof-ffmpeg-protocols.txt"] as const) await writeFile(resolve(evidence, name), await readFile(resolve(repository, "docs/evidence/s9-001", name)));
  await writeFile(resolve(evidence, "README.md"), `# S9-007 coherent Artifact Manifest evidence\n\nThis corpus replays one new, isolated \`s9-007-*\` authority graph. A deterministic test VoiceProvider supplies WAV input to the real \`GenerateAudioMaster\` use case; its READY generation, artifact, Audio Master manifest, quality assessment, quality manifest, and NarrativeTiming are retained without hand-authored hashes. The same Audio Master and NarrativeTiming bind one validated RenderPlan and PASS freeze.\n\nThe pinned S9 runtime then executes the published contracts in order: three Segment renders, Video Master concatenation, narration-only Audio Mix, Subtitle Burn, real ffprobe quality inspection, and Artifact Manifest creation. The manifest retains the exact final bundle: the silent Video Master, separately durable Audio Mix, burned-subtitle video, PASS QC report, policies, runtime, and upstream authorities. No mux or additional render is invented because the published S9 contracts deliberately keep the durable Audio Mix and video artifacts separate. Existing S9-001 through S9-006 corpora are not reused as graph authorities and are not modified; only the universal pinned runtime attestation outputs are copied.\n\nPromotion evidence records CREATED followed by exact REUSED results, an uncertain write reconciled by exact HEAD/GET, and an uncertain absent write classified as reconciliation-required. The security scanner is executed on the exact manifest. \`SHA256SUMS\` covers every other file exactly; the package evidence test rejects missing, extra, unledgered, or divergent files and reconstructs the Artifact Manifest independently.\n\nReplay with Docker Desktop:\n\n\`\`\`powershell\n$env:MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT='1'\n.\\packages\\video-ffmpeg\\node_modules\\.bin\\tsx.cmd scripts/generate-s9-007-evidence.mts\n\`\`\`\n\nSet \`MEDIAPILOT_S9_007_EVIDENCE_DIRECTORY\` only to a child of \`.tmp-s9-007-evidence-runs\` to create a comparison corpus without replacing the official directory.\n`, "utf8");

  const readmePath = resolve(evidence, "README.md");
  const readme = await readFile(readmePath, "utf8");
  const promotionSentence = "Promotion evidence records CREATED followed by exact REUSED results, an uncertain write reconciled by exact HEAD/GET, and an uncertain absent write classified as reconciliation-required.";
  const promotionExplanation = `${promotionSentence} Artifact Manifest promotion creates one new immutable JSON object, so a partial two-object Artifact Manifest state is not applicable. The real media stages retain their existing media-plus-manifest promotion proofs; S9-007 does not recopy already durable media to manufacture a pseudo-transaction.`;
  if (!readme.includes(promotionSentence)) throw new Error("S9-007 README promotion explanation anchor is missing.");
  await writeFile(readmePath, readme.replace(promotionSentence, promotionExplanation), "utf8");

  const files = (await readdir(evidence)).filter((name) => name !== "SHA256SUMS").sort(compare);
  const sums = await Promise.all(files.map(async (name) => `${sha(new Uint8Array(await readFile(resolve(evidence, name))))}  ${name}`));
  await writeFile(resolve(evidence, "SHA256SUMS"), `${sums.join("\n")}\n`, "utf8");
  process.stdout.write(`S9-007 evidence: ${JSON.stringify({ files: files.length, bundleIdentity: artifactManifest.manifest.bundleIdentity, contentHash: artifactManifest.manifest.contentHash, artifactManifestObjectKey: artifactManifest.objectKey })}\n`);
} finally {
  await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
