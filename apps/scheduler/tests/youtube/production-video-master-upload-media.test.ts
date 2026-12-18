import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ProductionVideoMasterUploadMediaStorage } from "../../src/youtube/production-video-master-upload-media.js";

test("materializes once and exposes bounded file streams instead of whole-file buffers", async () => {
  const root = await mkdtemp(join(tmpdir(), "mpf-youtube-media-test-"));
  const filePath = join(root, "master.mp4");
  await writeFile(filePath, Buffer.from("0123456789", "utf8"));
  let cleanupCalls = 0;
  const adapter = new ProductionVideoMasterUploadMediaStorage({
    async materialize(objectKey: string) {
      assert.equal(objectKey, "object/final-media.mp4");
      return Object.freeze({
        object: Object.freeze({ objectKey, mimeType: "video/mp4", sizeBytes: 10, sha256: "a".repeat(64), metadata: Object.freeze({}) }),
        file: Object.freeze({ filePath, sizeBytes: 10, sha256: "a".repeat(64), async cleanup() { cleanupCalls += 1; } }),
      });
    },
  } as never);
  try {
    const media = await adapter.materialize({ objectKey: "object/final-media.mp4", sha256: "a".repeat(64), totalBytes: 10 });
    const chunks: Buffer[] = [];
    for await (const chunk of media.openRange(2, 5)) chunks.push(Buffer.from(chunk));
    assert.equal(Buffer.concat(chunks).toString("utf8"), "2345");
    await media.cleanup();
    assert.equal(cleanupCalls, 1);

    const source = await readFile(new URL("../../src/youtube/production-video-master-upload-media.ts", import.meta.url), "utf8");
    assert.match(source, /createReadStream\(materialized\.file\.filePath, \{ start: startByte, end: endByte \}\)/u);
    assert.doesNotMatch(source, /readFile|Buffer\.alloc/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
