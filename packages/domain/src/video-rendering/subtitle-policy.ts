import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";
import {
  computeNarrativeTimingContentHashV1,
  createNarrativeTiming,
  type NarrativeTiming,
} from "../narrative-timing/narrative-timing.js";
import { createScriptVersion, type ScriptUnitType, type ScriptVersion } from "../script/script.js";
import {
  assertTemplateVersionIsPublished,
  createTemplateVersionV1,
  type TemplateVersionV1,
} from "../template/template-version.js";

export type SubtitleZoneNameV1 = "INTRO" | "BODY" | "OUTRO";

export interface SubtitleSafeZoneV1 {
  readonly name: SubtitleZoneNameV1;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SubtitleRenderPolicyV1 {
  readonly schemaVersion: "subtitle-render-policy.v1";
  readonly policyVersion: "mediapilot.subtitle-render.v1";
  readonly status: "PUBLISHED";
  readonly intermediateFormat: "ASS_V4PLUS";
  readonly canvas: Readonly<{ readonly width: 1920; readonly height: 1080 }>;
  readonly safeZones: readonly SubtitleSafeZoneV1[];
  readonly templateBindings: readonly Readonly<{
    readonly zone: SubtitleZoneNameV1;
    readonly layoutId: "layout-intro" | "layout-body" | "layout-outro";
    readonly typographyId: "type-intro" | "type-body" | "type-outro";
  }>[];
  readonly typography: Readonly<{
    readonly fontFamily: "DejaVu Sans";
    readonly fontStyle: "Book";
    readonly fontFilePath: "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";
    readonly fontDirectoryPath: "/usr/share/fonts/truetype/dejavu";
    readonly fontFileSha256: "ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280";
    readonly fallbackFamilies: readonly [];
    readonly fallbackBehaviour: "FORBIDDEN";
    readonly fontSizePx: 52;
    readonly outlinePx: 3;
    readonly shadowPx: 1;
    readonly primaryColourAss: "&H00FFFFFF";
    readonly outlineColourAss: "&H00101010";
    readonly alignment: 2;
  }>;
  readonly geometry: Readonly<{
    readonly assWrapStyle: 2;
    readonly maximumGlyphAdvancePx: 64;
    readonly maximumLineBoxHeightPx: 72;
    readonly maximumRenderedLineWidthPx: 1543;
    readonly maximumRenderedCueHeightPx: 151;
  }>;
  readonly segmentation: Readonly<{
    readonly maximumCueCount: 2_000;
    readonly maximumTrackBytes: 262_144;
    readonly maximumCueTextCodePoints: 48;
    readonly maximumLineCodePoints: 24;
    readonly maximumLines: 2;
    readonly minimumCueDurationMs: 1_000;
    readonly maximumCueDurationMs: 7_000;
    readonly wordBoundaryOnly: true;
    readonly unicodeNormalization: "NFC";
    readonly sourceLanguage: "fr";
    readonly glyphRepertoire: "DEJAVU_SANS_FRENCH_MVP_V1";
  }>;
  readonly security: Readonly<{ readonly controlCharacters: "REJECT"; readonly assOverrideTags: "REJECT"; readonly externalAttachments: "FORBIDDEN"; readonly fontSource: "PINNED_RUNTIME_ALLOWLIST" }>;
  readonly bounds: Readonly<{ readonly maximumMasterBytes: 536_870_912; readonly maximumOutputBytes: 536_870_912; readonly maximumCapturedOutputBytes: 65_536; readonly processTimeoutMs: 120_000; readonly globalConcurrency: 1 }>;
  readonly contentHash: string;
}

export interface SubtitleCueV1 {
  readonly cueId: string;
  readonly position: number;
  readonly sourceScriptUnitIds: readonly string[];
  readonly startMs: number;
  readonly endMs: number;
  readonly lines: readonly string[];
  readonly zone: SubtitleZoneNameV1;
}

export interface SubtitleTrackV1 {
  readonly schemaVersion: "subtitle-track.v1";
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly storyId: string;
  readonly scriptVersionId: string;
  readonly scriptVersionHash: string;
  readonly narrativeTimingId: string;
  readonly narrativeTimingHash: string;
  readonly templateVersionId: string;
  readonly templateVersion: string;
  readonly templateVersionHash: string;
  readonly safeZones: readonly SubtitleSafeZoneV1[];
  readonly cues: readonly SubtitleCueV1[];
  readonly policyContentHash: string;
  readonly contentHash: string;
}

export interface CreateSubtitleTrackV1Input {
  readonly scriptVersion: ScriptVersion;
  readonly narrativeTiming: NarrativeTiming;
  readonly templateVersion: TemplateVersionV1;
}

type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };
const canonical = (value: Canonical): string => value === null || typeof value !== "object" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
const sha = (value: Canonical | string): string => createHash("sha256").update(typeof value === "string" ? value : canonical(value), "utf8").digest("hex");
const freeze = <T>(value: T): T => { if (value !== null && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; };
const fail = (message: string): never => { throw new DomainError("SUBTITLE_TRACK_INVALID", message); };
const text = (value: unknown, field: string, maximum = 256): string => typeof value === "string" && value.trim() !== "" && value === value.trim() && value.length <= maximum && !/[\u0000-\u001f\u007f]/u.test(value) ? value : fail(`${field} must be bounded canonical text.`);
const hash = (value: unknown, field: string): string => typeof value === "string" && /^[0-9a-f]{64}$/u.test(value) ? value : fail(`${field} must be a lowercase SHA-256.`);

const safeZones = freeze([
  { name: "INTRO" as const, x: 180, y: 100, width: 1_560, height: 200 },
  { name: "BODY" as const, x: 120, y: 700, width: 1_680, height: 260 },
  { name: "OUTRO" as const, x: 180, y: 800, width: 1_560, height: 200 },
]);
const templateBindings = freeze([
  { zone: "INTRO" as const, layoutId: "layout-intro" as const, typographyId: "type-intro" as const },
  { zone: "BODY" as const, layoutId: "layout-body" as const, typographyId: "type-body" as const },
  { zone: "OUTRO" as const, layoutId: "layout-outro" as const, typographyId: "type-outro" as const },
]);
const policyPayload = freeze({
  schemaVersion: "subtitle-render-policy.v1" as const,
  policyVersion: "mediapilot.subtitle-render.v1" as const,
  status: "PUBLISHED" as const,
  intermediateFormat: "ASS_V4PLUS" as const,
  canvas: { width: 1920 as const, height: 1080 as const },
  safeZones,
  templateBindings,
  typography: { fontFamily: "DejaVu Sans" as const, fontStyle: "Book" as const, fontFilePath: "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf" as const, fontDirectoryPath: "/usr/share/fonts/truetype/dejavu" as const, fontFileSha256: "ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280" as const, fallbackFamilies: [] as const, fallbackBehaviour: "FORBIDDEN" as const, fontSizePx: 52 as const, outlinePx: 3 as const, shadowPx: 1 as const, primaryColourAss: "&H00FFFFFF" as const, outlineColourAss: "&H00101010" as const, alignment: 2 as const },
  geometry: { assWrapStyle: 2 as const, maximumGlyphAdvancePx: 64 as const, maximumLineBoxHeightPx: 72 as const, maximumRenderedLineWidthPx: 1_543 as const, maximumRenderedCueHeightPx: 151 as const },
  segmentation: { maximumCueCount: 2_000 as const, maximumTrackBytes: 262_144 as const, maximumCueTextCodePoints: 48 as const, maximumLineCodePoints: 24 as const, maximumLines: 2 as const, minimumCueDurationMs: 1_000 as const, maximumCueDurationMs: 7_000 as const, wordBoundaryOnly: true as const, unicodeNormalization: "NFC" as const, sourceLanguage: "fr" as const, glyphRepertoire: "DEJAVU_SANS_FRENCH_MVP_V1" as const },
  security: { controlCharacters: "REJECT" as const, assOverrideTags: "REJECT" as const, externalAttachments: "FORBIDDEN" as const, fontSource: "PINNED_RUNTIME_ALLOWLIST" as const },
  bounds: { maximumMasterBytes: 536_870_912 as const, maximumOutputBytes: 536_870_912 as const, maximumCapturedOutputBytes: 65_536 as const, processTimeoutMs: 120_000 as const, globalConcurrency: 1 as const },
});
export const officialSubtitleRenderPolicyV1: SubtitleRenderPolicyV1 = freeze({ ...policyPayload, contentHash: sha(policyPayload as unknown as Canonical) });

function assertSafeEvidence(value: unknown, field: string, ancestors = new Set<object>()): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") { if (!Number.isFinite(value)) fail(`${field} contains a non-finite number.`); return; }
  if (typeof value !== "object" || value === null) fail(`${field} must be acyclic safe evidence.`);
  const objectValue = value as object;
  if (ancestors.has(objectValue)) fail(`${field} must be acyclic safe evidence.`);
  if (Object.getPrototypeOf(objectValue) === Date.prototype) { if (!Number.isFinite(Date.prototype.getTime.call(objectValue)) || Reflect.ownKeys(objectValue).length !== 0) fail(`${field} contains an invalid Date.`); return; }
  if (!Array.isArray(objectValue) && Object.getPrototypeOf(objectValue) !== Object.prototype) fail(`${field} must use plain objects.`);
  ancestors.add(objectValue);
  const descriptors = Object.getOwnPropertyDescriptors(objectValue);
  if (Reflect.ownKeys(objectValue).some((key) => typeof key !== "string")) fail(`${field} contains symbol properties.`);
  if (Array.isArray(objectValue) && Object.keys(objectValue).length !== objectValue.length) fail(`${field} contains sparse or foreign array properties.`);
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (Array.isArray(objectValue) && key === "length") continue;
    if (!descriptor.enumerable || !("value" in descriptor)) fail(`${field}.${key} must be an enumerable data property.`);
    assertSafeEvidence(descriptor.value, `${field}.${key}`, ancestors);
  }
  ancestors.delete(objectValue);
}

