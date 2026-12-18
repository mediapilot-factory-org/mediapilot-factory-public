import { seedEditorialDossier } from "../helpers/editorial-dossier.fixture.js";
import type { ScriptOutputV1 } from "@mediapilot/domain";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";

import {
  BuildStoryPromptContext,
  ConservativeUtf8TokenEstimator,
  PRE_S11_STEP_QUEUE_NAME,
  PRE_S11_WORKFLOW_DEFINITION_ID,
  QualityRunStepHandler,
  SubmitScriptReview,
  StepExecutionError,
  countGoogleSsmlBillableCharacters,
  createPromptVersionId,
  inspectPcmS16leWav,
  type AnalyzeAudioQualityResult,
  type AudioQualityProcessor,
  type LLMGenerationRequest,
  type LLMGenerationResult,
  type LLMProvider,
  type LLMPricingPolicyV1,
  type ObjectStorageHeadResult,
  type ObjectStorageObject,
  type ProductionObjectStorage,
  type ProductionObjectStoragePutIfAbsentRequest,
  type QualityRunAuthority,
  type StepHandlerInput,
  type VoiceProvider,
  type VoiceSynthesisRequest,
  type VoiceSynthesisResult,
} from "@mediapilot/application";
import { createStepJobV1 } from "@mediapilot/contracts";
import {
  createAsset,
  createAssetUsageLedgerEntryV1,
  evaluateAssetRightsV1,
  publishRightsPolicyV1,
  rightsHumanReviewCategories,
  validateRightsSourceProfileV1,
} from "@mediapilot/domain";
import {
  PostgresAssetCatalogRepository,
  PostgresAssetUsageLedgerRepository,
  PostgresProviderRunRepository,
  PostgresApiActorRepository,
  PostgresPreThumbnailQualityEvidenceRepository,
  PostgresQualityPolicyProvenanceMaterializer,
  PostgresQualityRunPolicyAuthorityRepository,
  PostgresStepJobRecoveryRepository,
  PostgresStepWorkerRepository,
  PostgresScriptReviewDecisionRepository,
  PostgresStoryContextRepository,
  PostgresStoryRepository,
  PostgresWorkflowDeadLetterRepository,
  createDatabasePool,
  publishPromptsV1,
  publishYoutubeLongformPreS11WorkflowV2,
} from "@mediapilot/db";
import { Queue, QueueEvents } from "bullmq";

import { buildApp } from "../../../core-api/src/app.js";

import {
  PILOT_FIXTURES,
} from "../../../../packages/db/src/seed/pilot-fixtures.js";
import {
  seedPilotProfile,
} from "../../../../packages/db/src/seed/seed-pilot-profile.js";
import {
  clearAuthorityFixtures,
  seedCurrentAuthorityPair,
} from "../../../../packages/db/tests/helpers/story-authority-fixture.js";

import {
  createEditorialScriptReviewProductionHandlers,
  BullMqPreS11StepWorker,
  BullMqStepJobQueueRegistry,
  BullMqStepJobRecoveryPublisher,
  ExecuteStepJobFactory,
  PostgresStepJobAdmissionCoordinator,
  StepJobHandlerRegistry,
  parseRedisConnection,
  createVoiceAssetProductionHandlers,
} from "../../src/index.js";

const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
const enabled =
  process.env.MEDIAPILOT_DB_TESTS === "1" &&
  process.env.MEDIAPILOT_DB_SEED === "1";

if (enabled && !databaseUrl) {
  throw new Error("DATABASE_URL is required for editorial acceptance tests");
}

if (
  enabled &&
  databaseUrl &&
  !new URL(databaseUrl).pathname.slice(1).endsWith("_test")
) {
  throw new Error("Editorial acceptance tests require a database ending with _test");
}

const acceptanceTest = enabled ? test : test.skip;
const crossIntegrationTest = enabled && process.env.MEDIAPILOT_REDIS_TESTS === "1"
  ? test
  : test.skip;
const strategyVersionId = "92000000-0000-4000-8000-000000000001";
const templateVersionId = "92000000-0000-4000-8000-000000000002";
const correlationId = "92000000-0000-4000-8000-000000000003";
const qualityArtifactId = "92000000-0000-4000-8000-000000000401";
const qualityAssetVersionId = "scheduler-golden-quality-asset-v1";
const qualityRightsDecisionId = "scheduler-golden-quality-rights-v1";
const qualityFinalMediaIdentity = `final-media.v1:${"a".repeat(64)}`;
const qualityFinalMediaManifestHash = "b".repeat(64);
const qualityFinalMediaSha256 = "c".repeat(64);
const qualityFinalMediaBytes = 4_096;
const qualityFinalMediaDurationMs = 420_000;
const qualityRenderPlanId = "scheduler-golden-quality-render-plan-v1";
const qualityRenderPlanHash = "4".repeat(64);
const qualityAudioMixManifestHash = "5".repeat(64);

interface EditorialRuntimeFixture {
  readonly workflowRunId: string;
  readonly productionRunId: string;
  readonly correlationId: string;
  readonly stepRunIds: Readonly<Record<string, string>>;
}

let activeRuntime: EditorialRuntimeFixture | null = null;

function words(count: number): string {
  return Array.from(
    { length: count },
    (_, index) => `mot${index + 1}`,
  ).join(" ");
}

function editorialFixtureOutput(): ScriptOutputV1 {
  return Object.freeze({
        titleCandidate: "Titre original",
        hook: "Ouverture",
        sections: Object.freeze([Object.freeze({
          heading: "Partie factuelle",
          narration: words(898),
          factIds: Object.freeze([
            PILOT_FIXTURES.storyFacts[0]!.id,
          ]),
          visualIntent: "Illustration abstraite originale",
        })]),
        conclusion: "Conclusion",
        metadata: Object.freeze({
          wordCount: 900,
          estimatedDurationSeconds: 420,
        }),
        warnings: Object.freeze([]),
      });
}

class ObservingProvider implements LLMProvider {
  public readonly requests: LLMGenerationRequest<unknown>[] = [];

  public async generate<TOutput>(
    request: LLMGenerationRequest<TOutput>,
  ): Promise<LLMGenerationResult<TOutput>> {
    this.requests.push(
      request as LLMGenerationRequest<unknown>,
    );

    return Object.freeze({
      output: editorialFixtureOutput() as TOutput,
      usage: Object.freeze({
        inputTokens: 500,
        outputTokens: 1_200,
      }),
      metadata: Object.freeze({
        provider: "Z.AI",
        model: "GLM 5.2",
        providerRequestId: "editorial-acceptance-request-1",
      }),
    });
  }
}

