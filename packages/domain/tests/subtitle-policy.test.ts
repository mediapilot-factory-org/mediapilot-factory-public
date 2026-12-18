import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  DomainError,
  computeNarrativeTimingContentHashV1,
  createNarrativeTiming,
  createScriptVersion,
  createSubtitleTrackV1,
  createTemplateVersionV1,
  officialSubtitleRenderPolicyV1,
  rehydrateSubtitleTrackV1,
  renderSubtitleTrackAssV1,
  type ScriptOutputV1,
} from "../src/index.js";

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
const canonical = (value: Json): string => value === null || typeof value !== "object" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
const sha = (value: Json): string => createHash("sha256").update(canonical(value)).digest("hex");

function evidence(
  texts: readonly [string, string, string] = ["Introduction sûre.", "Texte principal très lisible.", "Conclusion finale."],
  options: Readonly<{ readonly scriptEstimatedDurationMs?: number; readonly timingDurationsMs?: readonly [number, number, number]; readonly introLayoutId?: string; readonly bodyTypographyId?: string }> = {},
) {
  const scriptEstimatedDurationMs = options.scriptEstimatedDurationMs ?? 3_000;
  const timingDurationsMs = options.timingDurationsMs ?? [1_000, 1_000, 1_000];
  const estimatedBase = Math.floor(scriptEstimatedDurationMs / 3);
  const estimatedRemainder = scriptEstimatedDurationMs % 3;
  const estimatedUnitDurations = [0, 1, 2].map((index) => estimatedBase + (index < estimatedRemainder ? 1 : 0));
  const output: ScriptOutputV1 = {
    titleCandidate: "Titre",
    hook: texts[0],
    sections: [{ heading: "Corps", narration: texts[1], factIds: ["fact-1"], visualIntent: "Visuel" }],
    conclusion: texts[2],
    metadata: { wordCount: 8, estimatedDurationSeconds: scriptEstimatedDurationMs / 1_000 },
    warnings: [],
  };
  const scriptVersion = createScriptVersion({
    id: "script-v1", storyId: "story-v1", versionNumber: 1, formatKey: "standard", promptVersionId: "prompt-v1", providerRunId: null, language: "fr", storyVersion: 1, factsVersion: 1, outputSchemaId: "script-output-v1", inputHash: "1".repeat(64), outputHash: sha(output as unknown as Json), structuredOutput: output, titleCandidate: output.titleCandidate, scriptText: texts.join("\n\n"), wordCount: output.metadata.wordCount, estimatedDurationMs: scriptEstimatedDurationMs, factMap: { version: 1, units: [{ position: 1, factIds: [] }, { position: 2, factIds: ["fact-1"] }, { position: 3, factIds: [] }] }, status: "APPROVED", approvedBy: "reviewer", approvedAt: new Date("2026-08-09T10:00:01.000Z"), createdAt: new Date("2026-08-09T10:00:00.000Z"), units: [
      { id: "unit-intro", scriptVersionId: "script-v1", position: 1, unitType: "HOOK", text: texts[0], visualIntent: "Hook", factIds: [], estimatedDurationMs: estimatedUnitDurations[0]! },
      { id: "unit-body", scriptVersionId: "script-v1", position: 2, unitType: "FACT", text: texts[1], visualIntent: "Visuel", factIds: ["fact-1"], estimatedDurationMs: estimatedUnitDurations[1]! },
      { id: "unit-outro", scriptVersionId: "script-v1", position: 3, unitType: "OUTRO", text: texts[2], visualIntent: "Outro", factIds: [], estimatedDurationMs: estimatedUnitDurations[2]! },
    ],
  });
  const timingBase = {
    timingId: "timing-v1", workspaceId: "workspace-v1", generationId: "audio-generation-v1", artifactId: "audio-artifact-v1", scriptVersionId: scriptVersion.id, schemaVersion: "narrative-timing-v1", mapperVersion: "narrative-timing-mapper-v1", estimationAlgorithmVersion: "segment-estimate-codepoints-pauses-largest-remainder-v1", ssmlBuilderVersion: "audio-master-ssml-v2", provenance: "SEGMENT_ESTIMATE" as const, audioDurationMs: timingDurationsMs.reduce((total, duration) => total + duration, 0), unitCount: 3, status: "READY" as const, units: scriptVersion.units.map((unit, index) => { const startMs = timingDurationsMs.slice(0, index).reduce((total, duration) => total + duration, 0); const durationMs = timingDurationsMs[index]!; return { scriptUnitId: unit.id, position: unit.position, unitType: unit.unitType, markName: `nt-v1-p${String(index + 1).padStart(6, "0")}-${String(index + 1).repeat(16)}`, startMs, endMs: startMs + durationMs, durationMs, provenance: "SEGMENT_ESTIMATE" as const, providerTimeMs: null }; }), createdAt: new Date("2026-08-09T10:00:02.000Z"), readyAt: new Date("2026-08-09T10:00:03.000Z"), invalidAt: null, invalidCode: null,
  };
  const narrativeTiming = createNarrativeTiming({ ...timingBase, timingHash: computeNarrativeTimingContentHashV1(timingBase) });
  const templateVersion = createTemplateVersionV1({ templateVersionId: "template-v1", workspaceId: "workspace-v1", channelProfileId: "channel-v1", versionNumber: 1, templateVersion: "1.0.0", status: "PUBLISHED", canvas: { width: 1920, height: 1080, aspectRatio: "16:9" }, duration: { formatClass: "STANDARD", minimumDesiredMs: 510_000, targetMs: 555_000, maximumDesiredMs: 600_000, audioMasterAuthoritative: true }, maximumConcurrentAssets: 3, zones: [{ name: "INTRO", layoutId: options.introLayoutId ?? "layout-intro", typographyId: "type-intro", minimumDurationMs: 170_000, maximumDurationMs: 200_000 }, { name: "BODY", layoutId: "layout-body", typographyId: options.bodyTypographyId ?? "type-body", minimumDurationMs: 170_000, maximumDurationMs: 200_000 }, { name: "OUTRO", layoutId: "layout-outro", typographyId: "type-outro", minimumDurationMs: 170_000, maximumDurationMs: 200_000 }], createdAt: "2026-08-09T10:00:00.000Z", publishedBy: "reviewer", publishedAt: "2026-08-09T10:00:01.000Z" });
  return { scriptVersion, narrativeTiming, templateVersion };
}

