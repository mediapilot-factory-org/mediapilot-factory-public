import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { recordS9009ScenarioFragment } from "./s9-009-result-recorder.js";

import {
  createAudioMixIdentityV1,
  computeNarrativeTimingContentHashV1,
  createFfprobeQualityPolicyV1,
  createFfprobeQualityReportV1,
  createNarrativeTiming,
  createScriptVersion,
  createTemplateVersionV1,
  createVideoMasterIdentityV1,
  validateRenderPlanFreezeV1,
  type AudioMixIdentityV1,
  type FfprobeMediaObservationsV1,
  type FfprobeQualityPolicyV1,
  type FfprobeQualityReportV1,
  type NarrativeTiming,
  type ScriptVersion,
  type TemplateVersionV1,
  type VideoMasterIdentityV1,
} from "@mediapilot/domain";

import {
  ArtifactManifestError,
  CreateArtifactManifest,
  artifactManifestObjectKeyV1,
  assertArtifactManifestSafeJsonV1,
  prepareArtifactManifestV1,
  prepareAudioMasterManifest,
  prepareAudioMixManifestV1,
  prepareVideoMasterManifestV1,
  rehydrateArtifactManifestV1,
  type ArtifactManifestStorage,
  type ArtifactManifestV1,
  type AudioMixManifestV1,
  type CreateArtifactManifestInput,
  type ObjectStorageObject,
  type ObjectStoragePutIfAbsentRequest,
  type SubtitleBurnManifestV1,
  type VideoMasterManifestV1,
} from "../src/index.js";
import {
  artifactManifestSegmentAssetMatchesFreezeV1,
  canonicalizeArtifactManifestAssetsV1,
} from "../src/video-rendering/artifact-manifest.js";

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
type MutableRecord = Record<string, unknown>;
type MutableArtifactManifestInput = { -readonly [Key in keyof CreateArtifactManifestInput]: CreateArtifactManifestInput[Key] };

const evidenceRoot = resolve(import.meta.dirname, "../../../docs/evidence/s9-007");
const encoder = new TextEncoder();

function canonical(value: Json): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}

function jsonHash(value: unknown): string {
  return createHash("sha256").update(canonical(value as Json), "utf8").digest("hex");
}

function bytesHash(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function without<T extends MutableRecord>(value: T, ...keys: readonly string[]): MutableRecord {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

function reverseObjectKeys(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Uint8Array) return Uint8Array.from(value);
  if (Array.isArray(value)) return value.map(reverseObjectKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).reverse().map(([key, child]) => [key, reverseObjectKeys(child)]));
  }
  return value;
}

async function readJson(name: string): Promise<unknown> {
  return JSON.parse(await readFile(resolve(evidenceRoot, name), "utf8"));
}

async function loadGraph(): Promise<Readonly<{ readonly input: CreateArtifactManifestInput; readonly expected: ArtifactManifestV1 }>> {
  const [freeze, validationReport, scriptSnapshot, timingSnapshot, templateVersion, audioGenerationSnapshot, audioMasterManifest, audioArtifact, audioAssessment, audioMasterBytes, videoManifest, videoBytes, audioManifest, audioBytes, subtitleManifest, subtitleBytes, qualityReport, expected] = await Promise.all([
    readJson("render-plan.freeze.json"),
    readJson("render-plan.validation-report.json"),
    readJson("script-version.json"),
    readJson("narrative-timing.json"),
    readJson("template-version.json"),
    readJson("audio-master.generation.json"),
    readJson("audio-master.manifest.json"),
    readJson("audio-master.artifact.json"),
    readJson("audio-master.quality-assessment.json"),
    readFile(resolve(evidenceRoot, "audio-master.wav")),
    readJson("video-master.manifest.json"),
    readFile(resolve(evidenceRoot, "video-master.mp4")),
    readJson("audio-mix.manifest.json"),
    readFile(resolve(evidenceRoot, "audio-mix.wav")),
    readJson("subtitle-burn.manifest.json"),
    readFile(resolve(evidenceRoot, "subtitle-burn.mp4")),
    readJson("qc.report.json"),
    readJson("artifact-manifest.json"),
  ]);
  const scriptVersion = scriptSnapshot as ScriptVersion;
  for (const field of ["createdAt", "approvedAt"] as const) {
    const value = scriptVersion[field];
    if (value !== null) (scriptVersion as unknown as MutableRecord)[field] = new Date(value);
  }
  const narrativeTiming = timingSnapshot as NarrativeTiming;
  for (const field of ["createdAt", "readyAt", "invalidAt"] as const) {
    const value = narrativeTiming[field];
    if (value !== null) (narrativeTiming as unknown as MutableRecord)[field] = new Date(value);
  }
  const audioGeneration = audioGenerationSnapshot as MutableRecord;
  for (const field of ["leaseExpiresAt", "readyAt"] as const) {
    const value = audioGeneration[field];
    if (value !== null) audioGeneration[field] = new Date(value as string);
  }
  const scenes = ((freeze as MutableRecord).frozenRenderPlan as MutableRecord).scenes as readonly MutableRecord[];
  const segments = await Promise.all(scenes.map(async (_, index) => {
    const suffix = String(index + 1).padStart(2, "0");
    const [request, manifest, bytes] = await Promise.all([
      readJson(`segment-${suffix}.request.json`),
      readJson(`segment-${suffix}.manifest.json`),
      readFile(resolve(evidenceRoot, `segment-${suffix}.mp4`)),
    ]);
    const renderIdentity = (manifest as MutableRecord).renderIdentity as string;
    return { request, result: { schemaVersion: "segment-render-result.v1" as const, renderIdentity, manifest }, bytes: new Uint8Array(bytes) };
  }));
  return {
    input: {
      freeze,
      validationReport,
      scriptVersion,
      narrativeTiming,
      templateVersion: templateVersion as TemplateVersionV1,
      audioMaster: { generation: audioGeneration as never, manifest: audioMasterManifest as never, artifact: audioArtifact as never, assessment: audioAssessment as never, bytes: new Uint8Array(audioMasterBytes) },
      segments: segments as unknown as CreateArtifactManifestInput["segments"],
      videoMaster: { manifest: videoManifest },
      audioMix: { manifest: audioManifest, bytes: new Uint8Array(audioBytes) },
      subtitleBurn: { manifest: subtitleManifest, bytes: new Uint8Array(subtitleBytes) },
      qualityReport,
    },
    expected: expected as ArtifactManifestV1,
  };
}

function cloneInput(input: CreateArtifactManifestInput): MutableArtifactManifestInput {
  return {
    freeze: structuredClone(input.freeze),
    validationReport: structuredClone(input.validationReport),
    scriptVersion: structuredClone(input.scriptVersion),
    narrativeTiming: structuredClone(input.narrativeTiming),
    templateVersion: structuredClone(input.templateVersion),
    audioMaster: { generation: structuredClone(input.audioMaster.generation), manifest: structuredClone(input.audioMaster.manifest), artifact: structuredClone(input.audioMaster.artifact), assessment: structuredClone(input.audioMaster.assessment), bytes: Uint8Array.from(input.audioMaster.bytes) },
    segments: input.segments.map((segment) => ({ request: structuredClone(segment.request), result: structuredClone(segment.result), bytes: Uint8Array.from(segment.bytes) })),
    videoMaster: { manifest: structuredClone(input.videoMaster.manifest) },
    audioMix: { manifest: structuredClone(input.audioMix.manifest), bytes: Uint8Array.from(input.audioMix.bytes) },
    subtitleBurn: { manifest: structuredClone(input.subtitleBurn.manifest), bytes: Uint8Array.from(input.subtitleBurn.bytes) },
    qualityReport: structuredClone(input.qualityReport),
  };
}

function evidenceInvalid(error: unknown): boolean {
  return error instanceof ArtifactManifestError
    && error.code === "ARTIFACT_MANIFEST_EVIDENCE_INVALID"
    && error.classification === "PERMANENT";
}

function errorChainIncludes(error: unknown, pattern: RegExp): boolean {
  let current = error;
  const seen = new Set<unknown>();
  while (current instanceof Error && !seen.has(current)) {
    if (pattern.test(current.message)) return true;
    seen.add(current);
    current = (current as Error & { readonly cause?: unknown }).cause;
  }
  return false;
}

function securityInvalid(error: unknown): boolean {
  return error instanceof ArtifactManifestError
    && error.code === "ARTIFACT_MANIFEST_SECURITY_INVALID"
    && error.classification === "PERMANENT";
}

function reconciliationRequired(error: unknown): boolean {
  return error instanceof ArtifactManifestError
    && error.code === "ARTIFACT_MANIFEST_RECONCILIATION_REQUIRED"
    && error.classification === "RECONCILIATION_REQUIRED";
}

function objectDivergent(error: unknown): boolean {
  return error instanceof ArtifactManifestError
    && error.code === "ARTIFACT_MANIFEST_OBJECT_DIVERGENT"
    && error.classification === "PERMANENT";
}

function resignArtifactManifest(value: MutableRecord): void {
  const identityContent = without(value, "bundleIdentity", "contentHash");
  value.bundleIdentity = `artifact-manifest.v1:${jsonHash(identityContent)}`;
  value.contentHash = jsonHash(without(value, "contentHash"));
}

function resignSubtitleManifest(value: MutableRecord): void {
  const identity = value.identity as MutableRecord;
  identity.identity = `subtitle-burn.v1:${jsonHash(without(identity, "identity"))}`;
  value.contentHash = jsonHash(without(value, "contentHash"));
}

