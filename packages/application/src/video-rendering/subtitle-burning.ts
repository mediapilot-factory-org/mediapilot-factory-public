import { createHash } from "node:crypto";

import {
  createSubtitleTrackV1,
  officialSubtitleRenderPolicyV1,
  rehydrateRenderPlanFreezeV1,
  rehydrateRenderPlanValidationReportV1,
  renderSubtitleTrackAssV1,
  type NarrativeTiming,
  type RenderPlanFreezeV1,
  type RenderPlanValidationReportV1,
  type ScriptVersion,
  type SubtitleTrackV1,
  type TemplateVersionV1,
} from "@mediapilot/domain";

import { createObjectStoragePutIfAbsentRequest, normalizeObjectStorageKey, objectStorageObjectMatches, type ObjectStorage, type ObjectStorageObject } from "../object-storage/object-storage.js";
import { rehydrateVideoFfmpegRuntimeProofV1, renderPlanFreezeMatchesPassReportV1, type VideoFfmpegRuntimeProofV1 } from "./segment-rendering.js";
import {
  rehydrateVideoMasterManifestV1,
  type VideoMasterFileV1,
  type VideoMasterManifestV1,
} from "./video-concatenation.js";

export const subtitleBurnErrorCodes = Object.freeze(["SUBTITLE_BURN_EVIDENCE_INVALID", "SUBTITLE_BURN_PROCESS_UNAVAILABLE", "SUBTITLE_BURN_PROCESS_TIMEOUT", "SUBTITLE_BURN_PROCESS_CANCELLED", "SUBTITLE_BURN_PROCESS_FAILED", "SUBTITLE_BURN_OUTPUT_INVALID", "SUBTITLE_BURN_OBJECT_DIVERGENT", "SUBTITLE_BURN_RECONCILIATION_REQUIRED"] as const);
export type SubtitleBurnErrorCode = typeof subtitleBurnErrorCodes[number];
export type SubtitleBurnErrorClassification = "PERMANENT" | "TRANSIENT" | "RECONCILIATION_REQUIRED";

export class SubtitleBurnError extends Error {
  public constructor(public readonly code: SubtitleBurnErrorCode, public readonly classification: SubtitleBurnErrorClassification, message: string, public readonly cause?: unknown) {
    super(message);
    this.name = "SubtitleBurnError";
  }
}

export interface SubtitleBurnIdentityV1 {
  readonly schemaVersion: "subtitle-burn-identity.v1";
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly storyId: string;
  readonly renderPlanId: string;
  readonly renderPlanFreezeIdentity: string;
  readonly renderPlanFreezeHash: string;
  readonly validationReportHash: string;
  readonly videoMasterIdentity: string;
  readonly videoMasterManifestHash: string;
  readonly videoMasterSha256: string;
  readonly videoMasterBytes: number;
  readonly videoMasterDurationMs: number;
  readonly subtitleTrackHash: string;
  readonly policyContentHash: string;
  readonly runtimeReportHash: string;
  readonly identity: string;
}

export interface SubtitleBurnMediaProbeV1 {
  readonly codecName: "h264";
  readonly profile: "High";
  readonly pixelFormat: "yuv420p";
  readonly width: 1920;
  readonly height: 1080;
  readonly frameRate: "30/1";
  readonly timeBase: "1/90000";
  readonly durationMs: number;
  readonly audioStreamCount: 0;
}

export interface SubtitleBurnFontProofV1 {
  readonly family: "DejaVu Sans";
  readonly style: "Book";
  readonly filePath: "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";
  readonly fileSha256: "ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280";
  readonly fallbackUsed: false;
}

export type SubtitleBurnVideoMasterFileV1 = Pick<
  VideoMasterFileV1,
  "filePath" | "sizeBytes" | "sha256"
>;

