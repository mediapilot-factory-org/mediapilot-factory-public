import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { editorialGateReport, qcProductionRun, rightsGateReport, technicalGateReport } from "../../../domain/tests/quality-control-fixture.js";

import {
  QualityRunStepHandler,
  rehydrateQualityControlPolicyAuthorityV1,
  type PreThumbnailQualityEvidenceRepository,
  type QualityRunAuthority,
  type QualityRunAuthorityReader,
} from "../../src/index.js";

const bytes = Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const authority: QualityRunAuthority = {
  workspaceId: qcProductionRun.workspaceId,
  productionRunId: qcProductionRun.productionRunId,
  workflowRunId: "workflow-1",
  stepRunId: "quality-step-1",
  finalMediaIdentity: "final-media.v1:test",
  finalMediaObjectKey: "workspaces/v1/test/final.mp4",
  finalMediaSha256: sha256,
  finalMediaFile: { path: "/controlled/mpf-quality-stream-test/input/media.mp4", sha256, bytes: bytes.byteLength, async cleanup() {} },
  finalMediaManifest: {
    contentHash: "a".repeat(64),
    media: {
      container: "mp4", durationMs: 1_000, videoStreamCount: 1, audioStreamCount: 1, subtitleStreamCount: 0,
      video: { codecName: "h264", profile: "High", pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000" },
      audio: { codecName: "aac", profile: "LC", sampleRateHertz: 48_000, channels: 2, channelLayout: "stereo" },
    },
  } as QualityRunAuthority["finalMediaManifest"],
  runtime: { reportHash: "b".repeat(64) } as QualityRunAuthority["runtime"],
};
const policyAuthority = {
  schemaVersion: "create-quality-control-report.v1" as const,
  productionRun: qcProductionRun,
  rights: [rightsGateReport()],
  editorial: editorialGateReport(),
  technical: technicalGateReport(),
};
const policies = { async findForQualityRun() { return policyAuthority; } };
const input = { stepRun: { id: authority.stepRunId, workflowRunId: authority.workflowRunId, stepKey: "quality.run", status: "RUNNING" as const, attemptCount: 1, maxAttempts: 1, manualRetryCount: 0, manualRetry: false, leaseOwner: "worker", leaseExpiresAt: new Date("2026-08-25T11:00:00.000Z"), inputRef: null, version: 1, jobAttemptId: "attempt" }, signal: new AbortController().signal };

function passingInspector(counter: { calls: number }) {
  return { async inspect() { counter.calls += 1; return { schemaVersion: "ffprobe-media-observations.v1" as const, container: "mp4" as const, durationMs: 1_000, videoStreamCount: 1, audioStreamCount: 1, subtitleStreamCount: 0, video: { codec: "h264" as const, profile: "High" as const, pixelFormat: "yuv420p" as const, width: 1920, height: 1080, frameRate: "30/1" as const, timeBase: "1/90000" as const } }; } };
}

test("quality.run persists exact physical FinalMedia evidence before any thumbnail selection and replays it", async () => {
  let stored: import("../../src/index.js").PreThumbnailQualityEvidenceV1 | null = null;
  const repository: PreThumbnailQualityEvidenceRepository = { async find() { return stored; }, async persist(value) { stored = value; return value; } };
  const reader: QualityRunAuthorityReader = { async findForQualityRun() { return authority; } };
  const counter = { calls: 0 };
  const handler = new QualityRunStepHandler(reader, repository, passingInspector(counter), policies);

  const first = await handler.execute(input);
  const replay = await handler.execute(input);

  assert.equal(counter.calls, 1);
  const evidence = stored as import("../../src/index.js").PreThumbnailQualityEvidenceV1 | null;
  assert.equal(evidence?.finalMediaSha256, sha256);
  assert.equal(evidence?.finalMediaBytes, bytes.byteLength);
  assert.equal((first.outputRef as { evidenceId: string }).evidenceId, (replay.outputRef as { evidenceId: string }).evidenceId);
});

test("quality.run fails closed before inspection when streamed FinalMedia evidence does not match its durable hash", async () => {
  const reader: QualityRunAuthorityReader = { async findForQualityRun() { return { ...authority, finalMediaSha256: "0".repeat(64) }; } };
  const repository: PreThumbnailQualityEvidenceRepository = { async find() { return null; }, async persist() { throw new Error("not called"); } };
  const counter = { calls: 0 };

  await assert.rejects(() => new QualityRunStepHandler(reader, repository, passingInspector(counter), policies).execute(input), { code: "QUALITY_RUN_FINAL_MEDIA_INVALID" });
  assert.equal(counter.calls, 0);
});

test("quality.run fails closed when the exact upstream policy authority is absent", async () => {
  const reader: QualityRunAuthorityReader = { async findForQualityRun() { return authority; } };
  const repository: PreThumbnailQualityEvidenceRepository = { async find() { return null; }, async persist() { throw new Error("not called"); } };
  await assert.rejects(() => new QualityRunStepHandler(reader, repository, passingInspector({ calls: 0 }), { async findForQualityRun() { return null; } }).execute(input), { code: "QUALITY_RUN_POLICY_AUTHORITY_UNAVAILABLE" });
});

test("quality.run rejects tampered, wrong-policy, duplicate and divergent policy authority replay", async () => {
  const tampered = structuredClone(policyAuthority) as typeof policyAuthority;
  Object.assign(tampered.editorial, { reportHash: "0".repeat(64) });
  assert.throws(() => rehydrateQualityControlPolicyAuthorityV1(tampered));

  const wrongPolicy = structuredClone(policyAuthority) as typeof policyAuthority;
  Object.assign(wrongPolicy.technical, { policyId: "mediapilot.editorial-quality-gate" });
  assert.throws(() => rehydrateQualityControlPolicyAuthorityV1(wrongPolicy));

  assert.throws(() => rehydrateQualityControlPolicyAuthorityV1({ ...policyAuthority, rights: [policyAuthority.rights[0], policyAuthority.rights[0]] }));

  let stored: import("../../src/index.js").PreThumbnailQualityEvidenceV1 | null = null;
  const repository: PreThumbnailQualityEvidenceRepository = { async find() { return stored; }, async persist(value) { stored = value; return value; } };
  const reader: QualityRunAuthorityReader = { async findForQualityRun() { return authority; } };
  const handler = new QualityRunStepHandler(reader, repository, passingInspector({ calls: 0 }), policies);
  await handler.execute(input);
  const frozen = stored as import("../../src/index.js").PreThumbnailQualityEvidenceV1 | null;
  assert.ok(frozen);
  stored = { ...frozen, qualityControlInputHash: "0".repeat(64) };
  await assert.rejects(() => handler.execute(input), { code: "QUALITY_RUN_POLICY_AUTHORITY_INVALID" });
});
