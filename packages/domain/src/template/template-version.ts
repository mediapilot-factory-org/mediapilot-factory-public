import { createHash } from "node:crypto";

import { authorityDenseArray } from "../authority/version-authority.js";
import { DomainError } from "../errors.js";

export const templateVersionStatuses = Object.freeze([
  "DRAFT",
  "PUBLISHED",
  "RETIRED",
] as const);

export const templateZoneNames = Object.freeze([
  "INTRO",
  "BODY",
  "OUTRO",
] as const);

export type TemplateVersionStatus =
  (typeof templateVersionStatuses)[number];
export type TemplateZoneName = (typeof templateZoneNames)[number];

export interface TemplateZoneV1 {
  readonly name: TemplateZoneName;
  readonly layoutId: string;
  readonly typographyId: string;
  readonly minimumDurationMs: number;
  readonly maximumDurationMs: number;
}

export interface TemplateVersionV1 {
  readonly schemaVersion: "template-version.v1";
  readonly templateVersionId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly versionNumber: number;
  readonly templateVersion: string;
  readonly status: TemplateVersionStatus;
  readonly canvas: Readonly<{
    width: 1920;
    height: 1080;
    aspectRatio: "16:9";
  }>;
  readonly duration: Readonly<{
    formatClass: "STANDARD";
    minimumDesiredMs: 510_000;
    targetMs: 555_000;
    maximumDesiredMs: 600_000;
    audioMasterAuthoritative: true;
  } | {
    formatClass: "DOCUMENTARY_LAUNCH";
    minimumDesiredMs: 480_000;
    targetMs: number;
    maximumDesiredMs: 720_000;
    audioMasterAuthoritative: true;
  }>;
  readonly maximumConcurrentAssets: number;
  readonly zones: readonly TemplateZoneV1[];
  readonly contentHash: string;
  readonly createdAt: string;
  readonly publishedBy: string | null;
  readonly publishedAt: string | null;
}

export type CreateTemplateVersionV1Input = Omit<
  TemplateVersionV1,
  "schemaVersion" | "contentHash"
>;

type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };
type JsonRecord = Record<string, unknown>;

function invalid(message: string): never {
  throw new DomainError("TEMPLATE_VERSION_INVALID", message);
}

function object(value: unknown, field: string): JsonRecord {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    return invalid(`${field} must be a plain object.`);
  }
  return value as JsonRecord;
}

function exactKeys(
  value: JsonRecord,
  expected: readonly string[],
  field: string,
): void {
  const keys = Reflect.ownKeys(value);
  if (
    keys.some((key) => typeof key !== "string") ||
    keys.length !== expected.length ||
    keys.some((key) => {
      if (typeof key !== "string" || !expected.includes(key)) {
        return true;
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor?.enumerable !== true || !("value" in descriptor);
    })
  ) {
    invalid(`${field} properties are invalid.`);
  }
}

function text(value: unknown, field: string, maximum = 128): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > maximum
  ) {
    return invalid(`${field} must be canonical bounded text.`);
  }
  return value;
}

function internalReference(value: unknown, field: string): string {
  const reference = text(value, field, 64);
  if (!/^[a-z][a-z0-9-]*$/u.test(reference)) {
    return invalid(`${field} must be an internal reference identifier.`);
  }
  return reference;
}

function positiveInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    return invalid(`${field} must be a positive safe integer.`);
  }
  return value as number;
}

