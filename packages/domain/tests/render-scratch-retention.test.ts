import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createRenderScratchGcDryRunV1,
  normalizeRenderScratchItemSnapshotV1,
  rehydrateRenderScratchGcDryRunV1,
  renderScratchRetentionPolicyV1,
  type RenderScratchGcReasonCode,
  type RenderScratchItemSnapshotV1,
} from "../src/index.js";

const NOW = "2026-08-09T12:00:00.000Z";
const EXACT_48H = "2026-08-07T12:00:00.000Z";

function snapshot(overrides: Partial<RenderScratchItemSnapshotV1> = {}): RenderScratchItemSnapshotV1 {
  return {
    schemaVersion: "render-scratch-item-snapshot.v1", itemId: "item-1", workspaceId: "workspace-1", rootId: "render-scratch-primary",
    relativePath: "workspace-1/run-1/attempt.tmp", category: "ATTEMPT_OUTPUT_TEMP", sha256: "a".repeat(64), sizeBytes: 128, mtimeMs: 1_754_569_600_000,
    terminalAt: EXACT_48H, authorityComplete: true, workspaceMatches: true, runKnown: true, jobKnown: true, stepKnown: true, terminalStateConfirmed: true,
    activeLeaseUntil: null, redisSignal: "INACTIVE", processActive: "NO", writeActive: "NO", uploadActive: "NO", finalizationActive: "NO", promotionStatus: "COMPLETE",
    manifestStatus: "CONSISTENT", retryRequired: false, reconciliationRequired: false, activeReferences: 0, activeHold: false, pathSafety: "SAFE", ...overrides,
  };
}

function decision(overrides: Partial<RenderScratchItemSnapshotV1> = {}): RenderScratchGcReasonCode {
  return createRenderScratchGcDryRunV1({ workspaceId: "workspace-1", rootId: "render-scratch-primary", evaluatedAt: NOW, diskPressure: "NORMAL", snapshots: [snapshot(overrides)] }).candidates[0]!.reasonCode;
}

