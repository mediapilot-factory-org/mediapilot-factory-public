import { createHash } from "node:crypto";
import { Readable } from "node:stream";

const sha256Pattern = /^[0-9a-f]{64}$/u;
const objectKeySegmentPattern =
  /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const metadataValuePattern =
  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;

export const objectStorageMetadataKeys = Object.freeze([
  "artifact-id",
  "generation-key",
  "sha256",
] as const);

export type ObjectStorageMetadataKey =
  (typeof objectStorageMetadataKeys)[number];

export type ObjectStorageMetadata = Readonly<
  Partial<Record<ObjectStorageMetadataKey, string>>
>;

export const objectStorageContractErrorCodes =
  Object.freeze([
    "OBJECT_STORAGE_KEY_INVALID",
    "OBJECT_STORAGE_MIME_TYPE_INVALID",
    "OBJECT_STORAGE_BYTES_INVALID",
    "OBJECT_STORAGE_SIZE_INVALID",
    "OBJECT_STORAGE_SHA256_MISMATCH",
    "OBJECT_STORAGE_METADATA_INVALID",
  ] as const);

export type ObjectStorageContractErrorCode =
  (typeof objectStorageContractErrorCodes)[number];

export class ObjectStorageContractError extends Error {
  public readonly code: ObjectStorageContractErrorCode;

  public constructor(
    code: ObjectStorageContractErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ObjectStorageContractError";
    this.code = code;
  }
}

export interface ObjectStorageObject {
  readonly objectKey: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly metadata: ObjectStorageMetadata;
}

export interface ObjectStoragePutIfAbsentRequest {
  readonly objectKey: string;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly sha256: string;
  readonly metadata: ObjectStorageMetadata;
}

/**
 * The production transport boundary deliberately carries a stream and its
 * authoritative identity separately.  Existing render use cases remain on
 * their byte-oriented contract; future large-media handlers use this port.
 */
export interface ProductionObjectStoragePutIfAbsentRequest {
  readonly objectKey: string;
  readonly body: Readable;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly metadata: ObjectStorageMetadata;
}

export interface CreateProductionObjectStoragePutIfAbsentRequestInput {
  readonly objectKey: string;
  readonly body: Readable;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly metadata: Readonly<Record<string, string>>;
}

export type ObjectStoragePutIfAbsentResult =
  | Readonly<{
      readonly outcome: "CREATED";
      readonly object: ObjectStorageObject;
    }>
  | Readonly<{
      readonly outcome: "ALREADY_EXISTS";
      readonly object: ObjectStorageObject;
    }>;

export type ObjectStorageHeadResult =
  | Readonly<{ readonly exists: false }>
  | Readonly<{
      readonly exists: true;
      readonly object: ObjectStorageObject;
    }>;

export interface ObjectStorage {
  putIfAbsent(
    request: ObjectStoragePutIfAbsentRequest,
  ): Promise<ObjectStoragePutIfAbsentResult>;

  head(objectKey: string): Promise<ObjectStorageHeadResult>;
}

export interface ProductionObjectStorage {
  putIfAbsent(
    request: ProductionObjectStoragePutIfAbsentRequest,
  ): Promise<ObjectStoragePutIfAbsentResult>;

  head(objectKey: string): Promise<ObjectStorageHeadResult>;

  download(objectKey: string): Promise<Readable>;

  verifyObject(
    expected: Readonly<{
      readonly objectKey: string;
      readonly mimeType: string;
      readonly sizeBytes: number;
      readonly sha256: string;
      readonly artifactId: string;
      readonly generationKey: string;
    }>,
  ): Promise<ObjectStorageObject>;

  delete(objectKey: string): Promise<void>;
}

export interface CreateObjectStoragePutIfAbsentRequestInput {
  readonly objectKey: string;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly expectedSha256?: string;
  readonly metadata: Readonly<Record<string, string>>;
}

function fail(
  code: ObjectStorageContractErrorCode,
  message: string,
): never {
  throw new ObjectStorageContractError(code, message);
}

export function normalizeObjectStorageKey(
  value: unknown,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 1_024 ||
    value !== value.trim() ||
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.includes("\\") ||
    value.includes("//") ||
    value.includes("://") ||
    value.includes("?") ||
    value.includes("#")
  ) {
    return fail(
      "OBJECT_STORAGE_KEY_INVALID",
      "objectKey must be a canonical relative key.",
    );
  }

  const segments = value.split("/");

  if (
    segments.some(
      (segment) =>
        segment === "." ||
        segment === ".." ||
        segment.length > 255 ||
        !objectKeySegmentPattern.test(segment),
    )
  ) {
    return fail(
      "OBJECT_STORAGE_KEY_INVALID",
      "objectKey contains an invalid segment.",
    );
  }

  return value;
}

function normalizeSizeBytes(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1
  ) {
    return fail(
      "OBJECT_STORAGE_SIZE_INVALID",
      "sizeBytes must be a positive safe integer.",
    );
  }

  return value;
}

