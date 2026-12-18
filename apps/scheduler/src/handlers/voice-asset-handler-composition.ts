import {
  GenerateAudioMaster,
  assetCatalogMaximumVersionsV1,
  ProductionGenerateVoiceStepHandler,
  ProductionObjectStorageByteAdapter,
  ProductionResolveAssetsStepHandler,
  RecordedTTSVoiceProvider,
  ResolveApprovedStoryAuthorities,
  StepExecutionError,
  TTSProviderRunRecorder,
  officialFrenchMvpVoiceProfileKey,
  officialGoogleNeural2SsmlBillingPolicyV1,
  officialGoogleNeural2TtsPricingPolicyV1,
  officialGoogleNeural2TtsQuotaPolicyV1,
  supertonicF1QualificationV1,
  productionGenerateVoiceStepKey,
  productionResolveAssetsStepKey,
  type AudioQualityProcessor,
  type GoogleSsmlBillingPolicyV1,
  type ProductionGenerateVoiceLimits,
  type ProductionObjectStorage,
  type ResolveAssetsProductionPolicy,
  type TTSProviderBillingIdentity,
  type TTSQuotaAllocationResolver,
  type TtsPricingPolicyV1,
  type TtsQuotaPolicyV1,
  type VoiceProvider,
} from "@mediapilot/application";
import {
  PostgresApprovedScriptForAudioReader,
  PostgresAssetCatalogRepository,
  PostgresAssetResolutionSnapshotRepository,
  PostgresAudioMasterRepository,
  PostgresEditorialRuntimeAuthorityReader,
  PostgresProductionApprovedScriptAuthorityReader,
  PostgresProductionTTSProviderRunReader,
  PostgresPiperProviderRunRepository,
  PostgresNativeVoiceProviderRunRepository,
  PostgresStoryRepository,
  PostgresStrategyVersionRepository,
  PostgresTTSGenerationRuntimeAuthorityReader,
  PostgresTTSProviderRunRepository,
  PostgresTemplateVersionAuthorityRepository,
  nativePiperProviderName,
  nativeSupertonicProviderName,
  readNativeProductionStartQualification,
  readProductionVoiceProfileKey,
} from "@mediapilot/db";

import type {
  StepJobHandlerRegistration,
} from "../bullmq/bullmq-pre-s11-step-worker.js";
import { PiperSiwisVoiceProvider, piperSiwisQualificationVoiceConfigV1 } from "./piper-siwis-voice-provider.js";
import { NativePiperSiwisRunner } from "./native-piper-siwis-runner.js";
import { RecordedNativeVoiceProvider, RecordedPiperVoiceProvider } from "./recorded-piper-voice-provider.js";
import { SupertonicF1VoiceProvider } from "./supertonic-f1-voice-provider.js";
import { SupertonicVoiceCheckpoint } from "./supertonic-voice-checkpoint.js";
import type { NativeSupertonicF1Runner } from "./native-supertonic-f1-runner.js";

type MediaDatabasePool =
  ConstructorParameters<typeof PostgresStoryRepository>[0];

export interface CreateVoiceAssetProductionHandlersInput {
  readonly pool: MediaDatabasePool;
  readonly voiceProvider: VoiceProvider;
  readonly piperRunner?: Pick<NativePiperSiwisRunner, "render">;
  readonly supertonicRunner?: Pick<NativeSupertonicF1Runner, "render">;
  readonly objectStorage: ProductionObjectStorage;
  readonly audioQualityProcessor: AudioQualityProcessor;
  readonly quotaResolver: TTSQuotaAllocationResolver;
  readonly providerIdentity: TTSProviderBillingIdentity;
  readonly voiceLimits: ProductionGenerateVoiceLimits;
  readonly assetPolicy: ResolveAssetsProductionPolicy;
  readonly billingPolicy?: GoogleSsmlBillingPolicyV1;
  readonly pricingPolicy?: TtsPricingPolicyV1;
  readonly quotaPolicy?: TtsQuotaPolicyV1;
  readonly now?: () => Date;
}

function positiveInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive safe integer.`);
  }
}

/**
 * Production composition owned by S10BIS-012 only. The returned two-handler
 * subset remains inactive until all ten PRE-S11 handlers exist and the exact
 * registry guard accepts the complete set.
 */
export function createVoiceAssetProductionHandlers(
  input: CreateVoiceAssetProductionHandlersInput,
): readonly StepJobHandlerRegistration[] {
  positiveInteger(
    "voiceLimits.maxInputCharacters",
    input.voiceLimits.maxInputCharacters,
  );
  if (
    input.assetPolicy.maximumCatalogVersions >
    assetCatalogMaximumVersionsV1
  ) {
    throw new Error(
      `assetPolicy.maximumCatalogVersions must not exceed ${assetCatalogMaximumVersionsV1}.`,
    );
  }
  positiveInteger(
    "voiceLimits.maxAudioBytes",
    input.voiceLimits.maxAudioBytes,
  );
  positiveInteger(
    "voiceLimits.timeoutMs",
    input.voiceLimits.timeoutMs,
  );
  positiveInteger(
    "voiceLimits.leaseDurationMs",
    input.voiceLimits.leaseDurationMs,
  );
  positiveInteger(
    "assetPolicy.maximumCatalogVersions",
    input.assetPolicy.maximumCatalogVersions,
  );
  if (input.providerIdentity.providerName.trim() === "") {
    throw new Error("providerIdentity.providerName must not be blank.");
  }

  const runtimeAuthorities =
    new PostgresEditorialRuntimeAuthorityReader(input.pool);
  const authorities = new ResolveApprovedStoryAuthorities(
    runtimeAuthorities,
    new PostgresStoryRepository(input.pool),
    new PostgresStrategyVersionRepository(input.pool),
    new PostgresTemplateVersionAuthorityRepository(input.pool),
  );
  const scripts =
    new PostgresProductionApprovedScriptAuthorityReader(input.pool);
  const recordedProvider = new RecordedTTSVoiceProvider(
    new TTSProviderRunRecorder(
      new PostgresTTSProviderRunRepository(input.pool),
      input.voiceProvider,
      input.now === undefined ? {} : { now: input.now },
    ),
    new PostgresTTSGenerationRuntimeAuthorityReader(input.pool),
    input.quotaResolver,
    {
      providerIdentity: input.providerIdentity,
      billingPolicy:
        input.billingPolicy ??
        officialGoogleNeural2SsmlBillingPolicyV1,
      pricingPolicy:
        input.pricingPolicy ??
        officialGoogleNeural2TtsPricingPolicyV1,
      quotaPolicy:
        input.quotaPolicy ??
        officialGoogleNeural2TtsQuotaPolicyV1,
    },
  );
  const audioScripts = new PostgresApprovedScriptForAudioReader(input.pool);
  const audioMasters = new PostgresAudioMasterRepository(input.pool);
  const audioStorage = new ProductionObjectStorageByteAdapter(input.objectStorage);
  const generateAudioMaster = new GenerateAudioMaster(
    audioScripts,
    audioMasters,
    audioStorage,
    recordedProvider,
    input.audioQualityProcessor,
    input.now === undefined ? {} : { now: input.now },
  );
  const piperReceipts = new PostgresPiperProviderRunRepository(input.pool);
  const supertonicReceipts = new PostgresNativeVoiceProviderRunRepository(input.pool, nativeSupertonicProviderName);

  return Object.freeze([
    Object.freeze({
      jobType: productionGenerateVoiceStepKey,
      stepKey: productionGenerateVoiceStepKey,
      handler: new ProductionGenerateVoiceStepHandler(
        authorities,
        scripts,
        new PostgresProductionTTSProviderRunReader(input.pool),
        generateAudioMaster,
        input.providerIdentity.providerName,
        input.voiceLimits,
        async (scope) => {
          const qualification = await readNativeProductionStartQualification(input.pool, scope);
          if (qualification?.use === "COMMERCIAL_NARRATION") {
            const runner = input.supertonicRunner;
            if (!runner) throw new StepExecutionError({ classification: "PERMANENT", code: "SUPERTONIC_RUNTIME_UNCONFIGURED",
              message: "The frozen Supertonic profile requires a configured local runtime." });
            const { productionRunId, startAuthorizationHash: _authorizationHash, ...selection } = qualification;
            const checkpoint = new SupertonicVoiceCheckpoint(input.objectStorage, supertonicReceipts, scope);
            const provider = new SupertonicF1VoiceProvider({
              authorize: async request => request.trace.productionRunId === productionRunId
                && request.trace.voiceConfigVersion === selection.voiceConfigVersion,
              render: request => runner.render(request),
            });
            return { providerName: nativeSupertonicProviderName,
              limits: { ...input.voiceLimits, maxInputCharacters: 40_000, timeoutMs: 900_000, leaseDurationMs: 1_200_000 },
              generateAudioMaster: new GenerateAudioMaster(
                audioScripts, audioMasters, audioStorage,
                new RecordedNativeVoiceProvider(provider, supertonicReceipts, scope, "SUPERTONIC", checkpoint),
                input.audioQualityProcessor, { ...(input.now === undefined ? {} : { now: input.now }),
                  supertonicQualification: { selection, productionRunId },
                  readSupertonicCheckpoint: (receiptId,request)=>checkpoint.read(receiptId,request) },
              ) };
          }
          if (qualification?.use === "INTERNAL_QUALIFICATION") {
            const runner = input.piperRunner;
            if (!runner) throw new StepExecutionError({ classification: "PERMANENT", code: "PIPER_RUNTIME_UNCONFIGURED",
              message: "The frozen Piper profile requires a configured local runtime." });
            const provider = new PiperSiwisVoiceProvider({
              qualification: async productionRunId => productionRunId === scope.productionRunId ? qualification : null,
              render: request => runner.render(request),
            });
            const { productionRunId, startAuthorizationHash: _authorizationHash, ...selection } = qualification;
            return { providerName: nativePiperProviderName, generateAudioMaster: new GenerateAudioMaster(
              audioScripts, audioMasters, audioStorage, new RecordedPiperVoiceProvider(provider, piperReceipts, scope),
              input.audioQualityProcessor, { ...(input.now === undefined ? {} : { now: input.now }),
                internalPiperQualification: { selection, productionRunId } },
            ) };
          }
          const profileKey = await readProductionVoiceProfileKey(input.pool, scope.workspaceId, scope.channelProfileId).catch(() => {
            throw new StepExecutionError({
              classification: "TRANSIENT",
              code: "PRODUCTION_VOICE_PROFILE_UNAVAILABLE",
              message: "The channel voice profile could not be read.",
            });
          });
          if (profileKey === null || profileKey === officialFrenchMvpVoiceProfileKey) return;
          if (profileKey === piperSiwisQualificationVoiceConfigV1.profileKey) {
            throw new StepExecutionError({
              classification: "PERMANENT",
              code: "PRODUCTION_PIPER_ADMISSION_REQUIRED",
              message: "Piper requires durable internal qualification and AudioMaster admission for this production.",
            });
          }
          if (profileKey === supertonicF1QualificationV1.profileKey) {
            throw new StepExecutionError({ classification: "PERMANENT", code: "PRODUCTION_SUPERTONIC_ADMISSION_REQUIRED",
              message: "Supertonic requires its exact frozen production start authority." });
          }
          throw new StepExecutionError({
            classification: "PERMANENT",
            code: "PRODUCTION_VOICE_PROFILE_UNSUPPORTED",
            message: "The channel voice profile has no admitted production provider.",
          });
        },
      ),
    }),
    Object.freeze({
      jobType: productionResolveAssetsStepKey,
      stepKey: productionResolveAssetsStepKey,
      handler: new ProductionResolveAssetsStepHandler(
        authorities,
        scripts,
        new PostgresAssetCatalogRepository(input.pool),
        new PostgresAssetResolutionSnapshotRepository(input.pool),
        input.assetPolicy,
        input.now,
      ),
    }),
  ]);
}