function evidenceCanonical(value: unknown): Canonical {
  if (value instanceof Date) return value.toISOString();
  if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number") return value;
  if (Array.isArray(value)) return value.map(evidenceCanonical);
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, child]) => [key, evidenceCanonical(child)]));
}

function exactObject(value: unknown, keys: readonly string[], field: string): Record<string, unknown> {
  assertSafeEvidence(value, field);
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join("\n") !== [...keys].sort().join("\n")) fail(`${field} properties are invalid.`);
  return value as Record<string, unknown>;
}

function rehydrateScript(value: ScriptVersion): ScriptVersion {
  exactObject(value, ["id", "storyId", "versionNumber", "formatKey", "promptVersionId", "providerRunId", "language", "storyVersion", "factsVersion", "outputSchemaId", "inputHash", "outputHash", "structuredOutput", "titleCandidate", "scriptText", "wordCount", "estimatedDurationMs", "factMap", "status", "approvedBy", "approvedAt", "createdAt", "units"], "ScriptVersion");
  let normalized: ScriptVersion;
  try { normalized = createScriptVersion(value); } catch (error) { return fail(`ScriptVersion is not canonical: ${error instanceof Error ? error.message : "invalid evidence"}`); }
  if (canonical(evidenceCanonical(normalized)) !== canonical(evidenceCanonical(value)) || normalized.outputHash !== sha(normalized.structuredOutput as unknown as Canonical) || normalized.status !== "APPROVED" || !/^fr(?:-|$)/iu.test(normalized.language)) fail("Subtitle derivation requires the exact approved French ScriptVersion and its computed outputHash.");
  return normalized;
}

