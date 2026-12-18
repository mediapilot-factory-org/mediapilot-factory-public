import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createRenderScratchGcDryRunV1, type RenderScratchItemSnapshotV1 } from "@mediapilot/domain";
import { RenderScratchGarbageCollector, RenderScratchGcError, type RenderScratchAuthority, type RenderScratchClock, type RenderScratchDeleteResult, type RenderScratchFileStore, type RenderScratchInspectResult } from "../src/index.js";
import { recordS9009ScenarioFragment } from "./s9-009-result-recorder.js";

const NOW = "2026-08-09T12:00:00.000Z";
function snapshot(overrides: Partial<RenderScratchItemSnapshotV1> = {}): RenderScratchItemSnapshotV1 {
  return { schemaVersion: "render-scratch-item-snapshot.v1", itemId: "item-1", workspaceId: "workspace-1", rootId: "render-scratch-primary", relativePath: "workspace-1/run-1/a.tmp", category: "ATTEMPT_OUTPUT_TEMP", sha256: "a".repeat(64), sizeBytes: 12, mtimeMs: 1, terminalAt: "2026-08-07T12:00:00.000Z", authorityComplete: true, workspaceMatches: true, runKnown: true, jobKnown: true, stepKnown: true, terminalStateConfirmed: true, activeLeaseUntil: null, redisSignal: "INACTIVE", processActive: "NO", writeActive: "NO", uploadActive: "NO", finalizationActive: "NO", promotionStatus: "COMPLETE", manifestStatus: "CONSISTENT", retryRequired: false, reconciliationRequired: false, activeReferences: 0, activeHold: false, pathSafety: "SAFE", ...overrides };
}
class Clock implements RenderScratchClock { public constructor(public value = NOW) {} public now(): Date { return new Date(this.value); } }
class Authority implements RenderScratchAuthority {
  public acquired = 0; public released = 0; public revalidations = 0; public available = true; public current: RenderScratchItemSnapshotV1 | null;
  public constructor(public snapshots: readonly RenderScratchItemSnapshotV1[]) { this.current = snapshots[0] ?? null; }
  public async listSnapshots(_input: Readonly<{ workspaceId: string; rootId: string; limit: number; cursor: string | null; evaluatedAt: string }>): Promise<Readonly<{ snapshots: readonly RenderScratchItemSnapshotV1[]; hasMore: boolean; nextCursor: string | null }>> { return { snapshots: this.snapshots, hasMore: false, nextCursor: null }; }
  public async revalidateSnapshot(input: Readonly<{ itemId: string }>): Promise<RenderScratchItemSnapshotV1 | null> { this.revalidations += 1; return this.current?.itemId === input.itemId ? this.current : this.snapshots.find((item) => item.itemId === input.itemId) ?? null; }
  public async acquireGlobalCleanupLease(): Promise<string | null> { this.acquired += 1; return this.available ? "lease-1" : null; }
  public async releaseGlobalCleanupLease(): Promise<void> { this.released += 1; }
}
class Store implements RenderScratchFileStore {
  public inspections = 0; public deletions = 0; public inspectResult: RenderScratchInspectResult = { status: "MATCH", identityProof: { token: "proof-1" } }; public deleteResult: RenderScratchDeleteResult = { status: "DELETED" };
  public async inspectExact(): Promise<RenderScratchInspectResult> { this.inspections += 1; return this.inspectResult; }
  public async deleteExact(): Promise<RenderScratchDeleteResult> { this.deletions += 1; return this.deleteResult; }
}
function report(item = snapshot()) { return createRenderScratchGcDryRunV1({ workspaceId: "workspace-1", rootId: "render-scratch-primary", evaluatedAt: NOW, diskPressure: "NORMAL", snapshots: [item] }); }

