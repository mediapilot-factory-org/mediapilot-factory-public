import { DomainError } from "../errors.js";

export const assetTypes = Object.freeze([
  "IMAGE",
  "LOGO",
  "SCREENSHOT",
  "MUSIC",
  "VIDEO_CLIP",
] as const);

export type AssetType = (typeof assetTypes)[number];

export const MAX_ASSET_TITLE_LENGTH = 256;
export const MAX_ASSET_OBJECT_KEY_LENGTH = 1_024;
export const MAX_ASSET_MIME_TYPE_LENGTH = 127;
export const MAX_ASSET_DIMENSION_PIXELS = 65_535;
export const MAX_ASSET_PROVENANCE_TEXT_LENGTH = 1_024;
export const MAX_ASSET_PROVENANCE_URL_LENGTH = 2_048;

export const assetProvenanceValueStatuses = Object.freeze([
  "KNOWN",
  "UNKNOWN",
  "NOT_APPLICABLE",
  "UNVERIFIED",
] as const);

export type AssetProvenanceValueStatus =
  (typeof assetProvenanceValueStatuses)[number];

export interface AssetDimensions {
  readonly width: number;
  readonly height: number;
}

export interface AssetTechnicalMetadata {
  readonly objectKey: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly dimensions: AssetDimensions | null;
  readonly durationMs: number | null;
}

export interface AssetProvenanceTextValue {
  readonly status: AssetProvenanceValueStatus;
  readonly value: string | null;
}

export interface AssetProvenanceDateValue {
  readonly status: AssetProvenanceValueStatus;
  readonly value: Date | null;
}

export interface AssetProvenance {
  readonly source: AssetProvenanceTextValue;
  readonly sourceUrl: AssetProvenanceTextValue;
  readonly sourceIdentifier: AssetProvenanceTextValue;
  readonly occurredAt: AssetProvenanceDateValue;
  readonly author: AssetProvenanceTextValue;
}

export interface Asset {
  readonly id: string;
  readonly workspaceId: string;
  readonly assetType: AssetType;
  readonly title: string;
  readonly metadata: AssetTechnicalMetadata;
  readonly provenance: AssetProvenance;
  readonly createdAt: Date;
}

export type CreateAssetInput = Asset;

function invalid(message: string): never {
  throw new DomainError("ASSET_INVALID", message);
}

function canonicalText(
  value: unknown,
  field: string,
  maximumLength: number,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > maximumLength
  ) {
    return invalid(
      `${field} must be canonical non-blank text no longer than ${maximumLength} characters.`,
    );
  }

  return value;
}

function positiveSafeInteger(value: unknown, field: string): number {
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

function plainObject(value: unknown, field: string): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return invalid(`${field} must be a plain object.`);
  }

  return value as Record<string, unknown>;
}

function assertExactKeys(
  value: Record<string, unknown>,
  field: string,
  keys: readonly string[],
): void {
  const actualKeys = Object.keys(value).sort();
  const expectedKeys = [...keys].sort();

  if (
    actualKeys.length !== expectedKeys.length ||
    actualKeys.some((key, index) => key !== expectedKeys[index])
  ) {
    return invalid(`${field} contains unsupported data.`);
  }
}

function normalizeMimeType(value: unknown): string {
  const mimeType = canonicalText(
    value,
    "Asset metadata mimeType",
    MAX_ASSET_MIME_TYPE_LENGTH,
  ).toLowerCase();

  if (
    !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u.test(
      mimeType,
    )
  ) {
    return invalid("Asset metadata mimeType must be a valid MIME type.");
  }

  return mimeType;
}

function normalizeObjectKey(value: unknown): string {
  const objectKey = canonicalText(
    value,
    "Asset metadata objectKey",
    MAX_ASSET_OBJECT_KEY_LENGTH,
  );

  if (
    objectKey.includes("://") ||
    objectKey.includes("?") ||
    objectKey.includes("#")
  ) {
    return invalid(
      "Asset metadata objectKey must be a storage key, not a URL or a signed reference.",
    );
  }

  return objectKey;
}