function rebuildVideoManifest(
  input: CreateArtifactManifestInput,
  mutate: (draft: MutableRecord) => void,
): VideoMasterManifestV1 {
  const original = input.videoMaster.manifest as VideoMasterManifestV1;
  const identityInput = structuredClone(without(original.identityContent as unknown as MutableRecord, "schemaVersion", "identity"));
  mutate(identityInput);
  const identity = createVideoMasterIdentityV1(identityInput as unknown as Omit<VideoMasterIdentityV1, "schemaVersion" | "identity">);
  return prepareVideoMasterManifestV1(identity, { file: { sizeBytes: original.outputBytes, sha256: original.outputSha256 }, media: original.media });
}

function rebuildAudioManifest(
  input: CreateArtifactManifestInput,
  mutate: (draft: MutableRecord) => void,
): AudioMixManifestV1 {
  const original = input.audioMix.manifest as AudioMixManifestV1;
  const identityInput = structuredClone(without(original.identityContent as unknown as MutableRecord, "schemaVersion", "identity"));
  mutate(identityInput);
  const identity = createAudioMixIdentityV1(identityInput as unknown as Omit<AudioMixIdentityV1, "schemaVersion" | "identity">);
  const quality = original.media.quality;
  return prepareAudioMixManifestV1(identity, {
    bytes: input.audioMix.bytes,
    quality: {
      inputMeasurements: quality.inputMeasurements,
      outputMeasurements: quality.outputMeasurements,
      processorProof: quality.processorProof,
      normalizationMode: quality.normalizationMode,
      firstPass: quality.firstPass,
      secondPass: quality.secondPass,
    },
    ducking: original.media.ducking,
  });
}

function rebuildQualityReport(
  source: FfprobeQualityReportV1,
  changes: Partial<Readonly<{
    workspaceId: string;
    mediaSha256: string;
    mediaBytes: number;
    runtimeReportHash: string;
    policy: FfprobeQualityPolicyV1;
    observations: FfprobeMediaObservationsV1;
  }>>,
): FfprobeQualityReportV1 {
  return createFfprobeQualityReportV1({
    workspaceId: changes.workspaceId ?? source.workspaceId,
    mediaSha256: changes.mediaSha256 ?? source.mediaSha256,
    mediaBytes: changes.mediaBytes ?? source.mediaBytes,
    runtimeReportHash: changes.runtimeReportHash ?? source.runtimeReportHash,
    policy: changes.policy ?? source.policy,
    observations: changes.observations ?? source.observations,
  });
}

class MemoryArtifactManifestStorage implements ArtifactManifestStorage {
  public readonly objects = new Map<string, Readonly<{ readonly object: ObjectStorageObject; readonly bytes: Uint8Array }>>();
  public puts = 0;
  public committedWrites = 0;
  public reuseCount = 0;
  public overwrites = 0;
  public throwBeforeWrite = false;
  public throwAfterWrite = false;
  public headFailure = false;
  public getFailure = false;

  public async putIfAbsent(request: ObjectStoragePutIfAbsentRequest) {
    this.puts += 1;
    if (this.throwBeforeWrite) throw new Error("put outcome uncertain before observable write");
    const existing = this.objects.get(request.objectKey);
    if (existing !== undefined) { this.reuseCount += 1; return { outcome: "ALREADY_EXISTS" as const, object: existing.object }; }
    const object = Object.freeze({ objectKey: request.objectKey, mimeType: request.mimeType, sizeBytes: request.bytes.byteLength, sha256: request.sha256, metadata: request.metadata });
    this.objects.set(request.objectKey, Object.freeze({ object, bytes: Uint8Array.from(request.bytes) }));
    this.committedWrites += 1;
    if (this.throwAfterWrite) throw new Error("put acknowledgement uncertain after observable write");
    return { outcome: "CREATED" as const, object };
  }

  public async head(key: string) {
    if (this.headFailure) throw new Error("HEAD unavailable");
    const stored = this.objects.get(key);
    return stored === undefined ? { exists: false as const } : { exists: true as const, object: stored.object };
  }

  public async get(key: string) {
    if (this.getFailure) throw new Error("GET unavailable");
    const stored = this.objects.get(key);
    if (stored === undefined) throw new Error("missing");
    return { object: stored.object, bytes: Uint8Array.from(stored.bytes) };
  }

  public replaceBytes(key: string, bytes: Uint8Array): void {
    const stored = this.objects.get(key);
    assert(stored !== undefined);
    this.objects.set(key, Object.freeze({ object: stored.object, bytes: Uint8Array.from(bytes) }));
  }

  public replaceObject(key: string, change: Partial<ObjectStorageObject>): void {
    const stored = this.objects.get(key);
    assert(stored !== undefined);
    this.objects.set(key, Object.freeze({ object: Object.freeze({ ...stored.object, ...change }), bytes: stored.bytes }));
  }
}

test("S9-007 creates the exact canonical Artifact Manifest from the coherent proof graph", async () => {
  const { input, expected } = await loadGraph();
  const manifest = prepareArtifactManifestV1(input);
  assert.deepEqual(manifest, expected);
  assert.equal(manifest.schemaVersion, "artifact-manifest.v1");
  assert.equal(manifest.quality.verdict, "PASS");
  assert.deepEqual(manifest.artifacts.map(({ role }) => role), ["AUDIO_MIX", "SUBTITLE_BURN", "VIDEO_MASTER"]);
  assert.deepEqual(manifest.segments.map(({ position }) => position), [...manifest.segments.map(({ position }) => position)].sort((left, right) => left - right));
  assert(Object.isFrozen(manifest));
  assert(Object.isFrozen(manifest.renderPlan));
  assert(Object.isFrozen(manifest.runtime));
  assert.doesNotThrow(() => assertArtifactManifestSafeJsonV1(manifest));
});

test("S9-007 identity and contentHash independently bind the exact canonical payload", async () => {
  const { input } = await loadGraph();
  const manifest = prepareArtifactManifestV1(input);
  const value = manifest as unknown as MutableRecord;
  assert.equal(manifest.bundleIdentity, `artifact-manifest.v1:${jsonHash(without(value, "bundleIdentity", "contentHash"))}`);
  assert.equal(manifest.contentHash, jsonHash(without(value, "contentHash")));
});

test("S9-007 Object Storage key derivation rejects a non-canonical bundle identity", () => {
  assert.throws(
    () => artifactManifestObjectKeyV1("s9-007-workspace", "artifact-manifest.v1:not-a-sha256"),
    evidenceInvalid,
  );
});

test("S9-007 exact proof-driven rehydration accepts only the independently recreated manifest", async () => {
  const { input } = await loadGraph();
  const expected = prepareArtifactManifestV1(input);
  const serialized = canonical(expected as unknown as Json);
  const restored = rehydrateArtifactManifestV1(JSON.parse(serialized), input);
  assert.deepEqual(restored, expected);
  assert.equal(canonical(restored as unknown as Json), serialized);
});

