import assert from "node:assert/strict";
import test from "node:test";

import { createVideoMasterIdentityV1, DomainError, officialVideoConcatPolicyV1, officialVideoRenderProfileV1, rehydrateVideoMasterIdentityV1 } from "../src/index.js";

const hash = (value: string) => value.repeat(64).slice(0, 64);
function input() { return { workspaceId: "workspace-1", channelProfileId: "channel-1", renderPlanId: "plan-1", freezeIdentity: "freeze-1", freezeContentHash: hash("a"), validationReportContentHash: hash("b"), renderProfileContentHash: officialVideoRenderProfileV1.contentHash, concatPolicyContentHash: officialVideoConcatPolicyV1.contentHash, runtimeReportHash: hash("c"), segments: [{ sceneId: "scene-1", position: 1, frameCount: 30, durationMs: 1_000, renderIdentity: `segment-render.v1:${hash("d")}`, manifestContentHash: hash("e"), outputSha256: hash("f"), outputBytes: 10 }] }; }

test("video master identity is canonical and includes the ordered verified segments", () => {
  const value = input(); const first = createVideoMasterIdentityV1(value); const reversed = createVideoMasterIdentityV1(Object.fromEntries(Object.entries(value).reverse()) as typeof value);
  assert.equal(first.identity, reversed.identity); assert.match(first.identity, /^video-master\.v1:[0-9a-f]{64}$/u); assert(Object.isFrozen(first));
  assert.notEqual(createVideoMasterIdentityV1({ ...value, segments: [{ ...value.segments[0]!, outputSha256: hash("0") }] }).identity, first.identity);
  assert.deepEqual(rehydrateVideoMasterIdentityV1(JSON.parse(JSON.stringify(first))), first);
  assert.throws(() => rehydrateVideoMasterIdentityV1({ ...first, unknown: true }), DomainError);
});

test("video master identity rejects gaps and non-published policies", () => {
  const value = input();
  assert.throws(() => createVideoMasterIdentityV1({ ...value, segments: [{ ...value.segments[0]!, position: 2 }] }), (error: unknown) => error instanceof DomainError && error.code === "VIDEO_MASTER_IDENTITY_INVALID");
  assert.throws(() => createVideoMasterIdentityV1({ ...value, concatPolicyContentHash: hash("0") }), DomainError);
});
