import { createHash } from "node:crypto";

import {
  assertRightsDecisionAllowsUse,
  assessAudioQuality,
  createAudioMixIdentityV1,
  officialAudioMixPolicyV1,
  officialNarrationAudioQualityPolicyV1,
  rehydrateAudioMixIdentityV1,
  rehydrateAudioMixMusicAssetVersionV1,
  rehydrateRenderPlanFreezeV1,
  rehydrateRenderPlanValidationReportV1,
  rehydrateRightsDecisionV1,
  type AudioMixIdentityV1,
  type AudioMixMusicAssetVersionV1,
  type AudioQualityMeasurements,
  type AudioQualityRuleResult,
  type RenderPlanFreezeV1,
  type RenderPlanValidationReportV1,
  type RightsDecisionV1,
} from "@mediapilot/domain";

import {
  prepareAudioQualityManifest,
  type AudioQualityManifestV1,
} from "../audio-quality/audio-quality-manifest.js";
import type {
  AudioLoudnessPassEvidence,
  AudioProcessorProof,
} from "../audio-quality/audio-quality-processor.js";
import {
  prepareAudioMasterManifest,
  type AudioMasterManifestV1,
} from "../audio-master/audio-master-manifest.js";
import type {
  AudioMasterArtifactEvidenceRecord,
  AudioMasterGenerationRecord,
  AudioQualityAssessmentEvidenceRecord,
} from "../audio-master/audio-master.repository.js";
import {
  createObjectStoragePutIfAbsentRequest,
  normalizeObjectStorageKey,
  objectStorageObjectMatches,
  type ObjectStorage,
  type ObjectStorageObject,
} from "../object-storage/object-storage.js";
import {
  rehydrateVideoFfmpegRuntimeProofV1,
  renderPlanFreezeMatchesPassReportV1,
  type VideoFfmpegRuntimeProofV1,
} from "./segment-rendering.js";
import {
  rehydrateVideoMasterManifestV1,
  type VideoMasterManifestV1,
} from "./video-concatenation.js";

export const audioMixErrorCodes = Object.freeze([
  "AUDIO_MIX_EVIDENCE_INVALID",
  "AUDIO_MIX_NARRATION_INVALID",
  "AUDIO_MIX_MUSIC_INVALID",
  "AUDIO_MIX_PROCESS_UNAVAILABLE",
  "AUDIO_MIX_PROCESS_TIMEOUT",
  "AUDIO_MIX_PROCESS_CANCELLED",
  "AUDIO_MIX_PROCESS_FAILED",
  "AUDIO_MIX_OUTPUT_INVALID",
  "AUDIO_MIX_OBJECT_DIVERGENT",
  "AUDIO_MIX_RECONCILIATION_REQUIRED",
] as const);

export type AudioMixErrorCode = (typeof audioMixErrorCodes)[number];
export type AudioMixErrorClassification = "PERMANENT" | "TRANSIENT" | "RECONCILIATION_REQUIRED";

export class AudioMixError extends Error {
  public constructor(
    public readonly code: AudioMixErrorCode,
    public readonly classification: AudioMixErrorClassification,
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = "AudioMixError";
  }
}

export interface AudioMixNarrationV1 {
  readonly generation: AudioMasterGenerationRecord;
  readonly manifest: AudioMasterManifestV1;
  readonly artifact: AudioMasterArtifactEvidenceRecord;
  readonly assessment: AudioQualityAssessmentEvidenceRecord;
  readonly bytes: Uint8Array;
}

export interface AudioMixMusicV1 {
  readonly assetVersion: AudioMixMusicAssetVersionV1;
  readonly rightsDecision: RightsDecisionV1;
  readonly authorizedAt: string;
  readonly bytes: Uint8Array;
}

export interface AudioMixVideoMasterV1 {
  readonly manifest: VideoMasterManifestV1;
}

export interface AudioDuckingRmsWindowV1 {
  readonly startMs: number;
  readonly endMs: number;
  readonly baselineMusicRmsDbfs: number;
  readonly duckedMusicRmsDbfs: number;
  readonly narrationRmsDbfs: number;
}

export interface AudioDuckingReportV1 {
  readonly schemaVersion: "audio-ducking-report.v1";
  readonly mode: "NOT_APPLICABLE" | "MEASURED";
  readonly policyContentHash: string;
  readonly measurementMethod: "PCM_S16LE_BASELINE_DUCKED_SAME_WINDOWS";
  readonly beforeNarration: AudioDuckingRmsWindowV1 | null;
  readonly narrationRise: Readonly<{ readonly startMs: number; readonly endMs: number }> | null;
  readonly duringNarration: AudioDuckingRmsWindowV1 | null;
  readonly narrationEndMs: number | null;
  readonly afterNarration: AudioDuckingRmsWindowV1 | null;
  readonly preNarrationDeltaDb: number | null;
  readonly attenuationDb: number | null;
  readonly observedAttackMs: number | null;
  readonly observedReleaseMs: number | null;
  readonly returnDeltaDb: number | null;
  readonly verdict: "NOT_APPLICABLE" | "PASS" | "FAIL";
  readonly contentHash: string;
}

export interface AudioMixQualityEvidenceV1 {
  readonly inputMeasurements: AudioQualityMeasurements;
  readonly outputMeasurements: AudioQualityMeasurements;
  readonly processorProof: AudioProcessorProof;
  readonly normalizationMode: "TWO_PASS";
  readonly firstPass: AudioLoudnessPassEvidence;
  readonly secondPass: AudioLoudnessPassEvidence;
}

export interface AudioMixMediaV1 {
  readonly durationMs: number;
  readonly sampleFrames: number;
  readonly encoding: "WAV_PCM_S16LE";
  readonly sampleRateHertz: 24_000;
  readonly channels: 1;
  readonly bitsPerSample: 16;
  readonly channelLayout: "mono";
  readonly quality: Readonly<{
    readonly policyId: string;
    readonly policyVersion: string;
    readonly policyHash: string;
    readonly inputMeasurements: AudioQualityMeasurements;
    readonly outputMeasurements: AudioQualityMeasurements;
    readonly processorProof: AudioProcessorProof;
    readonly normalizationMode: "TWO_PASS";
    readonly firstPass: AudioLoudnessPassEvidence;
    readonly secondPass: AudioLoudnessPassEvidence;
    readonly assessmentHash: string;
    readonly ruleResults: readonly AudioQualityRuleResult[];
    readonly decision: "PASS" | "WARNING";
    readonly requiresReview: boolean;
  }>;
  readonly ducking: AudioDuckingReportV1;
}

