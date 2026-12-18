import { createHash } from "node:crypto";

import {
  assessAudioQuality,
  officialNarrationAudioQualityPolicyV1,
  publishAudioQualityPolicyV1,
  type ArtifactMetadata,
  type AudioQualityAssessment,
  type AudioQualityPolicyV1,
} from "@mediapilot/domain";

import {
  createApprovedScriptForAudio,
  type ApprovedScriptForAudio,
  type ApprovedScriptForAudioReader,
} from "./approved-script-for-audio.reader.js";
import {
  AudioMasterError,
  type AudioMasterErrorCode,
} from "./audio-master-errors.js";
import {
  prepareAudioMasterManifest,
} from "./audio-master-manifest.js";
import type {
  AudioMasterArtifactEvidenceRecord,
  AudioMasterGenerationRecord,
  AudioQualityAssessmentEvidenceRecord,
  NarrativeTimingEvidenceRecord,
  AudioMasterRepository,
} from "./audio-master.repository.js";
import {
  AudioQualityPersistenceError,
  NarrativeTimingPersistenceError,
} from "./audio-master.repository.js";
import {
  buildAudioMasterSsml,
} from "./audio-master-ssml.js";
import {
  inspectPcmS16leWav,
} from "./pcm-wav.js";
import {
  createObjectStoragePutIfAbsentRequest,
  objectStorageObjectMatches,
  type ObjectStorage,
  type ObjectStorageHeadResult,
  type ObjectStoragePutIfAbsentRequest,
} from "../object-storage/object-storage.js";
import {
  officialFrenchMvpVoiceConfigV1,
} from "../voice/official-french-voice-config-v1.js";
import { isPiperSiwisQualificationV1, piperSiwisAudioMasterVoiceConfigV1, type PiperSiwisQualificationV1 }
  from "../voice/piper-siwis-qualification.js";
import { isSupertonicF1QualificationV1, supertonicF1AudioMasterVoiceConfigV1, type SupertonicF1QualificationV1 }
  from "../voice/supertonic-f1-qualification.js";
import {
  rehydratePublishedVoiceConfigVersion,
  toVoiceSynthesisConfig,
  type PublishedVoiceConfigVersion,
} from "../voice/voice-config-version.js";
import {
  createVoiceSynthesisRequest,
  createVoiceSynthesisResult,
  type VoiceProvider,
  type VoiceSynthesisRequest,
  type VoiceSynthesisResult,
} from "../voice/voice-provider.js";
import {
  VoiceProviderError,
} from "../voice/voice-provider-error.js";
import {
  prepareAudioQualityManifest,
} from "../audio-quality/audio-quality-manifest.js";
import {
  AudioProcessingError,
  type AudioProcessingLimits,
  type AudioQualityProcessor,
  type NormalizeAudioQualityResult,
} from "../audio-quality/audio-quality-processor.js";
import {
  narrativeTimingEstimationAlgorithmVersion,
  narrativeTimingMapperVersion,
  narrativeTimingSchemaVersion,
  NarrativeTimingError,
  prepareNarrativeTiming,
  type PreparedNarrativeTiming,
} from "../narrative-timing/narrative-timing.js";

export const audioMasterExpectedChannels = 1;

export const generateAudioMasterErrorCodes =
  Object.freeze([
    "AUDIO_MASTER_SCRIPT_NOT_APPROVED",
    "AUDIO_MASTER_BUSY",
    "AUDIO_MASTER_GENERATION_INVALID",
    "AUDIO_MASTER_PROVIDER_TRANSIENT",
    "AUDIO_MASTER_PROVIDER_FAILED",
    "AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT",
    "AUDIO_MASTER_PROVIDER_RESULT_INVALID",
    "AUDIO_MASTER_READY_OBJECT_MISSING",
    "AUDIO_MASTER_OBJECT_DIVERGENT",
    "AUDIO_MASTER_RECONCILIATION_REQUIRED",
    "AUDIO_MASTER_STORAGE_UNKNOWN_RESULT",
    "AUDIO_MASTER_FINALIZATION_FAILED",
    "NARRATIVE_TIMING_AUDIO_TOO_SHORT",
    "NARRATIVE_TIMING_INVALID",
    "NARRATIVE_TIMING_DIVERGENT",
    "NARRATIVE_TIMING_RECONCILIATION_FAILED",
    "AUDIO_QUALITY_ASSESSMENT_MISSING",
    "AUDIO_QUALITY_ASSESSMENT_DIVERGENT",
    "AUDIO_QUALITY_POLICY_INVALID",
    "AUDIO_QUALITY_PROCESS_TRANSIENT",
    "AUDIO_QUALITY_PROCESS_FAILED",
    "AUDIO_QUALITY_CLIPPING",
    "AUDIO_QUALITY_TRUE_PEAK_EXCESSIVE",
    "AUDIO_QUALITY_LOUDNESS_INVALID",
    "AUDIO_QUALITY_SILENCE_EXCESSIVE",
    "AUDIO_QUALITY_DURATION_DIVERGENT",
    "AUDIO_QUALITY_FAILED",
    "AUDIO_QUALITY_FINALIZATION_FAILED",
  ] as const);

export type GenerateAudioMasterSpecificErrorCode =
  (typeof generateAudioMasterErrorCodes)[number];

export type GenerateAudioMasterErrorCode =
  | AudioMasterErrorCode
  | GenerateAudioMasterSpecificErrorCode;

export class GenerateAudioMasterError extends Error {
  public readonly code: GenerateAudioMasterErrorCode;
  public readonly retryable: boolean;
  public readonly reconcileBeforeReplay: boolean;
  public readonly retryAfterMs?: number;

  public constructor(input: Readonly<{
    code: GenerateAudioMasterErrorCode;
    message: string;
    retryable?: boolean;
    reconcileBeforeReplay?: boolean;
    retryAfterMs?: number;
  }>) {
    super(input.message);
    this.name = "GenerateAudioMasterError";
    this.code = input.code;
    this.retryable = input.retryable ?? false;
    this.reconcileBeforeReplay =
      input.reconcileBeforeReplay ?? false;

    if (input.retryAfterMs !== undefined) {
      this.retryAfterMs = input.retryAfterMs;
    }
  }
}

export interface GenerateAudioMasterLimits {
  readonly maxInputCharacters: number;
  readonly maxAudioBytes: number;
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly leaseDurationMs: number;
  readonly maxAudioProcessCapturedOutputBytes?: number;
}

export interface GenerateAudioMasterInput {
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly scriptVersionId: string;
  readonly correlationId: string;
  readonly attemptNumber: number;
  readonly leaseOwner: string;
  readonly scopeGenerationToProduction?: true;
  readonly reconcilePreparedArtifactId?: string;
  readonly reconcileNativeVoiceCheckpointId?: string;
  readonly limits: GenerateAudioMasterLimits;
}

export interface GenerateAudioMasterResult {
  readonly artifactId: string;
  readonly generationId: string;
  readonly generationKey: string;
  readonly objectKey: string;
  readonly manifestSha256: string;
  readonly audioSha256: string;
  readonly durationMs: number;
  readonly audioDurationMs: number;
  readonly timingId: string;
  readonly timingHash: string;
  readonly provenance: NarrativeTimingEvidenceRecord["provenance"];
  readonly audioQualityAssessmentId: string;
  readonly audioQualityAssessmentHash: string;
  readonly audioQualityPolicyHash: string;
  readonly audioQualityDecision:
    AudioQualityAssessmentEvidenceRecord["decision"];
  readonly requiresReview: boolean;
  readonly sizeBytes: number;
  readonly disposition: "CREATED" | "REUSED";
}