function createAcceptanceWav(durationMs = 420_000): Uint8Array {
  const sampleRateHertz = 24_000;
  const sampleFrames = Math.floor(
    sampleRateHertz * durationMs / 1_000,
  );
  const dataBytes = sampleFrames * 2;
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

class AcceptanceVoiceProvider implements VoiceProvider {
  public calls = 0;
  private readonly bytes = createAcceptanceWav();

  public async synthesize(
    request: VoiceSynthesisRequest,
  ): Promise<VoiceSynthesisResult> {
    this.calls += 1;
    const billable = countGoogleSsmlBillableCharacters(
      request.input.content,
    );
    return {
      audio: {
        bytes: this.bytes,
        encoding: "WAV_PCM_S16LE",
        sampleRateHertz: 24_000,
        durationMs: 420_000,
      },
      timepoints: [],
      usage: {
        inputCharacters: billable.inputCharacters,
        billableCharacters: billable.billableCharacters,
      },
      metadata: {
        provider: "GOOGLE",
        providerRequestId: "tts-acceptance-request-1",
      },
    };
  }
}

function passingMeasurements(
  bytes: Uint8Array,
): AnalyzeAudioQualityResult["measurements"] {
  const wav = inspectPcmS16leWav({
    bytes,
    expectedSampleRateHertz: 24_000,
    expectedChannels: 1,
  });
  return Object.freeze({
    durationMs: wav.durationMs,
    sampleFrames: wav.sampleFrames,
    samplePeakDbfs: -6,
    truePeakDbtp: -2,
    integratedLoudnessLufs: -23,
    loudnessRangeLu: 7,
    silenceThresholdDbfs: -50,
    silenceWindowMs: 100,
    leadingSilenceMs: 0,
    trailingSilenceMs: 0,
    internalSilences: Object.freeze([]),
    totalSilenceMs: 0,
    silenceRatio: 0,
    fullScaleSampleCount: 0,
    clippedSampleCount: 0,
    entirelySilent: false,
  });
}

class AcceptanceAudioQualityProcessor
  implements AudioQualityProcessor {
  private readonly proof = Object.freeze({
    implementationVersion: "acceptance-audio-quality/1",
    commandPolicyVersion: "acceptance-commands/1",
    measurementStandard: "ITU-R_BS_1770-4",
  });

  public async analyze(
    input: Parameters<AudioQualityProcessor["analyze"]>[0],
  ): Promise<AnalyzeAudioQualityResult> {
    return {
      measurements: passingMeasurements(input.bytes),
      processorProof: this.proof,
    };
  }

  public async normalize(
    input: Parameters<AudioQualityProcessor["normalize"]>[0],
  ) {
    return {
      bytes: input.bytes,
      processorProof: this.proof,
      normalizationMode: "TWO_PASS" as const,
      firstPass: {
        integratedLoudnessLufs: -20,
        truePeakDbtp: -2,
        loudnessRangeLu: 7,
        thresholdLufs: -30,
        targetOffsetLu: 0,
      },
      secondPass: {
        integratedLoudnessLufs: -23,
        truePeakDbtp: -2,
        loudnessRangeLu: 7,
        thresholdLufs: -33,
        targetOffsetLu: 0,
      },
    };
  }
}

class AcceptanceProductionStorage implements ProductionObjectStorage {
  public readonly objects = new Map<string, ObjectStorageObject>();

  public async putIfAbsent(
    request: ProductionObjectStoragePutIfAbsentRequest,
  ) {
    const existing = this.objects.get(request.objectKey);
    if (existing) return { outcome: "ALREADY_EXISTS" as const, object: existing };
    const chunks: Buffer[] = [];
    for await (const chunk of request.body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks);
    assert.equal(bytes.byteLength, request.sizeBytes);
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      request.sha256,
    );
    const object = Object.freeze({
      objectKey: request.objectKey,
      mimeType: request.mimeType,
      sizeBytes: request.sizeBytes,
      sha256: request.sha256,
      metadata: request.metadata,
      etag: "acceptance-etag",
    });
    this.objects.set(request.objectKey, object);
    return { outcome: "CREATED" as const, object };
  }

  public async head(objectKey: string): Promise<ObjectStorageHeadResult> {
    const object = this.objects.get(objectKey);
    return object ? { exists: true, object } : { exists: false };
  }

  public async download(objectKey: string): Promise<Readable> {
    if (!this.objects.has(objectKey)) throw new Error("missing object");
    return Readable.from([]);
  }

  public async verifyObject(
    expected: Parameters<ProductionObjectStorage["verifyObject"]>[0],
  ): Promise<ObjectStorageObject> {
    const object = this.objects.get(expected.objectKey);
    if (!object || object.sha256 !== expected.sha256) {
      throw new Error("object verification failed");
    }
    return object;
  }

  public async delete(objectKey: string): Promise<void> {
    this.objects.delete(objectKey);
  }
}

function qualityRightsEvidence() {
  const useContext = Object.freeze({
    platform: "YOUTUBE",
    territory: "AE",
    transformations: Object.freeze(["CROP"]),
    attributionApplied: true,
  });
  const asset = createAsset({
    id: "scheduler-golden-quality-asset",
    workspaceId: PILOT_FIXTURES.workspace.id,
    assetType: "IMAGE",
    title: "Scheduler Golden production proof asset",
    metadata: {
      objectKey: `workspaces/${PILOT_FIXTURES.workspace.id}/assets/scheduler-golden.jpg`,
      mimeType: "image/jpeg",
      sizeBytes: 1_024,
      sha256: "d".repeat(64),
      dimensions: { width: 1_920, height: 1_080 },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Licensed library" },
      sourceUrl: {
        status: "KNOWN",
        value: "https://assets.example.test/scheduler-golden.jpg",
      },
      sourceIdentifier: {
        status: "KNOWN",
        value: "scheduler-golden-asset-001",
      },
      occurredAt: {
        status: "KNOWN",
        value: new Date("2026-08-20T08:00:00.000Z"),
      },
      author: { status: "KNOWN", value: "Licensed creator" },
    },
    createdAt: new Date("2026-08-20T09:00:00.000Z"),
  });
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId: "scheduler-golden-quality-rights-profile",
    profileVersion: "1.0.0",
    workspaceId: PILOT_FIXTURES.workspace.id,
    scope: "WORKSPACE",
    channelProfileId: null,
    sourceCategory: "LICENSED_LIBRARY",
    status: "VALIDATED",
    defaultDecision: "ALLOW",
    requiredEvidenceKinds: ["LICENSE_MANIFEST"],
    requiredProvenanceFields: ["source"],
    restrictions: [],
    validatedBy: PILOT_FIXTURES.owner.id,
    validatedAt: "2026-08-20T10:00:00.000Z",
    validFrom: "2026-08-20T10:00:00.000Z",
    validUntil: null,
  });
  const policy = publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1",
    policyId: "scheduler-golden-quality-rights-policy",
    policyVersion: "1.0.0",
    workspaceId: PILOT_FIXTURES.workspace.id,
    status: "PUBLISHED",
    sourceProfiles: [profile],
    decisionPriority: [
      "EXPLICIT_BLOCK",
      "HUMAN_ASSET_VERSION",
      "CHANNEL",
      "WORKSPACE",
    ],
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: PILOT_FIXTURES.owner.id,
    publishedAt: "2026-08-20T11:00:00.000Z",
  });
  const decision = evaluateAssetRightsV1({
    decisionId: qualityRightsDecisionId,
    assetVersionId: qualityAssetVersionId,
    asset,
    sourceCategory: "LICENSED_LIBRARY",
    policy,
    workspaceSourceProfileId: profile.profileId,
    channelSourceProfileId: null,
    evidence: [{
      evidenceId: "scheduler-golden-quality-license",
      assetVersionId: qualityAssetVersionId,
      evidenceKind: "LICENSE_MANIFEST",
      contentHash: "e".repeat(64),
      evidenceObjectKey:
        `workspaces/${PILOT_FIXTURES.workspace.id}/rights/scheduler-golden-license`,
      status: "VERIFIED",
      verifiedAt: "2026-08-20T10:00:00.000Z",
      validFrom: "2026-08-20T10:00:00.000Z",
      validUntil: null,
    }],
    humanDecision: null,
    parentDecisions: [],
    context: {
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      usePurpose: "RENDER_PLAN_FREEZE",
      useContext,
      evaluatedAt: "2026-08-21T12:00:00.000Z",
    },
  });
  return Object.freeze({ asset, decision });
}

async function prepareQualityProvenanceAuthorities(
  pool: ReturnType<typeof createDatabasePool>,
  runtime: EditorialRuntimeFixture,
  scriptVersionId: string,
): Promise<void> {
  const rights = qualityRightsEvidence();
  await new PostgresAssetCatalogRepository(pool).recordKnownVersion({
    assetVersionId: qualityAssetVersionId,
    asset: rights.asset,
    tags: [],
    entities: [],
    provenanceComplete: true,
    ingestionDecision: null,
    rightsDecisions: [rights.decision],
    derivative: null,
  });

  await pool.query(
    `INSERT INTO artifacts (
       id, workspace_id, production_run_id, artifact_type, object_key,
       mime_type, size_bytes, sha256, duration_ms, metadata, status,
       created_at, ready_at
     ) VALUES ($1,$2,$3,'VIDEO_MASTER',$4,'video/mp4',$5,$6,$7,$8::jsonb,
       'READY',now(),now())`,
    [qualityArtifactId, PILOT_FIXTURES.workspace.id, runtime.productionRunId,
      `workspaces/${PILOT_FIXTURES.workspace.id}/quality/scheduler-golden.mp4`,
      qualityFinalMediaBytes, qualityFinalMediaSha256,
      qualityFinalMediaDurationMs, JSON.stringify({
        artifactId: qualityArtifactId,
        generationKey: `render-video.v1:${"4".repeat(64)}`,
        scriptVersionId,
        voiceConfigVersion: "voice-v1",
        renderPlanId: qualityRenderPlanId,
        frozenRenderPlanContentHash: qualityRenderPlanHash,
        finalMediaIdentity: qualityFinalMediaIdentity,
        finalMediaManifestContentHash: qualityFinalMediaManifestHash,
        audioMixManifestContentHash: qualityAudioMixManifestHash,
        audioMixQualityAssessmentHash: "f".repeat(64),
        audioMixQualityDecision: "PASS",
        audioMixEntirelySilent: false,
      })],
  );
  const recorded = await new PostgresAssetUsageLedgerRepository(pool).record(
    createAssetUsageLedgerEntryV1({
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      usageKind: "RENDER_PLAN",
      assetId: rights.asset.id,
      assetVersionId: qualityAssetVersionId,
      assetSha256: rights.asset.metadata.sha256,
      derivative: null,
      context: {
        storyId: PILOT_FIXTURES.story.id,
        sceneId: "scheduler-golden-quality-scene-1",
        usageSlot: "primary",
        renderPlanId: qualityRenderPlanId,
        renderPlanVersion: "1",
        renderPlanHash: qualityRenderPlanHash,
        productionRunId: runtime.productionRunId,
        publicationId: null,
        publicationVersion: null,
        publicationHash: null,
      },
      rightsDecision: rights.decision,
      occurredAt: "2026-08-21T12:05:00.000Z",
    }),
  );
  assert.equal(recorded.outcome, "RECORDED");
}

