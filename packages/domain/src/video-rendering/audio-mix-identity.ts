import { createHash } from "node:crypto";

import {
  officialNarrationAudioQualityPolicyV1,
  publishAudioQualityPolicyV1,
  type AudioQualityPolicyV1,
} from "../audio-quality/audio-quality.js";
import { DomainError } from "../errors.js";
import { rehydrateRightsDecisionV1, type RightsDecisionV1 } from "../rights/rights-policy.js";
import { officialAudioMixPolicyV1, rehydrateAudioMixPolicyV1, type AudioMixPolicyV1 } from "./audio-mix-policy.js";

export interface AudioMixRuntimeProofV1 {
  readonly schemaVersion: "video-ffmpeg-runtime-proof.v1";
  readonly runtimeVersion: string;
  readonly ffmpegVersion: string;
  readonly ffprobeVersion: string;
  readonly imageReference: string;
  readonly imageDigest: string;
  readonly platform: "linux";
  readonly architecture: "amd64";
  readonly capabilities: readonly string[];
  readonly capabilitiesHash: string;
  readonly reportHash: string;
}

export interface AudioMixMusicAssetVersionV1 {
  readonly schemaVersion: "audio-mix-music-asset-version.v1";
  readonly assetVersionId: string;
  readonly asset: Readonly<{
    readonly id: string;
    readonly workspaceId: string;
    readonly assetType: "MUSIC";
    readonly title: string;
    readonly metadata: Readonly<{
      readonly objectKey: string;
      readonly mimeType: "audio/wav";
      readonly sizeBytes: number;
      readonly sha256: string;
      readonly dimensions: null;
      readonly durationMs: number;
    }>;
    readonly provenance: Readonly<{
      readonly source: Readonly<{ readonly status: string; readonly value: string | null }>;
      readonly sourceUrl: Readonly<{ readonly status: string; readonly value: string | null }>;
      readonly sourceIdentifier: Readonly<{ readonly status: string; readonly value: string | null }>;
      readonly occurredAt: Readonly<{ readonly status: string; readonly value: string | null }>;
      readonly author: Readonly<{ readonly status: string; readonly value: string | null }>;
    }>;
    readonly createdAt: string;
  }>;
  readonly contentHash: string;
}

export interface AudioMixIdentityV1 {
  readonly schemaVersion: "audio-mix-identity.v1";
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly renderPlanId: string;
  readonly mode: "NARRATION_ONLY" | "NARRATION_WITH_MUSIC";
  readonly renderPlanEvidence: Readonly<{
    readonly freezeIdentity: string;
    readonly freezeContentHash: string;
    readonly sourceRenderPlanContentHash: string;
    readonly frozenRenderPlanContentHash: string;
    readonly validationReportContentHash: string;
  }>;
  readonly videoMaster: Readonly<{
    readonly identity: string;
    readonly manifestContentHash: string;
    readonly outputSha256: string;
    readonly outputBytes: number;
    readonly durationMs: number;
    readonly runtimeReportHash: string;
  }>;
  readonly narration: Readonly<{
    readonly generationId: string;
    readonly generationKey: string;
    readonly generationVersion: number;
    readonly generationStatus: "READY";
    readonly manifestSchemaVersion: string;
    readonly manifestSha256: string;
    readonly artifactId: string;
    readonly artifactObjectKey: string;
    readonly artifactSha256: string;
    readonly artifactBytes: number;
    readonly durationMs: number;
    readonly assessmentId: string;
    readonly assessmentHash: string;
    readonly assessmentStatus: "READY";
    readonly assessmentDecision: "PASS" | "WARNING";
    readonly qualityManifestSha256: string;
    readonly qualityPolicyId: string;
    readonly qualityPolicyVersion: string;
    readonly qualityPolicyHash: string;
  }>;
  readonly music: Readonly<{
    readonly assetVersion: AudioMixMusicAssetVersionV1;
    readonly rightsDecision: RightsDecisionV1;
    readonly authorizedAt: string;
  }> | null;
  readonly mixPolicy: AudioMixPolicyV1;
  readonly qualityPolicy: AudioQualityPolicyV1;
  readonly runtime: AudioMixRuntimeProofV1;
  readonly targetDurationMs: number;
  readonly outputFormat: AudioMixPolicyV1["output"];
  readonly identity: string;
}