function rehydrateTiming(value: NarrativeTiming): NarrativeTiming {
  exactObject(value, ["timingId", "workspaceId", "generationId", "artifactId", "scriptVersionId", "schemaVersion", "mapperVersion", "estimationAlgorithmVersion", "ssmlBuilderVersion", "provenance", "audioDurationMs", "unitCount", "timingHash", "status", "units", "createdAt", "readyAt", "invalidAt", "invalidCode"], "NarrativeTiming");
  let normalized: NarrativeTiming;
  try { normalized = createNarrativeTiming(value); } catch (error) { return fail(`NarrativeTiming is not canonical: ${error instanceof Error ? error.message : "invalid evidence"}`); }
  if (canonical(evidenceCanonical(normalized)) !== canonical(evidenceCanonical(value)) || normalized.status !== "READY" || normalized.timingHash !== computeNarrativeTimingContentHashV1(normalized)) fail("Subtitle derivation requires exact READY NarrativeTiming evidence with its computed timingHash.");
  return normalized;
}

function rehydrateTemplate(value: TemplateVersionV1): TemplateVersionV1 {
  const root = exactObject(value, ["schemaVersion", "templateVersionId", "workspaceId", "channelProfileId", "versionNumber", "templateVersion", "status", "canvas", "duration", "maximumConcurrentAssets", "zones", "contentHash", "createdAt", "publishedBy", "publishedAt"], "TemplateVersion");
  if (root.schemaVersion !== "template-version.v1") fail("TemplateVersion schema is invalid.");
  const { schemaVersion: _schemaVersion, contentHash: suppliedHash, ...creation } = root;
  let normalized: TemplateVersionV1;
  try { normalized = createTemplateVersionV1(creation as unknown as Parameters<typeof createTemplateVersionV1>[0]); assertTemplateVersionIsPublished(normalized); } catch (error) { return fail(`TemplateVersion is not a published canonical version: ${error instanceof Error ? error.message : "invalid evidence"}`); }
  if (suppliedHash !== normalized.contentHash || canonical(evidenceCanonical(normalized)) !== canonical(evidenceCanonical(value))) fail("TemplateVersion contentHash or canonical content diverges.");
  return normalized;
}

