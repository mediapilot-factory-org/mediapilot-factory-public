import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";
import { normalizeArchiveVideoIntervalV1, type ArchiveVideoIntervalV1 } from "../asset-ingestion/archive-video-interval.js";
import { normalizeDocumentaryGraphicV1, type DocumentaryGraphicV1 } from "./documentary-graphic.js";
import type { VarietyPolicyThresholdsV1 } from "../variety/variety-policy.js";

export const renderPlanStatuses = Object.freeze([
  "DRAFT",
  "VALIDATED",
  "FROZEN",
  "SUPERSEDED",
] as const);

export type RenderPlanStatus = (typeof renderPlanStatuses)[number];

export interface RenderPlanAudioMasterRefV1 {
  readonly generationId: string;
  readonly artifactId: string;
  readonly artifactSha256: string;
  readonly durationMs: number;
}

export interface RenderPlanNarrativeUnitRefV1 {
  readonly scriptUnitId: string;
  readonly position: number;
  readonly startMs: number;
  readonly endMs: number;
}

export interface RenderPlanNarrativeTimingRefV1 {
  readonly timingId: string;
  readonly timingHash: string;
  readonly scriptVersionId: string;
  readonly generationId: string;
  readonly artifactId: string;
  readonly durationMs: number;
  readonly units: readonly RenderPlanNarrativeUnitRefV1[];
}

export interface RenderPlanTemplateVersionRefV1 {
  readonly templateVersionId: string;
  readonly templateVersion: string;
  readonly contentHash: string;
}

/** Immutable policy evidence evaluated by S8-005 and retained by the plan. */
export interface RenderPlanVarietyPolicyRefV1 {
  readonly policyVersion: string;
  readonly policyHash: string;
  readonly thresholds: VarietyPolicyThresholdsV1;
}

export interface RenderPlanAssetRefV1 {
  readonly usageSlot: string;
  readonly assetVersionId: string;
  readonly assetSha256: string;
  readonly rightsDecisionId: string;
  readonly rightsDecisionHash: string;
}

export interface DocumentaryCameraKeyframeV1 {
  readonly zoom: number;
  readonly focusX: number;
  readonly focusY: number;
}

export interface DocumentaryShotMotionV1 {
  readonly schemaVersion: "documentary-shot-motion.v1";
  readonly start: DocumentaryCameraKeyframeV1;
  readonly end: DocumentaryCameraKeyframeV1;
}

export interface RenderPlanStoryboardShotV1 {
  readonly usageSlot: string;
  readonly durationMs: number;
  readonly cropNormalizedXYWH: readonly [number, number, number, number];
  readonly motion?: DocumentaryShotMotionV1;
  readonly videoInterval?: ArchiveVideoIntervalV1;
  readonly scaleLabel: string | null;
  readonly attribution: string;
}

export interface RenderPlanStoryboardSceneV1 {
  readonly layout: "SUCCESSIVE_SHOTS" | "PANELS_SIMULTANEOUS";
  readonly shots: readonly RenderPlanStoryboardShotV1[];
  readonly manufactureDisclaimer: string | null;
  readonly graphic?: DocumentaryGraphicV1;
  readonly photoTransition?: "FADE_THROUGH_BLACK";
}

export interface RenderPlanSceneV1 {
  readonly sceneId: string;
  readonly position: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly narrativeUnitIds: readonly string[];
  readonly layoutId: string | null;
  readonly assets: readonly RenderPlanAssetRefV1[];
  readonly storyboard?: RenderPlanStoryboardSceneV1;
}

export interface RenderPlanV1 {
  readonly schemaVersion: "render-plan.v1";
  readonly renderPlanId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly productionRunId: string;
  readonly versionNumber: number;
  readonly status: RenderPlanStatus;
  readonly scriptVersionId: string;
  readonly scriptContentHash: string;
  readonly audioMaster: RenderPlanAudioMasterRefV1;
  readonly narrativeTiming: RenderPlanNarrativeTimingRefV1;
  readonly templateVersion: RenderPlanTemplateVersionRefV1;
  readonly varietyPolicy: RenderPlanVarietyPolicyRefV1;
  readonly scenes: readonly RenderPlanSceneV1[];
  readonly contentHash: string;
  readonly createdAt: string;
  readonly validatedAt: string | null;
  readonly frozenAt: string | null;
  readonly supersededAt: string | null;
}

