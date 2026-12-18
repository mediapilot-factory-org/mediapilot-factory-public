import { createHash } from "node:crypto";

import {
  approvedVarietyPolicyV1,
  computeNarrativeTimingContentHashV1,
  createNarrativeTiming,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  createScriptVersion,
  createTemplateVersionV1,
  createVideoMasterIdentityV1,
  evaluateVarietyV1,
  officialVideoConcatPolicyV1,
  officialVideoRenderProfileV1,
  validateRenderPlanFreezeV1,
  type ScriptOutputV1,
} from "@mediapilot/domain";

import {
  prepareVideoMasterManifestV1,
  type BurnSubtitlesInput,
  type VideoFfmpegRuntimeProofV1,
  type VideoMasterMediaProbeV1,
} from "../src/index.js";

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
const canonical = (value: Json): string => value === null || typeof value !== "object" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
const sha = (value: string): string => createHash("sha256").update(value).digest("hex");
const shaBytes = (value: Uint8Array): string => createHash("sha256").update(value).digest("hex");
const digest = (character: string): string => character.repeat(64);
export function fixtureMp4(seed: number): Uint8Array { const bytes = new Uint8Array(128); bytes.fill(seed); bytes.set(new TextEncoder().encode("ftyp"), 4); return bytes; }

export const subtitleTestRuntime: VideoFfmpegRuntimeProofV1 = Object.freeze({ schemaVersion: "video-ffmpeg-runtime-proof.v1", runtimeVersion: "test-runtime-v1", ffmpegVersion: "8.1", ffprobeVersion: "8.1", imageReference: `registry.test/ffmpeg@sha256:${digest("8")}`, imageDigest: digest("8"), platform: "linux", architecture: "amd64", capabilities: Object.freeze(["encoder:libx264"]), capabilitiesHash: sha(canonical(["encoder:libx264"])), reportHash: digest("9") });