function normalizeSha256(value: unknown): string {
  if (typeof value !== "string" || !sha256Pattern.test(value)) {
    return fail(
      "OBJECT_STORAGE_SHA256_MISMATCH",
      "sha256 must be a lowercase SHA-256.",
    );
  }

  return value;
}

export function createProductionObjectStoragePutIfAbsentRequest(
  input: CreateProductionObjectStoragePutIfAbsentRequestInput,
): ProductionObjectStoragePutIfAbsentRequest {
  if (!(input.body instanceof Readable)) {
    return fail(
      "OBJECT_STORAGE_BYTES_INVALID",
      "body must be a Node.js Readable stream.",
    );
  }

  const sha256 = normalizeSha256(input.sha256);
  const metadata = normalizeMetadata(input.metadata);

  if (metadata.sha256 !== sha256) {
    return fail(
      "OBJECT_STORAGE_SHA256_MISMATCH",
      "The metadata SHA-256 does not match the expected checksum.",
    );
  }

  return Object.freeze({
    objectKey: normalizeObjectStorageKey(input.objectKey),
    body: input.body,
    mimeType: normalizeMimeType(input.mimeType),
    sizeBytes: normalizeSizeBytes(input.sizeBytes),
    sha256,
    metadata,
  });
}

function normalizeMimeType(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 255 ||
    value !== value.trim() ||
    !/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/u.test(
      value,
    )
  ) {
    return fail(
      "OBJECT_STORAGE_MIME_TYPE_INVALID",
      "mimeType must be a canonical MIME type.",
    );
  }

  return value;
}

function normalizeMetadata(
  value: Readonly<Record<string, string>>,
): ObjectStorageMetadata {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return fail(
      "OBJECT_STORAGE_METADATA_INVALID",
      "metadata must be a plain allowlisted record.",
    );
  }

  const normalized: Partial<
    Record<ObjectStorageMetadataKey, string>
  > = {};

  for (const [key, metadataValue] of Object.entries(value)) {
    if (
      !objectStorageMetadataKeys.includes(
        key as ObjectStorageMetadataKey,
      ) ||
      typeof metadataValue !== "string" ||
      !metadataValuePattern.test(metadataValue)
    ) {
      return fail(
        "OBJECT_STORAGE_METADATA_INVALID",
        "metadata contains a non-allowlisted key or value.",
      );
    }

    normalized[key as ObjectStorageMetadataKey] =
      metadataValue;
  }

  if (
    normalized["artifact-id"] === undefined ||
    normalized["generation-key"] === undefined ||
    normalized.sha256 === undefined ||
    !sha256Pattern.test(normalized.sha256)
  ) {
    return fail(
      "OBJECT_STORAGE_METADATA_INVALID",
      "metadata must identify the Artifact, generation and checksum.",
    );
  }

  return Object.freeze(normalized);
}

export function createObjectStoragePutIfAbsentRequest(
  input: CreateObjectStoragePutIfAbsentRequestInput,
): ObjectStoragePutIfAbsentRequest {
  if (!(input.bytes instanceof Uint8Array)) {
    return fail(
      "OBJECT_STORAGE_BYTES_INVALID",
      "bytes must be a Uint8Array.",
    );
  }

  if (input.bytes.byteLength < 1) {
    return fail(
      "OBJECT_STORAGE_BYTES_INVALID",
      "bytes must not be empty.",
    );
  }

  const bytes = Uint8Array.from(input.bytes);
  const sha256 = createHash("sha256")
    .update(bytes)
    .digest("hex");

  if (
    input.expectedSha256 !== undefined &&
    input.expectedSha256 !== sha256
  ) {
    return fail(
      "OBJECT_STORAGE_SHA256_MISMATCH",
      "The expected SHA-256 does not match the supplied bytes.",
    );
  }

  const metadata = normalizeMetadata(input.metadata);

  if (metadata.sha256 !== sha256) {
    return fail(
      "OBJECT_STORAGE_SHA256_MISMATCH",
      "The metadata SHA-256 does not match the supplied bytes.",
    );
  }

  return Object.freeze({
    objectKey: normalizeObjectStorageKey(input.objectKey),
    bytes,
    mimeType: normalizeMimeType(input.mimeType),
    sha256,
    metadata,
  });
}

export function objectStorageObjectMatches(
  object: ObjectStorageObject,
  expected: Readonly<{
    objectKey: string;
    sizeBytes: number;
    sha256: string;
    artifactId: string;
    generationKey: string;
  }>,
): boolean {
  return (
    object.objectKey === expected.objectKey &&
    object.sizeBytes === expected.sizeBytes &&
    object.sha256 === expected.sha256 &&
    object.metadata["artifact-id"] ===
      expected.artifactId &&
    object.metadata["generation-key"] ===
      expected.generationKey &&
    object.metadata.sha256 === expected.sha256
  );
}