export type CreateAudioMixIdentityV1Input = Omit<AudioMixIdentityV1, "schemaVersion" | "identity">;
export type CreateAudioMixMusicAssetVersionV1Input = Omit<AudioMixMusicAssetVersionV1, "schemaVersion" | "contentHash">;
type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };
type JsonRecord = Record<string, unknown>;

function invalid(message: string): never {
  throw new DomainError("AUDIO_MIX_IDENTITY_INVALID", message);
}

function compare(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonical(value: Canonical): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : invalid("Audio mix identity numbers must be finite.");
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([left], [right]) => compare(left, right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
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

function safeJson(value: unknown, field: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) invalid(`${field} contains a non-finite number.`);
    return;
  }
  if (typeof value !== "object") invalid(`${field} must be JSON data.`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) invalid(`${field} has a foreign prototype.`);
  const keys = Reflect.ownKeys(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (keys.some((key) => typeof key !== "string")) invalid(`${field} contains symbol properties.`);
  const dataKeys = Array.isArray(value) ? (keys as string[]).filter((key) => key !== "length") : keys as string[];
  for (const key of dataKeys) {
    const descriptor = descriptors[key];
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) invalid(`${field}.${key} must be an enumerable data property.`);
    safeJson(descriptor.value, `${field}.${key}`);
  }
  if (Array.isArray(value) && (keys.length !== value.length + 1 || keys.some((key, index) => index < value.length ? key !== String(index) : key !== "length"))) invalid(`${field} arrays must be dense.`);
}

function exact(value: unknown, expected: readonly string[], field: string): JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid(`${field} must be an object.`);
  const actual = Object.keys(value).sort(compare);
  const wanted = [...expected].sort(compare);
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) invalid(`${field} contains unknown or missing properties.`);
  return value as JsonRecord;
}

function text(value: unknown, field: string, maximum = 512): string {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim() || value.length > maximum || /[\u0000-\u001f\u007f]/u.test(value)) invalid(`${field} must be canonical bounded text.`);
  return value;
}

function sha(value: unknown, field: string): string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value) ? value : invalid(`${field} must be a lowercase SHA-256.`);
}

function positive(value: unknown, field: string): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : invalid(`${field} must be a positive safe integer.`);
}

function instant(value: unknown, field: string): string {
  if (typeof value !== "string") invalid(`${field} must be a canonical UTC instant.`);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) invalid(`${field} must be a canonical UTC instant.`);
  return value;
}

function status(value: unknown, field: string): string {
  return typeof value === "string" && ["KNOWN", "UNKNOWN", "NOT_APPLICABLE", "UNVERIFIED"].includes(value)
    ? value
    : invalid(`${field} has an invalid provenance status.`);
}

function provenanceValue(value: unknown, field: string, date: boolean): Readonly<{ readonly status: string; readonly value: string | null }> {
  const root = exact(value, ["status", "value"], field);
  const normalizedStatus = status(root.status, `${field}.status`);
  const normalizedValue = root.value === null ? null : date ? instant(root.value, `${field}.value`) : text(root.value, `${field}.value`, 2_048);
  if ((normalizedStatus === "KNOWN") !== (normalizedValue !== null)) invalid(`${field} status and value are incoherent.`);
  return freeze({ status: normalizedStatus, value: normalizedValue });
}

