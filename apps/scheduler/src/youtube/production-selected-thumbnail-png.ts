import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { Resvg } from "@resvg/resvg-js";
import { officialThumbnailTemplateV1, rehydrateThumbnailSelectionV1, rehydrateThumbnailVariantV1 } from "@mediapilot/domain";
import { ProductionObjectStorageThumbnailRenderer, readThumbnailPhysicalV1, StepExecutionError, thumbnailObjectKeyV1, type ProductionObjectStorage, type YoutubeSelectedThumbnailMedia, type YoutubeThumbnailPngV1 } from "@mediapilot/application";
import { assertYoutubeThumbnailPng, youtubeThumbnailPngMaximumBytes } from "./google-youtube-video-details-provider.js";

export const youtubeSelectedThumbnailPngRendererV1 = "resvg-js.2.6.2.thumbnail-png.v1";
const digest = (bytes: string | Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
function fail(code = "YOUTUBE_THUMBNAIL_MEDIA_INVALID"): never {
  throw new StepExecutionError({ code, classification: "PERMANENT", message: "Selected YouTube thumbnail media could not be verified." });
}
function segment(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(value) || value === "." || value === "..") return fail();
  return value;
}

/** Rasterization consumes the selected S10 SVG verbatim; it never composes candidates. */
export class ProductionSelectedThumbnailPng implements YoutubeSelectedThumbnailMedia {
  public constructor(private readonly storage: ProductionObjectStorage, private readonly options: Readonly<{ fontPath: string }>) {}

  public async materialize(input: Parameters<YoutubeSelectedThumbnailMedia["materialize"]>[0]): Promise<YoutubeThumbnailPngV1> {
    try {
      if (input.signal.aborted) return fail("YOUTUBE_THUMBNAIL_MEDIA_RESULT_UNKNOWN");
      const authority = input.authority;
      const variant = rehydrateThumbnailVariantV1(authority.thumbnail.variant);
      const selection = rehydrateThumbnailSelectionV1(authority.thumbnail.selection);
      const selectedCandidate = selection.candidates.find((candidate) => candidate.variantId === selection.selectedVariantId);
      const sourceSha256 = variant.svgSha256;
      if (selection.workspaceId !== authority.workspaceId || selection.channelProfileId !== authority.channelProfileId || selection.selectedVariantId !== variant.variantId || selection.selectedVariantIdentity !== variant.variantIdentity || selection.selectedSvgSha256 !== sourceSha256 || selectedCandidate?.contentHash !== variant.contentHash || selectedCandidate.svgBytes !== variant.svgBytes || authority.thumbnail.objectKey !== thumbnailObjectKeyV1(authority.workspaceId, authority.channelProfileId, variant)) return fail();
      const source = await new ProductionObjectStorageThumbnailRenderer(this.storage).verify(variant, { workspaceId: authority.workspaceId, channelProfileId: authority.channelProfileId });
      if (source.object.sha256 !== selection.selectedSvgSha256 || !Buffer.from(source.bytes).equals(Buffer.from(variant.svg, "utf8"))) return fail();
      const svg = new TextDecoder("utf-8", { fatal: true }).decode(source.bytes);
      this.assertSvg(svg);
      // The rasterizer loads only this one checksum-verified published font.
      await this.verifyFont();
      const rasterizer = new Resvg(Buffer.from(source.bytes), { font: { loadSystemFonts: false, fontFiles: [this.options.fontPath], fontDirs: [], defaultFontFamily: "DejaVu Sans", sansSerifFamily: "DejaVu Sans" }, fitTo: { mode: "original" }, dpi: 96, languages: ["fr"], logLevel: "off" });
      if (rasterizer.width !== 1280 || rasterizer.height !== 720 || rasterizer.imagesToResolve().length !== 0) return fail();
      const bytes = Uint8Array.from(rasterizer.render().asPng());
      await this.verifyFont();
      assertYoutubeThumbnailPng(bytes);
      if (input.signal.aborted) return fail("YOUTUBE_THUMBNAIL_MEDIA_RESULT_UNKNOWN");
      const sha256 = digest(bytes);
      const generationKey = digest(JSON.stringify([youtubeSelectedThumbnailPngRendererV1, officialThumbnailTemplateV1.typography.fontFileSha256, sourceSha256, selection.selectionHash]));
      const objectKey = `workspaces/${segment(authority.workspaceId)}/channels/${segment(authority.channelProfileId)}/productions/${segment(authority.productionRunId)}/youtube-thumbnails/v1/${selection.selectionHash}/${generationKey}/thumbnail.png`;
      const expected = { objectKey, mimeType: "image/png", artifactId: "youtube-selected-thumbnail-png-v1", generationKey, sha256, sizeBytes: bytes.byteLength };
      const existing = await readThumbnailPhysicalV1(this.storage, expected, youtubeThumbnailPngMaximumBytes);
      if (!existing) {
        try { await this.storage.putIfAbsent({ objectKey, body: Readable.from([bytes]), mimeType: expected.mimeType, sizeBytes: bytes.byteLength, sha256, metadata: { "artifact-id": expected.artifactId, "generation-key": generationKey, sha256 } }); }
        catch { /* A lost acknowledgement is reconciled against the exact immutable HEAD/GET. */ }
      }
      const stored = existing ?? await readThumbnailPhysicalV1(this.storage, expected, youtubeThumbnailPngMaximumBytes);
      if (!stored || !Buffer.from(stored.bytes).equals(Buffer.from(bytes))) return fail("YOUTUBE_THUMBNAIL_MEDIA_RESULT_UNKNOWN");
      return Object.freeze({ bytes: Uint8Array.from(stored.bytes), sha256, sourceSha256, renderer: youtubeSelectedThumbnailPngRendererV1 });
    } catch (error) {
      if (error instanceof StepExecutionError) throw error;
      return fail("YOUTUBE_THUMBNAIL_MEDIA_RESULT_UNKNOWN");
    }
  }

