import {
  createAudioMasterGenerationKey,
} from "../audio-master/audio-master-identity.js";
import type {
  GoogleSsmlBillingPolicyV1,
} from "../tts/google-ssml-billing-policy.js";
import type {
  TtsPricingPolicyV1,
} from "../tts/tts-pricing-policy.js";
import type {
  TtsQuotaPolicyV1,
} from "../tts/tts-quota-policy.js";
import type {
  TTSProviderBillingIdentity,
  TTSProviderRunRecorder,
  TTSQuotaAllocationContext,
} from "../provider-run/tts-provider-run-recorder.js";
import type {
  VoiceProvider,
  VoiceSynthesisRequest,
  VoiceSynthesisResult,
} from "../voice/voice-provider.js";
import {
  VoiceProviderError,
} from "../voice/voice-provider-error.js";

export interface TTSGenerationRuntimeAuthority {
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly generationId: string;
  readonly generationKey: string;
  readonly correlationId: string;
  readonly scriptVersionId: string;
  readonly voiceConfigVersion: string;
  readonly voiceConfigHash: string;
  readonly ssmlHash: string;
}

export interface FindTTSGenerationRuntimeAuthorityInput {
  readonly generationKey: string;
  readonly correlationId: string;
  readonly scriptVersionId: string;
  readonly voiceConfigVersion: string;
  readonly ssmlHash: string;
}

export interface TTSGenerationRuntimeAuthorityReader {
  findForSynthesis(
    input: FindTTSGenerationRuntimeAuthorityInput,
  ): Promise<TTSGenerationRuntimeAuthority | null>;
}

export interface TTSQuotaAllocationResolver {
  resolve(
    input: Readonly<{
      authority: TTSGenerationRuntimeAuthority;
      request: VoiceSynthesisRequest;
    }>,
  ): Promise<TTSQuotaAllocationContext>;
}

export interface RecordedTTSVoiceProviderOptions {
  readonly providerIdentity: TTSProviderBillingIdentity;
  readonly billingPolicy: GoogleSsmlBillingPolicyV1;
  readonly pricingPolicy: TtsPricingPolicyV1;
  readonly quotaPolicy: TtsQuotaPolicyV1;
}

function authorityUnavailable(): never {
  throw new VoiceProviderError({
    classification: "VALIDATION",
    code: "TTS_GENERATION_AUTHORITY_UNAVAILABLE",
    message:
      "The durable Audio Master generation authority is unavailable for TTS execution.",
  });
}

/**
 * Adapts the existing measured TTS ProviderRun authority to the provider-neutral
 * AudioMaster port. Runtime scope is resolved from PostgreSQL after the
 * AudioMaster generation has been acquired; no StepRun input copy is trusted.
 */
export class RecordedTTSVoiceProvider implements VoiceProvider {
  public constructor(
    private readonly recorder:
      Pick<TTSProviderRunRecorder, "execute">,
    private readonly authorities:
      TTSGenerationRuntimeAuthorityReader,
    private readonly quota:
      TTSQuotaAllocationResolver,
    private readonly options:
      RecordedTTSVoiceProviderOptions,
  ) {}

  public async synthesize(
    request: VoiceSynthesisRequest,
  ): Promise<VoiceSynthesisResult> {
    const generationKey = createAudioMasterGenerationKey({
      scriptVersionId: request.trace.scriptVersionId,
      voiceConfigVersion:
        request.trace.voiceConfigVersion,
      ssmlHash: request.trace.inputHash,
      ...(request.trace.productionRunId === undefined ? {} : {productionRunId:request.trace.productionRunId}),
    });
    const authority = await this.authorities.findForSynthesis({
      generationKey,
      correlationId: request.trace.correlationId,
      scriptVersionId: request.trace.scriptVersionId,
      voiceConfigVersion:
        request.trace.voiceConfigVersion,
      ssmlHash: request.trace.inputHash,
    });
    if (
      authority === null ||
      authority.generationKey !== generationKey ||
      authority.correlationId !== request.trace.correlationId ||
      authority.scriptVersionId !==
        request.trace.scriptVersionId ||
      authority.voiceConfigVersion !==
        request.trace.voiceConfigVersion ||
      authority.ssmlHash !== request.trace.inputHash
      || (request.trace.productionRunId !== undefined && authority.productionRunId !== request.trace.productionRunId)
    ) {
      return authorityUnavailable();
    }
    const quota = await this.quota.resolve({ authority, request });
    const measured = await this.recorder.execute({
      workspaceId: authority.workspaceId,
      productionRunId: authority.productionRunId,
      generationId: authority.generationId,
      voiceConfigHash: authority.voiceConfigHash,
      request,
      providerIdentity: this.options.providerIdentity,
      billingPolicy: this.options.billingPolicy,
      pricingPolicy: this.options.pricingPolicy,
      quotaPolicy: this.options.quotaPolicy,
      quota,
    });
    return measured.result;
  }
}