function normalizeSha256(value: unknown): string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value)
    ? value
    : invalid("Asset metadata sha256 must be a lowercase SHA-256.");
}

function normalizeDimensions(value: unknown): AssetDimensions {
  const dimensions = plainObject(value, "Asset metadata dimensions");
  assertExactKeys(dimensions, "Asset metadata dimensions", [
    "height",
    "width",
  ]);

  const width = positiveSafeInteger(
    dimensions.width,
    "Asset metadata dimensions width",
  );
  const height = positiveSafeInteger(
    dimensions.height,
    "Asset metadata dimensions height",
  );

  if (
    width > MAX_ASSET_DIMENSION_PIXELS ||
    height > MAX_ASSET_DIMENSION_PIXELS
  ) {
    return invalid(
      `Asset metadata dimensions must not exceed ${MAX_ASSET_DIMENSION_PIXELS} pixels.`,
    );
  }

  return Object.freeze({ width, height });
}

function normalizeMetadata(
  assetType: AssetType,
  value: unknown,
): AssetTechnicalMetadata {
  const metadata = plainObject(value, "Asset metadata");
  assertExactKeys(metadata, "Asset metadata", [
    "dimensions",
    "durationMs",
    "mimeType",
    "objectKey",
    "sha256",
    "sizeBytes",
  ]);

  const mimeType = normalizeMimeType(metadata.mimeType);
  const isVideo = assetType === "VIDEO_CLIP";
  const isImage = !isVideo && assetType !== "MUSIC";

  if (isImage && !mimeType.startsWith("image/")) {
    return invalid("Visual Asset metadata mimeType must be an image MIME type.");
  }

  if (assetType === "MUSIC" && !mimeType.startsWith("audio/")) {
    return invalid("MUSIC Asset metadata mimeType must be an audio MIME type.");
  }

  if (isVideo && mimeType !== "video/mp4") {
    return invalid("VIDEO_CLIP Asset metadata mimeType must be video/mp4.");
  }

  const dimensions =
    metadata.dimensions === null
      ? null
      : normalizeDimensions(metadata.dimensions);
  const durationMs =
    metadata.durationMs === null
      ? null
      : positiveSafeInteger(
          metadata.durationMs,
          "Asset metadata durationMs",
        );

  if (assetType !== "MUSIC" && dimensions === null) {
    return invalid("Visual Asset metadata dimensions are required.");
  }

  if (isImage && durationMs !== null) {
    return invalid("Visual Asset metadata durationMs must be null.");
  }

  if (assetType === "MUSIC" && dimensions !== null) {
    return invalid("MUSIC Asset metadata dimensions must be null.");
  }

  if (!isImage && durationMs === null) {
    return invalid(`${assetType} Asset metadata durationMs is required.`);
  }

  return Object.freeze({
    objectKey: normalizeObjectKey(metadata.objectKey),
    mimeType,
    sizeBytes: positiveSafeInteger(
      metadata.sizeBytes,
      "Asset metadata sizeBytes",
    ),
    sha256: normalizeSha256(metadata.sha256),
    dimensions,
    durationMs,
  });
}

function normalizeProvenanceTextValue(
  value: unknown,
  field: string,
  normalize: (candidate: unknown, field: string) => string,
): AssetProvenanceTextValue {
  const provenanceValue = plainObject(value, field);
  assertExactKeys(provenanceValue, field, ["status", "value"]);

  if (!assetProvenanceValueStatuses.includes(provenanceValue.status as AssetProvenanceValueStatus)) {
    return invalid(`${field} status is invalid.`);
  }

  const status = provenanceValue.status as AssetProvenanceValueStatus;
  const hasValue = status === "KNOWN" || status === "UNVERIFIED";

  if (hasValue && provenanceValue.value === null) {
    return invalid(`${field} must have a value when its status is ${status}.`);
  }

  if (!hasValue && provenanceValue.value !== null) {
    return invalid(`${field} must not have a value when its status is ${status}.`);
  }

  return Object.freeze({
    status,
    value: hasValue ? normalize(provenanceValue.value, field) : null,
  });
}