export interface AudioMixer {
  mix(input: Readonly<{
    readonly identity: AudioMixIdentityV1;
    readonly narration: AudioMixNarrationV1;
    readonly music: AudioMixMusicV1 | null;
    readonly signal?: AbortSignal;
  }>): Promise<Readonly<{
    readonly bytes: Uint8Array;
    readonly quality: AudioMixQualityEvidenceV1;
    readonly ducking: AudioDuckingReportV1;
  }>>;
}

export interface AudioMixStorage extends ObjectStorage {
  get(objectKey: string): Promise<Readonly<{ readonly object: ObjectStorageObject; readonly bytes: Uint8Array }>>;
}

export interface MixAudioInput {
  readonly freeze: RenderPlanFreezeV1;
  readonly validationReport: RenderPlanValidationReportV1;
  readonly videoMaster: AudioMixVideoMasterV1;
  readonly narration: AudioMixNarrationV1;
  readonly music: AudioMixMusicV1 | null;
  readonly runtime: VideoFfmpegRuntimeProofV1;
  readonly signal?: AbortSignal;
}

export interface AudioMixManifestV1 {
  readonly schemaVersion: "audio-mix-manifest.v1";
  readonly mixIdentity: string;
  readonly identityContent: AudioMixIdentityV1;
  readonly outputSha256: string;
  readonly outputBytes: number;
  readonly media: AudioMixMediaV1;
  readonly mixPolicyContentHash: string;
  readonly qualityPolicyContentHash: string;
  readonly runtimeReportHash: string;
  readonly contentHash: string;
}

export interface MixedAudioV1 {
  readonly mixIdentity: AudioMixIdentityV1;
  readonly manifest: AudioMixManifestV1;
  readonly bytes: Uint8Array;
  readonly mediaObjectKey: string;
  readonly manifestObjectKey: string;
  readonly outcome: "CREATED" | "REUSED";
}

type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };
type JsonRecord = Record<string, unknown>;

function fail(code: AudioMixErrorCode, classification: AudioMixErrorClassification, message: string, cause?: unknown): never {
  throw new AudioMixError(code, classification, message, cause);
}

function hasCanonicalPcmDuration(sampleFrames: number, durationMs: number, sampleRateHertz: number): boolean {
  return Number.isSafeInteger(sampleFrames) && sampleFrames > 0 &&
    Number.isSafeInteger(durationMs) && durationMs > 0 &&
    Number.isSafeInteger(sampleRateHertz) && sampleRateHertz > 0 &&
    Math.ceil(sampleFrames * 1_000 / sampleRateHertz) === durationMs;
}
function compare(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonical(value: Canonical): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Canonical audio mix numbers must be finite.");
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([left], [right]) => compare(left, right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}

function sha(value: Canonical | Uint8Array): string {
  const digest = createHash("sha256");
  return value instanceof Uint8Array ? digest.update(value).digest("hex") : digest.update(canonical(value), "utf8").digest("hex");
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !(value instanceof Uint8Array) && !(value instanceof Date)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function isSha(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function safeJson(value: unknown, field: string, code: AudioMixErrorCode = "AUDIO_MIX_OBJECT_DIVERGENT"): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail(code, "PERMANENT", `${field} contains a non-finite number.`);
    return;
  }
  if (typeof value !== "object") fail(code, "PERMANENT", `${field} must be JSON data.`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) fail(code, "PERMANENT", `${field} has a foreign prototype.`);
  const keys = Reflect.ownKeys(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (keys.some((key) => typeof key !== "string")) fail(code, "PERMANENT", `${field} contains symbol properties.`);
  const dataKeys = Array.isArray(value) ? (keys as string[]).filter((key) => key !== "length") : keys as string[];
  for (const key of dataKeys) {
    const descriptor = descriptors[key];
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) fail(code, "PERMANENT", `${field}.${key} must be an enumerable data property.`);
    safeJson(descriptor.value, `${field}.${key}`, code);
  }
  if (Array.isArray(value) && (keys.length !== value.length + 1 || keys.some((key, index) => index < value.length ? key !== String(index) : key !== "length"))) fail(code, "PERMANENT", `${field} arrays must be dense.`);
}

function exact(value: unknown, expected: readonly string[], field: string, code: AudioMixErrorCode): JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail(code, "PERMANENT", `${field} must be an object.`);
  const actual = Object.keys(value).sort(compare);
  const wanted = [...expected].sort(compare);
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) fail(code, "PERMANENT", `${field} contains unknown or missing properties.`);
  return value as JsonRecord;
}

function sameCanonical(left: unknown, right: unknown): boolean {
  return canonical(left as Canonical) === canonical(right as Canonical);
}

const audioMasterManifestKeys = Object.freeze([
  "schemaVersion", "artifactId", "workspaceId", "productionRunId", "workflowRunId", "stepRunId", "scriptVersionId", "scriptOutputHash", "generationKey", "voiceConfigVersion", "voiceConfigContentHash", "voiceProfileKey", "ssmlBuilderVersion", "ssmlHash", "inputCharacters", "billableCharacters", "providerRequestId", "providerAudioSha256", "audioQualityAssessmentId", "audioQualityAssessmentHash", "audioQualityPolicyId", "audioQualityPolicyVersion", "audioQualityPolicyHash", "audioQualityManifestSha256", "audioQualityDecision", "audioQualityRequiresReview", "normalizationMode", "objectKey", "mimeType", "encoding", "sizeBytes", "sha256", "durationMs", "sampleRateHertz", "channels", "bitsPerSample", "sampleFrames", "correlationId", "attemptNumber", "createdAt",
] as const);

const audioQualityManifestKeys = Object.freeze([
  "schemaVersion", "assessmentId", "assessmentSchemaVersion", "assessmentHash", "workspaceId", "generationId", "artifactId", "policyId", "policyVersion", "policyHash", "inputMeasurements", "outputMeasurements", "scriptEstimatedDurationMs", "normalizationApplied", "normalizationMode", "processorProof", "firstPass", "secondPass", "ruleResults", "decision", "requiresReview", "audioSha256", "audioSizeBytes", "audioDurationMs", "correlationId", "stepRunId", "attemptNumber", "createdAt",
] as const);

