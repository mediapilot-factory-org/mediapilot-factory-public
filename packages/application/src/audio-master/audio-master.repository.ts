import type {
  ArtifactMetadata,
} from "@mediapilot/domain";

import type {
  AudioMasterManifestV1,
} from "./audio-master-manifest.js";
import type {
  NarrativeTimingManifestV1,
} from "../narrative-timing/narrative-timing.js";
import type {
  AudioQualityManifestV1,
} from "../audio-quality/audio-quality-manifest.js";
import type {
  AudioQualityAssessment,
  NarrativeTimingProvenance,
  NarrativeTimingUnit,
} from "@mediapilot/domain";

export interface AudioMasterGenerationRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly artifactId: string | null;
  readonly generationKey: string;
  readonly stepRunId: string;
  readonly correlationId: string;
  readonly attemptNumber: number;
  readonly status: "CREATING" | "READY" | "INVALID";
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: Date | null;
  readonly version: number;
  readonly invalidCode: string | null;
  readonly manifestSha256: string | null;
  readonly readyAt: Date | null;
}

export interface AudioMasterArtifactEvidenceRecord {
  readonly id: string;
  readonly objectKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly durationMs: number;
}

export interface NarrativeTimingEvidenceRecord {
  readonly timingId: string;
  readonly workspaceId: string;
  readonly generationId: string;
  readonly artifactId: string;
  readonly scriptVersionId: string;
  readonly schemaVersion: string;
  readonly mapperVersion: string;
  readonly estimationAlgorithmVersion: string;
  readonly ssmlBuilderVersion: string;
  readonly provenance: NarrativeTimingProvenance;
  readonly audioDurationMs: number;
  readonly unitCount: number;
  readonly timingHash: string;
  readonly status: "CREATING" | "READY" | "INVALID";
  readonly manifestSchemaVersion: string;
  readonly manifest: NarrativeTimingManifestV1;
  readonly manifestSha256: string;
  readonly units: readonly NarrativeTimingUnit[];
}

export interface AudioQualityAssessmentEvidenceRecord {
  readonly assessmentId: string;
  readonly schemaVersion:
    AudioQualityAssessment["schemaVersion"];
  readonly workspaceId: string;
  readonly generationId: string;
  readonly artifactId: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly policyHash: string;
  readonly assessmentHash: string;
  readonly decision: AudioQualityAssessment["decision"];
  readonly requiresReview: boolean;
  readonly status: "CREATING" | "READY" | "INVALID";
  readonly inputMeasurements:
    AudioQualityAssessment["inputMeasurements"];
  readonly outputMeasurements:
    AudioQualityAssessment["outputMeasurements"];
  readonly scriptEstimatedDurationMs: number | null;
  readonly normalizationApplied: boolean;
  readonly ruleResults:
    AudioQualityAssessment["ruleResults"];
  readonly manifestSchemaVersion: string;
  readonly manifest: AudioQualityManifestV1;
  readonly manifestSha256: string;
}

export class NarrativeTimingPersistenceError extends Error {
  public readonly code =
    "NARRATIVE_TIMING_PERSISTED_DIVERGENCE" as const;

  public constructor(message: string) {
    super(message);
    this.name = "NarrativeTimingPersistenceError";
  }
}

export class AudioQualityPersistenceError extends Error {
  public readonly code =
    "AUDIO_QUALITY_PERSISTED_DIVERGENCE" as const;

  public constructor(message: string) {
    super(message);
    this.name = "AudioQualityPersistenceError";
  }
}

export interface AudioMasterPairRecord
  extends AudioMasterGenerationRecord {
  readonly generation: AudioMasterGenerationRecord;
  readonly timing: NarrativeTimingEvidenceRecord;
  readonly assessment: AudioQualityAssessmentEvidenceRecord;
}

export interface AcquireAudioMasterGenerationInput {
  readonly id: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly scriptVersionId: string;
  readonly generationKey: string;
  readonly voiceConfigVersion: string;
  readonly voiceConfigContentHash: string;
  readonly voiceProfileKey: string;
  readonly ssmlBuilderVersion: string;
  readonly ssmlHash: string;
  readonly inputCharacters: number;
  readonly leaseOwner: string;
  readonly leaseDurationMs: number;
  readonly correlationId: string;
  readonly attemptNumber: number;
  readonly now: Date;
}

