import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  GenerateAudioMaster,
  GenerateAudioMasterError,
  NarrativeTimingPersistenceError,
  VoiceProviderError,
  buildAudioMasterSsml,
  createApprovedScriptForAudio,
  officialFrenchMvpVoiceConfigV1,
  piperSiwisQualificationV1,
  supertonicF1QualificationV1,
  prepareNarrativeTiming,
  inspectPcmS16leWav,
  type AcquireAudioMasterGenerationInput,
  type AcquireAudioMasterGenerationResult,
  type ApprovedScriptForAudio,
  type ApprovedScriptForAudioReader,
  type AudioMasterArtifactEvidenceRecord,
  type AudioMasterGenerationRecord,
  type AudioMasterPairRecord,
  type AudioMasterRepository,
  type AudioQualityAssessmentEvidenceRecord,
  type AudioQualityProcessor,
  type AnalyzeAudioQualityResult,
  type FinalizeAudioQualityFailureInput,
  type FinalizeAudioMasterReadyInput,
  type GenerateAudioMasterInput,
  type InvalidateAudioMasterInput,
  type ObjectStorage,
  type ObjectStorageHeadResult,
  type ObjectStorageObject,
  type ObjectStoragePutIfAbsentRequest,
  type ObjectStoragePutIfAbsentResult,
  type PrepareAudioMasterArtifactInput,
  type NarrativeTimingEvidenceRecord,
  type ReconcileReadyNarrativeTimingInput,
  type PublishedVoiceConfigVersion,
  type VoiceProvider,
  type VoiceSynthesisRequest,
  type VoiceSynthesisResult,
} from "../../src/index.js";
import type {
  AudioQualityMeasurements,
} from "@mediapilot/domain";

const workspaceId =
  "91000000-0000-4000-8000-000000000001";
const productionRunId =
  "91000000-0000-4000-8000-000000000002";
const workflowRunId =
  "91000000-0000-4000-8000-000000000003";
const stepRunId =
  "91000000-0000-4000-8000-000000000004";
const scriptVersionId =
  "91000000-0000-4000-8000-000000000005";
const correlationId =
  "91000000-0000-4000-8000-000000000006";

function createWav(input: Readonly<{
  sampleRateHertz?: number;
  channels?: number;
  bitsPerSample?: number;
  audioFormat?: number;
  sampleFrames?: number;
}> = {}): Uint8Array {
  const sampleRateHertz =
    input.sampleRateHertz ?? 24_000;
  const channels = input.channels ?? 1;
  const bitsPerSample = input.bitsPerSample ?? 16;
  const audioFormat = input.audioFormat ?? 1;
  const sampleFrames = input.sampleFrames ?? 2_401;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = channels * bytesPerSample;
  const dataBytes = sampleFrames * blockAlign;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);

  bytes.set(
    new TextEncoder().encode("RIFF"),
    0,
  );
  view.setUint32(4, bytes.byteLength - 8, true);
  bytes.set(
    new TextEncoder().encode("WAVEfmt "),
    8,
  );
  view.setUint32(16, 16, true);
  view.setUint16(20, audioFormat, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRateHertz, true);
  view.setUint32(
    28,
    sampleRateHertz * blockAlign,
    true,
  );
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  bytes.set(
    new TextEncoder().encode("data"),
    36,
  );
  view.setUint32(40, dataBytes, true);

  return bytes;
}

function script(
  overrides: Partial<ApprovedScriptForAudio> = {},
): ApprovedScriptForAudio {
  const units = [
    {
      id: "91000000-0000-4000-8000-000000000011",
      position: 1,
      unitType: "HOOK" as const,
      text: "Accroche originale.",
    },
    {
      id: "91000000-0000-4000-8000-000000000012",
      position: 2,
      unitType: "FACT" as const,
      text: "Fait vérifié.",
    },
    {
      id: "91000000-0000-4000-8000-000000000013",
      position: 3,
      unitType: "OUTRO" as const,
      text: "Conclusion claire.",
    },
  ];

  return createApprovedScriptForAudio({
    id: scriptVersionId,
    workspaceId,
    outputHash: "a".repeat(64),
    language: "fr-FR",
    scriptText:
      units.map((unit) => unit.text).join("\n\n"),
    estimatedDurationMs: 555_000,
    units,
    ...overrides,
  });
}

class FakeScriptReader
  implements ApprovedScriptForAudioReader {
  public calls = 0;

  public constructor(
    public value: ApprovedScriptForAudio | null = script(),
  ) {}

  public async findApprovedById() {
    this.calls += 1;
    return this.value;
  }
}