test("S9-007 R2 rejects coordinated versioned-provenance tampering after bundle hashes are recalculated", async (t) => {
  const { input } = await loadGraph();
  const expected = prepareArtifactManifestV1(input);
  const attacks: Array<Readonly<{ readonly name: string; readonly mutate: (draft: MutableRecord) => void }>> = [];
  const add = (name: string, mutate: (draft: MutableRecord) => void): void => { attacks.push({ name, mutate }); };
  const renderPlan = (draft: MutableRecord): MutableRecord => draft.renderPlan as MutableRecord;
  const policies = (draft: MutableRecord): MutableRecord => draft.policies as MutableRecord;
  const audioMixEvidence = (draft: MutableRecord): MutableRecord => draft.audioMixEvidence as MutableRecord;
  const audioMixQuality = (draft: MutableRecord): MutableRecord => audioMixEvidence(draft).quality as MutableRecord;
  const subtitleEvidence = (draft: MutableRecord): MutableRecord => draft.subtitleEvidence as MutableRecord;
  const quality = (draft: MutableRecord): MutableRecord => draft.quality as MutableRecord;

  add("ScriptVersion id", (draft) => { renderPlan(draft).scriptVersionId = `${String(renderPlan(draft).scriptVersionId)}-foreign`; });
  add("ScriptVersion version", (draft) => { renderPlan(draft).scriptVersionNumber = Number(renderPlan(draft).scriptVersionNumber) + 1; });
  add("ScriptVersion outputHash", (draft) => { renderPlan(draft).scriptContentHash = jsonHash({ r2: "script-version" }); });

  add("NarrativeTiming id", (draft) => { renderPlan(draft).narrativeTimingId = `${String(renderPlan(draft).narrativeTimingId)}-foreign`; });
  add("NarrativeTiming generation id", (draft) => { renderPlan(draft).narrativeTimingGenerationId = `${String(renderPlan(draft).narrativeTimingGenerationId)}-foreign`; });
  add("NarrativeTiming artifact id", (draft) => { renderPlan(draft).narrativeTimingArtifactId = `${String(renderPlan(draft).narrativeTimingArtifactId)}-foreign`; });
  add("NarrativeTiming schema", (draft) => { renderPlan(draft).narrativeTimingSchemaVersion = "narrative-timing.foreign"; });
  add("NarrativeTiming mapper version", (draft) => { renderPlan(draft).narrativeTimingMapperVersion = "narrative-timing-mapper-foreign"; });
  add("NarrativeTiming estimation version", (draft) => { renderPlan(draft).narrativeTimingEstimationAlgorithmVersion = "narrative-timing-estimation-foreign"; });
  add("NarrativeTiming SSML version", (draft) => { renderPlan(draft).narrativeTimingSsmlBuilderVersion = "audio-master-ssml-foreign"; });
  add("NarrativeTiming manifest schema", (draft) => { renderPlan(draft).narrativeTimingManifestSchemaVersion = "narrative-timing-manifest.foreign"; });
  add("NarrativeTiming manifest SHA", (draft) => { renderPlan(draft).narrativeTimingManifestSha256 = jsonHash({ r2: "narrative-timing-manifest" }); });
  add("NarrativeTiming provenance", (draft) => {
    const plan = renderPlan(draft);
    plan.narrativeTimingProvenance = plan.narrativeTimingProvenance === "PROVIDER_MARKS" ? "SEGMENT_ESTIMATE" : "PROVIDER_MARKS";
  });
  add("NarrativeTiming unit count", (draft) => { renderPlan(draft).narrativeTimingUnitCount = Number(renderPlan(draft).narrativeTimingUnitCount) + 1; });
  add("NarrativeTiming duration", (draft) => { renderPlan(draft).narrativeTimingDurationMs = Number(renderPlan(draft).narrativeTimingDurationMs) + 1; });
  add("NarrativeTiming hash", (draft) => { renderPlan(draft).narrativeTimingHash = jsonHash({ r2: "narrative-timing" }); });

  add("Audio Master manifest schema", (draft) => { (draft.audioMaster as MutableRecord).manifestSchemaVersion = "audio-master-manifest.foreign"; });
  add("Audio Master manifest SHA", (draft) => { (draft.audioMaster as MutableRecord).manifestSha256 = jsonHash({ r2: "audio-master-manifest" }); });
  add("Audio Master quality assessment schema", (draft) => { (draft.audioMaster as MutableRecord).qualityAssessmentSchemaVersion = "audio-quality-assessment.foreign"; });
  add("Audio Master quality assessment id", (draft) => { (draft.audioMaster as MutableRecord).qualityAssessmentId = `${String((draft.audioMaster as MutableRecord).qualityAssessmentId)}-foreign`; });
  add("Audio Master quality assessment hash", (draft) => { (draft.audioMaster as MutableRecord).qualityAssessmentHash = jsonHash({ r2: "audio-master-quality-assessment" }); });
  add("Audio Master quality manifest schema", (draft) => { (draft.audioMaster as MutableRecord).qualityManifestSchemaVersion = "audio-quality-manifest.foreign"; });
  add("Audio Master quality manifest SHA", (draft) => { (draft.audioMaster as MutableRecord).qualityManifestSha256 = jsonHash({ r2: "audio-master-quality-manifest" }); });

  const addTemplateAttack = (name: string, field: string, value: (current: unknown) => unknown): void => {
    add(`Template ${name} coordinated across RenderPlan and Subtitle`, (draft) => {
      const plan = renderPlan(draft);
      const template = subtitleEvidence(draft).template as MutableRecord;
      const renderPlanField = field === "schemaVersion" ? "templateSchemaVersion"
        : field === "versionNumber" ? "templateVersionNumber"
          : field === "contentHash" ? "templateVersionContentHash"
            : field;
      const updated = value(plan[renderPlanField]);
      plan[renderPlanField] = updated;
      template[field] = updated;
    });
  };
  addTemplateAttack("schema", "schemaVersion", () => "template-version.foreign");
  addTemplateAttack("id", "templateVersionId", (current) => `${String(current)}-foreign`);
  addTemplateAttack("version number", "versionNumber", (current) => Number(current) + 1);
  addTemplateAttack("semantic version", "templateVersion", () => "9.9.9");
  addTemplateAttack("hash", "contentHash", () => jsonHash({ r2: "template-version" }));

  const addPolicyAttack = (
    authority: string,
    property: "schemaVersion" | "policyId" | "policyVersion" | "profileVersion" | "contentHash",
    value: (current: unknown) => unknown,
    coordinate?: (draft: MutableRecord, updated: unknown) => void,
  ): void => {
    add(`${authority} ${property}`, (draft) => {
      const reference = policies(draft)[authority] as MutableRecord;
      const updated = value(reference[property]);
      reference[property] = updated;
      coordinate?.(draft, updated);
    });
  };
  for (const authority of ["variety", "segmentRender", "videoConcat"] as const) {
    addPolicyAttack(authority, "schemaVersion", () => `${authority}.foreign`);
    addPolicyAttack(authority, "policyVersion", (current) => `${String(current)}-foreign`);
    addPolicyAttack(authority, "contentHash", () => jsonHash({ r2: authority }));
  }
  addPolicyAttack("videoRenderProfile", "schemaVersion", () => "video-render-profile.foreign");
  addPolicyAttack("videoRenderProfile", "profileVersion", (current) => `${String(current)}-foreign`);
  addPolicyAttack("videoRenderProfile", "contentHash", () => jsonHash({ r2: "video-render-profile" }));

  addPolicyAttack("audioMix", "schemaVersion", () => "audio-mix-policy.foreign");
  addPolicyAttack("audioMix", "policyVersion", (current) => `${String(current)}-foreign`);
  addPolicyAttack("audioMix", "contentHash", () => jsonHash({ r2: "audio-mix-policy" }), (draft, updated) => {
    const ducking = audioMixEvidence(draft).ducking as MutableRecord;
    ducking.policyContentHash = updated;
    ducking.contentHash = jsonHash({ r2: "audio-mix-ducking-with-foreign-policy" });
  });

  const coordinateAudioQuality = (field: string) => (draft: MutableRecord, updated: unknown): void => {
    const audioMaster = draft.audioMaster as MutableRecord;
    const target = field === "policyId" ? "qualityPolicyId"
      : field === "policyVersion" ? "qualityPolicyVersion"
        : "qualityPolicyContentHash";
    audioMaster[target] = updated;
    audioMixQuality(draft)[field === "contentHash" ? "policyContentHash" : field] = updated;
  };
  addPolicyAttack("audioQuality", "schemaVersion", () => "audio-quality-policy.foreign");
  addPolicyAttack("audioQuality", "policyId", (current) => `${String(current)}-foreign`, coordinateAudioQuality("policyId"));
  addPolicyAttack("audioQuality", "policyVersion", (current) => `${String(current)}-foreign`, coordinateAudioQuality("policyVersion"));
  addPolicyAttack("audioQuality", "contentHash", () => jsonHash({ r2: "audio-quality-policy" }), coordinateAudioQuality("contentHash"));

  const coordinateSubtitlePolicy = (field: string) => (draft: MutableRecord, updated: unknown): void => {
    (subtitleEvidence(draft).policy as MutableRecord)[field] = updated;
  };
  addPolicyAttack("subtitleRender", "schemaVersion", () => "subtitle-render-policy.foreign", coordinateSubtitlePolicy("schemaVersion"));
  addPolicyAttack("subtitleRender", "policyVersion", (current) => `${String(current)}-foreign`, coordinateSubtitlePolicy("policyVersion"));
  addPolicyAttack("subtitleRender", "contentHash", () => jsonHash({ r2: "subtitle-render-policy" }), coordinateSubtitlePolicy("contentHash"));

  add("QC report schema", (draft) => { (quality(draft).report as MutableRecord).schemaVersion = "ffprobe-quality-report.foreign"; });
  add("QC report hash", (draft) => { (quality(draft).report as MutableRecord).contentHash = jsonHash({ r2: "ffprobe-quality-report" }); });
  const coordinateQcPolicy = (field: string) => (draft: MutableRecord, updated: unknown): void => {
    (quality(draft).policy as MutableRecord)[field] = updated;
  };
  addPolicyAttack("ffprobeQuality", "schemaVersion", () => "ffprobe-quality-policy.foreign", coordinateQcPolicy("schemaVersion"));
  addPolicyAttack("ffprobeQuality", "policyId", (current) => `${String(current)}-foreign`, coordinateQcPolicy("policyId"));
  addPolicyAttack("ffprobeQuality", "policyVersion", (current) => `${String(current)}-foreign`, coordinateQcPolicy("policyVersion"));
  addPolicyAttack("ffprobeQuality", "contentHash", () => jsonHash({ r2: "ffprobe-quality-policy" }), coordinateQcPolicy("contentHash"));
  add("QC gate key", (draft) => { ((quality(draft).gates as MutableRecord[])[0]!).gateKey = "VIDEO_CODEC"; });
  add("QC gate version", (draft) => { ((quality(draft).gates as MutableRecord[])[0]!).gateVersion = "v2"; });
  add("QC gate verdict", (draft) => { ((quality(draft).gates as MutableRecord[])[0]!).verdict = "FAIL"; });
  add("QC gate explanation", (draft) => { ((quality(draft).gates as MutableRecord[])[0]!).explanationCode = "QUALITY_GATE_FOREIGN"; });

  add("SubtitleTrack schema", (draft) => { (subtitleEvidence(draft).track as MutableRecord).schemaVersion = "subtitle-track.foreign"; });
  add("SubtitleTrack hash", (draft) => { (subtitleEvidence(draft).track as MutableRecord).contentHash = jsonHash({ r2: "subtitle-track" }); });
  add("Subtitle font SHA", (draft) => { subtitleEvidence(draft).fontFileSha256 = jsonHash({ r2: "subtitle-font" }); });
  add("Subtitle ASS SHA", (draft) => { subtitleEvidence(draft).assSha256 = jsonHash({ r2: "subtitle-ass" }); });
  add("Subtitle ASS bytes", (draft) => { subtitleEvidence(draft).assBytes = Number(subtitleEvidence(draft).assBytes) + 1; });

  add("Audio Mix manifest schema", (draft) => { audioMixEvidence(draft).manifestSchemaVersion = "audio-mix-manifest.foreign"; });
  add("Audio Mix identity schema", (draft) => { audioMixEvidence(draft).identitySchemaVersion = "audio-mix-identity.foreign"; });
  add("Audio Mix assessment hash", (draft) => { audioMixQuality(draft).assessmentHash = jsonHash({ r2: "audio-mix-quality-assessment" }); });
  add("Audio Mix quality processor implementation version", (draft) => {
    (audioMixQuality(draft).processorProof as MutableRecord).implementationVersion = "audio-quality-processor.foreign";
  });
  add("Audio Mix quality command policy version", (draft) => {
    (audioMixQuality(draft).processorProof as MutableRecord).commandPolicyVersion = "audio-quality-command-policy.foreign";
  });
  add("Audio Mix quality measurement standard", (draft) => {
    (audioMixQuality(draft).processorProof as MutableRecord).measurementStandard = "audio-quality-measurement.foreign";
  });
  add("Audio Mix normalization mode", (draft) => { audioMixQuality(draft).normalizationMode = "ONE_PASS"; });
  add("Audio Mix decision", (draft) => {
    const reference = audioMixQuality(draft);
    reference.decision = reference.decision === "PASS" ? "WARNING" : "PASS";
  });
  add("Audio Mix review requirement", (draft) => { audioMixQuality(draft).requiresReview = !audioMixQuality(draft).requiresReview; });
  add("Audio Mix ducking schema", (draft) => { (audioMixEvidence(draft).ducking as MutableRecord).schemaVersion = "audio-ducking-report.foreign"; });
  add("Audio Mix ducking mode", (draft) => {
    const ducking = audioMixEvidence(draft).ducking as MutableRecord;
    ducking.mode = ducking.mode === "NOT_APPLICABLE" ? "MEASURED" : "NOT_APPLICABLE";
  });
  add("Audio Mix ducking measurement method", (draft) => { (audioMixEvidence(draft).ducking as MutableRecord).measurementMethod = "PCM_FOREIGN"; });
  add("Audio Mix ducking hash", (draft) => { (audioMixEvidence(draft).ducking as MutableRecord).contentHash = jsonHash({ r2: "audio-mix-ducking" }); });
  add("Audio Mix ducking verdict", (draft) => {
    const ducking = audioMixEvidence(draft).ducking as MutableRecord;
    ducking.verdict = ducking.verdict === "NOT_APPLICABLE" ? "PASS" : "NOT_APPLICABLE";
  });

  add("runtime hash coordinated across root, Audio Mix, Subtitle and QC", (draft) => {
    const runtimeHash = jsonHash({ r2: "runtime-report" });
    draft.runtimeReportHash = runtimeHash;
    (draft.runtime as MutableRecord).reportHash = runtimeHash;
    audioMixEvidence(draft).runtimeReportHash = runtimeHash;
    subtitleEvidence(draft).runtimeReportHash = runtimeHash;
    quality(draft).runtimeReportHash = runtimeHash;
  });

  for (const attack of attacks) {
    await t.test(attack.name, () => {
      const draft = structuredClone(expected) as unknown as MutableRecord;
      attack.mutate(draft);
      resignArtifactManifest(draft);
      assert.notEqual(draft.bundleIdentity, expected.bundleIdentity);
      assert.notEqual(draft.contentHash, expected.contentHash);
      assert.doesNotThrow(() => assertArtifactManifestSafeJsonV1(draft));
      assert.throws(() => rehydrateArtifactManifestV1(draft, input), evidenceInvalid);
    });
  }
});

