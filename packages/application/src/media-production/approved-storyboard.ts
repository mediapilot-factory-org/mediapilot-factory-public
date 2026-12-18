import { createHash } from "node:crypto";

import { normalizeArchiveVideoIntervalV1, normalizeDocumentaryGraphicV1, normalizeDocumentaryShotMotionV1, type RenderPlanStoryboardSceneV1, type RenderPlanStoryboardShotV1 } from "@mediapilot/domain";

const maxStoryboardBytes = 256 * 1024;
const maxStoryboardUnits = 1_000;
const maxStoryboardAssets = 100;

export interface ApprovedStoryboardUnitV1 {
  readonly narration: string;
  readonly scene: Omit<RenderPlanStoryboardSceneV1, "shots"> & {
    readonly shots: readonly Omit<RenderPlanStoryboardShotV1, "attribution">[];
  };
  readonly assetSha256s: readonly string[];
}

export interface ApprovedStoryboardV1 {
  readonly storyboardHash: string;
  readonly dossierHash?: string;
  readonly units: readonly ApprovedStoryboardUnitV1[];
}

function invalid(message: string): never {
  throw new Error(`Approved storyboard is invalid: ${message}`);
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return invalid("expected an object.");
  }
  return value as Record<string, unknown>;
}

function boundedArray(value: unknown, maximum: number): readonly unknown[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > maximum) {
    return invalid("expected a bounded, non-empty list.");
  }
  return value;
}

function nonNegativeMs(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return invalid("expected integer milliseconds.");
  }
  return value;
}

function text(value: unknown, maximum: number): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum || value !== value.trim()) {
    return invalid("expected canonical, bounded text.");
  }
  return value;
}

function sha256(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/u.test(value)) {
    return invalid("expected a SHA-256 digest.");
  }
  return value;
}

function crop(value: unknown): readonly [number, number, number, number] {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((item) =>
    typeof item === "number" && Number.isFinite(item) && item >= 0 && item <= 1)) {
    return invalid("crop coordinates must be normalized.");
  }
  const [x, y, width, height] = value as [number, number, number, number];
  if (width <= 0 || height <= 0 || x + width > 1 + Number.EPSILON || y + height > 1 + Number.EPSILON) {
    return invalid("crop must fit the exact source image.");
  }
  return Object.freeze([x, y, width, height] as const);
}

/**
 * The reviewed hash covers the original UTF-8 bytes, including the editorial
 * metadata. Only the render-relevant fields are projected into the pipeline.
 */
export function parseApprovedStoryboardV1(value: unknown, expectedHash: string): ApprovedStoryboardV1 {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > maxStoryboardBytes ||
      createHash("sha256").update(value, "utf8").digest("hex") !== sha256(expectedHash)) {
    return invalid("the storyboard bytes do not match the reviewed digest or exceed the size limit.");
  }
  const root = record(JSON.parse(value) as unknown);
  const knownAssets = new Map<string, string>();
  for (const rawAsset of boundedArray(root.assets, maxStoryboardAssets)) {
    const asset = record(rawAsset);
    const id = text(asset.id, 256);
    if (knownAssets.has(id)) return invalid("an asset identity is repeated.");
    knownAssets.set(id, sha256(asset.imageSHA256));
  }
  let previousEnd = 0;
  const units = boundedArray(root.units, maxStoryboardUnits).map((rawUnit) => {
    const unit = record(rawUnit);
    const start = nonNegativeMs(unit.startMs);
    const end = nonNegativeMs(unit.endMs);
    if (start !== previousEnd || end <= start) return invalid("unit timing is not contiguous.");
    previousEnd = end;
    const layout = unit.layout;
    if (layout !== "PANELS_SIMULTANEOUS" && layout !== "SUCCESSIVE_SHOTS") {
      return invalid("layout is unsupported.");
    }
    const simultaneous = layout === "PANELS_SIMULTANEOUS";
    let previousShotEnd = start;
    const assetSha256s: string[] = [];
    const shots = boundedArray(unit.shots, simultaneous ? 3 : 12).map((rawShot, index) => {
      const shot = record(rawShot);
      const shotStart = nonNegativeMs(shot.startMs);
      const shotEnd = nonNegativeMs(shot.endMs);
      const durationMs = nonNegativeMs(shot.durationMs);
      const digest = sha256(shot.imageSHA256);
      if (knownAssets.get(text(shot.assetId, 256)) !== digest) {
        return invalid("a shot does not match its declared asset digest.");
      }
      if (shotEnd <= shotStart || shotEnd > end || durationMs !== shotEnd - shotStart ||
          (simultaneous ? shotStart !== start || shotEnd !== end : shotStart !== previousShotEnd)) {
        return invalid("shot timing is inconsistent with the layout.");
      }
      const videoInterval = Object.hasOwn(shot, "videoInterval") ? normalizeArchiveVideoIntervalV1(shot.videoInterval) : undefined;
      if (videoInterval !== undefined && (simultaneous || Object.hasOwn(shot, "motion") || Object.hasOwn(unit, "photoTransition") ||
          videoInterval.endMs - videoInterval.startMs !== durationMs)) return invalid("archive video interval is incompatible with the shot timing or layout.");
      previousShotEnd = shotEnd;
      assetSha256s.push(digest);
      return {
        usageSlot: index === 0 ? "primary" : `shot-${index + 1}`,
        durationMs,
        cropNormalizedXYWH: crop(shot.cropNormalizedXYWH),
        ...(videoInterval === undefined ? {} : { videoInterval }),
        ...(Object.hasOwn(shot, "motion") ? { motion: normalizeDocumentaryShotMotionV1(shot.motion) } : {}),
        scaleLabel: shot.scaleLabel === null ? null : text(shot.scaleLabel, 120),
      };
    });
    if (simultaneous && shots.length < 2) return invalid("simultaneous layout requires at least two panels.");
    if (previousShotEnd !== end) return invalid("shots do not cover their narrative unit.");
    const hasPhotoTransition = Object.hasOwn(unit, "photoTransition");
    if (hasPhotoTransition && (unit.photoTransition !== "FADE_THROUGH_BLACK" || simultaneous || shots.length < 2)) {
      return invalid("photo transition requires at least two successive photographs.");
    }
    return Object.freeze({
      narration: text(unit.narration, 8_000),
      scene: Object.freeze({
        layout,
        shots: Object.freeze(shots),
        ...(Object.hasOwn(unit, "graphic") ? { graphic: normalizeDocumentaryGraphicV1(unit.graphic) } : {}),
        ...(hasPhotoTransition ? { photoTransition: "FADE_THROUGH_BLACK" as const } : {}),
        manufactureDisclaimer: unit.manufactureDisclaimer === null ? null : text(unit.manufactureDisclaimer, 512),
      }),
      assetSha256s: Object.freeze(assetSha256s),
    });
  });
  return Object.freeze({
    storyboardHash: expectedHash,
    ...(root.dossierHash === undefined ? {} : { dossierHash: sha256(root.dossierHash) }),
    units: Object.freeze(units),
  });
}