function qualityRunProof(
  pool: ReturnType<typeof createDatabasePool>,
  runtime: EditorialRuntimeFixture,
) {
  const finalMediaManifest = {
    contentHash: qualityFinalMediaManifestHash,
    media: {
      container: "mp4" as const,
      durationMs: qualityFinalMediaDurationMs,
      videoStreamCount: 1 as const,
      audioStreamCount: 1 as const,
      subtitleStreamCount: 0 as const,
      video: {
        codecName: "h264" as const,
        profile: "High" as const,
        pixelFormat: "yuv420p" as const,
        width: 1_920 as const,
        height: 1_080 as const,
        frameRate: "30/1" as const,
        timeBase: "1/90000" as const,
      },
      audio: {
        codecName: "aac" as const,
        profile: "LC" as const,
        sampleRateHertz: 48_000 as const,
        channels: 2 as const,
        channelLayout: "stereo" as const,
      },
    },
  } as QualityRunAuthority["finalMediaManifest"];
  const authority: QualityRunAuthority = {
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId: runtime.productionRunId,
    workflowRunId: runtime.workflowRunId,
    stepRunId: runtime.stepRunIds["quality.run"]!,
    finalMediaIdentity: qualityFinalMediaIdentity,
    finalMediaObjectKey:
      `workspaces/${PILOT_FIXTURES.workspace.id}/quality/scheduler-golden.mp4`,
    finalMediaSha256: qualityFinalMediaSha256,
    finalMediaManifest,
    finalMediaFile: {
      path: "/controlled/quality/scheduler-golden.mp4",
      sha256: qualityFinalMediaSha256,
      bytes: qualityFinalMediaBytes,
      async cleanup() {},
    },
    runtime: {
      reportHash: "6".repeat(64),
    } as QualityRunAuthority["runtime"],
  };
  let inspections = 0;
  return {
    handler: new QualityRunStepHandler(
      { async findForQualityRun() { return authority; } },
      new PostgresPreThumbnailQualityEvidenceRepository(pool),
      {
        async inspect() {
          inspections += 1;
          return {
            schemaVersion: "ffprobe-media-observations.v1" as const,
            container: "mp4" as const,
            durationMs: qualityFinalMediaDurationMs,
            videoStreamCount: 1,
            audioStreamCount: 1,
            subtitleStreamCount: 0,
            video: {
              codec: "h264" as const,
              profile: "High" as const,
              pixelFormat: "yuv420p" as const,
              width: 1_920,
              height: 1_080,
              frameRate: "30/1" as const,
              timeBase: "1/90000" as const,
            },
          };
        },
      },
      new PostgresQualityRunPolicyAuthorityRepository(pool),
      new PostgresQualityPolicyProvenanceMaterializer(pool),
    ),
    inspections: () => inspections,
    input: {
      stepRun: {
        id: runtime.stepRunIds["quality.run"]!,
        workflowRunId: runtime.workflowRunId,
        stepKey: "quality.run",
        status: "RUNNING" as const,
        attemptCount: 1,
        maxAttempts: 1,
        manualRetryCount: 0,
        manualRetry: false,
        leaseOwner: "quality-acceptance-worker",
        leaseExpiresAt: new Date("2099-08-25T12:00:00.000Z"),
        inputRef: null,
        version: 1,
        jobAttemptId: "scheduler-golden-quality-attempt-1",
      },
      signal: new AbortController().signal,
    },
  };
}

const pricingPolicy: LLMPricingPolicyV1 = Object.freeze({
  version: 1,
  pricingVersion: "zai-glm-5.2-editorial-acceptance-v1",
  provider: "Z.AI",
  model: "GLM 5.2",
  currency: "USD",
  effectiveFrom: "2026-08-01T00:00:00.000Z",
  inputPriceMinorPerMillionTokens: 1,
  outputPriceMinorPerMillionTokens: 1,
  rounding: "CEIL_TOTAL_TO_MINOR",
});

function stepInput(
  stepKey: string,
  replacements: Readonly<Record<string, unknown>> = {},
): StepHandlerInput {
  const runtime = activeRuntime;
  if (!runtime) {
    throw new Error("Editorial runtime fixture is unavailable");
  }
  const stepRunId = runtime.stepRunIds[stepKey];
  if (!stepRunId) {
    throw new Error(`Missing runtime StepRun for ${stepKey}`);
  }
  return {
    stepRun: {
      id: stepRunId,
      workflowRunId: runtime.workflowRunId,
      stepKey,
      status: "RUNNING",
      attemptCount: 1,
      maxAttempts: 1,
      manualRetryCount: 0,
      manualRetry: false,
      leaseOwner: "acceptance-worker",
      leaseExpiresAt: new Date("2026-08-23T12:00:00.000Z"),
      inputRef: {
        productionRunId: runtime.productionRunId,
        workspaceId: PILOT_FIXTURES.workspace.id,
        storyId: PILOT_FIXTURES.story.id,
        correlationId: runtime.correlationId,
        frozenStrategyVersionId: strategyVersionId,
        frozenTemplateVersionId: templateVersionId,
        ...replacements,
      },
      version: 1,
      jobAttemptId: `acceptance-attempt:${stepKey}`,
    },
    signal: new AbortController().signal,
  };
}

async function createEditorialRuntimeFixture(
  pool: ReturnType<typeof createDatabasePool>,
  suffix: "1" | "2" = "1",
): Promise<EditorialRuntimeFixture> {
  await publishYoutubeLongformPreS11WorkflowV2(pool);
  const productionRunId =
    `92000000-0000-4000-8000-00000000010${suffix}`;
  const workflowRunId =
    `92000000-0000-4000-8000-00000000011${suffix}`;
  const runtimeCorrelationId = suffix === "1"
    ? correlationId
    : "92000000-0000-4000-8000-000000000099";
  const stepRunIds = Object.freeze({
    "editorial.ensure_story":
      `92000000-0000-4000-8000-00000000012${suffix}`,
    "editorial.generate_script":
      `92000000-0000-4000-8000-00000000013${suffix}`,
    "review.script":
      `92000000-0000-4000-8000-00000000014${suffix}`,
    "media.generate_voice":
      `92000000-0000-4000-8000-00000000015${suffix}`,
    "media.resolve_assets":
      `92000000-0000-4000-8000-00000000016${suffix}`,
    "quality.run":
      `92000000-0000-4000-8000-00000000017${suffix}`,
  });

  await pool.query(
    `
      INSERT INTO production_runs (
        id, workspace_id, story_id, channel_profile_id,
        format_type, status, strategy_version_id,
        template_version_id, requested_by
      ) VALUES ($1, $2, $3, $4, 'YOUTUBE_LONG', 'RUNNING', $5, $6, $7)
    `,
    [
      productionRunId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.story.id,
      PILOT_FIXTURES.channelProfile.id,
      strategyVersionId,
      templateVersionId,
      PILOT_FIXTURES.owner.id,
    ],
  );
  await pool.query(
    `
      INSERT INTO workflow_runs (
        id, workspace_id, workflow_definition_id, production_run_id,
        status, current_stage, correlation_id, started_at
      ) VALUES (
        $1, $2, $3, $4, 'RUNNING', 'editorial.ensure_story', $5, now()
      )
    `,
    [
      workflowRunId,
      PILOT_FIXTURES.workspace.id,
      PRE_S11_WORKFLOW_DEFINITION_ID,
      productionRunId,
      runtimeCorrelationId,
    ],
  );
  await pool.query(
    "UPDATE production_runs SET workflow_run_id = $2 WHERE id = $1",
    [productionRunId, workflowRunId],
  );
  for (const [stepKey, stepRunId] of Object.entries(stepRunIds)) {
    await pool.query(
      `
        INSERT INTO step_runs (
          id, workflow_run_id, step_key, status, max_attempts, input_ref
        ) VALUES ($1, $2, $3, 'BLOCKED', 1, '{}'::jsonb)
      `,
      [stepRunId, workflowRunId, stepKey],
    );
  }

  return Object.freeze({
    workflowRunId,
    productionRunId,
    correlationId: runtimeCorrelationId,
    stepRunIds,
  });
}