test("S9-007 R2 rejects coordinated tampering of rehydratable source authorities", async (t) => {
  const { input } = await loadGraph();
  const durable = prepareArtifactManifestV1(input);

  await t.test("ScriptVersion versionNumber recreated as a valid authority", () => {
    const candidate = cloneInput(input);
    candidate.scriptVersion = createScriptVersion({
      ...candidate.scriptVersion,
      versionNumber: candidate.scriptVersion.versionNumber + 1,
    });
    const changed = prepareArtifactManifestV1(candidate);
    assert.equal(changed.renderPlan.scriptVersionNumber, durable.renderPlan.scriptVersionNumber + 1);
    assert.notEqual(changed.bundleIdentity, durable.bundleIdentity);
    assert.throws(() => rehydrateArtifactManifestV1(durable, candidate), evidenceInvalid);
  });

  const timingAttacks: ReadonlyArray<Readonly<{
    readonly name: string;
    readonly mutate: (timing: MutableRecord) => void;
  }>> = [
    { name: "NarrativeTiming generation id", mutate: (timing) => { timing.generationId = `${String(timing.generationId)}-foreign`; } },
    { name: "NarrativeTiming artifact id", mutate: (timing) => { timing.artifactId = `${String(timing.artifactId)}-foreign`; } },
    { name: "NarrativeTiming independently recalculated duration/hash", mutate: (timing) => {
      const units = (timing.units as MutableRecord[]).map((unit) => ({ ...unit }));
      const last = units.at(-1)!;
      last.endMs = Number(last.endMs) + 1;
      last.durationMs = Number(last.durationMs) + 1;
      timing.audioDurationMs = Number(timing.audioDurationMs) + 1;
      timing.units = units;
      timing.timingHash = computeNarrativeTimingContentHashV1(timing as unknown as NarrativeTiming);
    } },
    { name: "NarrativeTiming superficially replaced hash", mutate: (timing) => { timing.timingHash = jsonHash({ r2: "timing-authority" }); } },
  ];
  for (const attack of timingAttacks) {
    await t.test(attack.name, () => {
      const candidate = cloneInput(input);
      const timing = structuredClone(candidate.narrativeTiming) as unknown as MutableRecord;
      attack.mutate(timing);
      candidate.narrativeTiming = createNarrativeTiming(timing as unknown as NarrativeTiming);
      assert.throws(
        () => prepareArtifactManifestV1(candidate),
        (error: unknown) => evidenceInvalid(error) && errorChainIncludes(error, /exact READY authority|authoritative graph|computed timingHash/u),
      );
    });
  }

  await t.test("TemplateVersion versionNumber recreated with its canonical contentHash", () => {
    const candidate = cloneInput(input);
    const { schemaVersion: _schemaVersion, contentHash: previousHash, ...template } = candidate.templateVersion;
    candidate.templateVersion = createTemplateVersionV1({ ...template, versionNumber: template.versionNumber + 1 });
    assert.notEqual(candidate.templateVersion.contentHash, previousHash);
    assert.throws(
      () => prepareArtifactManifestV1(candidate),
      (error: unknown) => evidenceInvalid(error) && errorChainIncludes(error, /ScriptVersion, NarrativeTiming, TemplateVersion, SubtitleTrack/u),
    );
  });

  const resignFirstSegmentRequest = (
    candidate: MutableArtifactManifestInput,
    mutate: (request: MutableRecord) => void,
  ): void => {
    const segments = candidate.segments.map((segment) => structuredClone(segment));
    const segment = segments[0]! as unknown as MutableRecord;
    const request = segment.request as MutableRecord;
    mutate(request);
    request.renderIdentity = `segment-render.v1:${jsonHash(without(request, "renderIdentity"))}`;
    const result = segment.result as MutableRecord;
    result.renderIdentity = request.renderIdentity;
    const manifest = result.manifest as MutableRecord;
    manifest.renderIdentity = request.renderIdentity;
    manifest.requestContentHash = jsonHash(request);
    manifest.contentHash = jsonHash(without(manifest, "contentHash"));
    candidate.segments = segments;
  };
  const segmentPolicyAttacks = [
    { name: "Segment request Video Render Profile version/hash", versionField: "renderProfileVersion", hashField: "renderProfileContentHash" },
    { name: "Segment request Segment Render policy version/hash", versionField: "segmentPolicyVersion", hashField: "segmentPolicyContentHash" },
  ] as const;
  for (const attack of segmentPolicyAttacks) {
    await t.test(attack.name, () => {
      const candidate = cloneInput(input);
      resignFirstSegmentRequest(candidate, (request) => {
        request[attack.versionField] = `${String(request[attack.versionField])}-foreign`;
        request[attack.hashField] = jsonHash({ r2: attack.name });
      });
      assert.throws(
        () => prepareArtifactManifestV1(candidate),
        (error: unknown) => evidenceInvalid(error) && errorChainIncludes(error, /policy evidence is invalid/u),
      );
    });
  }
  await t.test("Variety policy version/hash coordinated through Segment request, identity, and manifest", () => {
    const candidate = cloneInput(input);
    resignFirstSegmentRequest(candidate, (request) => {
      request.varietyPolicyVersion = `${String(request.varietyPolicyVersion)}-foreign`;
      request.varietyPolicyHash = jsonHash({ r2: "variety-policy-authority" });
    });
    assert.throws(
      () => prepareArtifactManifestV1(candidate),
      (error: unknown) => evidenceInvalid(error) && errorChainIncludes(error, /exact frozen scene, source, template, or policy/u),
    );
  });

  await t.test("VideoConcat contentHash coordinated through re-signed VideoMaster identity and manifest", () => {
    const candidate = cloneInput(input);
    const policyHash = jsonHash({ r2: "video-concat-policy-authority" });
    assert.throws(
      () => rebuildVideoManifest(candidate, (identity) => { identity.concatPolicyContentHash = policyHash; }),
      (error: unknown) => errorChainIncludes(error, /concat policy is not published/u),
    );
    const manifest = candidate.videoMaster.manifest as unknown as MutableRecord;
    const identity = manifest.identityContent as MutableRecord;
    identity.concatPolicyContentHash = policyHash;
    identity.identity = `video-master.v1:${jsonHash(without(identity, "identity"))}`;
    manifest.masterIdentity = identity.identity;
    manifest.contentHash = jsonHash(without(manifest, "contentHash"));
    assert.throws(
      () => prepareArtifactManifestV1(candidate),
      (error: unknown) => evidenceInvalid(error) && errorChainIncludes(error, /concat policy is not published/u),
    );
  });

  const resignAudioMix = (manifest: MutableRecord): void => {
    const identity = manifest.identityContent as MutableRecord;
    identity.identity = `audio-mix.v1:${jsonHash(without(identity, "identity"))}`;
    manifest.mixIdentity = identity.identity;
    manifest.contentHash = jsonHash(without(manifest, "contentHash"));
  };
  await t.test("AudioMix policy version/hash with identity and manifest re-signed", () => {
    const candidate = cloneInput(input);
    const manifest = candidate.audioMix.manifest as unknown as MutableRecord;
    const identity = manifest.identityContent as MutableRecord;
    const mixPolicy = identity.mixPolicy as MutableRecord;
    mixPolicy.policyVersion = `${String(mixPolicy.policyVersion)}-foreign`;
    mixPolicy.contentHash = jsonHash(without(mixPolicy, "contentHash"));
    manifest.mixPolicyContentHash = mixPolicy.contentHash;
    resignAudioMix(manifest);
    assert.throws(
      () => prepareArtifactManifestV1(candidate),
      (error: unknown) => evidenceInvalid(error) && errorChainIncludes(error, /published canonical policy/u),
    );
  });
  await t.test("AudioQuality policy id/version/hash coordinated through AudioMix identity, media, and manifest", () => {
    const candidate = cloneInput(input);
    const manifest = candidate.audioMix.manifest as unknown as MutableRecord;
    const identity = manifest.identityContent as MutableRecord;
    const policy = identity.qualityPolicy as MutableRecord;
    policy.policyId = `${String(policy.policyId)}-foreign`;
    policy.policyVersion = `${String(policy.policyVersion)}-foreign`;
    policy.contentHash = jsonHash(without(policy, "contentHash"));
    const narration = identity.narration as MutableRecord;
    narration.qualityPolicyId = policy.policyId;
    narration.qualityPolicyVersion = policy.policyVersion;
    narration.qualityPolicyHash = policy.contentHash;
    const mediaQuality = (manifest.media as MutableRecord).quality as MutableRecord;
    mediaQuality.policyId = policy.policyId;
    mediaQuality.policyVersion = policy.policyVersion;
    mediaQuality.policyHash = policy.contentHash;
    manifest.qualityPolicyContentHash = policy.contentHash;
    resignAudioMix(manifest);
    assert.throws(
      () => prepareArtifactManifestV1(candidate),
      (error: unknown) => evidenceInvalid(error) && errorChainIncludes(error, /complete published AudioQualityPolicy/u),
    );
  });
  await t.test("AudioMix quality assessment with manifest re-signed", () => {
    const candidate = cloneInput(input);
    const manifest = candidate.audioMix.manifest as unknown as MutableRecord;
    (((manifest.media as MutableRecord).quality as MutableRecord)).assessmentHash = jsonHash({ r2: "audio-mix-assessment-authority" });
    resignAudioMix(manifest);
    assert.throws(
      () => prepareArtifactManifestV1(candidate),
      (error: unknown) => evidenceInvalid(error) && errorChainIncludes(error, /quality or ducking evidence is invalid|falsified quality/u),
    );
  });
  await t.test("AudioMix ducking proof with report and manifest re-signed", () => {
    const candidate = cloneInput(input);
    const manifest = candidate.audioMix.manifest as unknown as MutableRecord;
    const ducking = (manifest.media as MutableRecord).ducking as MutableRecord;
    ducking.measurementMethod = "PCM_S16LE_FOREIGN_WINDOWS";
    ducking.contentHash = jsonHash(without(ducking, "contentHash"));
    resignAudioMix(manifest);
    assert.throws(
      () => prepareArtifactManifestV1(candidate),
      (error: unknown) => evidenceInvalid(error) && errorChainIncludes(error, /Ducking report header is invalid/u),
    );
  });

  const subtitleAttacks: ReadonlyArray<Readonly<{
    readonly name: string;
    readonly mutate: (track: MutableRecord, identity: MutableRecord) => void;
  }>> = [
    { name: "Subtitle policy hash coordinated with track and identity", mutate: (track, identity) => {
      const policyHash = jsonHash({ r2: "subtitle-policy-authority" });
      track.policyContentHash = policyHash;
      track.contentHash = jsonHash({ previous: track.contentHash, policyHash });
      identity.policyContentHash = policyHash;
      identity.subtitleTrackHash = track.contentHash;
    } },
    { name: "SubtitleTrack hash coordinated with identity", mutate: (track, identity) => {
      track.contentHash = jsonHash({ r2: "subtitle-track-authority" });
      identity.subtitleTrackHash = track.contentHash;
    } },
  ];
  for (const attack of subtitleAttacks) {
    await t.test(attack.name, () => {
      const candidate = cloneInput(input);
      const manifest = candidate.subtitleBurn.manifest as unknown as MutableRecord;
      attack.mutate(manifest.subtitleTrack as MutableRecord, manifest.identity as MutableRecord);
      resignSubtitleManifest(manifest);
      assert.throws(
        () => prepareArtifactManifestV1(candidate),
        (error: unknown) => evidenceInvalid(error) && errorChainIncludes(error, /ScriptVersion, NarrativeTiming, TemplateVersion, SubtitleTrack/u),
      );
    });
  }

  await t.test("QC policy version/hash and report contentHash recreated together", () => {
    const candidate = cloneInput(input);
    const source = candidate.qualityReport as FfprobeQualityReportV1;
    const { contentHash: _contentHash, ...policy } = source.policy;
    const foreignPolicy = createFfprobeQualityPolicyV1({ ...policy, policyVersion: `${policy.policyVersion}.foreign` });
    const report = rebuildQualityReport(source, { policy: foreignPolicy });
    assert.equal(report.verdict, "PASS");
    assert.notEqual(report.contentHash, source.contentHash);
    candidate.qualityReport = report;
    assert.throws(
      () => prepareArtifactManifestV1(candidate),
      (error: unknown) => evidenceInvalid(error) && errorChainIncludes(error, /QC workspace or policy does not derive/u),
    );
  });
});

