import { createHash } from "node:crypto";
import { productionScopedAudioMasterKeyPrefix } from "../audio-master/audio-master-identity.js";

import {
  approvedVarietyPolicyV1,
  createSubtitleTrackV1,
  officialAudioMixPolicyV1,
  officialNarrationAudioQualityPolicyV1,
  officialSegmentRenderPolicyV1,
  officialSubtitleRenderPolicyV1,
  officialVideoConcatPolicyV1,
  officialVideoRenderProfileV1,
  renderSubtitleTrackAssV1,
  rehydrateAudioMixIdentityV1,
  rehydrateFfprobeQualityReportV1,
  rehydrateRenderPlanFreezeV1,
  rehydrateRenderPlanValidationReportV1,
  type NarrativeTiming,
  type FfprobeQualityGateKeyV1,
  type RenderPlanFreezeAssetV1,
  type ScriptVersion,
  type TemplateVersionV1,
} from "@mediapilot/domain";

import {
  createObjectStoragePutIfAbsentRequest,
  normalizeObjectStorageKey,
  objectStorageObjectMatches,
  type ObjectStorage,
  type ObjectStorageObject,
} from "../object-storage/object-storage.js";
import {
  audioMixObjectKeysV1,
  rehydrateAudioMixManifestV1,
  type AudioMixNarrationV1,
  type AudioMixManifestV1,
} from "./audio-mixing.js";
import {
  rehydrateSubtitleBurnManifestV1,
  subtitleBurnObjectKeysV1,
  type SubtitleBurnManifestV1,
} from "./subtitle-burning.js";
import { deriveSubtitleBurnQualityPolicyV1 } from "./ffprobe-quality-gates.js";
import {
  prepareSegmentManifestV1,
  rehydrateSegmentRenderRequestV1,
  rehydrateSegmentRenderResultV1,
  renderPlanFreezeMatchesPassReportV1,
  type SegmentRenderRequestV1,
} from "./segment-rendering.js";
import {
  rehydrateVideoMasterManifestV1,
  videoMasterObjectKeysV1,
  type VideoConcatSegmentV1,
  type VideoMasterManifestV1,
} from "./video-concatenation.js";
import { prepareAudioMasterManifest } from "../audio-master/audio-master-manifest.js";
import { createApprovedScriptForAudio } from "../audio-master/approved-script-for-audio.reader.js";
import { buildAudioMasterSsml } from "../audio-master/audio-master-ssml.js";
import { inspectPcmS16leWav } from "../audio-master/pcm-wav.js";
import { prepareAudioQualityManifest } from "../audio-quality/audio-quality-manifest.js";
import {
  narrativeTimingEstimationAlgorithmVersion,
  narrativeTimingMapperVersion,
  narrativeTimingSchemaVersion,
  prepareNarrativeTiming,
} from "../narrative-timing/narrative-timing.js";
import { officialFrenchMvpVoiceConfigV1 } from "../voice/official-french-voice-config-v1.js";

/**
 * S9 has no final mux.  This manifest is an immutable provenance bundle for
 * the durable silent Video Master, Audio Mix and Subtitle Burn outputs.
 */
export const artifactManifestErrorCodes = Object.freeze([
  "ARTIFACT_MANIFEST_EVIDENCE_INVALID",
  "ARTIFACT_MANIFEST_SECURITY_INVALID",
  "ARTIFACT_MANIFEST_OBJECT_DIVERGENT",
  "ARTIFACT_MANIFEST_RECONCILIATION_REQUIRED",
] as const);
export type ArtifactManifestErrorCode = (typeof artifactManifestErrorCodes)[number];
export type ArtifactManifestErrorClassification = "PERMANENT" | "RECONCILIATION_REQUIRED";
export class ArtifactManifestError extends Error {
  public constructor(public readonly code: ArtifactManifestErrorCode, public readonly classification: ArtifactManifestErrorClassification, message: string, public readonly cause?: unknown) {
    super(message); this.name = "ArtifactManifestError";
  }
}