function rehydrateNarration(input: AudioMixNarrationV1, freezeEvidence: RenderPlanFreezeV1): AudioMixNarrationV1 {
  if (input === null || typeof input !== "object" || Array.isArray(input)) fail("AUDIO_MIX_NARRATION_INVALID", "PERMANENT", "Narration evidence must be a complete Audio Master object.");
  const bytes = input.bytes;
  const generation = input.generation;
  const artifact = input.artifact;
  const assessment = input.assessment;
  if (generation === null || typeof generation !== "object" || artifact === null || typeof artifact !== "object" || assessment === null || typeof assessment !== "object") fail("AUDIO_MIX_NARRATION_INVALID", "PERMANENT", "Narration generation, Artifact, and assessment evidence are required.");
  safeJson(input.manifest, "Audio Master manifest", "AUDIO_MIX_NARRATION_INVALID");
  exact(input.manifest, audioMasterManifestKeys, "Audio Master manifest", "AUDIO_MIX_NARRATION_INVALID");
  safeJson(assessment.manifest, "Audio Quality manifest", "AUDIO_MIX_NARRATION_INVALID");
  exact(assessment.manifest, audioQualityManifestKeys, "Audio Quality manifest", "AUDIO_MIX_NARRATION_INVALID");
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > officialAudioMixPolicyV1.bounds.maximumInputBytes) fail("AUDIO_MIX_NARRATION_INVALID", "PERMANENT", "Narration bytes are absent or outside the published bound.");
  let preparedMaster: ReturnType<typeof prepareAudioMasterManifest>;
  let preparedQuality: ReturnType<typeof prepareAudioQualityManifest>;
  try {
    const { schemaVersion: _masterSchema, ...masterInput } = input.manifest;
    preparedMaster = prepareAudioMasterManifest(masterInput);
    const { schemaVersion: _qualitySchema, ...qualityInput } = assessment.manifest;
    preparedQuality = prepareAudioQualityManifest(qualityInput);
  } catch (error) {
    return fail("AUDIO_MIX_NARRATION_INVALID", "PERMANENT", "Audio Master or Audio Quality manifest cannot be rehydrated.", error);
  }
  if (!sameCanonical(preparedMaster.manifest, input.manifest) || !sameCanonical(preparedQuality.manifest, assessment.manifest)) fail("AUDIO_MIX_NARRATION_INVALID", "PERMANENT", "Audio Master evidence is not canonical.");
  const frozenAudio = freezeEvidence.frozenRenderPlan.audioMaster;
  const policy = officialNarrationAudioQualityPolicyV1;
  if (
    generation.status !== "READY" || generation.workspaceId !== freezeEvidence.workspaceId || generation.id !== frozenAudio.generationId || generation.artifactId !== frozenAudio.artifactId || generation.generationKey !== input.manifest.generationKey || generation.manifestSha256 !== preparedMaster.sha256 || generation.version < 1 ||
    artifact.id !== frozenAudio.artifactId || artifact.id !== input.manifest.artifactId || artifact.objectKey !== input.manifest.objectKey || artifact.sizeBytes !== bytes.byteLength || artifact.sizeBytes !== input.manifest.sizeBytes || artifact.sha256 !== sha(bytes) || artifact.sha256 !== frozenAudio.artifactSha256 || artifact.sha256 !== input.manifest.sha256 || artifact.durationMs !== frozenAudio.durationMs || artifact.durationMs !== input.manifest.durationMs ||
    input.manifest.workspaceId !== freezeEvidence.workspaceId || input.manifest.audioQualityAssessmentId !== assessment.assessmentId || input.manifest.audioQualityAssessmentHash !== assessment.assessmentHash || input.manifest.audioQualityPolicyId !== policy.policyId || input.manifest.audioQualityPolicyVersion !== policy.policyVersion || input.manifest.audioQualityPolicyHash !== policy.contentHash || input.manifest.audioQualityManifestSha256 !== preparedQuality.sha256 || input.manifest.audioQualityDecision !== assessment.decision || input.manifest.audioQualityRequiresReview !== assessment.requiresReview || input.manifest.mimeType !== "audio/wav" || input.manifest.encoding !== "WAV_PCM_S16LE" || input.manifest.sampleRateHertz !== 24_000 || input.manifest.channels !== 1 || input.manifest.bitsPerSample !== 16 || !hasCanonicalPcmDuration(input.manifest.sampleFrames, input.manifest.durationMs, input.manifest.sampleRateHertz) ||
    assessment.status !== "READY" || assessment.workspaceId !== freezeEvidence.workspaceId || assessment.generationId !== generation.id || assessment.artifactId !== artifact.id || assessment.policyId !== policy.policyId || assessment.policyVersion !== policy.policyVersion || assessment.policyHash !== policy.contentHash || assessment.assessmentHash !== assessment.manifest.assessmentHash || assessment.decision !== assessment.manifest.decision || assessment.requiresReview !== assessment.manifest.requiresReview || (assessment.decision !== "PASS" && assessment.decision !== "WARNING") || assessment.manifest.audioSha256 !== artifact.sha256 || assessment.manifest.audioSizeBytes !== artifact.sizeBytes || assessment.manifest.audioDurationMs !== artifact.durationMs || assessment.manifestSha256 !== preparedQuality.sha256
  ) fail("AUDIO_MIX_NARRATION_INVALID", "PERMANENT", "Narration is not the exact READY assessed Audio Master referenced by the immutable RenderPlan.");
  return freeze({ generation, manifest: preparedMaster.manifest, artifact, assessment: freeze({ ...assessment, manifest: preparedQuality.manifest }), bytes: Uint8Array.from(bytes) });
}