test("S9-007 rehydration rejects missing, foreign, wrong-type, and superficially rehashed properties", async (t) => {
  const { input } = await loadGraph();
  const expected = prepareArtifactManifestV1(input);
  const attacks: ReadonlyArray<Readonly<{ readonly name: string; readonly mutate: (draft: MutableRecord) => void }>> = [
    { name: "missing property", mutate: (draft) => { delete draft.runtimeReportHash; } },
    { name: "foreign property", mutate: (draft) => { draft.foreign = true; } },
    { name: "wrong type", mutate: (draft) => { (draft.quality as MutableRecord).mediaBytes = "not-a-number"; } },
    { name: "tampering with both hashes superficially recalculated", mutate: (draft) => { (draft.quality as MutableRecord).mediaBytes = Number((draft.quality as MutableRecord).mediaBytes) + 1; resignArtifactManifest(draft); } },
  ];
  for (const attack of attacks) {
    await t.test(attack.name, () => {
      const draft = structuredClone(expected) as unknown as MutableRecord;
      attack.mutate(draft);
      assert.throws(() => rehydrateArtifactManifestV1(draft, input), evidenceInvalid);
    });
  }
});

test("S9-007 safe JSON rejects accessors, foreign prototypes, Symbols, sparse arrays, and non-finite numbers", async (t) => {
  const { input } = await loadGraph();
  const expected = prepareArtifactManifestV1(input);
  const attacks: ReadonlyArray<Readonly<{ readonly name: string; readonly mutate: (draft: MutableRecord) => void }>> = [
    { name: "accessor", mutate: (draft) => { Object.defineProperty(draft.quality as object, "mediaBytes", { enumerable: true, configurable: true, get: () => 1 }); } },
    { name: "foreign prototype", mutate: (draft) => { Object.setPrototypeOf(draft.quality as object, { foreign: true }); } },
    { name: "Symbol key", mutate: (draft) => { Object.defineProperty(draft.quality as object, Symbol("foreign"), { enumerable: true, value: true }); } },
    { name: "sparse array", mutate: (draft) => { const artifacts = draft.artifacts as unknown[]; const sparse = new Array<unknown>(artifacts.length); sparse[0] = artifacts[0]; draft.artifacts = sparse; } },
    { name: "non-finite number", mutate: (draft) => { (draft.quality as MutableRecord).mediaBytes = Number.POSITIVE_INFINITY; } },
  ];
  for (const attack of attacks) await t.test(attack.name, () => { const draft = structuredClone(expected) as unknown as MutableRecord; attack.mutate(draft); assert.throws(() => rehydrateArtifactManifestV1(draft, input), evidenceInvalid); });
});

test("S9-007 safe JSON scans sensitive property names as well as values", () => {
  for (const key of ["Authorization", "api_key", "api-key", "secret", "token", "signature", "x-amz-signature"]) {
    assert.throws(() => assertArtifactManifestSafeJsonV1({ [key]: "redacted" }), securityInvalid);
  }
});

test("S9-007 security scan rejects embedded host paths, bare bearer markers, and raw media commands", () => {
  assert.doesNotThrow(() => assertArtifactManifestSafeJsonV1({ measurementStandard: "ITU-R BS.1770-4 / EBU R128" }));
  for (const value of [
    "bearer",
    "source=C:\\Users\\operator\\input.mp4",
    "path=\\\\server\\share\\input.mp4",
    "source:\\\\server\\share\\input.mp4",
    "path:/mnt/data/input.mp4",
    "file:///home/operator/input.mp4",
    "ffmpeg -i /home/operator/input.mp4 output.mp4",
    "ffprobe -v quiet input.mp4",
  ]) assert.throws(() => assertArtifactManifestSafeJsonV1({ value }), securityInvalid);
});

test("S9-007 safe JSON applies cycle, depth, and aggregate node bounds before canonicalization", () => {
  const cyclic: MutableRecord = {}; cyclic.self = cyclic;
  assert.throws(() => assertArtifactManifestSafeJsonV1(cyclic), evidenceInvalid);
  let deep: MutableRecord = {}; const root = deep;
  for (let index = 0; index < 130; index += 1) { const child: MutableRecord = {}; deep.child = child; deep = child; }
  assert.throws(() => assertArtifactManifestSafeJsonV1(root), evidenceInvalid);
  assert.throws(() => assertArtifactManifestSafeJsonV1(new Array<null>(100_001).fill(null)), evidenceInvalid);
});

