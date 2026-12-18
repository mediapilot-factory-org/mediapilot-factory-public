import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { open, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import { officialVideoConcatPolicyV1 } from "@mediapilot/domain";

import type { ProductionObjectStorage } from "../../src/object-storage/object-storage.js";
import {
  ProductionVideoMasterStorage,
  assertProductionVideoMasterStorageObjectSizeV1,
  productionVideoMasterStorageMaximumObjectBytes,
} from "../../src/render-pipeline/production-video-master-storage.js";

test("production render storage preserves the published one-GiB VideoMaster bound without buffering a boundary object", () => {
  assert.equal(productionVideoMasterStorageMaximumObjectBytes, officialVideoConcatPolicyV1.bounds.maximumMasterBytes);
  assert.equal(productionVideoMasterStorageMaximumObjectBytes, 1_073_741_824);
  assert.doesNotThrow(() => assertProductionVideoMasterStorageObjectSizeV1(536_870_913));
  assert.doesNotThrow(() => assertProductionVideoMasterStorageObjectSizeV1(productionVideoMasterStorageMaximumObjectBytes));
  assert.throws(() => assertProductionVideoMasterStorageObjectSizeV1(productionVideoMasterStorageMaximumObjectBytes + 1));
});

test("materialize streams a representative 128 MiB VideoMaster to controlled scratch with bounded array-buffer growth and cleanup", async () => {
  const chunkBytes = 1_048_576;
  const chunkCount = 128;
  const sizeBytes = chunkBytes * chunkCount;
  const firstChunk = Buffer.alloc(chunkBytes, 0x41);
  firstChunk.write("ftyp", 4, "ascii");
  const laterChunk = Buffer.alloc(chunkBytes, 0x5a);
  const digest = createHash("sha256");
  digest.update(firstChunk);
  for (let index = 1; index < chunkCount; index += 1) digest.update(laterChunk);
  const sha256 = digest.digest("hex");
  const objectKey = "workspaces/v1/test/video-masters/v1/streaming-proof/master.mp4";
  const object = Object.freeze({
    objectKey,
    mimeType: "video/mp4",
    sizeBytes,
    sha256,
    metadata: Object.freeze({
      "artifact-id": "video-master-media-v1",
      "generation-key": "video-master.v1:streaming-proof",
      sha256,
    }),
  });

  let maximumEmittedChunkBytes = 0;
  let peakArrayBuffers = process.memoryUsage().arrayBuffers;
  const baselineArrayBuffers = peakArrayBuffers;
  let downloadCalls = 0;

  const production: ProductionObjectStorage = {
    async putIfAbsent() { throw new Error("not used"); },
    async head(key) {
      assert.equal(key, objectKey);
      return { exists: true as const, object };
    },
    async download(key) {
      assert.equal(key, objectKey);
      downloadCalls += 1;
      async function* chunks() {
        for (let index = 0; index < chunkCount; index += 1) {
          const chunk = index === 0 ? firstChunk : laterChunk;
          maximumEmittedChunkBytes = Math.max(maximumEmittedChunkBytes, chunk.byteLength);
          peakArrayBuffers = Math.max(peakArrayBuffers, process.memoryUsage().arrayBuffers);
          yield chunk;
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
      return Readable.from(chunks());
    },
    async verifyObject() { return object; },
    async delete() { throw new Error("not used"); },
  };

  const root = await mkdtemp(join(tmpdir(), "mpf-video-master-test-"));
  const storage = new ProductionVideoMasterStorage(production, { temporaryRoot: root });
  try {
    await assert.rejects(
      storage.get(objectKey),
      /file-backed materialize/,
    );
    assert.equal(downloadCalls, 0);

    const materialized = await storage.materialize(objectKey);
    const filePath = materialized.file.filePath;
    try {
      assert.equal(materialized.object.sha256, sha256);
      assert.equal(materialized.file.sizeBytes, sizeBytes);
      assert.equal(materialized.file.sha256, sha256);
      assert.equal((await stat(filePath)).size, sizeBytes);
      assert.equal(downloadCalls, 1);
      assert.equal(maximumEmittedChunkBytes, chunkBytes);
      assert.ok(
        peakArrayBuffers - baselineArrayBuffers < 32 * 1_048_576,
        `array-buffer growth must stay bounded; observed ${peakArrayBuffers - baselineArrayBuffers} bytes`,
      );

      const handle = await open(filePath, "r");
      try {
        const header = Buffer.alloc(8);
        const read = await handle.read(header, 0, header.byteLength, 0);
        assert.equal(read.bytesRead, 8);
        assert.equal(header.subarray(4, 8).toString("ascii"), "ftyp");
      } finally {
        await handle.close();
      }
    } finally {
      await materialized.file.cleanup();
    }
    await assert.rejects(stat(filePath), /ENOENT/);
    await materialized.file.cleanup();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
