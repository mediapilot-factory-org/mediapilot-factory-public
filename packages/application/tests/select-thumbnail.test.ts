import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { officialThumbnailSelectionPolicyV1 } from "@mediapilot/domain";
import { thumbnailAssetBytes, thumbnailRequest } from "../../domain/tests/thumbnail-fixture.js";
import {
  GenerateThumbnailVariants,
  SelectThumbnail,
  ThumbnailSelectionError,
  thumbnailObjectKeyV1,
  type GenerateThumbnailVariantsInputV1,
  type ThumbnailRenderer,
} from "../src/index.js";

function input(): GenerateThumbnailVariantsInputV1 {
  const request = thumbnailRequest();
  const { assetBytesBase64: _assetBytesBase64, ...visual } = request.visual;
  return { ...request, visual };
}

const assets = { async read() { return Uint8Array.from(thumbnailAssetBytes); } };
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const renderer: ThumbnailRenderer = { async render(variant) { const request = input(); return { objectKey: thumbnailObjectKeyV1(request.workspaceId, request.channelProfileId, variant), sha256: digest(variant.svg), bytes: Buffer.byteLength(variant.svg, "utf8") }; } };

test("validates S10-005 renderer receipts before returning the Domain selection proof", async () => {
  const candidates = await new GenerateThumbnailVariants(renderer, assets).execute(input());
  const selection = new SelectThumbnail().execute({ schemaVersion: "thumbnail-selection-request.v1", workspaceId: "workspace-thumbnail", channelProfileId: "channel-thumbnail", candidates, selectedVariantId: "thumbnail-b", reasonCode: "HUMAN_VALIDATED", explanation: "Validated by the editor against the published thumbnail brief.", policy: officialThumbnailSelectionPolicyV1 });
  assert.equal(selection.selectedVariantId, "thumbnail-b");
  assert.equal(selection.policyHash, officialThumbnailSelectionPolicyV1.contentHash);
});

test("fails closed when an application receipt diverges from its authoritative variant", async () => {
  const candidates = await new GenerateThumbnailVariants(renderer, assets).execute(input());
  const forged = candidates.map((candidate, index) => index === 1 ? { ...candidate, sha256: "0".repeat(64) } : candidate);
  assert.throws(() => new SelectThumbnail().execute({ schemaVersion: "thumbnail-selection-request.v1", workspaceId: "workspace-thumbnail", channelProfileId: "channel-thumbnail", candidates: forged, selectedVariantId: "thumbnail-b", reasonCode: "HUMAN_VALIDATED", explanation: "Validated by the editor against the published thumbnail brief.", policy: officialThumbnailSelectionPolicyV1 }), (error: unknown) => error instanceof ThumbnailSelectionError && error.code === "THUMBNAIL_SELECTION_RECEIPT_INVALID");
});