export type CreateRenderPlanV1Input = Omit<RenderPlanV1, "schemaVersion" | "contentHash">;

type CanonicalValue = null | boolean | number | string | readonly CanonicalValue[] | { readonly [key: string]: CanonicalValue };
type JsonRecord = Record<string, unknown>;

const MAX_SCENES = 1_000;
const MAX_ASSETS_PER_SCENE = 32;
const MAX_NARRATIVE_UNITS = 10_000;

function invalid(message: string): never {
  throw new DomainError("RENDER_PLAN_INVALID", message);
}

function object(value: unknown, field: string): JsonRecord {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  ) {
    return invalid(`${field} must be a plain object.`);
  }
  return value as JsonRecord;
}

function exactKeys(value: JsonRecord, expected: readonly string[], field: string): void {
  const actual = Reflect.ownKeys(value);
  if (actual.some((key) => typeof key !== "string")) {
    return invalid(`${field} must not contain symbol properties.`);
  }
  const keys = (actual as string[]).sort();
  const wanted = [...expected].sort();
  if (keys.length !== wanted.length || keys.some((key, index) => key !== wanted[index])) {
    return invalid(`${field} properties are invalid.`);
  }
}

function text(value: unknown, field: string, maximum = 256): string {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim() || value.length > maximum) {
    return invalid(`${field} must be canonical bounded text.`);
  }
  return value;
}

function sha256(value: unknown, field: string): string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value)
    ? value
    : invalid(`${field} must be a lowercase SHA-256.`);
}

function positive(value: unknown, field: string): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1
    ? value
    : invalid(`${field} must be a positive safe integer.`);
}

function nonNegative(value: unknown, field: string): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : invalid(`${field} must be a non-negative safe integer.`);
}

