import { authorizeProductionStartFixture } from "../../../../packages/db/tests/helpers/production-start-fixture.js";
import { seedEditorialDossier } from "../helpers/editorial-dossier.fixture.js";
import type { ScriptOutputV1 } from "@mediapilot/domain";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import {
  BootstrapPreS11Production,
  computeWorkflowContentHash,
  PRE_S11_STEP_QUEUE_NAME,
  PRE_S11_WORKFLOW_DEFINITION_ID,
  ProductionAdmission,
  ProductionAdmissionError,
  ProductionObjectStorageThumbnailRenderer,
  ProgressPreS11Workflow,
  ProvisionDirectImageRightsCatalogV1,
  ProvisionThumbnailAuthorityV1,
  QuarantineDirectImage,
  InspectDirectImageQuarantineBatch,
  ReadProductionReviewEvidenceV1,
  RetryWorkflowStep,
  SubmitProductionReview,
  SubmitScriptReview,
  ThumbnailExecutionAuthorityV1,
  VoiceProviderError,
  countGoogleSsmlBillableCharacters,
  inspectPcmS16leWav,
  prepareAudioDuckingReportV1,
  type AnalyzeAudioQualityResult,
  type AudioMixer,
  type AudioQualityProcessor,
  type FfprobeQualityInspector,
  type FinalMediaMuxer,
  type LLMGenerationRequest,
  type LLMGenerationResult,
  type LLMProvider,
  type LLMPricingPolicyV1,
  type ObjectStorageHeadResult,
  type ObjectStorageObject,
  type ProductionObjectStorage,
  type ProductionObjectStoragePutIfAbsentRequest,
  type SegmentRenderer,
  type StepHandlerInput,
  type SubtitleBurner,
  type VideoConcatenator,
  type VoiceProvider,
  type VoiceSynthesisRequest,
  type VoiceSynthesisResult,
} from "@mediapilot/application";
import type { StepJobV1 } from "@mediapilot/contracts";
import {
  renderSubtitleTrackAssV1,
  youtubeLongformPreS11WorkflowV2,
} from "@mediapilot/domain";
import {
  PILOT_FIXTURES,
  PostgresAssetCatalogRepository,
  PostgresAssetGcRepository,
  PostgresDirectImageQuarantineRepository,
  PostgresDurableDagProgressionRepository,
  PostgresProductionAdmissionAuthorityReader,
  PostgresProductionBootstrapRepository,
  PostgresProductionReviewAuthorityReader,
  PostgresProductionReviewDecisionRepository,
  PostgresQualityPolicyProvenanceMaterializer,
  PostgresQualityRunPolicyAuthorityRepository,
  PostgresScriptReviewDecisionRepository,
  PostgresStepWorkerRepository,
  PostgresStoryApprovedKickoffRepository,
  PostgresStoryRepository,
  PostgresThumbnailPresentationProfileRepository,
  PostgresWorkflowDeadLetterRepository,
  createDatabasePool,
  publishYoutubeLongformPreS11WorkflowV2,
  seedPilotProfile,
} from "@mediapilot/db";
import {
  inspectDirectImageStructureV1,
  officialVideoFfmpegRuntimeProofV1,
} from "@mediapilot/video-ffmpeg";
import { Queue, QueueEvents } from "bullmq";

import { runMigrations } from "../../../../packages/db/src/migrations/migration-runner.js";
import { publishScriptPromptV6 } from "../../../../packages/db/src/prompt/publish-script-prompt-v6.js";
import { seedCurrentAuthorityPair } from "../../../../packages/db/tests/helpers/story-authority-fixture.js";
import {
  BullMqPreS11StepWorker,
  ExecuteStepJobFactory,
  StepJobHandlerRegistry,
  createPreS11ProductionWorkerHandlers,
  parseRedisConnection,
} from "../../src/index.js";
import { productionScriptPromptVersionNumberV6 } from "../../src/handlers/production-script-prompt-authority.js";
import { waitForPostgresFixtureDisconnect } from "../postgres-fixture-cleanup.js";

const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
const integrationEnabled = process.env.MEDIAPILOT_DB_TESTS === "1"
  && process.env.MEDIAPILOT_DB_SEED === "1"
  && process.env.MEDIAPILOT_REDIS_TESTS === "1";
const integrationTest = integrationEnabled ? test : test.skip;

const exactSteps = Object.freeze([
  "editorial.ensure_story",
  "editorial.generate_script",
  "review.script",
  "media.generate_voice",
  "media.resolve_assets",
  "render.build_plan",
  "render.video",
  "quality.run",
  "media.thumbnail",
  "review.production",
]);
const useContext = Object.freeze({
  platform: "YOUTUBE",
  territory: "EU",
  transformations: Object.freeze(["CROP", "SCALE"]),
  attributionApplied: true,
});
const pricing: LLMPricingPolicyV1 = Object.freeze({
  version: 1,
  pricingVersion: "h02-local-v1",
  provider: "OpenAI",
  model: "GPT-5.6 Luna",
  currency: "USD",
  effectiveFrom: "2026-09-03T00:00:00.000Z",
  inputPriceMinorPerMillionTokens: 0,
  outputPriceMinorPerMillionTokens: 0,
  rounding: "CEIL_TOTAL_TO_MINOR",
});

const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");
const fixtureMp4 = (seed: number): Uint8Array => {
  const bytes = new Uint8Array(128);
  bytes.fill(seed);
  bytes.set(new TextEncoder().encode("ftyp"), 4);
  return bytes;
};
const measurements = (durationMs: number) => ({
  durationMs, sampleFrames: durationMs * 24, samplePeakDbfs: -12,
  truePeakDbtp: -2, integratedLoudnessLufs: -23, loudnessRangeLu: 1,
  silenceThresholdDbfs: -50, silenceWindowMs: 100,
  leadingSilenceMs: 0, trailingSilenceMs: 0, internalSilences: [],
  totalSilenceMs: 0, silenceRatio: 0, fullScaleSampleCount: 0,
  clippedSampleCount: 0, entirelySilent: false,
});
const processorProof = Object.freeze({
  implementationVersion: "h02-local-media-v1",
  commandPolicyVersion: "h02-local-media-policy-v1",
  measurementStandard: "ITU-R BS.1770-4 / EBU R128",
});
const pass = Object.freeze({
  integratedLoudnessLufs: -23, truePeakDbtp: -2,
  loudnessRangeLu: 1, thresholdLufs: -33, targetOffsetLu: 0,
});

