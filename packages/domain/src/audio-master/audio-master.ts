import { DomainError } from "../errors.js";

export const audioMasterGenerationStatuses =
  Object.freeze([
    "CREATING",
    "READY",
    "INVALID",
  ] as const);

export type AudioMasterGenerationStatus =
  (typeof audioMasterGenerationStatuses)[number];

export interface AudioMasterGeneration {
  readonly id: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly scriptVersionId: string;
  readonly artifactId: string | null;
  readonly generationKey: string;
  readonly status: AudioMasterGenerationStatus;
  readonly voiceConfigVersion: string;
  readonly voiceConfigContentHash: string;
  readonly voiceProfileKey: string;
  readonly ssmlBuilderVersion: string;
  readonly ssmlHash: string;
  readonly inputCharacters: number;
  readonly billableCharacters: number | null;
  readonly correlationId: string;
  readonly attemptNumber: number;
  readonly createdAt: Date;
  readonly readyAt: Date | null;
  readonly invalidAt: Date | null;
  readonly invalidCode: string | null;
}

export type CreateAudioMasterGenerationInput = Omit<
  AudioMasterGeneration,
  | "artifactId"
  | "status"
  | "billableCharacters"
  | "readyAt"
  | "invalidAt"
  | "invalidCode"
>;

function invalid(message: string): never {
  throw new DomainError(
    "AUDIO_MASTER_GENERATION_INVALID",
    message,
  );
}

function nonBlank(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim()
  ) {
    return invalid(`${field} must be canonical non-blank text.`);
  }

  return value;
}

function positiveInteger(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1
  ) {
    return invalid(`${field} must be a positive safe integer.`);
  }

  return value;
}

function sha256(value: string, field: string): string {
  return /^[0-9a-f]{64}$/u.test(value)
    ? value
    : invalid(`${field} must be a lowercase SHA-256.`);
}

function date(value: Date, field: string): Date {
  if (
    !(value instanceof Date) ||
    !Number.isFinite(value.getTime())
  ) {
    return invalid(`${field} must be a valid Date.`);
  }

  return new Date(value.getTime());
}

export function createAudioMasterGeneration(
  input: CreateAudioMasterGenerationInput,
): AudioMasterGeneration {
  return Object.freeze({
    id: nonBlank(input.id, "AudioMasterGeneration id"),
    workspaceId: nonBlank(
      input.workspaceId,
      "AudioMasterGeneration workspaceId",
    ),
    productionRunId: nonBlank(
      input.productionRunId,
      "AudioMasterGeneration productionRunId",
    ),
    workflowRunId: nonBlank(
      input.workflowRunId,
      "AudioMasterGeneration workflowRunId",
    ),
    stepRunId: nonBlank(
      input.stepRunId,
      "AudioMasterGeneration stepRunId",
    ),
    scriptVersionId: nonBlank(
      input.scriptVersionId,
      "AudioMasterGeneration scriptVersionId",
    ),
    artifactId: null,
    generationKey: nonBlank(
      input.generationKey,
      "AudioMasterGeneration generationKey",
    ),
    status: "CREATING",
    voiceConfigVersion: nonBlank(
      input.voiceConfigVersion,
      "AudioMasterGeneration voiceConfigVersion",
    ),
    voiceConfigContentHash: sha256(
      input.voiceConfigContentHash,
      "AudioMasterGeneration voiceConfigContentHash",
    ),
    voiceProfileKey: nonBlank(
      input.voiceProfileKey,
      "AudioMasterGeneration voiceProfileKey",
    ),
    ssmlBuilderVersion: nonBlank(
      input.ssmlBuilderVersion,
      "AudioMasterGeneration ssmlBuilderVersion",
    ),
    ssmlHash: sha256(
      input.ssmlHash,
      "AudioMasterGeneration ssmlHash",
    ),
    inputCharacters: positiveInteger(
      input.inputCharacters,
      "AudioMasterGeneration inputCharacters",
    ),
    billableCharacters: null,
    correlationId: nonBlank(
      input.correlationId,
      "AudioMasterGeneration correlationId",
    ),
    attemptNumber: positiveInteger(
      input.attemptNumber,
      "AudioMasterGeneration attemptNumber",
    ),
    createdAt: date(
      input.createdAt,
      "AudioMasterGeneration createdAt",
    ),
    readyAt: null,
    invalidAt: null,
    invalidCode: null,
  });
}