describe("RenderScratchGarbageCollector", () => {
  it("measures S9-009 recovery and uncertain authorities as protected without deletion", async () => {
    const protectedItems = [
      snapshot({ itemId: "retry-required", relativePath: "workspace-1/run-1/retry.tmp", retryRequired: true }),
      snapshot({ itemId: "reconciliation-required", relativePath: "workspace-1/run-1/reconcile.tmp", reconciliationRequired: true }),
      snapshot({ itemId: "process-active", relativePath: "workspace-1/run-1/active.tmp", processActive: "YES" }),
      snapshot({ itemId: "promotion-uncertain", relativePath: "workspace-1/run-1/promotion.tmp", promotionStatus: "UNKNOWN" }),
      snapshot({ itemId: "authority-incomplete", relativePath: "workspace-1/run-1/incomplete.tmp", authorityComplete: false }),
    ];
    const store = new Store(); const dry = await new RenderScratchGarbageCollector(new Authority(protectedItems), store, new Clock()).dryRun({ workspaceId: "workspace-1", rootId: "render-scratch-primary" });
    const decisions = Object.fromEntries(dry.candidates.map((candidate) => [candidate.snapshot.itemId, candidate.reasonCode])); assert.deepEqual(decisions, { "retry-required": "KEEP_RETRY_REQUIRED", "reconciliation-required": "KEEP_RETRY_REQUIRED", "process-active": "KEEP_ACTIVE", "promotion-uncertain": "KEEP_UNCERTAIN", "authority-incomplete": "KEEP_UNCERTAIN" }); assert.equal(store.deletions, 0);
    const first = dry.candidates[0]!; const authority = { family: "RECOVERY_SCRATCH", identity: first.candidateIdentity, contentHash: dry.reportHash, objectStorageKey: null, checksum: first.snapshot.sha256, idempotencyKey: first.candidateIdentity };
    const common = { sourceHarness: "packages/application/tests/render-scratch-garbage-collector.test.ts", requestAuthority: authority, authorityBefore: authority, authorityAfter: authority, result: { kind: "GC" as const, observed: "ALL_RECOVERY_AUTHORITIES_KEPT", classification: "NONE" }, reconciliationOperations: ["POSTGRESQL_AUTHORITY_READ", "SCRATCH_SNAPSHOT_POLICY_EVALUATION"], counters: { putAttempts: 0, committedWrites: 0, reuseOrReconciliationCount: dry.candidates.length, overwriteCount: 0, durableCardinality: 0 }, states: { afterFault: "RECOVERY_AUTHORITY_PRESENT", afterReconciliation: "KEEP_DECISIONS_PROVED", afterRetry: "SCRATCH_RETAINED" }, observations: { decisions, protectedItemCount: dry.candidates.length, deleteCount: store.deletions, reportHash: dry.reportHash } } as const;
    await recordS9009ScenarioFragment({ scenarioId: "S9-009-014", sourceId: "scratch-recovery", ...common, fault: { type: "INTERRUPTED_RECOVERY", observed: "RETRY_AND_RECONCILIATION_FLAGS_PRESENT" } });
    await recordS9009ScenarioFragment({ scenarioId: "S9-009-015", sourceId: "gc-recovery", ...common, fault: { type: "GC_DURING_RECOVERY", observed: "ACTIVE_UNCERTAIN_INCOMPLETE_AUTHORITIES_PRESENT" } });
  });
  it("defaults to dry-run and performs no file mutation", async () => {
    const authority = new Authority([snapshot()]); const store = new Store(); const gc = new RenderScratchGarbageCollector(authority, store, new Clock());
    const result = await gc.dryRun({ workspaceId: "workspace-1", rootId: "render-scratch-primary" });
    assert.equal(result.mode, "DRY_RUN"); assert.equal(result.counts.DELETE, 1); assert.equal(store.deletions, 0); assert.equal(authority.acquired, 0);
    await assert.rejects(gc.apply({ report: result, expectedReportHash: result.reportHash, activation: "S9_008_EXPLICIT_APPLY" }), (error: unknown) => error instanceof RenderScratchGcError && error.code === "RENDER_SCRATCH_GC_APPLY_DISABLED");
  });
  it("deletes only after exact report, authority, identity, and lease validation", async () => {
    const authority = new Authority([snapshot()]); const store = new Store(); const dry = report(); const result = await new RenderScratchGarbageCollector(authority, store, new Clock(), { applyEnabled: true }).apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" });
    assert.equal(result.outcome, "COMPLETED"); assert.equal(result.metrics.deleted, 1); assert.equal(result.metrics.freedBytes, 12); assert.equal(store.inspections, 1); assert.equal(store.deletions, 1); assert.equal(authority.revalidations, 2); assert.equal(authority.acquired, 1); assert.equal(authority.released, 1);
  });
  it("rejects a forged hash, an expired report, and concurrent global execution", async () => {
    const dry = report(); const authority = new Authority([snapshot()]); const store = new Store(); const clock = new Clock(); const gc = new RenderScratchGarbageCollector(authority, store, clock, { applyEnabled: true });
    await assert.rejects(gc.apply({ report: dry, expectedReportHash: "0".repeat(64), activation: "S9_008_EXPLICIT_APPLY" }), /exact dry-run/u);
    clock.value = "2026-08-09T12:05:00.001Z"; await assert.rejects(gc.apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" }), (error: unknown) => error instanceof RenderScratchGcError && error.code === "RENDER_SCRATCH_GC_REPORT_EXPIRED");
    clock.value = NOW; authority.available = false; await assert.rejects(gc.apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" }), (error: unknown) => error instanceof RenderScratchGcError && error.code === "RENDER_SCRATCH_GC_ALREADY_RUNNING");
  });
  it("keeps an item whose authority or file identity changed after dry-run", async () => {
    const authority = new Authority([snapshot()]); authority.current = snapshot({ activeReferences: 1 }); const store = new Store(); const dry = report();
    const first = await new RenderScratchGarbageCollector(authority, store, new Clock(), { applyEnabled: true }).apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" });
    assert.equal(first.results[0]!.status, "KEPT_CHANGED"); assert.equal(store.inspections, 0); assert.equal(store.deletions, 0);
    authority.current = snapshot(); store.inspectResult = { status: "IDENTITY_MISMATCH", detail: "changed" };
    const second = await new RenderScratchGarbageCollector(authority, store, new Clock(), { applyEnabled: true }).apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" });
    assert.equal(second.results[0]!.status, "KEPT_CHANGED"); assert.equal(store.deletions, 0);
  });
  it("revalidates business authority after filesystem inspection and keeps a late change", async () => {
    const authority = new Authority([snapshot()]); const store = new Store(); const dry = report();
    authority.revalidateSnapshot = async () => { authority.revalidations += 1; return authority.revalidations === 1 ? snapshot() : snapshot({ activeReferences: 1 }); };
    const result = await new RenderScratchGarbageCollector(authority, store, new Clock(), { applyEnabled: true }).apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" });
    assert.equal(result.results[0]!.status, "KEPT_CHANGED"); assert.equal(authority.revalidations, 2); assert.equal(store.inspections, 1); assert.equal(store.deletions, 0);
  });
  it("keeps locked and permission-denied files", async () => {
    for (const [inspection, expected] of [[{ status: "LOCKED", detail: "busy" }, "KEPT_LOCKED"], [{ status: "PERMISSION_DENIED", detail: "denied" }, "KEPT_PERMISSION_DENIED"]] as const) {
      const authority = new Authority([snapshot()]); const store = new Store(); store.inspectResult = inspection; const dry = report();
      const result = await new RenderScratchGarbageCollector(authority, store, new Clock(), { applyEnabled: true }).apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" });
      assert.equal(result.results[0]!.status, expected); assert.equal(store.deletions, 0); assert.equal(authority.released, 1);
    }
  });
  it("reconciles disappearance, uncertain deletion, crash rerun, and concurrent retry idempotently", async () => {
    const dry = report(); const absentStore = new Store(); absentStore.inspectResult = { status: "NOT_FOUND" };
    const absent = await new RenderScratchGarbageCollector(new Authority([snapshot()]), absentStore, new Clock(), { applyEnabled: true }).apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" });
    assert.equal(absent.results[0]!.status, "RECONCILED_ABSENT"); assert.equal(absentStore.deletions, 0);
    const uncertainStore = new Store(); uncertainStore.deleteResult = { status: "UNKNOWN", detail: "lost acknowledgement" }; uncertainStore.inspectExact = async () => { uncertainStore.inspections += 1; return uncertainStore.inspections === 1 ? { status: "MATCH", identityProof: { token: "proof-uncertain" } } : { status: "NOT_FOUND" }; };
    const uncertain = await new RenderScratchGarbageCollector(new Authority([snapshot()]), uncertainStore, new Clock(), { applyEnabled: true }).apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" });
    assert.equal(uncertain.results[0]!.status, "RECONCILED_ABSENT"); assert.equal(uncertain.metrics.freedBytes, 12);
    const concurrentStore = new Store(); concurrentStore.deleteResult = { status: "NOT_FOUND" };
    const concurrent = await new RenderScratchGarbageCollector(new Authority([snapshot()]), concurrentStore, new Clock(), { applyEnabled: true }).apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" });
    assert.equal(concurrent.results[0]!.status, "RECONCILED_ABSENT"); assert.equal(concurrent.metrics.deleted, 0);
  });
  it("bounds duration deterministically and releases the global lease", async () => {
    const deadline = "2026-08-09T12:00:30.000Z"; const values = [NOW, deadline];
    const clock: RenderScratchClock = { now: () => new Date(values.shift() ?? deadline) };
    const authority = new Authority([snapshot()]); const store = new Store(); const dry = report();
    const result = await new RenderScratchGarbageCollector(authority, store, clock, { applyEnabled: true }).apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" });
    assert.equal(result.results[0]!.status, "KEPT_TIME_LIMIT"); assert.equal(result.metrics.durationMs, 30_000); assert.equal(store.inspections, 0); assert.equal(authority.released, 1);
  });
  it("fails closed when filesystem inspection consumes the remaining deadline", async () => {
    const clock = new Clock(); const authority = new Authority([snapshot()]); const store = new Store(); const dry = report();
    store.inspectExact = async () => { store.inspections += 1; clock.value = "2026-08-09T12:00:30.000Z"; return { status: "MATCH", identityProof: { token: "proof-deadline" } }; };
    const result = await new RenderScratchGarbageCollector(authority, store, clock, { applyEnabled: true }).apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" });
    assert.equal(result.results[0]!.status, "KEPT_TIME_LIMIT"); assert.equal(store.deletions, 0); assert.equal(authority.revalidations, 1); assert.equal(authority.released, 1);
  });
  it("observes a >100 inventory and advances without starving the next page", async () => {
    const all = Array.from({ length: 101 }, (_, index) => snapshot({ itemId: `item-${String(index).padStart(3, "0")}`, relativePath: `workspace-1/run-1/${String(index).padStart(3, "0")}.tmp` }));
    const authority = new Authority(all);
    authority.listSnapshots = async (input) => input.cursor === null
      ? { snapshots: all.slice(0, 100), hasMore: true, nextCursor: "cursor-100" }
      : { snapshots: all.slice(100), hasMore: false, nextCursor: null };
    const gc = new RenderScratchGarbageCollector(authority, new Store(), new Clock());
    const first = await gc.dryRun({ workspaceId: "workspace-1", rootId: "render-scratch-primary" });
    assert.equal(first.candidates.length, 100); assert.equal(first.limitsReached.entries, true); assert.equal(first.continuation.nextCursor, "cursor-100");
    const second = await gc.dryRunContinuation({ workspaceId: "workspace-1", rootId: "render-scratch-primary", cursor: first.continuation.nextCursor! });
    assert.equal(second.candidates.length, 1); assert.equal(second.candidates[0]!.snapshot.itemId, "item-100"); assert.equal(second.continuation.hasMore, false);
  });
  it("recovers from a crash after the first exact effect without deleting twice", async () => {
    const firstItem = snapshot(); const secondItem = snapshot({ itemId: "item-2", relativePath: "workspace-1/run-1/b.tmp", sha256: "b".repeat(64) });
    const dry = createRenderScratchGcDryRunV1({ workspaceId: "workspace-1", rootId: "render-scratch-primary", evaluatedAt: NOW, diskPressure: "NORMAL", snapshots: [firstItem, secondItem] });
    const authority = new Authority([firstItem, secondItem]); const removed = new Set<string>(); let crash = true;
    const store: RenderScratchFileStore = { inspectExact: async ({ snapshot: item }) => removed.has(item.itemId) ? { status: "NOT_FOUND" } : { status: "MATCH", identityProof: { token: `proof-${item.itemId}` } }, deleteExact: async ({ snapshot: item }) => { if (item.itemId === "item-2" && crash) { crash = false; throw new Error("simulated process crash"); } removed.add(item.itemId); return { status: "DELETED" }; } };
    const gc = new RenderScratchGarbageCollector(authority, store, new Clock(), { applyEnabled: true });
    await assert.rejects(gc.apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" }), /simulated process crash/u);
    assert.deepEqual([...removed], ["item-1"]); assert.equal(authority.released, 1);
    const rerun = await gc.apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" });
    assert.equal(rerun.metrics.reconciledAbsent, 1); assert.equal(rerun.metrics.deleted, 1); assert.deepEqual([...removed].sort(), ["item-1", "item-2"]);
  });
  it("allows only one of two genuinely overlapping GC runs", async () => {
    const authority = new Authority([snapshot()]); let held = false;
    authority.acquireGlobalCleanupLease = async () => { if (held) return null; held = true; return "exclusive-lease"; };
    authority.releaseGlobalCleanupLease = async () => { held = false; authority.released += 1; };
    let entered!: () => void; const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
    let continueDelete!: () => void; const continuePromise = new Promise<void>((resolve) => { continueDelete = resolve; });
    const store: RenderScratchFileStore = { inspectExact: async () => ({ status: "MATCH", identityProof: { token: "proof-overlap" } }), deleteExact: async () => { entered(); await continuePromise; return { status: "DELETED" }; } };
    const dry = report(); const gc = new RenderScratchGarbageCollector(authority, store, new Clock(), { applyEnabled: true });
    const first = gc.apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" }); await enteredPromise;
    await assert.rejects(gc.apply({ report: dry, expectedReportHash: dry.reportHash, activation: "S9_008_EXPLICIT_APPLY" }), (error: unknown) => error instanceof RenderScratchGcError && error.code === "RENDER_SCRATCH_GC_ALREADY_RUNNING");
    continueDelete(); const completed = await first; assert.equal(completed.metrics.deleted, 1); assert.equal(authority.released, 1);
  });
});