export interface GenerateAudioMasterOptions {
  readonly now?: () => Date;
  readonly voiceConfig?: PublishedVoiceConfigVersion;
  readonly internalPiperQualification?: Readonly<{ selection: PiperSiwisQualificationV1; productionRunId: string }>;
  readonly supertonicQualification?: Readonly<{ selection: SupertonicF1QualificationV1; productionRunId: string }>;
  readonly readSupertonicCheckpoint?: (receiptId: string, request: VoiceSynthesisRequest) => Promise<VoiceSynthesisResult>;
  readonly timingPreparer?: typeof prepareNarrativeTiming;
  readonly audioQualityPolicy?: AudioQualityPolicyV1;
}

interface ExpectedObject {
  readonly artifact: AudioMasterArtifactEvidenceRecord;
  readonly generationKey: string;
}

function audioProcessingLimits(input: GenerateAudioMasterInput): AudioProcessingLimits {
  return Object.freeze({
    timeoutMs: input.limits.timeoutMs,
    maximumInputBytes: input.limits.maxAudioBytes,
    maximumOutputBytes: input.limits.maxAudioBytes,
    maximumCapturedOutputBytes: input.limits.maxAudioProcessCapturedOutputBytes ?? 262_144,
  });
}

const audioMasterIdentityNamespace =
  "mediapilot-factory:audio-master:sha256:v1";

function deterministicUuid(parts: readonly string[]): string {
  const bytes = createHash("sha256")
    .update(audioMasterIdentityNamespace, "utf8")
    .update("\0", "utf8")
    .update(parts.join("\0"), "utf8")
    .digest()
    .subarray(0, 16);
  const version = bytes[6];
  const variant = bytes[8];

  if (version === undefined || variant === undefined) {
    throw new Error(
      "Unable to derive deterministic Audio Master UUID.",
    );
  }

  bytes[6] = (version & 0x0f) | 0x80;
  bytes[8] = (variant & 0x3f) | 0x80;
  const hex = bytes.toString("hex");

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

function fail(
  code: GenerateAudioMasterErrorCode,
  message: string,
  options: Readonly<{
    retryable?: boolean;
    reconcileBeforeReplay?: boolean;
    retryAfterMs?: number;
  }> = {},
): never {
  throw new GenerateAudioMasterError({
    code,
    message,
    ...options,
  });
}

function nonBlank(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > 1_024
  ) {
    return fail(
      "AUDIO_MASTER_INPUT_INVALID",
      `${field} must be canonical non-blank text.`,
    );
  }

  return value;
}

function positiveInteger(
  value: unknown,
  field: string,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1
  ) {
    return fail(
      "AUDIO_MASTER_INPUT_INVALID",
      `${field} must be a positive safe integer.`,
    );
  }

  return value;
}

function validateInput(
  input: GenerateAudioMasterInput,
): GenerateAudioMasterInput {
  if (input.scopeGenerationToProduction !== undefined && input.scopeGenerationToProduction !== true) {
    return fail("AUDIO_MASTER_INPUT_INVALID", "A scoped Audio Master generation requires an explicit production scope.");
  }
  const attemptNumber = positiveInteger(
    input.attemptNumber,
    "attemptNumber",
  );
  const maxAttempts = positiveInteger(
    input.limits.maxAttempts,
    "limits.maxAttempts",
  );

  if (attemptNumber > maxAttempts) {
    return fail(
      "AUDIO_MASTER_INPUT_INVALID",
      "attemptNumber must not exceed limits.maxAttempts.",
    );
  }

  return Object.freeze({
    workspaceId: nonBlank(input.workspaceId, "workspaceId"),
    productionRunId: nonBlank(
      input.productionRunId,
      "productionRunId",
    ),
    workflowRunId: nonBlank(
      input.workflowRunId,
      "workflowRunId",
    ),
    stepRunId: nonBlank(input.stepRunId, "stepRunId"),
    scriptVersionId: nonBlank(
      input.scriptVersionId,
      "scriptVersionId",
    ),
    correlationId: nonBlank(
      input.correlationId,
      "correlationId",
    ),
    attemptNumber,
    leaseOwner: nonBlank(input.leaseOwner, "leaseOwner"),
    ...(input.scopeGenerationToProduction === true ? {scopeGenerationToProduction:true} : {}),
    ...(input.reconcilePreparedArtifactId === undefined ? {} : {
      reconcilePreparedArtifactId: nonBlank(input.reconcilePreparedArtifactId, "reconcilePreparedArtifactId"),
    }),
    ...(input.reconcileNativeVoiceCheckpointId === undefined ? {} : {
      reconcileNativeVoiceCheckpointId: nonBlank(input.reconcileNativeVoiceCheckpointId, "reconcileNativeVoiceCheckpointId"),
    }),
    limits: Object.freeze({
      maxInputCharacters: positiveInteger(
        input.limits.maxInputCharacters,
        "limits.maxInputCharacters",
      ),
      maxAudioBytes: positiveInteger(
        input.limits.maxAudioBytes,
        "limits.maxAudioBytes",
      ),
      timeoutMs: positiveInteger(
        input.limits.timeoutMs,
        "limits.timeoutMs",
      ),
      maxAttempts,
      leaseDurationMs: positiveInteger(
        input.limits.leaseDurationMs,
        "limits.leaseDurationMs",
      ),
      maxAudioProcessCapturedOutputBytes:
        input.limits.maxAudioProcessCapturedOutputBytes ===
        undefined
          ? 262_144
          : positiveInteger(
              input.limits
                .maxAudioProcessCapturedOutputBytes,
              "limits.maxAudioProcessCapturedOutputBytes",
            ),
    }),
  });
}

function officialVoiceConfig(
  candidate:
    PublishedVoiceConfigVersion,
): PublishedVoiceConfigVersion {
  let normalized: PublishedVoiceConfigVersion;

  try {
    normalized =
      rehydratePublishedVoiceConfigVersion(candidate);
  } catch {
    return fail(
      "AUDIO_MASTER_INPUT_INVALID",
      "Audio Master requires the intact official VoiceConfigVersion.",
    );
  }

  if (
    normalized.version !==
      officialFrenchMvpVoiceConfigV1.version ||
    normalized.contentHash !==
      officialFrenchMvpVoiceConfigV1.contentHash
  ) {
    return fail(
      "AUDIO_MASTER_INPUT_INVALID",
      "Audio Master requires exactly the official French MVP VoiceConfigVersion.",
    );
  }

  return normalized;
}

function officialAudioQualityPolicy(
  candidate: AudioQualityPolicyV1,
): AudioQualityPolicyV1 {
  try {
    const {
      contentHash: declaredHash,
      ...payload
    } = candidate;
    const published =
      publishAudioQualityPolicyV1(payload);
    if (
      published.contentHash !== declaredHash ||
      published.contentHash !==
        officialNarrationAudioQualityPolicyV1.contentHash
    ) {
      return fail(
        "AUDIO_QUALITY_POLICY_INVALID",
        "Audio Master requires exactly the intact official Audio Quality policy.",
      );
    }
    return published;
  } catch (error) {
    if (error instanceof GenerateAudioMasterError) {
      throw error;
    }
    return fail(
      "AUDIO_QUALITY_POLICY_INVALID",
      "Audio Master requires a valid published Audio Quality policy.",
    );
  }
}

function checkedNow(clock: () => Date): Date {
  const value = clock();

  if (
    !(value instanceof Date) ||
    !Number.isFinite(value.getTime())
  ) {
    return fail(
      "AUDIO_MASTER_INPUT_INVALID",
      "Audio Master clock returned an invalid Date.",
    );
  }

  return new Date(value.getTime());
}

