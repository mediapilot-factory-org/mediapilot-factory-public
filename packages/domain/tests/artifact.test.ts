import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  createCreatingArtifact,
  markArtifactInvalid,
  markArtifactReady,
} from "../src/index.js";

function creatingArtifact() {
  return createCreatingArtifact({
    id: "10000000-0000-4000-8000-000000000001",
    workspaceId: "10000000-0000-4000-8000-000000000002",
    productionRunId:
      "10000000-0000-4000-8000-000000000003",
    artifactType: "AUDIO",
    objectKey:
      "workspaces/10000000/audio-masters/10000000.wav",
    mimeType: "audio/wav",
    sizeBytes: 48_044,
    sha256: "a".repeat(64),
    durationMs: 1_000,
    metadata: {
      artifactId:
        "10000000-0000-4000-8000-000000000001",
      generationKey: `amg-v1-${"b".repeat(64)}`,
      scriptVersionId:
        "10000000-0000-4000-8000-000000000004",
      voiceConfigVersion: "voice-config-fr-mvp-v1",
    },
    retentionUntil: null,
    createdAt: new Date("2026-07-29T10:00:00.000Z"),
  });
}

test("a verified CREATING Artifact becomes READY", () => {
  const ready = markArtifactReady(creatingArtifact(), {
    objectExists: true,
    checksumVerified: true,
    readyAt: new Date("2026-07-29T10:01:00.000Z"),
  });

  assert.equal(ready.status, "READY");
  assert.equal(
    ready.readyAt?.toISOString(),
    "2026-07-29T10:01:00.000Z",
  );
});

test("a CREATING Artifact can become INVALID", () => {
  const invalid = markArtifactInvalid(
    creatingArtifact(),
    "MPF-TTS-CHECKSUM-DIVERGENT",
    new Date("2026-07-29T10:01:00.000Z"),
  );

  assert.equal(invalid.status, "INVALID");
  assert.equal(
    invalid.invalidCode,
    "MPF-TTS-CHECKSUM-DIVERGENT",
  );
});

test("READY and INVALID Artifact states are terminal", () => {
  const ready = markArtifactReady(creatingArtifact(), {
    objectExists: true,
    checksumVerified: true,
    readyAt: new Date("2026-07-29T10:01:00.000Z"),
  });

  assert.throws(
    () =>
      markArtifactInvalid(
        ready,
        "MPF-TTS-INVALID",
        new Date("2026-07-29T10:02:00.000Z"),
      ),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "ARTIFACT_INVALID_TRANSITION",
  );
});

test("READY requires minimal metadata", () => {
  const withoutMetadata = createCreatingArtifact({
    ...creatingArtifact(),
    metadata: null,
  });
  const incompleteMetadata = createCreatingArtifact({
    ...creatingArtifact(),
    metadata: {
      artifactId:
        "10000000-0000-4000-8000-000000000001",
      generationKey: `amg-v1-${"b".repeat(64)}`,
      scriptVersionId:
        "10000000-0000-4000-8000-000000000004",
    },
  });

  for (const artifact of [
    withoutMetadata,
    incompleteMetadata,
  ]) {
    assert.throws(
      () =>
        markArtifactReady(artifact, {
          objectExists: true,
          checksumVerified: true,
          readyAt:
            new Date("2026-07-29T10:01:00.000Z"),
        }),
      (error: unknown) =>
        error instanceof DomainError &&
        error.code === "ARTIFACT_INVALID_TRANSITION",
    );
  }
});
