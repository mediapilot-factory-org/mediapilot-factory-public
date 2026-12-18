import { createHash } from "node:crypto";

import {
  computeAudioQualityAssessmentHash,
  type AudioQualityAssessment,
  type AudioQualityMeasurements,
  type AudioQualityRuleResult,
} from "@mediapilot/domain";

import {
  canonicalizeJsonValue,
} from "../prompt/prompt-content-hash.js";
import type {
  AudioLoudnessPassEvidence,
  AudioProcessorProof,
} from "./audio-quality-processor.js";

export const audioQualityManifestSchemaVersion =
  "audio-quality-manifest.v1";

export interface AudioQualityManifestV1 {
  readonly schemaVersion:
    typeof audioQualityManifestSchemaVersion;
  readonly assessmentId: string;
  readonly assessmentSchemaVersion:
    AudioQualityAssessment["schemaVersion"];
  readonly assessmentHash: string;
  readonly workspaceId: string;
  readonly generationId: string;
  readonly artifactId: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly policyHash: string;
  readonly inputMeasurements: AudioQualityMeasurements;
  readonly outputMeasurements: AudioQualityMeasurements;
  readonly scriptEstimatedDurationMs: number | null;
  readonly normalizationApplied: boolean;
  readonly normalizationMode:
    | "TWO_PASS"
    | "SKIPPED_SILENT_INPUT";
  readonly processorProof: AudioProcessorProof;
  readonly firstPass: AudioLoudnessPassEvidence | null;
  readonly secondPass: AudioLoudnessPassEvidence | null;
  readonly ruleResults: readonly AudioQualityRuleResult[];
  readonly decision: AudioQualityAssessment["decision"];
  readonly requiresReview: boolean;
  readonly audioSha256: string;
  readonly audioSizeBytes: number;
  readonly audioDurationMs: number;
  readonly correlationId: string;
  readonly stepRunId: string;
  readonly attemptNumber: number;
  readonly createdAt: string;
}

export interface PreparedAudioQualityManifest {
  readonly manifest: AudioQualityManifestV1;
  readonly canonicalJson: string;
  readonly sha256: string;
}

function boundedText(value: string, field: string): void {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > 512
  ) {
    throw new Error(
      `Audio Quality manifest ${field} is invalid.`,
    );
  }
}

function positiveSafeInteger(
  value: number,
  field: string,
): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(
      `Audio Quality manifest ${field} must be a positive safe integer.`,
    );
  }
}

function validatePassEvidence(
  value: AudioLoudnessPassEvidence | null,
  field: string,
): void {
  if (value === null) return;
  if (
    ![
      value.integratedLoudnessLufs,
      value.truePeakDbtp,
      value.loudnessRangeLu,
      value.thresholdLufs,
      value.targetOffsetLu,
    ].every(Number.isFinite)
  ) {
    throw new Error(
      `Audio Quality manifest ${field} must contain finite evidence.`,
    );
  }
}

export function computeAudioQualityManifestSha256(
  manifest: AudioQualityManifestV1,
): string {
  return createHash("sha256")
    .update(canonicalizeJsonValue(manifest), "utf8")
    .digest("hex");
}