function objectKey(
  input: GenerateAudioMasterInput,
  artifactId: string,
): string {
  return [
    "workspaces",
    input.workspaceId,
    "productions",
    input.productionRunId,
    "audio-masters",
    `${artifactId}.wav`,
  ].join("/");
}

function storageMetadata(
  artifact: AudioMasterArtifactEvidenceRecord,
  generationKey: string,
): Readonly<Record<string, string>> {
  return Object.freeze({
    "artifact-id": artifact.id,
    "generation-key": generationKey,
    sha256: artifact.sha256,
  });
}

function expectedObjectMatches(
  head: ObjectStorageHeadResult,
  expected: ExpectedObject,
): boolean {
  return (
    head.exists &&
    objectStorageObjectMatches(head.object, {
      objectKey: expected.artifact.objectKey,
      sizeBytes: expected.artifact.sizeBytes,
      sha256: expected.artifact.sha256,
      artifactId: expected.artifact.id,
      generationKey: expected.generationKey,
    })
  );
}

function stableResult(
  generation: AudioMasterGenerationRecord,
  artifact: AudioMasterArtifactEvidenceRecord,
  timing: NarrativeTimingEvidenceRecord,
  assessment: AudioQualityAssessmentEvidenceRecord,
  policy: AudioQualityPolicyV1,
  disposition: GenerateAudioMasterResult["disposition"],
): GenerateAudioMasterResult {
  if (generation.manifestSha256 === null) {
    return fail(
      "AUDIO_MASTER_GENERATION_INVALID",
      "Audio Master generation is missing its manifest evidence.",
    );
  }
  if (
    timing.status !== "READY" ||
    timing.generationId !== generation.id ||
    timing.artifactId !== artifact.id ||
    timing.audioDurationMs !== artifact.durationMs
  ) {
    return fail(
      "NARRATIVE_TIMING_DIVERGENT",
      "Narrative Timing diverges from its READY Audio Master.",
    );
  }
  if (
    assessment.status !== "READY" ||
    assessment.generationId !== generation.id ||
    assessment.artifactId !== artifact.id ||
    assessment.outputMeasurements.durationMs !==
      artifact.durationMs ||
    assessment.manifest.audioSha256 !== artifact.sha256 ||
    assessment.manifest.audioSizeBytes !==
      artifact.sizeBytes ||
    assessment.manifest.audioDurationMs !==
      artifact.durationMs ||
    assessment.policyId !== policy.policyId ||
    assessment.policyVersion !== policy.policyVersion ||
    assessment.policyHash !== policy.contentHash
  ) {
    return fail(
      "AUDIO_QUALITY_ASSESSMENT_DIVERGENT",
      "Audio Quality assessment diverges from its READY Audio Master.",
    );
  }

  return Object.freeze({
    artifactId: artifact.id,
    generationId: generation.id,
    generationKey: generation.generationKey,
    objectKey: artifact.objectKey,
    manifestSha256: generation.manifestSha256,
    audioSha256: artifact.sha256,
    durationMs: artifact.durationMs,
    audioDurationMs: artifact.durationMs,
    timingId: timing.timingId,
    timingHash: timing.timingHash,
    provenance: timing.provenance,
    audioQualityAssessmentId: assessment.assessmentId,
    audioQualityAssessmentHash:
      assessment.assessmentHash,
    audioQualityPolicyHash: assessment.policyHash,
    audioQualityDecision: assessment.decision,
    requiresReview: assessment.requiresReview,
    sizeBytes: artifact.sizeBytes,
    disposition,
  });
}

export class GenerateAudioMaster {
  private readonly clock: () => Date;
  private readonly voiceConfig:
    PublishedVoiceConfigVersion;
  private readonly timingPreparer:
    typeof prepareNarrativeTiming;
  private readonly audioQualityPolicy:
    AudioQualityPolicyV1;
  private readonly localProductionRunId: string | undefined;
  private readonly localProvider: "PIPER" | "SUPERTONIC" | undefined;
  private readonly readSupertonicCheckpoint: GenerateAudioMasterOptions["readSupertonicCheckpoint"];

  public constructor(
    private readonly scriptReader:
      ApprovedScriptForAudioReader,
    private readonly repository: AudioMasterRepository,
    private readonly storage: ObjectStorage,
    private readonly voiceProvider: VoiceProvider,
    private readonly audioQualityProcessor:
      AudioQualityProcessor,
    options: GenerateAudioMasterOptions = {},
  ) {
    this.clock = options.now ?? (() => new Date());
    const piper = options.internalPiperQualification;
    const supertonic = options.supertonicQualification;
    if (piper && (options.voiceConfig !== undefined || supertonic || !isPiperSiwisQualificationV1(piper.selection))) {
      fail("AUDIO_MASTER_INPUT_INVALID", "Piper requires its exact internal qualification configuration.");
    }
    if (supertonic && (options.voiceConfig !== undefined || !isSupertonicF1QualificationV1(supertonic.selection))) {
      fail("AUDIO_MASTER_INPUT_INVALID", "Supertonic requires its exact commercial narration configuration.");
    }
    this.localProductionRunId = piper?.productionRunId ?? supertonic?.productionRunId;
    this.localProvider = piper ? "PIPER" : supertonic ? "SUPERTONIC" : undefined;
    this.readSupertonicCheckpoint = options.readSupertonicCheckpoint;
    this.voiceConfig =
      piper ? piperSiwisAudioMasterVoiceConfigV1 :
      supertonic ? supertonicF1AudioMasterVoiceConfigV1 :
      officialVoiceConfig(options.voiceConfig ?? officialFrenchMvpVoiceConfigV1);
    this.timingPreparer =
      options.timingPreparer ?? prepareNarrativeTiming;
    this.audioQualityPolicy =
      officialAudioQualityPolicy(
        options.audioQualityPolicy ??
          officialNarrationAudioQualityPolicyV1,
      );
  }

