import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";

export const segmentMovementKinds = Object.freeze([
  "STATIC",
  "SLOW_ZOOM_IN",
] as const);

export type SegmentMovementKind = (typeof segmentMovementKinds)[number];

export interface VideoRenderProfileV1 {
  readonly schemaVersion: "video-render-profile.v1";
  readonly profileVersion: "mediapilot.youtube-1080p-silent.v1";
  readonly width: 1920;
  readonly height: 1080;
  readonly frameRate: Readonly<{ readonly numerator: 30; readonly denominator: 1 }>;
  readonly timeBase: Readonly<{ readonly numerator: 1; readonly denominator: 90000 }>;
  readonly codec: "h264";
  readonly codecProfile: "high";
  readonly codecLevel: "4.0";
  readonly pixelFormat: "yuv420p";
  readonly gopFrames: 60;
  readonly keyframeStrategy: "FIXED_GOP_NO_SCENE_CUT";
  readonly metadataPolicy: "STRIP_ALL";
  readonly audioPolicy: "FORBIDDEN";
  readonly frameCountPolicy: "CEILING";
  readonly durationToleranceFrames: 1;
  readonly contentHash: string;
}

export interface SegmentRenderPolicyV1 {
  readonly schemaVersion: "segment-render-policy.v1";
  readonly policyVersion: "mediapilot.segment-render.v1";
  readonly profileContentHash: string;
  readonly movementPolicyVersion: "mediapilot.segment-movement.v1";
  readonly allowedMovements: readonly SegmentMovementKind[];
  readonly movementAssignment: "TEMPLATE_STATIC_ASSET_POSITION_PARITY";
  readonly slowZoom: Readonly<{
    readonly startScalePpm: 1_000_000;
    readonly endScalePpm: 1_080_000;
  }>;
  readonly templateBackgroundRgb: "101820";
  readonly bounds: Readonly<{
    readonly minimumDurationMs: 250;
    readonly maximumDurationMs: 30_000;
    readonly maximumInputBytes: 26_214_400;
    readonly maximumOutputBytes: 67_108_864;
    readonly processTimeoutMs: 120_000;
    readonly maximumCapturedOutputBytes: 65_536;
    readonly cpuThreads: 1;
    readonly maximumWorkingSetBytes: 1_073_741_824;
    readonly globalConcurrency: 1;
  }>;
  readonly contentHash: string;
}

type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };
type JsonRecord = Record<string, unknown>;

function invalid(message: string): never {
  throw new DomainError("VIDEO_RENDER_POLICY_INVALID", message);
}

function compare(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonical(value: Canonical): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : invalid("Video render policy numbers must be finite.");
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => compare(a, b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}

function hash(value: Canonical): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function assertSafeJson(value: unknown, field: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) invalid(`${field} must contain finite numbers.`);
    return;
  }
  if (typeof value !== "object") invalid(`${field} must be JSON data.`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) invalid(`${field} must not use a foreign prototype.`);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) invalid(`${field} must not contain symbol properties.`);
  const dataKeys = Array.isArray(value) ? (keys as string[]).filter((key) => key !== "length") : keys as string[];
  for (const key of dataKeys) {
    const descriptor = descriptors[key];
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) invalid(`${field} must contain enumerable data properties only.`);
    assertSafeJson(descriptor.value, `${field}.${key}`);
  }
  if (Array.isArray(value)) {
    if (keys.length !== value.length + 1 || keys.some((key, index) => index < value.length ? key !== String(index) : key !== "length")) invalid(`${field} arrays must be dense and canonical.`);
  }
}

function exactKeys(value: JsonRecord, expected: readonly string[], field: string): void {
  const actual = Object.keys(value).sort(compare);
  const wanted = [...expected].sort(compare);
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) invalid(`${field} properties are invalid.`);
}

const profilePayload = freeze({
  schemaVersion: "video-render-profile.v1" as const,
  profileVersion: "mediapilot.youtube-1080p-silent.v1" as const,
  width: 1920 as const,
  height: 1080 as const,
  frameRate: { numerator: 30 as const, denominator: 1 as const },
  timeBase: { numerator: 1 as const, denominator: 90000 as const },
  codec: "h264" as const,
  codecProfile: "high" as const,
  codecLevel: "4.0" as const,
  pixelFormat: "yuv420p" as const,
  gopFrames: 60 as const,
  keyframeStrategy: "FIXED_GOP_NO_SCENE_CUT" as const,
  metadataPolicy: "STRIP_ALL" as const,
  audioPolicy: "FORBIDDEN" as const,
  frameCountPolicy: "CEILING" as const,
  durationToleranceFrames: 1 as const,
});