export function createAudioMixMusicAssetVersionV1(input: CreateAudioMixMusicAssetVersionV1Input): AudioMixMusicAssetVersionV1 {
  safeJson(input, "AudioMixMusicAssetVersionV1 input");
  const asset = exact(input.asset, ["id", "workspaceId", "assetType", "title", "metadata", "provenance", "createdAt"], "music asset");
  const metadata = exact(asset.metadata, ["objectKey", "mimeType", "sizeBytes", "sha256", "dimensions", "durationMs"], "music asset metadata");
  const provenance = exact(asset.provenance, ["source", "sourceUrl", "sourceIdentifier", "occurredAt", "author"], "music asset provenance");
  if (asset.assetType !== "MUSIC" || metadata.mimeType !== "audio/wav" || metadata.dimensions !== null) invalid("Music AssetVersion must contain one allowlisted MUSIC WAV asset.");
  const normalizedAsset = freeze({
    id: text(asset.id, "music asset id"),
    workspaceId: text(asset.workspaceId, "music asset workspaceId"),
    assetType: "MUSIC" as const,
    title: text(asset.title, "music asset title"),
    metadata: freeze({
      objectKey: text(metadata.objectKey, "music asset objectKey", 1_024),
      mimeType: "audio/wav" as const,
      sizeBytes: positive(metadata.sizeBytes, "music asset sizeBytes"),
      sha256: sha(metadata.sha256, "music asset sha256"),
      dimensions: null,
      durationMs: positive(metadata.durationMs, "music asset durationMs"),
    }),
    provenance: freeze({
      source: provenanceValue(provenance.source, "music provenance source", false),
      sourceUrl: provenanceValue(provenance.sourceUrl, "music provenance sourceUrl", false),
      sourceIdentifier: provenanceValue(provenance.sourceIdentifier, "music provenance sourceIdentifier", false),
      occurredAt: provenanceValue(provenance.occurredAt, "music provenance occurredAt", true),
      author: provenanceValue(provenance.author, "music provenance author", false),
    }),
    createdAt: instant(asset.createdAt, "music asset createdAt"),
  });
  const payload = freeze({
    schemaVersion: "audio-mix-music-asset-version.v1" as const,
    assetVersionId: text(input.assetVersionId, "music assetVersionId"),
    asset: normalizedAsset,
  });
  return freeze({ ...payload, contentHash: hash(payload as unknown as Canonical) });
}

export function rehydrateAudioMixMusicAssetVersionV1(value: unknown): AudioMixMusicAssetVersionV1 {
  safeJson(value, "AudioMixMusicAssetVersionV1");
  const root = exact(value, ["schemaVersion", "assetVersionId", "asset", "contentHash"], "AudioMixMusicAssetVersionV1");
  if (root.schemaVersion !== "audio-mix-music-asset-version.v1") invalid("AudioMixMusicAssetVersionV1 schema is invalid.");
  const normalized = createAudioMixMusicAssetVersionV1({ assetVersionId: root.assetVersionId as string, asset: root.asset as CreateAudioMixMusicAssetVersionV1Input["asset"] });
  if (root.contentHash !== normalized.contentHash || canonical(value as Canonical) !== canonical(normalized as unknown as Canonical)) invalid("AudioMixMusicAssetVersionV1 contentHash or canonical content is invalid.");
  return normalized;
}

function runtime(value: AudioMixRuntimeProofV1): AudioMixRuntimeProofV1 {
  const root = exact(value, ["schemaVersion", "runtimeVersion", "ffmpegVersion", "ffprobeVersion", "imageReference", "imageDigest", "platform", "architecture", "capabilities", "capabilitiesHash", "reportHash"], "audio mix runtime");
  if (root.schemaVersion !== "video-ffmpeg-runtime-proof.v1" || root.platform !== "linux" || root.architecture !== "amd64" || !Array.isArray(root.capabilities) || root.capabilities.length < 1 || root.capabilities.length > 32 || Object.keys(root.capabilities).length !== root.capabilities.length) invalid("Audio mix runtime proof is invalid.");
  const capabilities = root.capabilities.map((item, index) => text(item, `runtime capabilities[${index}]`, 64));
  if (new Set(capabilities).size !== capabilities.length || capabilities.some((item, index) => index > 0 && item <= capabilities[index - 1]!)) invalid("Runtime capabilities must be unique and ordered.");
  const imageDigest = sha(root.imageDigest, "runtime imageDigest");
  const normalized = freeze({
    schemaVersion: "video-ffmpeg-runtime-proof.v1" as const,
    runtimeVersion: text(root.runtimeVersion, "runtimeVersion", 128),
    ffmpegVersion: text(root.ffmpegVersion, "ffmpegVersion", 128),
    ffprobeVersion: text(root.ffprobeVersion, "ffprobeVersion", 128),
    imageReference: text(root.imageReference, "runtime imageReference", 256),
    imageDigest,
    platform: "linux" as const,
    architecture: "amd64" as const,
    capabilities: freeze(capabilities),
    capabilitiesHash: sha(root.capabilitiesHash, "runtime capabilitiesHash"),
    reportHash: sha(root.reportHash, "runtime reportHash"),
  });
  if (!normalized.imageReference.endsWith(`@sha256:${imageDigest}`) || hash(normalized.capabilities as unknown as Canonical) !== normalized.capabilitiesHash) invalid("Runtime digest or capability hash diverges.");
  return normalized;
}

