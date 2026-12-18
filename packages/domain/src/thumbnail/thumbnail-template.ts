import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";
import {
  assertRightsDecisionAllowsUse,
  rehydrateRightsDecisionV1,
  type RightsDecisionV1,
  type RightsUseContextV1,
} from "../rights/rights-policy.js";
import { officialSubtitleRenderPolicyV1 } from "../video-rendering/subtitle-policy.js";

export const thumbnailVariantIdsV1 = Object.freeze(["thumbnail-a", "thumbnail-b", "thumbnail-c"] as const);
export type ThumbnailVariantIdV1 = (typeof thumbnailVariantIdsV1)[number];

export interface ThumbnailTemplateV1 {
  readonly schemaVersion: "thumbnail-template.v1";
  readonly templateId: string;
  readonly templateVersion: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly output: Readonly<{ readonly width: 1280; readonly height: 720; readonly format: "image/svg+xml" }>;
  readonly typography: Readonly<{ readonly minimumFontSizePx: 48; readonly fontSizePx: 72; readonly maximumTextLength: 48; readonly minimumContrastRatio: 4.5; readonly fontFamily: "DejaVu Sans"; readonly fontFileSha256: string }>;
  readonly safeZone: Readonly<{ readonly left: 64; readonly top: 64; readonly right: 1216; readonly bottom: 656 }>;
  readonly titleBackdrop?: Readonly<{ readonly fill: "#111827"; readonly verticalPaddingPx: 16 }>;
  readonly contentHash: string;
}

/** Input evidence only. Rights authority remains RightsDecisionV1. */
export interface ThumbnailVisualV1 {
  readonly assetId: string;
  readonly assetVersionId: string;
  readonly assetSha256: string;
  readonly objectKey: string;
  readonly mimeType: "image/png" | "image/jpeg" | "image/webp";
  readonly assetBytesBase64: string;
  readonly rightsDecision: RightsDecisionV1;
  readonly useContext: RightsUseContextV1;
  readonly evaluatedAt: string;
}

export interface ThumbnailRequestV1 {
  readonly schemaVersion: "thumbnail-request.v1";
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly template: ThumbnailTemplateV1;
  readonly title: string;
  readonly foreground: string;
  readonly background: string;
  readonly visual: ThumbnailVisualV1 | ThumbnailTemplateOnlyVisualV1;
}

export interface ThumbnailTemplateOnlyVisualV1 {
  readonly mode: "TEMPLATE_ONLY";
  readonly useContext: RightsUseContextV1;
}

export interface ThumbnailAssetProvenanceV1 {
  readonly assetId: string;
  readonly assetVersionId: string;
  readonly assetSha256: string;
  readonly assetBytesSha256: string;
  readonly objectKey: string;
  readonly mimeType: "image/png" | "image/jpeg" | "image/webp";
  readonly rightsDecisionId: string;
  readonly rightsDecisionHash: string;
  readonly usePurpose: "THUMBNAIL_COMPOSITION";
  readonly useContext: RightsUseContextV1;
}

export interface ThumbnailTemplateOnlyProvenanceV1 {
  readonly mode: "TEMPLATE_ONLY";
  readonly usePurpose: "TEMPLATE_ONLY";
  readonly useContext: RightsUseContextV1;
}

export type ThumbnailProvenanceV1 = ThumbnailAssetProvenanceV1 | ThumbnailTemplateOnlyProvenanceV1;

