import assert from "node:assert/strict";
import test from "node:test";

import {
  createAssetGcObjectV1,
  type AssetGcDryRunV1,
  type AssetGcObjectSnapshotV1,
  type AssetGcObjectV1,
} from "@mediapilot/domain";

import {
  AssetGarbageCollector,
  AssetGcError,
  type AssetGcObjectStore,
  type AssetGcRepository,
  type AssetGcStorageDeleteResult,
  type AssetGcStorageHeadResult,
  type FinalizeAssetGcCandidateInput,
  type MarkAssetGcCandidateInput,
  type PrepareAssetGcCandidateInput,
  type PrepareAssetGcCandidateResult,
} from "../../src/index.js";

const workspaceId = "91000000-0000-4000-8000-000000000001";
const cutoffAt = "2027-01-01T00:00:00.000Z";

function derivative(id = "derivative-object"): AssetGcObjectV1 {
  return createAssetGcObjectV1({
    schemaVersion: "asset-gc-object.v1",
    objectId: id,
    workspaceId,
    kind: "DERIVATIVE",
    status: "TERMINAL",
    assetId: "asset-1",
    assetVersionId: "asset-version-1",
    derivativeId: id,
    parentObjectId: "original-object",
    canonicalObjectId: null,
    objectKey: `workspaces/${workspaceId}/derivatives/${id}`,
    sha256: "a".repeat(64),
    sizeBytes: 1_024,
    reproducible: true,
    registeredAt: "2025-12-01T00:00:00.000Z",
    terminalAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
  });
}

function snapshot(object = derivative()): AssetGcObjectSnapshotV1 {
  return {
    object,
    protection: {
      databaseComplete: true,
      usageLedgerReferences: 0,
      publicationReferences: 0,
      activeReferences: 0,
      retainedChildReferences: 0,
      rightsEvidenceReferences: 0,
      activeHolds: 0,
      uncertainEffect: false,
    },
  };
}

class FakeRepository implements AssetGcRepository {
  public report: AssetGcDryRunV1 | null = null;
  public prepared: AssetGcObjectV1[] = [];
  public finalized: FinalizeAssetGcCandidateInput[] = [];
  public reconciliation: MarkAssetGcCandidateInput[] = [];
  public conflicts: MarkAssetGcCandidateInput[] = [];
  public completions: string[] = [];

  public constructor(public readonly snapshots: readonly AssetGcObjectSnapshotV1[]) {}

  public async listSnapshots(input: { workspaceId: string; cutoffAt: string; limit: 100 }): Promise<readonly AssetGcObjectSnapshotV1[]> {
    assert.equal(input.workspaceId, workspaceId);
    assert.equal(input.limit, 100);
    return this.snapshots;
  }

  public async recordDryRun(report: AssetGcDryRunV1): Promise<"RECORDED"> {
    this.report = report;
    return "RECORDED";
  }

  public async getDryRun(): Promise<AssetGcDryRunV1 | null> {
    return this.report;
  }

  public async prepareCandidate(input: PrepareAssetGcCandidateInput): Promise<PrepareAssetGcCandidateResult> {
    const found = this.snapshots.find((item) => item.object.objectId === input.candidate.objectId)?.object;
    if (found === undefined) return { outcome: "INTEGRITY_CONFLICT", reason: "missing" };
    this.prepared.push(found);
    return { outcome: "PREPARED", object: found };
  }

  public async finalizeDeleted(input: FinalizeAssetGcCandidateInput): Promise<void> {
    this.finalized.push(input);
  }

  public async markReconciliationRequired(input: MarkAssetGcCandidateInput): Promise<void> {
    this.reconciliation.push(input);
  }

  public async markIntegrityConflict(input: MarkAssetGcCandidateInput): Promise<void> {
    this.conflicts.push(input);
  }

  public async completeApply(input: { outcome: string }): Promise<void> {
    this.completions.push(input.outcome);
  }
}

class FakeStore implements AssetGcObjectStore {
  public heads = 0;
  public deletes = 0;
  public maxInFlight = 0;
  private inFlight = 0;

  public constructor(
    public headResult: AssetGcStorageHeadResult = { status: "FOUND", sha256: "a".repeat(64), sizeBytes: 1_024 },
    public deleteResult: AssetGcStorageDeleteResult = { status: "DELETED" },
  ) {}

  public async headExact(): Promise<AssetGcStorageHeadResult> {
    this.heads += 1;
    return this.headResult;
  }

  public async deleteExact(): Promise<AssetGcStorageDeleteResult> {
    this.deletes += 1;
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    this.inFlight -= 1;
    return this.deleteResult;
  }
}