class MemoryAudioMasterRepository
  implements AudioMasterRepository {
  public acquireCalls = 0;
  public prepareCalls = 0;
  public finalizeCalls = 0;
  public invalidateCalls = 0;
  public reconcileTimingCalls = 0;
  public qualityFailureCalls = 0;
  public failFinalizeOnce = false;
  public failQualityFinalizeOnce = false;
  public reconcileTimingError: unknown;
  public lastPrepare:
    PrepareAudioMasterArtifactInput | null = null;
  public lastReconcile:
    ReconcileReadyNarrativeTimingInput | null = null;

  private generation:
    AudioMasterGenerationRecord | null = null;
  private artifact:
    AudioMasterArtifactEvidenceRecord | null = null;
  private timing:
    NarrativeTimingEvidenceRecord | null = null;
  private assessment:
    AudioQualityAssessmentEvidenceRecord | null = null;

  public async acquire(
    input: AcquireAudioMasterGenerationInput,
  ): Promise<AcquireAudioMasterGenerationResult> {
    this.acquireCalls += 1;

    if (this.generation === null) {
      this.generation = Object.freeze({
        id: input.id,
        workspaceId: input.workspaceId,
        artifactId: null,
        generationKey: input.generationKey,
        stepRunId: input.stepRunId,
        correlationId: input.correlationId,
        attemptNumber: input.attemptNumber,
        status: "CREATING",
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: new Date(
          input.now.getTime() + input.leaseDurationMs,
        ),
        version: 1,
        invalidCode: null,
        manifestSha256: null,
        readyAt: null,
      });

      return {
        outcome: "ACQUIRED",
        generation: this.generation,
        artifact: null,
        timing: null,
        assessment: null,
      };
    }

    if (
      this.generation.generationKey !==
        input.generationKey ||
      this.generation.workspaceId !== input.workspaceId
    ) {
      throw new Error("Memory generation identity conflict.");
    }

    if (this.generation.status === "READY") {
      assert.ok(this.artifact);
      return {
        outcome: "READY",
        generation: this.generation,
        artifact: this.artifact,
        timing: this.timing,
        assessment: this.assessment,
      };
    }

    if (this.generation.status === "INVALID") {
      return {
        outcome: "INVALID",
        generation: this.generation,
      };
    }

    const leaseExpiresAt =
      this.generation.leaseExpiresAt;

    if (
      leaseExpiresAt !== null &&
      leaseExpiresAt.getTime() > input.now.getTime()
    ) {
      return {
        outcome: "BUSY",
        generation: this.generation,
      };
    }

    this.generation = Object.freeze({
      ...this.generation,
      leaseOwner: input.leaseOwner,
      leaseExpiresAt: new Date(
        input.now.getTime() + input.leaseDurationMs,
      ),
      attemptNumber: input.attemptNumber,
      version: this.generation.version + 1,
    });

    return {
      outcome: "ACQUIRED",
      generation: this.generation,
      artifact: this.artifact,
      timing: this.timing,
      assessment: this.assessment,
    };
  }

  public async prepareArtifact(
    input: PrepareAudioMasterArtifactInput,
  ): Promise<AudioMasterPairRecord> {
    this.prepareCalls += 1;
    this.lastPrepare = input;
    assert.ok(this.generation);
    assert.equal(
      input.expectedVersion,
      this.generation.version,
    );

    this.artifact = Object.freeze({
      id: input.artifact.id,
      objectKey: input.artifact.objectKey,
      sizeBytes: input.artifact.sizeBytes,
      sha256: input.artifact.sha256,
      durationMs: input.artifact.durationMs,
    });
    this.generation = Object.freeze({
      ...this.generation,
      artifactId: input.artifact.id,
      manifestSha256: input.manifestSha256,
      version: this.generation.version + 1,
    });
    this.timing = input.timing.record;
    this.assessment = input.assessment.record;

    return Object.freeze({
      ...this.generation,
      generation: this.generation,
      timing: this.timing,
      assessment: this.assessment,
    });
  }

  public async finalizeReady(
    input: FinalizeAudioMasterReadyInput,
  ): Promise<AudioMasterPairRecord> {
    this.finalizeCalls += 1;

    if (this.failFinalizeOnce) {
      this.failFinalizeOnce = false;
      throw new Error("simulated crash before READY commit");
    }

    assert.ok(this.generation);
    assert.equal(
      input.expectedVersion,
      this.generation.version,
    );
    this.generation = Object.freeze({
      ...this.generation,
      status: "READY",
      leaseOwner: null,
      leaseExpiresAt: null,
      version: this.generation.version + 1,
      readyAt: new Date(input.readyAt.getTime()),
    });
    assert.ok(this.timing);
    this.timing = Object.freeze({
      ...this.timing,
      status: "READY",
    });
    assert.ok(this.assessment);
    this.assessment = Object.freeze({
      ...this.assessment,
      status: "READY",
    });

    return Object.freeze({
      ...this.generation,
      generation: this.generation,
      timing: this.timing,
      assessment: this.assessment,
    });
  }

  public async reconcileReadyTiming(
    input: ReconcileReadyNarrativeTimingInput,
  ): Promise<NarrativeTimingEvidenceRecord> {
    this.reconcileTimingCalls += 1;
    this.lastReconcile = input;
    if (this.reconcileTimingError !== undefined) {
      throw this.reconcileTimingError;
    }
    assert.ok(this.generation);
    assert.equal(this.generation.status, "READY");
    if (
      this.timing !== null &&
      JSON.stringify(this.timing) !==
        JSON.stringify({
          ...input.timing.record,
          status: "READY",
        })
    ) {
      throw new NarrativeTimingPersistenceError(
        "timing divergence",
      );
    }
    this.timing = Object.freeze({
      ...input.timing.record,
      status: "READY",
    });
    return this.timing;
  }

  public async invalidate(
    input: InvalidateAudioMasterInput,
  ): Promise<AudioMasterGenerationRecord> {
    this.invalidateCalls += 1;
    assert.ok(this.generation);
    assert.equal(
      input.expectedVersion,
      this.generation.version,
    );
    this.generation = Object.freeze({
      ...this.generation,
      status: "INVALID",
      leaseOwner: null,
      leaseExpiresAt: null,
      invalidCode: input.invalidCode,
      version: this.generation.version + 1,
    });

    return this.generation;
  }

  public async finalizeQualityFailure(
    input: FinalizeAudioQualityFailureInput,
  ): Promise<AudioQualityAssessmentEvidenceRecord> {
    this.qualityFailureCalls += 1;
    if (this.failQualityFinalizeOnce) {
      this.failQualityFinalizeOnce = false;
      throw new Error(
        "simulated crash before quality FAIL commit",
      );
    }
    assert.ok(this.generation);
    assert.ok(this.assessment);
    assert.equal(
      input.expectedVersion,
      this.generation.version,
    );
    assert.equal(
      input.assessmentId,
      this.assessment.assessmentId,
    );
    this.assessment = Object.freeze({
      ...this.assessment,
      status: "READY",
    });
    this.generation = Object.freeze({
      ...this.generation,
      status: "INVALID",
      leaseOwner: null,
      leaseExpiresAt: null,
      invalidCode: input.invalidCode,
      version: this.generation.version + 1,
    });
    return this.assessment;
  }

  public expireLease(): void {
    assert.ok(this.generation);
    this.generation = Object.freeze({
      ...this.generation,
      leaseExpiresAt: new Date(0),
    });
  }

  public dropTimingForHistoricalFixture(): void {
    assert.equal(this.generation?.status, "READY");
    this.timing = null;
  }

  public dropAssessmentForHistoricalFixture(): void {
    assert.equal(this.generation?.status, "READY");
    this.assessment = null;
  }

  public divergeAssessmentForHistoricalFixture(): void {
    assert.equal(this.generation?.status, "READY");
    assert.ok(this.assessment);
    this.assessment = Object.freeze({
      ...this.assessment,
      assessmentHash: "0".repeat(64),
      outputMeasurements: Object.freeze({
        ...this.assessment.outputMeasurements,
        durationMs:
          this.assessment.outputMeasurements.durationMs + 1,
      }),
    });
  }

  public divergeAssessmentPolicyForFixture(): void {
    assert.equal(this.generation?.status, "READY");
    assert.ok(this.assessment);
    this.assessment = Object.freeze({
      ...this.assessment,
      policyId: "audio-quality-other",
      policyVersion: "2.0.0",
      policyHash: "9".repeat(64),
    });
  }

}

type PutMode =
  | "NORMAL"
  | "ALREADY_EXISTS"
  | "UNCERTAIN_STORED"
  | "UNCERTAIN_ABSENT_ONCE";

class FakeObjectStorage implements ObjectStorage {
  public putCalls = 0;
  public headCalls = 0;
  public readonly objects =
    new Map<string, ObjectStorageObject>();

  public constructor(public putMode: PutMode = "NORMAL") {}