export interface ArtifactManifestStorage extends ObjectStorage {
  get(objectKey: string): Promise<Readonly<{ readonly object: ObjectStorageObject; readonly bytes: Uint8Array }>>;
}
export interface CreateArtifactManifestInput {
  readonly freeze: unknown;
  readonly validationReport: unknown;
  readonly scriptVersion: ScriptVersion;
  readonly narrativeTiming: NarrativeTiming;
  readonly templateVersion: TemplateVersionV1;
  readonly audioMaster: AudioMixNarrationV1;
  readonly segments: readonly VideoConcatSegmentV1[];
  readonly videoMaster: Readonly<{ readonly manifest: unknown }>;
  readonly audioMix: Readonly<{ readonly manifest: unknown; readonly bytes: Uint8Array }>;
  readonly subtitleBurn: Readonly<{ readonly manifest: unknown; readonly bytes: Uint8Array }>;
  readonly qualityReport: unknown;
}
export interface ArtifactManifestV1 {
  readonly schemaVersion: "artifact-manifest.v1";
  readonly bundleIdentity: string;
  readonly renderPlan: Readonly<{
    readonly workspaceId: string; readonly channelProfileId: string; readonly storyId: string; readonly productionRunId: string;
    readonly renderPlanId: string; readonly version: number; readonly sourceContentHash: string; readonly contentHash: string;
    readonly freezeIdentity: string; readonly freezeContentHash: string; readonly validationReportContentHash: string;
    readonly scriptVersionId: string; readonly scriptVersionNumber: number; readonly scriptContentHash: string;
    readonly narrativeTimingId: string; readonly narrativeTimingGenerationId: string; readonly narrativeTimingArtifactId: string;
    readonly narrativeTimingSchemaVersion: string; readonly narrativeTimingMapperVersion: string;
    readonly narrativeTimingEstimationAlgorithmVersion: string; readonly narrativeTimingSsmlBuilderVersion: string;
    readonly narrativeTimingManifestSchemaVersion: string; readonly narrativeTimingManifestSha256: string;
    readonly narrativeTimingProvenance: "PROVIDER_MARKS" | "SEGMENT_ESTIMATE"; readonly narrativeTimingUnitCount: number;
    readonly narrativeTimingDurationMs: number; readonly narrativeTimingHash: string;
    readonly templateSchemaVersion: "template-version.v1"; readonly templateVersionId: string;
    readonly templateVersionNumber: number; readonly templateVersion: string; readonly templateVersionContentHash: string;
  }>;
  readonly audioMaster: Readonly<{ readonly generationId: string; readonly generationKey: string; readonly generationVersion: number; readonly status: "READY"; readonly artifactId: string; readonly artifactObjectKey: string; readonly artifactSha256: string; readonly artifactBytes: number; readonly durationMs: number; readonly manifestSchemaVersion: string; readonly manifestSha256: string; readonly qualityAssessmentSchemaVersion: string; readonly qualityAssessmentId: string; readonly qualityAssessmentHash: string; readonly qualityAssessmentStatus: "READY"; readonly qualityDecision: "PASS" | "WARNING"; readonly qualityManifestSchemaVersion: string; readonly qualityManifestSha256: string; readonly qualityPolicyId: string; readonly qualityPolicyVersion: string; readonly qualityPolicyContentHash: string }>;
  readonly assets: readonly unknown[];
  readonly segments: readonly Readonly<{ readonly sceneId: string; readonly position: number; readonly renderIdentity: string; readonly requestContentHash: string; readonly manifestContentHash: string; readonly outputSha256: string; readonly outputBytes: number }> [];
  readonly artifacts: readonly Readonly<{ readonly role: "AUDIO_MIX" | "SUBTITLE_BURN" | "VIDEO_MASTER"; readonly identity: string; readonly manifestContentHash: string; readonly mediaObjectKey: string; readonly manifestObjectKey: string; readonly outputSha256: string; readonly outputBytes: number; readonly durationMs: number }> [];
  readonly policies: Readonly<{
    readonly variety: Readonly<{ readonly schemaVersion: "variety-policy.v1"; readonly policyVersion: string; readonly contentHash: string }>;
    readonly videoRenderProfile: Readonly<{ readonly schemaVersion: "video-render-profile.v1"; readonly profileVersion: string; readonly contentHash: string }>;
    readonly segmentRender: Readonly<{ readonly schemaVersion: "segment-render-policy.v1"; readonly policyVersion: string; readonly contentHash: string }>;
    readonly videoConcat: Readonly<{ readonly schemaVersion: "video-concat-policy.v1"; readonly policyVersion: string; readonly contentHash: string }>;
    readonly audioMix: Readonly<{ readonly schemaVersion: "audio-mix-policy.v1"; readonly policyVersion: string; readonly contentHash: string }>;
    readonly audioQuality: Readonly<{ readonly schemaVersion: "audio-quality-policy.v1"; readonly policyId: string; readonly policyVersion: string; readonly contentHash: string }>;
    readonly subtitleRender: Readonly<{ readonly schemaVersion: "subtitle-render-policy.v1"; readonly policyVersion: string; readonly contentHash: string }>;
    readonly ffprobeQuality: Readonly<{ readonly schemaVersion: "ffprobe-quality-policy.v1"; readonly policyId: string; readonly policyVersion: string; readonly contentHash: string }>;
  }>;
  readonly audioMixEvidence: Readonly<{
    readonly manifestSchemaVersion: "audio-mix-manifest.v1"; readonly identitySchemaVersion: "audio-mix-identity.v1";
    readonly quality: Readonly<{
      readonly assessmentHash: string; readonly policyId: string; readonly policyVersion: string; readonly policyContentHash: string;
      readonly processorProof: Readonly<{ readonly implementationVersion: string; readonly commandPolicyVersion: string; readonly measurementStandard: string }>;
      readonly normalizationMode: "TWO_PASS"; readonly decision: "PASS" | "WARNING"; readonly requiresReview: boolean;
    }>;
    readonly ducking: Readonly<{ readonly schemaVersion: "audio-ducking-report.v1"; readonly mode: "NOT_APPLICABLE" | "MEASURED"; readonly measurementMethod: "PCM_S16LE_BASELINE_DUCKED_SAME_WINDOWS"; readonly policyContentHash: string; readonly contentHash: string; readonly verdict: "NOT_APPLICABLE" | "PASS" }>;
    readonly music: Readonly<{ readonly assetVersionSchemaVersion: "audio-mix-music-asset-version.v1"; readonly assetVersionId: string; readonly assetVersionContentHash: string; readonly rightsDecisionSchemaVersion: "rights-decision.v1"; readonly rightsDecisionId: string; readonly rightsPolicyId: string; readonly rightsPolicyVersion: string; readonly rightsPolicyHash: string; readonly rightsDecisionHash: string }> | null;
    readonly runtimeReportHash: string;
  }>;
  readonly subtitleEvidence: Readonly<{
    readonly manifestSchemaVersion: "subtitle-burn-manifest.v1";
    readonly track: Readonly<{ readonly schemaVersion: "subtitle-track.v1"; readonly contentHash: string }>;
    readonly policy: Readonly<{ readonly schemaVersion: "subtitle-render-policy.v1"; readonly policyVersion: string; readonly contentHash: string }>;
    readonly template: Readonly<{ readonly schemaVersion: "template-version.v1"; readonly templateVersionId: string; readonly versionNumber: number; readonly templateVersion: string; readonly contentHash: string }>;
    readonly fontFileSha256: string; readonly assSha256: string; readonly assBytes: number; readonly runtimeReportHash: string;
  }>;
  readonly quality: Readonly<{
    readonly report: Readonly<{ readonly schemaVersion: "ffprobe-quality-report.v1"; readonly contentHash: string }>;
    readonly policy: Readonly<{ readonly schemaVersion: "ffprobe-quality-policy.v1"; readonly policyId: string; readonly policyVersion: string; readonly contentHash: string }>;
    readonly gates: readonly Readonly<{ readonly gateKey: FfprobeQualityGateKeyV1; readonly gateVersion: "v1"; readonly verdict: "PASS"; readonly explanationCode: string }>[];
    readonly runtimeReportHash: string; readonly mediaSha256: string; readonly mediaBytes: number; readonly verdict: "PASS";
  }>;
  readonly runtime: Readonly<{
    readonly schemaVersion: "video-ffmpeg-runtime-proof.v1"; readonly runtimeVersion: string;
    readonly ffmpegVersion: string; readonly ffprobeVersion: string; readonly imageReference: string; readonly imageDigest: string;
    readonly platform: "linux"; readonly architecture: "amd64"; readonly capabilities: readonly string[];
    readonly capabilitiesHash: string; readonly reportHash: string;
  }>;
  readonly runtimeReportHash: string;
  readonly contentHash: string;
}
export interface ArtifactManifestResult { readonly manifest: ArtifactManifestV1; readonly bytes: Uint8Array; readonly objectKey: string; readonly outcome: "CREATED" | "REUSED"; }

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
const maximumManifestBytes = 4_194_304;
const credentialMarkerPattern = /(?:\bauthorization\b|\bbearer\b|\bapi[_-]?key\b|\bsecret\b|\btoken\b|\bsignature\b|\bx-amz(?:-|\b))/iu;
const sensitiveFieldNamePattern = /^(?:authorization|bearer(?:[_-]?token)?|api[_-]?key|secret|token|sig|signature|x-amz(?:-.+)?)$/iu;
const sensitiveQueryParameterPattern = /[?&](?:sig|signature|token|api[_-]?key|key)=[^&#]*/iu;
const windowsAbsolutePathPattern = /(?:^|[^A-Za-z0-9])[A-Za-z]:[\\/]/u;
const uncPathPattern = /(?:^|[\s:="'(])\\\\[^\\/]+[\\/][^\\/]+/u;
const posixHostPathPattern = /(?:^|[\s:="'(=])\/(?=[^\s/])/u;
const fileUriPattern = /\bfile:\/{2,3}(?:[A-Za-z]:[\\/]|\/|[^/\s]+\/)/iu;
const hostScratchPathPattern = /(?:^|[\\/])(?:scratch|temp)(?:[\\/]|$)/iu;
const rawMediaCommandPattern = /\b(?:ffmpeg|ffprobe)\s+-[A-Za-z]/iu;
const fail = (code: ArtifactManifestErrorCode, classification: ArtifactManifestErrorClassification, message: string, cause?: unknown): never => { throw new ArtifactManifestError(code, classification, message, cause); };
const compare = (a: string, b: string): -1 | 0 | 1 => a < b ? -1 : a > b ? 1 : 0;
const canonical = (value: Json): string => {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Canonical JSON numbers must be finite.");
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => compare(a, b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
};
const digest = (value: Json | Uint8Array): string => {
  const hash = createHash("sha256");
  if (value instanceof Uint8Array) hash.update(value);
  else hash.update(canonical(value), "utf8");
  return hash.digest("hex");
};
const sameCanonical = (left: unknown, right: unknown): boolean => canonical(left as Json) === canonical(right as Json);
const sameBytes = (left: Uint8Array, right: Uint8Array): boolean => left.byteLength === right.byteLength && left.every((value, index) => value === right[index]);
function deepFreeze<T>(value: T): T { if (value !== null && typeof value === "object" && !(value instanceof Uint8Array)) { for (const child of Object.values(value)) deepFreeze(child); Object.freeze(value); } return value; }
function isForbiddenManifestString(value: string): boolean {
  return credentialMarkerPattern.test(value)
    || sensitiveQueryParameterPattern.test(value)
    || windowsAbsolutePathPattern.test(value)
    || uncPathPattern.test(value)
    || posixHostPathPattern.test(value)
    || fileUriPattern.test(value)
    || hostScratchPathPattern.test(value)
    || rawMediaCommandPattern.test(value);
}
interface SafeScanState { nodes: number; approximateBytes: number; readonly active: WeakSet<object> }
function assertSafe(value: unknown, field: string, state: SafeScanState = { nodes: 0, approximateBytes: 0, active: new WeakSet<object>() }, depth = 0): asserts value is Json {
  state.nodes += 1; if (state.nodes > 100_000 || depth > 128) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} exceeds the safe JSON structural bound.`);
  if (value === null || typeof value === "boolean") { state.approximateBytes += 5; return; }
  if (typeof value === "string") { state.approximateBytes += Buffer.byteLength(value, "utf8") + 2; if (value.length > 4_096 || isForbiddenManifestString(value)) fail("ARTIFACT_MANIFEST_SECURITY_INVALID", "PERMANENT", `${field} contains sensitive or host-local material.`); if (state.approximateBytes > maximumManifestBytes) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} exceeds the safe JSON byte bound.`); return; }
  if (typeof value === "number") { state.approximateBytes += 32; if (!Number.isFinite(value)) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} contains a non-finite number.`); return; }
  if (typeof value !== "object" || value instanceof Uint8Array) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} is not safe JSON.`);
  const jsonValue = value as object;
  const proto = Object.getPrototypeOf(jsonValue); if (proto !== Object.prototype && proto !== Array.prototype && proto !== null) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} has a foreign prototype.`);
  if (state.active.has(jsonValue)) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} contains a cyclic reference.`); state.active.add(jsonValue);
  const keys = Reflect.ownKeys(jsonValue); const descriptors = Object.getOwnPropertyDescriptors(jsonValue);
  if (keys.some((key) => typeof key !== "string")) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} has symbol keys.`);
  const dataKeys = Array.isArray(value) ? (keys as string[]).filter((key) => key !== "length") : keys as string[];
  state.approximateBytes += dataKeys.length + 2;
  for (const key of dataKeys) { state.approximateBytes += Buffer.byteLength(key, "utf8") + 3; if (state.approximateBytes > maximumManifestBytes) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} exceeds the safe JSON byte bound.`); if (key.length > 256 || sensitiveFieldNamePattern.test(key)) fail("ARTIFACT_MANIFEST_SECURITY_INVALID", "PERMANENT", `${field} contains a sensitive or unbounded property name.`); const descriptor = descriptors[key]; if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} has non-data properties.`); const dataDescriptor = descriptor as PropertyDescriptor & { value: unknown }; assertSafe(dataDescriptor.value, `${field}.${key}`, state, depth + 1); }
  if (Array.isArray(value) && (keys.length !== value.length + 1 || keys.some((key, index) => index < value.length ? key !== String(index) : key !== "length"))) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} is not a dense array.`);
  state.active.delete(jsonValue);
}
export function assertArtifactManifestSafeJsonV1(value: unknown): asserts value is Json { assertSafe(value, "ArtifactManifestV1"); }