test("DRY_RUN is deterministic and never calls Object Storage", async () => {
  const repository = new FakeRepository([snapshot()]);
  const store = new FakeStore();
  const collector = new AssetGarbageCollector(repository, store);
  const report = await collector.dryRun({ workspaceId, cutoffAt });
  assert.equal(report.mode, "DRY_RUN");
  assert.equal(report.counts.ELIGIBLE, 1);
  assert.equal(repository.report?.reportHash, report.reportHash);
  assert.equal(store.heads, 0);
  assert.equal(store.deletes, 0);
  assert.equal(repository.prepared.length, 0);
});

test("APPLY is disabled by default even for an eligible approved dry-run", async () => {
  const repository = new FakeRepository([snapshot()]);
  const store = new FakeStore();
  const collector = new AssetGarbageCollector(repository, store);
  const report = await collector.dryRun({ workspaceId, cutoffAt });
  await assert.rejects(
    collector.apply({ workspaceId, runId: report.runId, reportHash: report.reportHash, activation: "S7_008_EXPLICIT_APPLY", occurredAt: cutoffAt }),
    (error: unknown) => error instanceof AssetGcError && error.code === "ASSET_GC_APPLY_DISABLED",
  );
  assert.equal(store.deletes, 0);
});

test("an explicitly enabled isolated APPLY deletes one exact verified object", async () => {
  const repository = new FakeRepository([snapshot()]);
  const store = new FakeStore();
  const collector = new AssetGarbageCollector(repository, store, { applyEnabled: true });
  const report = await collector.dryRun({ workspaceId, cutoffAt });
  const result = await collector.apply({ workspaceId, runId: report.runId, reportHash: report.reportHash, activation: "S7_008_EXPLICIT_APPLY", occurredAt: cutoffAt });
  assert.deepEqual(result, { outcome: "COMPLETED", deleted: 1, reconciled: 0, skipped: 0, stoppedAtCandidateIdentity: null });
  assert.equal(store.heads, 1);
  assert.equal(store.deletes, 1);
  assert.equal(store.maxInFlight, 1);
  assert.equal(repository.finalized.length, 1);
  assert.equal(repository.finalized[0]?.reconciled, false);
  assert.deepEqual(repository.completions, ["COMPLETED"]);
});

test("an absent exact object is reconciled without issuing delete", async () => {
  const repository = new FakeRepository([snapshot()]);
  const store = new FakeStore({ status: "NOT_FOUND" });
  const collector = new AssetGarbageCollector(repository, store, { applyEnabled: true });
  const report = await collector.dryRun({ workspaceId, cutoffAt });
  const result = await collector.apply({ workspaceId, runId: report.runId, reportHash: report.reportHash, activation: "S7_008_EXPLICIT_APPLY", occurredAt: cutoffAt });
  assert.equal(result.reconciled, 1);
  assert.equal(store.deletes, 0);
  assert.equal(repository.finalized[0]?.reconciled, true);
});

test("an uncertain delete requires reconciliation and is never retried blindly", async () => {
  const repository = new FakeRepository([snapshot()]);
  const store = new FakeStore({ status: "FOUND", sha256: "a".repeat(64), sizeBytes: 1_024 }, { status: "UNKNOWN" });
  const collector = new AssetGarbageCollector(repository, store, { applyEnabled: true });
  const report = await collector.dryRun({ workspaceId, cutoffAt });
  const result = await collector.apply({ workspaceId, runId: report.runId, reportHash: report.reportHash, activation: "S7_008_EXPLICIT_APPLY", occurredAt: cutoffAt });
  assert.equal(result.outcome, "RECONCILIATION_REQUIRED");
  assert.equal(store.deletes, 1);
  assert.equal(repository.reconciliation.length, 1);
  assert.equal(repository.finalized.length, 0);
  assert.deepEqual(repository.completions, ["RECONCILIATION_REQUIRED"]);
});

test("an identity conflict stops the batch before any exact deletion", async () => {
  const first = derivative("derivative-a");
  const second = derivative("derivative-b");
  const repository = new FakeRepository([snapshot(first), snapshot(second)]);
  const store = new FakeStore({ status: "FOUND", sha256: "f".repeat(64), sizeBytes: 1_024 });
  const collector = new AssetGarbageCollector(repository, store, { applyEnabled: true });
  const report = await collector.dryRun({ workspaceId, cutoffAt });
  const result = await collector.apply({ workspaceId, runId: report.runId, reportHash: report.reportHash, activation: "S7_008_EXPLICIT_APPLY", occurredAt: cutoffAt });
  assert.equal(result.outcome, "STOPPED_INTEGRITY_CONFLICT");
  assert.equal(repository.prepared.length, 1);
  assert.equal(repository.conflicts.length, 1);
  assert.equal(store.deletes, 0);
  assert.deepEqual(repository.completions, ["STOPPED_INTEGRITY_CONFLICT"]);
});