function rehydrateMusic(input: AudioMixMusicV1 | null, workspaceId: string, channelProfileId: string): AudioMixMusicV1 | null {
  if (input === null) return null;
  let assetVersion: AudioMixMusicAssetVersionV1;
  let rightsDecision: RightsDecisionV1;
  try {
    assetVersion = rehydrateAudioMixMusicAssetVersionV1(input.assetVersion);
    rightsDecision = rehydrateRightsDecisionV1(input.rightsDecision);
    assertRightsDecisionAllowsUse({
      decision: rightsDecision,
      assetVersionId: assetVersion.assetVersionId,
      workspaceId,
      channelProfileId,
      usePurpose: officialAudioMixPolicyV1.rights.usePurpose,
      useContext: {
        platform: officialAudioMixPolicyV1.rights.platform,
        territory: officialAudioMixPolicyV1.rights.territory,
        transformations: officialAudioMixPolicyV1.rights.transformations,
        attributionApplied: officialAudioMixPolicyV1.rights.attributionApplied,
      },
      at: input.authorizedAt,
    });
  } catch (error) {
    return fail("AUDIO_MIX_MUSIC_INVALID", "PERMANENT", "Music AssetVersion or RightsDecision evidence is invalid.", error);
  }
  if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength < 1 || input.bytes.byteLength > officialAudioMixPolicyV1.bounds.maximumInputBytes || assetVersion.asset.workspaceId !== workspaceId || assetVersion.asset.metadata.sizeBytes !== input.bytes.byteLength || assetVersion.asset.metadata.sha256 !== sha(input.bytes) || rightsDecision.assetId !== assetVersion.asset.id || rightsDecision.assetVersionId !== assetVersion.assetVersionId || rightsDecision.assetSha256 !== assetVersion.asset.metadata.sha256 || rightsDecision.workspaceId !== workspaceId || rightsDecision.channelProfileId !== channelProfileId || rightsDecision.decision !== "ALLOW") fail("AUDIO_MIX_MUSIC_INVALID", "PERMANENT", "Music is not the exact authorized Workspace AssetVersion.");
  return freeze({ assetVersion, rightsDecision, authorizedAt: input.authorizedAt, bytes: Uint8Array.from(input.bytes) });
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function window(value: unknown, targetDurationMs: number, field: string): AudioDuckingRmsWindowV1 {
  const root = exact(value, ["startMs", "endMs", "baselineMusicRmsDbfs", "duckedMusicRmsDbfs", "narrationRmsDbfs"], field, "AUDIO_MIX_OUTPUT_INVALID");
  if (!Number.isSafeInteger(root.startMs) || !Number.isSafeInteger(root.endMs) || (root.startMs as number) < 0 || (root.endMs as number) <= (root.startMs as number) || (root.endMs as number) > targetDurationMs || !finite(root.baselineMusicRmsDbfs) || !finite(root.duckedMusicRmsDbfs) || !finite(root.narrationRmsDbfs)) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", `${field} is outside the measured mix timeline.`);
  return freeze({ startMs: root.startMs as number, endMs: root.endMs as number, baselineMusicRmsDbfs: root.baselineMusicRmsDbfs, duckedMusicRmsDbfs: root.duckedMusicRmsDbfs, narrationRmsDbfs: root.narrationRmsDbfs });
}

export function prepareAudioDuckingReportV1(input: Omit<AudioDuckingReportV1, "schemaVersion" | "policyContentHash" | "measurementMethod" | "preNarrationDeltaDb" | "attenuationDb" | "returnDeltaDb" | "verdict" | "contentHash">, targetDurationMs: number): AudioDuckingReportV1 {
  const measured = input.mode === "MEASURED";
  let before: AudioDuckingRmsWindowV1 | null = null;
  let during: AudioDuckingRmsWindowV1 | null = null;
  let after: AudioDuckingRmsWindowV1 | null = null;
  let rise: Readonly<{ readonly startMs: number; readonly endMs: number }> | null = null;
  if (measured) {
    before = window(input.beforeNarration, targetDurationMs, "ducking.beforeNarration");
    during = window(input.duringNarration, targetDurationMs, "ducking.duringNarration");
    after = window(input.afterNarration, targetDurationMs, "ducking.afterNarration");
    const narrationEndMs = input.narrationEndMs;
    if (input.narrationRise === null || !Number.isSafeInteger(input.narrationRise.startMs) || !Number.isSafeInteger(input.narrationRise.endMs) || input.narrationRise.startMs < before.endMs || input.narrationRise.endMs <= input.narrationRise.startMs || input.narrationRise.endMs > during.startMs || narrationEndMs === null || !Number.isSafeInteger(narrationEndMs) || narrationEndMs < during.endMs || narrationEndMs > after.startMs) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Ducking narration transition windows are invalid.");
    rise = freeze({ startMs: input.narrationRise.startMs, endMs: input.narrationRise.endMs });
  }
  const p = officialAudioMixPolicyV1.ducking;
  const attack = measured && Number.isSafeInteger(input.observedAttackMs) ? input.observedAttackMs : null;
  const release = measured && Number.isSafeInteger(input.observedReleaseMs) ? input.observedReleaseMs : null;
  const preNarrationDelta = before === null ? null : Math.abs(before.baselineMusicRmsDbfs - before.duckedMusicRmsDbfs);
  const attenuation = during === null ? null : during.baselineMusicRmsDbfs - during.duckedMusicRmsDbfs;
  const returnDelta = after === null ? null : Math.abs(after.baselineMusicRmsDbfs - after.duckedMusicRmsDbfs);
  if (measured ? attack === null || release === null || attack < 0 || release < 0 : [input.beforeNarration, input.narrationRise, input.duringNarration, input.narrationEndMs, input.afterNarration, input.observedAttackMs, input.observedReleaseMs].some((value) => value !== null)) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Ducking measurements are incomplete or internally divergent.");
  const verdict = measured
    ? preNarrationDelta! <= p.returnToleranceDb && attenuation! >= p.minimumAttenuationDb && attack! <= p.maximumObservedAttackMs && release! <= p.maximumObservedReleaseMs && returnDelta! <= p.returnToleranceDb ? "PASS" as const : "FAIL" as const
    : "NOT_APPLICABLE" as const;
  const payload = freeze({
    schemaVersion: "audio-ducking-report.v1" as const,
    mode: input.mode,
    policyContentHash: officialAudioMixPolicyV1.contentHash,
    measurementMethod: "PCM_S16LE_BASELINE_DUCKED_SAME_WINDOWS" as const,
    beforeNarration: before,
    narrationRise: rise,
    duringNarration: during,
    narrationEndMs: measured ? input.narrationEndMs : null,
    afterNarration: after,
    preNarrationDeltaDb: preNarrationDelta,
    attenuationDb: attenuation,
    observedAttackMs: attack,
    observedReleaseMs: release,
    returnDeltaDb: returnDelta,
    verdict,
  });
  return freeze({ ...payload, contentHash: sha(payload as unknown as Canonical) });
}