  public async putIfAbsent(
    request: ObjectStoragePutIfAbsentRequest,
  ): Promise<ObjectStoragePutIfAbsentResult> {
    this.putCalls += 1;
    const existing = this.objects.get(request.objectKey);

    if (existing !== undefined) {
      return {
        outcome: "ALREADY_EXISTS",
        object: existing,
      };
    }

    const object = Object.freeze({
      objectKey: request.objectKey,
      mimeType: request.mimeType,
      sizeBytes: request.bytes.byteLength,
      sha256: request.sha256,
      metadata: request.metadata,
    });

    if (
      this.putMode === "UNCERTAIN_ABSENT_ONCE" &&
      this.putCalls === 1
    ) {
      throw new Error("uncertain put without visible object");
    }

    this.objects.set(request.objectKey, object);

    if (
      this.putMode === "UNCERTAIN_STORED" &&
      this.putCalls === 1
    ) {
      throw new Error("uncertain put with stored object");
    }

    return {
      outcome:
        this.putMode === "ALREADY_EXISTS"
          ? "ALREADY_EXISTS"
          : "CREATED",
      object,
    };
  }

  public async head(
    objectKey: string,
  ): Promise<ObjectStorageHeadResult> {
    this.headCalls += 1;
    const object = this.objects.get(objectKey);

    return object === undefined
      ? { exists: false }
      : { exists: true, object };
  }
}

class FakeVoiceProvider implements VoiceProvider {
  public calls = 0;
  public lastRequest: VoiceSynthesisRequest | null = null;
  public error: unknown;
  public bytes = createWav();
  public encoding:
    VoiceSynthesisResult["audio"]["encoding"] =
      "WAV_PCM_S16LE";
  public declaredSampleRateHertz = 24_000;
  public declaredDurationMs = 999;
  public timepoints:
    VoiceSynthesisResult["timepoints"] = [];

  public async synthesize(
    request: VoiceSynthesisRequest,
  ): Promise<VoiceSynthesisResult> {
    this.calls += 1;
    this.lastRequest = request;

    if (this.error !== undefined) {
      throw this.error;
    }

    return {
      audio: {
        bytes: this.bytes,
        encoding: this.encoding,
        sampleRateHertz:
          this.declaredSampleRateHertz,
        durationMs: this.declaredDurationMs,
      },
      timepoints: this.timepoints,
      usage: {
        inputCharacters: request.inputCharacters,
        billableCharacters:
          request.inputCharacters + 2,
      },
      metadata: {
        provider: "fake-neutral",
        providerRequestId: "request-1",
      },
    };
  }
}

function passingMeasurements(
  bytes: Uint8Array,
  overrides: Partial<AudioQualityMeasurements> = {},
): AudioQualityMeasurements {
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
    ...overrides,
  });
}