test("derives one canonical track only from approved script, READY timing, and published template", () => {
  const source = evidence(); const first = createSubtitleTrackV1(source); const second = createSubtitleTrackV1(source);
  assert.deepEqual(first, second); assert.deepEqual(first.cues.map((cue) => cue.zone), ["INTRO", "BODY", "OUTRO"]); assert.deepEqual(first.cues.map((cue) => cue.sourceScriptUnitIds[0]), source.scriptVersion.units.map((unit) => unit.id));
  assert.equal(first.scriptVersionHash, source.scriptVersion.outputHash); assert.equal(first.narrativeTimingHash, source.narrativeTiming.timingHash); assert.equal(first.templateVersionHash, source.templateVersion.contentHash); assert.deepEqual(rehydrateSubtitleTrackV1(structuredClone(first)), first);
  const ass = renderSubtitleTrackAssV1(first); assert.match(ass, /WrapStyle: 2/u); assert.equal((ass.match(/^Dialogue:/gmu) ?? []).length, 3); assert(!ass.includes("{\\"));
});

test("accepts the canonical French regional language used by production scripts", () => {
  const source = evidence();
  const scriptVersion = createScriptVersion({ ...source.scriptVersion, language: "fr-FR" });
  const track = createSubtitleTrackV1({ ...source, scriptVersion });
  assert.equal(track.scriptVersionId, scriptVersion.id);
});

test("uses real NarrativeTiming duration when ScriptVersion estimation differs", () => {
  const source = evidence(undefined, { scriptEstimatedDurationMs: 4_000 });
  const track = createSubtitleTrackV1(source);
  assert.equal(source.scriptVersion.estimatedDurationMs, 4_000);
  assert.equal(source.narrativeTiming.audioDurationMs, 3_000);
  assert.equal(track.cues[0]!.startMs, 0);
  assert.equal(track.cues.at(-1)!.endMs, 3_000);
});

test("deterministically segments a long ScriptUnit and exactly partitions its authoritative timing", () => {
  const long = "Cette introduction contient plusieurs groupes de mots lisibles pour produire des sous titres segmentes sans depasser les limites publiees";
  const source = evidence([long, "Corps lisible", "Conclusion finale"], { scriptEstimatedDurationMs: 14_000, timingDurationsMs: [10_000, 1_000, 1_000] });
  const first = createSubtitleTrackV1(source); const second = createSubtitleTrackV1(source);
  assert.deepEqual(first, second);
  const cues = first.cues.filter((cue) => cue.sourceScriptUnitIds[0] === "unit-intro");
  assert(cues.length > 1); assert.equal(cues[0]!.startMs, 0); assert.equal(cues.at(-1)!.endMs, 10_000);
  assert(cues.every((cue, index) => index === 0 || cue.startMs === cues[index - 1]!.endMs));
  assert(cues.every((cue) => cue.endMs - cue.startMs >= 1_000 && cue.endMs - cue.startMs <= 7_000));
  assert.equal(cues.flatMap((cue) => cue.lines).join(" "), long);
});