export interface SubtitleBurner {
  burn(input: Readonly<{ readonly identity: SubtitleBurnIdentityV1; readonly track: SubtitleTrackV1; readonly videoMasterFile: SubtitleBurnVideoMasterFileV1; readonly signal?: AbortSignal }>): Promise<Readonly<{ readonly bytes: Uint8Array; readonly ass: string; readonly media: SubtitleBurnMediaProbeV1; readonly font: SubtitleBurnFontProofV1 }>>;
}
export interface SubtitleBurnStorage extends ObjectStorage { get(objectKey: string): Promise<Readonly<{ readonly object: ObjectStorageObject; readonly bytes: Uint8Array }>>; }
export interface SubtitleBurnVideoMasterV1 {
  readonly manifest: VideoMasterManifestV1;
  readonly file: SubtitleBurnVideoMasterFileV1;
}
export interface BurnSubtitlesInput {
  readonly freeze: RenderPlanFreezeV1;
  readonly validationReport: RenderPlanValidationReportV1;
  readonly scriptVersion: ScriptVersion;
  readonly narrativeTiming: NarrativeTiming;
  readonly templateVersion: TemplateVersionV1;
  readonly videoMaster: SubtitleBurnVideoMasterV1;
  readonly runtime: VideoFfmpegRuntimeProofV1;
  readonly signal?: AbortSignal;
}

export interface SubtitleBurnManifestV1 {
  readonly schemaVersion: "subtitle-burn-manifest.v1";
  readonly identity: SubtitleBurnIdentityV1;
  readonly subtitleTrack: Readonly<{ readonly contentHash: string; readonly workspaceId: string; readonly channelProfileId: string; readonly storyId: string; readonly scriptVersionId: string; readonly scriptVersionHash: string; readonly narrativeTimingId: string; readonly narrativeTimingHash: string; readonly templateVersionId: string; readonly templateVersion: string; readonly templateVersionHash: string; readonly policyContentHash: string }>;
  readonly font: SubtitleBurnFontProofV1;
  readonly media: SubtitleBurnMediaProbeV1;
  readonly outputSha256: string;
  readonly outputBytes: number;
  readonly assSha256: string;
  readonly assBytes: number;
  readonly contentHash: string;
}

export interface BurnedSubtitlesV1 { readonly identity: SubtitleBurnIdentityV1; readonly manifest: SubtitleBurnManifestV1; readonly bytes: Uint8Array; readonly ass: string; readonly mediaObjectKey: string; readonly manifestObjectKey: string; readonly outcome: "CREATED" | "REUSED"; }
type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
const canonical = (value: Json): string => value === null || typeof value !== "object" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
const sha = (value: Uint8Array | Json | string): string => { const digest = createHash("sha256"); return value instanceof Uint8Array ? digest.update(value).digest("hex") : digest.update(typeof value === "string" ? value : canonical(value), "utf8").digest("hex"); };
const fail = (code: SubtitleBurnErrorCode, classification: SubtitleBurnErrorClassification, message: string, cause?: unknown): never => { throw new SubtitleBurnError(code, classification, message, cause); };
const digest = (value: unknown, field: string): string => typeof value === "string" && /^[0-9a-f]{64}$/u.test(value) ? value : fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", `${field} must be a lowercase SHA-256.`);
const boundedText = (value: unknown, field: string): string => typeof value === "string" && value.trim() !== "" && value === value.trim() && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value) ? value : fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", `${field} must be canonical bounded text.`);
const deepFreeze = <T>(value: T): T => { if (value !== null && typeof value === "object") { for (const child of Object.values(value)) deepFreeze(child); Object.freeze(value); } return value; };

export function createSubtitleBurnIdentityV1(input: Omit<SubtitleBurnIdentityV1, "schemaVersion" | "identity">): SubtitleBurnIdentityV1 {
  if (!(input.videoMasterBytes > 0 && Number.isSafeInteger(input.videoMasterBytes)) || !(input.videoMasterDurationMs > 0 && Number.isSafeInteger(input.videoMasterDurationMs))) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Video Master byte size and duration must be positive.");
  const payload = { schemaVersion: "subtitle-burn-identity.v1" as const, workspaceId: boundedText(input.workspaceId, "workspaceId"), channelProfileId: boundedText(input.channelProfileId, "channelProfileId"), storyId: boundedText(input.storyId, "storyId"), renderPlanId: boundedText(input.renderPlanId, "renderPlanId"), renderPlanFreezeIdentity: boundedText(input.renderPlanFreezeIdentity, "renderPlanFreezeIdentity"), renderPlanFreezeHash: digest(input.renderPlanFreezeHash, "renderPlanFreezeHash"), validationReportHash: digest(input.validationReportHash, "validationReportHash"), videoMasterIdentity: boundedText(input.videoMasterIdentity, "videoMasterIdentity"), videoMasterManifestHash: digest(input.videoMasterManifestHash, "videoMasterManifestHash"), videoMasterSha256: digest(input.videoMasterSha256, "videoMasterSha256"), videoMasterBytes: input.videoMasterBytes, videoMasterDurationMs: input.videoMasterDurationMs, subtitleTrackHash: digest(input.subtitleTrackHash, "subtitleTrackHash"), policyContentHash: digest(input.policyContentHash, "policyContentHash"), runtimeReportHash: digest(input.runtimeReportHash, "runtimeReportHash") };
  return Object.freeze({ ...payload, identity: `subtitle-burn.v1:${sha(payload)}` });
}

