import assert from "node:assert/strict";
import test from "node:test";

import { createSegmentCacheIdentityV1, DomainError } from "../src/index.js";

const hash = (value: string) => value.repeat(64).slice(0, 64);
function input() {
  return {
    workspaceId: "workspace-1", channelProfileId: "channel-1", freezeIdentity: "freeze-1", freezeContentHash: hash("a"), renderIdentity: `segment-render.v1:${hash("f")}`, validationReportContentHash: hash("e"),
    renderPlan: { id: "plan-1", version: 3, sourceContentHash: hash("b"), frozenContentHash: hash("c") }, scene: { id: "scene-1", position: 1, startMs: 0, endMs: 1_000 },
    source: { kind: "ASSET" as const, assetId: "asset-1", assetVersionId: "asset-version-1", assetSha256: hash("d"), derivativeIdentity: "derivative-1", derivativeContentHash: hash("e"), parentAssetVersionId: "parent-version-1", parentAssetSha256: hash("f") },
    template: { versionId: "template-1", version: "v1", contentHash: hash("1") },
    renderProfile: { version: "profile-v1", contentHash: hash("2"), width: 1920 as const, height: 1080 as const, frameRate: "30/1" as const, codec: "h264" as const, codecProfile: "high" as const, codecLevel: "4.0" as const, pixelFormat: "yuv420p" as const },
    renderPolicy: { version: "policy-v1", contentHash: hash("3"), varietyVersion: "variety-v1", varietyHash: hash("4"), varietyReportContentHash: hash("5") },
    runtime: { version: "runtime-v1", ffmpegVersion: "8.1.2", ffprobeVersion: "8.1.2", imageDigest: hash("6"), reportHash: hash("7"), capabilitiesHash: hash("8") },
  };
}

test("segment cache identity is canonical and covers every normative family", () => {
  const value = input(); const first = createSegmentCacheIdentityV1(value); const reversed = createSegmentCacheIdentityV1(Object.fromEntries(Object.entries(value).reverse()) as typeof value);
  assert.equal(first.identity, reversed.identity); assert.match(first.identity, /^segment-cache\.v1:[0-9a-f]{64}$/u); assert(Object.isFrozen(first));
  const variants = [
    { ...value, workspaceId: "workspace-2" }, { ...value, channelProfileId: "channel-2" }, { ...value, freezeContentHash: hash("9") }, { ...value, renderIdentity: `segment-render.v1:${hash("0")}` }, { ...value, validationReportContentHash: hash("9") },
    { ...value, renderPlan: { ...value.renderPlan, frozenContentHash: hash("0") } }, { ...value, scene: { ...value.scene, endMs: 1_001 } },
    { ...value, source: { ...value.source, assetSha256: hash("9") } }, { ...value, template: { ...value.template, contentHash: hash("0") } },
    { ...value, renderProfile: { ...value.renderProfile, contentHash: hash("9") } }, { ...value, renderPolicy: { ...value.renderPolicy, varietyHash: hash("0") } },
    { ...value, runtime: { ...value.runtime, reportHash: hash("9") } },
  ];
  for (const variant of variants) assert.notEqual(createSegmentCacheIdentityV1(variant).identity, first.identity);
});

test("segment cache identity refuses partial derivative parentage and invalid normative fields", () => {
  const value = input();
  assert.throws(() => createSegmentCacheIdentityV1({ ...value, source: { ...value.source, parentAssetSha256: null } }), (error: unknown) => error instanceof DomainError && error.code === "SEGMENT_CACHE_IDENTITY_INVALID");
  assert.throws(() => createSegmentCacheIdentityV1({ ...value, scene: { ...value.scene, endMs: 0 } }), DomainError);
});