function normalizeProvenanceDateValue(
  value: unknown,
): AssetProvenanceDateValue {
  const field = "Asset provenance occurredAt";
  const provenanceValue = plainObject(value, field);
  assertExactKeys(provenanceValue, field, ["status", "value"]);

  if (!assetProvenanceValueStatuses.includes(provenanceValue.status as AssetProvenanceValueStatus)) {
    return invalid(`${field} status is invalid.`);
  }

  const status = provenanceValue.status as AssetProvenanceValueStatus;
  const hasValue = status === "KNOWN" || status === "UNVERIFIED";

  if (hasValue && provenanceValue.value === null) {
    return invalid(`${field} must have a value when its status is ${status}.`);
  }

  if (!hasValue && provenanceValue.value !== null) {
    return invalid(`${field} must not have a value when its status is ${status}.`);
  }

  return Object.freeze({
    status,
    value: hasValue ? validDate(provenanceValue.value, field) : null,
  });
}

function normalizeProvenanceText(value: unknown, field: string): string {
  return canonicalText(value, field, MAX_ASSET_PROVENANCE_TEXT_LENGTH);
}

function normalizeSourceUrl(value: unknown, field: string): string {
  const sourceUrl = canonicalText(value, field, MAX_ASSET_PROVENANCE_URL_LENGTH);

  let parsed: URL;
  try {
    parsed = new URL(sourceUrl);
  } catch {
    return invalid(`${field} must be an absolute HTTP(S) URL.`);
  }

  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return invalid(
      `${field} must not contain credentials, a query, or a fragment.`,
    );
  }

  return parsed.toString();
}

function normalizeProvenance(value: unknown): AssetProvenance {
  const provenance = plainObject(value, "Asset provenance");
  assertExactKeys(provenance, "Asset provenance", [
    "author",
    "occurredAt",
    "source",
    "sourceIdentifier",
    "sourceUrl",
  ]);

  return Object.freeze({
    source: normalizeProvenanceTextValue(
      provenance.source,
      "Asset provenance source",
      normalizeProvenanceText,
    ),
    sourceUrl: normalizeProvenanceTextValue(
      provenance.sourceUrl,
      "Asset provenance sourceUrl",
      normalizeSourceUrl,
    ),
    sourceIdentifier: normalizeProvenanceTextValue(
      provenance.sourceIdentifier,
      "Asset provenance sourceIdentifier",
      normalizeProvenanceText,
    ),
    occurredAt: normalizeProvenanceDateValue(provenance.occurredAt),
    author: normalizeProvenanceTextValue(
      provenance.author,
      "Asset provenance author",
      normalizeProvenanceText,
    ),
  });
}

export function createAsset(input: CreateAssetInput): Asset {
  if (!assetTypes.includes(input.assetType)) {
    return invalid("Asset type is invalid.");
  }

  return Object.freeze({
    id: canonicalText(input.id, "Asset id", MAX_ASSET_TITLE_LENGTH),
    workspaceId: canonicalText(
      input.workspaceId,
      "Asset workspaceId",
      MAX_ASSET_TITLE_LENGTH,
    ),
    assetType: input.assetType,
    title: canonicalText(
      input.title,
      "Asset title",
      MAX_ASSET_TITLE_LENGTH,
    ),
    metadata: normalizeMetadata(input.assetType, input.metadata),
    provenance: normalizeProvenance(input.provenance),
    createdAt: validDate(input.createdAt, "Asset createdAt"),
  });
}