async function resetAcceptanceDatabase(
  pool: ReturnType<typeof createDatabasePool>,
): Promise<void> {
  activeRuntime = null;
  const client = await pool.connect();
  try {
    await client.query("SET session_replication_role = replica");
    await client.query(`
      TRUNCATE TABLE
        cost_ledger_entries, provider_runs,
        script_units, script_versions, prompt_versions, prompt_definitions,
        outbox_events, audit_logs, workflow_definitions, story_facts,
        story_sources, stories, topic_candidate_items, topic_candidates,
        source_items, source_subscriptions, sources
      CASCADE
    `);
    await client.query("SET session_replication_role = origin");
    await clearAuthorityFixtures(pool);
    await client.query("SET session_replication_role = replica");
    await client.query(`
      TRUNCATE TABLE
        channel_profiles, workspace_memberships, users, workspaces
      CASCADE
    `);
  } finally {
    await client.query("SET session_replication_role = origin");
    client.release();
  }
}

async function prepareAcceptanceAuthorities(
  pool: ReturnType<typeof createDatabasePool>,
): Promise<Awaited<ReturnType<typeof seedCurrentAuthorityPair>>> {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }

  await resetAcceptanceDatabase(pool);
  await seedPilotProfile({ connectionString: databaseUrl });
  await pool.query(
    "UPDATE channel_profiles SET language = 'fr-FR' WHERE id = $1",
    [PILOT_FIXTURES.channelProfile.id],
  );
  const authorities = await seedCurrentAuthorityPair(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    actorId: PILOT_FIXTURES.owner.id,
    strategyVersionId,
    templateVersionId,
    versionNumber: 1,
    editorialLanguage: "fr-FR",
  });
  await publishPromptsV1(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    publishedBy: PILOT_FIXTURES.owner.id,
    publishedAt: new Date("2026-08-23T09:00:00.000Z"),
  });
  await new PostgresStoryRepository(pool).approve({
    workspaceId: PILOT_FIXTURES.workspace.id,
    storyId: PILOT_FIXTURES.story.id,
    approvedBy: PILOT_FIXTURES.owner.id,
    expectedVersion: PILOT_FIXTURES.story.version,
    correlationId,
  });
  activeRuntime = await createEditorialRuntimeFixture(pool);
  return authorities;
}

async function canonicalScriptIdentity(
  pool: ReturnType<typeof createDatabasePool>,
  strategy: Awaited<
    ReturnType<typeof seedCurrentAuthorityPair>
  >["strategy"],
): Promise<Readonly<{
  inputHash: string;
  promptVersionId: string;
}>> {
  const promptVersionId = createPromptVersionId(
    PILOT_FIXTURES.workspace.id,
    "script.youtube-long.fr",
    1,
  );
  const context = await new BuildStoryPromptContext(
    new PostgresStoryContextRepository(pool),
    new ConservativeUtf8TokenEstimator(),
  ).execute({
    workspaceId: PILOT_FIXTURES.workspace.id,
    storyId: PILOT_FIXTURES.story.id,
    promptVersionId,
    kind: "SCRIPT",
    targetDurationMinutes: 7,
    editorialRules: {
      tone: strategy.content.editorialStyle,
      forbiddenPatterns:
        strategy.content.editorialConstraints,
    },
  });
  return Object.freeze({
    inputHash: context.inputHash,
    promptVersionId,
  });
}

async function persistPriorProviderRun(
  pool: ReturnType<typeof createDatabasePool>,
  input: Readonly<{
    id: string;
    costId: string;
    status: "UNKNOWN" | "SUCCEEDED" | "FAILED";
    inputHash: string;
    promptVersionId: string;
  }>,
): Promise<void> {
  const repository = new PostgresProviderRunRepository(pool);
  await repository.start({
    id: input.id,
    workspaceId: PILOT_FIXTURES.workspace.id,
    providerType: "LLM",
    providerName: "Z.AI",
    operation: "script.generate-version",
    requestFingerprint: "f".repeat(64),
    startedAt: new Date("2026-08-23T10:00:00.000Z"),
    metadata: {
      version: 1,
      model: "GLM 5.2",
      attemptNumber: 1,
      maxAttempts: 1,
      correlationId,
      promptVersion: input.promptVersionId,
      inputHash: input.inputHash,
    },
  });
  await repository.finalize({
    id: input.id,
    workspaceId: PILOT_FIXTURES.workspace.id,
    providerType: "LLM",
    status: input.status,
    externalRequestId:
      input.status === "SUCCEEDED" ? "orphan-request" : null,
    inputUnits: input.status === "SUCCEEDED" ? 10 : null,
    outputUnits: input.status === "SUCCEEDED" ? 20 : null,
    latencyMs: 10,
    errorClassification:
      input.status === "UNKNOWN"
        ? "UNKNOWN_RESULT"
        : input.status === "FAILED"
          ? "TRANSIENT"
          : null,
    errorCode:
      input.status === "UNKNOWN"
        ? "LLM_NETWORK_UNKNOWN"
        : input.status === "FAILED"
          ? "LLM_TRANSIENT"
          : null,
    finishedAt: new Date("2026-08-23T10:00:00.010Z"),
    cost: {
      id: input.costId,
      costType: "LLM",
      amountMinor: 1,
      currency: "USD",
      quantity: input.status === "SUCCEEDED" ? 30 : 0,
      unit: "TOKEN",
      status: input.status === "SUCCEEDED" ? "CONFIRMED" : "ESTIMATED",
      pricingVersion: pricingPolicy.pricingVersion,
    },
  });
}

