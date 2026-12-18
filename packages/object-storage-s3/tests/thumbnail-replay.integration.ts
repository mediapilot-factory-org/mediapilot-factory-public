import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { ProductionObjectStorageThumbnailRenderer, thumbnailObjectKeyV1 } from "@mediapilot/application";
import { composeThumbnailVariantsV1 } from "../../domain/src/index.js";
import { thumbnailRequest } from "../../domain/tests/thumbnail-fixture.js";
import { S3ProductionObjectStorage, createS3ProductionObjectStorageConfig } from "../src/index.js";
import { assertSafeS3IntegrationEnvironment, ensureTestBucketFromEnvironment } from "./s3-integration-harness.js";

test("019C MinIO proves exact SVG bytes/metadata; reconciles lost PUT and rejects physical corruption", { skip: process.env.MEDIAPILOT_S3_INTEGRATION_TESTS !== "1" }, async () => {
  const safe = assertSafeS3IntegrationEnvironment(process.env);
  await ensureTestBucketFromEnvironment(process.env);
  const keyPrefix = `${safe.runtimeKeyPrefixRoot}/thumbnail-replay-test-${randomUUID()}`;
  const config = createS3ProductionObjectStorageConfig({ endpoint: safe.endpoint, region: process.env.MEDIAPILOT_S3_REGION!, bucket: safe.bucket, accessKeyId: process.env.MEDIAPILOT_S3_ACCESS_KEY_ID!, secretAccessKey: process.env.MEDIAPILOT_S3_SECRET_ACCESS_KEY!, forcePathStyle: true, keyPrefix });
  const storage = new S3ProductionObjectStorage({ config });
  const admin = new S3Client({ endpoint: safe.endpoint, region: config.region, forcePathStyle: true, credentials: { accessKeyId: process.env.MEDIAPILOT_S3_ADMIN_ACCESS_KEY_ID!, secretAccessKey: process.env.MEDIAPILOT_S3_ADMIN_SECRET_ACCESS_KEY! }, maxAttempts: 1 });
  const request = thumbnailRequest();
  const variants = composeThumbnailVariantsV1(request);
  const renderer = new ProductionObjectStorageThumbnailRenderer(storage);
  const put = storage.putIfAbsent.bind(storage); let writes = 0; let lost = true;
  storage.putIfAbsent = async (input) => { writes++; const result = await put(input); if (lost) { lost = false; throw new Error("Lost successful PUT reply"); } return result; };
  try {
    for (const variant of variants) await renderer.render(variant, request);
    assert.equal(writes, 3);
    for (const variant of variants) { const physical = await renderer.verify(variant, request); assert.equal(Buffer.from(physical.bytes).toString(), variant.svg); await renderer.render(variant, request); }
    assert.equal(writes, 3);
    const variant = variants[0]!, objectKey = thumbnailObjectKeyV1(request.workspaceId, request.channelProfileId, variant);
    const metadata = { "artifact-id": "thumbnail-variant-v1", "generation-key": variant.variantIdentity, sha256: variant.svgSha256 };
    for (const corrupted of [
      { ContentType: "text/html", Metadata: metadata, Body: Buffer.from(variant.svg) },
      { ContentType: "image/svg+xml", Metadata: { ...metadata, "artifact-id": "foreign" }, Body: Buffer.from(variant.svg) },
      { ContentType: "image/svg+xml", Metadata: { ...metadata, "generation-key": "foreign" }, Body: Buffer.from(variant.svg) },
      { ContentType: "image/svg+xml", Metadata: metadata, Body: Buffer.alloc(variant.svgBytes, 0x78) },
      { ContentType: "image/svg+xml", Metadata: metadata, Body: Buffer.from(variant.svg + "x") },
    ]) {
      // Explicit adversarial fixture write, confined to this test's private prefix.
      await admin.send(new PutObjectCommand({ Bucket: safe.bucket, Key: `${keyPrefix}/${objectKey}`, ...corrupted }));
      await assert.rejects(renderer.render(variant, request), { code: "THUMBNAIL_INTEGRITY_CONFLICT" }); assert.equal(writes, 3);
    }
    await storage.delete(objectKey);
    await assert.rejects(renderer.verify(variant, request), { code: "THUMBNAIL_RECONCILIATION_REQUIRED" }); assert.equal(writes, 3);
  } finally {
    for (const variant of variants) await storage.delete(thumbnailObjectKeyV1(request.workspaceId, request.channelProfileId, variant));
    admin.destroy();
  }
});