test("a forged report hash cannot activate APPLY", async () => {
  const repository = new FakeRepository([snapshot()]);
  const store = new FakeStore();
  const collector = new AssetGarbageCollector(repository, store, { applyEnabled: true });
  const report = await collector.dryRun({ workspaceId, cutoffAt });
  await assert.rejects(
    collector.apply({ workspaceId, runId: report.runId, reportHash: "f".repeat(64), activation: "S7_008_EXPLICIT_APPLY", occurredAt: cutoffAt }),
    (error: unknown) => error instanceof AssetGcError && error.code === "ASSET_GC_RUN_MISMATCH",
  );
  assert.equal(store.deletes, 0);
});

test("section 7 previews all three deadlines on exact GC snapshots without preparing deletion", async () => {
  const cutoffAt = "2027-01-01T00:00:00.000Z";
  const master = snapshot(derivative("master"));
  const retained = snapshot(derivative("retained"));
  const neverRetained = snapshot(createAssetGcObjectV1({
    ...derivative("never-retained"),
    registeredAt: "2026-12-25T00:00:00.000Z",
    terminalAt: "2026-12-25T00:00:00.000Z",
  }));
  const reused = snapshot(derivative("reused"));
  const repository = new FakeRepository([master, retained, neverRetained, reused]);
  const store = new FakeStore();
  const collector = new AssetGarbageCollector(repository, store, { applyEnabled: true });
  const result = await collector.previewSection7Retention({
    workspaceId,
    cutoffAt,
    evidence: [
      { objectId: master.object.objectId, objectContentHash: master.object.contentHash,
        facts: { category: "PRODUCTION_RETOUCH_MEDIA", verifiedPublicationAt: "2026-12-25T00:00:00.000Z" } },
      { objectId: retained.object.objectId, objectContentHash: retained.object.contentHash,
        facts: { category: "RETAINED_IMAGE", lastUsedAt: "2026-10-03T00:00:00.000Z" } },
      { objectId: neverRetained.object.objectId, objectContentHash: neverRetained.object.contentHash,
        facts: { category: "NEVER_RETAINED_MEDIA", confirmedNeverRetainedAt: cutoffAt } },
      { objectId: reused.object.objectId, objectContentHash: reused.object.contentHash,
        facts: { category: "RETAINED_IMAGE", lastUsedAt: "2026-10-03T00:00:00.001Z" } },
    ],
  });
  assert.equal(result.mode, "PREVIEW_ONLY");
  assert.deepEqual(result.candidates.map((candidate) => [
    candidate.objectId, candidate.disposition, candidate.earliestReviewAt, candidate.reasonCode,
  ]), [
    ["master", "DEADLINE_REACHED", cutoffAt, "GC_SECTION7_DEADLINE_REACHED"],
    ["never-retained", "DEADLINE_REACHED", cutoffAt, "GC_SECTION7_DEADLINE_REACHED"],
    ["retained", "DEADLINE_REACHED", cutoffAt, "GC_SECTION7_DEADLINE_REACHED"],
    ["reused", "PROTECTED", "2027-01-01T00:00:00.001Z", "GC_RETENTION_NOT_REACHED"],
  ]);
  assert.equal("runId" in result, false);
  assert.equal("reportHash" in result, false);
  assert.equal(repository.report, null);
  assert.equal(repository.prepared.length, 0);
  assert.equal(store.heads, 0);
  assert.equal(store.deletes, 0);
});

