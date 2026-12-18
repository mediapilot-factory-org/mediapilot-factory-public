import { createHash } from "node:crypto";

import {
  canonicalizeJsonValue,
} from "../prompt/prompt-content-hash.js";
import { AudioMasterError } from "./audio-master-errors.js";

export const audioMasterManifestSchemaVersion =
  "audio-master-manifest-v2";

export interface AudioMasterManifestV2 {
  readonly schemaVersion:
    typeof audioMasterManifestSchemaVersion;
  readonly artifactId: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly scriptVersionId: string;
  readonly scriptOutputHash: string;
  readonly generationKey: string;
  readonly voiceConfigVersion: string;
  readonly voiceConfigContentHash: string;
  readonly voiceProfileKey: string;
  readonly ssmlBuilderVersion: string;
  readonly ssmlHash: string;
  readonly inputCharacters: number;
  readonly billableCharacters: number;
  readonly providerRequestId: string | null;
  readonly providerAudioSha256: string;
  readonly audioQualityAssessmentId: string;
  readonly audioQualityAssessmentHash: string;
  readonly audioQualityPolicyId: string;
  readonly audioQualityPolicyVersion: string;
  readonly audioQualityPolicyHash: string;
  readonly audioQualityManifestSha256: string;
  readonly audioQualityDecision: "PASS" | "WARNING" | "FAIL";
  readonly audioQualityRequiresReview: boolean;
  readonly normalizationMode:
    | "TWO_PASS"
    | "SKIPPED_SILENT_INPUT";
  readonly objectKey: string;
  readonly mimeType: "audio/wav";
  readonly encoding: "WAV_PCM_S16LE";
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly durationMs: number;
  readonly sampleRateHertz: number;
  readonly channels: number;
  readonly bitsPerSample: 16;
  readonly sampleFrames: number;
  readonly correlationId: string;
  readonly attemptNumber: number;
  readonly createdAt: string;
}

export interface PreparedAudioMasterManifest {
  readonly manifest: AudioMasterManifestV2;
  readonly canonicalJson: string;
  readonly sha256: string;
}

export function prepareAudioMasterManifest(
  input: Omit<
    AudioMasterManifestV1,
    "schemaVersion"
  >,
): PreparedAudioMasterManifest {
  const manifest: AudioMasterManifestV2 = Object.freeze({
    schemaVersion: audioMasterManifestSchemaVersion,
    ...input,
  });

  if (
    !/^[0-9a-f]{64}$/u.test(manifest.sha256) ||
    !/^[0-9a-f]{64}$/u.test(
      manifest.providerAudioSha256,
    ) ||
    !/^[0-9a-f]{64}$/u.test(
      manifest.audioQualityAssessmentHash,
    ) ||
    !/^[0-9a-f]{64}$/u.test(
      manifest.audioQualityPolicyHash,
    ) ||
    !/^[0-9a-f]{64}$/u.test(
      manifest.audioQualityManifestSha256,
    ) ||
    !/^[0-9a-f]{64}$/u.test(manifest.ssmlHash) ||
    !/^[0-9a-f]{64}$/u.test(
      manifest.voiceConfigContentHash,
    ) ||
    manifest.inputCharacters < 1 ||
    manifest.billableCharacters < 0 ||
    manifest.sizeBytes < 1 ||
    manifest.durationMs < 1 ||
    manifest.sampleFrames < 1
  ) {
    throw new AudioMasterError(
      "AUDIO_MASTER_MANIFEST_INVALID",
      "Audio Master manifest contains invalid evidence.",
    );
  }

  const createdAt = new Date(manifest.createdAt);

  if (
    Number.isNaN(createdAt.getTime()) ||
    createdAt.toISOString() !== manifest.createdAt
  ) {
    throw new AudioMasterError(
      "AUDIO_MASTER_MANIFEST_INVALID",
      "Audio Master manifest createdAt must be canonical UTC.",
    );
  }

  const canonicalJson = canonicalizeJsonValue(manifest);
  const sha256 = createHash("sha256")
    .update(canonicalJson, "utf8")
    .digest("hex");

  return Object.freeze({
    manifest,
    canonicalJson,
    sha256,
  });
}

export type AudioMasterManifestV1 = AudioMasterManifestV2;