function qualityPolicy(value: AudioQualityPolicyV1): AudioQualityPolicyV1 {
  const { contentHash, ...payload } = value;
  const normalized = publishAudioQualityPolicyV1(payload);
  if (contentHash !== normalized.contentHash || canonical(normalized as unknown as Canonical) !== canonical(officialNarrationAudioQualityPolicyV1 as unknown as Canonical)) invalid("Audio mix identity must bind the complete published AudioQualityPolicyV1.");
  return officialNarrationAudioQualityPolicyV1;
}

export function computeAudioMixIdentityV1(value: Omit<AudioMixIdentityV1, "identity">): string {
  return `audio-mix.v1:${hash(value as unknown as Canonical)}`;
}

export function createAudioMixIdentityV1(input: CreateAudioMixIdentityV1Input): AudioMixIdentityV1 {
  safeJson(input, "AudioMixIdentityV1 input");
  const renderPlanEvidence = input.renderPlanEvidence;
  const videoMaster = input.videoMaster;
  const narration = input.narration;
  const mixPolicy = rehydrateAudioMixPolicyV1(input.mixPolicy);
  const normalizedQualityPolicy = qualityPolicy(input.qualityPolicy);
  const normalizedRuntime = runtime(input.runtime);
  const music = input.music === null ? null : freeze({
    assetVersion: rehydrateAudioMixMusicAssetVersionV1(input.music.assetVersion),
    rightsDecision: rehydrateRightsDecisionV1(input.music.rightsDecision),
    authorizedAt: instant(input.music.authorizedAt, "music authorizedAt"),
  });
  const mode = music === null ? "NARRATION_ONLY" as const : "NARRATION_WITH_MUSIC" as const;
  if (input.mode !== mode) invalid("Audio mix mode and music evidence diverge.");
  const payload = freeze({
    schemaVersion: "audio-mix-identity.v1" as const,
    workspaceId: text(input.workspaceId, "workspaceId"),
    channelProfileId: text(input.channelProfileId, "channelProfileId"),
    renderPlanId: text(input.renderPlanId, "renderPlanId"),
    mode,
    renderPlanEvidence: freeze({
      freezeIdentity: text(renderPlanEvidence.freezeIdentity, "freezeIdentity"),
      freezeContentHash: sha(renderPlanEvidence.freezeContentHash, "freezeContentHash"),
      sourceRenderPlanContentHash: sha(renderPlanEvidence.sourceRenderPlanContentHash, "sourceRenderPlanContentHash"),
      frozenRenderPlanContentHash: sha(renderPlanEvidence.frozenRenderPlanContentHash, "frozenRenderPlanContentHash"),
      validationReportContentHash: sha(renderPlanEvidence.validationReportContentHash, "validationReportContentHash"),
    }),
    videoMaster: freeze({
      identity: text(videoMaster.identity, "videoMaster.identity"),
      manifestContentHash: sha(videoMaster.manifestContentHash, "videoMaster.manifestContentHash"),
      outputSha256: sha(videoMaster.outputSha256, "videoMaster.outputSha256"),
      outputBytes: positive(videoMaster.outputBytes, "videoMaster.outputBytes"),
      durationMs: positive(videoMaster.durationMs, "videoMaster.durationMs"),
      runtimeReportHash: sha(videoMaster.runtimeReportHash, "videoMaster.runtimeReportHash"),
    }),
    narration: freeze({
      generationId: text(narration.generationId, "narration.generationId"),
      generationKey: text(narration.generationKey, "narration.generationKey"),
      generationVersion: positive(narration.generationVersion, "narration.generationVersion"),
      generationStatus: narration.generationStatus === "READY" ? "READY" as const : invalid("Narration generation must be READY."),
      manifestSchemaVersion: text(narration.manifestSchemaVersion, "narration.manifestSchemaVersion"),
      manifestSha256: sha(narration.manifestSha256, "narration.manifestSha256"),
      artifactId: text(narration.artifactId, "narration.artifactId"),
      artifactObjectKey: text(narration.artifactObjectKey, "narration.artifactObjectKey", 1_024),
      artifactSha256: sha(narration.artifactSha256, "narration.artifactSha256"),
      artifactBytes: positive(narration.artifactBytes, "narration.artifactBytes"),
      durationMs: positive(narration.durationMs, "narration.durationMs"),
      assessmentId: text(narration.assessmentId, "narration.assessmentId"),
      assessmentHash: sha(narration.assessmentHash, "narration.assessmentHash"),
      assessmentStatus: narration.assessmentStatus === "READY" ? "READY" as const : invalid("Narration assessment must be READY."),
      assessmentDecision: narration.assessmentDecision === "PASS" || narration.assessmentDecision === "WARNING" ? narration.assessmentDecision : invalid("Narration assessment decision is not allowed."),
      qualityManifestSha256: sha(narration.qualityManifestSha256, "narration.qualityManifestSha256"),
      qualityPolicyId: text(narration.qualityPolicyId, "narration.qualityPolicyId"),
      qualityPolicyVersion: text(narration.qualityPolicyVersion, "narration.qualityPolicyVersion"),
      qualityPolicyHash: sha(narration.qualityPolicyHash, "narration.qualityPolicyHash"),
    }),
    music,
    mixPolicy,
    qualityPolicy: normalizedQualityPolicy,
    runtime: normalizedRuntime,
    targetDurationMs: positive(input.targetDurationMs, "targetDurationMs"),
    outputFormat: mixPolicy.output,
  });
  if (payload.outputFormat !== mixPolicy.output || Math.abs(payload.videoMaster.durationMs - payload.targetDurationMs) > 1_000 / 30 || payload.targetDurationMs !== payload.narration.durationMs) invalid("Audio mix duration and output format must derive from the verified masters and policy.");
  if (payload.videoMaster.runtimeReportHash !== payload.runtime.reportHash) invalid("Video Master and audio mix runtime reports diverge.");
  if (payload.narration.qualityPolicyId !== normalizedQualityPolicy.policyId || payload.narration.qualityPolicyVersion !== normalizedQualityPolicy.policyVersion || payload.narration.qualityPolicyHash !== normalizedQualityPolicy.contentHash) invalid("Narration assessment does not bind the published quality policy.");
  if (music !== null && (music.assetVersion.asset.workspaceId !== payload.workspaceId || music.rightsDecision.workspaceId !== payload.workspaceId || music.rightsDecision.assetId !== music.assetVersion.asset.id || music.rightsDecision.assetVersionId !== music.assetVersion.assetVersionId || music.rightsDecision.assetSha256 !== music.assetVersion.asset.metadata.sha256 || music.rightsDecision.decisionHash === "")) invalid("Music AssetVersion and RightsDecision evidence diverge.");
  return freeze({ ...payload, identity: computeAudioMixIdentityV1(payload) });
}