  public async execute(
    input: GenerateAudioMasterInput,
  ): Promise<GenerateAudioMasterResult> {
    if (input.reconcileNativeVoiceCheckpointId !== undefined &&
      (this.localProvider !== "SUPERTONIC" || !this.readSupertonicCheckpoint)) {
      return fail("AUDIO_MASTER_RECONCILIATION_REQUIRED", "No authorized Supertonic checkpoint reader is available.",
        { reconcileBeforeReplay: true });
    }
    if (input.reconcilePreparedArtifactId !== undefined && this.localProductionRunId === undefined) {
      return fail("AUDIO_MASTER_INPUT_INVALID", "Reusing a prepared checkpoint requires its frozen local voice production.");
    }
    if (this.localProductionRunId !== undefined && this.localProductionRunId !== input.productionRunId) {
      return fail("AUDIO_MASTER_INPUT_INVALID", "Local voice Audio Master requires its exact qualified production.");
    }
    const request = validateInput(this.localProductionRunId === undefined ? input : { ...input, scopeGenerationToProduction: true });
    const storedScript =
      await this.scriptReader.findApprovedById({
        workspaceId: request.workspaceId,
        scriptVersionId: request.scriptVersionId,
      });

    if (storedScript === null) {
      return fail(
        "AUDIO_MASTER_SCRIPT_NOT_APPROVED",
        "An APPROVED ScriptVersion is required.",
      );
    }

    let script;

    try {
      script = createApprovedScriptForAudio(storedScript);
    } catch {
      return fail(
        "AUDIO_MASTER_INPUT_INVALID",
        "The approved ScriptVersion audio projection is invalid.",
      );
    }

    let preparedSsml;

    try {
      preparedSsml = buildAudioMasterSsml({
        scriptVersion: script,
        voiceConfig: this.voiceConfig,
        ...(request.scopeGenerationToProduction ? {productionRunId:request.productionRunId} : {}),
        maxInputCharacters:
          request.limits.maxInputCharacters,
      });
    } catch (error) {
      if (error instanceof AudioMasterError) {
        return fail(error.code, error.message);
      }

      throw error;
    }

    const generationId = deterministicUuid([
      "generation",
      request.workspaceId,
      preparedSsml.generationKey,
    ]);
    const acquired = await this.repository.acquire({
      id: generationId,
      workspaceId: request.workspaceId,
      productionRunId: request.productionRunId,
      workflowRunId: request.workflowRunId,
      stepRunId: request.stepRunId,
      scriptVersionId: request.scriptVersionId,
      generationKey: preparedSsml.generationKey,
      voiceConfigVersion:
        preparedSsml.voiceConfigVersion,
      voiceConfigContentHash:
        preparedSsml.voiceConfigContentHash,
      voiceProfileKey: preparedSsml.voiceProfileKey,
      ssmlBuilderVersion: preparedSsml.builderVersion,
      ssmlHash: preparedSsml.ssmlHash,
      inputCharacters: preparedSsml.inputCharacters,
      leaseOwner: request.leaseOwner,
      leaseDurationMs: request.limits.leaseDurationMs,
      correlationId: request.correlationId,
      attemptNumber: request.attemptNumber,
      now: checkedNow(this.clock),
    });

    if (acquired.outcome === "BUSY") {
      return fail(
        "AUDIO_MASTER_BUSY",
        "The Audio Master generation has an active lease.",
        { retryable: true },
      );
    }

    if (acquired.outcome === "INVALID") {
      return fail(
        "AUDIO_MASTER_GENERATION_INVALID",
        acquired.generation.invalidCode === null
          ? "The Audio Master generation is terminally invalid."
          : `The Audio Master generation is terminally invalid: ${acquired.generation.invalidCode}.`,
      );
    }

    if (request.reconcilePreparedArtifactId !== undefined && acquired.artifact?.id !== request.reconcilePreparedArtifactId) {
      return fail("AUDIO_MASTER_RECONCILIATION_REQUIRED", "The exact checkpoint for this local voice reconciliation is unavailable.",
        { reconcileBeforeReplay: true });
    }

    if (acquired.outcome === "READY") {
      return await this.reuseReady(
        acquired,
        script,
        preparedSsml,
        request,
      );
    }

    if (acquired.artifact !== null) {
      if (acquired.timing === null) {
        return fail(
          "NARRATIVE_TIMING_DIVERGENT",
          "Prepared Audio Master is missing its Narrative Timing.",
        );
      }
      if (acquired.assessment === null) {
        return fail(
          "AUDIO_QUALITY_ASSESSMENT_MISSING",
          "Prepared Audio Master is missing its Audio Quality assessment; provider replay is forbidden.",
          { reconcileBeforeReplay: true },
        );
      }
      return await this.reconcilePrepared(
        acquired.generation,
        acquired.artifact,
        acquired.timing,
        acquired.assessment,
        request,
        preparedSsml,
      );
    }

    return await this.generate(
      acquired.generation,
      preparedSsml,
      script,
      request,
    );
  }

  private async reuseReady(
    acquired: Extract<
      Awaited<ReturnType<AudioMasterRepository["acquire"]>>,
      { outcome: "READY" }
    >,
    script: ApprovedScriptForAudio,
    preparedSsml: ReturnType<typeof buildAudioMasterSsml>,
    input: GenerateAudioMasterInput,
  ): Promise<GenerateAudioMasterResult> {
    if (acquired.assessment === null) {
      return fail(
        "AUDIO_QUALITY_ASSESSMENT_MISSING",
        "READY Audio Master predates authoritative Audio Quality evidence; provider replay is forbidden.",
        { reconcileBeforeReplay: true },
      );
    }
    let head: ObjectStorageHeadResult;

    try {
      head = await this.storage.head(
        acquired.artifact.objectKey,
      );
    } catch {
      return fail(
        "AUDIO_MASTER_STORAGE_UNKNOWN_RESULT",
        "READY Audio Master object verification is uncertain.",
        {
          retryable: true,
          reconcileBeforeReplay: true,
        },
      );
    }

    if (!head.exists) {
      return fail(
        "AUDIO_MASTER_READY_OBJECT_MISSING",
        "READY Audio Master object is absent.",
        { reconcileBeforeReplay: true },
      );
    }

    if (
      !expectedObjectMatches(head, {
        artifact: acquired.artifact,
        generationKey: acquired.generation.generationKey,
      })
    ) {
      return fail(
        "AUDIO_MASTER_OBJECT_DIVERGENT",
        "READY Audio Master object evidence diverges.",
        { reconcileBeforeReplay: true },
      );
    }

    let timing = acquired.timing;
    if (timing === null) {
      const reconciledAt = acquired.generation.readyAt;
      if (reconciledAt === null) {
        return fail(
          "NARRATIVE_TIMING_DIVERGENT",
          "READY Audio Master is missing its authoritative readyAt.",
        );
      }
      const preparedTiming = this.prepareTiming({
        generationId: acquired.generation.id,
        artifactId: acquired.artifact.id,
        script,
        preparedSsml,
        timepoints: [],
        audioDurationMs: acquired.artifact.durationMs,
        input: Object.freeze({
          ...input,
          correlationId:
            acquired.generation.correlationId,
          stepRunId: acquired.generation.stepRunId,
          attemptNumber:
            acquired.generation.attemptNumber,
        }),
        createdAt: reconciledAt,
      });
      try {
        timing = await this.repository.reconcileReadyTiming({
          generationId: acquired.generation.id,
          workspaceId: input.workspaceId,
          artifactId: acquired.artifact.id,
          timing: this.persistenceTiming(preparedTiming),
          readyAt: reconciledAt,
        });
      } catch (error) {
        if (error instanceof NarrativeTimingPersistenceError) {
          return fail(
            "NARRATIVE_TIMING_DIVERGENT",
            "READY Audio Master timing evidence diverges.",
          );
        }
        return fail(
          "NARRATIVE_TIMING_RECONCILIATION_FAILED",
          "READY Audio Master timing reconciliation failed technically.",
          {
            retryable: true,
            reconcileBeforeReplay: true,
          },
        );
      }
    }

    return stableResult(
      acquired.generation,
      acquired.artifact,
      timing,
      acquired.assessment,
      this.audioQualityPolicy,
      "REUSED",
    );
  }