export type AcquireAudioMasterGenerationResult =
  | Readonly<{
      outcome: "ACQUIRED";
      generation: AudioMasterGenerationRecord;
      artifact: AudioMasterArtifactEvidenceRecord | null;
      timing: NarrativeTimingEvidenceRecord | null;
      assessment: AudioQualityAssessmentEvidenceRecord | null;
    }>
  | Readonly<{
      outcome: "READY";
      generation: AudioMasterGenerationRecord;
      artifact: AudioMasterArtifactEvidenceRecord;
      timing: NarrativeTimingEvidenceRecord | null;
      assessment: AudioQualityAssessmentEvidenceRecord | null;
    }>
  | Readonly<{
      outcome: "BUSY";
      generation: AudioMasterGenerationRecord;
    }>
  | Readonly<{
      outcome: "INVALID";
      generation: AudioMasterGenerationRecord;
    }>;

export interface PrepareAudioMasterArtifactInput {
  readonly generationId: string;
  readonly workspaceId: string;
  readonly expectedVersion: number;
  readonly leaseOwner: string;
  readonly artifact: Readonly<{
    id: string;
    objectKey: string;
    mimeType: "audio/wav";
    sizeBytes: number;
    sha256: string;
    durationMs: number;
    metadata: ArtifactMetadata;
  }>;
  readonly billableCharacters: number;
  readonly providerRequestId: string | null;
  readonly manifest: AudioMasterManifestV1;
  readonly manifestSha256: string;
  readonly timing: Readonly<{
    record: NarrativeTimingEvidenceRecord;
    schemaVersion: string;
    mapperVersion: string;
    estimationAlgorithmVersion: string;
    ssmlBuilderVersion: string;
    manifest: NarrativeTimingManifestV1;
  }>;
  readonly assessment: Readonly<{
    record: AudioQualityAssessmentEvidenceRecord;
    manifest: AudioQualityManifestV1;
  }>;
  readonly now: Date;
}

export interface FinalizeAudioMasterReadyInput {
  readonly generationId: string;
  readonly workspaceId: string;
  readonly artifactId: string;
  readonly expectedVersion: number;
  readonly leaseOwner: string;
  readonly verifiedObjectKey: string;
  readonly verifiedSizeBytes: number;
  readonly verifiedSha256: string;
  readonly readyAt: Date;
}

export interface ReconcileReadyNarrativeTimingInput {
  readonly generationId: string;
  readonly workspaceId: string;
  readonly artifactId: string;
  readonly timing: PrepareAudioMasterArtifactInput["timing"];
  readonly readyAt: Date;
}

export interface InvalidateAudioMasterInput {
  readonly generationId: string;
  readonly workspaceId: string;
  readonly expectedVersion: number;
  readonly leaseOwner: string;
  readonly invalidCode: string;
  readonly invalidAt: Date;
}

export interface FinalizeAudioQualityFailureInput
  extends InvalidateAudioMasterInput {
  readonly assessmentId: string;
}

export interface AudioMasterRepository {
  acquire(
    input: AcquireAudioMasterGenerationInput,
  ): Promise<AcquireAudioMasterGenerationResult>;

  prepareArtifact(
    input: PrepareAudioMasterArtifactInput,
  ): Promise<AudioMasterPairRecord>;

  finalizeReady(
    input: FinalizeAudioMasterReadyInput,
  ): Promise<AudioMasterPairRecord>;

  reconcileReadyTiming(
    input: ReconcileReadyNarrativeTimingInput,
  ): Promise<NarrativeTimingEvidenceRecord>;

  invalidate(
    input: InvalidateAudioMasterInput,
  ): Promise<AudioMasterGenerationRecord>;

  finalizeQualityFailure(
    input: FinalizeAudioQualityFailureInput,
  ): Promise<AudioQualityAssessmentEvidenceRecord>;
}
