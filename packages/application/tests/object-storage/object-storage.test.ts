import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  ObjectStorageContractError,
  createObjectStoragePutIfAbsentRequest,
  normalizeObjectStorageKey,
  objectStorageObjectMatches,
} from "../../src/index.js";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function metadata(bytes: Uint8Array) {
  return {
    "artifact-id": "artifact-1",
    "generation-key": `amg-v1-${"a".repeat(64)}`,
    sha256: sha256(bytes),
  };
}

test(
  "creates a checksum-verified put-if-absent request",
  () => {
    const originalBytes =
      new Uint8Array([1, 2, 3, 4]);

    const request =
      createObjectStoragePutIfAbsentRequest({
        objectKey:
          "workspaces/workspace-1/audio/master.wav",
        bytes: originalBytes,
        mimeType: "audio/wav",
        expectedSha256: sha256(originalBytes),
        metadata: metadata(originalBytes),
      });

    assert.equal(
      request.objectKey,
      "workspaces/workspace-1/audio/master.wav",
    );

    assert.equal(
      request.mimeType,
      "audio/wav",
    );

    assert.equal(
      request.sha256,
      sha256(new Uint8Array([1, 2, 3, 4])),
    );

    assert.deepEqual(
      Object.keys(request.metadata),
      ["artifact-id", "generation-key", "sha256"],
    );

    assert.notStrictEqual(
      request.bytes,
      originalBytes,
    );

    originalBytes[0] = 99;

    assert.equal(
      request.bytes[0],
      1,
    );

    assert.ok(
      Object.isFrozen(request),
    );

    assert.ok(
      Object.isFrozen(request.metadata),
    );
  },
);

test(
  "normalizes a canonical ObjectStorage HEAD key",
  () => {
    assert.deepEqual(
      normalizeObjectStorageKey(
        "workspaces/workspace-1/manifests/audio.json",
      ),
      "workspaces/workspace-1/manifests/audio.json",
    );
  },
);

test(
  "rejects traversal and non-canonical object keys",
  () => {
    const invalidKeys = [
      "../audio.wav",
      "workspaces/../audio.wav",
      "/workspaces/audio.wav",
      "workspaces/audio.wav/",
      "workspaces//audio.wav",
      "workspaces\\audio.wav",
      " workspaces/audio.wav",
      "workspaces/audio file.wav",
    ];

    for (const objectKey of invalidKeys) {
      assert.throws(
        () =>
          normalizeObjectStorageKey(objectKey),
        (error: unknown) =>
          error instanceof
            ObjectStorageContractError &&
          error.code ===
            "OBJECT_STORAGE_KEY_INVALID",
      );
    }
  },
);

test(
  "rejects an empty payload",
  () => {
    assert.throws(
      () =>
        createObjectStoragePutIfAbsentRequest({
          objectKey: "audio/master.wav",
          bytes: new Uint8Array(),
          mimeType: "audio/wav",
          metadata: {
            "artifact-id": "artifact-1",
            "generation-key": `amg-v1-${"a".repeat(64)}`,
            sha256: "a".repeat(64),
          },
        }),
      (error: unknown) =>
        error instanceof
          ObjectStorageContractError &&
        error.code ===
          "OBJECT_STORAGE_BYTES_INVALID",
    );
  },
);

test(
  "rejects a checksum that does not match the bytes",
  () => {
    assert.throws(
      () =>
        createObjectStoragePutIfAbsentRequest({
          objectKey: "audio/master.wav",
          bytes: new Uint8Array([1]),
          mimeType: "audio/wav",
          expectedSha256: "a".repeat(64),
          metadata: {
            "artifact-id": "artifact-1",
            "generation-key": `amg-v1-${"a".repeat(64)}`,
            sha256: "a".repeat(64),
          },
        }),
      (error: unknown) =>
        error instanceof
          ObjectStorageContractError &&
        error.code ===
          "OBJECT_STORAGE_SHA256_MISMATCH",
    );
  },
);

test(
  "rejects metadata outside the allowlist",
  () => {
    assert.throws(
      () =>
        createObjectStoragePutIfAbsentRequest({
          objectKey: "audio/master.wav",
          bytes: new Uint8Array([1]),
          mimeType: "audio/wav",
          metadata: {
            ...metadata(new Uint8Array([1])),
            "access-token": "redacted",
          },
        }),
      (error: unknown) =>
        error instanceof
          ObjectStorageContractError &&
        error.code ===
            "OBJECT_STORAGE_METADATA_INVALID",
    );
  },
);

test(
  "rejects a malformed allowlisted metadata value",
  () => {
    assert.throws(
      () =>
        createObjectStoragePutIfAbsentRequest({
          objectKey: "audio/master.wav",
          bytes: new Uint8Array([1]),
          mimeType: "audio/wav",
          metadata: {
            ...metadata(new Uint8Array([1])),
            "artifact-id": "contains a space",
          },
        }),
      (error: unknown) =>
        error instanceof
          ObjectStorageContractError &&
        error.code ===
            "OBJECT_STORAGE_METADATA_INVALID",
    );
  },
);

test(
  "matches a reconciled HEAD object by identity and checksum",
  () => {
    const bytes = new Uint8Array([1]);
    const checksum = sha256(bytes);

    assert.equal(
      objectStorageObjectMatches(
        {
          objectKey: "audio/master.wav",
          mimeType: "audio/wav",
          sizeBytes: 1,
          sha256: checksum,
          metadata: metadata(bytes),
        },
        {
          objectKey: "audio/master.wav",
          sizeBytes: 1,
          sha256: checksum,
          artifactId: "artifact-1",
          generationKey: `amg-v1-${"a".repeat(64)}`,
        },
      ),
      true,
    );
  },
);
