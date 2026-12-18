import { createHash } from "node:crypto";

import {
  createNarrativeTiming,
  createScriptVersion,
  type AudioQualityMeasurements,
  type NarrativeTiming,
  type ScriptOutputV1,
  type ScriptVersion,
} from "@mediapilot/domain";

import {
  GenerateAudioMaster,
  NarrativeTimingPersistenceError,
  canonicalizeJsonValue,
  createApprovedScriptForAudio,
  createNarrativeTimingMarkName,
  inspectPcmS16leWav,
  type AcquireAudioMasterGenerationInput,
  type AcquireAudioMasterGenerationResult,
  type AnalyzeAudioQualityResult,
  type ApprovedScriptForAudio,
  type ApprovedScriptForAudioReader,
  type AudioMasterArtifactEvidenceRecord,
  type AudioMasterGenerationRecord,
  type AudioMasterManifestV1,
  type AudioMasterPairRecord,
  type AudioMasterRepository,
  type AudioMixNarrationV1,
  type AudioQualityAssessmentEvidenceRecord,
  type AudioQualityProcessor,
  type FinalizeAudioMasterReadyInput,
  type FinalizeAudioQualityFailureInput,
  type GenerateAudioMasterInput,
  type GenerateAudioMasterResult,
  type InvalidateAudioMasterInput,
  type NarrativeTimingEvidenceRecord,
  type ObjectStorage,
  type ObjectStorageHeadResult,
  type ObjectStorageObject,
  type ObjectStoragePutIfAbsentRequest,
  type ObjectStoragePutIfAbsentResult,
  type PrepareAudioMasterArtifactInput,
  type ReconcileReadyNarrativeTimingInput,
  type VoiceProvider,
  type VoiceSynthesisRequest,
  type VoiceSynthesisResult,
} from "../../src/index.js";

/** Test/evidence-only identities for the replayable S9-007 graph. */
export interface S9007AudioMasterIdentities {
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly scriptVersionId: string;
  readonly storyId: string;
  readonly correlationId: string;
  readonly scriptUnitIds: readonly [string, string, string];
}

export const s9007AudioMasterIdentities:
  S9007AudioMasterIdentities = Object.freeze({
    workspaceId: "s9-007-workspace",
    productionRunId: "s9-007-run",
    workflowRunId: "s9-007-workflow-run",
    stepRunId: "s9-007-audio-master-step",
    scriptVersionId: "s9-007-script",
    storyId: "s9-007-story",
    correlationId: "s9-007-correlation",
    scriptUnitIds: Object.freeze([
      "s9-007-script-unit-1",
      "s9-007-script-unit-2",
      "s9-007-script-unit-3",
    ]) as readonly [string, string, string],
  });

export const s9007AudioDurationMs = 3_000;
export const s9007AudioCreatedAt =
  "2026-08-09T12:00:00.000Z";

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function requireValue<T>(
  value: T | null,
  field: string,
): T {
  if (value === null) {
    throw new Error(`S9-007 Audio Master fixture is missing ${field}.`);
  }

  return value;
}

/** A byte-stable, non-silent PCM S16LE mono WAV at 24 kHz. */
export function createS9007DeterministicWav(
  sampleFrames = (s9007AudioDurationMs * 24_000) / 1_000,
): Uint8Array {
  const sampleRateHertz = 24_000;
  if (!Number.isSafeInteger(sampleFrames) || sampleFrames < 1) {
    throw new Error("S9-007 deterministic WAV sampleFrames must be positive.");
  }
  const dataBytes = sampleFrames * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const writeText = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  writeText(0, "RIFF");
  view.setUint32(4, bytes.byteLength - 8, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRateHertz, true);
  view.setUint32(28, sampleRateHertz * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, dataBytes, true);

  for (let frame = 0; frame < sampleFrames; frame += 1) {
    const sample = frame % 120 < 60 ? 2_000 : -2_000;
    view.setInt16(44 + frame * 2, sample, true);
  }

  return bytes;
}

