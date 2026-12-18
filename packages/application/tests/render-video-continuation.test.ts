import assert from "node:assert/strict";
import test from "node:test";

import {
  assertRenderVideoContinuationRequestV1,
  s10bis019RenderVideoContinuationAuthorityV1,
} from "../src/video-rendering/render-video-continuation.js";

const baseRequest = Object.freeze({
  workspaceId: "ac6d24a5-31d7-5a66-825c-6e9e8524b2a2",
  workflowRunId: s10bis019RenderVideoContinuationAuthorityV1.workflowRunId,
  stepRunId: s10bis019RenderVideoContinuationAuthorityV1.stepRunId,
  expectedVersion: 12,
  requestedBy: "11111111-1111-4111-8111-111111111111",
  correlationId: "c987c9ed-18c2-46ee-bf34-3c2faeb217a2",
  reason: "Authorize the exact subtitle continuation after the deployed fix",
  now: new Date("2026-09-09T10:00:00.000Z"),
});

test("subtitle continuation rejects a request bound to any other source revision", () => {
  assert.throws(
    () => assertRenderVideoContinuationRequestV1({
      ...baseRequest,
      sourceRevision: "0".repeat(40),
    }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, "RENDER_VIDEO_CONTINUATION_INVALID");
      return true;
    },
  );
});

test("subtitle continuation accepts the exact approved source revision", () => {
  assert.doesNotThrow(() => assertRenderVideoContinuationRequestV1({
    ...baseRequest,
    sourceRevision: "9b5b3c88aa67fc5a85226192779ddcf2873fe124",
  }));
});
