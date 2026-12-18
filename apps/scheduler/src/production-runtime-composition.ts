import {
  FfmpegAudioQualityProcessor,
} from "@mediapilot/audio-ffmpeg";
import {
  assetCatalogMaximumVersionsV1,
  LLMProviderError,
  type LLMProvider,
  type ProductionObjectStorage,
  type TTSQuotaAllocationResolver,
} from "@mediapilot/application";
import {
  PostgresQualityPolicyProvenanceMaterializer,
  PostgresQualityRunPolicyAuthorityRepository,
  PostgresGoogleReadinessBudget,
} from "@mediapilot/db";
import {
  OpenAILLMProvider,
  openAILogicalModel,
  openAIProviderName,
} from "@mediapilot/llm-openai";
import {
  S3ProductionObjectStorage,
  createS3ProductionObjectStorageConfig,
} from "@mediapilot/object-storage-s3";
import {
  SegmentedGoogleVoiceProvider,
  googleVoiceProviderName,
} from "@mediapilot/voice-google";

import type { StepJobHandlerRegistration } from "./bullmq/bullmq-pre-s11-step-worker.js";
import {
  productionScriptPromptVersionNumberV6,
} from "./handlers/production-script-prompt-authority.js";
import {
  withOpenAIScriptTokenBudgetGuard,
} from "./handlers/openai-script-budget-guard.js";
import { createPreS11ProductionWorkerHandlers } from "./handlers/pre-s11-production-worker-composition.js";
import { NativePiperSiwisRunner } from "./handlers/native-piper-siwis-runner.js";
import { NativeSupertonicF1Runner } from "./handlers/native-supertonic-f1-runner.js";
import type { ProductionRuntimeConfig } from "./production-runtime-config.js";
import { InstrumentedProductionObjectStorage } from "./operations/instrumented-production-object-storage.js";
import type { RuntimeMetrics } from "./operations/runtime-metrics.js";
import type { RuntimeDependencyCheck } from "./operations/runtime-readiness-server.js";
import { createGoogleReadinessProviders } from "./operations/google-readiness-provider.js";

type DatabasePool = Parameters<typeof createPreS11ProductionWorkerHandlers>[0]["editorial"]["pool"];

export interface ProductionRuntimeComposition {
  readonly handlers: readonly StepJobHandlerRegistration[];
  readonly storage: ProductionObjectStorage;
  readonly providerReadinessChecks: readonly RuntimeDependencyCheck[];
}

function currentUtcMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