acceptanceTest(
  "the three production handlers use PostgreSQL, persist one ScriptVersion, and require durable human approval",
  async () => {
    if (!databaseUrl) {
      throw new Error("DATABASE_URL is required");
    }

    const pool = createDatabasePool({
      connectionString: databaseUrl,
      maxConnections: 6,
    });
    const provider = new ObservingProvider();

    try {
      await prepareAcceptanceAuthorities(pool);
      await seedEditorialDossier({ pool, workspaceId: PILOT_FIXTURES.workspace.id, storyId: PILOT_FIXTURES.story.id,
        actorId: PILOT_FIXTURES.owner.id, correlationId, promptVersionNumber: 1, script: editorialFixtureOutput() });

      const registrations =
        createEditorialScriptReviewProductionHandlers({
          pool,
          llmProvider: provider,
          pricingPolicy,
          limits: {
            targetDurationMinutes: 7,
            maxOutputTokens: 4_096,
            timeoutMs: 60_000,
          },
        });
      const byStep = new Map(
        registrations.map((registration) => [
          registration.stepKey,
          registration.handler,
        ]),
      );
      const ensureStory = byStep.get("editorial.ensure_story");
      const generateScript = byStep.get("editorial.generate_script");
      const reviewScript = byStep.get("review.script");
      assert.ok(ensureStory && generateScript && reviewScript);

      const authority = await ensureStory.execute(
        stepInput("editorial.ensure_story"),
      );
      assert.equal(
        authority.outputRef["strategyVersionId"],
        strategyVersionId,
      );
      assert.equal(
        authority.outputRef["templateVersionId"],
        templateVersionId,
      );

      for (const replacement of [
        { storyId: "92000000-0000-4000-8000-000000000098" },
        { frozenStrategyVersionId: "92000000-0000-4000-8000-000000000097" },
        { frozenTemplateVersionId: "92000000-0000-4000-8000-000000000096" },
        { productionRunId: "92000000-0000-4000-8000-000000000095" },
      ]) {
        await assert.rejects(
          generateScript.execute(
            stepInput("editorial.generate_script", replacement),
          ),
          (error: unknown) => {
            assert.ok(error instanceof StepExecutionError);
            assert.equal(
              error.code,
              "EDITORIAL_STEP_INPUT_AUTHORITY_MISMATCH",
            );
            return true;
          },
        );
      }
      assert.equal(provider.requests.length, 0);

      const generated = await generateScript.execute(
        stepInput("editorial.generate_script"),
      );
      const replayed = await generateScript.execute(
        stepInput("editorial.generate_script"),
      );
      assert.deepEqual(replayed, generated);
      assert.equal(generated.outputRef["status"], "REVIEW");
      assert.equal(provider.requests.length, 0);

      const stored = await pool.query<{
        id: string;
        status: string;
        approved_by: string | null;
        approved_at: Date | null;
      }>(`
        SELECT id, status, approved_by, approved_at
        FROM script_versions
      `);
      assert.equal(stored.rowCount, 1);
      assert.deepEqual(
        {
          status: stored.rows[0]?.status,
          approvedBy: stored.rows[0]?.approved_by,
          approvedAt: stored.rows[0]?.approved_at,
        },
        { status: "REVIEW", approvedBy: null, approvedAt: null },
      );
      const providerEvidence = await pool.query<{
        provider_run_id: string;
        workspace_id: string;
        provider_type: string;
        operation: string;
        status: string;
        input_hash: string;
        prompt_version: string;
      }>(`
        SELECT
          script.provider_run_id,
          run.workspace_id,
          run.provider_type,
          run.operation,
          run.status,
          run.metadata ->> 'inputHash' AS input_hash,
          run.metadata ->> 'promptVersion' AS prompt_version
        FROM script_versions AS script
        INNER JOIN provider_runs AS run
          ON run.id = script.provider_run_id
      `);
      assert.deepEqual(providerEvidence.rows[0], {
        provider_run_id:
          generated.outputRef["providerRunId"],
        workspace_id: PILOT_FIXTURES.workspace.id,
        provider_type: "EDITORIAL_IMPORT",
        operation: "script.generate-version",
        status: "SUCCEEDED",
        input_hash: generated.outputRef["inputHash"],
        prompt_version:
          generated.outputRef["promptVersionId"],
      });

      const provenanceRuntime = activeRuntime;
      if (!provenanceRuntime) {
        throw new Error("Golden provenance runtime fixture disappeared");
      }
      const generatedScriptVersionId = stored.rows[0]!.id;
      await prepareQualityProvenanceAuthorities(
        pool,
        provenanceRuntime,
        generatedScriptVersionId,
      );
      await pool.query(
        "UPDATE step_runs SET status = 'QUEUED' WHERE id = $1",
        [provenanceRuntime.stepRunIds["quality.run"]],
      );
      await pool.query(
        `UPDATE step_runs
         SET status = 'RUNNING', attempt_count = 1,
             lease_owner = 'quality-acceptance-worker',
             lease_expires_at = now() + interval '1 hour',
             started_at = now()
         WHERE id = $1`,
        [provenanceRuntime.stepRunIds["quality.run"]],
      );
      const missingGolden = await pool.query(
        "SELECT 1 FROM editorial_golden_evaluations WHERE script_version_id = $1",
        [generatedScriptVersionId],
      );
      assert.equal(missingGolden.rowCount, 0);
      const closedQualityRun = qualityRunProof(pool, provenanceRuntime);
      await assert.rejects(
        closedQualityRun.handler.execute(closedQualityRun.input),
        { code: "QUALITY_RUN_FAILED" },
      );
      assert.equal(
        (await pool.query(
          `SELECT 1 FROM production_quality_policy_authorities
           WHERE production_run_id = $1`,
          [provenanceRuntime.productionRunId],
        )).rowCount,
        0,
      );
      assert.equal(
        (await pool.query(
          `SELECT 1 FROM pre_thumbnail_quality_evidence
           WHERE production_run_id = $1`,
          [provenanceRuntime.productionRunId],
        )).rowCount,
        0,
      );

      await pool.query(
        `
          UPDATE channel_profiles
          SET version = version + 1
          WHERE id = $1
        `,
        [PILOT_FIXTURES.channelProfile.id],
      );
      const retirementFixture = await pool.connect();
      try {
        await retirementFixture.query(
          "SET session_replication_role = replica",
        );
        await retirementFixture.query(
          `
            UPDATE prompt_definitions
            SET status = 'RETIRED'
            WHERE id = (
              SELECT prompt_definition_id
              FROM prompt_versions
              WHERE id = $1
            )
          `,
          [generated.outputRef["promptVersionId"]],
        );
        await retirementFixture.query(
          `
            UPDATE prompt_versions
            SET status = 'RETIRED'
            WHERE id = $1
          `,
          [generated.outputRef["promptVersionId"]],
        );
      } finally {
        await retirementFixture.query(
          "SET session_replication_role = origin",
        );
        retirementFixture.release();
      }

      const driftedRegistrations =
        createEditorialScriptReviewProductionHandlers({
          pool,
          llmProvider: provider,
          pricingPolicy,
          limits: {
            targetDurationMinutes: 8,
            maxOutputTokens: 4_096,
            timeoutMs: 60_000,
          },
        });
      const driftedReviewScript = driftedRegistrations.find(
        (registration) => registration.stepKey === "review.script",
      )?.handler;
      const retiredPromptNewGeneration = driftedRegistrations.find(
        (registration) =>
          registration.stepKey === "editorial.generate_script",
      )?.handler;
      assert.ok(driftedReviewScript && retiredPromptNewGeneration);

      const reviewRuntime = activeRuntime;
      if (!reviewRuntime) {
        throw new Error("Review runtime fixture disappeared");
      }
      activeRuntime = reviewRuntime;

      await assert.rejects(
        driftedReviewScript.execute(stepInput("review.script")),
        (error: unknown) => {
          assert.ok(error instanceof StepExecutionError);
          assert.equal(error.code, "SCRIPT_REVIEW_PENDING");
          assert.equal(error.classification, "PERMANENT");
          return true;
        },
      );

      await pool.query(
        "UPDATE step_runs SET status = 'QUEUED' WHERE id = $1",
        [reviewRuntime.stepRunIds["editorial.generate_script"]],
      );
      await pool.query(
        `
          UPDATE step_runs
          SET status = 'RUNNING', attempt_count = 1,
              lease_owner = 'editorial-acceptance-worker',
              lease_expires_at = now() + interval '1 hour',
              started_at = now()
          WHERE id = $1
        `,
        [reviewRuntime.stepRunIds["editorial.generate_script"]],
      );
      await pool.query(
        `
          UPDATE step_runs
          SET status = 'SUCCEEDED',
              output_ref = jsonb_build_object('scriptVersionId', $2::text),
              finished_at = now(), lease_owner = NULL,
              lease_expires_at = NULL
          WHERE id = $1
        `,
        [reviewRuntime.stepRunIds["editorial.generate_script"], stored.rows[0]?.id],
      );
      await pool.query(
        "UPDATE step_runs SET status = 'QUEUED', max_attempts = 2 WHERE id = $1",
        [reviewRuntime.stepRunIds["review.script"]],
      );
      await pool.query(
        `
          UPDATE step_runs
          SET status = 'RUNNING', attempt_count = 1,
              lease_owner = 'editorial-acceptance-worker',
              lease_expires_at = now() + interval '1 hour',
              started_at = now()
          WHERE id = $1
        `,
        [reviewRuntime.stepRunIds["review.script"]],
      );
      await pool.query(
        `
          UPDATE step_runs
          SET status = 'FAILED', error_code = 'SCRIPT_REVIEW_PENDING',
              finished_at = now(), lease_owner = NULL,
              lease_expires_at = NULL
          WHERE id = $1
        `,
        [reviewRuntime.stepRunIds["review.script"]],
      );

      const credentialId = "92000000-0000-4000-8000-000000000201";
      const tokenHash = createHash("sha256")
        .update("editorial-acceptance-reviewer-token", "utf8")
        .digest("hex");
      await pool.query(
        `
          INSERT INTO api_credentials (id, user_id, token_hash, label)
          VALUES ($1, $2, $3, 'editorial acceptance reviewer')
        `,
        [credentialId, PILOT_FIXTURES.owner.id, tokenHash],
      );
      const actorRepository = new PostgresApiActorRepository(pool);
      const actor = await actorRepository.authenticateTokenHash(
        tokenHash,
        new Date("2026-08-23T11:00:00.000Z"),
      );
      assert.deepEqual(actor, {
        credentialId,
        userId: PILOT_FIXTURES.owner.id,
      });
      assert.equal(
        await actorRepository.findWorkspaceRole({
          actorId: actor!.userId,
          workspaceId: PILOT_FIXTURES.workspace.id,
        }),
        "OWNER",
      );
      const durableDecision = await new SubmitScriptReview(
        new PostgresScriptReviewDecisionRepository(pool),
      ).execute({
        workspaceId: PILOT_FIXTURES.workspace.id,
        scriptVersionId: stored.rows[0]!.id,
        reviewerId: actor!.userId,
        decision: "APPROVE",
        reason: "Authenticated reviewer approved the exact generated script.",
        correlationId,
        createId: () => "92000000-0000-4000-8000-000000000202",
      });
      assert.equal(durableDecision.reviewerId, actor!.userId);

      const durableApproval = await pool.query<{
        approved_at: Date;
        actor_id: string;
        correlation_id: string;
      }>(`
        SELECT script.approved_at, audit.actor_id,
               audit.correlation_id::text AS correlation_id
        FROM script_versions AS script
        JOIN audit_logs AS audit
          ON audit.resource_type = 'SCRIPT_VERSION'
         AND audit.resource_id = script.id::text
         AND audit.action = 'SCRIPT_REVIEW_DECISION_RECORDED'
        WHERE script.id = $1
      `, [stored.rows[0]!.id]);
      assert.equal(durableApproval.rowCount, 1);
      assert.equal(durableApproval.rows[0]?.actor_id, actor!.userId);
      assert.equal(durableApproval.rows[0]?.correlation_id, correlationId);

      const approvedRetry = stepInput("review.script");
      approvedRetry.stepRun.manualRetry = true;
      approvedRetry.stepRun.manualRetryCount = 1;
      const approved = await driftedReviewScript.execute(approvedRetry);
      assert.equal(approved.outputRef["status"], "APPROVED");
      assert.equal(
        approved.outputRef["scriptVersionId"],
        generated.outputRef["scriptVersionId"],
      );
      assert.equal(
        approved.outputRef["approvedBy"],
        PILOT_FIXTURES.owner.id,
      );
      assert.equal(
        approved.outputRef["approvedAt"],
        durableApproval.rows[0]!.approved_at.toISOString(),
      );
      const golden = await pool.query<{
        script_version_id: string;
        measurement_script_version_id: string;
        produced_by_type: string;
        produced_by_id: string;
      }>(
        `SELECT script_version_id::text,
                measurement_snapshot #>> '{subject,scriptVersionId}'
                  AS measurement_script_version_id,
                produced_by_type, produced_by_id
         FROM editorial_golden_evaluations
         WHERE script_version_id = $1`,
        [stored.rows[0]!.id],
      );
      assert.deepEqual(golden.rows, [{
        script_version_id: stored.rows[0]!.id,
        measurement_script_version_id: stored.rows[0]!.id,
        produced_by_type: "SYSTEM",
        produced_by_id: "mediapilot.golden-evaluator",
      }]);

      const productionQualityRun = qualityRunProof(
        pool,
        provenanceRuntime,
      );
      const firstQuality = await productionQualityRun.handler.execute(
        productionQualityRun.input,
      );
      const replayedQuality = await productionQualityRun.handler.execute(
        productionQualityRun.input,
      );
      assert.equal(productionQualityRun.inspections(), 1);
      assert.equal(
        (firstQuality.outputRef as { evidenceId: string }).evidenceId,
        (replayedQuality.outputRef as { evidenceId: string }).evidenceId,
      );
      const policyEvidence = await pool.query<{
        gate: string;
        source_evidence_id: string;
        produced_by_type: string;
      }>(
        `SELECT gate, source_evidence_id, produced_by_type
         FROM quality_policy_evaluation_evidence
         WHERE production_run_id = $1 ORDER BY gate`,
        [provenanceRuntime.productionRunId],
      );
      assert.deepEqual(
        policyEvidence.rows.map((row) => row.gate),
        ["EDITORIAL", "RIGHTS", "TECHNICAL"],
      );
      assert.equal(
        policyEvidence.rows.every(
          (row) => row.produced_by_type === "SYSTEM",
        ),
        true,
      );
      assert.match(
        policyEvidence.rows.find((row) => row.gate === "EDITORIAL")!
          .source_evidence_id,
        new RegExp(`^golden-editorial:${generatedScriptVersionId}:`),
      );
      assert.equal(
        (await pool.query(
          `SELECT 1 FROM production_quality_policy_authorities
           WHERE production_run_id = $1 AND produced_by_type = 'SYSTEM'`,
          [provenanceRuntime.productionRunId],
        )).rowCount,
        1,
      );
      assert.equal(
        (await pool.query(
          `SELECT 1 FROM pre_thumbnail_quality_evidence
           WHERE production_run_id = $1`,
          [provenanceRuntime.productionRunId],
        )).rowCount,
        1,
      );

      const runtime = activeRuntime;
      if (!runtime) throw new Error("Media runtime fixture disappeared");
      await pool.query(
        `
          UPDATE step_runs
          SET status = 'QUEUED', started_at = NULL,
              finished_at = NULL, error_code = NULL
          WHERE id = $1
        `,
        [runtime.stepRunIds["review.script"]],
      );
      await pool.query(
        `
          UPDATE step_runs
          SET
            status = 'RUNNING',
            attempt_count = attempt_count + 1,
            started_at = now(),
            lease_owner = 'acceptance-worker',
            lease_expires_at = now() + interval '5 minutes'
          WHERE id = $1
        `,
        [runtime.stepRunIds["review.script"]],
      );
      await pool.query(
        `
          UPDATE step_runs
          SET
            status = 'SUCCEEDED',
            output_ref = $2,
            finished_at = now(),
            lease_owner = NULL,
            lease_expires_at = NULL
          WHERE id = $1
        `,
        [runtime.stepRunIds["review.script"], approved.outputRef],
      );

      const voiceProvider = new AcceptanceVoiceProvider();
      const storage = new AcceptanceProductionStorage();
      const mediaRegistrations = createVoiceAssetProductionHandlers({
        pool,
        voiceProvider,
        objectStorage: storage,
        audioQualityProcessor: new AcceptanceAudioQualityProcessor(),
        quotaResolver: {
          resolve: async () => ({
            quotaScopeKey: "acceptance-project",
            quotaPeriod: "2026-08",
            scopeAuthority: "DEDICATED",
          }),
        },
        providerIdentity: {
          providerName: "GOOGLE",
          family: "NEURAL2",
          sku: "FEBD-04B6-769B",
        },
        voiceLimits: {
          maxInputCharacters: 100_000,
          maxAudioBytes: 25_000_000,
          timeoutMs: 60_000,
          leaseDurationMs: 90_000,
        },
        assetPolicy: {
          maximumCatalogVersions: 100,
          rightsUseContext: {
            platform: "YOUTUBE",
            territory: "EU",
            transformations: [],
            attributionApplied: true,
          },
        },
        now: () => new Date("2026-08-23T12:00:00.000Z"),
      });
      const mediaByStep = new Map(
        mediaRegistrations.map((registration) => [
          registration.stepKey,
          registration.handler,
        ]),
      );
      const generateVoice = mediaByStep.get("media.generate_voice");
      const resolveAssets = mediaByStep.get("media.resolve_assets");
      assert.ok(generateVoice && resolveAssets);

      await assert.rejects(
        generateVoice.execute(stepInput("media.generate_voice", {
          productionRunId: "92000000-0000-4000-8000-000000000095",
        })),
        (error: unknown) =>
          error instanceof StepExecutionError &&
          error.code === "EDITORIAL_STEP_INPUT_AUTHORITY_MISMATCH",
      );
      assert.equal(voiceProvider.calls, 0);

      const assetFallback = await resolveAssets.execute(
        stepInput("media.resolve_assets"),
      );
      const assetFallbackReplay = await resolveAssets.execute(
        stepInput("media.resolve_assets"),
      );
      assert.deepEqual(assetFallbackReplay.outputRef, assetFallback.outputRef);
      const fallbackSelections = assetFallback.outputRef["selections"] as
        readonly Record<string, unknown>[];
      assert.ok(fallbackSelections.length > 0);
      assert.ok(
        fallbackSelections.every(
          (selection) => selection["outcome"] === "TEMPLATE_ONLY",
        ),
      );
      const assetSnapshot = await pool.query<{
        content_hash: string;
        evaluated_at: string;
        snapshot_hash: string;
      }>(`
        SELECT
          asset_resolution_content_hash AS content_hash,
          asset_resolution_evaluated_at::text AS evaluated_at,
          asset_resolution_snapshot ->> 'contentHash' AS snapshot_hash
        FROM step_runs
        WHERE id = $1
      `, [runtime.stepRunIds["media.resolve_assets"]]);
      assert.equal(assetSnapshot.rows.length, 1);
      assert.equal(
        assetSnapshot.rows[0]?.content_hash,
        assetFallback.outputRef["contentHash"],
      );
      assert.equal(
        assetSnapshot.rows[0]?.snapshot_hash,
        assetFallback.outputRef["contentHash"],
      );
      assert.ok(assetSnapshot.rows[0]?.evaluated_at);
      await assert.rejects(
        pool.query(
          `UPDATE step_runs
           SET asset_resolution_snapshot = '{}'::jsonb
           WHERE id = $1`,
          [runtime.stepRunIds["media.resolve_assets"]],
        ),
        /StepRun Asset resolution snapshot is immutable/,
      );
      assert.equal(
        (await pool.query<{ content_hash: string }>(
          `SELECT asset_resolution_content_hash AS content_hash
           FROM step_runs WHERE id = $1`,
          [runtime.stepRunIds["media.resolve_assets"]],
        )).rows[0]?.content_hash,
        assetFallback.outputRef["contentHash"],
      );

      const createdVoice = await generateVoice.execute(
        stepInput("media.generate_voice"),
      );
      const reusedVoice = await generateVoice.execute(
        stepInput("media.generate_voice"),
      );
      assert.equal(createdVoice.outputRef["disposition"], "CREATED");
      assert.equal(reusedVoice.outputRef["disposition"], "REUSED");
      assert.equal(voiceProvider.calls, 1);
      assert.equal(storage.objects.size, 1);
      const storedAudio = [...storage.objects.values()][0];
      assert.ok(storedAudio);
      assert.equal(
        storedAudio.sha256,
        createdVoice.outputRef["artifactSha256"],
      );
      assert.equal(
        storedAudio.sizeBytes,
        createdVoice.outputRef["sizeBytes"],
      );

      const ttsEvidence = await pool.query<{
        status: string;
        operation: string;
        attempt_number: string;
        max_attempts: string;
        generation_status: string;
        winner_provider_run_id: string | null;
        provider_run_id: string;
      }>(`
        SELECT
          run.status,
          run.operation,
          run.metadata ->> 'attemptNumber' AS attempt_number,
          run.metadata ->> 'maxAttempts' AS max_attempts,
          generation.status AS generation_status,
          generation.provider_run_id AS winner_provider_run_id,
          run.id AS provider_run_id
        FROM provider_runs AS run
        INNER JOIN audio_master_generations AS generation
          ON generation.id = run.audio_master_generation_id
        WHERE run.provider_type = 'TTS'
      `);
      assert.deepEqual(ttsEvidence.rows, [{
        status: "SUCCEEDED",
        operation: "media.generate_voice",
        attempt_number: "1",
        max_attempts: "1",
        generation_status: "READY",
        winner_provider_run_id: ttsEvidence.rows[0]?.provider_run_id ?? null,
        provider_run_id: ttsEvidence.rows[0]?.provider_run_id,
      }]);

      await pool.query(
        "UPDATE production_runs SET status = 'FAILED' WHERE id = $1",
        [reviewRuntime.productionRunId],
      );
      activeRuntime = await createEditorialRuntimeFixture(pool, "2");
      await assert.rejects(
        retiredPromptNewGeneration.execute(
          stepInput("editorial.generate_script"),
        ),
        (error: unknown) => {
          assert.ok(error instanceof StepExecutionError);
          assert.equal(error.code, "STORY_CONTEXT_PROMPT_NOT_PUBLISHED");
          return true;
        },
      );
      assert.equal(provider.requests.length, 0);

      const evidence = await pool.query<{
        scripts: string;
        provider_runs: string;
      }>(`
        SELECT
          (SELECT count(*)::text FROM script_versions) AS scripts,
          (SELECT count(*)::text FROM provider_runs) AS provider_runs
      `);
      assert.deepEqual(evidence.rows[0], {
        scripts: "1",
        provider_runs: "2",
      });
    } finally {
      try {
        await resetAcceptanceDatabase(pool);
      } finally {
        await pool.end();
      }
    }
  },
);