function instant(value: unknown, field: string): string {
  if (typeof value !== "string") {
    return invalid(`${field} must be canonical UTC.`);
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value
    ? invalid(`${field} must be canonical UTC.`)
    : value;
}

function nullableInstant(value: unknown, field: string): string | null {
  return value === null ? null : instant(value, field);
}

function canonical(value: CanonicalValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : invalid("RenderPlan canonical values must be finite.");
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}

function hash(value: CanonicalValue): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) {
      freeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

function normalizedAudioMaster(value: unknown): RenderPlanAudioMasterRefV1 {
  const input = object(value, "RenderPlan audioMaster");
  exactKeys(input, ["generationId", "artifactId", "artifactSha256", "durationMs"], "RenderPlan audioMaster");
  return freeze({
    generationId: text(input.generationId, "RenderPlan audioMaster generationId"),
    artifactId: text(input.artifactId, "RenderPlan audioMaster artifactId"),
    artifactSha256: sha256(input.artifactSha256, "RenderPlan audioMaster artifactSha256"),
    durationMs: positive(input.durationMs, "RenderPlan audioMaster durationMs"),
  });
}

function normalizedTiming(value: unknown, audioMaster: RenderPlanAudioMasterRefV1, scriptVersionId: string): RenderPlanNarrativeTimingRefV1 {
  const input = object(value, "RenderPlan narrativeTiming");
  exactKeys(input, ["timingId", "timingHash", "scriptVersionId", "generationId", "artifactId", "durationMs", "units"], "RenderPlan narrativeTiming");
  if (!Array.isArray(input.units) || input.units.length === 0 || input.units.length > MAX_NARRATIVE_UNITS) {
    return invalid("RenderPlan narrativeTiming units must be a bounded non-empty array.");
  }
  const units: RenderPlanNarrativeUnitRefV1[] = [];
  for (const [index, value] of input.units.entries()) {
    const unit = object(value, `RenderPlan narrativeTiming units[${index}]`);
    exactKeys(unit, ["scriptUnitId", "position", "startMs", "endMs"], `RenderPlan narrativeTiming units[${index}]`);
    const position = positive(unit.position, `RenderPlan narrativeTiming units[${index}] position`);
    const startMs = nonNegative(unit.startMs, `RenderPlan narrativeTiming units[${index}] startMs`);
    const endMs = positive(unit.endMs, `RenderPlan narrativeTiming units[${index}] endMs`);
    if (
      position !== index + 1 ||
      endMs <= startMs ||
      startMs !== (index === 0 ? 0 : units[index - 1]?.endMs)
    ) {
      return invalid(
        "RenderPlan narrativeTiming units must be ordered and contiguous.",
      );
    }
    units.push(freeze({
      scriptUnitId: text(
        unit.scriptUnitId,
        `RenderPlan narrativeTiming units[${index}] scriptUnitId`,
      ),
      position,
      startMs,
      endMs,
    }));
  }
  const durationMs = positive(input.durationMs, "RenderPlan narrativeTiming durationMs");
  if (
    input.scriptVersionId !== scriptVersionId ||
    input.generationId !== audioMaster.generationId ||
    input.artifactId !== audioMaster.artifactId ||
    durationMs !== audioMaster.durationMs ||
    units.at(-1)?.endMs !== durationMs ||
    new Set(units.map((unit) => unit.scriptUnitId)).size !== units.length
  ) {
    return invalid("RenderPlan narrativeTiming does not match its ScriptVersion and Audio Master.");
  }
  return freeze({
    timingId: text(input.timingId, "RenderPlan narrativeTiming timingId"),
    timingHash: sha256(input.timingHash, "RenderPlan narrativeTiming timingHash"),
    scriptVersionId,
    generationId: audioMaster.generationId,
    artifactId: audioMaster.artifactId,
    durationMs,
    units,
  });
}

function normalizedTemplate(value: unknown): RenderPlanTemplateVersionRefV1 {
  const input = object(value, "RenderPlan templateVersion");
  exactKeys(input, ["templateVersionId", "templateVersion", "contentHash"], "RenderPlan templateVersion");
  return freeze({
    templateVersionId: text(input.templateVersionId, "RenderPlan templateVersion templateVersionId"),
    templateVersion: text(input.templateVersion, "RenderPlan templateVersion templateVersion", 64),
    contentHash: sha256(input.contentHash, "RenderPlan templateVersion contentHash"),
  });
}

function normalizedVarietyPolicy(value: unknown): RenderPlanVarietyPolicyRefV1 {
  const input = object(value, "RenderPlan varietyPolicy");
  exactKeys(input, ["policyVersion", "policyHash", "thresholds"], "RenderPlan varietyPolicy");
  const thresholds = object(input.thresholds, "RenderPlan varietyPolicy thresholds");
  exactKeys(thresholds, [
    "exactVisualNearbySceneDistance",
    "visualFamilyNearbySceneDistance",
    "exactVisualPlanMaximumUses",
    "visualFamilyPlanMaximumUses",
    "historicalPlanLimit",
    "visualFamilyHistoryMinimumPlans",
  ], "RenderPlan varietyPolicy thresholds");
  const normalized = {
    exactVisualNearbySceneDistance: positive(thresholds.exactVisualNearbySceneDistance, "RenderPlan varietyPolicy exactVisualNearbySceneDistance"),
    visualFamilyNearbySceneDistance: positive(thresholds.visualFamilyNearbySceneDistance, "RenderPlan varietyPolicy visualFamilyNearbySceneDistance"),
    exactVisualPlanMaximumUses: positive(thresholds.exactVisualPlanMaximumUses, "RenderPlan varietyPolicy exactVisualPlanMaximumUses"),
    visualFamilyPlanMaximumUses: positive(thresholds.visualFamilyPlanMaximumUses, "RenderPlan varietyPolicy visualFamilyPlanMaximumUses"),
    historicalPlanLimit: positive(thresholds.historicalPlanLimit, "RenderPlan varietyPolicy historicalPlanLimit"),
    visualFamilyHistoryMinimumPlans: positive(thresholds.visualFamilyHistoryMinimumPlans, "RenderPlan varietyPolicy visualFamilyHistoryMinimumPlans"),
  };
  if (
    normalized.visualFamilyNearbySceneDistance > normalized.exactVisualNearbySceneDistance ||
    normalized.exactVisualPlanMaximumUses > normalized.visualFamilyPlanMaximumUses ||
    normalized.historicalPlanLimit > 10 ||
    normalized.visualFamilyHistoryMinimumPlans > normalized.historicalPlanLimit
  ) return invalid("RenderPlan varietyPolicy thresholds are incoherent.");
  return freeze({
    policyVersion: text(input.policyVersion, "RenderPlan varietyPolicy policyVersion", 64),
    policyHash: sha256(input.policyHash, "RenderPlan varietyPolicy policyHash"),
    thresholds: freeze(normalized),
  });
}

function normalizedAssets(value: unknown, field: string): readonly RenderPlanAssetRefV1[] {
  if (!Array.isArray(value) || value.length > MAX_ASSETS_PER_SCENE) {
    return invalid(`${field} must be a bounded array.`);
  }
  const assets = value.map((candidate, index) => {
    const asset = object(candidate, `${field}[${index}]`);
    exactKeys(asset, ["usageSlot", "assetVersionId", "assetSha256", "rightsDecisionId", "rightsDecisionHash"], `${field}[${index}]`);
    return freeze({
      usageSlot: text(asset.usageSlot, `${field}[${index}] usageSlot`),
      assetVersionId: text(asset.assetVersionId, `${field}[${index}] assetVersionId`),
      assetSha256: sha256(asset.assetSha256, `${field}[${index}] assetSha256`),
      rightsDecisionId: text(asset.rightsDecisionId, `${field}[${index}] rightsDecisionId`),
      rightsDecisionHash: sha256(asset.rightsDecisionHash, `${field}[${index}] rightsDecisionHash`),
    });
  });
  if (new Set(assets.map((asset) => asset.usageSlot)).size !== assets.length) {
    return invalid(`${field} usageSlot values must be unique.`);
  }
  return freeze(assets);
}

function normalizeCameraKeyframe(value: unknown): DocumentaryCameraKeyframeV1 {
  const frame = object(value, "Documentary camera motion keyframe");
  exactKeys(frame, ["zoom", "focusX", "focusY"], "Documentary camera motion keyframe");
  const { zoom, focusX, focusY } = frame;
  if (typeof zoom !== "number" || !Number.isFinite(zoom) || zoom < 1 || zoom > 1.6 ||
      typeof focusX !== "number" || !Number.isFinite(focusX) || focusX < 0 || focusX > 1 ||
      typeof focusY !== "number" || !Number.isFinite(focusY) || focusY < 0 || focusY > 1) {
    return invalid("Documentary camera motion keyframes must remain inside the bounded frame.");
  }
  return freeze({ zoom, focusX, focusY });
}

export function normalizeDocumentaryShotMotionV1(value: unknown): DocumentaryShotMotionV1 {
  const motion = object(value, "Documentary shot motion");
  exactKeys(motion, ["schemaVersion", "start", "end"], "Documentary shot motion");
  if (motion.schemaVersion !== "documentary-shot-motion.v1") {
    return invalid("Documentary shot motion schema is unsupported.");
  }
  const start = normalizeCameraKeyframe(motion.start);
  const end = normalizeCameraKeyframe(motion.end);
  if ((start.zoom === 1 && end.zoom === 1) ||
      (start.zoom === end.zoom && start.focusX === end.focusX && start.focusY === end.focusY)) {
    return invalid("Documentary shot motion must change the visible frame.");
  }
  return freeze({ schemaVersion: motion.schemaVersion, start, end });
}

export function normalizeRenderPlanStoryboardSceneV1(value: unknown): RenderPlanStoryboardSceneV1 {
  const raw = object(value, "Storyboard scene");
  const hasGraphic = Object.hasOwn(raw, "graphic");
  const hasPhotoTransition = Object.hasOwn(raw, "photoTransition");
  exactKeys(raw, ["layout", "shots", "manufactureDisclaimer", ...(hasGraphic ? ["graphic"] : []),
    ...(hasPhotoTransition ? ["photoTransition"] : [])], "Storyboard scene");
  const { layout } = raw;
  if (layout !== "SUCCESSIVE_SHOTS" && layout !== "PANELS_SIMULTANEOUS") {
    return invalid("Storyboard scene layout is unsupported.");
  }
  if (!Array.isArray(raw.shots) || raw.shots.length < (layout === "PANELS_SIMULTANEOUS" ? 2 : 1) ||
      raw.shots.length > (layout === "PANELS_SIMULTANEOUS" ? 3 : 12) || Object.keys(raw.shots).length !== raw.shots.length) {
    return invalid("Storyboard shots must be a bounded list that matches the layout.");
  }
  if (hasPhotoTransition && (raw.photoTransition !== "FADE_THROUGH_BLACK" || layout !== "SUCCESSIVE_SHOTS" || raw.shots.length < 2)) {
    return invalid("Storyboard photo transition requires at least two successive photographs.");
  }
  const shots = raw.shots.map((value: unknown, index: number): RenderPlanStoryboardShotV1 => {
    const shot = object(value, "Storyboard shot");
    const hasMotion = Object.hasOwn(shot, "motion");
    const hasArchive = Object.hasOwn(shot, "videoInterval");
    exactKeys(shot, ["usageSlot", "durationMs", "cropNormalizedXYWH", "scaleLabel", "attribution",
      ...(hasMotion ? ["motion"] : []), ...(hasArchive ? ["videoInterval"] : [])], "Storyboard shot");
    const usageSlot = index === 0 ? "primary" : `shot-${index + 1}`;
    if (shot.usageSlot !== usageSlot) return invalid("Storyboard shot slots must be in canonical order.");
    const crop = shot.cropNormalizedXYWH;
    if (!Array.isArray(crop) || crop.length !== 4 || !crop.every((coordinate) =>
      typeof coordinate === "number" && Number.isFinite(coordinate) && coordinate >= 0 && coordinate <= 1)) {
      return invalid("Storyboard crop coordinates must be normalized.");
    }
    const [x, y, width, height] = crop as [number, number, number, number];
    if (width <= 0 || height <= 0 || x + width > 1 + Number.EPSILON || y + height > 1 + Number.EPSILON) {
      return invalid("Storyboard crop must fit the exact source image.");
    }
    const durationMs = positive(shot.durationMs, "Storyboard shot durationMs");
    const videoInterval = hasArchive ? normalizeArchiveVideoIntervalV1(shot.videoInterval) : undefined;
    if (videoInterval !== undefined) {
      if (layout !== "SUCCESSIVE_SHOTS" || hasMotion || hasPhotoTransition) return invalid("Archive video requires a successive shot without a photo transition or camera motion.");
      if (videoInterval.endMs - videoInterval.startMs !== durationMs) return invalid("Archive video interval must match the shot duration.");
    }
    return freeze({
      usageSlot,
      durationMs,
      ...(videoInterval === undefined ? {} : { videoInterval }),
      cropNormalizedXYWH: freeze([x, y, width, height] as const),
      ...(hasMotion ? { motion: normalizeDocumentaryShotMotionV1(shot.motion) } : {}),
      scaleLabel: shot.scaleLabel === null ? null : text(shot.scaleLabel, "Storyboard shot scaleLabel", 120),
      attribution: text(shot.attribution, "Storyboard shot attribution", 512),
    });
  });
  if (layout === "PANELS_SIMULTANEOUS" && shots.some((shot) => shot.durationMs !== shots[0]?.durationMs)) {
    return invalid("Simultaneous storyboard panels must share one duration.");
  }
  return freeze({
    layout,
    shots: freeze(shots),
    ...(hasGraphic ? { graphic: normalizeDocumentaryGraphicV1(raw.graphic) } : {}),
    ...(hasPhotoTransition ? { photoTransition: "FADE_THROUGH_BLACK" as const } : {}),
    manufactureDisclaimer: raw.manufactureDisclaimer === null
      ? null
      : text(raw.manufactureDisclaimer, "Storyboard scene manufactureDisclaimer", 512),
  });
}

function normalizedScenes(value: unknown, timing: RenderPlanNarrativeTimingRefV1): readonly RenderPlanSceneV1[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SCENES) {
    return invalid("RenderPlan scenes must be a bounded non-empty array.");
  }
  const timingUnits = new Map(timing.units.map((unit) => [unit.scriptUnitId, unit]));
  const seenNarrativeUnits = new Set<string>();
  const scenes: RenderPlanSceneV1[] = [];
  for (const [index, candidate] of value.entries()) {
    const scene = object(candidate, `RenderPlan scenes[${index}]`);
    const hasStoryboard = Object.hasOwn(scene, "storyboard");
    exactKeys(scene, ["sceneId", "position", "startMs", "endMs", "durationMs", "narrativeUnitIds", "layoutId", "assets",
      ...(hasStoryboard ? ["storyboard"] : [])], `RenderPlan scenes[${index}]`);
    if (!Array.isArray(scene.narrativeUnitIds) || scene.narrativeUnitIds.length === 0) {
      return invalid(`RenderPlan scenes[${index}] narrativeUnitIds must be a non-empty array.`);
    }
    const narrativeUnitIds = scene.narrativeUnitIds.map((value, unitIndex) => text(value, `RenderPlan scenes[${index}] narrativeUnitIds[${unitIndex}]`));
    const position = positive(scene.position, `RenderPlan scenes[${index}] position`);
    const startMs = nonNegative(scene.startMs, `RenderPlan scenes[${index}] startMs`);
    const endMs = positive(scene.endMs, `RenderPlan scenes[${index}] endMs`);
    const durationMs = positive(scene.durationMs, `RenderPlan scenes[${index}] durationMs`);
    if (position !== index + 1 || endMs <= startMs || durationMs !== endMs - startMs || (index === 0 ? startMs !== 0 : startMs !== scenes[index - 1]?.endMs)) {
      return invalid("RenderPlan scenes must be ordered, contiguous, and internally consistent.");
    }
    for (const narrativeUnitId of narrativeUnitIds) {
      if (!timingUnits.has(narrativeUnitId) || seenNarrativeUnits.has(narrativeUnitId)) {
        return invalid("RenderPlan scenes must reference every Narrative Timing unit exactly once.");
      }
      seenNarrativeUnits.add(narrativeUnitId);
    }
    const first = timingUnits.get(narrativeUnitIds[0]!);
    const last = timingUnits.get(narrativeUnitIds.at(-1)!);
    if (first?.startMs !== startMs || last?.endMs !== endMs) {
      return invalid("RenderPlan scene bounds must match its Narrative Timing units.");
    }
    const layoutId = scene.layoutId === null ? null : text(scene.layoutId, `RenderPlan scenes[${index}] layoutId`);
    const assets = normalizedAssets(scene.assets, `RenderPlan scenes[${index}] assets`);
    const storyboard = hasStoryboard ? normalizeRenderPlanStoryboardSceneV1(scene.storyboard) : null;
    if (storyboard !== null && (narrativeUnitIds.length !== 1 || assets.length !== storyboard.shots.length ||
        assets.some((asset, assetIndex) => asset.usageSlot !== storyboard.shots[assetIndex]?.usageSlot))) {
      return invalid("Every storyboard shot must bind one exact asset and one narrative unit.");
    }
    scenes.push(freeze({
      sceneId: text(scene.sceneId, `RenderPlan scenes[${index}] sceneId`),
      position,
      startMs,
      endMs,
      durationMs,
      narrativeUnitIds: freeze([...narrativeUnitIds]),
      layoutId,
      assets,
      ...(storyboard === null ? {} : { storyboard }),
    }));
  }
  if (new Set(scenes.map((scene) => scene.sceneId)).size !== scenes.length || seenNarrativeUnits.size !== timing.units.length || scenes.at(-1)?.endMs !== timing.durationMs) {
    return invalid("RenderPlan scenes must uniquely and completely cover Narrative Timing.");
  }
  return freeze(scenes);
}