export function createProductionRuntimeComposition(
  pool: DatabasePool,
  config: ProductionRuntimeConfig,
  metrics?: RuntimeMetrics,
): ProductionRuntimeComposition {
  if (
    config.llmPricingPolicy.provider !== openAIProviderName ||
    config.llmPricingPolicy.model !== openAILogicalModel
  ) {
    throw new Error(
      "The configured LLM pricing policy does not match the production OpenAI adapter.",
    );
  }

  const providerStorage = new S3ProductionObjectStorage({
    config: createS3ProductionObjectStorageConfig({
      endpoint: config.s3.endpoint,
      region: config.s3.region,
      bucket: config.s3.bucket,
      accessKeyId: config.s3.accessKeyId,
      secretAccessKey: config.s3.secretAccessKey,
      forcePathStyle: config.s3.forcePathStyle,
      keyPrefix: config.s3.keyPrefix,
    }),
  });
  const storage = metrics === undefined
    ? providerStorage
    : new InstrumentedProductionObjectStorage(providerStorage, metrics);
  const llm = (config.editorialFallbackMaximumMinor ?? 0) > 0 ? new OpenAILLMProvider({
    apiKey: config.openAIApiKey,
    reasoningEffort: "low",
    textVerbosity: "medium",
  }) : null;
  const scriptLlm: LLMProvider = llm === null ? { async generate() {
    throw new LLMProviderError({ classification:"PERMANENT",code:"EDITORIAL_FALLBACK_NOT_AUTHORIZED",message:"OpenAI editorial fallback is disabled." });
  } } : withOpenAIScriptTokenBudgetGuard(llm);
  const { voiceProvider: googleVoice, readiness: googleReadiness } = createGoogleReadinessProviders(
    new PostgresGoogleReadinessBudget(pool),
    { credentialsFilePath: config.googleApplicationCredentialsPath,
      ...(config.googleQuotaProjectId === undefined ? {} : { quotaProjectId: config.googleQuotaProjectId }) },
  );
  const voice = new SegmentedGoogleVoiceProvider(googleVoice);
  const quotaResolver: TTSQuotaAllocationResolver = Object.freeze({
    async resolve() {
      return Object.freeze({
        quotaScopeKey: config.ttsQuotaScopeKey,
        quotaPeriod: currentUtcMonth(),
        scopeAuthority: config.ttsQuotaScopeAuthority,
      });
    },
  });
  const temporary = { temporaryRoot: config.temporaryRoot };
  const handlers = createPreS11ProductionWorkerHandlers({
    editorial: {
      pool,
      llmProvider: scriptLlm,
      pricingPolicy: config.llmPricingPolicy,
      editorialFallbackPolicy: { maximumMinor: config.editorialFallbackMaximumMinor ?? 0, currency: config.llmPricingPolicy.currency },
      scriptPromptVersionNumber:
        productionScriptPromptVersionNumberV6,
      limits: {
        targetDurationMinutes: 8,
        maxOutputTokens: 8_192,
        timeoutMs: 120_000,
      },
    },
    voiceAssets: {
      pool,
      voiceProvider: voice,
      ...(config.piperModelDirectory === undefined ? {} : { piperRunner: new NativePiperSiwisRunner({
        pythonPath: "/opt/mediapilot/piper/venv/bin/python", ffmpegPath: "/usr/bin/ffmpeg", modelDirectory: config.piperModelDirectory,
      }) }),
      ...(config.supertonicModelDirectory === undefined ? {} : { supertonicRunner: new NativeSupertonicF1Runner({
        pythonPath: "/opt/mediapilot/supertonic/venv/bin/python", ffmpegPath: "/usr/bin/ffmpeg",
        modelDirectory: config.supertonicModelDirectory,
      }) }),
      objectStorage: storage,
      audioQualityProcessor: new FfmpegAudioQualityProcessor({
        ffmpegPath: "ffmpeg",
        ...temporary,
      }),
      quotaResolver,
      providerIdentity: {
        providerName: googleVoiceProviderName,
        family: "NEURAL2",
        sku: "FEBD-04B6-769B",
      },
      voiceLimits: {
        maxInputCharacters: 128_000,
        // Twelve minutes of 24 kHz mono PCM plus WAV framing.
        maxAudioBytes: 33 * 1_024 * 1_024,
        timeoutMs: 120_000,
        leaseDurationMs: 600_000,
      },
      assetPolicy: {
        maximumCatalogVersions: assetCatalogMaximumVersionsV1,
        rightsUseContext: {
          platform: "YOUTUBE",
          territory: config.assetTerritory,
          transformations: config.assetTransformations,
          attributionApplied: config.assetAttributionApplied,
        },
      },
    },
    render: {
      pool,
      storage,
      ...temporary,
    },
    qcThumbnailReview: {
      pool,
      storage,
      qualityPolicyMaterializer:
        new PostgresQualityPolicyProvenanceMaterializer(pool),
      qualityPolicyAuthorities:
        new PostgresQualityRunPolicyAuthorityRepository(pool),
      ...temporary,
    },
  });
  return Object.freeze({
    handlers,
    storage,
    providerReadinessChecks: Object.freeze([
      Object.freeze({ name:"editorial-dossier-authority", async check() {
        const result=await pool.query(`SELECT to_regclass('editorial_dossiers') AS dossiers,
          to_regclass('editorial_generation_claims') AS claims,to_regclass('editorial_fallback_authorizations') AS authorizations`);
        const row=result.rows[0];
        if(!row?.dossiers||!row.claims||!row.authorizations)throw new Error("Editorial dossier authority migration is unavailable.");
      } }),
      ...(llm === null ? [] : [Object.freeze({ name:"openai",async check(){await llm.checkReadiness(5_000);} })]),
      Object.freeze({
        name: "google-tts",
        async check() { await googleReadiness.check(); },
      }),
    ]),
  });
}
