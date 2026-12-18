import assert from "node:assert/strict";
import test from "node:test";

import {
  canonicalDirectImageEvidenceV1,
  createDirectAssetAcquisitionReceiptV1,
  createDirectImageInspectionReportV1,
  rehydrateDirectAssetAcquisitionReceiptV1,
} from "../src/index.js";

test("canonical evidence uses deterministic lexical key ordering", () => {
  assert.equal(canonicalDirectImageEvidenceV1({ "é": 1, z: 2, A: 3 }), '{"A":3,"z":2,"é":1}');
});

const workspaceId = "11111111-1111-4111-8111-111111111111";
function receipt() {
  return createDirectAssetAcquisitionReceiptV1({
    schemaVersion: "direct-asset-acquisition-receipt.v1", ingestionId: "22222222-2222-4222-8222-222222222222",
    workspaceId, assetVersionId: "direct-image-v1-authority", assetType: "IMAGE", acquisitionKind: "USER_UPLOAD",
    actor: { type: "USER", id: "actor-1" }, quarantineObject: {
      objectKey: `workspaces/${workspaceId}/quarantine/22222222-2222-4222-8222-222222222222/image`,
      sha256: "a".repeat(64), sizeBytes: 128,
    }, createdAt: "2026-08-29T10:00:00.000Z", completedAt: "2026-08-29T10:00:00.000Z",
  });
}
test("creates and rehydrates hashed direct acquisition evidence", () => {
  const value = receipt(); assert.deepEqual(rehydrateDirectAssetAcquisitionReceiptV1(value), value);
  assert.throws(() => rehydrateDirectAssetAcquisitionReceiptV1({ ...value, contentHash: "b".repeat(64) }));
});
test("rejects cross-Workspace and traversal quarantine keys", () => {
  const base = receipt();
  for (const objectKey of ["workspaces/other/quarantine/x/image", `workspaces/${workspaceId}/quarantine/../image`]) {
    assert.throws(() => createDirectAssetAcquisitionReceiptV1({ ...base, quarantineObject: { ...base.quarantineObject, objectKey } }));
  }
});
test("only a bounded decoded CLEAN image can pass", () => {
  const base = receipt();
  const report = createDirectImageInspectionReportV1({ schemaVersion: "direct-image-inspection-report.v1",
    ingestionId: base.ingestionId, workspaceId, assetVersionId: base.assetVersionId, quarantineObject: base.quarantineObject,
    status: "PASSED", detectedMimeType: "image/png", parserStatus: "VALID", dimensions: { width: 100, height: 50 },
    flags: { activeContentDetected: false, archiveDetected: false, encryptedContentDetected: false, polyglotDetected: false, trailingDataDetected: false },
    malware: { status: "CLEAN", engineVersion: "1.4.6", signaturesVersion: "28100" }, reasons: [],
    inspectorVersion: "inspector-v1", inspectedAt: "2026-08-29T10:01:00.000Z" });
  assert.equal(report.status, "PASSED");
  assert.throws(() => createDirectImageInspectionReportV1({ ...report, malware: { ...report.malware, status: "UNAVAILABLE" } }));
  assert.throws(() => createDirectImageInspectionReportV1({ ...report, dimensions: { width: 20_000, height: 20_000 } }));
});