export function rehydrateAudioMixIdentityV1(value: unknown): AudioMixIdentityV1 {
  safeJson(value, "AudioMixIdentityV1");
  const root = exact(value, ["schemaVersion", "workspaceId", "channelProfileId", "renderPlanId", "mode", "renderPlanEvidence", "videoMaster", "narration", "music", "mixPolicy", "qualityPolicy", "runtime", "targetDurationMs", "outputFormat", "identity"], "AudioMixIdentityV1");
  exact(root.renderPlanEvidence, ["freezeIdentity", "freezeContentHash", "sourceRenderPlanContentHash", "frozenRenderPlanContentHash", "validationReportContentHash"], "AudioMixIdentityV1.renderPlanEvidence");
  exact(root.videoMaster, ["identity", "manifestContentHash", "outputSha256", "outputBytes", "durationMs", "runtimeReportHash"], "AudioMixIdentityV1.videoMaster");
  exact(root.narration, ["generationId", "generationKey", "generationVersion", "generationStatus", "manifestSchemaVersion", "manifestSha256", "artifactId", "artifactObjectKey", "artifactSha256", "artifactBytes", "durationMs", "assessmentId", "assessmentHash", "assessmentStatus", "assessmentDecision", "qualityManifestSha256", "qualityPolicyId", "qualityPolicyVersion", "qualityPolicyHash"], "AudioMixIdentityV1.narration");
  if (root.schemaVersion !== "audio-mix-identity.v1") invalid("AudioMixIdentityV1 schema is invalid.");
  const { schemaVersion: _schemaVersion, identity, ...input } = root;
  const normalized = createAudioMixIdentityV1(input as unknown as CreateAudioMixIdentityV1Input);
  if (identity !== normalized.identity || canonical(value as Canonical) !== canonical(normalized as unknown as Canonical)) invalid("AudioMixIdentityV1 identity or canonical content is invalid.");
  return normalized;
}