export function prepareAudioQualityManifest(
  input: Omit<AudioQualityManifestV1, "schemaVersion">,
): PreparedAudioQualityManifest {
  const manifest = Object.freeze({
    schemaVersion: audioQualityManifestSchemaVersion,
    ...input,
  });
  for (const [field, value] of [
    ["assessmentId", manifest.assessmentId],
    ["workspaceId", manifest.workspaceId],
    ["generationId", manifest.generationId],
    ["artifactId", manifest.artifactId],
    ["policyId", manifest.policyId],
    ["policyVersion", manifest.policyVersion],
    ["correlationId", manifest.correlationId],
    ["stepRunId", manifest.stepRunId],
    [
      "processorProof.implementationVersion",
      manifest.processorProof.implementationVersion,
    ],
    [
      "processorProof.commandPolicyVersion",
      manifest.processorProof.commandPolicyVersion,
    ],
    [
      "processorProof.measurementStandard",
      manifest.processorProof.measurementStandard,
    ],
  ] as const) {
    boundedText(value, field);
  }
  validatePassEvidence(manifest.firstPass, "firstPass");
  validatePassEvidence(manifest.secondPass, "secondPass");
  const twoPass = manifest.normalizationMode === "TWO_PASS";
  if (
    ![
      manifest.assessmentHash,
      manifest.policyHash,
      manifest.audioSha256,
    ].every((value) => /^[0-9a-f]{64}$/u.test(value)) ||
    manifest.assessmentSchemaVersion !==
      "audio-quality-assessment.v1" ||
    !["PASS", "WARNING", "FAIL"].includes(
      manifest.decision,
    ) ||
    ![
      "TWO_PASS",
      "SKIPPED_SILENT_INPUT",
    ].includes(manifest.normalizationMode) ||
    typeof manifest.normalizationApplied !== "boolean" ||
    typeof manifest.requiresReview !== "boolean" ||
    (
      manifest.scriptEstimatedDurationMs !== null &&
      (
        !Number.isSafeInteger(
          manifest.scriptEstimatedDurationMs,
        ) ||
        manifest.scriptEstimatedDurationMs < 1
      )
    ) ||
    !Number.isSafeInteger(manifest.audioSizeBytes) ||
    !Number.isSafeInteger(manifest.audioDurationMs) ||
    !Number.isSafeInteger(manifest.attemptNumber) ||
    manifest.audioSizeBytes < 1 ||
    manifest.audioDurationMs < 1 ||
    manifest.attemptNumber < 1 ||
    manifest.ruleResults.length < 1 ||
    manifest.ruleResults.length > 32 ||
    manifest.requiresReview !==
      (manifest.decision === "WARNING") ||
    manifest.audioDurationMs !==
      manifest.outputMeasurements.durationMs ||
    manifest.normalizationApplied !== twoPass ||
    (
      twoPass
        ? manifest.firstPass === null ||
          manifest.secondPass === null
        : manifest.firstPass !== null ||
          manifest.secondPass !== null ||
          !manifest.inputMeasurements.entirelySilent ||
          !manifest.outputMeasurements.entirelySilent
    )
  ) {
    throw new Error(
      "Audio Quality manifest evidence is invalid.",
    );
  }
  positiveSafeInteger(
    manifest.inputMeasurements.durationMs,
    "inputMeasurements.durationMs",
  );
  positiveSafeInteger(
    manifest.inputMeasurements.sampleFrames,
    "inputMeasurements.sampleFrames",
  );
  positiveSafeInteger(
    manifest.outputMeasurements.durationMs,
    "outputMeasurements.durationMs",
  );
  positiveSafeInteger(
    manifest.outputMeasurements.sampleFrames,
    "outputMeasurements.sampleFrames",
  );
  const computedAssessmentHash =
    computeAudioQualityAssessmentHash({
      schemaVersion: manifest.assessmentSchemaVersion,
      workspaceId: manifest.workspaceId,
      generationId: manifest.generationId,
      artifactId: manifest.artifactId,
      policyId: manifest.policyId,
      policyVersion: manifest.policyVersion,
      policyHash: manifest.policyHash,
      inputMeasurements: manifest.inputMeasurements,
      outputMeasurements: manifest.outputMeasurements,
      scriptEstimatedDurationMs:
        manifest.scriptEstimatedDurationMs,
      normalizationApplied: manifest.normalizationApplied,
      ruleResults: manifest.ruleResults,
      decision: manifest.decision,
      requiresReview: manifest.requiresReview,
    });
  if (computedAssessmentHash !== manifest.assessmentHash) {
    throw new Error(
      "Audio Quality manifest assessment hash diverges.",
    );
  }
  const createdAt = new Date(manifest.createdAt);
  if (
    Number.isNaN(createdAt.getTime()) ||
    createdAt.toISOString() !== manifest.createdAt
  ) {
    throw new Error(
      "Audio Quality manifest createdAt must be canonical UTC.",
    );
  }
  const canonicalJson = canonicalizeJsonValue(manifest);
  return Object.freeze({
    manifest,
    canonicalJson,
    sha256: createHash("sha256")
      .update(canonicalJson, "utf8")
      .digest("hex"),
  });
}