interface PreparedSubtitleBurnInput {
  readonly freeze: RenderPlanFreezeV1;
  readonly report: RenderPlanValidationReportV1;
  readonly runtime: VideoFfmpegRuntimeProofV1;
  readonly videoManifest: VideoMasterManifestV1;
  readonly videoMasterFile: SubtitleBurnVideoMasterFileV1;
  readonly track: SubtitleTrackV1;
  readonly identity: SubtitleBurnIdentityV1;
}

function groupSubtitleCueCoverage(track: SubtitleTrackV1, timing: NarrativeTiming): readonly Readonly<{ readonly scriptUnitId: string; readonly position: number; readonly startMs: number; readonly endMs: number }>[] {
  const coverage: Array<Readonly<{ readonly scriptUnitId: string; readonly position: number; readonly startMs: number; readonly endMs: number }>> = [];
  let cueIndex = 0;
  for (const unit of timing.units) {
    const firstIndex = cueIndex;
    while (cueIndex < track.cues.length && track.cues[cueIndex]!.sourceScriptUnitIds[0] === unit.scriptUnitId) cueIndex += 1;
    const group = track.cues.slice(firstIndex, cueIndex);
    if (group.length === 0 || group[0]!.startMs !== unit.startMs || group.at(-1)!.endMs !== unit.endMs || group.some((cue, index) => index > 0 && cue.startMs !== group[index - 1]!.endMs)) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Subtitle cues do not exactly and contiguously cover their authoritative NarrativeTiming unit.");
    coverage.push(Object.freeze({ scriptUnitId: unit.scriptUnitId, position: unit.position, startMs: group[0]!.startMs, endMs: group.at(-1)!.endMs }));
  }
  if (cueIndex !== track.cues.length) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Subtitle cues contain an unbound or out-of-order ScriptUnit reference.");
  return Object.freeze(coverage);
}

