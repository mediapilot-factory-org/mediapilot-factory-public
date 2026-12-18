import { DomainError } from "../errors.js";

export const artifactTypes = Object.freeze([
  "AUDIO",
  "SUBTITLE",
  "THUMBNAIL",
  "SEGMENT",
  "VIDEO_MASTER",
  "MANIFEST",
  "REPORT",
] as const);

export type ArtifactType = (typeof artifactTypes)[number];

export const artifactStatuses = Object.freeze([
  "CREATING",
  "READY",
  "INVALID",
  "EXPIRED",
  "DELETED",
] as const);

export type ArtifactStatus =
  (typeof artifactStatuses)[number];

export type ArtifactMetadataValue =
  | string
  | number
  | boolean
  | null;

export type ArtifactMetadata = Readonly<
  Record<string, ArtifactMetadataValue>
>;

export interface Artifact {
  readonly id: string;
  readonly workspaceId: string;
  readonly productionRunId: string | null;
  readonly artifactType: ArtifactType;
  readonly objectKey: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly durationMs: number | null;
  readonly metadata: ArtifactMetadata | null;
  readonly status: ArtifactStatus;
  readonly retentionUntil: Date | null;
  readonly createdAt: Date;
  readonly readyAt: Date | null;
  readonly invalidAt: Date | null;
  readonly invalidCode: string | null;
}

export type CreateArtifactInput = Omit<
  Artifact,
  "status" | "readyAt" | "invalidAt" | "invalidCode"
>;

export interface MarkArtifactReadyEvidence {
  readonly objectExists: true;
  readonly checksumVerified: true;
  readonly readyAt: Date;
}

function invalid(message: string): never {
  throw new DomainError("ARTIFACT_INVALID", message);
}

function invalidTransition(message: string): never {
  throw new DomainError(
    "ARTIFACT_INVALID_TRANSITION",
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

function validDate(value: unknown, field: string): Date {
  if (
    !(value instanceof Date) ||
    !Number.isFinite(value.getTime())
  ) {
    return invalid(`${field} must be a valid Date.`);
  }

  return new Date(value.getTime());
}

function nullableDate(
  value: Date | null,
  field: string,
): Date | null {
  return value === null ? null : validDate(value, field);
}

function metadata(
  value: ArtifactMetadata | null,
): ArtifactMetadata | null {
  if (value === null) {
    return null;
  }

  if (
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return invalid("Artifact metadata must be a plain object.");
  }

  const normalized: Record<string, ArtifactMetadataValue> = {};

  for (const [key, child] of Object.entries(value).sort()) {
    nonBlank(key, "Artifact metadata key");

    if (
      child !== null &&
      typeof child !== "string" &&
      typeof child !== "number" &&
      typeof child !== "boolean"
    ) {
      return invalid(
        "Artifact metadata values must be JSON scalar values.",
      );
    }

    if (typeof child === "number" && !Number.isFinite(child)) {
      return invalid(
        "Artifact metadata numbers must be finite.",
      );
    }

    normalized[key] = child;
  }

  return Object.freeze(normalized);
}

function cloneArtifact(
  artifact: Artifact,
  status: ArtifactStatus,
  readyAt: Date | null,
  invalidAt: Date | null,
  invalidCode: string | null,
): Artifact {
  return Object.freeze({
    ...artifact,
    createdAt: new Date(artifact.createdAt.getTime()),
    retentionUntil:
      artifact.retentionUntil === null
        ? null
        : new Date(artifact.retentionUntil.getTime()),
    status,
    readyAt,
    invalidAt,
    invalidCode,
  });
}

export function createCreatingArtifact(
  input: CreateArtifactInput,
): Artifact {
  if (!artifactTypes.includes(input.artifactType)) {
    return invalid("Artifact type is invalid.");
  }

  const durationMs =
    input.durationMs === null
      ? null
      : positiveInteger(
          input.durationMs,
          "Artifact durationMs",
        );

  const createdAt = validDate(
    input.createdAt,
    "Artifact createdAt",
  );

  const retentionUntil = nullableDate(
    input.retentionUntil,
    "Artifact retentionUntil",
  );

  if (
    retentionUntil !== null &&
    retentionUntil < createdAt
  ) {
    return invalid(
      "Artifact retentionUntil cannot precede createdAt.",
    );
  }

  const normalizedMetadata = metadata(input.metadata);

  return Object.freeze({
    id: nonBlank(input.id, "Artifact id"),
    workspaceId: nonBlank(
      input.workspaceId,
      "Artifact workspaceId",
    ),
    productionRunId:
      input.productionRunId === null
        ? null
        : nonBlank(
            input.productionRunId,
            "Artifact productionRunId",
          ),
    artifactType: input.artifactType,
    objectKey: nonBlank(
      input.objectKey,
      "Artifact objectKey",
    ),
    mimeType: nonBlank(
      input.mimeType,
      "Artifact mimeType",
    ),
    sizeBytes: positiveInteger(
      input.sizeBytes,
      "Artifact sizeBytes",
    ),
    sha256: /^[0-9a-f]{64}$/u.test(input.sha256)
      ? input.sha256
      : invalid("Artifact sha256 must be a lowercase SHA-256."),
    durationMs,
    metadata: normalizedMetadata,
    status: "CREATING",
    retentionUntil,
    createdAt,
    readyAt: null,
    invalidAt: null,
    invalidCode: null,
  });
}

export function markArtifactReady(
  artifact: Artifact,
  evidence: MarkArtifactReadyEvidence,
): Artifact {
  if (artifact.status !== "CREATING") {
    return invalidTransition(
      "Only a CREATING Artifact can become READY.",
    );
  }

  if (
    evidence.objectExists !== true ||
    evidence.checksumVerified !== true
  ) {
    return invalidTransition(
      "Artifact READY requires an existing object with a verified checksum.",
    );
  }

  if (
    artifact.metadata === null ||
    ![
      "artifactId",
      "generationKey",
      "scriptVersionId",
      "voiceConfigVersion",
    ].every(
      (key) =>
        typeof artifact.metadata?.[key] === "string" &&
        artifact.metadata[key] !== "",
    )
  ) {
    return invalidTransition(
      "Artifact READY requires minimal metadata.",
    );
  }

  const readyAt = validDate(
    evidence.readyAt,
    "Artifact readyAt",
  );

  if (readyAt < artifact.createdAt) {
    return invalidTransition(
      "Artifact readyAt cannot precede createdAt.",
    );
  }

  return cloneArtifact(
    artifact,
    "READY",
    readyAt,
    null,
    null,
  );
}

export function markArtifactInvalid(
  artifact: Artifact,
  invalidCode: string,
  invalidAtInput: Date,
): Artifact {
  if (artifact.status !== "CREATING") {
    return invalidTransition(
      "Only a CREATING Artifact can become INVALID.",
    );
  }

  const invalidAt = validDate(
    invalidAtInput,
    "Artifact invalidAt",
  );

  if (invalidAt < artifact.createdAt) {
    return invalidTransition(
      "Artifact invalidAt cannot precede createdAt.",
    );
  }

  return cloneArtifact(
    artifact,
    "INVALID",
    null,
    invalidAt,
    nonBlank(invalidCode, "Artifact invalidCode"),
  );
}