export interface ThumbnailVariantV1 {
  readonly schemaVersion: "thumbnail-variant.v1";
  readonly variantId: ThumbnailVariantIdV1;
  readonly variantIdentity: string;
  readonly svg: string;
  readonly svgSha256: string;
  readonly svgBytes: number;
  readonly contentHash: string;
  readonly provenance: ThumbnailProvenanceV1;
}

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
type RecordValue = Record<string, unknown>;
const sha = /^[0-9a-f]{64}$/u;
const maximumAssetBytes = 5_000_000;
const compare = (a: string, b: string): -1 | 0 | 1 => a < b ? -1 : a > b ? 1 : 0;
const fail = (message: string): never => { throw new DomainError("THUMBNAIL_TEMPLATE_INVALID", message); };
const canonical = (value: Json): string => value === null || typeof value === "string" || typeof value === "boolean" ? JSON.stringify(value) : typeof value === "number" ? Number.isFinite(value) ? JSON.stringify(value) : fail("Numbers must be finite.") : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.keys(value as { readonly [key: string]: Json }).sort(compare).map((key) => `${JSON.stringify(key)}:${canonical((value as { readonly [key: string]: Json })[key]!)}`).join(",")}}`;
const hash = (value: Json): string => createHash("sha256").update(canonical(value), "utf8").digest("hex");
const bytesHash = (value: Uint8Array): string => createHash("sha256").update(value).digest("hex");
const text = (value: unknown, field: string, maximum = 128): string => typeof value === "string" && value.trim() !== "" && value === value.trim() && value.length <= maximum && !/[\u0000-\u001f\u007f]/u.test(value) ? value : fail(`${field} must be canonical bounded text.`);
const hex = (value: unknown, field: string): string => typeof value === "string" && /^#[0-9a-f]{6}$/iu.test(value) ? value.toLowerCase() : fail(`${field} must be a #rrggbb colour.`);
function safeJson(value: unknown, field: string, ancestors = new WeakSet<object>()): Json {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : fail(`${field} has a non-finite number.`);
  if (typeof value !== "object") return fail(`${field} must contain JSON only.`);
  if (ancestors.has(value)) return fail(`${field} must not be cyclic.`); ancestors.add(value);
  try {
    const keys = Reflect.ownKeys(value); if (keys.some((key) => typeof key !== "string")) return fail(`${field} must not contain symbols.`);
    if (Array.isArray(value)) { if (Object.getPrototypeOf(value) !== Array.prototype || keys.length !== value.length + 1) return fail(`${field} must be a dense canonical array.`); return Object.freeze(Array.from({ length: value.length }, (_, i) => { const d = Object.getOwnPropertyDescriptor(value, String(i)); return d !== undefined && "value" in d && d.enumerable ? safeJson(d.value, `${field}[${i}]`, ancestors) : fail(`${field}[${i}] must be data.`); })); }
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return fail(`${field} must be a plain object.`);
    const copy: Record<string, Json> = Object.create(null); for (const key of (keys as string[]).sort(compare)) { const d = Object.getOwnPropertyDescriptor(value, key); if (d === undefined || !("value" in d) || !d.enumerable) return fail(`${field}.${key} must be enumerable data.`); copy[key] = safeJson(d.value, `${field}.${key}`, ancestors); } return Object.freeze(copy);
  } finally { ancestors.delete(value); }
}
function record(value: unknown, keys: readonly string[], field: string): RecordValue { if (value === null || typeof value !== "object" || Array.isArray(value)) return fail(`${field} has an invalid shape.`); const actual = Reflect.ownKeys(value); if (actual.length !== keys.length || actual.some((k) => typeof k !== "string") || (actual as string[]).sort(compare).some((k, i) => k !== [...keys].sort(compare)[i])) return fail(`${field} has invalid keys.`); return value as RecordValue; }
function base64(value: unknown): Uint8Array { if (typeof value !== "string" || value.length === 0 || value.length > Math.ceil(maximumAssetBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value) || value.length % 4 !== 0) fail("visual.assetBytesBase64 must be bounded canonical base64."); const encoded = value as string; const bytes = Uint8Array.from(Buffer.from(encoded, "base64")); if (bytes.byteLength === 0 || bytes.byteLength > maximumAssetBytes || Buffer.from(bytes).toString("base64") !== encoded) fail("visual.assetBytesBase64 is invalid."); return bytes; }
function useContext(value: unknown): RightsUseContextV1 { const raw = record(value, ["platform", "territory", "transformations", "attributionApplied"], "visual.useContext"); if (typeof raw.platform !== "string" || typeof raw.territory !== "string" || !Array.isArray(raw.transformations) || !raw.transformations.every((item) => typeof item === "string") || typeof raw.attributionApplied !== "boolean") fail("visual.useContext is invalid."); return Object.freeze({ platform: raw.platform as string, territory: raw.territory as string, transformations: Object.freeze([...(raw.transformations as string[])]), attributionApplied: raw.attributionApplied as boolean }); }
function visual(value: unknown, workspaceId: string, channelProfileId: string): readonly [ThumbnailAssetProvenanceV1, string] { const raw = record(value, ["assetId", "assetVersionId", "assetSha256", "objectKey", "mimeType", "assetBytesBase64", "rightsDecision", "useContext", "evaluatedAt"], "visual"); const assetId = text(raw.assetId, "visual.assetId"); const assetVersionId = text(raw.assetVersionId, "visual.assetVersionId"); const assetSha256 = typeof raw.assetSha256 === "string" && sha.test(raw.assetSha256) ? raw.assetSha256 : fail("visual.assetSha256 must be SHA-256."); const objectKey = text(raw.objectKey, "visual.objectKey", 1_024); if (!objectKey.startsWith(`workspaces/${workspaceId}/assets/${assetId}/`)) fail("visual.objectKey must be a canonical object key in the requesting workspace and asset."); const mimeType = raw.mimeType === "image/png" || raw.mimeType === "image/jpeg" || raw.mimeType === "image/webp" ? raw.mimeType : fail("visual.mimeType must be a supported immutable raster image."); const bytes = base64(raw.assetBytesBase64); const assetBytesSha256 = bytesHash(bytes); if (assetBytesSha256 !== assetSha256) fail("visual bytes do not match the requested AssetVersion SHA-256."); const decision = rehydrateRightsDecisionV1(JSON.parse(JSON.stringify(raw.rightsDecision))); const context = useContext(raw.useContext); if (decision.assetId !== assetId || decision.assetVersionId !== assetVersionId || decision.assetSha256 !== assetSha256) fail("RightsDecision must bind the exact requested visual AssetVersion and SHA-256."); assertRightsDecisionAllowsUse({ decision, assetVersionId, workspaceId, channelProfileId, usePurpose: "THUMBNAIL_COMPOSITION", useContext: context, at: text(raw.evaluatedAt, "visual.evaluatedAt", 64) }); const provenance = Object.freeze({ assetId, assetVersionId, assetSha256, assetBytesSha256, objectKey, mimeType, rightsDecisionId: decision.decisionId, rightsDecisionHash: decision.decisionHash, usePurpose: "THUMBNAIL_COMPOSITION" as const, useContext: context }); return Object.freeze([provenance, Buffer.from(bytes).toString("base64")]); }