function content(input: Readonly<{
  schemaVersion: "render-plan.v1";
  renderPlanId: string;
  workspaceId: string;
  channelProfileId: string;
  productionRunId: string;
  versionNumber: number;
  status: RenderPlanStatus;
  scriptVersionId: string;
  scriptContentHash: string;
  audioMaster: RenderPlanAudioMasterRefV1;
  narrativeTiming: RenderPlanNarrativeTimingRefV1;
  templateVersion: RenderPlanTemplateVersionRefV1;
  varietyPolicy: RenderPlanVarietyPolicyRefV1;
  scenes: readonly RenderPlanSceneV1[];
  validatedAt: string | null;
  frozenAt: string | null;
  supersededAt: string | null;
}>): { readonly [key: string]: CanonicalValue } {
  return {
    schemaVersion: input.schemaVersion,
    renderPlanId: input.renderPlanId,
    workspaceId: input.workspaceId,
    channelProfileId: input.channelProfileId,
    productionRunId: input.productionRunId,
    versionNumber: input.versionNumber,
    status: input.status,
    scriptVersionId: input.scriptVersionId,
    scriptContentHash: input.scriptContentHash,
    audioMaster: {
      generationId: input.audioMaster.generationId,
      artifactId: input.audioMaster.artifactId,
      artifactSha256: input.audioMaster.artifactSha256,
      durationMs: input.audioMaster.durationMs,
    },
    narrativeTiming: {
      timingId: input.narrativeTiming.timingId,
      timingHash: input.narrativeTiming.timingHash,
      scriptVersionId: input.narrativeTiming.scriptVersionId,
      generationId: input.narrativeTiming.generationId,
      artifactId: input.narrativeTiming.artifactId,
      durationMs: input.narrativeTiming.durationMs,
      units: input.narrativeTiming.units.map((unit) => ({
        scriptUnitId: unit.scriptUnitId,
        position: unit.position,
        startMs: unit.startMs,
        endMs: unit.endMs,
      })),
    },
    templateVersion: {
      templateVersionId: input.templateVersion.templateVersionId,
      templateVersion: input.templateVersion.templateVersion,
      contentHash: input.templateVersion.contentHash,
    },
    varietyPolicy: {
      policyVersion: input.varietyPolicy.policyVersion,
      policyHash: input.varietyPolicy.policyHash,
      thresholds: {
        exactVisualNearbySceneDistance: input.varietyPolicy.thresholds.exactVisualNearbySceneDistance,
        visualFamilyNearbySceneDistance: input.varietyPolicy.thresholds.visualFamilyNearbySceneDistance,
        exactVisualPlanMaximumUses: input.varietyPolicy.thresholds.exactVisualPlanMaximumUses,
        visualFamilyPlanMaximumUses: input.varietyPolicy.thresholds.visualFamilyPlanMaximumUses,
        historicalPlanLimit: input.varietyPolicy.thresholds.historicalPlanLimit,
        visualFamilyHistoryMinimumPlans: input.varietyPolicy.thresholds.visualFamilyHistoryMinimumPlans,
      },
    },
    scenes: input.scenes.map((scene) => ({
      sceneId: scene.sceneId,
      position: scene.position,
      startMs: scene.startMs,
      endMs: scene.endMs,
      durationMs: scene.durationMs,
      narrativeUnitIds: [...scene.narrativeUnitIds],
      layoutId: scene.layoutId,
      assets: scene.assets.map((asset) => ({
        usageSlot: asset.usageSlot,
        assetVersionId: asset.assetVersionId,
        assetSha256: asset.assetSha256,
        rightsDecisionId: asset.rightsDecisionId,
        rightsDecisionHash: asset.rightsDecisionHash,
      })),
      ...(scene.storyboard === undefined ? {} : {
        storyboard: {
          layout: scene.storyboard.layout,
          manufactureDisclaimer: scene.storyboard.manufactureDisclaimer,
          ...(scene.storyboard.photoTransition === undefined ? {} : { photoTransition: scene.storyboard.photoTransition }),
          ...(scene.storyboard.graphic === undefined ? {} : { graphic: {
            schemaVersion: scene.storyboard.graphic.schemaVersion,
            family: scene.storyboard.graphic.family,
            title: scene.storyboard.graphic.title,
            items: scene.storyboard.graphic.items.map((item) => ({
              label: item.label,
              detail: item.detail,
              ...(item.position === undefined ? {} : { position: [...item.position] }),
            })),
            ...(scene.storyboard.graphic.accent === undefined ? {} : { accent: scene.storyboard.graphic.accent }),
          } }),
          shots: scene.storyboard.shots.map((shot) => ({
            usageSlot: shot.usageSlot,
            durationMs: shot.durationMs,
            cropNormalizedXYWH: [...shot.cropNormalizedXYWH],
            ...(shot.videoInterval === undefined ? {} : { videoInterval: { ...shot.videoInterval } }),
            ...(shot.motion === undefined ? {} : { motion: {
              schemaVersion: shot.motion.schemaVersion,
              start: { ...shot.motion.start },
              end: { ...shot.motion.end },
            } }),
            scaleLabel: shot.scaleLabel,
            attribution: shot.attribution,
          })),
        },
      }),
    })),
    validatedAt: input.validatedAt,
    frozenAt: input.frozenAt,
    supersededAt: input.supersededAt,
  };
}

