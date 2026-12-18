import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { thumbnailAssetBytes, thumbnailRequest } from "../../domain/tests/thumbnail-fixture.js";
import { GenerateThumbnailVariants, ThumbnailGenerationError, thumbnailObjectKeyV1, type GenerateThumbnailVariantsInputV1, type ThumbnailRenderer } from "../src/index.js";

function input(): GenerateThumbnailVariantsInputV1 { const request = thumbnailRequest(); const { assetBytesBase64: _assetBytesBase64, ...visual } = request.visual; return { ...request, visual }; }
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const assets = { async read() { return Uint8Array.from(thumbnailAssetBytes); } };
function renderer(mutator: (receipt: Readonly<{ readonly objectKey: string; readonly sha256: string; readonly bytes: number }>) => Readonly<{ readonly objectKey: string; readonly sha256: string; readonly bytes: number }> = (value) => value): ThumbnailRenderer { return { async render(variant) { const request = input(); const receipt = { objectKey: thumbnailObjectKeyV1(request.workspaceId, request.channelProfileId, variant), sha256: digest(variant.svg), bytes: Buffer.byteLength(variant.svg, "utf8") }; return mutator(receipt); } }; }

test("retrieves exact AssetVersion bytes, renders all three variants, and never selects a winner", async () => {
  const rendered: string[] = []; const useCase = new GenerateThumbnailVariants({ async render(variant) { const request = input(); rendered.push(variant.variantId); return { objectKey: thumbnailObjectKeyV1(request.workspaceId, request.channelProfileId, variant), sha256: digest(variant.svg), bytes: Buffer.byteLength(variant.svg, "utf8") }; } }, assets);
  const output = await useCase.execute(input());
  assert.deepEqual(rendered, ["thumbnail-a", "thumbnail-b", "thumbnail-c"]); assert.equal(output.length, 3);
  assert.ok(output.every((item) => item.objectKey.startsWith("workspaces/workspace-thumbnail/channels/channel-thumbnail/thumbnails/v1/") && item.sha256 === item.variant.svgSha256 && item.bytes === item.variant.svgBytes));
});

test("fails closed when asset bytes diverge from the exact AssetVersion SHA-256", async () => {
  const useCase = new GenerateThumbnailVariants(renderer(), { async read() { return new Uint8Array([1, 2, 3]); } });
  await assert.rejects(() => useCase.execute(input()), (error: unknown) => error instanceof Error && error.name === "DomainError" && (error as { code?: string }).code === "THUMBNAIL_TEMPLATE_INVALID");
});

test("rejects renderer receipts with forged SHA, byte count, workspace, or variant object keys", async () => {
  const changes = [
    (value: Readonly<{ readonly objectKey: string; readonly sha256: string; readonly bytes: number }>) => ({ ...value, sha256: "0".repeat(64) }),
    (value: Readonly<{ readonly objectKey: string; readonly sha256: string; readonly bytes: number }>) => ({ ...value, bytes: value.bytes + 1 }),
    (value: Readonly<{ readonly objectKey: string; readonly sha256: string; readonly bytes: number }>) => ({ ...value, objectKey: value.objectKey.replace("workspace-thumbnail", "other-workspace") }),
    (value: Readonly<{ readonly objectKey: string; readonly sha256: string; readonly bytes: number }>) => ({ ...value, objectKey: value.objectKey.replace("thumbnail-a", "thumbnail-b") }),
  ];
  for (const change of changes) await assert.rejects(() => new GenerateThumbnailVariants(renderer(change), assets).execute(input()), (error: unknown) => error instanceof ThumbnailGenerationError && error.code === "THUMBNAIL_RENDER_RESULT_INVALID");
});