  private async reconcilePrepared(
    generation: AudioMasterGenerationRecord,
    artifact: AudioMasterArtifactEvidenceRecord,
    timing: NarrativeTimingEvidenceRecord,
    assessment: AudioQualityAssessmentEvidenceRecord,
    input: GenerateAudioMasterInput,
    preparedSsml: ReturnType<typeof buildAudioMasterSsml>,
  ): Promise<GenerateAudioMasterResult> {
    if (
      assessment.policyId !== this.audioQualityPolicy.policyId ||
      assessment.policyVersion !==
        this.audioQualityPolicy.policyVersion ||
      assessment.policyHash !==
        this.audioQualityPolicy.contentHash
    ) {
      return fail(
        "AUDIO_QUALITY_ASSESSMENT_DIVERGENT",
        "Prepared Audio Quality evidence does not use the active policy.",
      );
    }
    if (assessment.decision === "FAIL") {
      const invalidCode =
        this.qualityFailureCode(assessment);
      try {
        await this.repository.finalizeQualityFailure({
          generationId: generation.id,
          workspaceId: input.workspaceId,
          expectedVersion: generation.version,
          leaseOwner: input.leaseOwner,
          invalidCode,
          invalidAt: checkedNow(this.clock),
          assessmentId: assessment.assessmentId,
        });
      } catch {
        return fail(
          "AUDIO_QUALITY_FINALIZATION_FAILED",
          "Prepared Audio Quality FAIL evidence could not be finalized atomically.",
          {
            retryable: true,
            reconcileBeforeReplay: true,
          },
        );
      }
      return fail(
        invalidCode,
        "Prepared audio failed the active Audio Quality policy.",
      );
    }

    let head: ObjectStorageHeadResult;

    try {
      head = await this.storage.head(artifact.objectKey);
    } catch {
      return fail(
        "AUDIO_MASTER_STORAGE_UNKNOWN_RESULT",
        "Prepared Audio Master object reconciliation is uncertain.",
        {
          retryable: true,
          reconcileBeforeReplay: true,
        },
      );
    }

    if (!head.exists) {
      const { reconcilePreparedArtifactId, reconcileNativeVoiceCheckpointId } = input;
      if (reconcilePreparedArtifactId !== artifact.id || !reconcileNativeVoiceCheckpointId) {
        return fail(
          "AUDIO_MASTER_RECONCILIATION_REQUIRED",
          "Prepared Audio Master object is not yet observable; provider replay is forbidden.",
          { retryable: true, reconcileBeforeReplay: true },
        );
      }
      await this.restorePreparedWave(generation, artifact, assessment, input, preparedSsml, reconcileNativeVoiceCheckpointId);
    } else if (
      !expectedObjectMatches(head, {
        artifact,
        generationKey: generation.generationKey,
      })
    ) {
      await this.invalidate(
        generation,
        input,
        "AUDIO_MASTER_OBJECT_DIVERGENT",
      );
      return fail(
        "AUDIO_MASTER_OBJECT_DIVERGENT",
        "Prepared Audio Master object evidence diverges.",
        { reconcileBeforeReplay: true },
      );
    }

    const finalized = await this.finalize(
      generation,
      artifact,
      input,
    );

    if (finalized.timing.timingHash !== timing.timingHash) {
      return fail(
        "NARRATIVE_TIMING_DIVERGENT",
        "Reconciled Narrative Timing evidence diverges.",
      );
    }
    if (
      finalized.assessment.assessmentHash !==
      assessment.assessmentHash
    ) {
      return fail(
        "AUDIO_QUALITY_ASSESSMENT_DIVERGENT",
        "Reconciled Audio Quality evidence diverges.",
      );
    }
    return stableResult(
      finalized.generation,
      artifact,
      finalized.timing,
      finalized.assessment,
      this.audioQualityPolicy,
      "CREATED",
    );
  }

  private async restorePreparedWave(
    generation: AudioMasterGenerationRecord,
    artifact: AudioMasterArtifactEvidenceRecord,
    assessment: AudioQualityAssessmentEvidenceRecord,
    input: GenerateAudioMasterInput,
    preparedSsml: ReturnType<typeof buildAudioMasterSsml>,
    receiptId: string,
  ): Promise<void> {
    const raw = await this.reconcileSupertonicCheckpoint(receiptId, this.synthesisRequest(preparedSsml, input));
    const manifest = assessment.manifest;
    let restored: ObjectStoragePutIfAbsentRequest;
    try {
      if (raw.metadata.provider !== "SUPERTONIC" || raw.metadata.providerRequestId !== undefined || raw.usage.billableCharacters !== 0 ||
          manifest.audioSha256 !== artifact.sha256 || manifest.audioSizeBytes !== artifact.sizeBytes || manifest.audioDurationMs !== artifact.durationMs) {
        throw new Error("Prepared audio authority diverges.");
      }
      const normalized = await this.audioQualityProcessor.normalize({
        bytes: raw.audio.bytes, policy: this.audioQualityPolicy, limits: audioProcessingLimits(input),
      });
      const wav = inspectPcmS16leWav({
        bytes: normalized.bytes, expectedSampleRateHertz: this.voiceConfig.sampleRateHertz, expectedChannels: audioMasterExpectedChannels,
      });
      if (wav.sha256 !== artifact.sha256 || wav.sizeBytes !== artifact.sizeBytes || wav.durationMs !== artifact.durationMs ||
          normalized.normalizationMode !== manifest.normalizationMode ||
          normalized.processorProof.implementationVersion !== manifest.processorProof.implementationVersion ||
          normalized.processorProof.commandPolicyVersion !== manifest.processorProof.commandPolicyVersion ||
          normalized.processorProof.measurementStandard !== manifest.processorProof.measurementStandard) {
        throw new Error("The rebuilt WAV differs from its prepared identity.");
      }
      restored = createObjectStoragePutIfAbsentRequest({
        objectKey: artifact.objectKey, bytes: normalized.bytes, mimeType: wav.mimeType, expectedSha256: artifact.sha256,
        metadata: storageMetadata(artifact, generation.generationKey),
      });
    } catch {
      return fail("AUDIO_MASTER_RECONCILIATION_REQUIRED", "The Supertonic checkpoint could not restore the exact prepared WAV.",
        { reconcileBeforeReplay: true });
    }
    await this.putAndReconcile(restored, { artifact, generationKey: generation.generationKey }, generation, input);
  }

  private synthesisRequest(
    preparedSsml: ReturnType<typeof buildAudioMasterSsml>,
    input: GenerateAudioMasterInput,
  ): VoiceSynthesisRequest {
    return createVoiceSynthesisRequest({
        input: {
          kind: "SSML",
          content: preparedSsml.ssml,
        },
        config: toVoiceSynthesisConfig(this.voiceConfig),
        limits: {
          maxInputCharacters:
            input.limits.maxInputCharacters,
          maxAudioBytes: input.limits.maxAudioBytes,
          timeoutMs: input.limits.timeoutMs,
          attemptNumber: input.attemptNumber,
          maxAttempts: input.limits.maxAttempts,
        },
        trace: {
          operationName: "media.generate_voice",
          correlationId: input.correlationId,
          inputHash: preparedSsml.ssmlHash,
          scriptVersionId: input.scriptVersionId,
          voiceConfigVersion:
            preparedSsml.voiceConfigVersion,
          ...(input.scopeGenerationToProduction ? {productionRunId:input.productionRunId} : {}),
        },
      });
  }

  private async reconcileSupertonicCheckpoint(receiptId: string, request: VoiceSynthesisRequest): Promise<VoiceSynthesisResult> {
    const readCheckpoint = this.readSupertonicCheckpoint;
    if (!readCheckpoint) return fail("AUDIO_MASTER_RECONCILIATION_REQUIRED", "No Supertonic checkpoint reader is available.",
      { reconcileBeforeReplay: true });
    try {
      return await readCheckpoint(receiptId, request);
    } catch {
      return fail("AUDIO_MASTER_RECONCILIATION_REQUIRED", "The exact Supertonic checkpoint could not be verified.",
        { reconcileBeforeReplay: true });
    }
  }