test("S9-007 asset ordering is bytewise deterministic, input-order independent, and duplicate-free", () => {
  const first = { sceneId: "scene-b", usageSlot: "visual", identity: "asset-2" };
  const second = { sceneId: "scene-a", usageSlot: "visual", identity: "asset-1" };
  const forward = canonicalizeArtifactManifestAssetsV1([first, second]);
  const reversed = canonicalizeArtifactManifestAssetsV1([second, first]);
  assert.deepEqual(forward, reversed);
  assert.deepEqual(forward, [second, first]);
  assert.throws(() => canonicalizeArtifactManifestAssetsV1([first, structuredClone(first)]), evidenceInvalid);
});

test("S9-007 Segment ASSET cross-binding covers absent and complete derivative authority", () => {
  const baseAsset = {
    assetId: "asset-1",
    assetVersionId: "asset-version-1",
    assetSha256: jsonHash({ asset: 1 }),
    rightsDecision: { decisionId: "rights-1", decisionHash: jsonHash({ rights: 1 }) },
    derivative: null,
  };
  const baseSource = {
    kind: "ASSET" as const,
    assetId: baseAsset.assetId,
    assetVersionId: baseAsset.assetVersionId,
    assetSha256: baseAsset.assetSha256,
    rightsDecisionId: baseAsset.rightsDecision.decisionId,
    rightsDecisionHash: baseAsset.rightsDecision.decisionHash,
    derivativeIdentity: null,
    derivativeContentHash: null,
    parentAssetVersionId: null,
    parentAssetSha256: null,
  };
  assert.equal(artifactManifestSegmentAssetMatchesFreezeV1(baseSource as never, baseAsset as never), true);
  assert.equal(artifactManifestSegmentAssetMatchesFreezeV1({ ...baseSource, derivativeIdentity: "foreign" } as never, baseAsset as never), false);

  const derivative = {
    derivativeIdentity: "derivative-1",
    contentHash: jsonHash({ derivative: 1 }),
    parentAssetVersionId: "parent-version-1",
    parentAssetSha256: jsonHash({ parent: 1 }),
  };
  const derivativeAsset = { ...baseAsset, derivative };
  const derivativeSource = {
    ...baseSource,
    derivativeIdentity: derivative.derivativeIdentity,
    derivativeContentHash: derivative.contentHash,
    parentAssetVersionId: derivative.parentAssetVersionId,
    parentAssetSha256: derivative.parentAssetSha256,
  };
  assert.equal(artifactManifestSegmentAssetMatchesFreezeV1(derivativeSource as never, derivativeAsset as never), true);
  for (const field of ["derivativeIdentity", "derivativeContentHash", "parentAssetVersionId", "parentAssetSha256"] as const) {
    assert.equal(artifactManifestSegmentAssetMatchesFreezeV1({ ...derivativeSource, [field]: field.endsWith("Sha256") || field.endsWith("Hash") ? jsonHash({ field }) : `${derivativeSource[field]}-foreign` } as never, derivativeAsset as never), false, field);
  }
});

test("S9-007 canonicalization is independent of JSON property insertion order and rejects reversed manifest arrays", async () => {
  const { input } = await loadGraph();
  const reversedInput: CreateArtifactManifestInput = {
    qualityReport: reverseObjectKeys(input.qualityReport),
    subtitleBurn: { bytes: input.subtitleBurn.bytes, manifest: reverseObjectKeys(input.subtitleBurn.manifest) },
    audioMix: { bytes: input.audioMix.bytes, manifest: reverseObjectKeys(input.audioMix.manifest) },
    videoMaster: { manifest: reverseObjectKeys(input.videoMaster.manifest) },
    segments: [...input.segments].reverse().map((segment) => reverseObjectKeys(segment) as never),
    audioMaster: reverseObjectKeys(input.audioMaster) as never,
    templateVersion: reverseObjectKeys(input.templateVersion) as TemplateVersionV1,
    narrativeTiming: reverseObjectKeys(input.narrativeTiming) as NarrativeTiming,
    scriptVersion: reverseObjectKeys(input.scriptVersion) as ScriptVersion,
    validationReport: reverseObjectKeys(input.validationReport),
    freeze: reverseObjectKeys(input.freeze),
  };
  const direct = prepareArtifactManifestV1(input);
  const reordered = prepareArtifactManifestV1(reversedInput);
  assert.deepEqual(reordered, direct);
  assert.equal(reordered.bundleIdentity, direct.bundleIdentity);
  assert.equal(reordered.contentHash, direct.contentHash);

  const attacked = structuredClone(direct) as unknown as MutableRecord;
  (attacked.artifacts as unknown[]).reverse();
  resignArtifactManifest(attacked);
  assert.throws(() => rehydrateArtifactManifestV1(attacked, input), evidenceInvalid);
});

test("S9-007 rejects divergent workspace, Channel/Profile, freeze, and Validation Report authorities", async (t) => {
  const { input } = await loadGraph();
  const cases: ReadonlyArray<Readonly<{ readonly name: string; readonly attack: () => CreateArtifactManifestInput }>> = [
    {
      name: "Workspace divergent",
      attack: () => {
        const candidate = cloneInput(input);
        candidate.videoMaster = { ...candidate.videoMaster, manifest: rebuildVideoManifest(candidate, (identity) => { identity.workspaceId = "s9-007-foreign-workspace"; }) };
        return candidate;
      },
    },
    {
      name: "Channel/Profile divergent",
      attack: () => {
        const candidate = cloneInput(input);
        candidate.videoMaster = { ...candidate.videoMaster, manifest: rebuildVideoManifest(candidate, (identity) => { identity.channelProfileId = "s9-007-foreign-channel"; }) };
        return candidate;
      },
    },
    {
      name: "freeze divergent",
      attack: () => {
        const candidate = cloneInput(input);
        const freeze = candidate.freeze as MutableRecord;
        freeze.freezeContentHash = jsonHash({ authority: freeze.freezeContentHash, divergence: "s9-007" });
        return candidate;
      },
    },
    {
      name: "Validation Report non-PASS",
      attack: () => {
        const candidate = cloneInput(input);
        candidate.validationReport = validateRenderPlanFreezeV1({ freeze: candidate.freeze as never, persistedUsageLedgerEntries: [{ malformed: true }] as never });
        assert.equal((candidate.validationReport as FfprobeQualityReportV1 | { verdict: string }).verdict, "FAIL");
        return candidate;
      },
    },
    {
      name: "Validation Report divergent",
      attack: () => {
        const candidate = cloneInput(input);
        const report = structuredClone(candidate.validationReport) as MutableRecord;
        report.productionRunId = "s9-007-foreign-run";
        report.contentHash = jsonHash(without(report, "contentHash"));
        candidate.validationReport = report;
        return candidate;
      },
    },
  ];
  for (const value of cases) await t.test(value.name, () => assert.throws(() => prepareArtifactManifestV1(value.attack()), evidenceInvalid));
});

test("S9-007 rejects ScriptVersion, NarrativeTiming, and TemplateVersion cross-binding attacks", async (t) => {
  const { input } = await loadGraph();
  const cases = [
    { name: "ScriptVersion divergent", fieldId: "scriptVersionId", fieldHash: "scriptVersionHash" },
    { name: "NarrativeTiming divergent", fieldId: "narrativeTimingId", fieldHash: "narrativeTimingHash" },
    { name: "TemplateVersion divergent", fieldId: "templateVersionId", fieldHash: "templateVersionHash" },
  ] as const;
  for (const value of cases) {
    await t.test(value.name, () => {
      const candidate = cloneInput(input);
      const subtitle = structuredClone(candidate.subtitleBurn.manifest) as MutableRecord;
      const track = subtitle.subtitleTrack as MutableRecord;
      track[value.fieldId] = `${String(track[value.fieldId])}-foreign`;
      track[value.fieldHash] = jsonHash({ id: track[value.fieldId], attack: value.name });
      track.contentHash = jsonHash(without(track, "contentHash"));
      (subtitle.identity as MutableRecord).subtitleTrackHash = track.contentHash;
      resignSubtitleManifest(subtitle);
      candidate.subtitleBurn = { ...candidate.subtitleBurn, manifest: subtitle };
      assert.throws(() => prepareArtifactManifestV1(candidate), evidenceInvalid);
    });
  }
});