class LocalStorage implements ProductionObjectStorage {
  public readonly objects = new Map<string, Readonly<{ object: ObjectStorageObject; bytes: Uint8Array }>>();
  public puts = 0;

  public async putIfAbsent(request: ProductionObjectStoragePutIfAbsentRequest) {
    const previous = this.objects.get(request.objectKey);
    if (previous) return { outcome: "ALREADY_EXISTS" as const, object: previous.object };
    const chunks: Buffer[] = [];
    for await (const chunk of request.body) chunks.push(Buffer.from(chunk));
    const bytes = Uint8Array.from(Buffer.concat(chunks));
    assert.equal(bytes.byteLength, request.sizeBytes);
    assert.equal(sha256(bytes), request.sha256);
    const object = Object.freeze({
      objectKey: request.objectKey,
      mimeType: request.mimeType,
      sizeBytes: request.sizeBytes,
      sha256: request.sha256,
      metadata: Object.freeze({ ...request.metadata }),
      etag: `h02-${this.puts + 1}`,
    });
    this.puts += 1;
    this.objects.set(request.objectKey, Object.freeze({ object, bytes }));
    return { outcome: "CREATED" as const, object };
  }

  public async head(objectKey: string): Promise<ObjectStorageHeadResult> {
    const stored = this.objects.get(objectKey);
    return stored ? { exists: true, object: stored.object } : { exists: false };
  }

  public async download(objectKey: string): Promise<Readable> {
    const stored = this.objects.get(objectKey);
    if (!stored) throw new Error(`Missing local object ${objectKey}`);
    return Readable.from([stored.bytes]);
  }

  public async verifyObject(expected: Parameters<ProductionObjectStorage["verifyObject"]>[0]): Promise<ObjectStorageObject> {
    const stored = this.objects.get(expected.objectKey);
    if (!stored || stored.object.sha256 !== expected.sha256 || stored.object.sizeBytes !== expected.sizeBytes) {
      throw new Error("Local object identity mismatch");
    }
    return stored.object;
  }

  public async delete(objectKey: string): Promise<void> {
    this.objects.delete(objectKey);
  }
}

function editorialFixtureOutput(): ScriptOutputV1 {
  return Object.freeze({
        titleCandidate: "Pourquoi le ciel parait bleu",
        hook: "Voici pourquoi notre ciel parait bleu quand le Soleil brille.",
        sections: Object.freeze(Array.from({ length: 80 }, (_, index) => Object.freeze({
          heading: `Partie ${index + 1}`,
          narration: `Les molecules diffusent davantage les courtes ondes lumineuses dans notre atmosphere, etape ${index + 1}.`,
          factIds: Object.freeze([PILOT_FIXTURES.storyFacts[0]!.id]),
          visualIntent: index === 0
            ? "Illustration scientifique"
            : `Diagramme scientifique ${index + 1}`,
        }))),
        conclusion: "La lumiere diffusee explique ainsi le bleu visible chaque journee.",
        metadata: Object.freeze({ wordCount: 1_060, estimatedDurationSeconds: 420 }),
        warnings: Object.freeze([]),
      });
}

class DeterministicLlm implements LLMProvider {
  public calls = 0;
  public async generate<TOutput>(request: LLMGenerationRequest<TOutput>): Promise<LLMGenerationResult<TOutput>> {
    this.calls += 1;
    assert.equal(request.trace.promptVersion.trim().length > 0, true);
    return Object.freeze({
      output: editorialFixtureOutput() as TOutput,
      usage: Object.freeze({ inputTokens: 500, outputTokens: 1_200 }),
      metadata: Object.freeze({ provider: "OpenAI", model: "GPT-5.6 Luna", providerRequestId: "h02-script-1" }),
    });
  }
}

