import assert from "node:assert/strict";
import test from "node:test";

import {
  ArtifactManifestError,
  assertArtifactManifestSafeJsonV1,
} from "../src/index.js";

function rejects(value: string): void {
  assert.throws(
    () => assertArtifactManifestSafeJsonV1({ nested: [value] }),
    (error: unknown) => error instanceof ArtifactManifestError
      && error.code === "ARTIFACT_MANIFEST_SECURITY_INVALID",
  );
}

test("S9-007 permits canonical relative storage keys and identities", () => {
  assert.doesNotThrow(() => assertArtifactManifestSafeJsonV1({
    objectKey: "workspaces/ws-1/artifacts/final/artifact-manifest.json",
    identity: "artifact-manifest.v1:8a1784f07b588a1b4e6b8c1c96f1144e55989a5848f2b2fbe9a9fc03a123a5ed",
    contentHash: "8a1784f07b588a1b4e6b8c1c96f1144e55989a5848f2b2fbe9a9fc03a123a5ed",
  }));
});

test("S9-007 rejects secrets, signed URLs, and host-local paths recursively", () => {
  for (const value of [
    "C:\\Users\\operator\\file.mp4",
    "C:/Users/operator/file.mp4",
    "\\\\server\\share\\file.mp4",
    "/home/operator/file.mp4",
    "/mnt/data/file.mp4",
    "/tmp/file.mp4",
    "/var/tmp/file.mp4",
    "workspaces/ws-1/scratch/file.mp4",
    "Authorization: Bearer example",
    "bearer",
    "bearer token-value",
    "api_key=example",
    "api-key: example",
    "token",
    "secret",
    "x-amz-signature",
    "https://storage.example/object?sig=example",
    "https://storage.example/object?signature=example",
    "https://storage.example/object?token=example",
    "https://storage.example/object?key=example",
    "ffmpeg -i /home/u/f",
    "ffprobe -v error /mnt/x",
    "path=\\\\server\\share\\f",
    "source:\\\\server\\share\\f",
    "source=C:\\Users\\u\\f",
    "path=/home/u/f",
    "path:/mnt/data/f",
    "file:///home/u/f",
  ]) rejects(value);
});
