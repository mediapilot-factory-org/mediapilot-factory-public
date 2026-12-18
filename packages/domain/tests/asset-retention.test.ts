import assert from "node:assert/strict";
import test from "node:test";

import {
  assetRetentionPolicyV1,
  createAssetGcDryRunV1,
  createAssetGcObjectV1,
  DomainError,
  evaluateAssetGcCandidateV1,
  publishAssetRetentionPolicyV1,
  type AssetGcObjectKind,
  type AssetGcObjectSnapshotV1,
} from "../src/index.js";

const workspaceId = "90000000-0000-4000-8000-000000000001";
const day = 86_400_000;

function object(kind: AssetGcObjectKind, overrides: Partial<Parameters<typeof createAssetGcObjectV1>[0]> = {}) {
  const terminalAt = "2026-01-01T00:00:00.000Z";
  return createAssetGcObjectV1({
    schemaVersion: "asset-gc-object.v1",
    objectId: `object-${kind.toLowerCase()}`,
    workspaceId,
    kind,
    status: "TERMINAL",
    assetId: kind === "ORIGINAL" || kind === "DERIVATIVE" ? "asset-1" : null,
    assetVersionId: kind === "ORIGINAL" || kind === "DERIVATIVE" ? "asset-version-1" : null,
    derivativeId: kind === "DERIVATIVE" ? "derivative-1" : null,
    parentObjectId: kind === "DERIVATIVE" ? "object-original" : null,
    canonicalObjectId: kind === "DEDUPLICATE_COPY" ? "object-canonical" : null,
    objectKey: `workspaces/${workspaceId}/assets/${kind.toLowerCase()}`,
    sha256: "a".repeat(64),
    sizeBytes: 1_024,
    reproducible: kind === "DERIVATIVE",
    registeredAt: "2025-12-31T00:00:00.000Z",
    terminalAt,
    deletedAt: null,
    ...overrides,
  });
}

function snapshot(kind: AssetGcObjectKind, overrides: Partial<AssetGcObjectSnapshotV1["protection"]> = {}, objectOverrides: Partial<Parameters<typeof createAssetGcObjectV1>[0]> = {}): AssetGcObjectSnapshotV1 {
  return {
    object: object(kind, objectOverrides),
    protection: {
      databaseComplete: true,
      usageLedgerReferences: 0,
      publicationReferences: 0,
      activeReferences: 0,
      retainedChildReferences: 0,
      rightsEvidenceReferences: 0,
      activeHolds: 0,
      uncertainEffect: false,
      ...overrides,
    },
  };
}

test("publishes only the approved immutable retention matrix and safe bounds", () => {
  assert.equal(assetRetentionPolicyV1.rules.INGESTION_STAGING.retentionMs, day);
  assert.equal(assetRetentionPolicyV1.rules.QUARANTINE.graceMs, 14 * day);
  assert.equal(assetRetentionPolicyV1.rules.DERIVATIVE.retentionMs, 90 * day);
  assert.equal(assetRetentionPolicyV1.rules.ORIGINAL.disposition, "REVIEW_ONLY");
  assert.equal(assetRetentionPolicyV1.maxCandidatesPerBatch, 100);
  assert.equal(assetRetentionPolicyV1.maxBytesPerBatch, 5_368_709_120);
  assert.equal(assetRetentionPolicyV1.applyEnabledByDefault, false);
  assert.equal(assetRetentionPolicyV1.hardDeleteBusinessRows, false);
  assert.ok(Object.isFrozen(assetRetentionPolicyV1));

  const { contentHash: _hash, ...payload } = assetRetentionPolicyV1;
  assert.throws(
    () => publishAssetRetentionPolicyV1({
      ...payload,
      rules: { ...payload.rules, QUARANTINE: { ...payload.rules.QUARANTINE, retentionMs: 29 * day } },
    }),
    (error: unknown) => error instanceof DomainError && error.code === "ASSET_RETENTION_INVALID",
  );
});

test("protects every Usage Ledger or publication reference indefinitely", () => {
  const ledger = evaluateAssetGcCandidateV1(snapshot("DERIVATIVE", { usageLedgerReferences: 1 }), "2027-01-01T00:00:00.000Z");
  const publication = evaluateAssetGcCandidateV1(snapshot("DERIVATIVE", { publicationReferences: 1 }), "2027-01-01T00:00:00.000Z");
  assert.equal(ledger.decision, "PROTECTED");
  assert.equal(ledger.reasons[0]?.code, "GC_USAGE_LEDGER_PROTECTED");
  assert.equal(publication.decision, "PROTECTED");
  assert.equal(publication.reasons[0]?.code, "GC_PUBLICATION_PROTECTED");
});

