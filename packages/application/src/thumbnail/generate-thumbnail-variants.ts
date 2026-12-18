import { createHash } from "node:crypto";

import { composeThumbnailVariantsV1, type ThumbnailRequestV1, type ThumbnailTemplateOnlyVisualV1, type ThumbnailVariantV1, type ThumbnailVisualV1 } from "@mediapilot/domain";
import { thumbnailInfrastructureFailure } from "./thumbnail-evidence-storage.js";

export const thumbnailGenerationErrorCodes = Object.freeze([
  "THUMBNAIL_ASSET_INVALID",
  "THUMBNAIL_RENDER_RESULT_INVALID",
] as const);
export type ThumbnailGenerationErrorCode = (typeof thumbnailGenerationErrorCodes)[number];

export class ThumbnailGenerationError extends Error {
  public constructor(public readonly code: ThumbnailGenerationErrorCode, message: string, public readonly cause?: unknown) { super(message); }
}

export interface ThumbnailRenderer {
  render(variant: ThumbnailVariantV1, context: Readonly<{ readonly workspaceId: string; readonly channelProfileId: string }>): Promise<Readonly<{ readonly objectKey: string; readonly sha256: string; readonly bytes: number }>>;
}

/** The only application boundary allowed to retrieve source bytes for thumbnail composition. */
export interface ThumbnailAssetReader {
  read(input: Readonly<{ readonly workspaceId: string; readonly assetId: string; readonly assetVersionId: string; readonly objectKey: string }>): Promise<Uint8Array>;
}

export interface GenerateThumbnailVariantsInputV1 {
  readonly schemaVersion: "thumbnail-request.v1";
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly template: ThumbnailRequestV1["template"];
  readonly title: string;
  readonly foreground: string;
  readonly background: string;
  readonly visual: Omit<ThumbnailVisualV1, "assetBytesBase64"> | ThumbnailTemplateOnlyVisualV1;
}

export interface GeneratedThumbnailVariantV1 {
  readonly variant: ThumbnailVariantV1;
  readonly objectKey: string;
  readonly sha256: string;
  readonly bytes: number;
}

function failure(code: ThumbnailGenerationErrorCode, message: string, cause?: unknown): never { throw new ThumbnailGenerationError(code, message, cause); }
function pathSegment(value: string, field: string): string { if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/u.test(value)) return failure("THUMBNAIL_RENDER_RESULT_INVALID", `${field} cannot be represented in a canonical thumbnail object key.`); return value; }
function sha256(value: string): string { return createHash("sha256").update(value, "utf8").digest("hex"); }

/** Canonical immutable SVG object location, bound to both workspace and variant identity. */
export function thumbnailObjectKeyV1(workspaceId: string, channelProfileId: string, variant: ThumbnailVariantV1): string {
  const identity = variant.variantIdentity.slice("thumbnail.v1:".length);
  if (!/^[0-9a-f]{64}$/u.test(identity)) return failure("THUMBNAIL_RENDER_RESULT_INVALID", "Thumbnail variant identity is invalid.");
  return `workspaces/${pathSegment(workspaceId, "workspaceId")}/channels/${pathSegment(channelProfileId, "channelProfileId")}/thumbnails/v1/${pathSegment(variant.variantId, "variantId")}/${identity}/thumbnail.svg`;
}

/** Retrieves exact AssetVersion bytes, composes all policy variants, then binds each renderer receipt to the exact SVG. */
export class GenerateThumbnailVariants {
  public constructor(private readonly renderer: ThumbnailRenderer, private readonly assets: ThumbnailAssetReader) {}

  public async compose(input: GenerateThumbnailVariantsInputV1): Promise<readonly ThumbnailVariantV1[]> {
    const visual = input.visual;
    if ("mode" in visual && visual.mode === "TEMPLATE_ONLY") return composeThumbnailVariantsV1(input as ThumbnailRequestV1);
    const assetVisual = visual as Omit<ThumbnailVisualV1, "assetBytesBase64">;
    let bytes: Uint8Array;
    try { bytes = await this.assets.read({ workspaceId: input.workspaceId, assetId: assetVisual.assetId, assetVersionId: assetVisual.assetVersionId, objectKey: assetVisual.objectKey }); }
    catch (error) { return thumbnailInfrastructureFailure(error, "Thumbnail source read"); }
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return failure("THUMBNAIL_ASSET_INVALID", "Thumbnail AssetVersion bytes are absent.");
    const prepared: ThumbnailRequestV1 = { ...input, visual: { ...assetVisual, assetBytesBase64: Buffer.from(bytes).toString("base64") } };
    return composeThumbnailVariantsV1(prepared);
  }

  public async execute(input: GenerateThumbnailVariantsInputV1): Promise<readonly GeneratedThumbnailVariantV1[]> {
    const variants = await this.compose(input);
    const results: GeneratedThumbnailVariantV1[] = [];
    for (const variant of variants) {
      const expectedObjectKey = thumbnailObjectKeyV1(input.workspaceId, input.channelProfileId, variant);
      const expectedSha256 = sha256(variant.svg);
      const expectedBytes = Buffer.byteLength(variant.svg, "utf8");
      const receipt = await this.renderer.render(variant, { workspaceId: input.workspaceId, channelProfileId: input.channelProfileId });
      if (receipt.objectKey !== expectedObjectKey || receipt.sha256 !== expectedSha256 || receipt.bytes !== expectedBytes) return failure("THUMBNAIL_RENDER_RESULT_INVALID", "Thumbnail renderer receipt does not bind the exact workspace, variant SVG, SHA-256, and byte length.");
      results.push(Object.freeze({ variant, objectKey: expectedObjectKey, sha256: expectedSha256, bytes: expectedBytes }));
    }
    return Object.freeze(results);
  }
}
