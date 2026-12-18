import assert from "node:assert/strict";
import test from "node:test";

import {
  YoutubePublicationReconciliation,
  type ProductionObjectStorage,
} from "@mediapilot/application";
import { PostgresYoutubeResumableUploadSessionRepository } from "@mediapilot/db";

import { createYoutubePrivateResumableUpload } from "../../src/youtube/youtube-private-resumable-upload-composition.js";

type DatabasePool = ConstructorParameters<
  typeof PostgresYoutubeResumableUploadSessionRepository
>[0];

test("composition builds S11-005 without I/O or runtime activation", () => {
  let fetchCalls = 0;
  const upload = createYoutubePrivateResumableUpload({
    pool: {
      async query() {
        throw new Error("composition must not query");
      },
    } as unknown as DatabasePool,
    storage: {
      async download() {
        throw new Error("composition must not download");
      },
    } as unknown as ProductionObjectStorage,
    tokenKeyRing: {
      activeKeyVersion: "v1",
      keys: { v1: Buffer.alloc(32, 83).toString("base64url") },
    },
    fetchImplementation: (async () => {
      fetchCalls += 1;
      throw new Error("composition must not call YouTube");
    }) as typeof fetch,
  });

  assert.ok(upload instanceof YoutubePublicationReconciliation);
  assert.equal(fetchCalls, 0);
});