export function canonicalizeArtifactManifestAssetsV1(value: unknown): readonly Json[] {
  if (!Array.isArray(value) || Object.keys(value).length !== value.length) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Artifact Manifest assets must be a dense array.");
  const source = value as unknown[];
  const assets: Json[] = source.map((asset: unknown, index: number) => { assertSafe(asset, `ArtifactManifestV1.assets[${index}]`); return asset; });
  assets.sort((left, right) => compare(canonical(left), canonical(right)));
  if (assets.some((asset, index) => index > 0 && canonical(asset) === canonical(assets[index - 1]!))) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Artifact Manifest assets must not contain duplicates.");
  return deepFreeze(assets);
}

function assertCanonicalSerializationSafe(value: string): void {
  let parsed: unknown;
  try { parsed = JSON.parse(value); }
  catch (error) { return fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Artifact Manifest canonical serialization is not JSON.", error); }
  assertSafe(parsed, "ArtifactManifestV1.canonicalSerialization");
  if (canonical(parsed as Json) !== value) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Artifact Manifest serialization is not canonical.");
}

function exactObject(value: unknown, expectedKeys: readonly string[], field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} must be a plain exact-shape object.`);
  const record = value as object;
  const actual = Reflect.ownKeys(record);
  if (actual.some((key) => typeof key !== "string")) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} contains symbol properties.`);
  const keys = (actual as string[]).sort(compare); const wanted = [...expectedKeys].sort(compare);
  if (keys.length !== wanted.length || keys.some((key, index) => key !== wanted[index])) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} contains missing or foreign properties.`);
  const descriptors = Object.getOwnPropertyDescriptors(record);
  if (keys.some((key) => descriptors[key]?.enumerable !== true || !("value" in descriptors[key]!))) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", `${field} contains accessors or hidden properties.`);
  return value as Record<string, unknown>;
}

const audioMasterManifestKeys = Object.freeze([
  "schemaVersion", "artifactId", "workspaceId", "productionRunId", "workflowRunId", "stepRunId", "scriptVersionId", "scriptOutputHash", "generationKey", "voiceConfigVersion", "voiceConfigContentHash", "voiceProfileKey", "ssmlBuilderVersion", "ssmlHash", "inputCharacters", "billableCharacters", "providerRequestId", "providerAudioSha256", "audioQualityAssessmentId", "audioQualityAssessmentHash", "audioQualityPolicyId", "audioQualityPolicyVersion", "audioQualityPolicyHash", "audioQualityManifestSha256", "audioQualityDecision", "audioQualityRequiresReview", "normalizationMode", "objectKey", "mimeType", "encoding", "sizeBytes", "sha256", "durationMs", "sampleRateHertz", "channels", "bitsPerSample", "sampleFrames", "correlationId", "attemptNumber", "createdAt",
] as const);
const audioQualityManifestKeys = Object.freeze([
  "schemaVersion", "assessmentId", "assessmentSchemaVersion", "assessmentHash", "workspaceId", "generationId", "artifactId", "policyId", "policyVersion", "policyHash", "inputMeasurements", "outputMeasurements", "scriptEstimatedDurationMs", "normalizationApplied", "normalizationMode", "processorProof", "firstPass", "secondPass", "ruleResults", "decision", "requiresReview", "audioSha256", "audioSizeBytes", "audioDurationMs", "correlationId", "stepRunId", "attemptNumber", "createdAt",
] as const);

interface RehydratedAudioMasterAuthorityV1 {
  readonly reference: ArtifactManifestV1["audioMaster"];
  readonly narrativeTimingManifest: Readonly<{
    readonly schemaVersion: string;
    readonly sha256: string;
  }>;
}

function rehydrateAudioMasterAuthority(
  input: AudioMixNarrationV1,
  freeze: ReturnType<typeof rehydrateRenderPlanFreezeV1>,
  scriptVersion: ScriptVersion,
  narrativeTiming: NarrativeTiming,
): RehydratedAudioMasterAuthorityV1 {
  const root = exactObject(input, ["generation", "manifest", "artifact", "assessment", "bytes"], "Audio Master authority");
  const generation = exactObject(root.generation, ["id", "workspaceId", "artifactId", "generationKey", "stepRunId", "correlationId", "attemptNumber", "status", "leaseOwner", "leaseExpiresAt", "version", "invalidCode", "manifestSha256", "readyAt"], "Audio Master generation");
  const manifest = exactObject(root.manifest, audioMasterManifestKeys, "Audio Master manifest");
  const artifact = exactObject(root.artifact, ["id", "objectKey", "sizeBytes", "sha256", "durationMs"], "Audio Master artifact");
  const assessment = exactObject(root.assessment, ["assessmentId", "schemaVersion", "workspaceId", "generationId", "artifactId", "policyId", "policyVersion", "policyHash", "assessmentHash", "decision", "requiresReview", "status", "inputMeasurements", "outputMeasurements", "scriptEstimatedDurationMs", "normalizationApplied", "ruleResults", "manifestSchemaVersion", "manifest", "manifestSha256"], "Audio Master quality assessment");
  exactObject(assessment.manifest, audioQualityManifestKeys, "Audio Master quality manifest");
  if (!(root.bytes instanceof Uint8Array)) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Audio Master bytes are required.");
  const audioBytes = root.bytes as Uint8Array;
  let preparedMaster: ReturnType<typeof prepareAudioMasterManifest>; let preparedQuality: ReturnType<typeof prepareAudioQualityManifest>; let inspectedWav: ReturnType<typeof inspectPcmS16leWav>;
  try {
    const { schemaVersion: _masterSchema, ...masterInput } = manifest;
    preparedMaster = prepareAudioMasterManifest(masterInput as never);
    const { schemaVersion: _qualitySchema, ...qualityInput } = assessment.manifest as Record<string, unknown>;
    preparedQuality = prepareAudioQualityManifest(qualityInput as never);
    inspectedWav = inspectPcmS16leWav({ bytes: audioBytes, expectedSampleRateHertz: 24_000, expectedChannels: 1 });
  } catch (error) {
    return fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Audio Master manifests cannot be rehydrated.", error);
  }
  if (!sameCanonical(preparedMaster.manifest, manifest) || !sameCanonical(preparedQuality.manifest, assessment.manifest)) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Audio Master manifests are not canonical.");
  let approvedScript: ReturnType<typeof createApprovedScriptForAudio>;
  let preparedSsml: ReturnType<typeof buildAudioMasterSsml>;
  let preparedTiming: ReturnType<typeof prepareNarrativeTiming>;
  try {
    approvedScript = createApprovedScriptForAudio({
      id: scriptVersion.id,
      workspaceId: freeze.workspaceId,
      outputHash: scriptVersion.outputHash,
      language: officialFrenchMvpVoiceConfigV1.languageCode,
      scriptText: scriptVersion.scriptText,
      estimatedDurationMs: scriptVersion.estimatedDurationMs,
      units: scriptVersion.units.map((unit) => ({
        id: unit.id,
        position: unit.position,
        unitType: unit.unitType,
        text: unit.text,
      })),
    });
    preparedSsml = buildAudioMasterSsml({
      scriptVersion: approvedScript,
      voiceConfig: officialFrenchMvpVoiceConfigV1,
      maxInputCharacters: manifest.inputCharacters as number,
      ...(typeof generation.generationKey === "string" && generation.generationKey.startsWith(productionScopedAudioMasterKeyPrefix)
        ? {productionRunId:freeze.productionRunId} : {}),
    });
    const timepoints = narrativeTiming.provenance === "PROVIDER_MARKS"
      ? narrativeTiming.units.map((unit) => ({ markName: unit.markName, timeMs: unit.providerTimeMs as number }))
      : [];
    preparedTiming = prepareNarrativeTiming({
      timingId: narrativeTiming.timingId,
      workspaceId: freeze.workspaceId,
      generationId: generation.id as string,
      artifactId: artifact.id as string,
      script: approvedScript,
      preparedSsml,
      timepoints,
      audioDurationMs: artifact.durationMs as number,
      correlationId: manifest.correlationId as string,
      stepRunId: manifest.stepRunId as string,
      attemptNumber: manifest.attemptNumber as number,
      createdAt: narrativeTiming.createdAt,
    });
  } catch (error) {
    return fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Audio Master SSML or NarrativeTiming provenance cannot be independently derived.", error);
  }
  const planAudio = freeze.frozenRenderPlan.audioMaster;
  const planTiming = freeze.frozenRenderPlan.narrativeTiming;
  if (
    generation.status !== "READY" || generation.workspaceId !== freeze.workspaceId || generation.id !== planAudio.generationId || generation.artifactId !== planAudio.artifactId || generation.generationKey !== manifest.generationKey || generation.stepRunId !== manifest.stepRunId || generation.correlationId !== manifest.correlationId || generation.attemptNumber !== manifest.attemptNumber || generation.manifestSha256 !== preparedMaster.sha256 || !Number.isSafeInteger(generation.version) || (generation.version as number) < 1 || generation.leaseOwner !== null || generation.leaseExpiresAt !== null || generation.invalidCode !== null || !(generation.readyAt instanceof Date) || !Number.isFinite(generation.readyAt.getTime()) ||
    artifact.id !== planAudio.artifactId || artifact.id !== manifest.artifactId || artifact.objectKey !== manifest.objectKey || normalizeObjectStorageKey(artifact.objectKey as string) !== artifact.objectKey || artifact.objectKey !== ["workspaces", freeze.workspaceId, "productions", freeze.productionRunId, "audio-masters", `${String(artifact.id)}.wav`].join("/") || artifact.sizeBytes !== inspectedWav.sizeBytes || artifact.sizeBytes !== manifest.sizeBytes || artifact.sha256 !== inspectedWav.sha256 || artifact.sha256 !== planAudio.artifactSha256 || artifact.sha256 !== manifest.sha256 || artifact.durationMs !== inspectedWav.durationMs || artifact.durationMs !== planAudio.durationMs || artifact.durationMs !== manifest.durationMs ||
    manifest.workspaceId !== freeze.workspaceId || manifest.productionRunId !== freeze.productionRunId || manifest.scriptVersionId !== scriptVersion.id || manifest.scriptOutputHash !== scriptVersion.outputHash || manifest.voiceConfigVersion !== officialFrenchMvpVoiceConfigV1.version || manifest.voiceConfigContentHash !== officialFrenchMvpVoiceConfigV1.contentHash || manifest.voiceProfileKey !== officialFrenchMvpVoiceConfigV1.profileKey || manifest.ssmlBuilderVersion !== preparedSsml.builderVersion || manifest.ssmlHash !== preparedSsml.ssmlHash || manifest.inputCharacters !== preparedSsml.inputCharacters || manifest.generationKey !== preparedSsml.generationKey || manifest.audioQualityAssessmentId !== assessment.assessmentId || manifest.audioQualityAssessmentHash !== assessment.assessmentHash || manifest.audioQualityPolicyId !== assessment.policyId || manifest.audioQualityPolicyVersion !== assessment.policyVersion || manifest.audioQualityPolicyHash !== assessment.policyHash || manifest.audioQualityManifestSha256 !== preparedQuality.sha256 || manifest.audioQualityDecision !== assessment.decision || manifest.audioQualityRequiresReview !== assessment.requiresReview || manifest.normalizationMode !== preparedQuality.manifest.normalizationMode || manifest.mimeType !== inspectedWav.mimeType || manifest.encoding !== inspectedWav.encoding || manifest.sizeBytes !== inspectedWav.sizeBytes || manifest.sha256 !== inspectedWav.sha256 || manifest.durationMs !== inspectedWav.durationMs || manifest.sampleRateHertz !== inspectedWav.sampleRateHertz || manifest.channels !== inspectedWav.channels || manifest.bitsPerSample !== inspectedWav.bitsPerSample || manifest.sampleFrames !== inspectedWav.sampleFrames ||
    assessment.status !== "READY" || assessment.workspaceId !== freeze.workspaceId || assessment.generationId !== generation.id || assessment.artifactId !== artifact.id || assessment.manifestSchemaVersion !== preparedQuality.manifest.schemaVersion || assessment.assessmentId !== (assessment.manifest as Record<string, unknown>).assessmentId || assessment.schemaVersion !== (assessment.manifest as Record<string, unknown>).assessmentSchemaVersion || assessment.assessmentHash !== (assessment.manifest as Record<string, unknown>).assessmentHash || assessment.workspaceId !== (assessment.manifest as Record<string, unknown>).workspaceId || assessment.generationId !== (assessment.manifest as Record<string, unknown>).generationId || assessment.artifactId !== (assessment.manifest as Record<string, unknown>).artifactId || assessment.policyId !== (assessment.manifest as Record<string, unknown>).policyId || assessment.policyVersion !== (assessment.manifest as Record<string, unknown>).policyVersion || assessment.policyHash !== (assessment.manifest as Record<string, unknown>).policyHash || !sameCanonical(assessment.inputMeasurements, (assessment.manifest as Record<string, unknown>).inputMeasurements) || !sameCanonical(assessment.outputMeasurements, (assessment.manifest as Record<string, unknown>).outputMeasurements) || assessment.scriptEstimatedDurationMs !== scriptVersion.estimatedDurationMs || assessment.scriptEstimatedDurationMs !== (assessment.manifest as Record<string, unknown>).scriptEstimatedDurationMs || assessment.normalizationApplied !== (assessment.manifest as Record<string, unknown>).normalizationApplied || !sameCanonical(assessment.ruleResults, (assessment.manifest as Record<string, unknown>).ruleResults) || assessment.decision !== (assessment.manifest as Record<string, unknown>).decision || assessment.requiresReview !== (assessment.manifest as Record<string, unknown>).requiresReview || (assessment.decision !== "PASS" && assessment.decision !== "WARNING") || (assessment.manifest as Record<string, unknown>).audioSha256 !== artifact.sha256 || (assessment.manifest as Record<string, unknown>).audioSizeBytes !== artifact.sizeBytes || (assessment.manifest as Record<string, unknown>).audioDurationMs !== artifact.durationMs || (assessment.manifest as Record<string, unknown>).stepRunId !== manifest.stepRunId || (assessment.manifest as Record<string, unknown>).correlationId !== manifest.correlationId || (assessment.manifest as Record<string, unknown>).attemptNumber !== manifest.attemptNumber || assessment.manifestSha256 !== preparedQuality.sha256 ||
    narrativeTiming.status !== "READY" || narrativeTiming.workspaceId !== freeze.workspaceId || narrativeTiming.generationId !== generation.id || narrativeTiming.artifactId !== artifact.id || narrativeTiming.scriptVersionId !== scriptVersion.id || narrativeTiming.schemaVersion !== narrativeTimingSchemaVersion || narrativeTiming.mapperVersion !== narrativeTimingMapperVersion || narrativeTiming.estimationAlgorithmVersion !== narrativeTimingEstimationAlgorithmVersion || narrativeTiming.ssmlBuilderVersion !== preparedSsml.builderVersion || narrativeTiming.provenance !== preparedTiming.timing.provenance || narrativeTiming.unitCount !== preparedTiming.timing.unitCount || !sameCanonical(narrativeTiming.units, preparedTiming.timing.units) || narrativeTiming.timingHash !== preparedTiming.timing.timingHash || narrativeTiming.timingId !== planTiming.timingId || narrativeTiming.timingHash !== planTiming.timingHash || narrativeTiming.audioDurationMs !== artifact.durationMs
  ) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Audio Master is not the exact READY authority referenced by the RenderPlan.");
  return deepFreeze({
    reference: {
      generationId: generation.id as string,
      generationKey: generation.generationKey as string,
      generationVersion: generation.version as number,
      status: "READY" as const,
      artifactId: artifact.id as string,
      artifactObjectKey: artifact.objectKey as string,
      artifactSha256: artifact.sha256 as string,
      artifactBytes: artifact.sizeBytes as number,
      durationMs: artifact.durationMs as number,
      manifestSchemaVersion: manifest.schemaVersion as string,
      manifestSha256: preparedMaster.sha256,
      qualityAssessmentSchemaVersion: assessment.schemaVersion as string,
      qualityAssessmentId: assessment.assessmentId as string,
      qualityAssessmentHash: assessment.assessmentHash as string,
      qualityAssessmentStatus: "READY" as const,
      qualityDecision: assessment.decision as "PASS" | "WARNING",
      qualityManifestSchemaVersion: preparedQuality.manifest.schemaVersion,
      qualityManifestSha256: preparedQuality.sha256,
      qualityPolicyId: assessment.policyId as string,
      qualityPolicyVersion: assessment.policyVersion as string,
      qualityPolicyContentHash: assessment.policyHash as string,
    },
    narrativeTimingManifest: {
      schemaVersion: preparedTiming.manifest.schemaVersion,
      sha256: preparedTiming.manifestSha256,
    },
  });
}

type SegmentAssetSourceV1 = Extract<SegmentRenderRequestV1["source"], { readonly kind: "ASSET" }>;

/** Internal S9-007 cross-binding helper; deliberately not exported by the package API. */
export function artifactManifestSegmentAssetMatchesFreezeV1(
  source: SegmentAssetSourceV1,
  asset: RenderPlanFreezeAssetV1,
): boolean {
  const derivative = asset.derivative;
  return source.assetId === asset.assetId
    && source.assetVersionId === asset.assetVersionId
    && source.assetSha256 === asset.assetSha256
    && source.rightsDecisionId === asset.rightsDecision.decisionId
    && source.rightsDecisionHash === asset.rightsDecision.decisionHash
    && source.derivativeIdentity === (derivative?.derivativeIdentity ?? null)
    && source.derivativeContentHash === (derivative?.contentHash ?? null)
    && source.parentAssetVersionId === (derivative?.parentAssetVersionId ?? null)
    && source.parentAssetSha256 === (derivative?.parentAssetSha256 ?? null);
}

function rehydrateSegments(
  input: readonly VideoConcatSegmentV1[],
  freeze: ReturnType<typeof rehydrateRenderPlanFreezeV1>,
  report: ReturnType<typeof rehydrateRenderPlanValidationReportV1>,
  video: VideoMasterManifestV1,
  runtime: AudioMixManifestV1["identityContent"]["runtime"],
): ArtifactManifestV1["segments"] {
  if (!Array.isArray(input) || input.length !== freeze.frozenRenderPlan.scenes.length || Object.keys(input).length !== input.length) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Artifact Manifest requires exactly one dense Segment authority per frozen scene.");
  const byScene = new Map<string, Readonly<{ readonly request: ReturnType<typeof rehydrateSegmentRenderRequestV1>; readonly result: ReturnType<typeof rehydrateSegmentRenderResultV1>; readonly bytes: Uint8Array }>>();
  for (const candidate of input) {
    let request: ReturnType<typeof rehydrateSegmentRenderRequestV1>; let result: ReturnType<typeof rehydrateSegmentRenderResultV1>;
    try {
      request = rehydrateSegmentRenderRequestV1(candidate.request);
      result = rehydrateSegmentRenderResultV1(candidate.result);
    } catch (error) {
      return fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "A Segment authority cannot be rehydrated.", error);
    }
    if (!(candidate.bytes instanceof Uint8Array) || byScene.has(request.scene.sceneId)) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Segment authorities require unique scenes and exact bytes.");
    let expectedManifest;
    try { expectedManifest = prepareSegmentManifestV1(request, { bytes: candidate.bytes, media: result.manifest.media }, result.manifest.reusedFrom); }
    catch (error) { return fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Segment bytes or media proof diverges.", error); }
    if (result.renderIdentity !== request.renderIdentity || !sameCanonical(result.manifest, expectedManifest) || result.manifest.outputSha256 !== digest(candidate.bytes) || !sameCanonical(request.runtime, runtime)) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Segment result, bytes, request, or runtime diverges.");
    byScene.set(request.scene.sceneId, deepFreeze({ request, result, bytes: Uint8Array.from(candidate.bytes) }));
  }
  const ordered = freeze.frozenRenderPlan.scenes.map((scene) => {
    const segment = byScene.get(scene.sceneId);
    if (segment === undefined) return fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "A frozen scene has no Segment authority.");
    const request = segment.request; const manifest = segment.result.manifest;
    const selection = freeze.sceneSelections.find((value) => value.sceneId === scene.sceneId);
    const frozenAsset = selection?.outcome === "ASSET"
      ? freeze.assets.find((asset) => asset.sceneId === scene.sceneId && asset.assetVersionId === selection.asset?.assetVersionId)
      : undefined;
    const sourceMatches = selection?.outcome === "TEMPLATE_ONLY"
      ? request.source.kind === "TEMPLATE_ONLY" && request.source.reasonCode === selection.reasonCode
      : selection?.outcome === "ASSET" && request.source.kind === "ASSET" && frozenAsset !== undefined && request.source.assetId === selection.asset?.assetId && request.source.assetVersionId === selection.asset?.assetVersionId && request.source.assetSha256 === selection.asset?.assetSha256 && request.source.rightsDecisionId === selection.asset?.rightsDecisionId && request.source.rightsDecisionHash === selection.asset?.rightsDecisionHash && artifactManifestSegmentAssetMatchesFreezeV1(request.source, frozenAsset);
    if (!sourceMatches || request.workspaceId !== freeze.workspaceId || request.channelProfileId !== freeze.channelProfileId || request.storyId !== freeze.storyId || request.renderPlanId !== freeze.renderPlanId || request.productionRunId !== freeze.productionRunId || request.freezeIdentity !== freeze.freezeIdentity || request.freezeContentHash !== freeze.freezeContentHash || request.validationReportContentHash !== report.contentHash || request.sourceRenderPlanContentHash !== freeze.sourceRenderPlanContentHash || request.frozenRenderPlanContentHash !== freeze.frozenRenderPlanContentHash || request.scene.position !== scene.position || request.scene.startMs !== scene.startMs || request.scene.endMs !== scene.endMs || request.scene.durationMs !== scene.durationMs || request.scene.layoutId !== scene.layoutId || request.templateVersionId !== freeze.frozenRenderPlan.templateVersion.templateVersionId || request.templateVersion !== freeze.frozenRenderPlan.templateVersion.templateVersion || request.templateContentHash !== freeze.frozenRenderPlan.templateVersion.contentHash || request.varietyPolicyVersion !== freeze.frozenRenderPlan.varietyPolicy.policyVersion || request.varietyPolicyHash !== freeze.frozenRenderPlan.varietyPolicy.policyHash || request.varietyReportContentHash !== freeze.varietyReportContentHash) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "A Segment request diverges from its exact frozen scene, source, template, or policy.");
    const masterSegment = video.identityContent.segments[scene.position - 1];
    if (masterSegment === undefined || masterSegment.sceneId !== scene.sceneId || masterSegment.position !== scene.position || masterSegment.frameCount !== manifest.media.frameCount || masterSegment.durationMs !== scene.durationMs || masterSegment.renderIdentity !== request.renderIdentity || masterSegment.manifestContentHash !== manifest.contentHash || masterSegment.outputSha256 !== manifest.outputSha256 || masterSegment.outputBytes !== manifest.outputBytes) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Video Master does not bind the exact ordered Segment authority.");
    return deepFreeze({ sceneId: scene.sceneId, position: scene.position, renderIdentity: request.renderIdentity, requestContentHash: manifest.requestContentHash, manifestContentHash: manifest.contentHash, outputSha256: manifest.outputSha256, outputBytes: manifest.outputBytes });
  });
  return deepFreeze(ordered);
}

export function artifactManifestObjectKeyV1(workspaceId: string, bundleIdentity: string): string {
  if (!/^artifact-manifest\.v1:[0-9a-f]{64}$/u.test(bundleIdentity)) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Artifact Manifest bundle identity is invalid.");
  const generation = bundleIdentity.slice("artifact-manifest.v1:".length);
  return normalizeObjectStorageKey(`workspaces/v1/${digest({ workspaceId })}/artifact-manifests/v1/${generation}/artifact-manifest.json`);
}

export function prepareArtifactManifestV1(input: CreateArtifactManifestInput): ArtifactManifestV1 {
  let freeze: ReturnType<typeof rehydrateRenderPlanFreezeV1>; let report: ReturnType<typeof rehydrateRenderPlanValidationReportV1>;
  let video: VideoMasterManifestV1; let audio: AudioMixManifestV1; let subtitle: SubtitleBurnManifestV1; let quality: ReturnType<typeof rehydrateFfprobeQualityReportV1>;
  let subtitleTrack: ReturnType<typeof createSubtitleTrackV1>; let audioMasterAuthority: RehydratedAudioMasterAuthorityV1;
  try {
    freeze = rehydrateRenderPlanFreezeV1(input.freeze); report = rehydrateRenderPlanValidationReportV1(input.validationReport);
    if (!(input.audioMix.bytes instanceof Uint8Array) || !(input.subtitleBurn.bytes instanceof Uint8Array)) throw new Error("Artifact bytes are required.");
    const videoInput = input.videoMaster.manifest as { identityContent?: unknown; outputSha256?: unknown; outputBytes?: unknown };
    video = rehydrateVideoMasterManifestV1(input.videoMaster.manifest, { identity: videoInput.identityContent as never, sha256: videoInput.outputSha256 as string, sizeBytes: videoInput.outputBytes as number });
    const audioInput = input.audioMix.manifest as { identityContent?: unknown };
    audio = rehydrateAudioMixManifestV1(input.audioMix.manifest, { identity: rehydrateAudioMixIdentityV1(audioInput.identityContent), bytes: input.audioMix.bytes });
    subtitle = rehydrateSubtitleBurnManifestV1(input.subtitleBurn.manifest); quality = rehydrateFfprobeQualityReportV1(input.qualityReport);
    subtitleTrack = createSubtitleTrackV1({ scriptVersion: input.scriptVersion, narrativeTiming: input.narrativeTiming, templateVersion: input.templateVersion });
    audioMasterAuthority = rehydrateAudioMasterAuthority(input.audioMaster, freeze, input.scriptVersion, input.narrativeTiming);
  } catch (error) { return fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Authoritative S9 evidence is malformed or cannot be rehydrated.", error); }
  if (!renderPlanFreezeMatchesPassReportV1(freeze, report) || report.contentHash !== video.identityContent.validationReportContentHash) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "RenderPlan freeze and PASS report diverge.");
  const plan = freeze.frozenRenderPlan;
  const audioMaster = audioMasterAuthority.reference;
  if (video.identityContent.workspaceId !== freeze.workspaceId || video.identityContent.channelProfileId !== freeze.channelProfileId || video.identityContent.renderPlanId !== freeze.renderPlanId || video.identityContent.freezeIdentity !== freeze.freezeIdentity || video.identityContent.freezeContentHash !== freeze.freezeContentHash || audio.identityContent.workspaceId !== freeze.workspaceId || audio.identityContent.channelProfileId !== freeze.channelProfileId || audio.identityContent.renderPlanId !== freeze.renderPlanId || subtitle.identity.workspaceId !== freeze.workspaceId || subtitle.identity.channelProfileId !== freeze.channelProfileId || subtitle.identity.renderPlanId !== freeze.renderPlanId) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Artifact workspace, channel, plan or freeze diverges.");
  const plannedScenes = plan.scenes.map((scene) => ({ sceneId: scene.sceneId, position: scene.position, durationMs: scene.durationMs }));
  const renderedScenes = video.identityContent.segments.map((segment) => ({ sceneId: segment.sceneId, position: segment.position, durationMs: segment.durationMs }));
  if (!sameCanonical(plannedScenes, renderedScenes)) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Video Master segments do not exactly cover the frozen RenderPlan scenes.");
  const timingUnits = input.narrativeTiming.units.map((unit) => ({ scriptUnitId: unit.scriptUnitId, position: unit.position, startMs: unit.startMs, endMs: unit.endMs }));
  const trackReference = { contentHash: subtitleTrack.contentHash, workspaceId: subtitleTrack.workspaceId, channelProfileId: subtitleTrack.channelProfileId, storyId: subtitleTrack.storyId, scriptVersionId: subtitleTrack.scriptVersionId, scriptVersionHash: subtitleTrack.scriptVersionHash, narrativeTimingId: subtitleTrack.narrativeTimingId, narrativeTimingHash: subtitleTrack.narrativeTimingHash, templateVersionId: subtitleTrack.templateVersionId, templateVersion: subtitleTrack.templateVersion, templateVersionHash: subtitleTrack.templateVersionHash, policyContentHash: subtitleTrack.policyContentHash };
  const subtitleAssBytes = new TextEncoder().encode(renderSubtitleTrackAssV1(subtitleTrack));
  const narration = audio.identityContent.narration;
  if (input.scriptVersion.id !== plan.scriptVersionId || input.scriptVersion.outputHash !== plan.scriptContentHash || input.scriptVersion.storyId !== freeze.storyId || input.narrativeTiming.timingId !== plan.narrativeTiming.timingId || input.narrativeTiming.timingHash !== plan.narrativeTiming.timingHash || input.narrativeTiming.scriptVersionId !== plan.narrativeTiming.scriptVersionId || input.narrativeTiming.generationId !== plan.narrativeTiming.generationId || input.narrativeTiming.artifactId !== plan.narrativeTiming.artifactId || input.narrativeTiming.audioDurationMs !== plan.narrativeTiming.durationMs || !sameCanonical(timingUnits, plan.narrativeTiming.units) || input.templateVersion.templateVersionId !== plan.templateVersion.templateVersionId || input.templateVersion.templateVersion !== plan.templateVersion.templateVersion || input.templateVersion.contentHash !== plan.templateVersion.contentHash || input.templateVersion.workspaceId !== freeze.workspaceId || input.templateVersion.channelProfileId !== freeze.channelProfileId ||
    audio.identityContent.renderPlanEvidence.freezeIdentity !== freeze.freezeIdentity || audio.identityContent.renderPlanEvidence.freezeContentHash !== freeze.freezeContentHash || audio.identityContent.renderPlanEvidence.sourceRenderPlanContentHash !== freeze.sourceRenderPlanContentHash || audio.identityContent.renderPlanEvidence.frozenRenderPlanContentHash !== freeze.frozenRenderPlanContentHash || audio.identityContent.renderPlanEvidence.validationReportContentHash !== report.contentHash || narration.generationId !== audioMaster.generationId || narration.generationKey !== audioMaster.generationKey || narration.generationVersion !== audioMaster.generationVersion || narration.generationStatus !== audioMaster.status || narration.manifestSchemaVersion !== audioMaster.manifestSchemaVersion || narration.manifestSha256 !== audioMaster.manifestSha256 || narration.artifactId !== audioMaster.artifactId || narration.artifactObjectKey !== audioMaster.artifactObjectKey || narration.artifactSha256 !== audioMaster.artifactSha256 || narration.artifactBytes !== audioMaster.artifactBytes || narration.durationMs !== audioMaster.durationMs || narration.assessmentId !== audioMaster.qualityAssessmentId || narration.assessmentHash !== audioMaster.qualityAssessmentHash || narration.assessmentStatus !== audioMaster.qualityAssessmentStatus || narration.assessmentDecision !== audioMaster.qualityDecision || narration.qualityManifestSha256 !== audioMaster.qualityManifestSha256 || narration.qualityPolicyId !== audioMaster.qualityPolicyId || narration.qualityPolicyVersion !== audioMaster.qualityPolicyVersion || narration.qualityPolicyHash !== audioMaster.qualityPolicyContentHash ||
    subtitle.identity.storyId !== freeze.storyId || subtitle.identity.renderPlanFreezeIdentity !== freeze.freezeIdentity || subtitle.identity.renderPlanFreezeHash !== freeze.freezeContentHash || subtitle.identity.validationReportHash !== report.contentHash || !sameCanonical(subtitle.subtitleTrack, trackReference) || subtitle.subtitleTrack.contentHash !== subtitle.identity.subtitleTrackHash || subtitle.subtitleTrack.policyContentHash !== subtitle.identity.policyContentHash || subtitle.assSha256 !== digest(subtitleAssBytes) || subtitle.assBytes !== subtitleAssBytes.byteLength) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Audio Master, ScriptVersion, NarrativeTiming, TemplateVersion, SubtitleTrack, ASS, or RenderPlan evidence diverges.");
  if (audio.identityContent.videoMaster.identity !== video.masterIdentity || audio.identityContent.videoMaster.manifestContentHash !== video.contentHash || audio.identityContent.videoMaster.outputSha256 !== video.outputSha256 || audio.identityContent.videoMaster.outputBytes !== video.outputBytes || subtitle.identity.videoMasterIdentity !== video.masterIdentity || subtitle.identity.videoMasterManifestHash !== video.contentHash || subtitle.identity.videoMasterSha256 !== video.outputSha256 || subtitle.identity.videoMasterBytes !== video.outputBytes || subtitle.outputSha256 !== quality.mediaSha256 || subtitle.outputBytes !== quality.mediaBytes || quality.verdict !== "PASS" || quality.runtimeReportHash !== subtitle.identity.runtimeReportHash) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "S9 artifact, QC media or runtime evidence diverges.");
  const expectedQualityPolicy = deriveSubtitleBurnQualityPolicyV1(subtitle);
  if (quality.workspaceId !== freeze.workspaceId || !sameCanonical(quality.policy, expectedQualityPolicy)) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "QC workspace or policy does not derive from the authoritative Subtitle Burn.");
  if (audio.outputSha256 !== digest(input.audioMix.bytes) || audio.outputBytes !== input.audioMix.bytes.byteLength || subtitle.outputSha256 !== digest(input.subtitleBurn.bytes) || subtitle.outputBytes !== input.subtitleBurn.bytes.byteLength || audio.identityContent.targetDurationMs !== plan.audioMaster.durationMs || video.media.durationMs !== plan.audioMaster.durationMs || subtitle.media.durationMs !== plan.audioMaster.durationMs) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Artifact bytes or authoritative duration diverges.");
  const runtimeReportHash = subtitle.identity.runtimeReportHash;
  if (video.identityContent.runtimeReportHash !== runtimeReportHash || audio.runtimeReportHash !== runtimeReportHash || quality.runtimeReportHash !== runtimeReportHash) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Runtime evidence diverges across the S9 graph.");
  const segments = rehydrateSegments(input.segments, freeze, report, video, audio.identityContent.runtime);
  const renderPlan = {
    workspaceId: freeze.workspaceId, channelProfileId: freeze.channelProfileId, storyId: freeze.storyId, productionRunId: freeze.productionRunId,
    renderPlanId: freeze.renderPlanId, version: freeze.renderPlanVersionNumber, sourceContentHash: freeze.sourceRenderPlanContentHash,
    contentHash: freeze.frozenRenderPlanContentHash, freezeIdentity: freeze.freezeIdentity, freezeContentHash: freeze.freezeContentHash,
    validationReportContentHash: report.contentHash,
    scriptVersionId: input.scriptVersion.id, scriptVersionNumber: input.scriptVersion.versionNumber, scriptContentHash: input.scriptVersion.outputHash,
    narrativeTimingId: input.narrativeTiming.timingId, narrativeTimingGenerationId: input.narrativeTiming.generationId,
    narrativeTimingArtifactId: input.narrativeTiming.artifactId, narrativeTimingSchemaVersion: input.narrativeTiming.schemaVersion,
    narrativeTimingMapperVersion: input.narrativeTiming.mapperVersion,
    narrativeTimingEstimationAlgorithmVersion: input.narrativeTiming.estimationAlgorithmVersion,
    narrativeTimingSsmlBuilderVersion: input.narrativeTiming.ssmlBuilderVersion,
    narrativeTimingManifestSchemaVersion: audioMasterAuthority.narrativeTimingManifest.schemaVersion,
    narrativeTimingManifestSha256: audioMasterAuthority.narrativeTimingManifest.sha256,
    narrativeTimingProvenance: input.narrativeTiming.provenance,
    narrativeTimingUnitCount: input.narrativeTiming.unitCount,
    narrativeTimingDurationMs: input.narrativeTiming.audioDurationMs, narrativeTimingHash: input.narrativeTiming.timingHash,
    templateSchemaVersion: input.templateVersion.schemaVersion, templateVersionId: input.templateVersion.templateVersionId,
    templateVersionNumber: input.templateVersion.versionNumber, templateVersion: input.templateVersion.templateVersion,
    templateVersionContentHash: input.templateVersion.contentHash,
  };
  const assets = canonicalizeArtifactManifestAssetsV1(freeze.assets);
  const videoKeys = videoMasterObjectKeysV1(video.identityContent); const audioKeys = audioMixObjectKeysV1(audio.identityContent); const subtitleKeys = subtitleBurnObjectKeysV1(subtitle.identity);
  const artifacts = [
    { role: "AUDIO_MIX" as const, identity: audio.mixIdentity, manifestContentHash: audio.contentHash, mediaObjectKey: audioKeys.media, manifestObjectKey: audioKeys.manifest, outputSha256: audio.outputSha256, outputBytes: audio.outputBytes, durationMs: audio.media.durationMs },
    { role: "SUBTITLE_BURN" as const, identity: subtitle.identity.identity, manifestContentHash: subtitle.contentHash, mediaObjectKey: subtitleKeys.media, manifestObjectKey: subtitleKeys.manifest, outputSha256: subtitle.outputSha256, outputBytes: subtitle.outputBytes, durationMs: subtitle.media.durationMs },
    { role: "VIDEO_MASTER" as const, identity: video.masterIdentity, manifestContentHash: video.contentHash, mediaObjectKey: videoKeys.media, manifestObjectKey: videoKeys.manifest, outputSha256: video.outputSha256, outputBytes: video.outputBytes, durationMs: video.media.durationMs },
  ].sort((left, right) => compare(left.role, right.role));
  const firstRequest = rehydrateSegmentRenderRequestV1(input.segments.find((segment) => segment.request.scene.position === 1)!.request);
  const mixPolicy = audio.identityContent.mixPolicy;
  const audioQualityPolicy = audio.identityContent.qualityPolicy;
  const ducking = audio.media.ducking;
  const audioMixQuality = audio.media.quality;
  const varietyPolicy = freeze.varietyReport.policy;
  if (
    varietyPolicy.policySchemaVersion !== approvedVarietyPolicyV1.schemaVersion || varietyPolicy.policyVersion !== approvedVarietyPolicyV1.policyVersion || varietyPolicy.policyHash !== approvedVarietyPolicyV1.contentHash || !sameCanonical(varietyPolicy.thresholds, approvedVarietyPolicyV1.thresholds) ||
    plan.varietyPolicy.policyVersion !== varietyPolicy.policyVersion || plan.varietyPolicy.policyHash !== varietyPolicy.policyHash || !sameCanonical(plan.varietyPolicy.thresholds, varietyPolicy.thresholds) ||
    firstRequest.renderProfileVersion !== officialVideoRenderProfileV1.profileVersion || firstRequest.renderProfileContentHash !== officialVideoRenderProfileV1.contentHash || video.identityContent.renderProfileContentHash !== officialVideoRenderProfileV1.contentHash ||
    firstRequest.segmentPolicyVersion !== officialSegmentRenderPolicyV1.policyVersion || firstRequest.segmentPolicyContentHash !== officialSegmentRenderPolicyV1.contentHash ||
    video.identityContent.concatPolicyContentHash !== officialVideoConcatPolicyV1.contentHash ||
    mixPolicy.schemaVersion !== officialAudioMixPolicyV1.schemaVersion || mixPolicy.policyVersion !== officialAudioMixPolicyV1.policyVersion || mixPolicy.contentHash !== officialAudioMixPolicyV1.contentHash || audio.mixPolicyContentHash !== officialAudioMixPolicyV1.contentHash ||
    audioQualityPolicy.schemaVersion !== officialNarrationAudioQualityPolicyV1.schemaVersion || audioQualityPolicy.policyId !== officialNarrationAudioQualityPolicyV1.policyId || audioQualityPolicy.policyVersion !== officialNarrationAudioQualityPolicyV1.policyVersion || audioQualityPolicy.contentHash !== officialNarrationAudioQualityPolicyV1.contentHash || audio.qualityPolicyContentHash !== officialNarrationAudioQualityPolicyV1.contentHash ||
    audioMixQuality.policyId !== audioQualityPolicy.policyId || audioMixQuality.policyVersion !== audioQualityPolicy.policyVersion || audioMixQuality.policyHash !== audioQualityPolicy.contentHash ||
    ducking.policyContentHash !== mixPolicy.contentHash || (ducking.verdict !== "PASS" && ducking.verdict !== "NOT_APPLICABLE") ||
    subtitleTrack.policyContentHash !== officialSubtitleRenderPolicyV1.contentHash || subtitle.identity.policyContentHash !== officialSubtitleRenderPolicyV1.contentHash || subtitle.font.fileSha256 !== officialSubtitleRenderPolicyV1.typography.fontFileSha256
  ) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "A published S9 profile, policy, quality, ducking, or font proof diverges from its rehydrated authority.");
  const duckingVerdict = ducking.verdict === "PASS" ? "PASS" as const : "NOT_APPLICABLE" as const;
  const policies = {
    variety: { schemaVersion: varietyPolicy.policySchemaVersion, policyVersion: varietyPolicy.policyVersion, contentHash: varietyPolicy.policyHash },
    videoRenderProfile: { schemaVersion: officialVideoRenderProfileV1.schemaVersion, profileVersion: firstRequest.renderProfileVersion, contentHash: firstRequest.renderProfileContentHash },
    segmentRender: { schemaVersion: officialSegmentRenderPolicyV1.schemaVersion, policyVersion: firstRequest.segmentPolicyVersion, contentHash: firstRequest.segmentPolicyContentHash },
    videoConcat: { schemaVersion: officialVideoConcatPolicyV1.schemaVersion, policyVersion: officialVideoConcatPolicyV1.policyVersion, contentHash: video.identityContent.concatPolicyContentHash },
    audioMix: { schemaVersion: mixPolicy.schemaVersion, policyVersion: mixPolicy.policyVersion, contentHash: mixPolicy.contentHash },
    audioQuality: { schemaVersion: audioQualityPolicy.schemaVersion, policyId: audioQualityPolicy.policyId, policyVersion: audioQualityPolicy.policyVersion, contentHash: audioQualityPolicy.contentHash },
    subtitleRender: { schemaVersion: officialSubtitleRenderPolicyV1.schemaVersion, policyVersion: officialSubtitleRenderPolicyV1.policyVersion, contentHash: subtitle.identity.policyContentHash },
    ffprobeQuality: { schemaVersion: quality.policy.schemaVersion, policyId: quality.policy.policyId, policyVersion: quality.policy.policyVersion, contentHash: quality.policy.contentHash },
  };
  const music = audio.identityContent.music === null ? null : {
    assetVersionSchemaVersion: audio.identityContent.music.assetVersion.schemaVersion,
    assetVersionId: audio.identityContent.music.assetVersion.assetVersionId,
    assetVersionContentHash: audio.identityContent.music.assetVersion.contentHash,
    rightsDecisionSchemaVersion: audio.identityContent.music.rightsDecision.schemaVersion,
    rightsDecisionId: audio.identityContent.music.rightsDecision.decisionId,
    rightsPolicyId: audio.identityContent.music.rightsDecision.policyId,
    rightsPolicyVersion: audio.identityContent.music.rightsDecision.policyVersion,
    rightsPolicyHash: audio.identityContent.music.rightsDecision.policyHash,
    rightsDecisionHash: audio.identityContent.music.rightsDecision.decisionHash,
  };
  const audioMixEvidence = {
    manifestSchemaVersion: audio.schemaVersion,
    identitySchemaVersion: audio.identityContent.schemaVersion,
    quality: {
      assessmentHash: audioMixQuality.assessmentHash,
      policyId: audioMixQuality.policyId,
      policyVersion: audioMixQuality.policyVersion,
      policyContentHash: audioMixQuality.policyHash,
      processorProof: {
        implementationVersion: audioMixQuality.processorProof.implementationVersion,
        commandPolicyVersion: audioMixQuality.processorProof.commandPolicyVersion,
        measurementStandard: audioMixQuality.processorProof.measurementStandard,
      },
      normalizationMode: audioMixQuality.normalizationMode,
      decision: audioMixQuality.decision,
      requiresReview: audioMixQuality.requiresReview,
    },
    ducking: { schemaVersion: ducking.schemaVersion, mode: ducking.mode, measurementMethod: ducking.measurementMethod, policyContentHash: ducking.policyContentHash, contentHash: ducking.contentHash, verdict: duckingVerdict },
    music,
    runtimeReportHash: audio.runtimeReportHash,
  };
  const subtitleEvidence = {
    manifestSchemaVersion: subtitle.schemaVersion,
    track: { schemaVersion: subtitleTrack.schemaVersion, contentHash: subtitleTrack.contentHash },
    policy: { schemaVersion: officialSubtitleRenderPolicyV1.schemaVersion, policyVersion: officialSubtitleRenderPolicyV1.policyVersion, contentHash: subtitle.identity.policyContentHash },
    template: { schemaVersion: input.templateVersion.schemaVersion, templateVersionId: input.templateVersion.templateVersionId, versionNumber: input.templateVersion.versionNumber, templateVersion: input.templateVersion.templateVersion, contentHash: input.templateVersion.contentHash },
    fontFileSha256: subtitle.font.fileSha256,
    assSha256: subtitle.assSha256,
    assBytes: subtitle.assBytes,
    runtimeReportHash: subtitle.identity.runtimeReportHash,
  };
  const qualityGates = quality.gates.map((gate) => {
    const verdict = gate.verdict === "PASS" ? "PASS" as const : fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "A QC gate diverges from the authoritative PASS report.");
    return { gateKey: gate.gateKey, gateVersion: gate.gateVersion, verdict, explanationCode: gate.explanationCode };
  });
  const qualityReference = {
    report: { schemaVersion: quality.schemaVersion, contentHash: quality.contentHash },
    policy: { schemaVersion: quality.policy.schemaVersion, policyId: quality.policy.policyId, policyVersion: quality.policy.policyVersion, contentHash: quality.policy.contentHash },
    gates: qualityGates,
    runtimeReportHash, mediaSha256: quality.mediaSha256, mediaBytes: quality.mediaBytes, verdict: "PASS" as const,
  };
  const identityContent = { schemaVersion: "artifact-manifest.v1" as const, renderPlan, audioMaster, assets, segments, artifacts, policies, audioMixEvidence, subtitleEvidence, quality: qualityReference, runtime: audio.identityContent.runtime, runtimeReportHash };
  const payload = { ...identityContent, bundleIdentity: "" as string };
  const bundleIdentity = `artifact-manifest.v1:${digest(identityContent as unknown as Json)}`;
  const unsigned = { ...payload, bundleIdentity }; const manifest = deepFreeze({ ...unsigned, contentHash: digest(unsigned as unknown as Json) }); assertSafe(manifest, "ArtifactManifestV1"); const serialized = canonical(manifest as unknown as Json); if (Buffer.byteLength(serialized, "utf8") > maximumManifestBytes) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Artifact Manifest exceeds its canonical size bound."); assertCanonicalSerializationSafe(serialized); return manifest;
}

/** Rehydration is deliberately proof-driven: a standalone hash is never authority. */
export function rehydrateArtifactManifestV1(value: unknown, input: CreateArtifactManifestInput): ArtifactManifestV1 {
  assertSafe(value, "ArtifactManifestV1");
  const serialized = canonical(value);
  if (Buffer.byteLength(serialized, "utf8") > maximumManifestBytes) fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Artifact Manifest exceeds its canonical size bound.");
  const expected = prepareArtifactManifestV1(input);
  if (serialized !== canonical(expected as unknown as Json)) {
    return fail("ARTIFACT_MANIFEST_EVIDENCE_INVALID", "PERMANENT", "Artifact manifest does not exactly rehydrate from authoritative S9 evidence.");
  }
  return expected;
}

export class CreateArtifactManifest {
  public constructor(private readonly storage: ArtifactManifestStorage) {}

  public async execute(input: CreateArtifactManifestInput): Promise<ArtifactManifestResult> {
    const manifest = prepareArtifactManifestV1(input);
    const bytesValue = new TextEncoder().encode(canonical(manifest as unknown as Json));
    const key = artifactManifestObjectKeyV1(manifest.renderPlan.workspaceId, manifest.bundleIdentity);
    const bytesSha256 = digest(bytesValue);
    const request = createObjectStoragePutIfAbsentRequest({
      objectKey: key,
      bytes: bytesValue,
      mimeType: "application/json",
      expectedSha256: bytesSha256,
      metadata: {
        "artifact-id": "artifact-manifest-v1",
        "generation-key": manifest.bundleIdentity,
        sha256: bytesSha256,
      },
    });

    if (await this.proveStoredManifest(key, manifest, bytesValue, request.sha256)) {
      return Object.freeze({ manifest, bytes: bytesValue, objectKey: key, outcome: "REUSED" as const });
    }

    let putOutcome: "CREATED" | "ALREADY_EXISTS" | "UNCERTAIN" = "UNCERTAIN";
    try {
      putOutcome = (await this.storage.putIfAbsent(request)).outcome;
    } catch {
      // A failed acknowledgement is not evidence that the immutable write failed.
    }

    if (!(await this.proveStoredManifest(key, manifest, bytesValue, request.sha256))) {
      return fail("ARTIFACT_MANIFEST_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Manifest is absent after promotion reconciliation.");
    }
    return Object.freeze({ manifest, bytes: bytesValue, objectKey: key, outcome: putOutcome === "CREATED" ? "CREATED" as const : "REUSED" as const });
  }

  private async proveStoredManifest(
    key: string,
    manifest: ArtifactManifestV1,
    expectedBytes: Uint8Array,
    expectedSha256: string,
  ): Promise<boolean> {
    let head: Awaited<ReturnType<ArtifactManifestStorage["head"]>>;
    try {
      head = await this.storage.head(key);
    } catch (error) {
      return fail("ARTIFACT_MANIFEST_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Manifest HEAD is uncertain.", error);
    }
    if (!head.exists) return false;

    const expectedObject = {
      objectKey: key,
      sizeBytes: expectedBytes.byteLength,
      sha256: expectedSha256,
      artifactId: "artifact-manifest-v1",
      generationKey: manifest.bundleIdentity,
    };
    if (head.object.mimeType !== "application/json" || !objectStorageObjectMatches(head.object, expectedObject)) {
      return fail("ARTIFACT_MANIFEST_OBJECT_DIVERGENT", "PERMANENT", "Stored manifest HEAD metadata diverges.");
    }

    let stored: Awaited<ReturnType<ArtifactManifestStorage["get"]>>;
    try {
      stored = await this.storage.get(key);
    } catch (error) {
      return fail("ARTIFACT_MANIFEST_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Manifest GET is uncertain.", error);
    }
    if (!(stored.bytes instanceof Uint8Array) || stored.object.mimeType !== "application/json" || !objectStorageObjectMatches(stored.object, expectedObject) || !sameBytes(stored.bytes, expectedBytes)) {
      return fail("ARTIFACT_MANIFEST_OBJECT_DIVERGENT", "PERMANENT", "Stored manifest object or bytes diverge.");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stored.bytes));
    } catch (error) {
      return fail("ARTIFACT_MANIFEST_OBJECT_DIVERGENT", "PERMANENT", "Stored manifest is malformed UTF-8 JSON.", error);
    }
    if (!sameCanonical(parsed, manifest)) {
      return fail("ARTIFACT_MANIFEST_OBJECT_DIVERGENT", "PERMANENT", "Stored manifest content diverges.");
    }
    return true;
  }
}