function wordCount(texts: readonly string[]): number {
  return texts.reduce(
    (total, text) =>
      total + text.trim().split(/\s+/u).length,
    0,
  );
}

export function createS9007ScriptVersion(
  identities: S9007AudioMasterIdentities,
  factNarration =
    "Autorités liées vérifiées.",
): ScriptVersion {
  const texts = Object.freeze([
    "Preuve cohérente validée.",
    factNarration,
    "Manifeste final vérifié.",
  ]) as readonly [string, string, string];
  const structuredOutput: ScriptOutputV1 = Object.freeze({
    titleCandidate: "Preuve S9-007 cohérente",
    hook: texts[0],
    sections: Object.freeze([
      Object.freeze({
        heading: "Graphe déterministe",
        narration: texts[1],
        factIds: Object.freeze(["s9-007-fact-1"]),
        visualIntent: "Montrer les autorités liées.",
      }),
    ]),
    conclusion: texts[2],
    metadata: Object.freeze({
      wordCount: wordCount(texts),
      estimatedDurationSeconds: 3,
    }),
    warnings: Object.freeze([]),
  });
  const outputHash = sha256(
    canonicalizeJsonValue(structuredOutput),
  );
  const unitTypes = ["HOOK", "FACT", "OUTRO"] as const;
  const visualIntents = [
    "Ouverture éditoriale.",
    "Montrer les autorités liées.",
    "Conclusion éditoriale.",
  ] as const;

  return createScriptVersion({
    id: identities.scriptVersionId,
    storyId: identities.storyId,
    versionNumber: 1,
    formatKey: "s9-007-evidence",
    promptVersionId: "s9-007-prompt-v1",
    providerRunId: null,
    language: "fr",
    storyVersion: 1,
    factsVersion: 1,
    outputSchemaId: "script-output-v1",
    inputHash: sha256(
      `s9-007-script-input\0${outputHash}`,
    ),
    outputHash,
    structuredOutput,
    titleCandidate: structuredOutput.titleCandidate,
    scriptText: texts.join("\n\n"),
    wordCount: structuredOutput.metadata.wordCount,
    estimatedDurationMs: s9007AudioDurationMs,
    factMap: Object.freeze({
      version: 1,
      units: Object.freeze([
        Object.freeze({ position: 1, factIds: Object.freeze([]) }),
        Object.freeze({
          position: 2,
          factIds: Object.freeze(["s9-007-fact-1"]),
        }),
        Object.freeze({ position: 3, factIds: Object.freeze([]) }),
      ]),
    }),
    status: "APPROVED",
    approvedBy: "s9-007-reviewer",
    approvedAt: new Date("2026-08-09T11:59:00.000Z"),
    createdAt: new Date("2026-08-09T11:58:00.000Z"),
    units: identities.scriptUnitIds.map((id, index) => ({
      id,
      scriptVersionId: identities.scriptVersionId,
      position: index + 1,
      unitType: unitTypes[index]!,
      text: texts[index]!,
      visualIntent: visualIntents[index]!,
      factIds:
        index === 1
          ? Object.freeze(["s9-007-fact-1"])
          : Object.freeze([]),
      estimatedDurationMs: 1_000,
    })),
  });
}

export function projectS9007ApprovedScript(
  identities: S9007AudioMasterIdentities,
  scriptVersion: ScriptVersion,
): ApprovedScriptForAudio {
  return createApprovedScriptForAudio({
    id: scriptVersion.id,
    workspaceId: identities.workspaceId,
    outputHash: scriptVersion.outputHash,
    language: "fr-FR",
    scriptText: scriptVersion.scriptText,
    estimatedDurationMs: scriptVersion.estimatedDurationMs,
    units: scriptVersion.units.map((unit) => ({
      id: unit.id,
      position: unit.position,
      unitType: unit.unitType,
      text: unit.text,
    })),
  });
}