  private async generate(
    generation: AudioMasterGenerationRecord,
    preparedSsml: ReturnType<typeof buildAudioMasterSsml>,
    script: ApprovedScriptForAudio,
    input: GenerateAudioMasterInput,
  ): Promise<GenerateAudioMasterResult> {
    const synthesisRequest = this.synthesisRequest(preparedSsml, input);
    let rawResult: VoiceSynthesisResult;
    if (input.reconcileNativeVoiceCheckpointId !== undefined) {
      rawResult = await this.reconcileSupertonicCheckpoint(input.reconcileNativeVoiceCheckpointId, synthesisRequest);
    } else {
      try {
        rawResult = await this.voiceProvider.synthesize(synthesisRequest);
      } catch (error) {
        return await this.handleProviderFailure(error, generation, input);
      }
    }

    if (this.localProvider !== undefined && (rawResult.metadata.provider !== this.localProvider ||
        rawResult.metadata.providerRequestId !== undefined || rawResult.usage.billableCharacters !== 0)) {
      await this.invalidate(generation, input, "AUDIO_MASTER_PROVIDER_RESULT_INVALID");
      return fail("AUDIO_MASTER_PROVIDER_RESULT_INVALID", "The local voice returned divergent consumption evidence.");
    }

    let providerResult;

    try {
      providerResult = createVoiceSynthesisResult({
        request: synthesisRequest,
        audio: rawResult.audio,
        timepoints: rawResult.timepoints,
        usage: rawResult.usage,
        metadata: rawResult.metadata,
      });
    } catch {
      try {
        providerResult = createVoiceSynthesisResult({
          request: synthesisRequest,
          audio: rawResult.audio,
          timepoints: [],
          usage: rawResult.usage,
          metadata: rawResult.metadata,
        });
      } catch {
        await this.invalidate(
          generation,
          input,
          "AUDIO_MASTER_PROVIDER_RESULT_INVALID",
        );
        return fail(
          "AUDIO_MASTER_PROVIDER_RESULT_INVALID",
          "Voice provider returned an invalid result contract.",
        );
      }
    }

    let inputWav;

    try {
      inputWav = inspectPcmS16leWav({
        bytes: providerResult.audio.bytes,
        expectedSampleRateHertz:
          this.voiceConfig.sampleRateHertz,
        expectedChannels: audioMasterExpectedChannels,
      });
    } catch (error) {
      const code =
        error instanceof AudioMasterError
          ? error.code
          : "AUDIO_MASTER_WAV_INVALID";

      await this.invalidate(generation, input, code);
      return fail(
        code,
        "Voice provider audio failed authoritative PCM WAV validation.",
      );
    }

    const processingLimits = audioProcessingLimits(input);
    let inputAnalysis;
    let normalized: NormalizeAudioQualityResult;
    let outputAnalysis;
    let wav;
    try {
      inputAnalysis =
        await this.audioQualityProcessor.analyze({
          bytes: providerResult.audio.bytes,
          policy: this.audioQualityPolicy,
          limits: processingLimits,
        });
      normalized =
        await this.audioQualityProcessor.normalize({
          bytes: providerResult.audio.bytes,
          policy: this.audioQualityPolicy,
          limits: processingLimits,
        });
      wav = inspectPcmS16leWav({
        bytes: normalized.bytes,
        expectedSampleRateHertz:
          this.voiceConfig.sampleRateHertz,
        expectedChannels: audioMasterExpectedChannels,
      });
      outputAnalysis =
        await this.audioQualityProcessor.analyze({
          bytes: normalized.bytes,
          policy: this.audioQualityPolicy,
          limits: processingLimits,
        });
    } catch (error) {
      const processingError =
        error instanceof AudioProcessingError
          ? error
          : null;
      const code =
        processingError?.classification === "TRANSIENT"
          ? "AUDIO_QUALITY_PROCESS_TRANSIENT"
          : "AUDIO_QUALITY_PROCESS_FAILED";
      await this.invalidate(generation, input, code);
      return fail(
        code,
        processingError === null
          ? "Audio Quality processing failed unexpectedly."
          : processingError.message,
        {
          reconcileBeforeReplay: true,
        },
      );
    }

    const artifactId = deterministicUuid([
      "artifact",
      generation.id,
      wav.sha256,
    ]);
    const assessmentId = deterministicUuid([
      "audio-quality-assessment",
      input.workspaceId,
      generation.id,
      artifactId,
      this.audioQualityPolicy.contentHash,
    ]);
    let assessment: AudioQualityAssessment;
    try {
      assessment = assessAudioQuality({
        assessmentId,
        workspaceId: input.workspaceId,
        generationId: generation.id,
        artifactId,
        policy: this.audioQualityPolicy,
        inputMeasurements:
          inputAnalysis.measurements,
        outputMeasurements:
          outputAnalysis.measurements,
        scriptEstimatedDurationMs:
          script.estimatedDurationMs,
        normalizationApplied:
          normalized.normalizationMode === "TWO_PASS",
        createdAt: checkedNow(this.clock),
      });
    } catch {
      await this.invalidate(
        generation,
        input,
        "AUDIO_QUALITY_PROCESS_FAILED",
      );
      return fail(
        "AUDIO_QUALITY_PROCESS_FAILED",
        "Audio Quality measurements or policy evidence are invalid.",
        { reconcileBeforeReplay: true },
      );
    }
    if (
      assessment.inputMeasurements.durationMs !==
        inputWav.durationMs ||
      assessment.inputMeasurements.sampleFrames !==
        inputWav.sampleFrames ||
      assessment.outputMeasurements.durationMs !==
        wav.durationMs ||
      assessment.outputMeasurements.sampleFrames !==
        wav.sampleFrames ||
      inputAnalysis.processorProof.implementationVersion !==
        normalized.processorProof.implementationVersion ||
      inputAnalysis.processorProof.commandPolicyVersion !==
        normalized.processorProof.commandPolicyVersion ||
      inputAnalysis.processorProof.measurementStandard !==
        normalized.processorProof.measurementStandard ||
      outputAnalysis.processorProof.implementationVersion !==
        normalized.processorProof.implementationVersion ||
      outputAnalysis.processorProof.commandPolicyVersion !==
        normalized.processorProof.commandPolicyVersion ||
      outputAnalysis.processorProof.measurementStandard !==
        normalized.processorProof.measurementStandard
    ) {
      await this.invalidate(
        generation,
        input,
        "AUDIO_QUALITY_PROCESS_FAILED",
      );
      return fail(
        "AUDIO_QUALITY_PROCESS_FAILED",
        "Audio Quality processor evidence diverges from authoritative WAV evidence.",
        { reconcileBeforeReplay: true },
      );
    }
    const artifact: AudioMasterArtifactEvidenceRecord =
      Object.freeze({
        id: artifactId,
        objectKey: objectKey(input, artifactId),
        sizeBytes: wav.sizeBytes,
        sha256: wav.sha256,
        durationMs: wav.durationMs,
      });
    const artifactMetadata: ArtifactMetadata =
      Object.freeze({
        artifactId,
        generationKey: generation.generationKey,
        scriptVersionId: input.scriptVersionId,
        voiceConfigVersion:
          preparedSsml.voiceConfigVersion,
        sha256: wav.sha256,
        encoding: wav.encoding,
        sampleRateHertz: wav.sampleRateHertz,
        channels: wav.channels,
        bitsPerSample: wav.bitsPerSample,
      });
    const preparedAt = checkedNow(this.clock);
    let preparedTiming: PreparedNarrativeTiming;
    try {
      preparedTiming = this.prepareTiming({
        generationId: generation.id,
        artifactId,
        script,
        preparedSsml,
        timepoints: providerResult.timepoints,
        audioDurationMs: wav.durationMs,
        input,
        createdAt: preparedAt,
      });
    } catch (error) {
      if (
        error instanceof GenerateAudioMasterError &&
        (
          error.code ===
            "NARRATIVE_TIMING_AUDIO_TOO_SHORT" ||
          error.code === "NARRATIVE_TIMING_INVALID"
        )
      ) {
        await this.invalidate(
          generation,
          input,
          error.code,
        );
      }
      throw error;
    }
    const qualityManifest = prepareAudioQualityManifest({
      assessmentId: assessment.assessmentId,
      assessmentSchemaVersion:
        assessment.schemaVersion,
      assessmentHash: assessment.assessmentHash,
      workspaceId: assessment.workspaceId,
      generationId: assessment.generationId,
      artifactId: assessment.artifactId,
      policyId: assessment.policyId,
      policyVersion: assessment.policyVersion,
      policyHash: assessment.policyHash,
      inputMeasurements:
        assessment.inputMeasurements,
      outputMeasurements:
        assessment.outputMeasurements,
      scriptEstimatedDurationMs:
        assessment.scriptEstimatedDurationMs,
      normalizationApplied:
        assessment.normalizationApplied,
      normalizationMode:
        normalized.normalizationMode,
      processorProof: normalized.processorProof,
      firstPass: normalized.firstPass,
      secondPass: normalized.secondPass,
      ruleResults: assessment.ruleResults,
      decision: assessment.decision,
      requiresReview: assessment.requiresReview,
      audioSha256: wav.sha256,
      audioSizeBytes: wav.sizeBytes,
      audioDurationMs: wav.durationMs,
      correlationId: input.correlationId,
      stepRunId: input.stepRunId,
      attemptNumber: input.attemptNumber,
      createdAt: preparedAt.toISOString(),
    });
    const manifest = prepareAudioMasterManifest({
      artifactId,
      workspaceId: input.workspaceId,
      productionRunId: input.productionRunId,
      workflowRunId: input.workflowRunId,
      stepRunId: input.stepRunId,
      scriptVersionId: input.scriptVersionId,
      scriptOutputHash: script.outputHash,
      generationKey: generation.generationKey,
      voiceConfigVersion:
        preparedSsml.voiceConfigVersion,
      voiceConfigContentHash:
        preparedSsml.voiceConfigContentHash,
      voiceProfileKey: preparedSsml.voiceProfileKey,
      ssmlBuilderVersion: preparedSsml.builderVersion,
      ssmlHash: preparedSsml.ssmlHash,
      inputCharacters: synthesisRequest.inputCharacters,
      billableCharacters:
        providerResult.usage.billableCharacters,
      providerRequestId:
        providerResult.metadata.providerRequestId ?? null,
      providerAudioSha256: inputWav.sha256,
      audioQualityAssessmentId:
        assessment.assessmentId,
      audioQualityAssessmentHash:
        assessment.assessmentHash,
      audioQualityPolicyId: assessment.policyId,
      audioQualityPolicyVersion:
        assessment.policyVersion,
      audioQualityPolicyHash: assessment.policyHash,
      audioQualityManifestSha256:
        qualityManifest.sha256,
      audioQualityDecision: assessment.decision,
      audioQualityRequiresReview:
        assessment.requiresReview,
      normalizationMode:
        normalized.normalizationMode,
      objectKey: artifact.objectKey,
      mimeType: wav.mimeType,
      encoding: wav.encoding,
      sizeBytes: wav.sizeBytes,
      sha256: wav.sha256,
      durationMs: wav.durationMs,
      sampleRateHertz: wav.sampleRateHertz,
      channels: wav.channels,
      bitsPerSample: wav.bitsPerSample,
      sampleFrames: wav.sampleFrames,
      correlationId: input.correlationId,
      attemptNumber: input.attemptNumber,
      createdAt: preparedAt.toISOString(),
    });
    const prepared = await this.repository.prepareArtifact({
      generationId: generation.id,
      workspaceId: input.workspaceId,
      expectedVersion: generation.version,
      leaseOwner: input.leaseOwner,
      artifact: {
        ...artifact,
        mimeType: wav.mimeType,
        metadata: artifactMetadata,
      },
      billableCharacters:
        providerResult.usage.billableCharacters,
      providerRequestId:
        providerResult.metadata.providerRequestId ?? null,
      manifest: manifest.manifest,
      manifestSha256: manifest.sha256,
      timing: this.persistenceTiming(preparedTiming),
      assessment: this.persistenceAssessment(
        assessment,
        qualityManifest.manifest,
        qualityManifest.sha256,
      ),
      now: preparedAt,
    });
    if (assessment.decision === "FAIL") {
      const invalidCode =
        this.qualityFailureCode(assessment);
      try {
        await this.repository.finalizeQualityFailure({
          generationId: prepared.generation.id,
          workspaceId: input.workspaceId,
          expectedVersion:
            prepared.generation.version,
          leaseOwner: input.leaseOwner,
          invalidCode,
          invalidAt: checkedNow(this.clock),
          assessmentId: assessment.assessmentId,
        });
      } catch {
        return fail(
          "AUDIO_QUALITY_FINALIZATION_FAILED",
          "Audio Quality FAIL evidence could not be finalized atomically.",
          {
            retryable: true,
            reconcileBeforeReplay: true,
          },
        );
      }
      return fail(
        invalidCode,
        "Normalized audio failed the official Audio Quality policy.",
      );
    }
    const putRequest =
      createObjectStoragePutIfAbsentRequest({
        objectKey: artifact.objectKey,
        bytes: normalized.bytes,
        mimeType: wav.mimeType,
        expectedSha256: wav.sha256,
        metadata: storageMetadata(
          artifact,
          generation.generationKey,
        ),
      });

    await this.putAndReconcile(
      putRequest,
      {
        artifact,
        generationKey: generation.generationKey,
      },
      prepared.generation,
      input,
    );

    const finalized = await this.finalize(
      prepared.generation,
      artifact,
      input,
    );

    return stableResult(
      finalized.generation,
      artifact,
      finalized.timing,
      finalized.assessment,
      this.audioQualityPolicy,
      "CREATED",
    );
  }