function prepareInput(input: BurnSubtitlesInput): PreparedSubtitleBurnInput {
  let freeze: RenderPlanFreezeV1;
  let report: RenderPlanValidationReportV1;
  let runtime: VideoFfmpegRuntimeProofV1;
  let videoManifest: VideoMasterManifestV1;
  let track: SubtitleTrackV1;
  try {
    freeze = rehydrateRenderPlanFreezeV1(input.freeze);
    report = rehydrateRenderPlanValidationReportV1(input.validationReport);
    runtime = rehydrateVideoFfmpegRuntimeProofV1(input.runtime);
    videoManifest = rehydrateVideoMasterManifestV1(input.videoMaster.manifest, {
      identity: input.videoMaster.manifest.identityContent,
      sha256: input.videoMaster.file.sha256,
      sizeBytes: input.videoMaster.file.sizeBytes,
    });
    track = createSubtitleTrackV1({ scriptVersion: input.scriptVersion, narrativeTiming: input.narrativeTiming, templateVersion: input.templateVersion });
  } catch (error) {
    return fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Subtitle input evidence is not canonical.", error);
  }
  const plan = freeze.frozenRenderPlan;
  const timing = plan.narrativeTiming;
  const template = plan.templateVersion;
  const videoIdentity = videoManifest.identityContent;
  const trackUnits = groupSubtitleCueCoverage(track, input.narrativeTiming);
  const videoScenes = videoIdentity.segments.map((segment) => ({ sceneId: segment.sceneId, position: segment.position, durationMs: segment.durationMs }));
  const frozenScenes = plan.scenes.map((scene) => ({ sceneId: scene.sceneId, position: scene.position, durationMs: scene.durationMs }));
  if (
    !renderPlanFreezeMatchesPassReportV1(freeze, report) ||
    track.workspaceId !== freeze.workspaceId || track.channelProfileId !== freeze.channelProfileId || track.storyId !== freeze.storyId ||
    track.scriptVersionId !== plan.scriptVersionId || track.scriptVersionHash !== plan.scriptContentHash ||
    track.narrativeTimingId !== timing.timingId || track.narrativeTimingHash !== timing.timingHash || input.narrativeTiming.generationId !== timing.generationId || input.narrativeTiming.artifactId !== timing.artifactId || input.narrativeTiming.audioDurationMs !== timing.durationMs || canonical(trackUnits as unknown as Json) !== canonical(timing.units as unknown as Json) ||
    track.templateVersionId !== template.templateVersionId || track.templateVersion !== template.templateVersion || track.templateVersionHash !== template.contentHash ||
    videoIdentity.workspaceId !== freeze.workspaceId || videoIdentity.channelProfileId !== freeze.channelProfileId || videoIdentity.renderPlanId !== freeze.renderPlanId || videoIdentity.freezeIdentity !== freeze.freezeIdentity || videoIdentity.freezeContentHash !== freeze.freezeContentHash || videoIdentity.validationReportContentHash !== report.contentHash || videoIdentity.runtimeReportHash !== runtime.reportHash || canonical(videoScenes as unknown as Json) !== canonical(frozenScenes as unknown as Json) ||
    videoManifest.media.audioStreamCount !== 0 || Math.abs(videoManifest.media.durationMs - timing.durationMs) > 1_000 / 30 || plan.audioMaster.durationMs !== timing.durationMs ||
    videoManifest.outputSha256 !== input.videoMaster.file.sha256 || videoManifest.outputBytes !== input.videoMaster.file.sizeBytes
  ) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Script, timing, template, freeze, report, runtime, and silent Video Master evidence do not form one authoritative graph.");
  if (
    typeof input.videoMaster.file.filePath !== "string" ||
    input.videoMaster.file.filePath.length < 1 ||
    input.videoMaster.file.filePath.length > 4_096 ||
    input.videoMaster.file.filePath !== input.videoMaster.file.filePath.trim() ||
    input.videoMaster.file.filePath.includes("\u0000") ||
    !Number.isSafeInteger(input.videoMaster.file.sizeBytes) ||
    input.videoMaster.file.sizeBytes < 32 ||
    input.videoMaster.file.sizeBytes > officialSubtitleRenderPolicyV1.bounds.maximumMasterBytes ||
    !/^[0-9a-f]{64}$/u.test(input.videoMaster.file.sha256)
  ) fail("SUBTITLE_BURN_EVIDENCE_INVALID", "PERMANENT", "Video Master file evidence is absent, unsafe, or outside bounds.");
  const identity = createSubtitleBurnIdentityV1({ workspaceId: freeze.workspaceId, channelProfileId: freeze.channelProfileId, storyId: freeze.storyId, renderPlanId: freeze.renderPlanId, renderPlanFreezeIdentity: freeze.freezeIdentity, renderPlanFreezeHash: freeze.freezeContentHash, validationReportHash: report.contentHash, videoMasterIdentity: videoManifest.masterIdentity, videoMasterManifestHash: videoManifest.contentHash, videoMasterSha256: videoManifest.outputSha256, videoMasterBytes: videoManifest.outputBytes, videoMasterDurationMs: videoManifest.media.durationMs, subtitleTrackHash: track.contentHash, policyContentHash: officialSubtitleRenderPolicyV1.contentHash, runtimeReportHash: runtime.reportHash });
  const videoMasterFile = Object.freeze({
    filePath: input.videoMaster.file.filePath,
    sizeBytes: input.videoMaster.file.sizeBytes,
    sha256: input.videoMaster.file.sha256,
  });
  return Object.freeze({ freeze, report, runtime, videoManifest, videoMasterFile, track, identity });
}