  private async verifyFont(): Promise<void> {
    try {
      if (!this.options.fontPath || digest(await readFile(this.options.fontPath)) !== officialThumbnailTemplateV1.typography.fontFileSha256) return fail("YOUTUBE_THUMBNAIL_FONT_INVALID");
    } catch { return fail("YOUTUBE_THUMBNAIL_FONT_INVALID"); }
  }

  private assertSvg(svg: string): void {
    if (/<!|<\?|\b(?:url\s*\(|@import|@font-face)|\bon[a-z]+\s*=|\b(?:src|xlink:href)\s*=/iu.test(svg)) return fail();
    const attributes = new Set(["xmlns", "width", "height", "viewBox", "data-font-family", "data-font-file-sha256", "data-font-runtime", "x", "y", "preserveAspectRatio", "href", "fill", "rx", "stroke", "opacity", "font-family", "font-size", "font-weight", "text-anchor", "dominant-baseline"]);
    for (const match of svg.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9:-]*)\b([^<>]*)>/gu)) {
      if (!["svg", "metadata", "rect", "image", "text"].includes(match[1]!)) return fail();
      let remainder = match[2]!.replace(/\/$/u, "");
      for (const attribute of remainder.matchAll(/\s+([a-zA-Z][a-zA-Z0-9:-]*)="[^"]*"/gu)) if (!attributes.has(attribute[1]!)) return fail();
      remainder = remainder.replace(/\s+[a-zA-Z][a-zA-Z0-9:-]*="[^"]*"/gu, "");
      if (remainder.trim() !== "") return fail();
    }
    for (const match of svg.matchAll(/\bhref\s*=\s*(["'])(.*?)\1/gu)) if (!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/u.test(match[2]!)) return fail();
    if (!svg.includes(`data-font-file-sha256="${officialThumbnailTemplateV1.typography.fontFileSha256}"`) || !svg.includes('font-family="DejaVu Sans"')) return fail();
    for (const match of svg.matchAll(/\bfont-family="([^"]*)"/gu)) if (match[1] !== "DejaVu Sans") return fail();
  }
}
