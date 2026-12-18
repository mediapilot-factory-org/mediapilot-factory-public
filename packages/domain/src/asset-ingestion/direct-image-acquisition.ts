import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";

export const directImageMaximumBytesV1 = 25 * 1_048_576;
export const directImageMaximumDimensionV1 = 16_384;
export const directImageMaximumPixelsV1 = 64_000_000;

export type DirectAssetAcquisitionKindV1 =
  | "USER_UPLOAD"
  | "PROVIDER_QUARANTINE";
export type DirectImageMimeTypeV1 =
  | "image/jpeg"
  | "image/png"
  | "image/webp";
export type DirectImageInspectionStatusV1 = "PASSED" | "FAILED";
export type DirectImageMalwareStatusV1 =
  | "CLEAN"
  | "SUSPECTED"
  | "UNAVAILABLE";

export interface DirectImageObjectRefV1 {
  readonly objectKey: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

export interface DirectAssetAcquisitionReceiptV1 {
  readonly schemaVersion: "direct-asset-acquisition-receipt.v1";
  readonly ingestionId: string;
  readonly workspaceId: string;
  readonly assetVersionId: string;
  readonly assetType: "IMAGE";
  readonly acquisitionKind: DirectAssetAcquisitionKindV1;
  readonly actor: Readonly<{ type: "USER" | "SERVICE"; id: string }>;
  readonly quarantineObject: DirectImageObjectRefV1;
  readonly createdAt: string;
  readonly completedAt: string;
  readonly contentHash: string;
}

export interface QuarantineVideoProbeV1 {
  readonly schemaVersion: "quarantine-video-probe.v1";
  readonly mimeType: "video/mp4";
  readonly codec: "h264";
  readonly streamIndex: number;
  readonly width: number;
  readonly height: number;
  readonly timeBaseNumerator: number;
  readonly timeBaseDenominator: number;
  readonly durationTicks: number;
  readonly decodedFrames: number;
}

export interface DirectImageInspectionReportV1 {
  readonly schemaVersion: "direct-image-inspection-report.v1";
  readonly ingestionId: string;
  readonly workspaceId: string;
  readonly assetVersionId: string;
  readonly quarantineObject: DirectImageObjectRefV1;
  readonly status: DirectImageInspectionStatusV1;
  readonly detectedMimeType: DirectImageMimeTypeV1 | null;
  readonly parserStatus: "VALID" | "AMBIGUOUS" | "INVALID";
  readonly dimensions: Readonly<{ width: number; height: number }> | null;
  readonly flags: Readonly<{
    activeContentDetected: boolean;
    archiveDetected: boolean;
    encryptedContentDetected: boolean;
    polyglotDetected: boolean;
    trailingDataDetected: boolean;
  }>;
  readonly malware: Readonly<{
    status: DirectImageMalwareStatusV1;
    engineVersion: string | null;
    signaturesVersion: string | null;
  }>;
  readonly reasons: readonly string[];
  readonly inspectorVersion: string;
  readonly inspectedAt: string;
  readonly videoProbe?: QuarantineVideoProbeV1;
  readonly contentHash: string;
}

type Canonical = null | boolean | number | string | readonly Canonical[] |
  { readonly [key: string]: Canonical };
const sha256Pattern = /^[0-9a-f]{64}$/u;
const keySegmentPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

function invalid(message: string): never {
  throw new DomainError("ASSET_INGESTION_INVALID", message);
}

function canonical(value: Canonical): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}

export function canonicalDirectImageEvidenceV1(value: unknown): string {
  return canonical(value as Canonical);
}

export function hashDirectImageEvidenceV1(value: unknown): string {
  return createHash("sha256").update(canonicalDirectImageEvidenceV1(value), "utf8").digest("hex");
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function exactObject(value: unknown, allowed: readonly string[], name: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).sort().join("|") !== [...allowed].sort().join("|")) return invalid(`${name} properties are invalid.`);
  return value as Record<string, unknown>;
}

function text(value: unknown, name: string, maximum = 256): string {
  if (typeof value !== "string" || value.length < 1 || value.length > maximum ||
      value !== value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) {
    return invalid(`${name} must be canonical bounded text.`);
  }
  return value;
}

function instant(value: unknown, name: string): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value)) ||
      new Date(value).toISOString() !== value) return invalid(`${name} must be canonical UTC.`);
  return value;
}

function objectKey(value: unknown): string {
  const key = text(value, "objectKey", 1_024);
  if (key.startsWith("/") || key.endsWith("/") || key.includes("\\") || key.includes("//") ||
      key.split("/").some((segment) => segment === "." || segment === ".." || !keySegmentPattern.test(segment))) {
    return invalid("objectKey must be a canonical relative key without traversal.");
  }
  return key;
}