function acceptanceWav(durationMs = 420_000): Uint8Array {
  const sampleRateHertz = 24_000;
  const dataBytes = Math.floor(sampleRateHertz * durationMs / 1_000) * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("RIFF"), 0);
  view.setUint32(4, bytes.byteLength - 8, true);
  bytes.set(new TextEncoder().encode("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRateHertz, true);
  view.setUint32(28, sampleRateHertz * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set(new TextEncoder().encode("data"), 36);
  view.setUint32(40, dataBytes, true);
  return bytes;
}

class DeterministicVoice implements VoiceProvider {
  public calls = 0;
  public constructor(private readonly unknown = false) {}
  public async synthesize(request: VoiceSynthesisRequest): Promise<VoiceSynthesisResult> {
    this.calls += 1;
    if (this.unknown) throw new VoiceProviderError({
      classification: "UNKNOWN_RESULT",
      code: "H02_TTS_RESULT_UNKNOWN",
      message: "The deterministic provider acknowledgement is unknown.",
      details: { reconciliationRequired: true },
    });
    const billing = countGoogleSsmlBillableCharacters(request.input.content);
    return {
      audio: { bytes: acceptanceWav(), encoding: "WAV_PCM_S16LE", sampleRateHertz: 24_000, durationMs: 420_000 },
      timepoints: [],
      usage: { inputCharacters: billing.inputCharacters, billableCharacters: billing.billableCharacters },
      metadata: { provider: "GOOGLE", providerRequestId: "h02-tts-1" },
    };
  }
}

class DeterministicAudioQuality implements AudioQualityProcessor {
  private readonly proof = Object.freeze({
    implementationVersion: "h02-audio-quality/1",
    commandPolicyVersion: "h02-audio-commands/1",
    measurementStandard: "ITU-R_BS_1770-4",
  });
  private result(bytes: Uint8Array): AnalyzeAudioQualityResult["measurements"] {
    const wav = inspectPcmS16leWav({ bytes, expectedSampleRateHertz: 24_000, expectedChannels: 1 });
    return Object.freeze({
      durationMs: wav.durationMs, sampleFrames: wav.sampleFrames,
      samplePeakDbfs: -6, truePeakDbtp: -2, integratedLoudnessLufs: -23,
      loudnessRangeLu: 7, silenceThresholdDbfs: -50, silenceWindowMs: 100,
      leadingSilenceMs: 0, trailingSilenceMs: 0, internalSilences: Object.freeze([]),
      totalSilenceMs: 0, silenceRatio: 0, fullScaleSampleCount: 0,
      clippedSampleCount: 0, entirelySilent: false,
    });
  }
  public async analyze(input: Parameters<AudioQualityProcessor["analyze"]>[0]): Promise<AnalyzeAudioQualityResult> {
    return { measurements: this.result(input.bytes), processorProof: this.proof };
  }
  public async normalize(input: Parameters<AudioQualityProcessor["normalize"]>[0]) {
    return {
      bytes: input.bytes, processorProof: this.proof, normalizationMode: "TWO_PASS" as const,
      firstPass: { integratedLoudnessLufs: -20, truePeakDbtp: -2, loudnessRangeLu: 7, thresholdLufs: -30, targetOffsetLu: 0 },
      secondPass: { integratedLoudnessLufs: -23, truePeakDbtp: -2, loudnessRangeLu: 7, thresholdLufs: -33, targetOffsetLu: 0 },
    };
  }
}

function videoMedia(segments: Parameters<VideoConcatenator["concatenate"]>[0]["segments"]) {
  const frameCount = segments.reduce((total, segment) => total + segment.result.manifest.media.frameCount, 0);
  const durationMs = segments.reduce((total, segment) => total + segment.request.scene.durationMs, 0);
  const boundaries = segments.slice(0, -1).map((_, index) => {
    const frame = segments.slice(0, index + 1).reduce(
      (total, segment) => total + segment.result.manifest.media.frameCount,
      0,
    );
    return {
      afterScenePosition: index + 1,
      expectedCumulativeFrame: frame,
      expectedTimestampTicks: frame * 3_000,
      observedFrameBefore: { index: frame - 1, timestampTicks: (frame - 1) * 3_000, durationTicks: 3_000 as const },
      observedFrameAfter: { index: frame, timestampTicks: frame * 3_000, durationTicks: 3_000 as const },
      deviationTicks: 0 as const,
      verdict: "PASS" as const,
    };
  });
  return {
    codecName: "h264" as const, profile: "High" as const, level: 40 as const,
    pixelFormat: "yuv420p" as const, width: 1920 as const, height: 1080 as const,
    frameRate: "30/1" as const, timeBase: "1/90000" as const,
    frameCount, durationMs, audioStreamCount: 0 as const, startTimeMs: 0 as const,
    timeline: {
      schemaVersion: "video-master-timeline-proof.v1" as const,
      timeBase: "1/90000" as const, packetCount: frameCount,
      firstDtsTicks: -6_000, lastDtsTicks: (frameCount - 3) * 3_000,
      packetDtsMonotonic: true as const, frameDurationTicks: 3_000 as const,
      frameCount,
      firstFrame: { index: 0, timestampTicks: 0, durationTicks: 3_000 as const },
      lastFrame: { index: frameCount - 1, timestampTicks: (frameCount - 1) * 3_000, durationTicks: 3_000 as const },
      presentationContinuous: true as const,
      boundaries,
    },
  };
}

function deterministicMediaRuntime(calls: Record<string, number>) {
  const segmentRenderer: SegmentRenderer = {
    async render(input) {
      calls["segment"] = (calls["segment"] ?? 0) + 1;
      return {
        bytes: new TextEncoder().encode(input.request.renderIdentity),
        media: {
          codecName: "h264", profile: "High", level: 40, pixelFormat: "yuv420p",
          width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000",
          frameCount: input.request.scene.frameCount,
          durationMs: input.request.scene.durationMs,
          audioStreamCount: 0,
        },
      };
    },
  };
  const videoConcatenator: VideoConcatenator = {
    async concatenate(input) {
      calls["concatenate"] = (calls["concatenate"] ?? 0) + 1;
      const bytes = fixtureMp4(4);
      const directory = await mkdtemp(join(tmpdir(), "mpf-scheduler-video-master-"));
      const filePath = join(directory, "video-master.mp4");
      await writeFile(filePath, bytes);
      let cleaned = false;
      return {
        file: Object.freeze({
          filePath,
          sizeBytes: bytes.byteLength,
          sha256: sha256(bytes),
          async cleanup() {
            if (cleaned) return;
            cleaned = true;
            await rm(directory, { recursive: true, force: true });
          },
        }),
        media: videoMedia(input.segments),
      };
    },
  };
  const audioMixer: AudioMixer = {
    async mix(input) {
      calls["mix"] = (calls["mix"] ?? 0) + 1;
      const durationMs = input.identity.targetDurationMs;
      return {
        bytes: Uint8Array.from([1, 2, 3, 4]),
        quality: {
          inputMeasurements: measurements(durationMs),
          outputMeasurements: measurements(durationMs),
          processorProof,
          normalizationMode: "TWO_PASS",
          firstPass: pass,
          secondPass: pass,
        },
        ducking: prepareAudioDuckingReportV1({
          mode: "NOT_APPLICABLE", beforeNarration: null, narrationRise: null,
          duringNarration: null, narrationEndMs: null, afterNarration: null,
          observedAttackMs: null, observedReleaseMs: null,
        }, durationMs),
      };
    },
  };
  const subtitleBurner: SubtitleBurner = {
    async burn(input) {
      calls["subtitle"] = (calls["subtitle"] ?? 0) + 1;
      return {
        bytes: fixtureMp4(5),
        ass: renderSubtitleTrackAssV1(input.track),
        media: {
          codecName: "h264", profile: "High", pixelFormat: "yuv420p",
          width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000",
          durationMs: input.identity.videoMasterDurationMs,
          audioStreamCount: 0,
        },
        font: {
          family: "DejaVu Sans", style: "Book",
          filePath: "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
          fileSha256: "ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280",
          fallbackUsed: false,
        },
      };
    },
  };
  const finalMediaMuxer: FinalMediaMuxer = {
    async mux(input) {
      calls["mux"] = (calls["mux"] ?? 0) + 1;
      return {
        bytes: fixtureMp4(6),
        media: {
          container: "mp4", durationMs: input.targetDurationMs,
          videoStreamCount: 1, audioStreamCount: 1, subtitleStreamCount: 0,
          video: { codecName: "h264", profile: "High", pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000" },
          audio: { codecName: "aac", profile: "LC", sampleRateHertz: 48_000, channels: 2, channelLayout: "stereo" },
        },
      };
    },
  };
  return Object.freeze({
    segmentRenderer, videoConcatenator, audioMixer, subtitleBurner,
    finalMediaMuxer, runtimeProof: officialVideoFfmpegRuntimeProofV1,
  });
}

function deterministicQualityInspector(calls: Record<string, number>): FfprobeQualityInspector {
  return {
    async inspect(input) {
      calls["quality"] = (calls["quality"] ?? 0) + 1;
      return {
        schemaVersion: "ffprobe-media-observations.v1",
        container: "mp4",
        durationMs: 420_000,
        videoStreamCount: 1,
        audioStreamCount: 1,
        subtitleStreamCount: 0,
        video: {
          codec: "h264", profile: "High", pixelFormat: "yuv420p",
          width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000",
        },
      };
    },
  };
}

interface DurableEventRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly aggregate_id: string;
  readonly correlation_id: string;
  readonly causation_id: string | null;
  readonly created_at: Date;
  readonly payload: {
    readonly storyId: string;
    readonly status: "APPROVED";
    readonly version: number;
    readonly approvedBy: string;
  };
}

async function prepareComposedFixture(input: Readonly<{ unknownVoice?: boolean }> = {}) {
  assert.ok(databaseUrl && redisUrl, "H-02 integration requires disposable PostgreSQL and Redis URLs");
  const source = new URL(databaseUrl);
  assert.ok(source.pathname.toLowerCase().includes("test"));
  assert.notEqual(process.env.NODE_ENV, "production");
  const adminUrl = new URL(source);
  adminUrl.pathname = "/postgres";
  const databaseName = `h02_${process.pid}_${randomUUID().replaceAll("-", "")}_test`;
  const fixtureUrl = new URL(source);
  fixtureUrl.pathname = `/${databaseName}`;
  const admin = createDatabasePool({ connectionString: adminUrl.toString(), maxConnections: 1 });
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  let pool: ReturnType<typeof createDatabasePool> | undefined;
  let worker: BullMqPreS11StepWorker | undefined;
  let queue: Queue<StepJobV1> | undefined;
  let events: QueueEvents | undefined;
  try {
    await runMigrations({ connectionString: fixtureUrl.toString(), direction: "up" });
    await seedPilotProfile({ connectionString: fixtureUrl.toString() });
    pool = createDatabasePool({ connectionString: fixtureUrl.toString(), maxConnections: 10 });
    const workspaceId = PILOT_FIXTURES.workspace.id;
    const channelProfileId = PILOT_FIXTURES.channelProfile.id;
    const actorId = PILOT_FIXTURES.owner.id;
    const strategyVersionId = randomUUID();
    const templateVersionId = randomUUID();
    const correlationId = randomUUID();
    await pool.query("UPDATE channel_profiles SET language = 'fr-FR' WHERE id = $1", [channelProfileId]);
    await seedCurrentAuthorityPair(pool, {
      workspaceId, channelProfileId, actorId, strategyVersionId, templateVersionId,
      versionNumber: 1, editorialLanguage: "fr-FR",
    });
    await publishScriptPromptV6(pool, {
      workspaceId,
      publishedBy: actorId,
      publishedAt: new Date("2026-09-03T08:00:00.000Z"),
    });
    await publishYoutubeLongformPreS11WorkflowV2(pool);
    await new PostgresStoryRepository(pool).approve({
      workspaceId,
      storyId: PILOT_FIXTURES.story.id,
      approvedBy: actorId,
      expectedVersion: PILOT_FIXTURES.story.version,
      correlationId,
    });

    const storage = new LocalStorage();
    const ingestionId = randomUUID();
    const parentProvisioningId = randomUUID();
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    const quarantine = new PostgresDirectImageQuarantineRepository(pool);
    await new QuarantineDirectImage(
      quarantine,
      storage,
      () => new Date("2026-09-03T08:05:00.000Z"),
    ).execute({
      workspaceId, ingestionId, acquisitionKind: "USER_UPLOAD",
      actor: { type: "USER", id: actorId }, correlationId, bytes: png,
    });
    await new InspectDirectImageQuarantineBatch(
      quarantine,
      storage,
      {
        async checkReadiness() {},
        async inspect(bytes) {
          const structure = inspectDirectImageStructureV1(bytes);
          return {
            detectedMimeType: structure.mime,
            parserStatus: structure.parserStatus,
            dimensions: structure.dimensions,
            flags: {
              activeContentDetected: structure.active,
              archiveDetected: structure.archive,
              encryptedContentDetected: structure.encrypted,
              polyglotDetected: structure.polyglot,
              trailingDataDetected: structure.trailing,
            },
            malware: { status: "CLEAN" as const, engineVersion: "h02-local", signaturesVersion: "h02-local" },
            reasons: structure.reasons,
            inspectorVersion: "h02-direct-image-inspector-v1",
          };
        },
      },
      () => new Date("2026-09-03T08:06:00.000Z"),
    ).execute();
    const gc = new PostgresAssetGcRepository(pool);
    const catalog = new PostgresAssetCatalogRepository(pool);
    const parent = await new ProvisionDirectImageRightsCatalogV1(
      storage,
      gc,
      catalog,
      useContext,
      () => new Date("2026-09-03T08:10:00.000Z"),
    ).execute({
      workspaceId, channelProfileId, ingestionId, provisioningId: parentProvisioningId,
      actorId, correlationId, title: "Illustration abstraite originale",
      tags: ["illustration", "abstraite", "originale"],
      entities: [PILOT_FIXTURES.storyFacts[0]!.id],
      author: "H-02 fixture rights owner",
      rightsDeclaration: {
        basis: "UPLOADER_IS_RIGHTSHOLDER", rightsHolder: "H-02 fixture rights owner",
        authorizationReference: null, accepted: true, perpetual: true,
        validUntil: null, restrictions: [],
      },
      useContext,
    });
    await new ProvisionThumbnailAuthorityV1(
      storage,
      gc,
      catalog,
      new PostgresThumbnailPresentationProfileRepository(pool),
      useContext,
      () => new Date("2026-09-03T08:15:00.000Z"),
    ).execute({
      schemaVersion: "thumbnail-provisioning-request.v1",
      workspaceId, channelProfileId, assetVersionId: parent.assetVersionId,
      provisioningId: randomUUID(), actorId, correlationId,
      parentDirectImageProvision: { ingestionId, provisioningId: parentProvisioningId },
      presentation: { profileId: "h02-profile", profileVersion: "1", foreground: "#ffffff", background: "#102030" },
      authorization: {
        usePurpose: "THUMBNAIL_COMPOSITION", accepted: true,
        justification: "The rights owner authorizes this exact local H-02 thumbnail source.",
      },
    });

    const event = await pool.query<DurableEventRow>(`
      SELECT id, workspace_id, aggregate_id, correlation_id, causation_id,
             created_at, payload
      FROM outbox_events WHERE event_type = 'StoryApproved.v1'
      ORDER BY created_at DESC LIMIT 1
    `);
    const row = event.rows[0];
    assert.ok(row);
    const receipt = await new PostgresStoryApprovedKickoffRepository(pool).receive({
      schemaVersion: 1, eventId: row.id, eventType: "StoryApproved.v1",
      workspaceId: row.workspace_id, aggregateType: "STORY", aggregateId: row.aggregate_id,
      correlationId: row.correlation_id, causationId: row.causation_id,
      createdAt: row.created_at.toISOString(), payload: row.payload,
    });
    const admission = new ProductionAdmission(
      new PostgresProductionAdmissionAuthorityReader(pool),
      catalog,
      storage,
      { async inspect() { return { ready: true, dependencies: [
        { name: "postgresql-authorities", ready: true },
        { name: "object-storage", ready: true },
      ] }; } },
      {
        rightsUseContext: useContext,
        maximumCatalogVersions: 20,
        requiredReadinessDependencies: ["postgresql-authorities", "object-storage"],
        workflow: {
          definitionId: PRE_S11_WORKFLOW_DEFINITION_ID,
          key: youtubeLongformPreS11WorkflowV2.key,
          version: youtubeLongformPreS11WorkflowV2.versionNumber,
          contentHash: computeWorkflowContentHash(youtubeLongformPreS11WorkflowV2.graph),
          graph: youtubeLongformPreS11WorkflowV2.graph,
        },
        scriptPrompt: { key: "script.youtube-long.fr", version: productionScriptPromptVersionNumberV6 },
      },
      () => new Date("2026-09-03T08:20:00.000Z"),
    );
    await seedEditorialDossier({ pool, workspaceId, storyId: PILOT_FIXTURES.story.id, actorId, correlationId,
      promptVersionNumber: productionScriptPromptVersionNumberV6, script: editorialFixtureOutput() });
    assert.equal((await pool.query("SELECT count(*)::int n FROM production_runs")).rows[0].n, 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM job_attempts")).rows[0].n, 0);
    await authorizeProductionStartFixture(pool, receipt.id);
    const runtime = await new BootstrapPreS11Production(
      new PostgresProductionBootstrapRepository(pool),
      admission,
    ).execute({ kickoffReceiptId: receipt.id });

    const llm = new DeterministicLlm();
    const voice = new DeterministicVoice(input.unknownVoice ?? false);
    const mediaCalls: Record<string, number> = {};
    const registrations = createPreS11ProductionWorkerHandlers({
      editorial: {
        pool, llmProvider: llm, pricingPolicy: pricing,
        scriptPromptVersionNumber: productionScriptPromptVersionNumberV6,
        limits: { targetDurationMinutes: 7, maxOutputTokens: 4_096, timeoutMs: 60_000 },
      },
      voiceAssets: {
        pool, voiceProvider: voice, objectStorage: storage,
        audioQualityProcessor: new DeterministicAudioQuality(),
        quotaResolver: { async resolve() { return { quotaScopeKey: "h02-local", quotaPeriod: "2026-09", scopeAuthority: "DEDICATED" }; } },
        providerIdentity: { providerName: "GOOGLE", family: "NEURAL2", sku: "FEBD-04B6-769B" },
        voiceLimits: { maxInputCharacters: 100_000, maxAudioBytes: 25_000_000, timeoutMs: 60_000, leaseDurationMs: 90_000 },
        assetPolicy: { maximumCatalogVersions: 20, rightsUseContext: useContext },
        now: () => new Date("2026-09-03T08:30:00.000Z"),
      },
      render: { pool, storage, mediaRuntime: deterministicMediaRuntime(mediaCalls) },
      qcThumbnailReview: {
        pool, storage,
        qualityPolicyMaterializer: new PostgresQualityPolicyProvenanceMaterializer(pool),
        qualityPolicyAuthorities: new PostgresQualityRunPolicyAuthorityRepository(pool),
        qualityInspector: deterministicQualityInspector(mediaCalls),
        thumbnailClock: () => new Date("2026-09-03T08:40:00.000Z"),
      },
    });
    assert.equal(registrations.length, 10);
    assert.deepEqual(registrations.map((item) => item.stepKey), exactSteps);

    const connection = parseRedisConnection(redisUrl);
    queue = new Queue<StepJobV1>(PRE_S11_STEP_QUEUE_NAME, { connection });
    events = new QueueEvents(PRE_S11_STEP_QUEUE_NAME, { connection });
    await Promise.all([queue.waitUntilReady(), events.waitUntilReady()]);
    await queue.obliterate({ force: true });
    worker = new BullMqPreS11StepWorker(
      new StepJobHandlerRegistry(registrations),
      new ExecuteStepJobFactory(new PostgresStepWorkerRepository(pool), {
        leaseDurationMs: 30_000, heartbeatIntervalMs: 10_000,
      }),
      { connection, concurrency: 1, workerId: `h02-${randomUUID()}` },
    );
    await worker.start();

    return {
      admin, databaseName, pool, storage, gc, runtime, registrations, llm, voice,
      mediaCalls, queue, events, worker, workspaceId, channelProfileId, actorId,
      correlationId,
      async cleanup() {
        await worker?.close();
        await queue?.obliterate({ force: true });
        await events?.close();
        await queue?.close();
        await pool?.end();
        try {
          await waitForPostgresFixtureDisconnect(admin, databaseName);
          await admin.query(`DROP DATABASE "${databaseName}"`);
        } finally {
          await admin.end();
        }
      },
    };
  } catch (error) {
    await worker?.close().catch(() => undefined);
    await queue?.obliterate({ force: true }).catch(() => undefined);
    await events?.close().catch(() => undefined);
    await queue?.close().catch(() => undefined);
    await pool?.end().catch(() => undefined);
    await admin.query(`DROP DATABASE "${databaseName}"`).catch(() => undefined);
    await admin.end().catch(() => undefined);
    throw error;
  }
}

type ComposedFixture = Awaited<ReturnType<typeof prepareComposedFixture>>;

async function deliver(
  fixture: ComposedFixture,
  job: Omit<StepJobV1, never>,
) {
  const queued = await fixture.queue.add(job.jobType, job, {
    jobId: job.jobId,
    attempts: 1,
    removeOnComplete: false,
    removeOnFail: false,
  });
  return await queued.waitUntilFinished(fixture.events, 30_000);
}

async function loadQueuedJob(fixture: ComposedFixture, stepKey: string): Promise<StepJobV1> {
  const result = await fixture.pool.query<{ job_payload: StepJobV1 }>(`
    SELECT attempt.job_payload
    FROM job_attempts AS attempt
    JOIN step_runs AS step ON step.id = attempt.step_run_id
    WHERE step.workflow_run_id = $1 AND step.step_key = $2
      AND attempt.status = 'QUEUED'
    ORDER BY attempt.attempt_number DESC LIMIT 1
  `, [fixture.runtime.workflowRunId, stepKey]);
  const job = result.rows[0]?.job_payload;
  if (!job) throw new Error(`No queued H-02 job exists for ${stepKey}`);
  return job;
}

async function progress(fixture: ComposedFixture) {
  return await new ProgressPreS11Workflow(
    new PostgresDurableDagProgressionRepository(fixture.pool),
  ).execute({ workflowRunId: fixture.runtime.workflowRunId });
}

async function approveScriptAndReachFanOut(fixture: ComposedFixture) {
  const executionOrder: string[] = [];
  let result = await deliver(fixture, fixture.runtime.initialJob);
  assert.equal(result.outcome, "SUCCEEDED", JSON.stringify(result));
  executionOrder.push("editorial.ensure_story");

  let state = await progress(fixture);
  assert.deepEqual(state.newlyQueuedJobs.map((job) => job.stepKey), ["editorial.generate_script"]);
  result = await deliver(fixture, state.newlyQueuedJobs[0]!);
  if (result.outcome !== "SUCCEEDED") {
    const diagnostic = await fixture.pool.query<{ error_details: unknown }>(
      "SELECT error_details FROM step_runs WHERE workflow_run_id = $1 AND step_key = 'editorial.generate_script'",
      [fixture.runtime.workflowRunId],
    );
    assert.fail(`${JSON.stringify(result)} ${JSON.stringify(diagnostic.rows[0]?.error_details)}`);
  }
  executionOrder.push("editorial.generate_script");

  state = await progress(fixture);
  assert.deepEqual(state.newlyQueuedJobs.map((job) => job.stepKey), ["review.script"]);
  result = await deliver(fixture, state.newlyQueuedJobs[0]!);
  assert.equal(result.outcome, "BLOCKED");
  assert.equal(result.errorCode, "SCRIPT_REVIEW_PENDING");

  const script = await fixture.pool.query<{ id: string }>(
    "SELECT id FROM script_versions WHERE story_id = $1",
    [PILOT_FIXTURES.story.id],
  );
  assert.equal(script.rowCount, 1);
  await new SubmitScriptReview(
    new PostgresScriptReviewDecisionRepository(fixture.pool),
  ).execute({
    workspaceId: fixture.workspaceId,
    scriptVersionId: script.rows[0]!.id,
    reviewerId: fixture.actorId,
    decision: "APPROVE",
    reason: "The human reviewer approves the exact deterministic H-02 script.",
    correlationId: fixture.correlationId,
    createId: () => randomUUID(),
  });
  const reviewStep = await fixture.pool.query<{ id: string; version: number }>(
    "SELECT id, version FROM step_runs WHERE workflow_run_id = $1 AND step_key = 'review.script'",
    [fixture.runtime.workflowRunId],
  );
  await new RetryWorkflowStep(
    new PostgresWorkflowDeadLetterRepository(fixture.pool),
  ).execute({
    workspaceId: fixture.workspaceId,
    workflowRunId: fixture.runtime.workflowRunId,
    stepRunId: reviewStep.rows[0]!.id,
    expectedVersion: reviewStep.rows[0]!.version,
    requestedBy: fixture.actorId,
    correlationId: fixture.correlationId,
    reason: "Replay review.script after exact durable human approval.",
  });
  result = await deliver(fixture, await loadQueuedJob(fixture, "review.script"));
  assert.equal(result.outcome, "SUCCEEDED");
  executionOrder.push("review.script");

  state = await progress(fixture);
  assert.deepEqual(
    state.newlyQueuedJobs.map((job) => job.stepKey),
    ["media.generate_voice", "media.resolve_assets"],
  );
  return { executionOrder, fanOut: state.newlyQueuedJobs };
}

async function reachProductionReview(fixture: ComposedFixture) {
  const { executionOrder, fanOut } = await approveScriptAndReachFanOut(fixture);
  const voiceJob = fanOut.find((job) => job.stepKey === "media.generate_voice")!;
  const assetsJob = fanOut.find((job) => job.stepKey === "media.resolve_assets")!;
  let result = await deliver(fixture, voiceJob);
  assert.equal(result.outcome, "SUCCEEDED", JSON.stringify(result));
  executionOrder.push("media.generate_voice");
  let state = await progress(fixture);
  assert.deepEqual(state.newlyQueuedJobs, []);
  assert.deepEqual(
    state.steps.find((step) => step.stepKey === "render.build_plan")?.missingDependencies,
    ["media.resolve_assets"],
  );

  result = await deliver(fixture, assetsJob);
  assert.equal(result.outcome, "SUCCEEDED");
  executionOrder.push("media.resolve_assets");
  state = await progress(fixture);
  assert.deepEqual(
    state.newlyQueuedJobs.map((job) => job.stepKey),
    ["render.build_plan", "media.thumbnail"],
  );
  const buildJob = state.newlyQueuedJobs.find((job) => job.stepKey === "render.build_plan")!;
  const thumbnailJob = state.newlyQueuedJobs.find((job) => job.stepKey === "media.thumbnail")!;

  result = await deliver(fixture, buildJob);
  if (result.outcome !== "SUCCEEDED") {
    const diagnostic = await fixture.pool.query<{ error_details: unknown }>(
      "SELECT error_details FROM step_runs WHERE workflow_run_id = $1 AND step_key = 'render.build_plan'",
      [fixture.runtime.workflowRunId],
    );
    assert.fail(`${JSON.stringify(result)} ${JSON.stringify(diagnostic.rows[0]?.error_details)}`);
  }
  executionOrder.push("render.build_plan");
  state = await progress(fixture);
  assert.deepEqual(state.newlyQueuedJobs.map((job) => job.stepKey), ["render.video"]);

  result = await deliver(fixture, state.newlyQueuedJobs[0]!);
  if (result.outcome !== "SUCCEEDED") {
    const diagnostic = await fixture.pool.query<{ error_details: unknown }>(
      "SELECT error_details FROM step_runs WHERE workflow_run_id = $1 AND step_key = 'render.video'",
      [fixture.runtime.workflowRunId],
    );
    assert.fail(`${JSON.stringify(result)} ${JSON.stringify(diagnostic.rows[0]?.error_details)}`);
  }
  executionOrder.push("render.video");
  state = await progress(fixture);
  assert.deepEqual(state.newlyQueuedJobs.map((job) => job.stepKey), ["quality.run"]);

  result = await deliver(fixture, state.newlyQueuedJobs[0]!);
  assert.equal(result.outcome, "SUCCEEDED");
  executionOrder.push("quality.run");
  state = await progress(fixture);
  assert.equal(state.workflowStatus, "RUNNING");

  result = await deliver(fixture, thumbnailJob);
  assert.equal(result.outcome, "SUCCEEDED");
  executionOrder.push("media.thumbnail");
  state = await progress(fixture);
  assert.equal(state.workflowStatus, "WAITING_REVIEW");
  assert.equal(state.productionStatus, "READY_FOR_REVIEW");
  assert.deepEqual(state.newlyQueuedJobs, []);
  assert.equal(
    state.steps.find((step) => step.stepKey === "review.production")?.status,
    "BLOCKED",
  );
  return executionOrder;
}

for (const decision of ["APPROVE", "REJECT"] as const) {
  integrationTest(
    `H-02 real ten-handler composition reaches human ${decision} with local providers and no S11`,
    { timeout: 180_000 },
    async () => {
      const fixture = await prepareComposedFixture();
      try {
        const executionOrder = await reachProductionReview(fixture);
        const authorities = new PostgresProductionReviewAuthorityReader(fixture.pool);
        const decisions = new PostgresProductionReviewDecisionRepository(fixture.pool);
        const physical = new ReadProductionReviewEvidenceV1(
          authorities,
          decisions,
          new ThumbnailExecutionAuthorityV1(fixture.storage, fixture.gc),
          new ProductionObjectStorageThumbnailRenderer(fixture.storage),
        );
        const submitted = await new SubmitProductionReview(
          authorities,
          decisions,
          physical,
        ).execute({
          workspaceId: fixture.workspaceId,
          productionRunId: fixture.runtime.productionRunId,
          reviewerId: fixture.actorId,
          decision,
          reason: `The human reviewer records the bounded H-02 ${decision} decision.`,
          correlationId: fixture.correlationId,
          ...(decision === "APPROVE" ? {
            selectedVariantId: "thumbnail-b" as const,
            selectionExplanation: "The editor selects deterministic candidate B.",
          } : {}),
          createId: () => randomUUID(),
        });
        const result = await deliver(fixture, submitted.job);
        assert.equal(result.outcome, "SUCCEEDED");
        assert.equal(result.outputRef["decision"], decision);
        executionOrder.push("review.production");
        const terminal = await progress(fixture);
        assert.equal(terminal.workflowStatus, "SUCCEEDED");
        assert.equal(
          terminal.productionStatus,
          decision === "APPROVE" ? "COMPLETED" : "REJECTED",
        );
        assert.deepEqual(executionOrder, exactSteps);
        assert.equal(fixture.llm.calls, 0);
        assert.equal(fixture.voice.calls, 1);
        assert.equal(fixture.mediaCalls["concatenate"], 1);
        assert.equal(fixture.mediaCalls["mix"], 1);
        assert.equal(fixture.mediaCalls["subtitle"], 1);
        assert.equal(fixture.mediaCalls["mux"], 1);
        assert.equal(fixture.mediaCalls["quality"], 1);

        const durable = await fixture.pool.query<{ step_key: string; status: string }>(`
          SELECT step_key, status FROM step_runs WHERE workflow_run_id = $1
          ORDER BY array_position($2::text[], step_key)
        `, [fixture.runtime.workflowRunId, exactSteps]);
        assert.deepEqual(durable.rows.map((row) => row.step_key), exactSteps);
        assert.ok(durable.rows.every((row) => row.status === "SUCCEEDED"));
        assert.ok(durable.rows.every((row) => !["platform.publish", "analytics.bootstrap"].includes(row.step_key)));
        const forbidden = await fixture.pool.query<{ count: string }>(`
          SELECT count(*)::text AS count FROM job_attempts
          WHERE job_payload ->> 'stepKey' IN ('platform.publish', 'analytics.bootstrap')
        `);
        assert.equal(forbidden.rows[0]?.count, "0");
      } finally {
        await fixture.cleanup();
      }
    },
  );
}

integrationTest(
  "H-02 UNKNOWN TTS is durable and reconciliation blocks blind provider replay",
  { timeout: 120_000 },
  async () => {
    const fixture = await prepareComposedFixture({ unknownVoice: true });
    try {
      const { fanOut } = await approveScriptAndReachFanOut(fixture);
      const voiceJob = fanOut.find((job) => job.stepKey === "media.generate_voice")!;
      const claimed = await new PostgresStepWorkerRepository(fixture.pool).claim({
        workspaceId: voiceJob.workspaceId,
        workflowRunId: voiceJob.workflowRunId,
        stepRunId: voiceJob.stepRunId,
        stepKey: voiceJob.stepKey,
        jobId: voiceJob.jobId,
        queueName: PRE_S11_STEP_QUEUE_NAME,
        attemptNumber: voiceJob.attemptNumber,
        workerId: "h02-unknown-tts",
        leaseDurationMs: 60_000,
      });
      assert.equal(claimed.outcome, "CLAIMED");
      if (claimed.outcome !== "CLAIMED") throw new Error("TTS StepRun was not claimable");
      const handler = fixture.registrations.find((item) => item.stepKey === "media.generate_voice")!.handler;
      const handlerInput: StepHandlerInput = {
        stepRun: claimed.stepRun,
        signal: new AbortController().signal,
      };
      await assert.rejects(handler.execute(handlerInput), { code: "AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT" });
      assert.equal(fixture.voice.calls, 1);
      await assert.rejects(handler.execute(handlerInput), (error: unknown) =>
        error instanceof Error
          && "code" in error
          && error.code === "VOICE_PROVIDER_RECONCILIATION_REQUIRED",
      );
      assert.equal(fixture.voice.calls, 1);
      const runs = await fixture.pool.query<{ status: string; error_classification: string }>(`
        SELECT status, error_classification FROM provider_runs WHERE provider_type = 'TTS'
      `);
      assert.deepEqual(runs.rows, [{ status: "UNKNOWN", error_classification: "UNKNOWN_RESULT" }]);
    } finally {
      await fixture.cleanup();
    }
  },
);

test("H-02 rejects a 100% TEMPLATE_ONLY admission before bootstrap or paid-provider effects", async () => {
  let bootstrapCalls = 0;
  let openAiCalls = 0;
  let googleTtsCalls = 0;
  const admission = new ProductionAdmission(
    { async load() { return {
      kickoffReceiptId: "h02-receipt", workspaceId: "h02-workspace", channelProfileId: "h02-channel",
      strategyVersionId: "h02-strategy", templateVersionId: "h02-template", channelStatus: "ACTIVE",
      currentStrategyVersionId: "h02-strategy", currentTemplateVersionId: "h02-template",
      strategyStatus: "PUBLISHED", templateStatus: "PUBLISHED",
      exactPublishedWorkflowCount: 1, exactPublishedScriptPromptCount: 1,
      presentationProfiles: [{ workspaceId: "h02-workspace", channelProfileId: "h02-channel", status: "PUBLISHED", rightsUseContext: useContext }],
    }; } },
    {
      async listKnownVersions() { return []; },
      async findExactProvisionedVersion() { return null; },
    },
    {
      async head() { throw new Error("storage must not be read"); },
      async download() { throw new Error("storage must not be read"); },
    },
    { async inspect() { return { ready: true, dependencies: [{ name: "local-authorities", ready: true }] }; } },
    {
      rightsUseContext: useContext,
      maximumCatalogVersions: 20,
      requiredReadinessDependencies: ["local-authorities"],
      workflow: {
        definitionId: PRE_S11_WORKFLOW_DEFINITION_ID,
        key: youtubeLongformPreS11WorkflowV2.key,
        version: youtubeLongformPreS11WorkflowV2.versionNumber,
        contentHash: computeWorkflowContentHash(youtubeLongformPreS11WorkflowV2.graph),
        graph: youtubeLongformPreS11WorkflowV2.graph,
      },
      scriptPrompt: { key: "script.youtube-long.fr", version: 6 },
    },
    () => new Date("2026-09-03T09:00:00.000Z"),
  );
  const bootstrap = new BootstrapPreS11Production(
    {
      async bootstrap() {
        bootstrapCalls += 1;
        openAiCalls += 1;
        googleTtsCalls += 1;
        throw new Error("must not run");
      },
      async listPendingReceiptIds() { return []; },
    },
    admission,
  );
  await assert.rejects(
    bootstrap.execute({ kickoffReceiptId: "h02-receipt" }),
    (error: unknown) => error instanceof ProductionAdmissionError
      && error.details.reasons.some((reason) => reason.code === "ADMISSION_TEMPLATE_ONLY_NOT_ALLOWED"),
  );
  assert.deepEqual(
    { bootstrapCalls, openAiCalls, googleTtsCalls },
    { bootstrapCalls: 0, openAiCalls: 0, googleTtsCalls: 0 },
  );
});