export function createRenderPlanV1(input: CreateRenderPlanV1Input): RenderPlanV1 {
  const raw = object(input, "RenderPlan");
  exactKeys(raw, ["renderPlanId", "workspaceId", "channelProfileId", "productionRunId", "versionNumber", "status", "scriptVersionId", "scriptContentHash", "audioMaster", "narrativeTiming", "templateVersion", "varietyPolicy", "scenes", "createdAt", "validatedAt", "frozenAt", "supersededAt"], "RenderPlan");
  if (!renderPlanStatuses.includes(raw.status as RenderPlanStatus)) {
    return invalid("RenderPlan status is invalid.");
  }
  const status = raw.status as RenderPlanStatus;
  const scriptVersionId = text(raw.scriptVersionId, "RenderPlan scriptVersionId");
  const audioMaster = normalizedAudioMaster(raw.audioMaster);
  const narrativeTiming = normalizedTiming(raw.narrativeTiming, audioMaster, scriptVersionId);
  const createdAt = instant(raw.createdAt, "RenderPlan createdAt");
  const validatedAt = nullableInstant(
    raw.validatedAt,
    "RenderPlan validatedAt",
  );
  const frozenAt = nullableInstant(raw.frozenAt, "RenderPlan frozenAt");
  const supersededAt = nullableInstant(
    raw.supersededAt,
    "RenderPlan supersededAt",
  );
  const timestamps = [validatedAt, frozenAt, supersededAt];
  if (
    timestamps.some((timestamp) => timestamp !== null && timestamp < createdAt) ||
    (validatedAt !== null && frozenAt !== null && frozenAt < validatedAt) ||
    (frozenAt !== null && supersededAt !== null && supersededAt < frozenAt) ||
    (frozenAt === null && validatedAt !== null && supersededAt !== null && supersededAt < validatedAt)
  ) {
    return invalid("RenderPlan lifecycle timestamps are not chronological.");
  }
  if (
    (status === "DRAFT" && timestamps.some((timestamp) => timestamp !== null)) ||
    (status === "VALIDATED" && (validatedAt === null || frozenAt !== null || supersededAt !== null)) ||
    (status === "FROZEN" && (validatedAt === null || frozenAt === null || supersededAt !== null)) ||
    (status === "SUPERSEDED" && (validatedAt === null || supersededAt === null))
  ) {
    return invalid("RenderPlan status evidence is inconsistent.");
  }
  const normalized = {
    schemaVersion: "render-plan.v1" as const,
    renderPlanId: text(raw.renderPlanId, "RenderPlan renderPlanId"),
    workspaceId: text(raw.workspaceId, "RenderPlan workspaceId"),
    channelProfileId: text(raw.channelProfileId, "RenderPlan channelProfileId"),
    productionRunId: text(raw.productionRunId, "RenderPlan productionRunId"),
    versionNumber: positive(raw.versionNumber, "RenderPlan versionNumber"),
    scriptVersionId,
    scriptContentHash: sha256(raw.scriptContentHash, "RenderPlan scriptContentHash"),
    audioMaster,
    narrativeTiming,
    templateVersion: normalizedTemplate(raw.templateVersion),
    varietyPolicy: normalizedVarietyPolicy(raw.varietyPolicy),
    scenes: normalizedScenes(raw.scenes, narrativeTiming),
  };
  return freeze({
    ...normalized,
    status,
    contentHash: hash(content({ ...normalized, status, validatedAt, frozenAt, supersededAt })),
    createdAt,
    validatedAt,
    frozenAt,
    supersededAt,
  });
}