test("S9-007 rejects divergent rehydratable ScriptVersion, NarrativeTiming, TemplateVersion, and Audio Master inputs", async (t) => {
  const { input } = await loadGraph();
  const attacks: ReadonlyArray<Readonly<{ readonly name: string; readonly mutate: (candidate: MutableArtifactManifestInput) => void }>> = [
    {
      name: "ScriptVersion authority divergent",
      mutate: (candidate) => { const id = `${candidate.scriptVersion.id}-foreign`; candidate.scriptVersion = createScriptVersion({ ...candidate.scriptVersion, id, units: candidate.scriptVersion.units.map((unit) => ({ ...unit, scriptVersionId: id })) }); },
    },
    {
      name: "NarrativeTiming authority divergent",
      mutate: (candidate) => { candidate.narrativeTiming = createNarrativeTiming({ ...candidate.narrativeTiming, timingId: `${candidate.narrativeTiming.timingId}-foreign` }); },
    },
    {
      name: "TemplateVersion authority divergent",
      mutate: (candidate) => {
        const { schemaVersion: _schemaVersion, contentHash: _contentHash, ...template } = candidate.templateVersion;
        candidate.templateVersion = createTemplateVersionV1({ ...template, templateVersionId: `${template.templateVersionId}-foreign` });
      },
    },
    {
      name: "Audio Master generation divergent",
      mutate: (candidate) => { candidate.audioMaster = { ...candidate.audioMaster, generation: { ...candidate.audioMaster.generation, id: `${candidate.audioMaster.generation.id}-foreign` } }; },
    },
    {
      name: "Audio Master manifest divergent",
      mutate: (candidate) => {
        const { schemaVersion: _schemaVersion, ...manifestInput } = candidate.audioMaster.manifest;
        const prepared = prepareAudioMasterManifest({ ...manifestInput, generationKey: `${manifestInput.generationKey}-foreign` });
        candidate.audioMaster = { ...candidate.audioMaster, generation: { ...candidate.audioMaster.generation, generationKey: prepared.manifest.generationKey, manifestSha256: prepared.sha256 }, manifest: prepared.manifest };
        candidate.audioMix = { ...candidate.audioMix, manifest: rebuildAudioManifest(candidate, (identity) => {
          const narration = identity.narration as MutableRecord;
          narration.generationKey = prepared.manifest.generationKey;
          narration.manifestSha256 = prepared.sha256;
        }) };
      },
    },
    {
      name: "Audio Master Object Storage key divergent with coordinated hashes",
      mutate: (candidate) => {
        const { schemaVersion: _schemaVersion, ...manifestInput } = candidate.audioMaster.manifest;
        const objectKey = `workspaces/s9-007-workspace/productions/s9-007-run/audio-masters/${candidate.audioMaster.artifact.id}-foreign.wav`;
        const prepared = prepareAudioMasterManifest({ ...manifestInput, objectKey });
        candidate.audioMaster = {
          ...candidate.audioMaster,
          generation: { ...candidate.audioMaster.generation, manifestSha256: prepared.sha256 },
          manifest: prepared.manifest,
          artifact: { ...candidate.audioMaster.artifact, objectKey },
        };
        candidate.audioMix = { ...candidate.audioMix, manifest: rebuildAudioManifest(candidate, (identity) => {
          const narration = identity.narration as MutableRecord;
          narration.artifactObjectKey = objectKey;
          narration.manifestSha256 = prepared.sha256;
        }) };
      },
    },
    {
      name: "Audio Master normalization mode divergent with coordinated hashes",
      mutate: (candidate) => {
        const { schemaVersion: _schemaVersion, ...manifestInput } = candidate.audioMaster.manifest;
        const prepared = prepareAudioMasterManifest({ ...manifestInput, normalizationMode: "SKIPPED_SILENT_INPUT" });
        candidate.audioMaster = {
          ...candidate.audioMaster,
          generation: { ...candidate.audioMaster.generation, manifestSha256: prepared.sha256 },
          manifest: prepared.manifest,
        };
        candidate.audioMix = { ...candidate.audioMix, manifest: rebuildAudioManifest(candidate, (identity) => {
          (identity.narration as MutableRecord).manifestSha256 = prepared.sha256;
        }) };
      },
    },
    {
      name: "Audio Master assessment divergent",
      mutate: (candidate) => { candidate.audioMaster = { ...candidate.audioMaster, assessment: { ...candidate.audioMaster.assessment, assessmentHash: jsonHash({ assessment: "foreign" }) } }; },
    },
    {
      name: "Audio Master quality policy divergent",
      mutate: (candidate) => { candidate.audioMaster = { ...candidate.audioMaster, assessment: { ...candidate.audioMaster.assessment, policyHash: jsonHash({ policy: "foreign" }) } }; },
    },
    {
      name: "Audio Master quality manifest schema divergent",
      mutate: (candidate) => { candidate.audioMaster = { ...candidate.audioMaster, assessment: { ...candidate.audioMaster.assessment, manifestSchemaVersion: "audio-quality-manifest.foreign" } }; },
    },
  ];
  for (const attack of attacks) await t.test(attack.name, () => { const candidate = cloneInput(input); attack.mutate(candidate); assert.throws(() => prepareArtifactManifestV1(candidate), evidenceInvalid); });
});

test("S9-007 independently replays NarrativeTiming mapping instead of trusting a coordinated timing hash", async () => {
  const { input } = await loadGraph();
  const candidate = cloneInput(input);
  const timing = structuredClone(candidate.narrativeTiming);
  const units = timing.units.map((unit) => ({ ...unit }));
  assert.equal(timing.provenance, "PROVIDER_MARKS");
  assert.equal(units[1]!.providerTimeMs, 1_000);
  units[1]!.providerTimeMs = 999;
  const timingHash = computeNarrativeTimingContentHashV1({ ...timing, units });
  candidate.narrativeTiming = createNarrativeTiming({ ...timing, units, timingHash });
  assert.throws(
    () => prepareArtifactManifestV1(candidate),
    (error: unknown) => error instanceof ArtifactManifestError
      && error.code === "ARTIFACT_MANIFEST_EVIDENCE_INVALID"
      && error.cause instanceof ArtifactManifestError
      && /exact READY authority/u.test(error.cause.message),
  );
});

test("S9-007 rejects missing, supplemental, duplicated, and divergent Segment authorities", async (t) => {
  const { input } = await loadGraph();
  const attacks: ReadonlyArray<Readonly<{ readonly name: string; readonly mutate: (candidate: MutableArtifactManifestInput) => void }>> = [
    { name: "segment missing", mutate: (candidate) => { candidate.segments = candidate.segments.slice(0, -1); } },
    { name: "segment supplemental", mutate: (candidate) => { candidate.segments = [...candidate.segments, structuredClone(candidate.segments.at(-1)!)]; } },
    { name: "segment duplicated", mutate: (candidate) => { const segments = [...candidate.segments]; segments[1] = structuredClone(segments[0]!); candidate.segments = segments; } },
    { name: "segment divergent", mutate: (candidate) => { const segments = candidate.segments.map((segment) => ({ ...segment, bytes: Uint8Array.from(segment.bytes) })); segments[0]!.bytes[0] = segments[0]!.bytes[0]! ^ 1; candidate.segments = segments; } },
  ];
  for (const attack of attacks) await t.test(attack.name, () => { const candidate = cloneInput(input); attack.mutate(candidate); assert.throws(() => prepareArtifactManifestV1(candidate), evidenceInvalid); });
});

test("S9-007 rejects divergent VideoMaster, AudioMix, SubtitleBurn and runtime authorities", async (t) => {
  const { input } = await loadGraph();
  const cases: ReadonlyArray<Readonly<{ readonly name: string; readonly attack: () => CreateArtifactManifestInput }>> = [
    {
      name: "VideoMaster divergent",
      attack: () => {
        const candidate = cloneInput(input);
        candidate.videoMaster = { ...candidate.videoMaster, manifest: rebuildVideoManifest(candidate, (identity) => { const segments = identity.segments as MutableRecord[]; segments[0]!.renderIdentity = `${String(segments[0]!.renderIdentity)}-foreign`; }) };
        return candidate;
      },
    },
    {
      name: "AudioMix divergent",
      attack: () => {
        const candidate = cloneInput(input);
        candidate.audioMix = { ...candidate.audioMix, manifest: rebuildAudioManifest(candidate, (identity) => { (identity.narration as MutableRecord).artifactSha256 = jsonHash({ artifact: "foreign-audio-master" }); }) };
        return candidate;
      },
    },
    {
      name: "AudioMix embedded VideoMaster SHA divergent",
      attack: () => {
        const candidate = cloneInput(input);
        candidate.audioMix = { ...candidate.audioMix, manifest: rebuildAudioManifest(candidate, (identity) => { (identity.videoMaster as MutableRecord).outputSha256 = jsonHash({ videoMaster: "foreign" }); }) };
        return candidate;
      },
    },
    {
      name: "AudioMix embedded VideoMaster bytes divergent",
      attack: () => {
        const candidate = cloneInput(input);
        candidate.audioMix = { ...candidate.audioMix, manifest: rebuildAudioManifest(candidate, (identity) => { const videoMaster = identity.videoMaster as MutableRecord; videoMaster.outputBytes = Number(videoMaster.outputBytes) + 1; }) };
        return candidate;
      },
    },
    {
      name: "SubtitleBurn divergent",
      attack: () => {
        const candidate = cloneInput(input);
        const subtitle = structuredClone(candidate.subtitleBurn.manifest) as MutableRecord;
        subtitle.outputSha256 = jsonHash({ media: "foreign-subtitle-burn" });
        resignSubtitleManifest(subtitle);
        candidate.subtitleBurn = { ...candidate.subtitleBurn, manifest: subtitle };
        return candidate;
      },
    },
    {
      name: "SubtitleBurn canonical ASS proof divergent",
      attack: () => {
        const candidate = cloneInput(input);
        const subtitle = structuredClone(candidate.subtitleBurn.manifest) as MutableRecord;
        subtitle.assSha256 = jsonHash({ ass: "foreign" });
        subtitle.assBytes = Number(subtitle.assBytes) + 1;
        resignSubtitleManifest(subtitle);
        candidate.subtitleBurn = { ...candidate.subtitleBurn, manifest: subtitle };
        return candidate;
      },
    },
    {
      name: "runtime divergent",
      attack: () => {
        const candidate = cloneInput(input);
        const subtitle = structuredClone(candidate.subtitleBurn.manifest) as MutableRecord;
        (subtitle.identity as MutableRecord).runtimeReportHash = jsonHash({ runtime: "foreign-runtime" });
        resignSubtitleManifest(subtitle);
        candidate.subtitleBurn = { ...candidate.subtitleBurn, manifest: subtitle };
        return candidate;
      },
    },
  ];
  for (const value of cases) await t.test(value.name, () => assert.throws(() => prepareArtifactManifestV1(value.attack()), evidenceInvalid));
});