export function subtitleBurnObjectKeysV1(value: SubtitleBurnIdentityV1): Readonly<{ readonly media: string; readonly manifest: string }> {
  const namespace = sha({ workspaceId: value.workspaceId, channelProfileId: value.channelProfileId });
  const prefix = `workspaces/v1/${namespace}/subtitle-burns/v1/${value.identity.slice("subtitle-burn.v1:".length)}`;
  return Object.freeze({ media: normalizeObjectStorageKey(`${prefix}/master.mp4`), manifest: normalizeObjectStorageKey(`${prefix}/subtitle-burn-manifest.json`) });
}

export function prepareSubtitleBurnManifestV1(value: SubtitleBurnIdentityV1, track: SubtitleTrackV1, bytes: Uint8Array, ass: string, media: SubtitleBurnMediaProbeV1, font: SubtitleBurnFontProofV1): SubtitleBurnManifestV1 {
  const typography = officialSubtitleRenderPolicyV1.typography;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 32 || bytes.byteLength > officialSubtitleRenderPolicyV1.bounds.maximumOutputBytes || Buffer.from(bytes.slice(4, 8)).toString("ascii") !== "ftyp") fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", "Subtitle output is absent, unbounded, or not an MP4.");
  if (ass !== renderSubtitleTrackAssV1(track) || Buffer.byteLength(ass, "utf8") < 1 || Buffer.byteLength(ass, "utf8") > officialSubtitleRenderPolicyV1.segmentation.maximumTrackBytes) fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", "Subtitle ASS diverges from the canonical derived track.");
  if (font.family !== typography.fontFamily || font.style !== typography.fontStyle || font.filePath !== typography.fontFilePath || font.fileSha256 !== typography.fontFileSha256 || font.fallbackUsed !== false) fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", "Subtitle font proof diverges from the pinned policy.");
  if (media.codecName !== "h264" || media.profile !== "High" || media.pixelFormat !== "yuv420p" || media.width !== 1920 || media.height !== 1080 || media.frameRate !== "30/1" || media.timeBase !== "1/90000" || media.audioStreamCount !== 0 || media.durationMs !== value.videoMasterDurationMs) fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", "Subtitle output must preserve the exact silent 1080p Video Master duration and profile.");
  const payload = { schemaVersion: "subtitle-burn-manifest.v1" as const, identity: value, subtitleTrack: { contentHash: track.contentHash, workspaceId: track.workspaceId, channelProfileId: track.channelProfileId, storyId: track.storyId, scriptVersionId: track.scriptVersionId, scriptVersionHash: track.scriptVersionHash, narrativeTimingId: track.narrativeTimingId, narrativeTimingHash: track.narrativeTimingHash, templateVersionId: track.templateVersionId, templateVersion: track.templateVersion, templateVersionHash: track.templateVersionHash, policyContentHash: track.policyContentHash }, font, media, outputSha256: sha(bytes), outputBytes: bytes.byteLength, assSha256: sha(ass), assBytes: Buffer.byteLength(ass, "utf8") };
  return deepFreeze({ ...payload, contentHash: sha(payload as unknown as Json) });
}

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).sort().join("\n") !== [...keys].sort().join("\n")) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return keys.every((key) => descriptors[key]?.enumerable === true && Object.hasOwn(descriptors[key]!, "value"));
}