function objectRef(value: DirectImageObjectRefV1, workspaceId: string): DirectImageObjectRefV1 {
  const key = objectKey(value.objectKey);
  if (!key.startsWith(`workspaces/${workspaceId}/quarantine/`)) {
    return invalid("The quarantine object key must remain inside its Workspace namespace.");
  }
  if (typeof value.sha256 !== "string" || !sha256Pattern.test(value.sha256)) {
    return invalid("sha256 must be a lowercase SHA-256.");
  }
  if (!Number.isSafeInteger(value.sizeBytes) || value.sizeBytes < 1 || value.sizeBytes > directImageMaximumBytesV1) {
    return invalid("sizeBytes exceeds the bounded IMAGE acquisition limit.");
  }
  return freeze({ objectKey: key, sha256: value.sha256, sizeBytes: value.sizeBytes });
}

export function createDirectAssetAcquisitionReceiptV1(
  input: Omit<DirectAssetAcquisitionReceiptV1, "contentHash">,
): DirectAssetAcquisitionReceiptV1 {
  exactObject(input, ["schemaVersion","ingestionId","workspaceId","assetVersionId","assetType","acquisitionKind","actor","quarantineObject","createdAt","completedAt"], "Direct acquisition receipt");
  exactObject(input.actor, ["type","id"], "Direct acquisition actor");
  exactObject(input.quarantineObject, ["objectKey","sha256","sizeBytes"], "Direct acquisition object");
  if (input.schemaVersion !== "direct-asset-acquisition-receipt.v1" || input.assetType !== "IMAGE" ||
      (input.acquisitionKind !== "USER_UPLOAD" && input.acquisitionKind !== "PROVIDER_QUARANTINE") ||
      (input.actor.type !== "USER" && input.actor.type !== "SERVICE")) {
    return invalid("Direct IMAGE acquisition authority is invalid.");
  }
  const workspaceId = text(input.workspaceId, "workspaceId");
  const normalized = freeze({
    schemaVersion: input.schemaVersion,
    ingestionId: text(input.ingestionId, "ingestionId"),
    workspaceId,
    assetVersionId: text(input.assetVersionId, "assetVersionId"),
    assetType: input.assetType,
    acquisitionKind: input.acquisitionKind,
    actor: freeze({ type: input.actor.type, id: text(input.actor.id, "actor.id") }),
    quarantineObject: objectRef(input.quarantineObject, workspaceId),
    createdAt: instant(input.createdAt, "createdAt"),
    completedAt: instant(input.completedAt, "completedAt"),
  });
  if (normalized.completedAt < normalized.createdAt) return invalid("completedAt precedes createdAt.");
  return freeze({ ...normalized, contentHash: hashDirectImageEvidenceV1(normalized) });
}

export function rehydrateDirectAssetAcquisitionReceiptV1(
  input: DirectAssetAcquisitionReceiptV1,
): DirectAssetAcquisitionReceiptV1 {
  exactObject(input, ["schemaVersion","ingestionId","workspaceId","assetVersionId","assetType","acquisitionKind","actor","quarantineObject","createdAt","completedAt","contentHash"], "Direct acquisition receipt");
  const { contentHash, ...payload } = input;
  const normalized = createDirectAssetAcquisitionReceiptV1(payload);
  if (normalized.contentHash !== contentHash) return invalid("Direct acquisition receipt hash mismatch.");
  return normalized;
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return invalid(`${name} must be a positive safe integer.`);
  return value;
}

export function normalizeQuarantineVideoProbeV1(value: unknown): QuarantineVideoProbeV1 {
  const input = exactObject(value, ["schemaVersion", "mimeType", "codec", "streamIndex", "width", "height",
    "timeBaseNumerator", "timeBaseDenominator", "durationTicks", "decodedFrames"], "Quarantined video probe");
  if (input.schemaVersion !== "quarantine-video-probe.v1" || input.mimeType !== "video/mp4" || input.codec !== "h264"
    || (input.streamIndex !== 0 && input.streamIndex !== 1)) {
    return invalid("Quarantined video format or stream index is invalid.");
  }
  const width = positiveInteger(input.width, "width");
  const height = positiveInteger(input.height, "height");
  if (width > directImageMaximumDimensionV1 || height > directImageMaximumDimensionV1 ||
    width * height > directImageMaximumPixelsV1) return invalid("Video dimensions exceed the quarantine bounds.");
  return freeze({
    schemaVersion: input.schemaVersion, mimeType: input.mimeType, codec: input.codec,
    streamIndex: input.streamIndex, width, height,
    timeBaseNumerator: positiveInteger(input.timeBaseNumerator, "timeBaseNumerator"),
    timeBaseDenominator: positiveInteger(input.timeBaseDenominator, "timeBaseDenominator"),
    durationTicks: positiveInteger(input.durationTicks, "durationTicks"),
    decodedFrames: positiveInteger(input.decodedFrames, "decodedFrames"),
  });
}

const inspectionFields = ["schemaVersion","ingestionId","workspaceId","assetVersionId","quarantineObject","status",
  "detectedMimeType","parserStatus","dimensions","flags","malware","reasons","inspectorVersion","inspectedAt"] as const;

function includesVideoProbe(input: unknown): boolean {
  return typeof input === "object" && input !== null && Object.hasOwn(input, "videoProbe");
}

