import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { channelPrivateFixtureMedia, channelPrivateFixtureSha256 } from "../../src/channel-provisioning/channel-private-test-fixture.js";
import { ExecuteChannelPrivateTest, type ChannelPrivateTestOutcome, type ChannelPrivateTestTarget } from "../../src/channel-provisioning/channel-private-test.js";

const media = Buffer.from("bounded media fixture");
const target: ChannelPrivateTestTarget = {
  testId: "76000000-0000-4000-8000-000000000001",
  workspaceId: "76000000-0000-4000-8000-000000000002",
  channelProfileId: "76000000-0000-4000-8000-000000000003",
  platformConnectionId: "76000000-0000-4000-8000-000000000004",
  externalChannelId: "UC1111111111111111111111",
  fixtureHash: createHash("sha256").update(media).digest("hex"),
};

function runner(options: { failed?: boolean; privacy?: "private" | "public"; media?: Uint8Array } = {}) {
  let claimed = false;
  let initializes = 0;
  let transfers = 0;
  let verifications = 0;
  const outcomes: ChannelPrivateTestOutcome[] = [];
  const uploadCommitments: string[] = [];
  const execute = new ExecuteChannelPrivateTest({
    repository: {
      async claim() {
        if (claimed) return null;
        claimed = true;
        return target;
      },
      async recordUploadIdentity(testId, videoIdentityHash) {
        assert.equal(testId, target.testId);
        uploadCommitments.push(videoIdentityHash);
      },
      async finish(testId, outcome) {
        assert.equal(testId, target.testId);
        outcomes.push(outcome);
      },
    },
    media: options.media ?? media,
    async readToken() { return "fixture-token"; },
    upload: {
      async initialize(input) {
        initializes++;
        assert.equal(input.privacyStatus, "private");
        assert.equal(input.containsSyntheticMedia, false);
        assert.equal(input.totalBytes, media.length);
        if (options.failed) throw new Error("Uncertain provider result");
        return { kind: "ACTIVE", sessionUri: "https://example.test/fixture" };
      },
      async uploadChunk(input) {
        transfers++;
        const parts: Buffer[] = [];
        for await (const part of input.body) parts.push(Buffer.from(part));
        assert.deepEqual(Buffer.concat(parts), media);
        assert.equal(input.startByte, 0);
        return { kind: "COMPLETED", videoId: "videoTest01" };
      },
    },
    verifier: {
      async verify(input) {
        verifications++;
        assert.equal(uploadCommitments.length, 1);
        return { videoId: input.videoId, channelId: target.externalChannelId, privacyStatus: options.privacy ?? "private" };
      },
    },
  });
  return { execute, counts: () => [initializes, transfers, verifications], outcomes, uploadCommitments };
}

test("only one claimed private calibration upload uses the exact fixture and readback", async () => {
  const subject = runner();
  const signal = new AbortController().signal;
  await Promise.all([subject.execute.runOnce(signal), subject.execute.runOnce(signal)]);
  await subject.execute.runOnce(signal);
  assert.deepEqual(subject.counts(), [1, 1, 1]);
  const evidence = subject.outcomes[0];
  assert.ok(evidence?.status === "CONFIRMED");
  const expectedCommitment = createHash("sha256").update(JSON.stringify([
    "s12-private-video.v1", target.testId, target.workspaceId, target.channelProfileId,
    target.platformConnectionId, target.externalChannelId, target.fixtureHash, "videoTest01",
  ])).digest("hex");
  assert.deepEqual(subject.uploadCommitments, [expectedCommitment]);
  assert.equal(evidence.videoIdentityHash, expectedCommitment);
  assert.equal(evidence.visibility, "private");
  assert.ok(Number.isFinite(evidence.observedAt.getTime()));
});

test("uncertain, public or replaced fixture results never become activation evidence", async () => {
  for (const [options, expectedCounts, status] of [
    [{ failed: true }, [1, 0, 0], "UNKNOWN"],
    [{ privacy: "public" }, [1, 1, 1], "UNKNOWN"],
    [{ media: Buffer.from("changed") }, [0, 0, 0], "FAILED"],
  ] as const) {
    const subject = runner(options);
    const signal = new AbortController().signal;
    await subject.execute.runOnce(signal);
    await subject.execute.runOnce(signal);
    assert.deepEqual(subject.counts(), expectedCounts);
    assert.deepEqual(subject.outcomes.map((item) => item.status), [status]);
    const evidence = subject.outcomes[0];
    if ("privacy" in options && options.privacy === "public" && evidence?.status === "UNKNOWN") assert.match(evidence.videoIdentityHash ?? "", /^[a-f0-9]{64}$/u);
  }
});

test("calibration media is the exact small synthetic S9 fixture", () => {
  const bundled = Buffer.from(channelPrivateFixtureMedia());
  const qualification = new URL("../../../../docs/evidence/s9-001/template-only.mp4", import.meta.url);
  assert.deepEqual(bundled, readFileSync(qualification));
  assert.equal(createHash("sha256").update(bundled).digest("hex"), channelPrivateFixtureSha256);
});