acceptanceTest(
  "production generation resolves durable lineage before duration drift and never replays uncertain or orphan evidence",
  async () => {
    if (!databaseUrl) {
      throw new Error("DATABASE_URL is required");
    }

    const pool = createDatabasePool({
      connectionString: databaseUrl,
      maxConnections: 6,
    });

    try {
      for (const [index, status] of (
        ["UNKNOWN", "SUCCEEDED", "FAILED"] as const
      ).entries()) {
        const provider = new ObservingProvider();
        const authorities =
          await prepareAcceptanceAuthorities(pool);
        const identity = await canonicalScriptIdentity(
          pool,
          authorities.strategy,
        );
        await persistPriorProviderRun(pool, {
          id: `92000000-0000-4000-8000-00000000001${index}`,
          costId: `92000000-0000-4000-8000-00000000002${index}`,
          status,
          inputHash: identity.inputHash,
          promptVersionId: identity.promptVersionId,
        });
        const registrations =
          createEditorialScriptReviewProductionHandlers({
            pool,
            llmProvider: provider,
            pricingPolicy,
            limits: {
              targetDurationMinutes: 8,
              maxOutputTokens: 4_096,
              timeoutMs: 60_000,
            },
          });
        const generateScript = registrations.find(
          (registration) =>
            registration.stepKey ===
              "editorial.generate_script",
        )?.handler;
        assert.ok(generateScript);

        if (status === "UNKNOWN") {
          await assert.rejects(
            generateScript.execute(
              stepInput("editorial.generate_script", {
                correlationId:
                  "92000000-0000-4000-8000-000000000099",
              }),
            ),
            (error: unknown) => {
              assert.ok(error instanceof StepExecutionError);
              assert.equal(
                error.code,
                "EDITORIAL_STEP_INPUT_AUTHORITY_MISMATCH",
              );
              return true;
            },
          );
          assert.equal(provider.requests.length, 0);
        }

        await assert.rejects(
          generateScript.execute(
            stepInput("editorial.generate_script"),
          ),
          (error: unknown) => {
            assert.ok(error instanceof StepExecutionError);
            assert.equal(
              error.code,
              status === "FAILED"
                ? "EDITORIAL_SCRIPT_INPUT_DRIFT"
                : "EDITORIAL_SCRIPT_PROVIDER_RECONCILIATION_REQUIRED",
            );
            assert.equal(error.classification, "PERMANENT");
            return true;
          },
        );
        assert.equal(
          provider.requests.length,
          0,
          `${status} must not call the provider`,
        );
        const counts = await pool.query<{
          scripts: string;
          provider_runs: string;
        }>(`
          SELECT
            (SELECT count(*)::text FROM script_versions) AS scripts,
            (SELECT count(*)::text FROM provider_runs) AS provider_runs
        `);
        assert.deepEqual(counts.rows[0], {
          scripts: "0",
          provider_runs: "1",
        });
      }
    } finally {
      try {
        await resetAcceptanceDatabase(pool);
      } finally {
        await pool.end();
      }
    }
  },
);