  private async putAndReconcile(
    putRequest: ObjectStoragePutIfAbsentRequest,
    expected: ExpectedObject,
    generation: AudioMasterGenerationRecord,
    input: GenerateAudioMasterInput,
  ): Promise<void> {
    let putUncertain = false;

    try {
      await this.storage.putIfAbsent(putRequest);
    } catch {
      putUncertain = true;
    }

    let head = await this.safeHead(
      expected.artifact.objectKey,
    );

    if (putUncertain && !head.exists) {
      try {
        await this.storage.putIfAbsent(putRequest);
      } catch {
        // A final HEAD below is authoritative for this call.
      }

      head = await this.safeHead(
        expected.artifact.objectKey,
      );
    }

    if (!head.exists) {
      return fail(
        "AUDIO_MASTER_RECONCILIATION_REQUIRED",
        "Audio Master upload is not observable after reconciliation.",
        {
          retryable: true,
          reconcileBeforeReplay: true,
        },
      );
    }

    if (!expectedObjectMatches(head, expected)) {
      await this.invalidate(
        generation,
        input,
        "AUDIO_MASTER_OBJECT_DIVERGENT",
      );
      return fail(
        "AUDIO_MASTER_OBJECT_DIVERGENT",
        "Stored Audio Master object evidence diverges.",
        { reconcileBeforeReplay: true },
      );
    }
  }

  private async safeHead(
    key: string,
  ): Promise<ObjectStorageHeadResult> {
    try {
      return await this.storage.head(key);
    } catch {
      return fail(
        "AUDIO_MASTER_STORAGE_UNKNOWN_RESULT",
        "Object Storage HEAD result is uncertain.",
        {
          retryable: true,
          reconcileBeforeReplay: true,
        },
      );
    }
  }