function instant(value: unknown, field: string): string {
  if (typeof value !== "string") {
    return invalid(`${field} must be canonical UTC ISO 8601.`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) {
    return invalid(`${field} must be canonical UTC ISO 8601.`);
  }
  return value;
}

function canonicalize(value: CanonicalValue): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(",")}]`;
  }
  const record = value as { readonly [key: string]: CanonicalValue };
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key]!)}`)
    .join(",")}}`;
}

function hash(value: CanonicalValue): string {
  return createHash("sha256").update(canonicalize(value)).digest("hex");
}

function normalizeCanvas(value: unknown): TemplateVersionV1["canvas"] {
  const input = object(value, "TemplateVersion canvas");
  exactKeys(input, ["width", "height", "aspectRatio"], "TemplateVersion canvas");
  if (
    input.width !== 1920 ||
    input.height !== 1080 ||
    input.aspectRatio !== "16:9"
  ) {
    return invalid("TemplateVersion canvas must be 1920x1080 (16:9) for the MVP.");
  }
  return Object.freeze({ width: 1920, height: 1080, aspectRatio: "16:9" as const });
}

function normalizeDuration(value: unknown): TemplateVersionV1["duration"] {
  const input = object(value, "TemplateVersion duration");
  exactKeys(
    input,
    [
      "formatClass",
      "minimumDesiredMs",
      "targetMs",
      "maximumDesiredMs",
      "audioMasterAuthoritative",
    ],
    "TemplateVersion duration",
  );
  if (input.formatClass === "DOCUMENTARY_LAUNCH") {
    const minimumDesiredMs = 480_000;
    const maximumDesiredMs = 720_000;
    const targetMs = positiveInteger(input.targetMs, "TemplateVersion duration targetMs");
    if (
      input.minimumDesiredMs !== minimumDesiredMs ||
      input.maximumDesiredMs !== maximumDesiredMs ||
      targetMs <= minimumDesiredMs ||
      targetMs >= maximumDesiredMs ||
      input.audioMasterAuthoritative !== true
    ) {
      return invalid("TemplateVersion duration must use the 8–12 minute DOCUMENTARY_LAUNCH audio-master policy.");
    }
    return Object.freeze({
      formatClass: "DOCUMENTARY_LAUNCH" as const,
      minimumDesiredMs,
      targetMs,
      maximumDesiredMs,
      audioMasterAuthoritative: true as const,
    });
  }
  if (
    input.formatClass !== "STANDARD" ||
    input.minimumDesiredMs !== 510_000 ||
    input.targetMs !== 555_000 ||
    input.maximumDesiredMs !== 600_000 ||
    input.audioMasterAuthoritative !== true
  ) {
    return invalid("TemplateVersion duration must use the approved STANDARD audio-master policy.");
  }
  return Object.freeze({
    formatClass: "STANDARD" as const,
    minimumDesiredMs: 510_000 as const,
    targetMs: 555_000 as const,
    maximumDesiredMs: 600_000 as const,
    audioMasterAuthoritative: true as const,
  });
}

function normalizeZones(
  value: unknown,
  duration: TemplateVersionV1["duration"],
): readonly TemplateZoneV1[] {
  if (!Array.isArray(value) || value.length !== templateZoneNames.length) {
    return invalid("TemplateVersion zones must contain INTRO, BODY, and OUTRO.");
  }

  const zones = value.map((raw, index) => {
    const input = object(raw, `TemplateVersion zones[${index}]`);
    exactKeys(
      input,
      [
        "name",
        "layoutId",
        "typographyId",
        "minimumDurationMs",
        "maximumDurationMs",
      ],
      `TemplateVersion zones[${index}]`,
    );
    if (input.name !== templateZoneNames[index]) {
      return invalid("TemplateVersion zones must be ordered INTRO, BODY, and OUTRO.");
    }

    const minimumDurationMs = positiveInteger(
      input.minimumDurationMs,
      `TemplateVersion zones[${index}] minimumDurationMs`,
    );
    const maximumDurationMs = positiveInteger(
      input.maximumDurationMs,
      `TemplateVersion zones[${index}] maximumDurationMs`,
    );
    if (minimumDurationMs > maximumDurationMs) {
      return invalid("TemplateVersion zone duration bounds are invalid.");
    }

    return Object.freeze({
      name: input.name,
      layoutId: internalReference(
        input.layoutId,
        `TemplateVersion zones[${index}] layoutId`,
      ),
      typographyId: internalReference(
        input.typographyId,
        `TemplateVersion zones[${index}] typographyId`,
      ),
      minimumDurationMs,
      maximumDurationMs,
    } as TemplateZoneV1);
  });

  const minimumTotalMs = zones.reduce(
    (total, zone) => total + zone.minimumDurationMs,
    0,
  );
  const maximumTotalMs = zones.reduce(
    (total, zone) => total + zone.maximumDurationMs,
    0,
  );
  if (minimumTotalMs > duration.minimumDesiredMs || maximumTotalMs < duration.maximumDesiredMs) {
    return invalid(`TemplateVersion zone bounds cannot cover the ${duration.formatClass} duration range.`);
  }

  return Object.freeze(zones);
}

function contentPayload(input: Readonly<{
  templateVersionId: string;
  workspaceId: string;
  channelProfileId: string;
  versionNumber: number;
  templateVersion: string;
  canvas: TemplateVersionV1["canvas"];
  duration: TemplateVersionV1["duration"];
  maximumConcurrentAssets: number;
  zones: readonly TemplateZoneV1[];
}>): CanonicalValue {
  return {
    templateVersionId: input.templateVersionId,
    workspaceId: input.workspaceId,
    channelProfileId: input.channelProfileId,
    versionNumber: input.versionNumber,
    templateVersion: input.templateVersion,
    canvas: {
      width: input.canvas.width,
      height: input.canvas.height,
      aspectRatio: input.canvas.aspectRatio,
    },
    duration: {
      formatClass: input.duration.formatClass,
      minimumDesiredMs: input.duration.minimumDesiredMs,
      targetMs: input.duration.targetMs,
      maximumDesiredMs: input.duration.maximumDesiredMs,
      audioMasterAuthoritative: input.duration.audioMasterAuthoritative,
    },
    maximumConcurrentAssets: input.maximumConcurrentAssets,
    zones: input.zones.map((zone) => ({
      name: zone.name,
      layoutId: zone.layoutId,
      typographyId: zone.typographyId,
      minimumDurationMs: zone.minimumDurationMs,
      maximumDurationMs: zone.maximumDurationMs,
    })),
  };
}

export function createTemplateVersionV1(
  input: CreateTemplateVersionV1Input,
): TemplateVersionV1 {
  const raw = object(input, "TemplateVersion");
  exactKeys(
    raw,
    [
      "templateVersionId",
      "workspaceId",
      "channelProfileId",
      "versionNumber",
      "templateVersion",
      "status",
      "canvas",
      "duration",
      "maximumConcurrentAssets",
      "zones",
      "createdAt",
      "publishedBy",
      "publishedAt",
    ],
    "TemplateVersion",
  );
  if (!templateVersionStatuses.includes(raw.status as TemplateVersionStatus)) {
    return invalid("TemplateVersion status is invalid.");
  }
  const versionNumber = positiveInteger(
    raw.versionNumber,
    "TemplateVersion versionNumber",
  );

  const createdAt = instant(raw.createdAt, "TemplateVersion createdAt");
  const publishedBy = raw.publishedBy === null
    ? null
    : text(raw.publishedBy, "TemplateVersion publishedBy");
  const publishedAt = raw.publishedAt === null
    ? null
    : instant(raw.publishedAt, "TemplateVersion publishedAt");
  if (
    (raw.status === "PUBLISHED" || raw.status === "RETIRED") &&
    (publishedBy === null || publishedAt === null)
  ) {
    return invalid("A published or retired TemplateVersion requires human publication evidence.");
  }
  if (
    raw.status === "DRAFT" &&
    (publishedBy !== null || publishedAt !== null)
  ) {
    return invalid("A draft TemplateVersion cannot contain publication evidence.");
  }
  if (publishedAt !== null && publishedAt < createdAt) {
    return invalid("TemplateVersion publishedAt cannot precede createdAt.");
  }

  const duration = normalizeDuration(raw.duration);
  const normalized = {
    templateVersionId: text(raw.templateVersionId, "TemplateVersion templateVersionId"),
    workspaceId: text(raw.workspaceId, "TemplateVersion workspaceId"),
    channelProfileId: text(raw.channelProfileId, "TemplateVersion channelProfileId"),
    versionNumber,
    templateVersion: text(raw.templateVersion, "TemplateVersion templateVersion", 64),
    canvas: normalizeCanvas(raw.canvas),
    duration,
    maximumConcurrentAssets: positiveInteger(
      raw.maximumConcurrentAssets,
      "TemplateVersion maximumConcurrentAssets",
    ),
    zones: normalizeZones(raw.zones, duration),
  };
  if (normalized.maximumConcurrentAssets > 32) {
    return invalid("TemplateVersion maximumConcurrentAssets must not exceed 32.");
  }

  return Object.freeze({
    schemaVersion: "template-version.v1",
    ...normalized,
    status: raw.status as TemplateVersionStatus,
    contentHash: hash(contentPayload(normalized)),
    createdAt,
    publishedBy,
    publishedAt,
  });
}

export function rehydrateTemplateVersionV1(value: unknown): TemplateVersionV1 {
  const input = object(value, "TemplateVersion");
  exactKeys(
    input,
    [
      "schemaVersion",
      "templateVersionId",
      "workspaceId",
      "channelProfileId",
      "versionNumber",
      "templateVersion",
      "status",
      "canvas",
      "duration",
      "maximumConcurrentAssets",
      "zones",
      "contentHash",
      "createdAt",
      "publishedBy",
      "publishedAt",
    ],
    "TemplateVersion",
  );
  if (input.schemaVersion !== "template-version.v1") {
    return invalid("TemplateVersion schemaVersion is invalid.");
  }
  if (
    typeof input.contentHash !== "string" ||
    !/^[0-9a-f]{64}$/u.test(input.contentHash)
  ) {
    return invalid("TemplateVersion contentHash must be a lowercase SHA-256.");
  }
  authorityDenseArray(
    input.zones,
    "TemplateVersion zones",
    invalid,
    templateZoneNames.length,
  );
  const {
    schemaVersion: _schemaVersion,
    contentHash: suppliedHash,
    ...creation
  } = input;
  const normalized = createTemplateVersionV1(
    creation as unknown as CreateTemplateVersionV1Input,
  );
  if (normalized.contentHash !== suppliedHash) {
    return invalid(
      "TemplateVersion contentHash does not match its canonical content.",
    );
  }
  return normalized;
}

export function assertTemplateVersionIsPublished(
  version: TemplateVersionV1,
): void {
  if (version.status !== "PUBLISHED") {
    throw new DomainError(
      "TEMPLATE_VERSION_NOT_PUBLISHED",
      "Only a human-published TemplateVersion can be used in production.",
      { templateVersionId: version.templateVersionId, status: version.status },
    );
  }
}

export function templateVersionReference(
  version: TemplateVersionV1,
): Readonly<{
  templateVersionId: string;
  templateVersion: string;
  contentHash: string;
}> {
  assertTemplateVersionIsPublished(version);
  return Object.freeze({
    templateVersionId: version.templateVersionId,
    templateVersion: version.templateVersion,
    contentHash: version.contentHash,
  });
}