export class S9007ApprovedScriptReader
  implements ApprovedScriptForAudioReader {
  public calls = 0;

  public constructor(
    public readonly script: ApprovedScriptForAudio,
  ) {}

  public async findApprovedById(
    input: Readonly<{
      workspaceId: string;
      scriptVersionId: string;
    }>,
  ): Promise<ApprovedScriptForAudio | null> {
    this.calls += 1;
    return input.workspaceId === this.script.workspaceId &&
      input.scriptVersionId === this.script.id
      ? this.script
      : null;
  }
}

export class S9007MemoryAudioMasterRepository
  implements AudioMasterRepository {
  public acquireCalls = 0;
  public prepareCalls = 0;
  public finalizeCalls = 0;
  public reconcileTimingCalls = 0;
  public invalidateCalls = 0;
  public qualityFailureCalls = 0;
  public lastPrepare: PrepareAudioMasterArtifactInput | null = null;

  private generationValue: AudioMasterGenerationRecord | null = null;
  private artifactValue: AudioMasterArtifactEvidenceRecord | null = null;
  private timingValue: NarrativeTimingEvidenceRecord | null = null;
  private assessmentValue:
    AudioQualityAssessmentEvidenceRecord | null = null;

  public get generation(): AudioMasterGenerationRecord {
    return requireValue(this.generationValue, "generation");
  }

  public get artifact(): AudioMasterArtifactEvidenceRecord {
    return requireValue(this.artifactValue, "artifact");
  }

  public get timing(): NarrativeTimingEvidenceRecord {
    return requireValue(this.timingValue, "NarrativeTiming");
  }

  public get assessment(): AudioQualityAssessmentEvidenceRecord {
    return requireValue(
      this.assessmentValue,
      "Audio Quality assessment",
    );
  }

  private pair(): AudioMasterPairRecord {
    const generation = this.generation;
    return Object.freeze({
      ...generation,
      generation,
      timing: this.timing,
      assessment: this.assessment,
    });
  }

  public async acquire(
    input: AcquireAudioMasterGenerationInput,
  ): Promise<AcquireAudioMasterGenerationResult> {
    this.acquireCalls += 1;

    if (this.generationValue === null) {
      this.generationValue = Object.freeze({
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

      return Object.freeze({
        outcome: "ACQUIRED",
        generation: this.generationValue,
        artifact: null,
        timing: null,
        assessment: null,
      });
    }

    if (
      this.generationValue.workspaceId !== input.workspaceId ||
      this.generationValue.generationKey !== input.generationKey
    ) {
      throw new Error("S9-007 generation identity conflict.");
    }

    if (this.generationValue.status === "READY") {
      return Object.freeze({
        outcome: "READY",
        generation: this.generationValue,
        artifact: this.artifact,
        timing: this.timing,
        assessment: this.assessment,
      });
    }

    if (this.generationValue.status === "INVALID") {
      return Object.freeze({
        outcome: "INVALID",
        generation: this.generationValue,
      });
    }

    return Object.freeze({
      outcome: "BUSY",
      generation: this.generationValue,
    });
  }

  public async prepareArtifact(
    input: PrepareAudioMasterArtifactInput,
  ): Promise<AudioMasterPairRecord> {
    this.prepareCalls += 1;
    const generation = this.generation;
    if (
      input.generationId !== generation.id ||
      input.workspaceId !== generation.workspaceId ||
      input.expectedVersion !== generation.version ||
      input.leaseOwner !== generation.leaseOwner
    ) {
      throw new Error("S9-007 prepare precondition failed.");
    }

    this.artifactValue = Object.freeze({
      id: input.artifact.id,
      objectKey: input.artifact.objectKey,
      sizeBytes: input.artifact.sizeBytes,
      sha256: input.artifact.sha256,
      durationMs: input.artifact.durationMs,
    });
    this.timingValue = input.timing.record;
    this.assessmentValue = input.assessment.record;
    this.lastPrepare = input;
    this.generationValue = Object.freeze({
      ...generation,
      artifactId: input.artifact.id,
      manifestSha256: input.manifestSha256,
      version: generation.version + 1,
    });

    return this.pair();
  }

  public async finalizeReady(
    input: FinalizeAudioMasterReadyInput,
  ): Promise<AudioMasterPairRecord> {
    this.finalizeCalls += 1;
    const generation = this.generation;
    const artifact = this.artifact;
    if (
      input.generationId !== generation.id ||
      input.workspaceId !== generation.workspaceId ||
      input.artifactId !== artifact.id ||
      input.expectedVersion !== generation.version ||
      input.leaseOwner !== generation.leaseOwner ||
      input.verifiedObjectKey !== artifact.objectKey ||
      input.verifiedSizeBytes !== artifact.sizeBytes ||
      input.verifiedSha256 !== artifact.sha256
    ) {
      throw new Error("S9-007 READY precondition failed.");
    }

    this.generationValue = Object.freeze({
      ...generation,
      status: "READY",
      leaseOwner: null,
      leaseExpiresAt: null,
      version: generation.version + 1,
      readyAt: new Date(input.readyAt.getTime()),
    });
    this.timingValue = Object.freeze({
      ...this.timing,
      status: "READY",
    });
    this.assessmentValue = Object.freeze({
      ...this.assessment,
      status: "READY",
    });

    return this.pair();
  }

  public async reconcileReadyTiming(
    input: ReconcileReadyNarrativeTimingInput,
  ): Promise<NarrativeTimingEvidenceRecord> {
    this.reconcileTimingCalls += 1;
    if (
      this.generation.status !== "READY" ||
      input.generationId !== this.generation.id ||
      input.workspaceId !== this.generation.workspaceId ||
      input.artifactId !== this.artifact.id
    ) {
      throw new NarrativeTimingPersistenceError(
        "S9-007 timing reconciliation precondition failed.",
      );
    }
    const ready = Object.freeze({
      ...input.timing.record,
      status: "READY" as const,
    });
    if (
      this.timingValue !== null &&
      canonicalizeJsonValue(this.timingValue) !==
        canonicalizeJsonValue(ready)
    ) {
      throw new NarrativeTimingPersistenceError(
        "S9-007 persisted timing diverges.",
      );
    }
    this.timingValue = ready;
    return ready;
  }

  public async invalidate(
    input: InvalidateAudioMasterInput,
  ): Promise<AudioMasterGenerationRecord> {
    this.invalidateCalls += 1;
    const generation = this.generation;
    this.generationValue = Object.freeze({
      ...generation,
      status: "INVALID",
      leaseOwner: null,
      leaseExpiresAt: null,
      invalidCode: input.invalidCode,
      version: generation.version + 1,
    });
    return this.generationValue;
  }

  public async finalizeQualityFailure(
    input: FinalizeAudioQualityFailureInput,
  ): Promise<AudioQualityAssessmentEvidenceRecord> {
    this.qualityFailureCalls += 1;
    this.assessmentValue = Object.freeze({
      ...this.assessment,
      status: "READY",
    });
    await this.invalidate(input);
    return this.assessmentValue;
  }
}

export interface S9007StoredObject {
  readonly object: ObjectStorageObject;
  readonly bytes: Uint8Array;
}

export class S9007MemoryObjectStorage implements ObjectStorage {
  public putCalls = 0;
  public headCalls = 0;
  public readonly values = new Map<string, S9007StoredObject>();

  public async putIfAbsent(
    request: ObjectStoragePutIfAbsentRequest,
  ): Promise<ObjectStoragePutIfAbsentResult> {
    this.putCalls += 1;
    const existing = this.values.get(request.objectKey);
    if (existing !== undefined) {
      return Object.freeze({
        outcome: "ALREADY_EXISTS",
        object: existing.object,
      });
    }
    const object: ObjectStorageObject = Object.freeze({
      objectKey: request.objectKey,
      mimeType: request.mimeType,
      sizeBytes: request.bytes.byteLength,
      sha256: request.sha256,
      metadata: request.metadata,
    });
    this.values.set(
      request.objectKey,
      Object.freeze({
        object,
        bytes: Uint8Array.from(request.bytes),
      }),
    );
    return Object.freeze({ outcome: "CREATED", object });
  }

  public async head(
    objectKey: string,
  ): Promise<ObjectStorageHeadResult> {
    this.headCalls += 1;
    const stored = this.values.get(objectKey);
    return stored === undefined
      ? Object.freeze({ exists: false })
      : Object.freeze({ exists: true, object: stored.object });
  }

  public get(objectKey: string): S9007StoredObject {
    return requireValue(
      this.values.get(objectKey) ?? null,
      `Object Storage key ${objectKey}`,
    );
  }
}

export class S9007DeterministicVoiceProvider
  implements VoiceProvider {
  public calls = 0;
  public readonly bytes: Uint8Array;
  public readonly durationMs: number;

  public constructor(
    private readonly script: ApprovedScriptForAudio,
    sampleFrames?: number,
  ) {
    this.bytes = createS9007DeterministicWav(sampleFrames);
    this.durationMs = inspectPcmS16leWav({
      bytes: this.bytes,
      expectedSampleRateHertz: 24_000,
      expectedChannels: 1,
    }).durationMs;
  }

  public async synthesize(
    request: VoiceSynthesisRequest,
  ): Promise<VoiceSynthesisResult> {
    this.calls += 1;
    const timepoints = this.script.units.map((unit, index) =>
      Object.freeze({
        markName: createNarrativeTimingMarkName({
          scriptVersionId: this.script.id,
          scriptUnitId: unit.id,
          position: unit.position,
        }),
        timeMs: index * 1_000,
      }),
    );

    return Object.freeze({
      audio: Object.freeze({
        bytes: Uint8Array.from(this.bytes),
        encoding: "WAV_PCM_S16LE",
        sampleRateHertz: 24_000,
        durationMs: this.durationMs,
      }),
      timepoints: Object.freeze(timepoints),
      usage: Object.freeze({
        inputCharacters: request.inputCharacters,
        billableCharacters: request.inputCharacters,
      }),
      metadata: Object.freeze({
        provider: "s9-007-deterministic-voice-fixture",
        providerRequestId: "s9-007-provider-request",
      }),
    });
  }
}

function passingMeasurements(
  bytes: Uint8Array,
): AudioQualityMeasurements {
  const wav = inspectPcmS16leWav({
    bytes,
    expectedSampleRateHertz: 24_000,
    expectedChannels: 1,
  });
  return Object.freeze({
    durationMs: wav.durationMs,
    sampleFrames: wav.sampleFrames,
    samplePeakDbfs: -24.29,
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

export class S9007DeterministicAudioQualityProcessor
  implements AudioQualityProcessor {
  public analyzeCalls = 0;
  public normalizeCalls = 0;

  private readonly proof = Object.freeze({
    implementationVersion:
      "s9-007-deterministic-audio-quality-v1",
    commandPolicyVersion:
      "s9-007-deterministic-audio-quality-policy-v1",
    measurementStandard: "ITU-R_BS_1770-4",
  });

  public async analyze(
    input: Parameters<AudioQualityProcessor["analyze"]>[0],
  ): Promise<AnalyzeAudioQualityResult> {
    this.analyzeCalls += 1;
    return Object.freeze({
      measurements: passingMeasurements(input.bytes),
      processorProof: this.proof,
    });
  }

  public async normalize(
    input: Parameters<AudioQualityProcessor["normalize"]>[0],
  ) {
    this.normalizeCalls += 1;
    return Object.freeze({
      bytes: Uint8Array.from(input.bytes),
      processorProof: this.proof,
      normalizationMode: "TWO_PASS" as const,
      firstPass: Object.freeze({
        integratedLoudnessLufs: -23,
        truePeakDbtp: -2,
        loudnessRangeLu: 7,
        thresholdLufs: -33,
        targetOffsetLu: 0,
      }),
      secondPass: Object.freeze({
        integratedLoudnessLufs: -23,
        truePeakDbtp: -2,
        loudnessRangeLu: 7,
        thresholdLufs: -33,
        targetOffsetLu: 0,
      }),
    });
  }
}

export class S9007FixedClock {
  public constructor(
    private readonly value = new Date(s9007AudioCreatedAt),
  ) {}

  public now = (): Date => new Date(this.value.getTime());
}

export interface S9007AudioMasterHarness {
  readonly identities: S9007AudioMasterIdentities;
  readonly scriptVersion: ScriptVersion;
  readonly approvedScript: ApprovedScriptForAudio;
  readonly input: GenerateAudioMasterInput;
  readonly reader: S9007ApprovedScriptReader;
  readonly repository: S9007MemoryAudioMasterRepository;
  readonly storage: S9007MemoryObjectStorage;
  readonly provider: S9007DeterministicVoiceProvider;
  readonly processor: S9007DeterministicAudioQualityProcessor;
  readonly clock: S9007FixedClock;
  readonly useCase: GenerateAudioMaster;
}

export interface CreateS9007AudioMasterHarnessOptions {
  readonly identities: S9007AudioMasterIdentities;
  readonly factNarration?: string;
  readonly audioSampleFrames?: number;
}

export function createS9007AudioMasterHarness(
  options: CreateS9007AudioMasterHarnessOptions,
): S9007AudioMasterHarness {
  const identities = Object.freeze({
    ...options.identities,
    scriptUnitIds: Object.freeze([
      ...options.identities.scriptUnitIds,
    ]) as readonly [string, string, string],
  });
  const scriptVersion = createS9007ScriptVersion(
    identities,
    options.factNarration,
  );
  const approvedScript = projectS9007ApprovedScript(
    identities,
    scriptVersion,
  );
  const reader = new S9007ApprovedScriptReader(approvedScript);
  const repository = new S9007MemoryAudioMasterRepository();
  const storage = new S9007MemoryObjectStorage();
  const provider = new S9007DeterministicVoiceProvider(
    approvedScript,
    options.audioSampleFrames,
  );
  const processor =
    new S9007DeterministicAudioQualityProcessor();
  const clock = new S9007FixedClock();
  const input: GenerateAudioMasterInput = Object.freeze({
    workspaceId: identities.workspaceId,
    productionRunId: identities.productionRunId,
    workflowRunId: identities.workflowRunId,
    stepRunId: identities.stepRunId,
    scriptVersionId: identities.scriptVersionId,
    correlationId: identities.correlationId,
    attemptNumber: 1,
    leaseOwner: "s9-007-evidence-worker",
    limits: Object.freeze({
      maxInputCharacters: 5_000,
      maxAudioBytes: 1_000_000,
      timeoutMs: 10_000,
      maxAttempts: 3,
      leaseDurationMs: 30_000,
    }),
  });
  const useCase = new GenerateAudioMaster(
    reader,
    repository,
    storage,
    provider,
    processor,
    { now: clock.now },
  );

  return Object.freeze({
    identities,
    scriptVersion,
    approvedScript,
    input,
    reader,
    repository,
    storage,
    provider,
    processor,
    clock,
    useCase,
  });
}

export interface GenerateS9007AudioMasterFixtureOptions {
  readonly identities?: S9007AudioMasterIdentities;
  readonly factNarration?: string;
  readonly audioSampleFrames?: number;
}

export interface S9007AudioMasterStorageProof {
  readonly putCalls: number;
  readonly headCalls: number;
  readonly objectKeys: readonly string[];
  readonly objectKey: string;
  readonly object: ObjectStorageObject;
  readonly bytesSha256: string;
}

export interface S9007AudioMasterFixture
  extends S9007AudioMasterHarness {
  readonly result: GenerateAudioMasterResult;
  readonly retryResult: GenerateAudioMasterResult;
  readonly generation: AudioMasterGenerationRecord;
  readonly artifact: AudioMasterArtifactEvidenceRecord;
  readonly narrativeTiming: NarrativeTimingEvidenceRecord;
  readonly qualityAssessment:
    AudioQualityAssessmentEvidenceRecord;
  readonly audioMasterManifest: AudioMasterManifestV1;
  readonly audioMasterManifestSha256: string;
  readonly audioBytes: Uint8Array;
  readonly narration: AudioMixNarrationV1;
  readonly storageProof: S9007AudioMasterStorageProof;
}

export async function generateS9007AudioMasterFixture(
  options: GenerateS9007AudioMasterFixtureOptions = {},
): Promise<S9007AudioMasterFixture> {
  const harness = createS9007AudioMasterHarness({
    identities:
      options.identities ?? s9007AudioMasterIdentities,
    ...(options.factNarration === undefined
      ? {}
      : { factNarration: options.factNarration }),
    ...(options.audioSampleFrames === undefined
      ? {}
      : { audioSampleFrames: options.audioSampleFrames }),
  });
  const result = await harness.useCase.execute(harness.input);
  const retryResult = await harness.useCase.execute({
    ...harness.input,
    attemptNumber: 2,
  });
  const prepared = requireValue(
    harness.repository.lastPrepare,
    "prepared Audio Master evidence",
  );
  const generation = harness.repository.generation;
  const artifact = harness.repository.artifact;
  const narrativeTiming = harness.repository.timing;
  const qualityAssessment = harness.repository.assessment;
  const stored = harness.storage.get(artifact.objectKey);
  const audioBytes = Uint8Array.from(stored.bytes);
  const narration: AudioMixNarrationV1 = Object.freeze({
    generation,
    manifest: prepared.manifest,
    artifact,
    assessment: qualityAssessment,
    bytes: Uint8Array.from(audioBytes),
  });

  return Object.freeze({
    ...harness,
    result,
    retryResult,
    generation,
    artifact,
    narrativeTiming,
    qualityAssessment,
    audioMasterManifest: prepared.manifest,
    audioMasterManifestSha256: prepared.manifestSha256,
    audioBytes,
    narration,
    storageProof: Object.freeze({
      putCalls: harness.storage.putCalls,
      headCalls: harness.storage.headCalls,
      objectKeys: Object.freeze(
        [...harness.storage.values.keys()].sort(),
      ),
      objectKey: artifact.objectKey,
      object: stored.object,
      bytesSha256: sha256(audioBytes),
    }),
  });
}

/** Rehydrates the exact persisted timing authority through the domain constructor. */
export function rehydrateS9007NarrativeTiming(
  fixture: Pick<
    S9007AudioMasterFixture,
    "narrativeTiming" | "generation"
  >,
): NarrativeTiming {
  const timing = fixture.narrativeTiming;
  const readyAt = fixture.generation.readyAt;
  if (readyAt === null) {
    throw new Error(
      "S9-007 READY generation is missing readyAt.",
    );
  }

  return createNarrativeTiming({
    timingId: timing.timingId,
    workspaceId: timing.workspaceId,
    generationId: timing.generationId,
    artifactId: timing.artifactId,
    scriptVersionId: timing.scriptVersionId,
    schemaVersion: timing.schemaVersion,
    mapperVersion: timing.mapperVersion,
    estimationAlgorithmVersion:
      timing.estimationAlgorithmVersion,
    ssmlBuilderVersion: timing.ssmlBuilderVersion,
    provenance: timing.provenance,
    audioDurationMs: timing.audioDurationMs,
    unitCount: timing.unitCount,
    timingHash: timing.timingHash,
    status: timing.status,
    units: timing.units,
    createdAt: new Date(timing.manifest.createdAt),
    readyAt: new Date(readyAt.getTime()),
    invalidAt: null,
    invalidCode: null,
  });
}