crossIntegrationTest(
  "Core authorization, PostgreSQL recovery, BullMQ, and the registered review.script handler form one safe path",
  async () => {
    if (!databaseUrl || !redisUrl) {
      throw new Error("Cross-integration requires PostgreSQL and Redis.");
    }
    const pool = createDatabasePool({ connectionString: databaseUrl, maxConnections: 8 });
    const connection = parseRedisConnection(redisUrl);
    const queue = new Queue(PRE_S11_STEP_QUEUE_NAME, { connection });
    const events = new QueueEvents(PRE_S11_STEP_QUEUE_NAME, { connection });
    const queueRegistry = new BullMqStepJobQueueRegistry(connection);
    const publisher = new BullMqStepJobRecoveryPublisher(
      queueRegistry,
      {
        admissionCoordinator:
          new PostgresStepJobAdmissionCoordinator(
            pool,
            8,
          ),
        admissionLimit: 64,
      },
    );
    let worker: BullMqPreS11StepWorker | null = null;
    let app: ReturnType<typeof buildApp> | null = null;
    const viewerId = "92000000-0000-4000-8000-000000000301";
    const ownerCredentialId = "92000000-0000-4000-8000-000000000302";
    const viewerCredentialId = "92000000-0000-4000-8000-000000000303";
    const firstAttemptId = "92000000-0000-4000-8000-000000000304";
    const reviewDecisionId = "92000000-0000-4000-8000-000000000305";
    const ownerToken = "cross-integration-owner-token-00000001";
    const viewerToken = "cross-integration-viewer-token-00000001";
    const auth = (token: string) => `Bearer ${token}`;
    const jobCount = async (): Promise<number> => {
      const counts = await queue.getJobCounts(
        "waiting", "active", "delayed", "completed", "failed", "paused",
      );
      return Object.values(counts).reduce((total, value) => total + value, 0);
    };

    try {
      await Promise.all([queue.waitUntilReady(), events.waitUntilReady()]);
      await queue.obliterate({ force: true });
      await prepareAcceptanceAuthorities(pool);
      await seedEditorialDossier({ pool, workspaceId: PILOT_FIXTURES.workspace.id, storyId: PILOT_FIXTURES.story.id,
        actorId: PILOT_FIXTURES.owner.id, correlationId, promptVersionNumber: 1, script: editorialFixtureOutput() });
      const provider = new ObservingProvider();
      const registrations = createEditorialScriptReviewProductionHandlers({
        pool,
        llmProvider: provider,
        pricingPolicy,
        limits: {
          targetDurationMinutes: 7,
          maxOutputTokens: 4_096,
          timeoutMs: 60_000,
        },
      });
      const generateScript = registrations.find(
        (registration) => registration.stepKey === "editorial.generate_script",
      )?.handler;
      assert.ok(generateScript);
      const generated = await generateScript.execute(
        stepInput("editorial.generate_script"),
      );
      const scriptVersionId = String(generated.outputRef["scriptVersionId"]);
      const runtime = activeRuntime;
      if (!runtime) throw new Error("Cross-integration runtime disappeared.");
      const generatedStepRunId = runtime.stepRunIds["editorial.generate_script"]!;
      const reviewStepRunId = runtime.stepRunIds["review.script"]!;
      const reviewInput = stepInput("review.script").stepRun.inputRef;

      await pool.query("UPDATE step_runs SET status = 'QUEUED' WHERE id = $1", [generatedStepRunId]);
      await pool.query(
        `UPDATE step_runs SET status = 'RUNNING', attempt_count = 1,
           lease_owner = 'cross-fixture', lease_expires_at = now() + interval '1 hour',
           started_at = now() WHERE id = $1`,
        [generatedStepRunId],
      );
      await pool.query(
        `UPDATE step_runs SET status = 'SUCCEEDED', output_ref = $2::jsonb,
           finished_at = now(), lease_owner = NULL, lease_expires_at = NULL
         WHERE id = $1`,
        [generatedStepRunId, JSON.stringify(generated.outputRef)],
      );
      await pool.query(
        `UPDATE step_runs SET status = 'QUEUED', max_attempts = 1,
           max_manual_retries = 1, input_ref = $2::jsonb WHERE id = $1`,
        [reviewStepRunId, JSON.stringify(reviewInput)],
      );
      await pool.query(
        `UPDATE step_runs SET status = 'RUNNING', attempt_count = 1,
           lease_owner = 'cross-fixture', lease_expires_at = now() + interval '1 hour',
           started_at = now() WHERE id = $1`,
        [reviewStepRunId],
      );
      await pool.query(
        `UPDATE step_runs SET status = 'FAILED',
           error_code = 'SCRIPT_REVIEW_PENDING',
           error_details = '{"classification":"PERMANENT","retryable":false}'::jsonb,
           finished_at = now(), lease_owner = NULL, lease_expires_at = NULL
         WHERE id = $1`,
        [reviewStepRunId],
      );

      await new SubmitScriptReview(
        new PostgresScriptReviewDecisionRepository(pool),
      ).execute({
        workspaceId: PILOT_FIXTURES.workspace.id,
        scriptVersionId,
        reviewerId: PILOT_FIXTURES.owner.id,
        decision: "APPROVE",
        reason: "Approved for the integrated durable recovery proof.",
        correlationId: runtime.correlationId,
        createId: () => reviewDecisionId,
      });

      const idempotencyKey = `workflow:${runtime.workflowRunId}:step:review.script`;
      const firstPayload = createStepJobV1({
        queueName: PRE_S11_STEP_QUEUE_NAME,
        jobType: "review.script",
        stepKey: "review.script",
        workspaceId: PILOT_FIXTURES.workspace.id,
        workflowRunId: runtime.workflowRunId,
        stepRunId: reviewStepRunId,
        resourceId: PILOT_FIXTURES.story.id,
        idempotencyKey,
        attemptNumber: 1,
        correlationId: runtime.correlationId,
      });
      const firstJobId = firstPayload.jobId;
      await pool.query(
        `INSERT INTO job_attempts (
           id, step_run_id, job_id, queue_name, attempt_number, worker_id,
           status, started_at, finished_at, error_code, recovery_policy, job_payload
         ) VALUES ($1,$2,$3,$4,1,'cross-fixture','FAILED',now(),now(),
           'SCRIPT_REVIEW_PENDING','AUTOMATIC',$5::jsonb)`,
        [firstAttemptId, reviewStepRunId, firstJobId, PRE_S11_STEP_QUEUE_NAME,
          JSON.stringify(firstPayload)],
      );
      await pool.query(
        `INSERT INTO users (id, email, display_name, status)
         VALUES ($1,'cross-viewer@example.invalid','Cross Viewer','ACTIVE')`,
        [viewerId],
      );
      await pool.query(
        `INSERT INTO workspace_memberships (workspace_id, user_id, role)
         VALUES ($1,$2,'VIEWER')`,
        [PILOT_FIXTURES.workspace.id, viewerId],
      );
      for (const [id, userId, token, label] of [
        [ownerCredentialId, PILOT_FIXTURES.owner.id, ownerToken, "cross owner"],
        [viewerCredentialId, viewerId, viewerToken, "cross viewer"],
      ] as const) {
        await pool.query(
          `INSERT INTO api_credentials (id, user_id, token_hash, label)
           VALUES ($1,$2,$3,$4)`,
          [id, userId, createHash("sha256").update(token, "utf8").digest("hex"), label],
        );
      }

      const version = Number((await pool.query<{ version: number }>(
        "SELECT version FROM step_runs WHERE id = $1", [reviewStepRunId],
      )).rows[0]!.version);
      app = buildApp({
        logger: false,
        apiActorRepository: new PostgresApiActorRepository(pool),
        workflowDeadLetterRepository: new PostgresWorkflowDeadLetterRepository(pool),
      });
      const retryUrl =
        `/api/v1/workflows/${runtime.workflowRunId}/steps/${reviewStepRunId}/retry`;
      const payload = {
        workspaceId: PILOT_FIXTURES.workspace.id,
        expectedVersion: version,
        reason: "Replay the exact approved review authority.",
      };

      const unauthorized = await app.inject({
        method: "POST",
        url: retryUrl,
        headers: {
          authorization: auth(viewerToken),
          "x-correlation-id": runtime.correlationId,
        },
        payload,
      });
      assert.equal(unauthorized.statusCode, 403);
      assert.equal((await pool.query(
        "SELECT 1 FROM job_attempts WHERE step_run_id = $1", [reviewStepRunId],
      )).rowCount, 1);
      assert.equal(await jobCount(), 0);

      const authorized = await app.inject({
        method: "POST",
        url: retryUrl,
        headers: {
          authorization: auth(ownerToken),
          "x-correlation-id": runtime.correlationId,
        },
        payload,
      });
      assert.equal(authorized.statusCode, 200, authorized.body);
      assert.equal(authorized.json().status, "QUEUED");
      assert.equal((await pool.query(
        "SELECT 1 FROM job_attempts WHERE step_run_id = $1", [reviewStepRunId],
      )).rowCount, 2);
      assert.equal(await jobCount(), 0, "Core mutates PostgreSQL but never publishes directly");

      const audit = await pool.query<{
        actor_id: string;
        correlation_id: string;
      }>(
        `SELECT actor_id, correlation_id::text AS correlation_id
         FROM audit_logs WHERE action = 'STEP_RETRY_REQUESTED'
           AND resource_id = $1`,
        [reviewStepRunId],
      );
      assert.deepEqual(audit.rows, [{
        actor_id: PILOT_FIXTURES.owner.id,
        correlation_id: runtime.correlationId,
      }]);

      const reconstructible = await new PostgresStepJobRecoveryRepository(pool)
        .listReconstructible({ now: new Date(), batchSize: 10 });
      const recovered = reconstructible.find(
        (candidate) => candidate.jobPayload["stepRunId"] === reviewStepRunId,
      );
      assert.ok(recovered);
      await publisher.publish(recovered);
      assert.equal(await jobCount(), 1);

      worker = new BullMqPreS11StepWorker(
        new StepJobHandlerRegistry(registrations),
        new ExecuteStepJobFactory(new PostgresStepWorkerRepository(pool), {
          leaseDurationMs: 30_000,
          heartbeatIntervalMs: 10_000,
        }),
        {
          connection,
          concurrency: 1,
          workerId: "cross-production-review-worker",
        },
      );
      assert.equal(worker.isStarted(), false);
      const queuedJob = await queue.getJob(recovered.jobId);
      assert.ok(queuedJob);
      await worker.start();
      const result = await queuedJob.waitUntilFinished(events, 10_000);
      assert.equal(result.outcome, "SUCCEEDED");
      assert.equal(result.outputRef.status, "APPROVED");
      assert.equal(result.outputRef.scriptVersionId, scriptVersionId);

      const durable = await pool.query<{
        step_status: string;
        attempt_count: number;
        manual_retry_count: number;
        attempt_status: string;
        attempt_number: number;
      }>(
        `SELECT step.status AS step_status, step.attempt_count,
                step.manual_retry_count, attempt.status AS attempt_status,
                attempt.attempt_number
         FROM step_runs AS step
         JOIN job_attempts AS attempt ON attempt.step_run_id = step.id
         WHERE step.id = $1 AND attempt.attempt_number = 2`,
        [reviewStepRunId],
      );
      assert.deepEqual(durable.rows, [{
        step_status: "SUCCEEDED",
        attempt_count: 2,
        manual_retry_count: 1,
        attempt_status: "COMPLETED",
        attempt_number: 2,
      }]);
    } finally {
      await worker?.close().catch(() => undefined);
      await app?.close().catch(() => undefined);
      await publisher.close().catch(() => undefined);
      await queue.obliterate({ force: true }).catch(() => undefined);
      await events.close().catch(() => undefined);
      await queue.close().catch(() => undefined);
      try {
        await resetAcceptanceDatabase(pool);
      } finally {
        await pool.end();
      }
    }
  },
);