  private async finalize(
    generation: AudioMasterGenerationRecord,
    artifact: AudioMasterArtifactEvidenceRecord,
    input: GenerateAudioMasterInput,
  ): Promise<
    import("./audio-master.repository.js").AudioMasterPairRecord
  > {
    try {
      return await this.repository.finalizeReady({
        generationId: generation.id,
        workspaceId: input.workspaceId,
        artifactId: artifact.id,
        expectedVersion: generation.version,
        leaseOwner: input.leaseOwner,
        verifiedObjectKey: artifact.objectKey,
        verifiedSizeBytes: artifact.sizeBytes,
        verifiedSha256: artifact.sha256,
        readyAt: checkedNow(this.clock),
      });
    } catch {
      return fail(
        "AUDIO_MASTER_FINALIZATION_FAILED",
        "Audio Master READY finalization failed after object reconciliation.",
        {
          retryable: true,
          reconcileBeforeReplay: true,
        },
      );
    }
  }

  private prepareTiming(input: Readonly<{
    generationId: string;
    artifactId: string;
    script: ApprovedScriptForAudio;
    preparedSsml: ReturnType<typeof buildAudioMasterSsml>;
    timepoints: readonly import("../voice/voice-provider.js").VoiceTimepoint[];
    audioDurationMs: number;
    input: GenerateAudioMasterInput;
    createdAt?: Date;
  }>): PreparedNarrativeTiming {
    try {
      return this.timingPreparer({
        timingId: deterministicUuid([
          "narrative-timing",
          input.input.workspaceId,
          input.generationId,
          input.artifactId,
        ]),
        workspaceId: input.input.workspaceId,
        generationId: input.generationId,
        artifactId: input.artifactId,
        script: input.script,
        preparedSsml: input.preparedSsml,
        timepoints: input.timepoints,
        audioDurationMs: input.audioDurationMs,
        correlationId: input.input.correlationId,
        stepRunId: input.input.stepRunId,
        attemptNumber: input.input.attemptNumber,
        createdAt: input.createdAt ?? checkedNow(this.clock),
      });
    } catch (error) {
      if (
        error instanceof NarrativeTimingError &&
        (
          error.code ===
            "NARRATIVE_TIMING_AUDIO_TOO_SHORT" ||
          error.code === "NARRATIVE_TIMING_INVALID"
        )
      ) {
        return fail(
          error.code,
          error.message,
        );
      }
      throw error;
    }
  }

  private persistenceTiming(
    prepared: PreparedNarrativeTiming,
  ): import("./audio-master.repository.js").PrepareAudioMasterArtifactInput["timing"] {
    return Object.freeze({
      record: Object.freeze({
        timingId: prepared.timing.timingId,
        workspaceId: prepared.timing.workspaceId,
        generationId: prepared.timing.generationId,
        artifactId: prepared.timing.artifactId,
        scriptVersionId: prepared.timing.scriptVersionId,
        schemaVersion: prepared.timing.schemaVersion,
        mapperVersion: prepared.timing.mapperVersion,
        estimationAlgorithmVersion:
          prepared.timing.estimationAlgorithmVersion,
        ssmlBuilderVersion:
          prepared.timing.ssmlBuilderVersion,
        provenance: prepared.timing.provenance,
        audioDurationMs: prepared.timing.audioDurationMs,
        unitCount: prepared.timing.unitCount,
        timingHash: prepared.timing.timingHash,
        status: prepared.timing.status,
        manifestSchemaVersion:
          prepared.manifest.schemaVersion,
        manifest: prepared.manifest,
        manifestSha256: prepared.manifestSha256,
        units: prepared.timing.units,
      }),
      schemaVersion: narrativeTimingSchemaVersion,
      mapperVersion: narrativeTimingMapperVersion,
      estimationAlgorithmVersion:
        narrativeTimingEstimationAlgorithmVersion,
      ssmlBuilderVersion:
        prepared.timing.ssmlBuilderVersion,
      manifest: prepared.manifest,
    });
  }

  private persistenceAssessment(
    assessment: AudioQualityAssessment,
    manifest: import("../audio-quality/audio-quality-manifest.js").AudioQualityManifestV1,
    manifestSha256: string,
  ): import("./audio-master.repository.js").PrepareAudioMasterArtifactInput["assessment"] {
    return Object.freeze({
      record: Object.freeze({
        assessmentId: assessment.assessmentId,
        schemaVersion: assessment.schemaVersion,
        workspaceId: assessment.workspaceId,
        generationId: assessment.generationId,
        artifactId: assessment.artifactId,
        policyId: assessment.policyId,
        policyVersion: assessment.policyVersion,
        policyHash: assessment.policyHash,
        assessmentHash: assessment.assessmentHash,
        decision: assessment.decision,
        requiresReview: assessment.requiresReview,
        status: assessment.status,
        inputMeasurements:
          assessment.inputMeasurements,
        outputMeasurements:
          assessment.outputMeasurements,
        scriptEstimatedDurationMs:
          assessment.scriptEstimatedDurationMs,
        normalizationApplied:
          assessment.normalizationApplied,
        ruleResults: assessment.ruleResults,
        manifestSchemaVersion:
          manifest.schemaVersion,
        manifest,
        manifestSha256,
      }),
      manifest,
    });
  }

  private qualityFailureCode(
    assessment: Pick<AudioQualityAssessment, "ruleResults">,
  ): GenerateAudioMasterSpecificErrorCode {
    const failed = new Set(
      assessment.ruleResults
        .filter(
          (result) =>
            result.impact === "BLOCKING" &&
            result.decision === "FAIL",
        )
        .map((result) => result.ruleKey),
    );
    if (failed.has("audio.full_scale_samples")) {
      return "AUDIO_QUALITY_CLIPPING";
    }
    if (failed.has("audio.true_peak")) {
      return "AUDIO_QUALITY_TRUE_PEAK_EXCESSIVE";
    }
    if (failed.has("audio.integrated_loudness")) {
      return "AUDIO_QUALITY_LOUDNESS_INVALID";
    }
    if (
      [...failed].some((ruleId) =>
        ruleId.startsWith("audio.silence."),
      )
    ) {
      return "AUDIO_QUALITY_SILENCE_EXCESSIVE";
    }
    if (
      failed.has(
        "audio.duration.normalization_preservation",
      )
    ) {
      return "AUDIO_QUALITY_DURATION_DIVERGENT";
    }
    return "AUDIO_QUALITY_FAILED";
  }

  private async invalidate(
    generation: AudioMasterGenerationRecord,
    input: GenerateAudioMasterInput,
    invalidCode: string,
  ): Promise<void> {
    await this.repository.invalidate({
      generationId: generation.id,
      workspaceId: input.workspaceId,
      expectedVersion: generation.version,
      leaseOwner: input.leaseOwner,
      invalidCode,
      invalidAt: checkedNow(this.clock),
    });
  }

  private async handleProviderFailure(
    error: unknown,
    generation: AudioMasterGenerationRecord,
    input: GenerateAudioMasterInput,
  ): Promise<never> {
    if (
      error instanceof VoiceProviderError &&
      (
        error.classification === "TRANSIENT" ||
        error.classification === "RATE_LIMIT"
      )
    ) {
      return fail(
        "AUDIO_MASTER_PROVIDER_TRANSIENT",
        "Voice provider failed without an uncertain external result.",
        {
          retryable: true,
          ...(error.retryAfterMs === undefined
            ? {}
            : { retryAfterMs: error.retryAfterMs }),
        },
      );
    }

    const unknownResult =
      !(error instanceof VoiceProviderError) ||
      error.classification === "UNKNOWN_RESULT";
    const code = unknownResult
      ? "AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT"
      : "AUDIO_MASTER_PROVIDER_FAILED";

    await this.invalidate(generation, input, code);

    return fail(
      code,
      unknownResult
        ? "Voice provider result is uncertain and automatic replay is forbidden."
        : "Voice provider failed permanently.",
      unknownResult
        ? { reconcileBeforeReplay: true }
        : {},
    );
  }
}