export function createDirectImageInspectionReportV1(
  input: Omit<DirectImageInspectionReportV1, "contentHash">,
): DirectImageInspectionReportV1 {
  const hasVideoProbe = includesVideoProbe(input);
  exactObject(input, hasVideoProbe ? [...inspectionFields, "videoProbe"] : inspectionFields, "Inspection report");
  exactObject(input.quarantineObject, ["objectKey","sha256","sizeBytes"], "Inspection quarantine object");
  exactObject(input.flags, ["activeContentDetected","archiveDetected","encryptedContentDetected","polyglotDetected","trailingDataDetected"], "Inspection flags");
  exactObject(input.malware, ["status","engineVersion","signaturesVersion"], "Inspection malware evidence");
  if (input.dimensions !== null) exactObject(input.dimensions, ["width","height"], "Inspection dimensions");
  if (input.schemaVersion !== "direct-image-inspection-report.v1" || (input.status !== "PASSED" && input.status !== "FAILED") ||
      !(["VALID","AMBIGUOUS","INVALID"] as const).includes(input.parserStatus) ||
      !(["CLEAN","SUSPECTED","UNAVAILABLE"] as const).includes(input.malware.status) ||
      Object.values(input.flags).some(flag => typeof flag !== "boolean")) return invalid("Inspection status evidence is invalid.");
  const workspaceId = text(input.workspaceId, "workspaceId");
  const mime = input.detectedMimeType;
  if (mime !== null && mime !== "image/jpeg" && mime !== "image/png" && mime !== "image/webp") {
    return invalid("Inspection detected MIME is unsupported.");
  }
  if (!Array.isArray(input.reasons) || input.reasons.length > 32 || new Set(input.reasons).size !== input.reasons.length) return invalid("Inspection reasons are invalid.");
  const dimensions = input.dimensions === null ? null : freeze({
    width: Number.isSafeInteger(input.dimensions.width) && input.dimensions.width > 0 ? input.dimensions.width : invalid("width is invalid."),
    height: Number.isSafeInteger(input.dimensions.height) && input.dimensions.height > 0 ? input.dimensions.height : invalid("height is invalid."),
  });
  if (input.malware.status !== "UNAVAILABLE" && input.malware.engineVersion === null) {
    return invalid("A CLEAN or SUSPECTED malware result requires scanner engine authority.");
  }
  if (dimensions !== null && (dimensions.width > directImageMaximumDimensionV1 || dimensions.height > directImageMaximumDimensionV1 ||
      dimensions.width * dimensions.height > directImageMaximumPixelsV1)) return invalid("Decoded IMAGE dimensions exceed policy.");
  const cleanValid = input.status === "PASSED" && input.parserStatus === "VALID" &&
    mime !== null && dimensions !== null && input.malware.status === "CLEAN" &&
    Object.values(input.flags).every((flag) => flag === false) && input.reasons.length === 0;
  if ((input.status === "PASSED") !== cleanValid) return invalid("Only an unambiguous decoded CLEAN image can pass inspection.");
  const videoProbe = hasVideoProbe ? normalizeQuarantineVideoProbeV1(input.videoProbe) : undefined;
  if (videoProbe !== undefined && (input.status !== "FAILED" || input.parserStatus !== "INVALID" || mime !== null ||
    dimensions !== null || input.malware.status !== "CLEAN" || Object.values(input.flags).some(Boolean))) {
    return invalid("A video probe can only document a CLEAN, non-admitted quarantine object.");
  }
  const normalized = freeze({
    schemaVersion: input.schemaVersion,
    ingestionId: text(input.ingestionId, "ingestionId"), workspaceId,
    assetVersionId: text(input.assetVersionId, "assetVersionId"),
    quarantineObject: objectRef(input.quarantineObject, workspaceId), status: input.status,
    detectedMimeType: mime, parserStatus: input.parserStatus, dimensions,
    flags: freeze({ ...input.flags }),
    malware: freeze({ status: input.malware.status,
      engineVersion: input.malware.engineVersion === null ? null : text(input.malware.engineVersion, "engineVersion"),
      signaturesVersion: input.malware.signaturesVersion === null ? null : text(input.malware.signaturesVersion, "signaturesVersion") }),
    reasons: Object.freeze(input.reasons.map((reason) => text(reason, "reason", 128))),
    inspectorVersion: text(input.inspectorVersion, "inspectorVersion"),
    inspectedAt: instant(input.inspectedAt, "inspectedAt"),
    ...(videoProbe === undefined ? {} : { videoProbe }),
  });
  return freeze({ ...normalized, contentHash: hashDirectImageEvidenceV1(normalized) });
}

export function rehydrateDirectImageInspectionReportV1(input: DirectImageInspectionReportV1): DirectImageInspectionReportV1 {
  exactObject(input, includesVideoProbe(input)
    ? [...inspectionFields, "videoProbe", "contentHash"] : [...inspectionFields, "contentHash"], "Inspection report");
  const { contentHash, ...payload } = input;
  const normalized = createDirectImageInspectionReportV1(payload);
  if (normalized.contentHash !== contentHash) return invalid("Inspection report hash mismatch.");
  return normalized;
}