describe("render scratch retention policy", () => {
  it("uses the exact inclusive 48-hour boundary", () => {
    assert.equal(decision({ terminalAt: "2026-08-07T12:00:01.000Z" }), "KEEP_RECENT");
    assert.equal(decision({ terminalAt: EXACT_48H }), "DELETE_ELIGIBLE");
    assert.equal(decision({ terminalAt: "2026-08-07T11:59:59.000Z" }), "DELETE_ELIGIBLE");
    assert.equal(renderScratchRetentionPolicyV1.retentionMs, 48 * 60 * 60 * 1_000);
    assert.equal(renderScratchRetentionPolicyV1.boundary, "TERMINAL_AT_PLUS_RETENTION_INCLUSIVE");
  });

  const failClosedCases: readonly [string, Partial<RenderScratchItemSnapshotV1>, RenderScratchGcReasonCode][] = [
    ["active process", { processActive: "YES" }, "KEEP_ACTIVE"], ["unknown process", { processActive: "UNKNOWN" }, "KEEP_UNCERTAIN"],
    ["active write", { writeActive: "YES" }, "KEEP_ACTIVE"], ["unknown write", { writeActive: "UNKNOWN" }, "KEEP_UNCERTAIN"],
    ["active upload", { uploadActive: "YES" }, "KEEP_ACTIVE"], ["unknown upload", { uploadActive: "UNKNOWN" }, "KEEP_UNCERTAIN"],
    ["active finalization", { finalizationActive: "YES" }, "KEEP_ACTIVE"], ["unknown finalization", { finalizationActive: "UNKNOWN" }, "KEEP_UNCERTAIN"],
    ["active lease", { activeLeaseUntil: "2026-08-09T11:30:00.000Z" }, "KEEP_ACTIVE"],
    ["active Redis signal", { redisSignal: "ACTIVE" }, "KEEP_ACTIVE"], ["Redis absence without PostgreSQL authority", { redisSignal: "ABSENT", authorityComplete: false }, "KEEP_UNCERTAIN"],
    ["incomplete authority", { authorityComplete: false }, "KEEP_UNCERTAIN"], ["unknown run", { runKnown: false }, "KEEP_UNCERTAIN"],
    ["unknown job", { jobKnown: false }, "KEEP_UNCERTAIN"], ["unknown step", { stepKnown: false }, "KEEP_UNCERTAIN"],
    ["non-terminal state", { terminalStateConfirmed: false }, "KEEP_UNCERTAIN"], ["missing terminal time", { terminalAt: null }, "KEEP_UNCERTAIN"],
    ["Segment READY reference", { activeReferences: 1 }, "KEEP_REFERENCED"], ["cache reference", { activeReferences: 1 }, "KEEP_REFERENCED"],
    ["master reference", { activeReferences: 1 }, "KEEP_REFERENCED"], ["Artifact reference", { activeReferences: 1 }, "KEEP_REFERENCED"],
    ["durable manifest reference", { activeReferences: 1 }, "KEEP_REFERENCED"], ["hold", { activeHold: true }, "KEEP_HOLD"],
    ["retry", { retryRequired: true }, "KEEP_RETRY_REQUIRED"], ["reconciliation", { reconciliationRequired: true }, "KEEP_RETRY_REQUIRED"],
    ["missing manifest", { manifestStatus: "MISSING" }, "KEEP_MANIFEST_MISSING"], ["inconsistent manifest", { manifestStatus: "INCONSISTENT" }, "KEEP_MANIFEST_INCONSISTENT"],
    ["unknown manifest", { manifestStatus: "UNKNOWN" }, "KEEP_UNCERTAIN"], ["promotion running", { promotionStatus: "IN_PROGRESS" }, "KEEP_PROMOTION_INCOMPLETE"],
    ["promotion incomplete", { promotionStatus: "INCOMPLETE" }, "KEEP_PROMOTION_INCOMPLETE"], ["promotion unknown", { promotionStatus: "UNKNOWN" }, "KEEP_UNCERTAIN"],
    ["workspace mismatch", { workspaceMatches: false }, "KEEP_WORKSPACE_MISMATCH"], ["unsafe path", { pathSafety: "UNSAFE" }, "KEEP_UNSAFE_PATH"],
    ["unknown path", { pathSafety: "UNKNOWN" }, "KEEP_UNSAFE_PATH"], ["segment cache", { category: "SEGMENT_CACHE" }, "KEEP_PROTECTED_CATEGORY"],
    ["video master", { category: "VIDEO_MASTER" }, "KEEP_PROTECTED_CATEGORY"], ["audio master", { category: "AUDIO_MASTER" }, "KEEP_PROTECTED_CATEGORY"],
    ["audit evidence", { category: "AUDIT_EVIDENCE" }, "KEEP_PROTECTED_CATEGORY"], ["rights evidence", { category: "RIGHTS_EVIDENCE" }, "KEEP_PROTECTED_CATEGORY"],
  ];
  for (const [name, overrides, expected] of failClosedCases) {
    it(`keeps ${name}`, () => assert.equal(decision(overrides), expected));
  }

  it("does not let disk pressure relax eligibility", () => {
    const reports = (["NORMAL", "HIGH", "CRITICAL"] as const).map((diskPressure) => createRenderScratchGcDryRunV1({ workspaceId: "workspace-1", rootId: "render-scratch-primary", evaluatedAt: NOW, diskPressure, snapshots: [snapshot({ processActive: "UNKNOWN" })] }));
    assert.deepEqual(reports.map((report) => report.candidates[0]!.reasonCode), ["KEEP_UNCERTAIN", "KEEP_UNCERTAIN", "KEEP_UNCERTAIN"]);
    for (const diskPressure of ["NORMAL", "HIGH", "CRITICAL"] as const) {
      assert.equal(createRenderScratchGcDryRunV1({ workspaceId: "workspace-1", rootId: "render-scratch-primary", evaluatedAt: NOW, diskPressure, snapshots: [snapshot()] }).candidates[0]!.reasonCode, "DELETE_ELIGIBLE");
      assert.equal(createRenderScratchGcDryRunV1({ workspaceId: "workspace-1", rootId: "render-scratch-primary", evaluatedAt: NOW, diskPressure, snapshots: [snapshot({ category: "VIDEO_MASTER" })] }).candidates[0]!.reasonCode, "KEEP_PROTECTED_CATEGORY");
    }
  });

  it("applies deterministic entry and byte bounds", () => {
    const many = Array.from({ length: 100 }, (_, index) => snapshot({ itemId: `item-${String(index).padStart(3, "0")}`, relativePath: `workspace-1/run-1/${String(index).padStart(3, "0")}.tmp`, sizeBytes: 1 }));
    const report = createRenderScratchGcDryRunV1({ workspaceId: "workspace-1", rootId: "render-scratch-primary", evaluatedAt: NOW, diskPressure: "CRITICAL", snapshots: many, continuation: { inputCursor: null, nextCursor: "cursor-100", hasMore: true } });
    assert.equal(report.counts.DELETE, 100); assert.equal(report.limitsReached.entries, true);
    assert.equal(report.candidates.length, 100); assert.equal(report.continuation.nextCursor, "cursor-100");
    assert.throws(() => createRenderScratchGcDryRunV1({ workspaceId: "workspace-1", rootId: "render-scratch-primary", evaluatedAt: NOW, diskPressure: "NORMAL", snapshots: [...many, snapshot({ itemId: "overflow", relativePath: "workspace-1/run-1/overflow.tmp" })] }), /entry bound/u);
    const huge = createRenderScratchGcDryRunV1({ workspaceId: "workspace-1", rootId: "render-scratch-primary", evaluatedAt: NOW, diskPressure: "NORMAL", snapshots: [snapshot({ sizeBytes: renderScratchRetentionPolicyV1.maxBytesPerRun + 1 })] });
    assert.equal(huge.candidates[0]!.reasonCode, "KEEP_BATCH_LIMIT"); assert.equal(huge.limitsReached.bytes, true);
  });

  it("is deterministic, hashed, immutable, and rejects forged reports", () => {
    const input = { workspaceId: "workspace-1", rootId: "render-scratch-primary", evaluatedAt: NOW, diskPressure: "NORMAL" as const, snapshots: [snapshot()] };
    const first = createRenderScratchGcDryRunV1(input); const second = createRenderScratchGcDryRunV1(input);
    assert.deepEqual(first, second); assert.ok(Object.isFrozen(first)); assert.deepEqual(rehydrateRenderScratchGcDryRunV1(first), first);
    assert.throws(() => rehydrateRenderScratchGcDryRunV1({ ...first, eligibleBytes: 999 }), /invalid/u);
  });

  it("rejects foreign, sensitive, accessor, symbol, sparse, and non-finite JSON shapes", () => {
    const cleanSnapshot = snapshot();
    assert.throws(() => normalizeRenderScratchItemSnapshotV1({ ...cleanSnapshot, token: "secret-value" }), /foreign properties/u);
    assert.throws(() => normalizeRenderScratchItemSnapshotV1({ ...cleanSnapshot, hostPath: "C:/host/scratch" }), /foreign properties/u);
    const accessor = { ...cleanSnapshot } as Record<string, unknown>;
    Object.defineProperty(accessor, "token", { enumerable: true, get: () => "secret-value" });
    assert.throws(() => normalizeRenderScratchItemSnapshotV1(accessor), /data property/u);
    const symbol = { ...cleanSnapshot, [Symbol("secret")]: true };
    assert.throws(() => normalizeRenderScratchItemSnapshotV1(symbol), /symbol/u);
    assert.throws(() => normalizeRenderScratchItemSnapshotV1({ ...cleanSnapshot, sizeBytes: Number.NaN }), /non-finite/u);
    const report = createRenderScratchGcDryRunV1({ workspaceId: "workspace-1", rootId: "render-scratch-primary", evaluatedAt: NOW, diskPressure: "NORMAL", snapshots: [cleanSnapshot] });
    assert.throws(() => rehydrateRenderScratchGcDryRunV1({ ...report, token: "secret-value" }), /foreign properties/u);
    assert.throws(() => rehydrateRenderScratchGcDryRunV1({ ...report, candidates: report.candidates.map((value) => ({ ...value, unknownNormativeField: true })) }), /foreign properties/u);
    assert.throws(() => rehydrateRenderScratchGcDryRunV1({ ...report, candidates: report.candidates.map((value) => ({ ...value, snapshot: { ...value.snapshot, hostPath: "C:/host/scratch" } })) }), /foreign properties/u);
    assert.throws(() => createRenderScratchGcDryRunV1({ workspaceId: "workspace-1", rootId: "render-scratch-primary", evaluatedAt: NOW, diskPressure: "NORMAL", snapshots: [cleanSnapshot], continuation: { inputCursor: null, nextCursor: "C:/host/cursor", hasMore: true } }), /non-sensitive cursor/u);
  });

  it("rejects traversal, absolute, UNC, duplicate ids, cross-workspace data, and unknown roots", () => {
    for (const relativePath of ["../x", "a/../x", "/tmp/x", "C:/tmp/x", "//server/share/x", "a\\x", "a//x"]) {
      assert.throws(() => decision({ relativePath }), /path/ui);
    }
    assert.throws(() => createRenderScratchGcDryRunV1({ workspaceId: "workspace-1", rootId: "render-scratch-primary", evaluatedAt: NOW, diskPressure: "NORMAL", snapshots: [snapshot(), snapshot()] }), /unique/u);
    assert.equal(decision({ workspaceId: "workspace-2" }), "KEEP_WORKSPACE_MISMATCH");
    assert.equal(decision({ relativePath: "workspace-2/run-1/attempt.tmp" }), "KEEP_WORKSPACE_MISMATCH");
    assert.throws(() => createRenderScratchGcDryRunV1({ workspaceId: "workspace-1", rootId: "other-root", evaluatedAt: NOW, diskPressure: "NORMAL", snapshots: [] }), /allowlisted/u);
  });
});