export function rehydrateAudioDuckingReportV1(value: unknown, targetDurationMs: number): AudioDuckingReportV1 {
  safeJson(value, "AudioDuckingReportV1");
  const root = exact(value, ["schemaVersion", "mode", "policyContentHash", "measurementMethod", "beforeNarration", "narrationRise", "duringNarration", "narrationEndMs", "afterNarration", "preNarrationDeltaDb", "attenuationDb", "observedAttackMs", "observedReleaseMs", "returnDeltaDb", "verdict", "contentHash"], "AudioDuckingReportV1", "AUDIO_MIX_OUTPUT_INVALID");
  if (root.schemaVersion !== "audio-ducking-report.v1" || (root.mode !== "NOT_APPLICABLE" && root.mode !== "MEASURED") || root.policyContentHash !== officialAudioMixPolicyV1.contentHash || root.measurementMethod !== "PCM_S16LE_BASELINE_DUCKED_SAME_WINDOWS") fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Ducking report header is invalid.");
  const normalized = prepareAudioDuckingReportV1({
    mode: root.mode,
    beforeNarration: root.beforeNarration as AudioDuckingRmsWindowV1 | null,
    narrationRise: root.narrationRise as AudioDuckingReportV1["narrationRise"],
    duringNarration: root.duringNarration as AudioDuckingRmsWindowV1 | null,
    narrationEndMs: root.narrationEndMs as number | null,
    afterNarration: root.afterNarration as AudioDuckingRmsWindowV1 | null,
    observedAttackMs: root.observedAttackMs as number | null,
    observedReleaseMs: root.observedReleaseMs as number | null,
  }, targetDurationMs);
  if (root.verdict !== normalized.verdict || root.contentHash !== normalized.contentHash || !sameCanonical(value, normalized)) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Ducking report contentHash or calculated verdict diverges.");
  return normalized;
}

function passEvidence(value: AudioLoudnessPassEvidence, field: string): AudioLoudnessPassEvidence {
  if (![value.integratedLoudnessLufs, value.truePeakDbtp, value.loudnessRangeLu, value.thresholdLufs, value.targetOffsetLu].every(finite)) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", `${field} is not finite observed loudness evidence.`);
  return freeze({ ...value });
}

function prepareMedia(identity: AudioMixIdentityV1, quality: AudioMixQualityEvidenceV1, duckingValue: AudioDuckingReportV1, musicPresent: boolean): AudioMixMediaV1 {
  const policy = officialNarrationAudioQualityPolicyV1;
  const inputMeasurements = quality.inputMeasurements;
  const outputMeasurements = quality.outputMeasurements;
  let assessment: ReturnType<typeof assessAudioQuality>;
  try {
    assessment = assessAudioQuality({
      assessmentId: `audio-mix-quality:${identity.identity.slice("audio-mix.v1:".length)}`,
      workspaceId: identity.workspaceId,
      generationId: identity.identity,
      artifactId: identity.identity,
      policy,
      inputMeasurements,
      outputMeasurements,
      scriptEstimatedDurationMs: identity.targetDurationMs,
      normalizationApplied: true,
      createdAt: new Date(0),
    });
  } catch (error) {
    return fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Mixed output measurements are inconsistent or outside AudioQualityPolicyV1.", error);
  }
  const lra = outputMeasurements.loudnessRangeLu;
  if (
    quality.normalizationMode !== "TWO_PASS" || assessment.decision === "FAIL" ||
    outputMeasurements.durationMs !== identity.targetDurationMs || !hasCanonicalPcmDuration(outputMeasurements.sampleFrames, identity.targetDurationMs, 24_000) || outputMeasurements.entirelySilent || outputMeasurements.clippedSampleCount > officialAudioMixPolicyV1.qualityAcceptance.maximumClippedSampleCount ||
    outputMeasurements.leadingSilenceMs > policy.silence.leadingFailAboveMs || outputMeasurements.trailingSilenceMs > policy.silence.trailingFailAboveMs || Math.max(0, ...outputMeasurements.internalSilences.map((silence) => silence.durationMs)) > policy.silence.internalFailAboveMs ||
    lra === null || lra < officialAudioMixPolicyV1.qualityAcceptance.minimumLoudnessRangeLu || lra > officialAudioMixPolicyV1.qualityAcceptance.maximumLoudnessRangeLu
  ) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Mixed output fails the complete AudioQualityPolicyV1 and mix acceptance policy.");
  const decision = assessment.decision === "PASS" || assessment.decision === "WARNING"
    ? assessment.decision
    : fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Mixed output has a blocking AudioQuality decision.");
  const firstPass = passEvidence(quality.firstPass, "normalization first pass");
  const secondPass = passEvidence(quality.secondPass, "normalization second pass");
  if (
    outputMeasurements.integratedLoudnessLufs === null || outputMeasurements.truePeakDbtp === null ||
    Math.abs(secondPass.integratedLoudnessLufs - outputMeasurements.integratedLoudnessLufs) > officialAudioMixPolicyV1.qualityAcceptance.normalizationIntegratedToleranceLu ||
    Math.abs(secondPass.truePeakDbtp - outputMeasurements.truePeakDbtp) > officialAudioMixPolicyV1.qualityAcceptance.normalizationTruePeakToleranceDb ||
    Math.abs(secondPass.loudnessRangeLu - lra) > officialAudioMixPolicyV1.qualityAcceptance.normalizationLoudnessRangeToleranceLu
  ) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", `Final measured loudness diverges from the normalization evidence (second=${secondPass.integratedLoudnessLufs}/${secondPass.truePeakDbtp}/${secondPass.loudnessRangeLu}, measured=${outputMeasurements.integratedLoudnessLufs}/${outputMeasurements.truePeakDbtp}/${lra}).`);
  const ducking = rehydrateAudioDuckingReportV1(duckingValue, identity.targetDurationMs);
  if (musicPresent ? ducking.mode !== "MEASURED" || ducking.verdict !== "PASS" : ducking.mode !== "NOT_APPLICABLE" || ducking.verdict !== "NOT_APPLICABLE") fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Ducking report does not match the exact mix mode or policy verdict.");
  const processorProof = quality.processorProof;
  for (const value of [processorProof.implementationVersion, processorProof.commandPolicyVersion, processorProof.measurementStandard]) {
    if (typeof value !== "string" || value.trim() === "" || value !== value.trim() || value.length > 256) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Audio processor proof is invalid.");
  }
  return freeze({
    durationMs: identity.targetDurationMs,
    sampleFrames: outputMeasurements.sampleFrames,
    encoding: "WAV_PCM_S16LE" as const,
    sampleRateHertz: 24_000 as const,
    channels: 1 as const,
    bitsPerSample: 16 as const,
    channelLayout: "mono" as const,
    quality: freeze({
      policyId: policy.policyId,
      policyVersion: policy.policyVersion,
      policyHash: policy.contentHash,
      inputMeasurements,
      outputMeasurements,
      processorProof: freeze({ ...processorProof }),
      normalizationMode: "TWO_PASS" as const,
      firstPass,
      secondPass,
      assessmentHash: assessment.assessmentHash,
      ruleResults: assessment.ruleResults,
      decision,
      requiresReview: assessment.requiresReview,
    }),
    ducking,
  });
}