function zoneFor(unitType: ScriptUnitType): SubtitleZoneNameV1 {
  if (unitType === "HOOK" || unitType === "INTRO") return "INTRO";
  if (unitType === "CTA" || unitType === "OUTRO") return "OUTRO";
  return "BODY";
}

function normalizedCueText(value: string): string {
  const result = text(value.normalize("NFC"), "ScriptUnit text", officialSubtitleRenderPolicyV1.segmentation.maximumCueTextCodePoints).replace(/\s+/gu, " ");
  if ([...result].length > officialSubtitleRenderPolicyV1.segmentation.maximumCueTextCodePoints || /[\r\n]/u.test(value)) fail("Subtitle text exceeds the deterministic segmentation bound.");
  if (!/^[A-Za-zÀ-ÖØ-öø-ÿŒœŸ0-9 .,;:!?…'’"«»()\-–—/]+$/u.test(result)) fail("Subtitle text contains a glyph outside the pinned finite French repertoire.");
  return result;
}

function splitLines(value: string): readonly string[] {
  const maximum = officialSubtitleRenderPolicyV1.segmentation.maximumLineCodePoints;
  const words = value.split(" ");
  if (words.some((word) => [...word].length > maximum)) fail("A subtitle word exceeds the safe rendered line bound.");
  const result: string[] = [""];
  for (const word of words) { const current = result.at(-1)!; const next = current === "" ? word : `${current} ${word}`; if ([...next].length <= maximum) result[result.length - 1] = next; else result.push(word); }
  if (result.length > officialSubtitleRenderPolicyV1.segmentation.maximumLines) fail("Subtitle text cannot fit the safe two-line geometry.");
  return freeze(result);
}

function normalizeSourceText(value: string): string {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim() || Buffer.byteLength(value, "utf8") > officialSubtitleRenderPolicyV1.segmentation.maximumTrackBytes || /[\u0000-\u001f\u007f]/u.test(value)) fail("ScriptUnit text must be bounded canonical text without controls.");
  const result = value.normalize("NFC").replace(/ +/gu, " ");
  if (!/^[A-Za-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u00ff\u0152\u0153\u01780-9 .,;:!?\u2026'\u2019"\u00ab\u00bb()\-\u2013\u2014/]+$/u.test(result)) fail("Subtitle text contains a glyph outside the pinned finite French repertoire.");
  return result;
}

function linesWhenSafe(value: string): readonly string[] | null {
  if ([...value].length > officialSubtitleRenderPolicyV1.segmentation.maximumCueTextCodePoints) return null;
  const maximum = officialSubtitleRenderPolicyV1.segmentation.maximumLineCodePoints;
  const words = value.split(" ");
  if (words.some((word) => [...word].length > maximum)) return null;
  const result: string[] = [""];
  for (const word of words) { const current = result.at(-1)!; const next = current === "" ? word : `${current} ${word}`; if ([...next].length <= maximum) result[result.length - 1] = next; else result.push(word); }
  return result.length <= officialSubtitleRenderPolicyV1.segmentation.maximumLines ? freeze(result) : null;
}

function segmentUnitText(value: string, durationMs: number): readonly Readonly<{ readonly text: string; readonly lines: readonly string[] }>[] {
  const normalized = normalizeSourceText(value);
  const words = normalized.split(" ");
  if (words.some((word) => [...word].length > officialSubtitleRenderPolicyV1.segmentation.maximumLineCodePoints)) fail("A subtitle word exceeds the safe rendered line bound.");
  let minimumTextCueCount = 0;
  for (let cursor = 0; cursor < words.length;) {
    let selectedEnd = cursor;
    for (let end = cursor + 1; end <= words.length; end += 1) {
      if (linesWhenSafe(words.slice(cursor, end).join(" ")) === null) break;
      selectedEnd = end;
    }
    if (selectedEnd === cursor) fail("ScriptUnit text cannot be segmented at word boundaries inside the safe geometry.");
    cursor = selectedEnd;
    minimumTextCueCount += 1;
  }
  const minimumDurationCueCount = Math.ceil(durationMs / officialSubtitleRenderPolicyV1.segmentation.maximumCueDurationMs);
  const maximumDurationCueCount = Math.floor(durationMs / officialSubtitleRenderPolicyV1.segmentation.minimumCueDurationMs);
  const cueCount = Math.max(minimumTextCueCount, minimumDurationCueCount);
  if (cueCount < 1 || cueCount > maximumDurationCueCount || cueCount > words.length) fail("ScriptUnit text/time density cannot satisfy the published cue duration and word-boundary bounds.");
  const result: Array<Readonly<{ readonly text: string; readonly lines: readonly string[] }>> = [];
  let cursor = 0;
  for (let cueIndex = 0; cueIndex < cueCount; cueIndex += 1) {
    const remainingCues = cueCount - cueIndex;
    const maximumEnd = words.length - (remainingCues - 1);
    let selectedEnd = cursor;
    let selectedLines: readonly string[] | null = null;
    for (let end = cursor + 1; end <= maximumEnd; end += 1) {
      const lines = linesWhenSafe(words.slice(cursor, end).join(" "));
      if (lines === null) break;
      selectedEnd = end;
      selectedLines = lines;
    }
    const safeLines = selectedLines ?? fail("ScriptUnit text cannot be deterministically partitioned into the required cue count.");
    result.push(freeze({ text: words.slice(cursor, selectedEnd).join(" "), lines: safeLines }));
    cursor = selectedEnd;
  }
  if (cursor !== words.length) fail("ScriptUnit subtitle segmentation did not consume the complete authoritative text.");
  return freeze(result);
}

function assertSupportedTemplateBindings(template: TemplateVersionV1): void {
  if (template.zones.length !== officialSubtitleRenderPolicyV1.templateBindings.length) fail("TemplateVersion zones do not match the supported S9-005 template profile.");
  for (const binding of officialSubtitleRenderPolicyV1.templateBindings) {
    const zone = template.zones.find((candidate) => candidate.name === binding.zone);
    if (zone === undefined || zone.layoutId !== binding.layoutId || zone.typographyId !== binding.typographyId) fail(`TemplateVersion ${binding.zone} layoutId/typographyId is not supported by the S9-005 render profile.`);
  }
}

function assertPublishedGeometry(): void {
  const policy = officialSubtitleRenderPolicyV1;
  const horizontal = policy.segmentation.maximumLineCodePoints * policy.geometry.maximumGlyphAdvancePx + 2 * policy.typography.outlinePx + policy.typography.shadowPx;
  const vertical = policy.segmentation.maximumLines * policy.geometry.maximumLineBoxHeightPx + 2 * policy.typography.outlinePx + policy.typography.shadowPx;
  if (horizontal !== policy.geometry.maximumRenderedLineWidthPx || vertical !== policy.geometry.maximumRenderedCueHeightPx || policy.safeZones.some((zone) => zone.x < 0 || zone.y < 0 || zone.x + zone.width > policy.canvas.width || zone.y + zone.height > policy.canvas.height || zone.width <= horizontal || zone.height <= vertical)) fail("Published subtitle safe-zone geometry is not sufficient for every accepted cue.");
}

export function createSubtitleTrackV1(input: CreateSubtitleTrackV1Input): SubtitleTrackV1 {
  exactObject(input, ["scriptVersion", "narrativeTiming", "templateVersion"], "CreateSubtitleTrackV1Input");
  assertPublishedGeometry();
  const script = rehydrateScript(input.scriptVersion);
  const timing = rehydrateTiming(input.narrativeTiming);
  const template = rehydrateTemplate(input.templateVersion);
  assertSupportedTemplateBindings(template);
  if (timing.workspaceId !== template.workspaceId || timing.scriptVersionId !== script.id || timing.units.length !== script.units.length) fail("ScriptVersion, NarrativeTiming, and TemplateVersion identities diverge.");
  const cues: SubtitleCueV1[] = [];
  for (const [index, unit] of script.units.entries()) {
    const timed = timing.units[index];
    if (timed === undefined) return fail("Subtitle cues must be derived bijectively from the exact ScriptVersion and NarrativeTiming units.");
    if (unit.id !== timed.scriptUnitId || unit.position !== index + 1 || timed.position !== index + 1 || unit.unitType !== timed.unitType) fail("Subtitle cues must be derived bijectively from the exact ScriptVersion and NarrativeTiming units.");
    const duration = timed.endMs - timed.startMs;
    const segments = segmentUnitText(unit.text, duration);
    const baseDuration = Math.floor(duration / segments.length);
    const remainder = duration % segments.length;
    let startMs = timed.startMs;
    for (const [segmentIndex, segment] of segments.entries()) {
      const cueDuration = baseDuration + (segmentIndex < remainder ? 1 : 0);
      const endMs = startMs + cueDuration;
      if (cueDuration < officialSubtitleRenderPolicyV1.segmentation.minimumCueDurationMs || cueDuration > officialSubtitleRenderPolicyV1.segmentation.maximumCueDurationMs) fail("Derived subtitle cue duration violates the published bounds.");
      const position = cues.length + 1;
      cues.push(freeze({ cueId: `subtitle-cue.v1:${position}:${sha(`${unit.id}:${segmentIndex + 1}:${startMs}:${endMs}:${segment.text}`).slice(0, 24)}`, position, sourceScriptUnitIds: freeze([unit.id]), startMs, endMs, lines: segment.lines, zone: zoneFor(unit.unitType) }));
      startMs = endMs;
    }
    if (startMs !== timed.endMs) fail("Derived subtitle cues do not exactly partition the authoritative NarrativeTiming unit.");
  }
  if (cues.length > officialSubtitleRenderPolicyV1.segmentation.maximumCueCount) fail("Subtitle cue count exceeds the published bound.");
  const payload = { schemaVersion: "subtitle-track.v1" as const, workspaceId: timing.workspaceId, channelProfileId: template.channelProfileId, storyId: script.storyId, scriptVersionId: script.id, scriptVersionHash: script.outputHash, narrativeTimingId: timing.timingId, narrativeTimingHash: timing.timingHash, templateVersionId: template.templateVersionId, templateVersion: template.templateVersion, templateVersionHash: template.contentHash, safeZones: officialSubtitleRenderPolicyV1.safeZones, cues: freeze(cues), policyContentHash: officialSubtitleRenderPolicyV1.contentHash };
  const track = freeze({ ...payload, contentHash: sha(payload as unknown as Canonical) });
  if (Buffer.byteLength(canonical(track as unknown as Canonical), "utf8") > officialSubtitleRenderPolicyV1.segmentation.maximumTrackBytes) fail("Subtitle track exceeds the published byte bound.");
  return track;
}

export function rehydrateSubtitleTrackV1(value: unknown): SubtitleTrackV1 {
  const root = exactObject(value, ["schemaVersion", "workspaceId", "channelProfileId", "storyId", "scriptVersionId", "scriptVersionHash", "narrativeTimingId", "narrativeTimingHash", "templateVersionId", "templateVersion", "templateVersionHash", "safeZones", "cues", "policyContentHash", "contentHash"], "SubtitleTrackV1");
  for (const field of ["workspaceId", "channelProfileId", "storyId", "scriptVersionId", "narrativeTimingId", "templateVersionId", "templateVersion"] as const) text(root[field], field);
  for (const field of ["scriptVersionHash", "narrativeTimingHash", "templateVersionHash", "policyContentHash", "contentHash"] as const) hash(root[field], field);
  if (root.schemaVersion !== "subtitle-track.v1" || root.policyContentHash !== officialSubtitleRenderPolicyV1.contentHash || canonical(root.safeZones as Canonical) !== canonical(officialSubtitleRenderPolicyV1.safeZones as unknown as Canonical) || !Array.isArray(root.cues)) fail("Subtitle track header, policy, or safe zones diverge.");
  const rawCues = root.cues as unknown[];
  const cues = rawCues.map((raw: unknown, index: number) => {
    const cue = exactObject(raw, ["cueId", "position", "sourceScriptUnitIds", "startMs", "endMs", "lines", "zone"], `SubtitleTrackV1.cues[${index}]`);
    if (cue.position !== index + 1 || typeof cue.cueId !== "string" || !Array.isArray(cue.sourceScriptUnitIds) || cue.sourceScriptUnitIds.length !== 1 || !Array.isArray(cue.lines) || cue.lines.length < 1 || cue.lines.length > 2 || !["INTRO", "BODY", "OUTRO"].includes(cue.zone as string) || !Number.isSafeInteger(cue.startMs) || !Number.isSafeInteger(cue.endMs) || (cue.endMs as number) <= (cue.startMs as number)) fail("Subtitle cue is not canonical bounded evidence.");
    const duration = (cue.endMs as number) - (cue.startMs as number);
    if (duration < officialSubtitleRenderPolicyV1.segmentation.minimumCueDurationMs || duration > officialSubtitleRenderPolicyV1.segmentation.maximumCueDurationMs || typeof (cue.sourceScriptUnitIds as unknown[])[0] !== "string") fail("Subtitle cue source or duration is outside published bounds.");
    const rawLines = cue.lines as unknown[];
    rawLines.forEach((line: unknown) => { if (typeof line !== "string" || splitLines(normalizedCueText(line)).length !== 1) fail("Subtitle cue line is outside geometry bounds."); });
    const joined = rawLines.join(" ");
    if (canonical(splitLines(normalizedCueText(joined)) as unknown as Canonical) !== canonical(rawLines as Canonical)) fail("Subtitle cue lines are not the canonical safe wrapping of their text.");
    return raw as SubtitleCueV1;
  });
  if (cues.some((cue, index) => index > 0 && cue.startMs !== cues[index - 1]!.endMs)) fail("Subtitle cue timing is not contiguous.");
  const { contentHash, ...payload } = root;
  if (contentHash !== sha(payload as unknown as Canonical)) fail("Subtitle track contentHash diverges.");
  assertPublishedGeometry();
  return freeze(root as unknown as SubtitleTrackV1);
}

function assTime(milliseconds: number): string { const centiseconds = Math.floor(milliseconds / 10); const hours = Math.floor(centiseconds / 360_000); const minutes = Math.floor((centiseconds % 360_000) / 6_000); const seconds = Math.floor((centiseconds % 6_000) / 100); return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centiseconds % 100).padStart(2, "0")}`; }

export function renderSubtitleTrackAssV1(value: SubtitleTrackV1): string {
  const track = rehydrateSubtitleTrackV1(value);
  const policy = officialSubtitleRenderPolicyV1;
  const styles = track.safeZones.map((zone) => `Style: ${zone.name},${policy.typography.fontFamily},${policy.typography.fontSizePx},${policy.typography.primaryColourAss},&H000000FF,${policy.typography.outlineColourAss},&H00000000,0,0,0,0,100,100,0,0,1,${policy.typography.outlinePx},${policy.typography.shadowPx},${policy.typography.alignment},${zone.x},${1920 - zone.x - zone.width},${1080 - zone.y - zone.height},0`);
  const events = track.cues.map((cue) => `Dialogue: 0,${assTime(cue.startMs)},${assTime(cue.endMs)},${cue.zone},,0,0,0,,${cue.lines.join("\\N")}`);
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nWrapStyle: ${policy.geometry.assWrapStyle}\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding\n${styles.join("\n")}\n\n[Events]\nFormat: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text\n${events.join("\n")}\n`;
}
