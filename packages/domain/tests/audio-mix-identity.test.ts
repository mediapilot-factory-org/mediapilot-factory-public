import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  createAudioMixIdentityV1,
  createAudioMixMusicAssetVersionV1,
  officialAudioMixPolicyV1,
  officialNarrationAudioQualityPolicyV1,
  rehydrateAudioMixIdentityV1,
  rehydrateAudioMixMusicAssetVersionV1,
} from "../src/index.js";

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
const canonical = (value: Json): string => value === null || typeof value !== "object"
  ? JSON.stringify(value)
  : Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
const hash = (value: Json): string => createHash("sha256").update(canonical(value)).digest("hex");
const sha = (seed: string): string => createHash("sha256").update(seed).digest("hex");

function input() {
  const capabilities = ["filter:amix"];
  return {
    workspaceId: "workspace",
    channelProfileId: "channel",
    renderPlanId: "plan",
    mode: "NARRATION_ONLY" as const,
    renderPlanEvidence: {
      freezeIdentity: "freeze.v1:test",
      freezeContentHash: sha("freeze"),
      sourceRenderPlanContentHash: sha("source"),
      frozenRenderPlanContentHash: sha("frozen"),
      validationReportContentHash: sha("report"),
    },
    videoMaster: {
      identity: "video-master.v1:test",
      manifestContentHash: sha("video-manifest"),
      outputSha256: sha("video"),
      outputBytes: 1_024,
      durationMs: 4_000,
      runtimeReportHash: sha("runtime"),
    },
    narration: {
      generationId: "generation",
      generationKey: "generation-key",
      generationVersion: 1,
      generationStatus: "READY" as const,
      manifestSchemaVersion: "audio-master-manifest-v2",
      manifestSha256: sha("master-manifest"),
      artifactId: "artifact",
      artifactObjectKey: "workspaces/workspace/audio/artifact.wav",
      artifactSha256: sha("audio"),
      artifactBytes: 192_044,
      durationMs: 4_000,
      assessmentId: "assessment",
      assessmentHash: sha("assessment"),
      assessmentStatus: "READY" as const,
      assessmentDecision: "WARNING" as const,
      qualityManifestSha256: sha("quality-manifest"),
      qualityPolicyId: officialNarrationAudioQualityPolicyV1.policyId,
      qualityPolicyVersion: officialNarrationAudioQualityPolicyV1.policyVersion,
      qualityPolicyHash: officialNarrationAudioQualityPolicyV1.contentHash,
    },
    music: null,
    mixPolicy: officialAudioMixPolicyV1,
    qualityPolicy: officialNarrationAudioQualityPolicyV1,
    runtime: {
      schemaVersion: "video-ffmpeg-runtime-proof.v1" as const,
      runtimeVersion: "runtime-v1",
      ffmpegVersion: "8.1",
      ffprobeVersion: "8.1",
      imageReference: `registry.invalid/runtime@sha256:${sha("image")}`,
      imageDigest: sha("image"),
      platform: "linux" as const,
      architecture: "amd64" as const,
      capabilities,
      capabilitiesHash: hash(capabilities),
      reportHash: sha("runtime"),
    },
    targetDurationMs: 4_000,
    outputFormat: officialAudioMixPolicyV1.output,
  };
}

test("publishes the complete mix policy and strictly rehydrates a deterministic identity", () => {
  assert.equal(officialAudioMixPolicyV1.music.fadeScope, "MUSIC_STEM");
  assert.equal(officialAudioMixPolicyV1.normalization.strategy, "TWO_PASS_EBU_R128_AFTER_MIX");
  assert.equal(officialAudioMixPolicyV1.bounds.globalConcurrency, 1);
  const first = createAudioMixIdentityV1(input());
  const second = rehydrateAudioMixIdentityV1(JSON.parse(JSON.stringify(first)));
  assert.equal(second.identity, first.identity);
  assert.equal(second.runtime.reportHash, input().runtime.reportHash);
  assert.equal(Object.isFrozen(second.qualityPolicy), true);
});

test("identity changes with normative evidence and rejects unknown, hidden, or accessor data", () => {
  const first = createAudioMixIdentityV1(input());
  const changed = createAudioMixIdentityV1({ ...input(), videoMaster: { ...input().videoMaster, manifestContentHash: sha("other-manifest") } });
  assert.notEqual(changed.identity, first.identity);
  const unknown = { ...JSON.parse(JSON.stringify(first)), unknown: true };
  assert.throws(() => rehydrateAudioMixIdentityV1(unknown));
  const hidden = JSON.parse(JSON.stringify(first));
  Object.defineProperty(hidden, "hidden", { value: true, enumerable: false });
  assert.throws(() => rehydrateAudioMixIdentityV1(hidden));
  const accessor = JSON.parse(JSON.stringify(first));
  Object.defineProperty(accessor, "workspaceId", { enumerable: true, get: () => "workspace" });
  assert.throws(() => rehydrateAudioMixIdentityV1(accessor));
});

test("publishes a complete canonical MUSIC AssetVersion snapshot", () => {
  const version = createAudioMixMusicAssetVersionV1({
    assetVersionId: "music-v1",
    asset: {
      id: "music",
      workspaceId: "workspace",
      assetType: "MUSIC",
      title: "Deterministic fixture",
      metadata: { objectKey: "workspaces/workspace/assets/music.wav", mimeType: "audio/wav", sizeBytes: 192_044, sha256: sha("music"), dimensions: null, durationMs: 4_000 },
      provenance: {
        source: { status: "KNOWN", value: "generated-test-fixture" },
        sourceUrl: { status: "NOT_APPLICABLE", value: null },
        sourceIdentifier: { status: "KNOWN", value: "fixture-v1" },
        occurredAt: { status: "KNOWN", value: "2026-08-06T00:00:00.000Z" },
        author: { status: "KNOWN", value: "MediaPilot tests" },
      },
      createdAt: "2026-08-06T00:00:00.000Z",
    },
  });
  assert.equal(rehydrateAudioMixMusicAssetVersionV1(JSON.parse(JSON.stringify(version))).contentHash, version.contentHash);
  assert.throws(() => rehydrateAudioMixMusicAssetVersionV1({ ...version, contentHash: sha("wrong") }));
});