test("S9-007 rejects QC report divergence, non-acceptable verdict, wrong media, runtime, and policy", async (t) => {
  const { input } = await loadGraph();
  const quality = input.qualityReport as FfprobeQualityReportV1;
  const badObservations = { ...quality.observations, audioStreamCount: quality.observations.audioStreamCount + 1 };
  const { contentHash: _contentHash, ...policyInput } = quality.policy;
  const foreignPolicy = createFfprobeQualityPolicyV1({ ...policyInput, policyId: `${policyInput.policyId}.foreign` });
  const cases: ReadonlyArray<Readonly<{ readonly name: string; readonly report: FfprobeQualityReportV1 }>> = [
    { name: "QC report Workspace divergent", report: rebuildQualityReport(quality, { workspaceId: "s9-007-foreign-workspace" }) },
    { name: "QC verdict non acceptable", report: rebuildQualityReport(quality, { observations: badObservations }) },
    { name: "QC media different", report: rebuildQualityReport(quality, { mediaSha256: jsonHash({ media: "not-the-subtitle-burn" }) }) },
    { name: "QC bytes divergent", report: rebuildQualityReport(quality, { mediaBytes: quality.mediaBytes + 1 }) },
    { name: "QC runtime divergent", report: rebuildQualityReport(quality, { runtimeReportHash: jsonHash({ runtime: "not-the-render-runtime" }) }) },
    { name: "QC policy/profile divergent", report: rebuildQualityReport(quality, { policy: foreignPolicy }) },
  ];
  assert.equal(cases[1]!.report.verdict, "FAIL");
  for (const value of cases) await t.test(value.name, () => assert.throws(() => prepareArtifactManifestV1({ ...cloneInput(input), qualityReport: value.report }), evidenceInvalid));
});

test("S9-007 rejects SHA, bytes, duration, duplicate, and conflict tampering", async (t) => {
  const { input } = await loadGraph();
  const cases: ReadonlyArray<Readonly<{ readonly name: string; readonly attack: () => CreateArtifactManifestInput }>> = [
    { name: "VideoMaster manifest SHA divergent", attack: () => { const candidate = cloneInput(input); const manifest = structuredClone(candidate.videoMaster.manifest) as MutableRecord; manifest.outputSha256 = jsonHash({ videoMaster: "tampered" }); candidate.videoMaster = { manifest }; return candidate; } },
    { name: "AudioMix bytes/SHA divergent", attack: () => { const candidate = cloneInput(input); candidate.audioMix.bytes[0] = candidate.audioMix.bytes[0]! ^ 1; return candidate; } },
    { name: "SubtitleBurn bytes/SHA divergent", attack: () => { const candidate = cloneInput(input); candidate.subtitleBurn.bytes[0] = candidate.subtitleBurn.bytes[0]! ^ 1; return candidate; } },
    { name: "duration divergent", attack: () => { const candidate = cloneInput(input); const audio = structuredClone(candidate.audioMix.manifest) as MutableRecord; ((audio.media as MutableRecord).durationMs as number) += 1; audio.contentHash = jsonHash(without(audio, "contentHash")); candidate.audioMix = { ...candidate.audioMix, manifest: audio }; return candidate; } },
  ];
  for (const value of cases) await t.test(value.name, () => assert.throws(() => prepareArtifactManifestV1(value.attack()), evidenceInvalid));

  const manifest = prepareArtifactManifestV1(input);
  for (const name of ["duplicate artifact", "conflicting artifact"] as const) {
    await t.test(name, () => {
      const draft = structuredClone(manifest) as unknown as MutableRecord;
      const artifacts = draft.artifacts as MutableRecord[];
      const duplicate = structuredClone(artifacts[0]!);
      if (name === "conflicting artifact") duplicate.outputSha256 = jsonHash({ conflict: duplicate.outputSha256 });
      artifacts.push(duplicate);
      resignArtifactManifest(draft);
      assert.throws(() => rehydrateArtifactManifestV1(draft, input), evidenceInvalid);
    });
  }
});

test("S9-007 promotion creates once, then reuses the exact immutable object without another put", async () => {
  const { input } = await loadGraph();
  const storage = new MemoryArtifactManifestStorage();
  const useCase = new CreateArtifactManifest(storage);
  const created = await useCase.execute(input);
  const putCount = storage.puts;
  const reused = await useCase.execute(input);
  assert.equal(created.outcome, "CREATED");
  assert.equal(reused.outcome, "REUSED");
  assert.equal(storage.puts, putCount);
  assert.equal(storage.objects.size, 1);
  assert.equal(storage.overwrites, 0);
  assert.deepEqual(reused.manifest, created.manifest);
  assert.deepEqual(reused.bytes, created.bytes);
});

test("S9-007 uncertain put reconciles an exact object and deterministic retry reuses it", async () => {
  const { input } = await loadGraph();
  const storage = new MemoryArtifactManifestStorage();
  storage.throwAfterWrite = true;
  const useCase = new CreateArtifactManifest(storage);
  const reconciled = await useCase.execute(input);
  const puts = storage.puts;
  const retried = await useCase.execute(input);
  assert.equal(reconciled.outcome, "REUSED");
  assert.equal(retried.outcome, "REUSED");
  assert.equal(storage.puts, puts);
  assert.equal(storage.objects.size, 1);
  const authority = { family: "ARTIFACT_MANIFEST", identity: reconciled.manifest.bundleIdentity, contentHash: reconciled.manifest.contentHash, objectStorageKey: reconciled.objectKey, checksum: bytesHash(reconciled.bytes), idempotencyKey: reconciled.manifest.bundleIdentity };
  const common = { sourceHarness: "packages/application/tests/artifact-manifest.test.ts", requestAuthority: authority, authorityBefore: authority, authorityAfter: { family: "ARTIFACT_MANIFEST", identity: retried.manifest.bundleIdentity, contentHash: retried.manifest.contentHash, objectStorageKey: retried.objectKey, checksum: bytesHash(retried.bytes), idempotencyKey: retried.manifest.bundleIdentity }, fault: { type: "UNKNOWN_ACK_OBJECT_PRESENT", observed: "PUT_THROW_AFTER_COMMIT" }, result: { kind: "STORAGE" as const, observed: "EXACT_MANIFEST_RECONCILED_AND_REUSED", classification: "RECONCILIATION_REQUIRED" }, reconciliationOperations: ["HEAD_EXACT", "GET_EXACT", "CANONICAL_REHYDRATION"], counters: { putAttempts: storage.puts, committedWrites: storage.committedWrites, reuseOrReconciliationCount: storage.reuseCount + 1, overwriteCount: storage.overwrites, durableCardinality: storage.objects.size }, states: { afterFault: "ACK_UNKNOWN_OBJECT_PRESENT", afterReconciliation: "EXACT_MANIFEST_PROVED", afterRetry: "REUSED_WITHOUT_RENDER_OR_MUX" }, observations: { firstOutcome: reconciled.outcome, retryOutcome: retried.outcome, newRenderCalls: 0, newMuxCalls: 0 } } as const;
  await recordS9009ScenarioFragment({ scenarioId: "S9-009-002", sourceId: "artifact-promotion-crash", ...common });
  await recordS9009ScenarioFragment({ scenarioId: "S9-009-011", sourceId: "artifact-manifest-rehydrate", ...common });
});

test("S9-007 uncertain put with no observable object requires reconciliation", async () => {
  const { input } = await loadGraph();
  const storage = new MemoryArtifactManifestStorage();
  storage.throwBeforeWrite = true;
  await assert.rejects(() => new CreateArtifactManifest(storage).execute(input), reconciliationRequired);
  assert.equal(storage.objects.size, 0);
});

test("S9-007 divergent stored metadata or bytes fail permanently without overwrite", async (t) => {
  const { input } = await loadGraph();
  for (const kind of ["metadata", "bytes"] as const) {
    await t.test(kind, async () => {
      const storage = new MemoryArtifactManifestStorage();
      const useCase = new CreateArtifactManifest(storage);
      const initial = await useCase.execute(input);
      if (kind === "metadata") storage.replaceObject(initial.objectKey, { sizeBytes: initial.bytes.byteLength + 1 });
      else {
        const attacked = Uint8Array.from(initial.bytes);
        attacked[0] = attacked[0]! ^ 1;
        storage.replaceBytes(initial.objectKey, attacked);
      }
      const puts = storage.puts;
      await assert.rejects(() => useCase.execute(input), objectDivergent);
      assert.equal(storage.puts, puts);
      assert.equal(storage.overwrites, 0);
    });
  }
});

test("S9-007 HEAD and GET uncertainty are classified for reconciliation", async (t) => {
  const { input } = await loadGraph();
  await t.test("HEAD error", async () => {
    const storage = new MemoryArtifactManifestStorage();
    storage.headFailure = true;
    await assert.rejects(() => new CreateArtifactManifest(storage).execute(input), reconciliationRequired);
    assert.equal(storage.puts, 0);
  });
  await t.test("GET error", async () => {
    const storage = new MemoryArtifactManifestStorage();
    const useCase = new CreateArtifactManifest(storage);
    await useCase.execute(input);
    storage.getFailure = true;
    await assert.rejects(() => useCase.execute(input), reconciliationRequired);
  });
});

test("S9-007 Artifact Manifest contains no sensitive material or host-local path", async () => {
  const { input } = await loadGraph();
  const manifest = prepareArtifactManifestV1(input);
  assert.doesNotThrow(() => assertArtifactManifestSafeJsonV1(manifest));
  assert.doesNotMatch(canonical(manifest as unknown as Json), /(?:authorization|bearer|api[_-]?key|secret|token|signature|x-amz|[A-Za-z]:[\\/]|\\\\|"\/(?:home|mnt|tmp|var\/tmp|scratch))/iu);
  for (const artifact of manifest.artifacts) {
    assert.match(artifact.outputSha256, /^[0-9a-f]{64}$/u);
    assert(artifact.outputBytes > 0);
  }
  assert.equal(bytesHash(new Uint8Array(await readFile(resolve(evidenceRoot, "video-master.mp4")))), (input.videoMaster.manifest as VideoMasterManifestV1).outputSha256);
  assert.equal(bytesHash(input.audioMix.bytes), (input.audioMix.manifest as AudioMixManifestV1).outputSha256);
  assert.equal(bytesHash(input.subtitleBurn.bytes), (input.subtitleBurn.manifest as SubtitleBurnManifestV1).outputSha256);
});