export function createCanonicalSubtitleBurnInput(options: Readonly<{ readonly texts?: readonly [string, string, string]; readonly scriptEstimatedDurationMs?: number; readonly timingDurationsMs?: readonly [number, number, number] }> = {}): BurnSubtitlesInput {
  const texts = options.texts ?? ["Introduction sûre.", "Texte principal lisible.", "Conclusion finale."];
  const scriptEstimatedDurationMs = options.scriptEstimatedDurationMs ?? 4_000;
  const timingDurationsMs = options.timingDurationsMs ?? [1_000, 1_000, 1_000];
  const audioDurationMs = timingDurationsMs.reduce((total, duration) => total + duration, 0);
  const estimatedBase = Math.floor(scriptEstimatedDurationMs / 3); const estimatedRemainder = scriptEstimatedDurationMs % 3;
  const estimatedUnitDurations = [0, 1, 2].map((index) => estimatedBase + (index < estimatedRemainder ? 1 : 0));
  const output: ScriptOutputV1 = { titleCandidate: "Titre", hook: texts[0], sections: [{ heading: "Corps", narration: texts[1], factIds: ["fact-1"], visualIntent: "Visuel" }], conclusion: texts[2], metadata: { wordCount: 7, estimatedDurationSeconds: scriptEstimatedDurationMs / 1_000 }, warnings: [] };
  const scriptVersion = createScriptVersion({ id: "script-v1", storyId: "story-v1", versionNumber: 1, formatKey: "standard", promptVersionId: "prompt-v1", providerRunId: null, language: "fr", storyVersion: 1, factsVersion: 1, outputSchemaId: "script-output-v1", inputHash: digest("1"), outputHash: sha(canonical(output as unknown as Json)), structuredOutput: output, titleCandidate: output.titleCandidate, scriptText: texts.join("\n\n"), wordCount: output.metadata.wordCount, estimatedDurationMs: scriptEstimatedDurationMs, factMap: { version: 1, units: [{ position: 1, factIds: [] }, { position: 2, factIds: ["fact-1"] }, { position: 3, factIds: [] }] }, status: "APPROVED", approvedBy: "reviewer", approvedAt: new Date("2026-08-09T10:00:01.000Z"), createdAt: new Date("2026-08-09T10:00:00.000Z"), units: [{ id: "unit-1", scriptVersionId: "script-v1", position: 1, unitType: "HOOK", text: texts[0], visualIntent: "Hook", factIds: [], estimatedDurationMs: estimatedUnitDurations[0]! }, { id: "unit-2", scriptVersionId: "script-v1", position: 2, unitType: "FACT", text: texts[1], visualIntent: "Visuel", factIds: ["fact-1"], estimatedDurationMs: estimatedUnitDurations[1]! }, { id: "unit-3", scriptVersionId: "script-v1", position: 3, unitType: "OUTRO", text: texts[2], visualIntent: "Outro", factIds: [], estimatedDurationMs: estimatedUnitDurations[2]! }] });
  const timingBase = { timingId: "timing-v1", workspaceId: "workspace-v1", generationId: "audio-generation-v1", artifactId: "audio-artifact-v1", scriptVersionId: scriptVersion.id, schemaVersion: "narrative-timing-v1", mapperVersion: "narrative-timing-mapper-v1", estimationAlgorithmVersion: "segment-estimate-codepoints-pauses-largest-remainder-v1", ssmlBuilderVersion: "audio-master-ssml-v2", provenance: "SEGMENT_ESTIMATE" as const, audioDurationMs, unitCount: 3, status: "READY" as const, units: scriptVersion.units.map((unit, index) => { const startMs = timingDurationsMs.slice(0, index).reduce((total, duration) => total + duration, 0); const durationMs = timingDurationsMs[index]!; return { scriptUnitId: unit.id, position: unit.position, unitType: unit.unitType, markName: `nt-v1-p${String(index + 1).padStart(6, "0")}-${String(index + 1).repeat(16)}`, startMs, endMs: startMs + durationMs, durationMs, provenance: "SEGMENT_ESTIMATE" as const, providerTimeMs: null }; }), createdAt: new Date("2026-08-09T10:00:02.000Z"), readyAt: new Date("2026-08-09T10:00:03.000Z"), invalidAt: null, invalidCode: null };
  const narrativeTiming = createNarrativeTiming({ ...timingBase, timingHash: computeNarrativeTimingContentHashV1(timingBase) });
  const templateVersion = createTemplateVersionV1({ templateVersionId: "template-v1", workspaceId: "workspace-v1", channelProfileId: "channel-v1", versionNumber: 1, templateVersion: "1.0.0", status: "PUBLISHED", canvas: { width: 1920, height: 1080, aspectRatio: "16:9" }, duration: { formatClass: "STANDARD", minimumDesiredMs: 510_000, targetMs: 555_000, maximumDesiredMs: 600_000, audioMasterAuthoritative: true }, maximumConcurrentAssets: 3, zones: [{ name: "INTRO", layoutId: "layout-intro", typographyId: "type-intro", minimumDurationMs: 170_000, maximumDurationMs: 200_000 }, { name: "BODY", layoutId: "layout-body", typographyId: "type-body", minimumDurationMs: 170_000, maximumDurationMs: 200_000 }, { name: "OUTRO", layoutId: "layout-outro", typographyId: "type-outro", minimumDurationMs: 170_000, maximumDurationMs: 200_000 }], createdAt: "2026-08-09T10:00:00.000Z", publishedBy: "reviewer", publishedAt: "2026-08-09T10:00:01.000Z" });
  const scenes = narrativeTiming.units.map((unit) => ({ sceneId: `scene-${unit.position}`, position: unit.position, startMs: unit.startMs, endMs: unit.endMs, durationMs: unit.durationMs, narrativeUnitIds: [unit.scriptUnitId], layoutId: null, assets: [] }));
  const sourceRenderPlan = createRenderPlanV1({ renderPlanId: "plan-v1", workspaceId: "workspace-v1", channelProfileId: "channel-v1", productionRunId: "run-v1", versionNumber: 1, status: "VALIDATED", scriptVersionId: scriptVersion.id, scriptContentHash: scriptVersion.outputHash, audioMaster: { generationId: narrativeTiming.generationId, artifactId: narrativeTiming.artifactId, artifactSha256: digest("2"), durationMs: audioDurationMs }, narrativeTiming: { timingId: narrativeTiming.timingId, timingHash: narrativeTiming.timingHash, scriptVersionId: narrativeTiming.scriptVersionId, generationId: narrativeTiming.generationId, artifactId: narrativeTiming.artifactId, durationMs: audioDurationMs, units: narrativeTiming.units.map((unit) => ({ scriptUnitId: unit.scriptUnitId, position: unit.position, startMs: unit.startMs, endMs: unit.endMs })) }, templateVersion: { templateVersionId: templateVersion.templateVersionId, templateVersion: templateVersion.templateVersion, contentHash: templateVersion.contentHash }, varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds }, scenes, createdAt: "2026-08-09T10:00:04.000Z", validatedAt: "2026-08-09T10:00:05.000Z", frozenAt: null, supersededAt: null });
  const sceneSelections = scenes.map((scene) => ({ sceneId: scene.sceneId, outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null }));
  const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] });
  const freeze = createRenderPlanFreezeV1({ sourceRenderPlan, varietyReport, sceneSelections, historicalRenderPlans: [], assets: [], storyId: scriptVersion.storyId, frozenAt: "2026-08-09T10:00:06.000Z" });
  const validationReport = validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: [] });
  if (validationReport.verdict !== "PASS") throw new Error("Subtitle fixture freeze must pass.");
  const segments = scenes.map((scene, index) => ({ sceneId: scene.sceneId, position: scene.position, frameCount: scene.durationMs * 30 / 1_000, durationMs: scene.durationMs, renderIdentity: `segment-render.v1:${String(index + 3).repeat(64)}`, manifestContentHash: String(index + 4).repeat(64), outputSha256: String(index + 5).repeat(64), outputBytes: 64 }));
  const identity = createVideoMasterIdentityV1({ workspaceId: freeze.workspaceId, channelProfileId: freeze.channelProfileId, renderPlanId: freeze.renderPlanId, freezeIdentity: freeze.freezeIdentity, freezeContentHash: freeze.freezeContentHash, validationReportContentHash: validationReport.contentHash, renderProfileContentHash: officialVideoRenderProfileV1.contentHash, concatPolicyContentHash: officialVideoConcatPolicyV1.contentHash, runtimeReportHash: subtitleTestRuntime.reportHash, segments });
  const boundaries = segments.slice(0, -1).map((_, index) => { const frame = segments.slice(0, index + 1).reduce((total, segment) => total + segment.frameCount, 0); return { afterScenePosition: index + 1, expectedCumulativeFrame: frame, expectedTimestampTicks: frame * 3_000, observedFrameBefore: { index: frame - 1, timestampTicks: (frame - 1) * 3_000, durationTicks: 3_000 as const }, observedFrameAfter: { index: frame, timestampTicks: frame * 3_000, durationTicks: 3_000 as const }, deviationTicks: 0 as const, verdict: "PASS" as const }; });
  const bytes = fixtureMp4(7);
  const frameCount = audioDurationMs * 30 / 1_000;
  const media: VideoMasterMediaProbeV1 = { codecName: "h264", profile: "High", level: 40, pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000", frameCount, durationMs: audioDurationMs, audioStreamCount: 0, startTimeMs: 0, timeline: { schemaVersion: "video-master-timeline-proof.v1", timeBase: "1/90000", packetCount: frameCount, firstDtsTicks: -6_000, lastDtsTicks: (frameCount - 3) * 3_000, packetDtsMonotonic: true, frameDurationTicks: 3_000, frameCount, firstFrame: { index: 0, timestampTicks: 0, durationTicks: 3_000 }, lastFrame: { index: frameCount - 1, timestampTicks: (frameCount - 1) * 3_000, durationTicks: 3_000 }, presentationContinuous: true, boundaries } };
  const file = Object.freeze({
    filePath: "/tmp/mediapilot-subtitle-fixture-video-master.mp4",
    sizeBytes: bytes.byteLength,
    sha256: shaBytes(bytes),
  });
  return Object.freeze({
    freeze,
    validationReport,
    scriptVersion,
    narrativeTiming,
    templateVersion,
    videoMaster: Object.freeze({
      manifest: prepareVideoMasterManifestV1(identity, { file, media }),
      file,
    }),
    runtime: subtitleTestRuntime,
  });
}