// DejaVu Sans Book advances in font units (2048 UPEM), pinned by S9 policy.
const glyphAdvances: Readonly<Record<string, number>> = Object.freeze({ " ": 651, "!": 821, "-": 739, ".": 651, ",": 651, "'": 563, "?": 1087, ":": 690, ";": 690, "0": 1303, "1": 1303, "2": 1303, "3": 1303, "4": 1303, "5": 1303, "6": 1303, "7": 1303, "8": 1303, "9": 1303, A: 1401, B: 1405, C: 1430, D: 1577, E: 1294, F: 1178, G: 1587, H: 1540, I: 604, J: 604, K: 1343, L: 1141, M: 1767, N: 1532, O: 1612, P: 1235, Q: 1612, R: 1423, S: 1300, T: 1251, U: 1499, V: 1401, W: 2025, X: 1403, Y: 1251, Z: 1403, a: 1255, b: 1300, c: 1126, d: 1300, e: 1260, f: 721, g: 1300, h: 1298, i: 569, j: 569, k: 1185, l: 569, m: 1995, n: 1298, o: 1253, p: 1300, q: 1300, r: 842, s: 1067, t: 803, u: 1298, v: 1212, w: 1675, x: 1212, y: 1212, z: 1075, À: 1401, Â: 1401, Ä: 1401, Ç: 1430, É: 1294, È: 1294, Ê: 1294, Ë: 1294, Î: 604, Ï: 604, Ô: 1612, Ö: 1612, Ù: 1499, Û: 1499, Ü: 1499, Ÿ: 1251, à: 1255, â: 1255, ä: 1255, ç: 1126, é: 1260, è: 1260, ê: 1260, ë: 1260, î: 569, ï: 569, ô: 1253, ö: 1253, ù: 1298, û: 1298, ü: 1298, ÿ: 1212 });
function title(value: unknown, maximum: number): readonly [string, number] { const candidate = text(value, "title", maximum); if (candidate !== candidate.normalize("NFC") || Array.from(candidate).length > maximum) fail("title must be NFC and no longer than the published code-point limit."); const units = Array.from(candidate).reduce((total, glyph) => { const advance = glyphAdvances[glyph]; return advance === undefined ? fail(`title contains a glyph not supported by the pinned DejaVu Sans Book repertoire: ${glyph}.`) : total + advance; }, 0); return Object.freeze([candidate, units * officialThumbnailTemplateV1.typography.fontSizePx / 2_048]); }
export function projectThumbnailTitleV1(value: unknown, templateValue: unknown = officialThumbnailTemplateV1): string {
  const template = rehydrateThumbnailTemplateV1(templateValue);
  const source = text(value, "title", 256);
  if (source !== source.normalize("NFC")) fail("title must be NFC.");
  const words = source.split(" ").filter((word) => word.length > 0);
  const maximumWidth = template.safeZone.right - template.safeZone.left;
  for (let count = words.length; count >= 1; count -= 1) {
    const candidate = words.slice(0, count).join(" ");
    try {
      const [validated, width] = title(candidate, template.typography.maximumTextLength);
      if (width <= maximumWidth) return validated;
    } catch (error) {
      if (!(error instanceof DomainError) || error.code !== "THUMBNAIL_TEMPLATE_INVALID") throw error;
    }
  }
  return fail("title cannot be projected into the published thumbnail safe zone.");
}
/** Published 1.0.0 authority: retain its exact payload and hash for historical replay. */
export const thumbnailTemplateV1_0_0: ThumbnailTemplateV1 = Object.freeze((() => { const font = officialSubtitleRenderPolicyV1.typography; const payload = { schemaVersion: "thumbnail-template.v1" as const, templateId: "mediapilot.thumbnail", templateVersion: "1.0.0", workspaceId: "template-authority", channelProfileId: "template-authority", output: { width: 1280 as const, height: 720 as const, format: "image/svg+xml" as const }, typography: { minimumFontSizePx: 48 as const, fontSizePx: 72 as const, maximumTextLength: 48 as const, minimumContrastRatio: 4.5 as const, fontFamily: font.fontFamily, fontFileSha256: font.fontFileSha256 }, safeZone: { left: 64 as const, top: 64 as const, right: 1216 as const, bottom: 656 as const } }; Object.freeze(payload.output); Object.freeze(payload.typography); Object.freeze(payload.safeZone); return { ...payload, contentHash: hash(payload as unknown as Json) }; })());
/** Latest revision of the same template family; never replace an existing execution freeze. */
export const officialThumbnailTemplateV1: ThumbnailTemplateV1 = Object.freeze((() => {
  const { contentHash: _historicalHash, ...historical } = thumbnailTemplateV1_0_0;
  const payload = { ...historical, templateVersion: "1.0.1", titleBackdrop: Object.freeze({ fill: "#111827" as const, verticalPaddingPx: 16 as const }) };
  return { ...payload, contentHash: hash(payload as unknown as Json) };
})());
export const publishedThumbnailTemplatesV1: readonly ThumbnailTemplateV1[] = Object.freeze([thumbnailTemplateV1_0_0, officialThumbnailTemplateV1]);
export function rehydrateThumbnailTemplateV1(value: unknown): ThumbnailTemplateV1 {
  const raw = safeJson(value, "Thumbnail template");
  const expected = publishedThumbnailTemplatesV1.find((template) => canonical(raw) === canonical(template as unknown as Json));
  return expected ?? fail("Only exact published thumbnail template revisions are accepted.");
}
/** Rehydrates a generated S10-005 variant without composing or repairing it. */
export function rehydrateThumbnailVariantV1(value: unknown): ThumbnailVariantV1 {
  const raw = record(safeJson(value, "Thumbnail variant"), ["schemaVersion", "variantId", "variantIdentity", "svg", "svgSha256", "svgBytes", "contentHash", "provenance"], "Thumbnail variant");
  if (raw.schemaVersion !== "thumbnail-variant.v1" || !thumbnailVariantIdsV1.includes(raw.variantId as ThumbnailVariantIdV1)) fail("Thumbnail variant schemaVersion or variantId is invalid.");
  const variantId = raw.variantId as ThumbnailVariantIdV1;
  const variantIdentity = text(raw.variantIdentity, "Thumbnail variant variantIdentity", 96);
  if (!/^thumbnail\.v1:[0-9a-f]{64}$/u.test(variantIdentity)) fail("Thumbnail variant identity is invalid.");
  const svg = typeof raw.svg === "string" && raw.svg.length > 0 && raw.svg.length <= 8_000_000 ? raw.svg : fail("Thumbnail variant SVG is invalid.");
  const svgSha256 = typeof raw.svgSha256 === "string" && sha.test(raw.svgSha256) ? raw.svgSha256 : fail("Thumbnail variant SVG SHA-256 is invalid.");
  const svgBytes = typeof raw.svgBytes === "number" && Number.isSafeInteger(raw.svgBytes) && raw.svgBytes > 0 && raw.svgBytes <= 8_000_000 ? raw.svgBytes : fail("Thumbnail variant SVG byte count is invalid.");
  if (bytesHash(Buffer.from(svg, "utf8")) !== svgSha256 || Buffer.byteLength(svg, "utf8") !== svgBytes) fail("Thumbnail variant SVG integrity is invalid.");
  const provenanceValue = raw.provenance;
  let provenance: ThumbnailProvenanceV1;
  if (provenanceValue !== null && typeof provenanceValue === "object" && !Array.isArray(provenanceValue) && Object.keys(provenanceValue as RecordValue).sort().join("|") === "mode|useContext|usePurpose") {
    const templateOnly = record(provenanceValue, ["mode", "usePurpose", "useContext"], "Thumbnail variant provenance");
    if (templateOnly.mode !== "TEMPLATE_ONLY" || templateOnly.usePurpose !== "TEMPLATE_ONLY") fail("Thumbnail template-only provenance is invalid.");
    provenance = Object.freeze({ mode: "TEMPLATE_ONLY" as const, usePurpose: "TEMPLATE_ONLY" as const, useContext: useContext(templateOnly.useContext) });
  } else {
    const provenanceRaw = record(provenanceValue, ["assetId", "assetVersionId", "assetSha256", "assetBytesSha256", "objectKey", "mimeType", "rightsDecisionId", "rightsDecisionHash", "usePurpose", "useContext"], "Thumbnail variant provenance");
    const assetId = text(provenanceRaw.assetId, "Thumbnail variant provenance assetId");
    const assetVersionId = text(provenanceRaw.assetVersionId, "Thumbnail variant provenance assetVersionId");
    const assetSha256 = typeof provenanceRaw.assetSha256 === "string" && sha.test(provenanceRaw.assetSha256) ? provenanceRaw.assetSha256 : fail("Thumbnail variant provenance assetSha256 is invalid.");
    const assetBytesSha256 = typeof provenanceRaw.assetBytesSha256 === "string" && sha.test(provenanceRaw.assetBytesSha256) ? provenanceRaw.assetBytesSha256 : fail("Thumbnail variant provenance assetBytesSha256 is invalid.");
    const objectKey = text(provenanceRaw.objectKey, "Thumbnail variant provenance objectKey", 1_024);
    const mimeType = provenanceRaw.mimeType === "image/png" || provenanceRaw.mimeType === "image/jpeg" || provenanceRaw.mimeType === "image/webp" ? provenanceRaw.mimeType : fail("Thumbnail variant provenance mimeType is invalid.");
    const rightsDecisionId = text(provenanceRaw.rightsDecisionId, "Thumbnail variant provenance rightsDecisionId");
    const rightsDecisionHash = typeof provenanceRaw.rightsDecisionHash === "string" && sha.test(provenanceRaw.rightsDecisionHash) ? provenanceRaw.rightsDecisionHash : fail("Thumbnail variant provenance rightsDecisionHash is invalid.");
    if (provenanceRaw.usePurpose !== "THUMBNAIL_COMPOSITION") fail("Thumbnail variant provenance usePurpose is invalid.");
    provenance = Object.freeze({ assetId, assetVersionId, assetSha256, assetBytesSha256, objectKey, mimeType, rightsDecisionId, rightsDecisionHash, usePurpose: "THUMBNAIL_COMPOSITION" as const, useContext: useContext(provenanceRaw.useContext) });
  }
  const contentHash = typeof raw.contentHash === "string" && sha.test(raw.contentHash) ? raw.contentHash : fail("Thumbnail variant contentHash is invalid.");
  const normalized = { schemaVersion: "thumbnail-variant.v1" as const, variantId, variantIdentity, svg, svgSha256, svgBytes, provenance };
  if (hash(normalized as unknown as Json) !== contentHash) fail("Thumbnail variant contentHash does not match its canonical payload.");
  return Object.freeze({ ...normalized, contentHash });
}
function contrast(foreground: string, background: string): number { const l = (color: string) => { const values = [1, 3, 5].map((i) => { const n = Number.parseInt(color.slice(i, i + 2), 16) / 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; }); return .2126 * values[0]! + .7152 * values[1]! + .0722 * values[2]!; }; const ordered = [l(foreground), l(background)].sort((x, y) => y - x); return (ordered[0]! + .05) / (ordered[1]! + .05); }
const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
export function composeThumbnailVariantsV1(value: unknown): readonly ThumbnailVariantV1[] {
  const raw = record(safeJson(value, "Thumbnail request"), ["schemaVersion", "workspaceId", "channelProfileId", "template", "title", "foreground", "background", "visual"], "Thumbnail request");
  if (raw.schemaVersion !== "thumbnail-request.v1") fail("Thumbnail request schemaVersion is invalid.");
  const template = rehydrateThumbnailTemplateV1(raw.template);
  const workspaceId = text(raw.workspaceId, "workspaceId");
  const channelProfileId = text(raw.channelProfileId, "channelProfileId");
  if (template.workspaceId !== "template-authority" && (template.workspaceId !== workspaceId || template.channelProfileId !== channelProfileId)) fail("Template cannot cross workspace or channel.");
  const [textValue, textWidthPx] = title(raw.title, template.typography.maximumTextLength);
  if (textWidthPx > template.safeZone.right - template.safeZone.left) fail("title bounding box exceeds the published thumbnail safe zone.");
  const foreground = hex(raw.foreground, "foreground");
  const background = hex(raw.background, "background");
  if (contrast(foreground, background) < template.typography.minimumContrastRatio) fail("Thumbnail text contrast is below 4.5:1.");
  if (template.titleBackdrop && contrast(foreground, template.titleBackdrop.fill) < template.typography.minimumContrastRatio) fail("Thumbnail text contrast against its opaque title backdrop is below 4.5:1.");

  let provenance: ThumbnailProvenanceV1;
  let imageElement = "";
  if (raw.visual !== null && typeof raw.visual === "object" && !Array.isArray(raw.visual) && (raw.visual as RecordValue).mode === "TEMPLATE_ONLY") {
    const templateOnly = record(raw.visual, ["mode", "useContext"], "visual");
    if (templateOnly.mode !== "TEMPLATE_ONLY") fail("visual.mode is invalid.");
    provenance = Object.freeze({ mode: "TEMPLATE_ONLY" as const, usePurpose: "TEMPLATE_ONLY" as const, useContext: useContext(templateOnly.useContext) });
  } else {
    const [assetProvenance, assetBytesBase64] = visual(raw.visual, workspaceId, channelProfileId);
    provenance = assetProvenance;
    imageElement = `<image x="64" y="64" width="1152" height="592" preserveAspectRatio="xMidYMid slice" href="data:${assetProvenance.mimeType};base64,${assetBytesBase64}"/>`;
  }

  const positions = [[64, 132, "start"], [640, 360, "middle"], [1216, 588, "end"]] as const;
  return Object.freeze(positions.map(([x, y, anchor], index) => {
    const variantId = thumbnailVariantIdsV1[index]!;
    const payload = { templateHash: template.contentHash, workspaceId, channelProfileId, title: textValue, foreground, background, provenance, variantId };
    const identity = `thumbnail.v1:${hash(payload as unknown as Json)}`;
    const backdrop = template.titleBackdrop;
    const bandHeight = template.typography.fontSizePx + 2 * (backdrop?.verticalPaddingPx ?? 0);
    const titleBand = backdrop ? `<rect x="${template.safeZone.left}" y="${y - bandHeight / 2}" width="${template.safeZone.right - template.safeZone.left}" height="${bandHeight}" fill="${backdrop.fill}"/>` : "";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720"><metadata data-font-family="${template.typography.fontFamily}" data-font-file-sha256="${template.typography.fontFileSha256}" data-font-runtime="S9-pinned-dejavu-sans-book"/><rect width="1280" height="720" fill="${background}"/>${imageElement}<rect x="64" y="64" width="1152" height="592" rx="24" fill="none" stroke="${foreground}" opacity=".35"/>${titleBand}<text x="${x}" y="${y}" fill="${foreground}" font-family="${template.typography.fontFamily}" font-size="${template.typography.fontSizePx}" font-weight="400" text-anchor="${anchor}" dominant-baseline="middle">${escapeXml(textValue)}</text></svg>`;
    const result = { schemaVersion: "thumbnail-variant.v1" as const, variantId, variantIdentity: identity, svg, svgSha256: bytesHash(Buffer.from(svg, "utf8")), svgBytes: Buffer.byteLength(svg, "utf8"), provenance };
    return Object.freeze({ ...result, contentHash: hash(result as unknown as Json) });
  }));
}