export const officialVideoRenderProfileV1: VideoRenderProfileV1 = freeze({
  ...profilePayload,
  contentHash: hash(profilePayload),
});

const policyPayload = freeze({
  schemaVersion: "segment-render-policy.v1" as const,
  policyVersion: "mediapilot.segment-render.v1" as const,
  profileContentHash: officialVideoRenderProfileV1.contentHash,
  movementPolicyVersion: "mediapilot.segment-movement.v1" as const,
  allowedMovements: [...segmentMovementKinds],
  movementAssignment: "TEMPLATE_STATIC_ASSET_POSITION_PARITY" as const,
  slowZoom: { startScalePpm: 1_000_000 as const, endScalePpm: 1_080_000 as const },
  templateBackgroundRgb: "101820" as const,
  bounds: {
    minimumDurationMs: 250 as const,
    maximumDurationMs: 30_000 as const,
    maximumInputBytes: 26_214_400 as const,
    maximumOutputBytes: 67_108_864 as const,
    processTimeoutMs: 120_000 as const,
    maximumCapturedOutputBytes: 65_536 as const,
    cpuThreads: 1 as const,
    maximumWorkingSetBytes: 1_073_741_824 as const,
    globalConcurrency: 1 as const,
  },
});

export const officialSegmentRenderPolicyV1: SegmentRenderPolicyV1 = freeze({
  ...policyPayload,
  contentHash: hash(policyPayload),
});

export function selectSegmentMovementV1(input: Readonly<{ readonly scenePosition: number; readonly templateOnly: boolean }>): SegmentMovementKind {
  if (!Number.isSafeInteger(input.scenePosition) || input.scenePosition < 1) invalid("Scene position must be a positive safe integer.");
  return input.templateOnly || input.scenePosition % 2 === 1 ? "STATIC" : "SLOW_ZOOM_IN";
}

export function computeSegmentFrameCountV1(
  durationMs: number,
  profile: VideoRenderProfileV1 = officialVideoRenderProfileV1,
  startMs = 0,
): number {
  if (
    !Number.isSafeInteger(durationMs) ||
    durationMs < officialSegmentRenderPolicyV1.bounds.minimumDurationMs ||
    durationMs > officialSegmentRenderPolicyV1.bounds.maximumDurationMs
  ) invalid("Segment duration is outside the published bounds.");

  if (!Number.isSafeInteger(startMs) || startMs < 0) {
    invalid("Segment start is outside the published bounds.");
  }

  const endMs = startMs + durationMs;
  if (!Number.isSafeInteger(endMs)) {
    invalid("Segment end is outside safe integer bounds.");
  }

  const numerator = profile.frameRate.numerator;
  const denominator =
    1_000 * profile.frameRate.denominator;

  const startFrame =
    Math.ceil(startMs * numerator / denominator);

  const endFrame =
    Math.ceil(endMs * numerator / denominator);

  return endFrame - startFrame;
}

export function rehydrateVideoRenderProfileV1(value: unknown): VideoRenderProfileV1 {
  assertSafeJson(value, "VideoRenderProfileV1");
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid("VideoRenderProfileV1 must be an object.");
  exactKeys(value as JsonRecord, [...Object.keys(profilePayload), "contentHash"], "VideoRenderProfileV1");
  if (canonical(value as Canonical) !== canonical(officialVideoRenderProfileV1 as unknown as Canonical)) invalid("VideoRenderProfileV1 is not the published canonical profile.");
  return officialVideoRenderProfileV1;
}

export function rehydrateSegmentRenderPolicyV1(value: unknown): SegmentRenderPolicyV1 {
  assertSafeJson(value, "SegmentRenderPolicyV1");
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid("SegmentRenderPolicyV1 must be an object.");
  exactKeys(value as JsonRecord, [...Object.keys(policyPayload), "contentHash"], "SegmentRenderPolicyV1");
  if (canonical(value as Canonical) !== canonical(officialSegmentRenderPolicyV1 as unknown as Canonical)) invalid("SegmentRenderPolicyV1 is not the published canonical policy.");
  return officialSegmentRenderPolicyV1;
}