test("rejects ScriptUnit text/time density that cannot be segmented within cue bounds", () => {
  const dense = Array.from({ length: 30 }, (_, index) => `mot${index}`).join(" ");
  assert.throws(() => createSubtitleTrackV1(evidence([dense, "Corps", "Fin"], { timingDurationsMs: [2_000, 1_000, 1_000] })), (error: unknown) => error instanceof DomainError && error.code === "SUBTITLE_TRACK_INVALID");
});

test("rejects canonical published TemplateVersions whose layout or typography is unsupported", () => {
  for (const source of [evidence(undefined, { introLayoutId: "layout-foreign" }), evidence(undefined, { bodyTypographyId: "typography-foreign" })]) {
    assert.throws(() => createSubtitleTrackV1(source), (error: unknown) => error instanceof DomainError && error.code === "SUBTITLE_TRACK_INVALID");
  }
});

test("published geometry proves every accepted line and two-line cue fits every fixed zone", () => {
  const policy = officialSubtitleRenderPolicyV1;
  assert.equal(policy.geometry.maximumRenderedLineWidthPx, policy.segmentation.maximumLineCodePoints * policy.geometry.maximumGlyphAdvancePx + 2 * policy.typography.outlinePx + policy.typography.shadowPx);
  assert.equal(policy.geometry.maximumRenderedCueHeightPx, policy.segmentation.maximumLines * policy.geometry.maximumLineBoxHeightPx + 2 * policy.typography.outlinePx + policy.typography.shadowPx);
  for (const zone of policy.safeZones) { assert(zone.width > policy.geometry.maximumRenderedLineWidthPx); assert(zone.height > policy.geometry.maximumRenderedCueHeightPx); }
  const wide = `${"W".repeat(24)} ${"W".repeat(23)}`; const track = createSubtitleTrackV1(evidence([wide, wide, wide])); assert(track.cues.every((cue) => cue.lines.length === 2)); assert(track.cues.every((cue) => cue.lines.every((line) => [...line].length <= 24)));
});

test("rejects recalculated but divergent canonical evidence before track creation", () => {
  const source = evidence();
  const variants = [
    { ...source, scriptVersion: { ...source.scriptVersion, outputHash: "f".repeat(64) } },
    { ...source, scriptVersion: { ...source.scriptVersion, status: "REVIEW", approvedAt: null, approvedBy: null } },
    { ...source, scriptVersion: { ...source.scriptVersion, language: "en-US" } },
    { ...source, narrativeTiming: { ...source.narrativeTiming, timingHash: "e".repeat(64) } },
    { ...source, narrativeTiming: { ...source.narrativeTiming, status: "CREATING", readyAt: null } },
    { ...source, templateVersion: { ...source.templateVersion, workspaceId: "foreign-workspace" } },
    { ...source, templateVersion: { ...source.templateVersion, status: "DRAFT", publishedBy: null, publishedAt: null } },
  ];
  for (const variant of variants) assert.throws(() => createSubtitleTrackV1(variant as never), (error: unknown) => error instanceof DomainError && error.code === "SUBTITLE_TRACK_INVALID");
});

test("rejects text that cannot satisfy the finite font and geometry contract", () => {
  for (const texts of [
    [`${"W".repeat(25)} court`, "Corps", "Fin"],
    ["ligne une assez longue ligne deux encore ligne trois", "Corps", "Fin"],
    ["Emoji 😀 interdit", "Corps", "Fin"],
    ["balise {\\pos(0,0)}", "Corps", "Fin"],
  ] as const) assert.throws(() => createSubtitleTrackV1(evidence(texts)), (error: unknown) => error instanceof DomainError && error.code === "SUBTITLE_TRACK_INVALID");
});

test("strict track rehydration rejects policy, safe-zone, cue, and hash tampering", () => {
  const track = createSubtitleTrackV1(evidence());
  for (const mutate of [
    (value: Record<string, unknown>) => { value.policyContentHash = "f".repeat(64); },
    (value: Record<string, unknown>) => { (value.safeZones as Array<Record<string, unknown>>)[0]!.width = 400; },
    (value: Record<string, unknown>) => { ((value.cues as Array<Record<string, unknown>>)[0]!.lines as string[])[0] = "W".repeat(25); },
    (value: Record<string, unknown>) => { value.unknown = true; },
  ]) { const candidate = structuredClone(track) as unknown as Record<string, unknown>; mutate(candidate); assert.throws(() => rehydrateSubtitleTrackV1(candidate), DomainError); }
});
