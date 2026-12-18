import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import type { ThumbnailVariantV1 } from "@mediapilot/domain";

import type { ProductionObjectStorage } from "../object-storage/object-storage.js";
import { thumbnailObjectKeyV1, type ThumbnailAssetReader, type ThumbnailRenderer } from "./generate-thumbnail-variants.js";
import { readThumbnailPhysicalV1, thumbnailFailure } from "./thumbnail-evidence-storage.js";

export const productionThumbnailSourceMaximumBytesV1 = 5_000_000 as const;

async function bytes(stream: Readable, maximum: number): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += value.byteLength;
    if (size > maximum) return thumbnailFailure("THUMBNAIL_INVALID", "Thumbnail source exceeds its bounded consumer limit.");
    chunks.push(value);
  }
  if (size < 1) return thumbnailFailure("THUMBNAIL_INVALID", "Thumbnail source is empty.");
  return Uint8Array.from(Buffer.concat(chunks));
}

/** Exact S3/R2 boundary for immutable renderer receipts. */
export class ProductionObjectStorageThumbnailRenderer implements ThumbnailRenderer {
  public constructor(private readonly storage: ProductionObjectStorage) {}

  public async find(variant: ThumbnailVariantV1, context: Readonly<{ workspaceId: string; channelProfileId: string }>) {
    const body = Buffer.from(variant.svg, "utf8");
    return await readThumbnailPhysicalV1(this.storage, { objectKey: thumbnailObjectKeyV1(context.workspaceId, context.channelProfileId, variant), mimeType: "image/svg+xml", sha256: createHash("sha256").update(body).digest("hex"), sizeBytes: body.byteLength, artifactId: "thumbnail-variant-v1", generationKey: variant.variantIdentity }, 8_000_000);
  }

  public async verify(variant: ThumbnailVariantV1, context: Readonly<{ workspaceId: string; channelProfileId: string }>) {
    const existing = await this.find(variant, context);
    if (!existing) return thumbnailFailure("THUMBNAIL_RECONCILIATION_REQUIRED", "Expected immutable thumbnail SVG is missing.");
    return existing;
  }

  public async render(variant: ThumbnailVariantV1, context: Readonly<{ readonly workspaceId: string; readonly channelProfileId: string }>, beforeWrite?: () => void): Promise<Readonly<{ readonly objectKey: string; readonly sha256: string; readonly bytes: number }>> {
    const objectKey = thumbnailObjectKeyV1(context.workspaceId, context.channelProfileId, variant);
    const body = Buffer.from(variant.svg, "utf8");
    const sha256 = createHash("sha256").update(body).digest("hex");
    if (!await this.find(variant, context)) {
      beforeWrite?.();
      try { await this.storage.putIfAbsent({ objectKey, body: Readable.from([body]), mimeType: "image/svg+xml", sizeBytes: body.byteLength, sha256, metadata: { "artifact-id": "thumbnail-variant-v1", "generation-key": variant.variantIdentity, sha256 } }); }
      catch { /* Never assume that a rejected provider response means no effect. */ }
    }
    await this.verify(variant, context);
    return Object.freeze({ objectKey, sha256, bytes: body.byteLength });
  }
}

/** Reads only the exact immutable AssetVersion object selected by durable authority. */
export class ProductionObjectStorageThumbnailAssetReader implements ThumbnailAssetReader {
  public constructor(private readonly storage: ProductionObjectStorage) {}

  public async read(input: Readonly<{ readonly workspaceId: string; readonly assetId: string; readonly assetVersionId: string; readonly objectKey: string }>): Promise<Uint8Array> {
    if (!input.objectKey.startsWith(`workspaces/${input.workspaceId}/assets/${input.assetId}/`)) return thumbnailFailure("THUMBNAIL_INVALID", "Thumbnail source key escapes its workspace authority.");
    return await bytes(
      await this.storage.download(input.objectKey),
      productionThumbnailSourceMaximumBytesV1,
    );
  }
}