test("section 7 retains active references, incidents, missing receipts and stale proofs", async () => {
  const active = snapshot(derivative("active-reference"));
  const held = snapshot(derivative("incident"));
  const historical = snapshot(derivative("historical-ledger-reference"));
  const unpublished = snapshot(derivative("unpublished"));
  const stale = snapshot(derivative("stale"));
  const unconfirmed = snapshot(derivative("unconfirmed"));
  const unknown = snapshot(derivative("unknown"));
  const repository = new FakeRepository([
    { ...active, protection: { ...active.protection, activeReferences: 1 } },
    { ...held, protection: { ...held.protection, activeHolds: 1 } },
    { ...historical, protection: { ...historical.protection, usageLedgerReferences: 1 } },
    unpublished, stale, unconfirmed, unknown,
  ]);
  const collector = new AssetGarbageCollector(repository, new FakeStore());
  const verifiedPublicationAt = "2026-03-01T00:00:00.000Z";
  const result = await collector.previewSection7Retention({
    workspaceId,
    cutoffAt,
    evidence: [
      ...[active, held, historical].map(({ object }) => ({
        objectId: object.objectId,
        objectContentHash: object.contentHash,
        facts: { category: "PRODUCTION_RETOUCH_MEDIA" as const, verifiedPublicationAt },
      })),
      { objectId: unpublished.object.objectId, objectContentHash: unpublished.object.contentHash,
        facts: { category: "PRODUCTION_RETOUCH_MEDIA", verifiedPublicationAt: null } },
      { objectId: stale.object.objectId, objectContentHash: "a".repeat(64),
        facts: { category: "PRODUCTION_RETOUCH_MEDIA", verifiedPublicationAt } },
      { objectId: unconfirmed.object.objectId, objectContentHash: unconfirmed.object.contentHash,
        facts: { category: "NEVER_RETAINED_MEDIA", confirmedNeverRetainedAt: "2026-12-30T00:00:00.000Z" } },
    ],
  });
  assert.deepEqual(result.candidates.map((candidate) => [candidate.objectId, candidate.disposition, candidate.reasonCode]), [
    ["active-reference", "PROTECTED", "GC_ACTIVE_REFERENCE_PROTECTED"],
    ["historical-ledger-reference", "PROTECTED", "GC_USAGE_LEDGER_PROTECTED"],
    ["incident", "PROTECTED", "GC_HOLD_PROTECTED"],
    ["stale", "REVIEW", "GC_SECTION7_EVIDENCE_INCOMPLETE"],
    ["unconfirmed", "REVIEW", "GC_SECTION7_EVIDENCE_INCOMPLETE"],
    ["unknown", "REVIEW", "GC_SECTION7_EVIDENCE_INCOMPLETE"],
    ["unpublished", "PROTECTED", "GC_SECTION7_PUBLICATION_UNVERIFIED"],
  ]);
  assert.equal(result.candidates.find((candidate) => candidate.objectId === "incident")?.earliestReviewAt,
    "2026-03-08T00:00:00.000Z");
  assert.equal(repository.report, null);
});

test("section 7 validates the cutoff and blocks duplicate or cross-workspace snapshots", async () => {
  const own = snapshot(derivative());
  const otherWorkspaceId = "81000000-0000-4000-8000-000000000001";
  const foreign = snapshot(createAssetGcObjectV1({
    ...own.object, workspaceId: otherWorkspaceId, objectKey: `workspaces/${otherWorkspaceId}/derivatives/foreign`,
  }));
  const store = new FakeStore();
  const foreignCollector = new AssetGarbageCollector(new FakeRepository([foreign]), store);
  await assert.rejects(() => foreignCollector.previewSection7Retention({ workspaceId, cutoffAt, evidence: [] }),
    /must be unique and Workspace-scoped/u);
  const ownCollector = new AssetGarbageCollector(new FakeRepository([own]), store);
  const item = { objectId: own.object.objectId, objectContentHash: own.object.contentHash,
    facts: { category: "CHANNEL_IDENTITY" as const } };
  await assert.rejects(() => ownCollector.previewSection7Retention({ workspaceId, cutoffAt, evidence: [item, item] }),
    (error: unknown) => error instanceof AssetGcError && error.code === "ASSET_GC_RUN_MISMATCH");
  await assert.rejects(() => ownCollector.previewSection7Retention({ workspaceId, cutoffAt: "2027-01-01", evidence: [] }),
    (error: unknown) => error instanceof AssetGcError && error.code === "ASSET_GC_RUN_MISMATCH");
  const durable = await ownCollector.previewSection7Retention({ workspaceId, cutoffAt, evidence: [item] });
  assert.equal(durable.candidates[0]?.reasonCode, "GC_SECTION7_DURABLE_MEDIA");
  assert.equal(durable.candidates[0]?.earliestReviewAt, null);
});

test("section 7 reads only durable repository evidence by default and includes the exact master", async () => {
  const repository = new FakeRepository([]);
  const store = new FakeStore();
  const master = {
    workspaceId,
    objectId: "master-authority",
    objectContentHash: "e".repeat(64),
    registeredAt: "2026-12-01T00:00:00.000Z",
  };
  const supported = Object.assign(repository, {
    async readSection7Snapshots(input: { workspaceId: string; cutoffAt: string; limit: 100 }) {
      assert.deepEqual(input, { workspaceId, cutoffAt, limit: 100 });
      return {
        snapshots: [],
        evidence: [
          { objectId: master.objectId, objectContentHash: master.objectContentHash,
            facts: { category: "PRODUCTION_RETOUCH_MEDIA" as const, verifiedPublicationAt: "2026-12-25T00:00:00.000Z" } },
        ],
        masters: [{ ...master, protectionReason: null }],
      };
    },
  });
  const result = await new AssetGarbageCollector(supported, store).previewSection7Retention({ workspaceId, cutoffAt });
  assert.deepEqual(result.candidates, [{
    objectId: master.objectId, objectContentHash: master.objectContentHash,
    disposition: "DEADLINE_REACHED", earliestReviewAt: cutoffAt, reasonCode: "GC_SECTION7_DEADLINE_REACHED",
  }]);
  assert.equal(repository.report, null);
  assert.equal(repository.prepared.length, 0);
  assert.equal(store.heads, 0);
  assert.equal(store.deletes, 0);
});