class FakeAudioQualityProcessor
  implements AudioQualityProcessor {
  public analyzeCalls = 0;
  public normalizeCalls = 0;
  public outputOverrides:
    Partial<AudioQualityMeasurements> = {};
  public normalizedBytes: Uint8Array | null = null;

  private readonly proof = Object.freeze({
    implementationVersion: "fake-audio-quality/1",
    commandPolicyVersion: "fake-commands/1",
    measurementStandard: "ITU-R_BS_1770-4",
  });

  public async analyze(
    input: Parameters<AudioQualityProcessor["analyze"]>[0],
  ): Promise<AnalyzeAudioQualityResult> {
    this.analyzeCalls += 1;
    return {
      measurements: passingMeasurements(
        input.bytes,
        this.analyzeCalls === 1
          ? {}
          : this.outputOverrides,
      ),
      processorProof: this.proof,
    };
  }

  public async normalize(
    input: Parameters<AudioQualityProcessor["normalize"]>[0],
  ) {
    this.normalizeCalls += 1;
    return {
      bytes: this.normalizedBytes ?? input.bytes,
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

class MutableClock {
  public constructor(
    private value =
      new Date("2026-07-29T10:00:00.000Z"),
    private readonly advanceOnReadMs = 0,
  ) {}

  public now = (): Date => {
    const current = new Date(this.value.getTime());
    this.advance(this.advanceOnReadMs);
    return current;
  };

  public advance(milliseconds: number): void {
    this.value =
      new Date(this.value.getTime() + milliseconds);
  }
}

function input(
  overrides: Partial<GenerateAudioMasterInput> = {},
): GenerateAudioMasterInput {
  return {
    workspaceId,
    productionRunId,
    workflowRunId,
    stepRunId,
    scriptVersionId,
    correlationId,
    attemptNumber: 1,
    leaseOwner: "worker-1",
    limits: {
      maxInputCharacters: 5_000,
      maxAudioBytes: 1_000_000,
      timeoutMs: 10_000,
      maxAttempts: 3,
      leaseDurationMs: 30_000,
    },
    ...overrides,
  };
}

function harness(options: Readonly<{
  reader?: FakeScriptReader;
  repository?: MemoryAudioMasterRepository;
  storage?: FakeObjectStorage;
  provider?: FakeVoiceProvider;
  clock?: MutableClock;
  voiceConfig?: PublishedVoiceConfigVersion;
  internalPiperQualification?: NonNullable<ConstructorParameters<typeof GenerateAudioMaster>[5]>["internalPiperQualification"];
  supertonicQualification?: NonNullable<ConstructorParameters<typeof GenerateAudioMaster>[5]>["supertonicQualification"];
  readSupertonicCheckpoint?: NonNullable<ConstructorParameters<typeof GenerateAudioMaster>[5]>["readSupertonicCheckpoint"];
  timingPreparer?: typeof prepareNarrativeTiming;
  processor?: FakeAudioQualityProcessor;
}> = {}) {
  const reader = options.reader ?? new FakeScriptReader();
  const repository =
    options.repository ??
    new MemoryAudioMasterRepository();
  const storage =
    options.storage ?? new FakeObjectStorage();
  const provider =
    options.provider ?? new FakeVoiceProvider();
  const clock = options.clock ?? new MutableClock();
  const processor =
    options.processor ??
    new FakeAudioQualityProcessor();
  const useCase = new GenerateAudioMaster(
    reader,
    repository,
    storage,
    provider,
    processor,
    {
      now: clock.now,
      ...(options.voiceConfig === undefined
        ? {}
        : { voiceConfig: options.voiceConfig }),
      ...(options.internalPiperQualification === undefined ? {} : { internalPiperQualification: options.internalPiperQualification }),
      ...(options.supertonicQualification === undefined ? {} : { supertonicQualification: options.supertonicQualification }),
      ...(options.readSupertonicCheckpoint === undefined ? {} : { readSupertonicCheckpoint: options.readSupertonicCheckpoint }),
      ...(options.timingPreparer === undefined
        ? {}
        : {
            timingPreparer: options.timingPreparer,
          }),
    },
  );

  return {
    reader,
    repository,
    storage,
    provider,
    processor,
    clock,
    useCase,
  };
}

function expectCode(
  code: GenerateAudioMasterError["code"],
): (error: unknown) => boolean {
  return (error: unknown) =>
    error instanceof GenerateAudioMasterError &&
    error.code === code;
}

test("Piper AudioMaster scopes its voice and reuse to the frozen production", async () => {
  const provider = new (class extends FakeVoiceProvider {
    public override async synthesize(request: VoiceSynthesisRequest): Promise<VoiceSynthesisResult> {
      const neutral = await super.synthesize(request);
      return { ...neutral, usage: { inputCharacters: request.inputCharacters, billableCharacters: 0 }, metadata: { provider: "PIPER" } };
    }
  })();
  const context = harness({ provider, internalPiperQualification: { selection: piperSiwisQualificationV1, productionRunId } });
  await assert.rejects(context.useCase.execute(input({ productionRunId: "91000000-0000-4000-8000-000000000022" })), expectCode("AUDIO_MASTER_INPUT_INVALID"));
  assert.equal(provider.calls, 0);
  const first = await context.useCase.execute(input());
  assert.equal(first.disposition, "CREATED");
  assert.equal(provider.lastRequest?.config.profileKey, piperSiwisQualificationV1.profileKey);
  assert.equal(provider.lastRequest?.trace.productionRunId, productionRunId);
  assert.equal((await context.useCase.execute(input())).disposition, "REUSED");
  assert.equal(provider.calls, 1);
});

test("Supertonic AudioMaster honors the frozen production and reuses the master without another synthesis", async () => {
  const provider = new (class extends FakeVoiceProvider {
    public override async synthesize(request: VoiceSynthesisRequest): Promise<VoiceSynthesisResult> {
      const neutral = await super.synthesize(request);
      return { ...neutral, usage: { inputCharacters: request.inputCharacters, billableCharacters: 0 }, metadata: { provider: "SUPERTONIC" } };
    }
  })();
  const qualification = { selection: supertonicF1QualificationV1, productionRunId };
  const context = harness({ provider, supertonicQualification: qualification });
  await assert.rejects(context.useCase.execute(input({ productionRunId: "91000000-0000-4000-8000-000000000022" })), expectCode("AUDIO_MASTER_INPUT_INVALID"));
  assert.equal(provider.calls, 0);
  const created = await context.useCase.execute(input());
  assert.equal(created.disposition, "CREATED");
  assert.equal(provider.lastRequest?.config.profileKey, "supertonic-f1-fr-v1");
  assert.equal(provider.lastRequest?.trace.productionRunId, productionRunId);
  assert.equal((await context.useCase.execute(input())).disposition, "REUSED");
  assert.equal(provider.calls, 1);

  const divergent = harness({ supertonicQualification: qualification });
  await assert.rejects(divergent.useCase.execute(input()), expectCode("AUDIO_MASTER_PROVIDER_RESULT_INVALID"));
  assert.equal(divergent.storage.objects.size, 0);
});

test("Supertonic resumes a checkpoint after the worker stops before AudioMaster preparation", async () => {
  const receiptId = "91000000-0000-4000-8000-000000000022";
  let checkpoint: VoiceSynthesisResult | undefined;
  const provider = new (class extends FakeVoiceProvider {
    public override async synthesize(request: VoiceSynthesisRequest): Promise<VoiceSynthesisResult> {
      const neutral = await super.synthesize(request);
      checkpoint = { ...neutral, usage: { inputCharacters: request.inputCharacters, billableCharacters: 0 }, metadata: { provider: "SUPERTONIC" } };
      return checkpoint;
    }
  })();
  const repository = new MemoryAudioMasterRepository();
  const prepare = repository.prepareArtifact.bind(repository);
  repository.prepareArtifact = async () => { throw new Error("Stopped before PREPARED"); };
  const qualification = { selection: supertonicF1QualificationV1, productionRunId };
  const context = harness({ repository, provider, supertonicQualification: qualification,
    async readSupertonicCheckpoint(id, request) {
      assert.equal(id, receiptId);
      assert.equal(request.trace.productionRunId, productionRunId);
      assert.ok(checkpoint);
      return checkpoint;
    },
  });
  await assert.rejects(context.useCase.execute(input()), /Stopped before PREPARED/u);
  assert.equal(provider.calls, 1);
  assert.equal(context.storage.objects.size, 0);

  repository.prepareArtifact = prepare;
  const saved = checkpoint;
  checkpoint = undefined;
  context.clock.advance(31_000);
  await assert.rejects(context.useCase.execute(input({ reconcileNativeVoiceCheckpointId: receiptId, leaseOwner: "reassigned-worker" })),
    expectCode("AUDIO_MASTER_RECONCILIATION_REQUIRED"));
  assert.equal(provider.calls, 1);
  assert.equal(context.storage.objects.size, 0);
  checkpoint = saved;
  context.clock.advance(31_000);
  const completed = await context.useCase.execute(input({ reconcileNativeVoiceCheckpointId: receiptId, leaseOwner: "reassigned-worker" }));
  assert.equal(completed.disposition, "CREATED");
  assert.equal(provider.calls, 1);
  assert.equal(context.storage.objects.size, 1);
});

test("Supertonic restores an absent prepared WAV without repeating synthesis, preparation or assessment", async () => {
  const receiptId = "91000000-0000-4000-8000-000000000022";
  const processor = new FakeAudioQualityProcessor();
  const resultState: { raw?: VoiceSynthesisResult; normalized?: Buffer } = {};
  const provider = new (class extends FakeVoiceProvider {
    public override async synthesize(request: VoiceSynthesisRequest): Promise<VoiceSynthesisResult> {
      const neutral = await super.synthesize(request);
      const normalized = Buffer.from(neutral.audio.bytes);
      normalized.writeInt16LE(1,44);
      resultState.normalized = normalized;
      processor.normalizedBytes = normalized;
      resultState.raw = { ...neutral, usage:{inputCharacters:request.inputCharacters,billableCharacters:0},metadata:{provider:"SUPERTONIC"} };
      return resultState.raw;
    }
  })();
  const repository = new MemoryAudioMasterRepository();
  const prepare = repository.prepareArtifact.bind(repository);
  repository.prepareArtifact = async data => {
    await prepare(data);
    throw new Error("Stopped after PREPARED and before PUT");
  };
  const context = harness({ repository,provider,processor,
    supertonicQualification:{selection:supertonicF1QualificationV1,productionRunId},
    async readSupertonicCheckpoint(id) {
      assert.equal(id,receiptId);
      assert.ok(resultState.raw);
      return resultState.raw;
    },
  });
  await assert.rejects(context.useCase.execute(input()), /Stopped after PREPARED and before PUT/u);
  assert.equal(context.storage.putCalls,0);
  const prepared = repository.lastPrepare;
  assert.ok(prepared);
  const resume = input({ leaseOwner:"reassigned-worker",reconcilePreparedArtifactId:prepared.artifact.id,
    reconcileNativeVoiceCheckpointId:receiptId });
  repository.prepareArtifact = prepare;

  context.clock.advance(31_000);
  assert.ok(resultState.raw);
  processor.normalizedBytes = resultState.raw.audio.bytes;
  await assert.rejects(context.useCase.execute(resume), expectCode("AUDIO_MASTER_RECONCILIATION_REQUIRED"));
  assert.equal(context.storage.putCalls,0);

  context.clock.advance(31_000);
  assert.ok(resultState.normalized);
  processor.normalizedBytes = resultState.normalized;
  const completed = await context.useCase.execute(resume);
  assert.equal(completed.artifactId,prepared.artifact.id);
  assert.equal(completed.audioSha256,prepared.artifact.sha256);
  assert.equal(completed.manifestSha256,prepared.manifestSha256);
  assert.equal(context.storage.putCalls,1);
  assert.equal(repository.prepareCalls,1);
  assert.equal(processor.analyzeCalls,2);
  assert.equal(processor.normalizeCalls,3);
  assert.equal(provider.calls,1);
});

test("Piper completion from a reconciled artefact never calls synthesis or rewrites storage", async () => {
  const provider = new (class extends FakeVoiceProvider {
    public override async synthesize(request: VoiceSynthesisRequest): Promise<VoiceSynthesisResult> {
      const neutral = await super.synthesize(request);
      return { ...neutral, usage: { inputCharacters: request.inputCharacters, billableCharacters: 0 }, metadata: { provider: "PIPER" } };
    }
  })();
  const qualification = { selection: piperSiwisQualificationV1, productionRunId };
  const missing = harness({ provider, internalPiperQualification: qualification });
  const wrongArtifact = "91000000-0000-4000-8000-000000000022";
  await assert.rejects(missing.useCase.execute(input({ reconcilePreparedArtifactId: wrongArtifact })), expectCode("AUDIO_MASTER_RECONCILIATION_REQUIRED"));
  assert.equal(provider.calls, 0);
  const exact = harness({ provider, internalPiperQualification: qualification });
  exact.repository.failFinalizeOnce = true;
  await assert.rejects(exact.useCase.execute(input()), expectCode("AUDIO_MASTER_FINALIZATION_FAILED"));
  const object = [...exact.storage.objects.values()][0];
  assert.ok(object);
  const artifactId = object.metadata["artifact-id"];
  assert.ok(typeof artifactId === "string");
  exact.clock.advance(31_000);
  const replay = await exact.useCase.execute(input({ reconcilePreparedArtifactId: artifactId, leaseOwner: "worker-reassigned" }));
  assert.equal(replay.artifactId, artifactId);
  assert.equal(provider.calls, 1);
  assert.equal(exact.storage.putCalls, 1);
});

test(
  "generates, validates, manifests, stores and finalizes one Audio Master",
  async () => {
    const context = harness();
    const result = await context.useCase.execute(input());
    const expectedBytes = context.provider.bytes;
    const expectedSha = createHash("sha256")
      .update(expectedBytes)
      .digest("hex");

    assert.equal(result.disposition, "CREATED");
    assert.equal(result.audioSha256, expectedSha);
    assert.equal(result.sizeBytes, expectedBytes.byteLength);
    assert.equal(result.durationMs, 101);
    assert.equal(result.audioQualityDecision, "WARNING");
    assert.equal(result.requiresReview, true);
    assert.match(result.manifestSha256, /^[0-9a-f]{64}$/u);
    assert.deepEqual(
      {
        provider: context.provider.calls,
        put: context.storage.putCalls,
        head: context.storage.headCalls,
        prepare: context.repository.prepareCalls,
        finalize: context.repository.finalizeCalls,
      },
      {
        provider: 1,
        put: 1,
        head: 1,
        prepare: 1,
        finalize: 1,
      },
    );

    const prepared = context.repository.lastPrepare;
    assert.ok(prepared);
    assert.equal(
      prepared.manifest.durationMs,
      result.durationMs,
    );
    assert.equal(
      prepared.manifest.inputCharacters + 2,
      prepared.manifest.billableCharacters,
    );
    assert.equal(
      JSON.stringify(prepared.manifest).includes("secret"),
      false,
    );
    assert.equal(
      prepared.manifest.schemaVersion,
      "audio-master-manifest-v2",
    );
    assert.equal(
      prepared.assessment.record.decision,
      "WARNING",
    );
    assert.equal(
      JSON.stringify(prepared.manifest).includes("Neural2"),
      false,
    );
  },
);

test(
  "persists FAIL evidence, skips upload, and forbids provider replay",
  async () => {
    const processor = new FakeAudioQualityProcessor();
    processor.outputOverrides = {
      fullScaleSampleCount: 1,
      clippedSampleCount: 1,
    };
    const context = harness({ processor });

    await assert.rejects(
      context.useCase.execute(input()),
      expectCode("AUDIO_QUALITY_CLIPPING"),
    );
    assert.equal(context.provider.calls, 1);
    assert.equal(context.repository.prepareCalls, 1);
    assert.equal(context.repository.qualityFailureCalls, 1);
    assert.equal(context.storage.putCalls, 0);
    assert.equal(
      context.repository.lastPrepare?.assessment.record
        .decision,
      "FAIL",
    );

    await assert.rejects(
      context.useCase.execute(
        input({
          attemptNumber: 2,
          leaseOwner: "worker-2",
        }),
      ),
      expectCode("AUDIO_MASTER_GENERATION_INVALID"),
    );
    assert.equal(context.provider.calls, 1);
  },
);

test("a successor production scopes voice acquisition while keeping narration bytes and retry identity", async () => {
  const original = harness();
  const first = await original.useCase.execute(input());
  const successor = harness();
  const request = input({
    productionRunId:"91000000-0000-4000-8000-000000000012",
    workflowRunId:"91000000-0000-4000-8000-000000000013",
    stepRunId:"91000000-0000-4000-8000-000000000014",
    scopeGenerationToProduction:true,
  });
  const second = await successor.useCase.execute(request);
  assert.notEqual(second.generationKey,first.generationKey);
  assert.notEqual(second.generationId,first.generationId);
  assert.match(first.generationKey,/^amg-v1-/u);
  assert.match(second.generationKey,/^amg-v2-/u);
  assert.equal(second.audioSha256,first.audioSha256);
  assert.equal(successor.repository.lastPrepare?.manifest.productionRunId,request.productionRunId);
  assert.equal(successor.provider.lastRequest?.trace.productionRunId,request.productionRunId);
  assert.equal(original.provider.lastRequest?.trace.productionRunId,undefined);
  const retry = await successor.useCase.execute(request);
  assert.equal(retry.generationId,second.generationId);
  assert.equal(retry.disposition,"REUSED");
  assert.equal(successor.provider.calls,1);
});

test(
  "retries prepared quality FAIL finalization without HEAD, upload, or provider replay",
  async () => {
    const processor = new FakeAudioQualityProcessor();
    processor.outputOverrides = {
      fullScaleSampleCount: 1,
      clippedSampleCount: 1,
    };
    const context = harness({ processor });
    context.repository.failQualityFinalizeOnce = true;

    await assert.rejects(
      context.useCase.execute(input()),
      expectCode("AUDIO_QUALITY_FINALIZATION_FAILED"),
    );
    assert.equal(context.provider.calls, 1);
    assert.equal(context.repository.prepareCalls, 1);
    assert.equal(context.repository.qualityFailureCalls, 1);
    assert.equal(context.storage.headCalls, 0);
    assert.equal(context.storage.putCalls, 0);

    context.repository.expireLease();
    await assert.rejects(
      context.useCase.execute(
        input({
          attemptNumber: 2,
          leaseOwner: "worker-2",
        }),
      ),
      expectCode("AUDIO_QUALITY_CLIPPING"),
    );
    assert.equal(context.provider.calls, 1);
    assert.equal(context.repository.prepareCalls, 1);
    assert.equal(context.repository.qualityFailureCalls, 2);
    assert.equal(context.storage.headCalls, 0);
    assert.equal(context.storage.putCalls, 0);
  },
);

test(
  "requires an APPROVED non-empty Script before provider access",
  async () => {
    const missing = harness({
      reader: new FakeScriptReader(null),
    });

    await assert.rejects(
      missing.useCase.execute(input()),
      expectCode("AUDIO_MASTER_SCRIPT_NOT_APPROVED"),
    );
    assert.equal(missing.provider.calls, 0);

    const malformed = harness({
      reader: new FakeScriptReader({
        ...script(),
        scriptText: "",
      }),
    });

    await assert.rejects(
      malformed.useCase.execute(input()),
      expectCode("AUDIO_MASTER_INPUT_INVALID"),
    );
    assert.equal(malformed.provider.calls, 0);
  },
);

test(
  "rejects oversized SSML and an altered official configuration before provider access",
  async () => {
    const context = harness();

    await assert.rejects(
      context.useCase.execute(
        input({
          limits: {
            ...input().limits,
            maxInputCharacters: 10,
          },
        }),
      ),
      expectCode("AUDIO_MASTER_INPUT_TOO_LONG"),
    );
    assert.equal(context.provider.calls, 0);

    const forged = Object.freeze({
      ...officialFrenchMvpVoiceConfigV1,
      contentHash: "0".repeat(64),
    }) as PublishedVoiceConfigVersion;

    assert.throws(
      () => harness({ voiceConfig: forged }),
      expectCode("AUDIO_MASTER_INPUT_INVALID"),
    );
  },
);

test(
  "rejects empty or wrong-encoding provider audio without storage",
  async () => {
    for (const mutate of [
      (provider: FakeVoiceProvider) => {
        provider.bytes = new Uint8Array();
      },
      (provider: FakeVoiceProvider) => {
        provider.encoding = "MP3";
      },
      (provider: FakeVoiceProvider) => {
        provider.bytes = createWav({ bitsPerSample: 8 });
      },
    ]) {
      const context = harness();
      mutate(context.provider);

      await assert.rejects(
        context.useCase.execute(input()),
      );
      assert.equal(context.provider.calls, 1);
      assert.equal(context.storage.putCalls, 0);
      assert.equal(context.repository.invalidateCalls, 1);
    }
  },
);

test(
  "rejects wrong WAV frequency and channel count",
  async () => {
    const cases = [
      {
        bytes: createWav({ sampleRateHertz: 22_050 }),
        code: "AUDIO_MASTER_WAV_SAMPLE_RATE_MISMATCH",
      },
      {
        bytes: createWav({ channels: 2 }),
        code: "AUDIO_MASTER_WAV_CHANNEL_MISMATCH",
      },
    ] as const;

    for (const fixture of cases) {
      const context = harness();
      context.provider.bytes = fixture.bytes;

      await assert.rejects(
        context.useCase.execute(input()),
        expectCode(fixture.code),
      );
      assert.equal(context.storage.putCalls, 0);
    }
  },
);

test(
  "reuses READY only after HEAD and produces one business effect across two calls",
  async () => {
    const context = harness();
    const created = await context.useCase.execute(input());
    const reused = await context.useCase.execute(
      input({ attemptNumber: 2, leaseOwner: "worker-2" }),
    );

    assert.equal(created.artifactId, reused.artifactId);
    assert.equal(reused.disposition, "REUSED");
    assert.equal(context.provider.calls, 1);
    assert.equal(context.storage.putCalls, 1);
    assert.equal(context.storage.headCalls, 2);
    assert.equal(context.repository.prepareCalls, 1);
    assert.equal(context.repository.finalizeCalls, 1);
  },
);

test("reconciles a historical READY Audio Master locally without provider replay", async () => {
  const context = harness({
    clock: new MutableClock(
      new Date("2026-07-29T10:00:00.000Z"),
      1,
    ),
  });
  const created = await context.useCase.execute(input());
  context.repository.dropTimingForHistoricalFixture();

  const reused = await context.useCase.execute(
    input({ attemptNumber: 2, leaseOwner: "worker-2" }),
  );

  assert.equal(reused.artifactId, created.artifactId);
  assert.equal(reused.provenance, "SEGMENT_ESTIMATE");
  assert.equal(context.repository.reconcileTimingCalls, 1);
  assert.equal(context.provider.calls, 1);
  assert.equal(context.storage.putCalls, 1);
  assert.equal(
    context.repository.lastReconcile?.timing.manifest.createdAt,
    context.repository.lastReconcile?.readyAt.toISOString(),
  );
});

test("rejects historical READY audio with absent or divergent quality evidence without replay", async () => {
  for (const diverge of [
    (repository: MemoryAudioMasterRepository) =>
      repository.dropAssessmentForHistoricalFixture(),
    (repository: MemoryAudioMasterRepository) =>
      repository.divergeAssessmentForHistoricalFixture(),
  ]) {
    const context = harness();
    await context.useCase.execute(input());
    diverge(context.repository);
    await assert.rejects(
      context.useCase.execute(
        input({
          attemptNumber: 2,
          leaseOwner: "worker-2",
        }),
      ),
      (error: unknown) =>
        error instanceof GenerateAudioMasterError &&
        (
          error.code ===
            "AUDIO_QUALITY_ASSESSMENT_MISSING" ||
          error.code ===
            "AUDIO_QUALITY_ASSESSMENT_DIVERGENT"
        ),
    );
    assert.equal(context.provider.calls, 1);
    assert.equal(context.storage.putCalls, 1);
  }
});

test("rejects READY Audio Quality evidence from another policy without replay", async () => {
  const context = harness();
  await context.useCase.execute(input());
  context.repository.divergeAssessmentPolicyForFixture();

  await assert.rejects(
    context.useCase.execute(
      input({
        attemptNumber: 2,
        leaseOwner: "worker-2",
      }),
    ),
    expectCode("AUDIO_QUALITY_ASSESSMENT_DIVERGENT"),
  );
  assert.equal(context.provider.calls, 1);
  assert.equal(context.storage.putCalls, 1);
});

test("reconciles concurrent historical READY requests with stable persisted evidence", async () => {
  const context = harness();
  const created = await context.useCase.execute(input());
  context.repository.dropTimingForHistoricalFixture();
  const first = new GenerateAudioMaster(
    context.reader,
    context.repository,
    context.storage,
    context.provider,
    context.processor,
    {
      now: new MutableClock(
        new Date("2031-01-01T00:00:00.000Z"),
      ).now,
    },
  );
  const second = new GenerateAudioMaster(
    context.reader,
    context.repository,
    context.storage,
    context.provider,
    context.processor,
    {
      now: new MutableClock(
        new Date("2042-02-02T00:00:00.000Z"),
      ).now,
    },
  );

  const [left, right] = await Promise.all([
    first.execute(
      input({ attemptNumber: 2, leaseOwner: "worker-2" }),
    ),
    second.execute(
      input({ attemptNumber: 3, leaseOwner: "worker-3" }),
    ),
  ]);

  assert.equal(left.timingId, right.timingId);
  assert.equal(left.timingHash, right.timingHash);
  assert.equal(left.artifactId, created.artifactId);
  assert.equal(right.artifactId, created.artifactId);
  assert.equal(left.disposition, "REUSED");
  assert.equal(right.disposition, "REUSED");
  assert.equal(context.provider.calls, 1);
  assert.equal(context.repository.prepareCalls, 1);
  assert.ok(context.repository.reconcileTimingCalls >= 1);
});

test("terminally propagates Script/SSML timing divergence after provider without replay", async () => {
  const context = harness({
    timingPreparer: (timingInput) =>
      prepareNarrativeTiming({
        ...timingInput,
        preparedSsml: Object.freeze({
          ...timingInput.preparedSsml,
          scriptOutputHash: "f".repeat(64),
        }),
      }),
  });

  await assert.rejects(
    context.useCase.execute(input()),
    (error: unknown) =>
      error instanceof GenerateAudioMasterError &&
      error.code === "NARRATIVE_TIMING_INVALID" &&
      !error.retryable,
  );
  assert.equal(context.provider.calls, 1);
  assert.equal(context.repository.invalidateCalls, 1);

  await assert.rejects(
    context.useCase.execute(
      input({ attemptNumber: 2, leaseOwner: "worker-2" }),
    ),
    expectCode("AUDIO_MASTER_GENERATION_INVALID"),
  );
  assert.equal(context.provider.calls, 1);
});

test("propagates historical Script/SSML timing divergence without provider replay", async () => {
  let calls = 0;
  const context = harness({
    timingPreparer: (timingInput) => {
      calls += 1;
      return prepareNarrativeTiming(
        calls === 1
          ? timingInput
          : {
              ...timingInput,
              preparedSsml: Object.freeze({
                ...timingInput.preparedSsml,
                scriptVersionId:
                  "91000000-0000-4000-8000-000000000099",
              }),
            },
      );
    },
  });
  await context.useCase.execute(input());
  context.repository.dropTimingForHistoricalFixture();

  await assert.rejects(
    context.useCase.execute(
      input({ attemptNumber: 2, leaseOwner: "worker-2" }),
    ),
    (error: unknown) =>
      error instanceof GenerateAudioMasterError &&
      error.code === "NARRATIVE_TIMING_INVALID" &&
      !error.retryable,
  );
  assert.equal(context.provider.calls, 1);
  assert.equal(context.repository.reconcileTimingCalls, 0);
});

test("classifies persisted timing divergence as permanent without provider replay", async () => {
  const context = harness();
  await context.useCase.execute(input());
  context.repository.dropTimingForHistoricalFixture();
  context.repository.reconcileTimingError =
    new NarrativeTimingPersistenceError("persisted bounds diverge");

  await assert.rejects(
    context.useCase.execute(
      input({ attemptNumber: 2, leaseOwner: "worker-2" }),
    ),
    (error: unknown) =>
      error instanceof GenerateAudioMasterError &&
      error.code === "NARRATIVE_TIMING_DIVERGENT" &&
      !error.retryable &&
      !error.reconcileBeforeReplay,
  );
  assert.equal(context.provider.calls, 1);
});

test("classifies technical timing reconciliation failure as retryable without provider replay", async () => {
  const context = harness();
  await context.useCase.execute(input());
  context.repository.dropTimingForHistoricalFixture();
  context.repository.reconcileTimingError =
    new Error("temporary database failure");

  await assert.rejects(
    context.useCase.execute(
      input({ attemptNumber: 2, leaseOwner: "worker-2" }),
    ),
    (error: unknown) =>
      error instanceof GenerateAudioMasterError &&
      error.code === "NARRATIVE_TIMING_RECONCILIATION_FAILED" &&
      error.retryable &&
      error.reconcileBeforeReplay,
  );
  assert.equal(context.provider.calls, 1);
});

test("persists complete provider marks as bounded timing evidence", async () => {
  const provider = new FakeVoiceProvider();
  const prepared = buildAudioMasterSsml({
    scriptVersion: script(),
    voiceConfig: officialFrenchMvpVoiceConfigV1,
    maxInputCharacters: 5_000,
  });
  provider.timepoints = prepared.units.map((unit, index) => ({
    markName: unit.markName,
    timeMs: [0, 30, 70][index]!,
  }));
  const context = harness({ provider });

  const result = await context.useCase.execute(input());

  assert.equal(result.provenance, "PROVIDER_MARKS");
  assert.equal(
    context.repository.lastPrepare?.timing.record.units.at(-1)?.endMs,
    result.audioDurationMs,
  );
});

test("terminally invalidates a valid WAV too short for all ScriptUnits", async () => {
  const provider = new FakeVoiceProvider();
  provider.bytes = createWav({ sampleFrames: 1 });
  provider.declaredDurationMs = 1;
  const context = harness({ provider });

  await assert.rejects(
    context.useCase.execute(input()),
    expectCode("NARRATIVE_TIMING_AUDIO_TOO_SHORT"),
  );
  assert.equal(context.provider.calls, 1);
  assert.equal(context.repository.invalidateCalls, 1);

  await assert.rejects(
    context.useCase.execute(
      input({ attemptNumber: 2, leaseOwner: "worker-2" }),
    ),
    expectCode("AUDIO_MASTER_GENERATION_INVALID"),
  );
  assert.equal(context.provider.calls, 1);
});

test(
  "BUSY and INVALID never call provider or storage",
  async () => {
    const busy = harness();
    const first = busy.useCase.execute(input());
    const second = busy.useCase.execute(
      input({ leaseOwner: "worker-2" }),
    );
    const settled = await Promise.allSettled([first, second]);

    assert.deepEqual(
      settled.map((item) => item.status).sort(),
      ["fulfilled", "rejected"],
    );
    assert.equal(busy.provider.calls, 1);
    assert.equal(busy.storage.putCalls, 1);

    const invalid = harness();
    invalid.provider.error = new VoiceProviderError({
      classification: "PERMANENT",
      code: "FAKE_PERMANENT",
      message: "permanent",
    });

    await assert.rejects(
      invalid.useCase.execute(input()),
      expectCode("AUDIO_MASTER_PROVIDER_FAILED"),
    );
    await assert.rejects(
      invalid.useCase.execute(
        input({ attemptNumber: 2, leaseOwner: "worker-2" }),
      ),
      expectCode("AUDIO_MASTER_GENERATION_INVALID"),
    );
    assert.equal(invalid.provider.calls, 1);
    assert.equal(invalid.storage.putCalls, 0);
  },
);

test(
  "recovers T-002 after upload without a second provider call or put",
  async () => {
    const context = harness();
    context.repository.failFinalizeOnce = true;

    await assert.rejects(
      context.useCase.execute(input()),
      expectCode("AUDIO_MASTER_FINALIZATION_FAILED"),
    );
    context.clock.advance(31_000);

    const recovered = await context.useCase.execute(
      input({ attemptNumber: 2, leaseOwner: "worker-2" }),
    );

    assert.equal(recovered.disposition, "CREATED");
    assert.equal(context.provider.calls, 1);
    assert.equal(context.storage.putCalls, 1);
    assert.equal(context.storage.headCalls, 2);
    assert.equal(context.repository.prepareCalls, 1);
    assert.equal(context.repository.finalizeCalls, 2);
  },
);

test(
  "prepared but absent storage requires reconciliation without provider replay",
  async () => {
    const context = harness();
    context.repository.failFinalizeOnce = true;

    await assert.rejects(
      context.useCase.execute(input()),
      expectCode("AUDIO_MASTER_FINALIZATION_FAILED"),
    );
    context.storage.objects.clear();
    context.clock.advance(31_000);

    await assert.rejects(
      context.useCase.execute(
        input({ attemptNumber: 2, leaseOwner: "worker-2" }),
      ),
      expectCode("AUDIO_MASTER_RECONCILIATION_REQUIRED"),
    );
    assert.equal(context.provider.calls, 1);
    assert.equal(context.storage.putCalls, 1);
  },
);

test(
  "READY missing or divergent objects never return REUSED",
  async () => {
    for (const divergence of ["MISSING", "CHECKSUM"] as const) {
      const context = harness();
      const created = await context.useCase.execute(input());

      if (divergence === "MISSING") {
        context.storage.objects.clear();
      } else {
        const stored = context.storage.objects.get(
          created.objectKey,
        );
        assert.ok(stored);
        context.storage.objects.set(
          created.objectKey,
          {
            ...stored,
            sha256: "f".repeat(64),
          },
        );
      }

      await assert.rejects(
        context.useCase.execute(
          input({
            attemptNumber: 2,
            leaseOwner: "worker-2",
          }),
        ),
        expectCode(
          divergence === "MISSING"
            ? "AUDIO_MASTER_READY_OBJECT_MISSING"
            : "AUDIO_MASTER_OBJECT_DIVERGENT",
        ),
      );
      assert.equal(context.provider.calls, 1);
      assert.equal(context.storage.putCalls, 1);
    }
  },
);

test(
  "accepts conforming ALREADY_EXISTS and uncertain put reconciliation",
  async () => {
    for (const mode of [
      "ALREADY_EXISTS",
      "UNCERTAIN_STORED",
      "UNCERTAIN_ABSENT_ONCE",
    ] as const) {
      const context = harness({
        storage: new FakeObjectStorage(mode),
      });
      const result = await context.useCase.execute(input());

      assert.equal(result.disposition, "CREATED");
      assert.equal(context.provider.calls, 1);

      if (mode === "UNCERTAIN_ABSENT_ONCE") {
        assert.equal(context.storage.putCalls, 2);
        assert.equal(context.storage.headCalls, 2);
      } else {
        assert.equal(context.storage.putCalls, 1);
        assert.equal(context.storage.headCalls, 1);
      }
    }
  },
);

test(
  "maps TRANSIENT and UNKNOWN_RESULT without blind retry",
  async () => {
    const transient = harness();
    transient.provider.error = new VoiceProviderError({
      classification: "TRANSIENT",
      code: "FAKE_TRANSIENT",
      message: "transient",
      retryAfterMs: 250,
    });

    await assert.rejects(
      transient.useCase.execute(input()),
      (error: unknown) =>
        error instanceof GenerateAudioMasterError &&
        error.code ===
          "AUDIO_MASTER_PROVIDER_TRANSIENT" &&
        error.retryable &&
        error.retryAfterMs === 250,
    );
    assert.equal(transient.repository.invalidateCalls, 0);

    const unknown = harness();
    unknown.provider.error = new VoiceProviderError({
      classification: "UNKNOWN_RESULT",
      code: "FAKE_UNKNOWN",
      message: "unknown",
    });

    await assert.rejects(
      unknown.useCase.execute(input()),
      (error: unknown) =>
        error instanceof GenerateAudioMasterError &&
        error.code ===
          "AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT" &&
        error.reconcileBeforeReplay,
    );
    await assert.rejects(
      unknown.useCase.execute(
        input({ attemptNumber: 2, leaseOwner: "worker-2" }),
      ),
      expectCode("AUDIO_MASTER_GENERATION_INVALID"),
    );
    assert.equal(unknown.provider.calls, 1);
    assert.equal(unknown.repository.invalidateCalls, 1);
  },
);

test(
  "divergent prepared object is invalidated without overwrite or deletion",
  async () => {
    const context = harness();
    context.repository.failFinalizeOnce = true;

    const first = context.useCase.execute(input());
    await assert.rejects(
      first,
      expectCode("AUDIO_MASTER_FINALIZATION_FAILED"),
    );
    const [key, stored] =
      [...context.storage.objects.entries()][0] ?? [];
    assert.ok(key);
    assert.ok(stored);
    context.storage.objects.set(key, {
      ...stored,
      sha256: "f".repeat(64),
    });
    context.clock.advance(31_000);

    await assert.rejects(
      context.useCase.execute(
        input({ attemptNumber: 2, leaseOwner: "worker-2" }),
      ),
      expectCode("AUDIO_MASTER_OBJECT_DIVERGENT"),
    );
    assert.equal(context.provider.calls, 1);
    assert.equal(context.storage.putCalls, 1);
    assert.equal(context.repository.invalidateCalls, 1);
    assert.equal(context.storage.objects.has(key), true);
    assert.equal(
      Object.hasOwn(context.storage, "delete"),
      false,
    );
  },
);