export function rehydrateSubtitleBurnManifestV1(value: unknown): SubtitleBurnManifestV1 {
  const keys = ["schemaVersion", "identity", "subtitleTrack", "font", "media", "outputSha256", "outputBytes", "assSha256", "assBytes", "contentHash"];
  if (!exactKeys(value, keys) || value.schemaVersion !== "subtitle-burn-manifest.v1") fail("SUBTITLE_BURN_OBJECT_DIVERGENT", "PERMANENT", "Stored subtitle manifest has a foreign or malformed shape.");
  const candidate = value as unknown as SubtitleBurnManifestV1;
  if (!exactKeys(candidate.identity, ["schemaVersion", "workspaceId", "channelProfileId", "storyId", "renderPlanId", "renderPlanFreezeIdentity", "renderPlanFreezeHash", "validationReportHash", "videoMasterIdentity", "videoMasterManifestHash", "videoMasterSha256", "videoMasterBytes", "videoMasterDurationMs", "subtitleTrackHash", "policyContentHash", "runtimeReportHash", "identity"])) fail("SUBTITLE_BURN_OBJECT_DIVERGENT", "PERMANENT", "Stored subtitle identity has a foreign shape.");
  const rebuiltIdentity = createSubtitleBurnIdentityV1(candidate.identity);
  if (canonical(rebuiltIdentity as unknown as Json) !== canonical(candidate.identity as unknown as Json)) fail("SUBTITLE_BURN_OBJECT_DIVERGENT", "PERMANENT", "Stored subtitle identity diverges from its canonical hash.");
  if (!exactKeys(candidate.subtitleTrack, ["contentHash", "workspaceId", "channelProfileId", "storyId", "scriptVersionId", "scriptVersionHash", "narrativeTimingId", "narrativeTimingHash", "templateVersionId", "templateVersion", "templateVersionHash", "policyContentHash"]) || !exactKeys(candidate.font, ["family", "style", "filePath", "fileSha256", "fallbackUsed"]) || !exactKeys(candidate.media, ["codecName", "profile", "pixelFormat", "width", "height", "frameRate", "timeBase", "durationMs", "audioStreamCount"])) fail("SUBTITLE_BURN_OBJECT_DIVERGENT", "PERMANENT", "Stored subtitle evidence has a foreign shape.");
  const typography = officialSubtitleRenderPolicyV1.typography;
  if (candidate.font.family !== typography.fontFamily || candidate.font.style !== typography.fontStyle || candidate.font.filePath !== typography.fontFilePath || candidate.font.fileSha256 !== typography.fontFileSha256 || candidate.font.fallbackUsed !== false) fail("SUBTITLE_BURN_OBJECT_DIVERGENT", "PERMANENT", "Stored subtitle font evidence diverges from policy.");
  if (candidate.media.codecName !== "h264" || candidate.media.profile !== "High" || candidate.media.pixelFormat !== "yuv420p" || candidate.media.width !== 1920 || candidate.media.height !== 1080 || candidate.media.frameRate !== "30/1" || candidate.media.timeBase !== "1/90000" || !Number.isSafeInteger(candidate.media.durationMs) || candidate.media.durationMs <= 0 || candidate.media.durationMs !== candidate.identity.videoMasterDurationMs || candidate.media.audioStreamCount !== 0) fail("SUBTITLE_BURN_OBJECT_DIVERGENT", "PERMANENT", "Stored subtitle media proof diverges from the silent 1080p policy.");
  if (!Number.isSafeInteger(candidate.outputBytes) || candidate.outputBytes < 32 || !Number.isSafeInteger(candidate.assBytes) || candidate.assBytes < 1) fail("SUBTITLE_BURN_OBJECT_DIVERGENT", "PERMANENT", "Stored subtitle sizes are invalid.");
  digest(candidate.outputSha256, "outputSha256"); digest(candidate.assSha256, "assSha256"); digest(candidate.contentHash, "contentHash"); digest(candidate.subtitleTrack.contentHash, "subtitleTrack.contentHash"); digest(candidate.subtitleTrack.scriptVersionHash, "subtitleTrack.scriptVersionHash"); digest(candidate.subtitleTrack.narrativeTimingHash, "subtitleTrack.narrativeTimingHash"); digest(candidate.subtitleTrack.templateVersionHash, "subtitleTrack.templateVersionHash"); digest(candidate.subtitleTrack.policyContentHash, "subtitleTrack.policyContentHash"); for (const field of ["workspaceId", "channelProfileId", "storyId", "scriptVersionId", "narrativeTimingId", "templateVersionId", "templateVersion"] as const) boundedText(candidate.subtitleTrack[field], `subtitleTrack.${field}`);
  const { contentHash, ...payload } = candidate;
  if (contentHash !== sha(payload as unknown as Json)) fail("SUBTITLE_BURN_OBJECT_DIVERGENT", "PERMANENT", "Stored subtitle manifest content hash diverges.");
  return deepFreeze(candidate);
}