test("deletes an unused reproducible derivative only after retention and grace", () => {
  const before = evaluateAssetGcCandidateV1(snapshot("DERIVATIVE"), "2026-04-30T23:59:59.999Z");
  const atBoundary = evaluateAssetGcCandidateV1(snapshot("DERIVATIVE"), "2026-05-01T00:00:00.000Z");
  assert.equal(before.decision, "PROTECTED");
  assert.equal(before.reasons[0]?.code, "GC_RETENTION_NOT_REACHED");
  assert.equal(atBoundary.decision, "ELIGIBLE");
  assert.equal(atBoundary.reasons[0]?.code, "GC_ELIGIBLE_AFTER_RETENTION");
});

test("never automatically deletes originals and retains evidence", () => {
  const original = evaluateAssetGcCandidateV1(snapshot("ORIGINAL"), "2027-01-02T00:00:00.000Z");
  const evidence = evaluateAssetGcCandidateV1(snapshot("RIGHTS_EVIDENCE"), "2099-01-01T00:00:00.000Z");
  assert.equal(original.decision, "REVIEW");
  assert.equal(original.reasons[0]?.code, "GC_ORIGINAL_REVIEW_ONLY");
  assert.equal(evidence.decision, "PROTECTED");
  assert.equal(evidence.reasons[0]?.code, "GC_RIGHTS_EVIDENCE_PROTECTED");
});

test("fails closed for holds, incomplete data, retained children and uncertain effects", () => {
  const cases = [
    [snapshot("QUARANTINE", { activeHolds: 1 }), "GC_HOLD_PROTECTED"],
    [snapshot("QUARANTINE", { databaseComplete: false }), "GC_DATA_INCOMPLETE"],
    [snapshot("ORIGINAL", { retainedChildReferences: 1 }), "GC_PARENT_REQUIRED_BY_DERIVATIVE"],
    [snapshot("QUARANTINE", { uncertainEffect: true }), "GC_UNCERTAIN_EFFECT_PROTECTED"],
  ] as const;
  for (const [candidate, code] of cases) {
    const result = evaluateAssetGcCandidateV1(candidate, "2099-01-01T00:00:00.000Z");
    assert.equal(result.decision, "PROTECTED");
    assert.equal(result.reasons[0]?.code, code);
  }
});

test("produces a deterministic mutation-free dry-run with stable ordering", () => {
  const snapshots = [
    snapshot("QUARANTINE", {}, { objectId: "q-2", objectKey: `workspaces/${workspaceId}/quarantine/q-2` }),
    snapshot("DERIVATIVE", {}, { objectId: "d-1", objectKey: `workspaces/${workspaceId}/derivatives/d-1` }),
    snapshot("QUARANTINE", { activeHolds: 1 }, { objectId: "q-1", objectKey: `workspaces/${workspaceId}/quarantine/q-1` }),
  ];
  const first = createAssetGcDryRunV1({ workspaceId, cutoffAt: "2027-01-01T00:00:00.000Z", snapshots });
  const second = createAssetGcDryRunV1({ workspaceId, cutoffAt: "2027-01-01T00:00:00.000Z", snapshots });
  assert.equal(first.reportHash, second.reportHash);
  assert.equal(first.runId, second.runId);
  assert.deepEqual(first.candidates.map((item) => item.objectId), ["q-2", "d-1", "q-1"]);
  assert.deepEqual(first.counts, { ELIGIBLE: 2, PROTECTED: 1, REVIEW: 0 });
  assert.equal(first.eligibleBytes, 2_048);
  assert.ok(Object.isFrozen(first));
  assert.equal(snapshots[0]?.object.status, "TERMINAL");
});

test("enforces the five-GiB limit without authorizing overflow", () => {
  const large = 3 * 1_073_741_824;
  const first = snapshot("QUARANTINE", {}, { objectId: "large-a", objectKey: `workspaces/${workspaceId}/quarantine/a`, sizeBytes: large });
  const second = snapshot("QUARANTINE", {}, { objectId: "large-b", objectKey: `workspaces/${workspaceId}/quarantine/b`, sizeBytes: large });
  const report = createAssetGcDryRunV1({ workspaceId, cutoffAt: "2027-01-01T00:00:00.000Z", snapshots: [first, second] });
  assert.equal(report.counts.ELIGIBLE, 1);
  assert.equal(report.counts.REVIEW, 1);
  assert.equal(report.candidates[1]?.reasons[0]?.code, "GC_BATCH_BYTES_LIMIT");
  assert.equal(report.eligibleBytes, large);
});

test("rejects cross-Workspace keys and divergent immutable hashes", () => {
  assert.throws(
    () => object("QUARANTINE", { objectKey: "workspaces/other/assets/file" }),
    (error: unknown) => error instanceof DomainError && error.code === "ASSET_RETENTION_INVALID",
  );
  const forged = snapshot("QUARANTINE");
  assert.throws(
    () => evaluateAssetGcCandidateV1({ ...forged, object: { ...forged.object, contentHash: "f".repeat(64) } }, "2027-01-01T00:00:00.000Z"),
    (error: unknown) => error instanceof DomainError && error.code === "ASSET_RETENTION_INVALID",
  );
});