function rehydrateMedia(value: unknown, identity: AudioMixIdentityV1, musicPresent: boolean): AudioMixMediaV1 {
  safeJson(value, "AudioMixMediaV1");
  const root = exact(value, ["durationMs", "sampleFrames", "encoding", "sampleRateHertz", "channels", "bitsPerSample", "channelLayout", "quality", "ducking"], "AudioMixMediaV1", "AUDIO_MIX_OUTPUT_INVALID");
  const qualityRoot = exact(root.quality, ["policyId", "policyVersion", "policyHash", "inputMeasurements", "outputMeasurements", "processorProof", "normalizationMode", "firstPass", "secondPass", "assessmentHash", "ruleResults", "decision", "requiresReview"], "AudioMixMediaV1.quality", "AUDIO_MIX_OUTPUT_INVALID");
  const normalized = prepareMedia(identity, {
    inputMeasurements: qualityRoot.inputMeasurements as AudioQualityMeasurements,
    outputMeasurements: qualityRoot.outputMeasurements as AudioQualityMeasurements,
    processorProof: qualityRoot.processorProof as AudioProcessorProof,
    normalizationMode: qualityRoot.normalizationMode as "TWO_PASS",
    firstPass: qualityRoot.firstPass as AudioLoudnessPassEvidence,
    secondPass: qualityRoot.secondPass as AudioLoudnessPassEvidence,
  }, root.ducking as AudioDuckingReportV1, musicPresent);
  if (!sameCanonical(value, normalized)) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Audio mix media contains falsified quality, format, duration, or ducking evidence.");
  return normalized;
}

function prepareInput(input: MixAudioInput): Readonly<{ readonly identity: AudioMixIdentityV1; readonly narration: AudioMixNarrationV1; readonly music: AudioMixMusicV1 | null }> {
  let freezeEvidence: RenderPlanFreezeV1;
  let report: RenderPlanValidationReportV1;
  let runtime: VideoFfmpegRuntimeProofV1;
  let videoManifest: VideoMasterManifestV1;
  try {
    freezeEvidence = rehydrateRenderPlanFreezeV1(input.freeze);
    report = rehydrateRenderPlanValidationReportV1(input.validationReport);
    runtime = rehydrateVideoFfmpegRuntimeProofV1(input.runtime);
    const videoIdentity = input.videoMaster.manifest.identityContent;
    videoManifest = rehydrateVideoMasterManifestV1(input.videoMaster.manifest, {
      identity: videoIdentity,
      sha256: input.videoMaster.manifest.outputSha256,
      sizeBytes: input.videoMaster.manifest.outputBytes,
    });
  } catch (error) {
    return fail("AUDIO_MIX_EVIDENCE_INVALID", "PERMANENT", "RenderPlan, runtime, or Video Master evidence is not canonical.", error);
  }
  if (!renderPlanFreezeMatchesPassReportV1(freezeEvidence, report) || videoManifest.identityContent.workspaceId !== freezeEvidence.workspaceId || videoManifest.identityContent.channelProfileId !== freezeEvidence.channelProfileId || videoManifest.identityContent.renderPlanId !== freezeEvidence.renderPlanId || videoManifest.identityContent.freezeIdentity !== freezeEvidence.freezeIdentity || videoManifest.identityContent.freezeContentHash !== freezeEvidence.freezeContentHash || videoManifest.identityContent.validationReportContentHash !== report.contentHash || videoManifest.identityContent.runtimeReportHash !== runtime.reportHash || videoManifest.media.audioStreamCount !== 0) fail("AUDIO_MIX_EVIDENCE_INVALID", "PERMANENT", "Video Master does not prove the exact PASS RenderPlan freeze and runtime.");
  const narration = rehydrateNarration(input.narration, freezeEvidence);
  const music = rehydrateMusic(input.music, freezeEvidence.workspaceId, freezeEvidence.channelProfileId);
  const targetDurationMs = freezeEvidence.frozenRenderPlan.audioMaster.durationMs;
  if (Math.abs(videoManifest.media.durationMs - targetDurationMs) > 1_000 / 30 || narration.artifact.durationMs !== targetDurationMs) fail("AUDIO_MIX_EVIDENCE_INVALID", "PERMANENT", "RenderPlan, silent Video Master, and Audio Master durations must align exactly.");
  const identity = createAudioMixIdentityV1({
    workspaceId: freezeEvidence.workspaceId,
    channelProfileId: freezeEvidence.channelProfileId,
    renderPlanId: freezeEvidence.renderPlanId,
    mode: music === null ? "NARRATION_ONLY" : "NARRATION_WITH_MUSIC",
    renderPlanEvidence: {
      freezeIdentity: freezeEvidence.freezeIdentity,
      freezeContentHash: freezeEvidence.freezeContentHash,
      sourceRenderPlanContentHash: freezeEvidence.sourceRenderPlanContentHash,
      frozenRenderPlanContentHash: freezeEvidence.frozenRenderPlanContentHash,
      validationReportContentHash: report.contentHash,
    },
    videoMaster: {
      identity: videoManifest.masterIdentity,
      manifestContentHash: videoManifest.contentHash,
      outputSha256: videoManifest.outputSha256,
      outputBytes: videoManifest.outputBytes,
      durationMs: videoManifest.media.durationMs,
      runtimeReportHash: videoManifest.identityContent.runtimeReportHash,
    },
    narration: {
      generationId: narration.generation.id,
      generationKey: narration.generation.generationKey,
      generationVersion: narration.generation.version,
      generationStatus: "READY",
      manifestSchemaVersion: narration.manifest.schemaVersion,
      manifestSha256: narration.generation.manifestSha256!,
      artifactId: narration.artifact.id,
      artifactObjectKey: narration.artifact.objectKey,
      artifactSha256: narration.artifact.sha256,
      artifactBytes: narration.artifact.sizeBytes,
      durationMs: narration.artifact.durationMs,
      assessmentId: narration.assessment.assessmentId,
      assessmentHash: narration.assessment.assessmentHash,
      assessmentStatus: "READY",
      assessmentDecision: narration.assessment.decision === "PASS" || narration.assessment.decision === "WARNING"
        ? narration.assessment.decision
        : fail("AUDIO_MIX_NARRATION_INVALID", "PERMANENT", "Narration assessment decision is not allowed."),
      qualityManifestSha256: narration.assessment.manifestSha256,
      qualityPolicyId: narration.assessment.policyId,
      qualityPolicyVersion: narration.assessment.policyVersion,
      qualityPolicyHash: narration.assessment.policyHash,
    },
    music: music === null ? null : { assetVersion: music.assetVersion, rightsDecision: music.rightsDecision, authorizedAt: music.authorizedAt },
    mixPolicy: officialAudioMixPolicyV1,
    qualityPolicy: officialNarrationAudioQualityPolicyV1,
    runtime,
    targetDurationMs,
    outputFormat: officialAudioMixPolicyV1.output,
  });
  return freeze({ identity, narration, music });
}