export class BurnSubtitles {
  private readonly inFlight = new Map<string, Promise<BurnedSubtitlesV1>>();
  public constructor(private readonly burner: SubtitleBurner, private readonly storage: SubtitleBurnStorage) {}
  public async execute(input: BurnSubtitlesInput): Promise<BurnedSubtitlesV1> {
    const prepared = prepareInput(input); const running = this.inFlight.get(prepared.identity.identity); if (running !== undefined) return await running;
    const operation = this.run(input, prepared); this.inFlight.set(prepared.identity.identity, operation);
    try { return await operation; } finally { if (this.inFlight.get(prepared.identity.identity) === operation) this.inFlight.delete(prepared.identity.identity); }
  }
  private async run(input: BurnSubtitlesInput, prepared: PreparedSubtitleBurnInput): Promise<BurnedSubtitlesV1> {
    const value = prepared.identity; const keys = subtitleBurnObjectKeysV1(value); const hit = await this.readHit(value, prepared.track, keys); if (hit !== null) return hit;
    let result: Awaited<ReturnType<SubtitleBurner["burn"]>>;
    try { result = await this.burner.burn({ identity: value, track: prepared.track, videoMasterFile: prepared.videoMasterFile, ...(input.signal === undefined ? {} : { signal: input.signal }) }); }
    catch (error) { if (error instanceof SubtitleBurnError) throw error; return fail("SUBTITLE_BURN_PROCESS_FAILED", "TRANSIENT", "Subtitle burner failed before promotion.", error); }
    const manifest = prepareSubtitleBurnManifestV1(value, prepared.track, result.bytes, result.ass, result.media, result.font);
    const manifestBytes = new TextEncoder().encode(canonical(manifest as unknown as Json));
    if (manifestBytes.byteLength > 4_194_304) fail("SUBTITLE_BURN_OUTPUT_INVALID", "PERMANENT", "Subtitle burn manifest exceeds its bound.");
    const mediaOutcome = await this.put(createObjectStoragePutIfAbsentRequest({ objectKey: keys.media, bytes: result.bytes, mimeType: "video/mp4", expectedSha256: manifest.outputSha256, metadata: { "artifact-id": "subtitle-burn-video-v1", "generation-key": value.identity, sha256: manifest.outputSha256 } }), "subtitle-burn-video-v1", value.identity);
    const manifestSha = sha(manifestBytes);
    const manifestOutcome = await this.put(createObjectStoragePutIfAbsentRequest({ objectKey: keys.manifest, bytes: manifestBytes, mimeType: "application/json", expectedSha256: manifestSha, metadata: { "artifact-id": "subtitle-burn-manifest-v1", "generation-key": value.identity, sha256: manifestSha } }), "subtitle-burn-manifest-v1", value.identity);
    const verified = (await this.readHit(value, prepared.track, keys)) ?? fail("SUBTITLE_BURN_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Subtitle promotion cannot be observed as a verified pair.");
    return Object.freeze({ ...verified, outcome: mediaOutcome === "CREATED" && manifestOutcome === "CREATED" ? "CREATED" as const : "REUSED" as const });
  }
  private async put(request: ReturnType<typeof createObjectStoragePutIfAbsentRequest>, artifactId: string, identityValue: string): Promise<"CREATED" | "ALREADY_EXISTS"> {
    let outcome: "CREATED" | "ALREADY_EXISTS" | "UNCERTAIN" = "UNCERTAIN";
    try { outcome = (await this.storage.putIfAbsent(request)).outcome; } catch { /* HEAD reconciles an uncertain acknowledgement. */ }
    const head = await this.head(request.objectKey);
    if (!head.exists) return fail("SUBTITLE_BURN_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Subtitle promotion is absent after reconciliation.");
    if (head.object.mimeType !== request.mimeType || !objectStorageObjectMatches(head.object, { objectKey: request.objectKey, sizeBytes: request.bytes.byteLength, sha256: request.sha256, artifactId, generationKey: identityValue })) fail("SUBTITLE_BURN_OBJECT_DIVERGENT", "PERMANENT", "Stored subtitle object diverges from immutable identity.");
    return outcome === "CREATED" ? "CREATED" : "ALREADY_EXISTS";
  }
  private async head(key: string) { try { return await this.storage.head(key); } catch (error) { return fail("SUBTITLE_BURN_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Subtitle storage HEAD outcome is uncertain.", error); } }
  private async get(key: string) { try { return await this.storage.get(key); } catch (error) { return fail("SUBTITLE_BURN_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Subtitle storage GET outcome is uncertain.", error); } }
  private async readHit(value: SubtitleBurnIdentityV1, track: SubtitleTrackV1, keys: ReturnType<typeof subtitleBurnObjectKeysV1>): Promise<BurnedSubtitlesV1 | null> {
    const [mediaHead, manifestHead] = await Promise.all([this.head(keys.media), this.head(keys.manifest)]); if (!mediaHead.exists || !manifestHead.exists) return null;
    const [mediaObject, manifestObject] = await Promise.all([this.get(keys.media), this.get(keys.manifest)]);
    const mediaSha = sha(mediaObject.bytes); const manifestSha = sha(manifestObject.bytes);
    if (mediaHead.object.mimeType !== "video/mp4" || mediaObject.object.mimeType !== "video/mp4" || !objectStorageObjectMatches(mediaHead.object, { objectKey: keys.media, sizeBytes: mediaObject.bytes.byteLength, sha256: mediaSha, artifactId: "subtitle-burn-video-v1", generationKey: value.identity }) || !objectStorageObjectMatches(mediaObject.object, { objectKey: keys.media, sizeBytes: mediaObject.bytes.byteLength, sha256: mediaSha, artifactId: "subtitle-burn-video-v1", generationKey: value.identity })) fail("SUBTITLE_BURN_OBJECT_DIVERGENT", "PERMANENT", "Stored subtitle media object diverges.");
    if (manifestHead.object.mimeType !== "application/json" || manifestObject.object.mimeType !== "application/json" || !objectStorageObjectMatches(manifestHead.object, { objectKey: keys.manifest, sizeBytes: manifestObject.bytes.byteLength, sha256: manifestSha, artifactId: "subtitle-burn-manifest-v1", generationKey: value.identity }) || !objectStorageObjectMatches(manifestObject.object, { objectKey: keys.manifest, sizeBytes: manifestObject.bytes.byteLength, sha256: manifestSha, artifactId: "subtitle-burn-manifest-v1", generationKey: value.identity })) fail("SUBTITLE_BURN_OBJECT_DIVERGENT", "PERMANENT", "Stored subtitle manifest object diverges.");
    let parsed: unknown; try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestObject.bytes)); } catch (error) { return fail("SUBTITLE_BURN_OBJECT_DIVERGENT", "PERMANENT", "Stored subtitle manifest is malformed.", error); }
    const manifest = rehydrateSubtitleBurnManifestV1(parsed); const ass = renderSubtitleTrackAssV1(track);
    const trackReference = { contentHash: track.contentHash, workspaceId: track.workspaceId, channelProfileId: track.channelProfileId, storyId: track.storyId, scriptVersionId: track.scriptVersionId, scriptVersionHash: track.scriptVersionHash, narrativeTimingId: track.narrativeTimingId, narrativeTimingHash: track.narrativeTimingHash, templateVersionId: track.templateVersionId, templateVersion: track.templateVersion, templateVersionHash: track.templateVersionHash, policyContentHash: track.policyContentHash };
    if (canonical(manifest.identity as unknown as Json) !== canonical(value as unknown as Json) || manifest.outputSha256 !== mediaSha || manifest.outputBytes !== mediaObject.bytes.byteLength || manifest.assSha256 !== sha(ass) || manifest.assBytes !== Buffer.byteLength(ass, "utf8") || canonical(manifest.subtitleTrack as unknown as Json) !== canonical(trackReference as unknown as Json) || Buffer.from(mediaObject.bytes.slice(4, 8)).toString("ascii") !== "ftyp") fail("SUBTITLE_BURN_OBJECT_DIVERGENT", "PERMANENT", "Stored subtitle manifest diverges from immutable inputs.");
    return Object.freeze({ identity: value, manifest, bytes: mediaObject.bytes, ass, mediaObjectKey: keys.media, manifestObjectKey: keys.manifest, outcome: "REUSED" as const });
  }
}