export function prepareAudioMixManifestV1(identityValue: AudioMixIdentityV1, output: Readonly<{ readonly bytes: Uint8Array; readonly quality: AudioMixQualityEvidenceV1; readonly ducking: AudioDuckingReportV1 }>): AudioMixManifestV1 {
  let identity: AudioMixIdentityV1;
  try { identity = rehydrateAudioMixIdentityV1(identityValue); }
  catch (error) { return fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Audio mix identity is invalid.", error); }
  if (!(output.bytes instanceof Uint8Array) || output.bytes.byteLength < 1 || output.bytes.byteLength > officialAudioMixPolicyV1.bounds.maximumOutputBytes) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Mixed bytes are absent or outside the published bound.");
  const media = prepareMedia(identity, output.quality, output.ducking, identity.music !== null);
  const payload = freeze({
    schemaVersion: "audio-mix-manifest.v1" as const,
    mixIdentity: identity.identity,
    identityContent: identity,
    outputSha256: sha(output.bytes),
    outputBytes: output.bytes.byteLength,
    media,
    mixPolicyContentHash: identity.mixPolicy.contentHash,
    qualityPolicyContentHash: identity.qualityPolicy.contentHash,
    runtimeReportHash: identity.runtime.reportHash,
  });
  return freeze({ ...payload, contentHash: sha(payload as unknown as Canonical) });
}

export function rehydrateAudioMixManifestV1(value: unknown, expected: Readonly<{ readonly identity: AudioMixIdentityV1; readonly bytes: Uint8Array }>): AudioMixManifestV1 {
  safeJson(value, "AudioMixManifestV1");
  const root = exact(value, ["schemaVersion", "mixIdentity", "identityContent", "outputSha256", "outputBytes", "media", "mixPolicyContentHash", "qualityPolicyContentHash", "runtimeReportHash", "contentHash"], "AudioMixManifestV1", "AUDIO_MIX_OBJECT_DIVERGENT");
  let identity: AudioMixIdentityV1;
  let identityContent: AudioMixIdentityV1;
  try { identity = rehydrateAudioMixIdentityV1(expected.identity); identityContent = rehydrateAudioMixIdentityV1(root.identityContent); }
  catch (error) { return fail("AUDIO_MIX_OBJECT_DIVERGENT", "PERMANENT", "Stored mix identityContent is invalid.", error); }
  if (!(expected.bytes instanceof Uint8Array) || root.schemaVersion !== "audio-mix-manifest.v1" || root.mixIdentity !== identity.identity || identityContent.identity !== identity.identity || !sameCanonical(identityContent, identity) || root.outputSha256 !== sha(expected.bytes) || root.outputBytes !== expected.bytes.byteLength || root.mixPolicyContentHash !== identity.mixPolicy.contentHash || root.qualityPolicyContentHash !== identity.qualityPolicy.contentHash || root.runtimeReportHash !== identity.runtime.reportHash || !isSha(root.contentHash)) fail("AUDIO_MIX_OBJECT_DIVERGENT", "PERMANENT", "Stored mix manifest does not bind the current identity, bytes, policies, and runtime.");
  let media: AudioMixMediaV1;
  try { media = rehydrateMedia(root.media, identity, identity.music !== null); }
  catch (error) { return fail("AUDIO_MIX_OBJECT_DIVERGENT", "PERMANENT", "Stored mix quality or ducking evidence is invalid.", error); }
  const payload = freeze({ schemaVersion: "audio-mix-manifest.v1" as const, mixIdentity: identity.identity, identityContent: identity, outputSha256: root.outputSha256, outputBytes: root.outputBytes, media, mixPolicyContentHash: identity.mixPolicy.contentHash, qualityPolicyContentHash: identity.qualityPolicy.contentHash, runtimeReportHash: identity.runtime.reportHash });
  const normalized = freeze({ ...payload, contentHash: sha(payload as unknown as Canonical) });
  if (root.contentHash !== normalized.contentHash || !sameCanonical(value, normalized)) fail("AUDIO_MIX_OBJECT_DIVERGENT", "PERMANENT", "Stored mix manifest contentHash or canonical content diverges.");
  return normalized;
}

export function audioMixObjectKeysV1(identityValue: AudioMixIdentityV1): Readonly<{ readonly media: string; readonly manifest: string }> {
  let identity: AudioMixIdentityV1;
  try { identity = rehydrateAudioMixIdentityV1(identityValue); }
  catch (error) { return fail("AUDIO_MIX_EVIDENCE_INVALID", "PERMANENT", "Audio mix Object Storage namespace cannot be derived.", error); }
  const namespace = sha({ workspaceId: identity.workspaceId, channelProfileId: identity.channelProfileId });
  const generation = identity.identity.slice("audio-mix.v1:".length);
  const prefix = `workspaces/v1/${namespace}/audio-mixes/v1/${generation}`;
  return freeze({ media: normalizeObjectStorageKey(`${prefix}/mix.wav`), manifest: normalizeObjectStorageKey(`${prefix}/mix-manifest.json`) });
}

function expectedObject(objectKey: string, bytes: Uint8Array, artifactId: string, generationKey: string, mimeType: string) {
  return freeze({ objectKey, sizeBytes: bytes.byteLength, sha256: sha(bytes), artifactId, generationKey, mimeType });
}

function assertObject(object: ObjectStorageObject, expected: ReturnType<typeof expectedObject>): void {
  if (object.mimeType !== expected.mimeType || !objectStorageObjectMatches(object, expected)) fail("AUDIO_MIX_OBJECT_DIVERGENT", "PERMANENT", "Stored mix object diverges from its immutable identity.");
}

export class MixNarrationAndMusic {
  private readonly inFlight = new Map<string, Promise<MixedAudioV1>>();

  public constructor(private readonly mixer: AudioMixer, private readonly storage: AudioMixStorage) {}

  public async execute(input: MixAudioInput): Promise<MixedAudioV1> {
    const current = prepareInput(input);
    const running = this.inFlight.get(current.identity.identity);
    if (running !== undefined) return await running;
    const operation = this.executePrepared(input, current);
    this.inFlight.set(current.identity.identity, operation);
    try { return await operation; }
    finally { if (this.inFlight.get(current.identity.identity) === operation) this.inFlight.delete(current.identity.identity); }
  }

  private async executePrepared(input: MixAudioInput, value: ReturnType<typeof prepareInput>): Promise<MixedAudioV1> {
    const keys = audioMixObjectKeysV1(value.identity);
    const hit = await this.readHit(value.identity, keys);
    if (hit !== null) return hit;
    let output: Awaited<ReturnType<AudioMixer["mix"]>>;
    try {
      output = await this.mixer.mix({ identity: value.identity, narration: value.narration, music: value.music, ...(input.signal === undefined ? {} : { signal: input.signal }) });
    } catch (error) {
      if (error instanceof AudioMixError) throw error;
      return fail("AUDIO_MIX_PROCESS_FAILED", "TRANSIENT", "Mixer failed before promotion.", error);
    }
    const manifest = prepareAudioMixManifestV1(value.identity, output);
    const mediaExpected = expectedObject(keys.media, output.bytes, "audio-mix-media-v1", value.identity.identity, "audio/wav");
    const manifestBytes = new TextEncoder().encode(canonical(manifest as unknown as Canonical));
    if (manifestBytes.byteLength > officialAudioMixPolicyV1.bounds.maximumManifestBytes) fail("AUDIO_MIX_OUTPUT_INVALID", "PERMANENT", "Audio mix manifest exceeds its published bound.");
    const manifestExpected = expectedObject(keys.manifest, manifestBytes, "audio-mix-manifest-v1", value.identity.identity, "application/json");
    const mediaOutcome = await this.put(createObjectStoragePutIfAbsentRequest({ objectKey: keys.media, bytes: output.bytes, mimeType: "audio/wav", expectedSha256: manifest.outputSha256, metadata: { "artifact-id": "audio-mix-media-v1", "generation-key": value.identity.identity, sha256: manifest.outputSha256 } }), mediaExpected);
    const manifestOutcome = await this.put(createObjectStoragePutIfAbsentRequest({ objectKey: keys.manifest, bytes: manifestBytes, mimeType: "application/json", expectedSha256: manifestExpected.sha256, metadata: { "artifact-id": "audio-mix-manifest-v1", "generation-key": value.identity.identity, sha256: manifestExpected.sha256 } }), manifestExpected);
    const verified = await this.readHit(value.identity, keys);
    if (verified === null) fail("AUDIO_MIX_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Mix promotion cannot be observed as a verified pair.");
    return freeze({ ...verified, outcome: mediaOutcome === "CREATED" && manifestOutcome === "CREATED" ? "CREATED" as const : "REUSED" as const });
  }

  private async head(key: string) {
    try { return await this.storage.head(key); }
    catch (error) { return fail("AUDIO_MIX_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Audio mix HEAD outcome is uncertain.", error); }
  }

  private async get(key: string) {
    try { return await this.storage.get(key); }
    catch (error) { return fail("AUDIO_MIX_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Audio mix GET outcome is uncertain.", error); }
  }

  private async put(request: ReturnType<typeof createObjectStoragePutIfAbsentRequest>, expected: ReturnType<typeof expectedObject>): Promise<"CREATED" | "ALREADY_EXISTS"> {
    let outcome: "CREATED" | "ALREADY_EXISTS" | "UNCERTAIN" = "UNCERTAIN";
    try { outcome = (await this.storage.putIfAbsent(request)).outcome; }
    catch { /* HEAD reconciliation below is authoritative. */ }
    const head = await this.head(request.objectKey);
    if (!head.exists) fail("AUDIO_MIX_RECONCILIATION_REQUIRED", "RECONCILIATION_REQUIRED", "Mix promotion is uncertain and absent after HEAD.");
    assertObject(head.object, expected);
    return outcome === "CREATED" ? "CREATED" : "ALREADY_EXISTS";
  }

  private async readHit(identity: AudioMixIdentityV1, keys: Readonly<{ readonly media: string; readonly manifest: string }>): Promise<MixedAudioV1 | null> {
    const [mediaHead, manifestHead] = await Promise.all([this.head(keys.media), this.head(keys.manifest)]);
    if (!mediaHead.exists || !manifestHead.exists) return null;
    const [media, stored] = await Promise.all([this.get(keys.media), this.get(keys.manifest)]);
    if (stored.bytes.byteLength < 1 || stored.bytes.byteLength > officialAudioMixPolicyV1.bounds.maximumManifestBytes) fail("AUDIO_MIX_OBJECT_DIVERGENT", "PERMANENT", "Stored audio mix manifest is outside its bounded size.");
    let parsed: unknown;
    try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stored.bytes)); }
    catch (error) { return fail("AUDIO_MIX_OBJECT_DIVERGENT", "PERMANENT", "Stored audio mix manifest is malformed UTF-8 JSON.", error); }
    const mediaBytes = Uint8Array.from(media.bytes);
    const manifest = rehydrateAudioMixManifestV1(parsed, { identity, bytes: mediaBytes });
    assertObject(mediaHead.object, expectedObject(keys.media, mediaBytes, "audio-mix-media-v1", identity.identity, "audio/wav"));
    assertObject(media.object, expectedObject(keys.media, mediaBytes, "audio-mix-media-v1", identity.identity, "audio/wav"));
    assertObject(manifestHead.object, expectedObject(keys.manifest, stored.bytes, "audio-mix-manifest-v1", identity.identity, "application/json"));
    assertObject(stored.object, expectedObject(keys.manifest, stored.bytes, "audio-mix-manifest-v1", identity.identity, "application/json"));
    return freeze({ mixIdentity: identity, manifest, bytes: mediaBytes, mediaObjectKey: keys.media, manifestObjectKey: keys.manifest, outcome: "REUSED" as const });
  }
}
