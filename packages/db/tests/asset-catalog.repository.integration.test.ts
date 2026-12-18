import assert from "node:assert/strict";
import test from "node:test";
import { AssetCatalogIntegrityError } from "@mediapilot/application";

import {
  createAsset,
  createAssetFetchSourceProfileV1,
  createDirectAssetAcquisitionReceiptV1,
  createDirectImageAssetIdV1,
  createDirectImageInspectionReportV1,
  createDirectUserUploadHumanDecisionIdV1,
  createDirectUserUploadProvenanceV1,
  createDirectUserUploadRightsPolicyV1,
  directImageOriginalObjectKeyV1,
  evaluateAssetIngestionV1,
  evaluateAssetRightsV1,
  evaluateDirectImageAssetIngestionV1,
  normalizeRightsUseContextV1,
  prepareAssetFetchRequestV1,
  publishRightsPolicyV1,
  recordHumanRightsDecisionV1,
  rightsHumanReviewCategories,
  secureAssetIngestionPolicyV1,
  validateRightsSourceProfileV1,
  type Asset,
  type AssetContentInspectionV1,
  type AssetFetchedCandidateV1,
  type RightsEvidenceV1,
} from "@mediapilot/domain";

import {
  PostgresAssetCatalogRepository,
  createDatabasePool,
} from "../src/index.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
if (
  !databaseUrl ||
  process.env.MEDIAPILOT_DB_TESTS !== "1" ||
  process.env.MEDIAPILOT_DB_SEED !== "1" ||
  !new URL(databaseUrl).pathname.slice(1).endsWith("_test")
) {
  throw new Error("Asset catalog integration tests require disposable test PostgreSQL.");
}

const pool = createDatabasePool({
  connectionString: databaseUrl,
  maxConnections: 4,
});
const repository = new PostgresAssetCatalogRepository(pool);
const workspaceId = PILOT_FIXTURES.workspace.id;
const assetVersionId = "s10bis-012-asset-version";
const sha256 = "7".repeat(64);
const evaluatedAt = "2026-08-23T12:00:00.000Z";
const destinationObjectKey = `workspaces/${workspaceId}/assets/${sha256}`;
const boundaryTags = Array.from(
  { length: 32 },
  (_, index) => `tag-${String(index).padStart(2, "0")}-${"t".repeat(121)}`,
);
const boundaryEntities = Array.from(
  { length: 32 },
  (_, index) => `entity-${String(index).padStart(2, "0")}-${"e".repeat(118)}`,
);

function asset(): Asset {
  return createAsset({
    id: "s10bis-012-asset",
    workspaceId,
    assetType: "IMAGE",
    title: "Known approved S10BIS-012 asset",
    metadata: {
      objectKey: destinationObjectKey,
      mimeType: "image/jpeg",
      sizeBytes: 1_024,
      sha256,
      dimensions: { width: 1_920, height: 1_080 },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Licensed asset library" },
      sourceUrl: { status: "KNOWN", value: "https://media.example.com/files/asset.jpg" },
      sourceIdentifier: { status: "KNOWN", value: "library-asset-012" },
      occurredAt: { status: "KNOWN", value: new Date("2026-08-22T10:00:00.000Z") },
      author: { status: "KNOWN", value: "Asset creator" },
    },
    createdAt: new Date("2026-08-22T11:00:00.000Z"),
  });
}

function rightsDecision(
  item: Asset,
  usePurpose: "SEARCH" | "RENDER_PLAN_FREEZE" = "SEARCH",
  options: Readonly<{
    suffix?: string;
    decision?: "ALLOW" | "REVIEW" | "BLOCK";
    evaluatedAt?: string;
    channelProfileId?: string | null;
    useContext?: Readonly<{
      platform: string;
      territory: string;
      transformations: readonly string[];
      attributionApplied: boolean;
    }>;
  }> = {},
) {
  const decision = options.decision ?? "ALLOW";
  const decisionAt = options.evaluatedAt ?? evaluatedAt;
  const suffix = options.suffix ?? usePurpose.toLowerCase();
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId: "s10bis-012-rights-profile",
    profileVersion: "1.0.0",
    workspaceId,
    scope: "WORKSPACE",
    channelProfileId: null,
    sourceCategory: "LICENSED_LIBRARY",
    status: "VALIDATED",
    defaultDecision: decision,
    requiredEvidenceKinds: ["LICENSE_MANIFEST"],
    requiredProvenanceFields: ["source"],
    restrictions: [],
    validatedBy: "rights-owner",
    validatedAt: "2026-08-20T08:00:00.000Z",
    validFrom: "2026-08-20T08:00:00.000Z",
    validUntil: null,
  });
  const policy = publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1",
    policyId: "s10bis-012-rights-policy",
    policyVersion: "1.0.0",
    workspaceId,
    status: "PUBLISHED",
    sourceProfiles: [profile],
    decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"],
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: "rights-owner",
    publishedAt: "2026-08-20T09:00:00.000Z",
  });
  return evaluateAssetRightsV1({
    decisionId: `s10bis-012-rights-decision-${suffix}`,
    assetVersionId,
    asset: item,
    sourceCategory: "LICENSED_LIBRARY",
    policy,
    workspaceSourceProfileId: profile.profileId,
    channelSourceProfileId: null,
    evidence: [{
      evidenceId: `s10bis-012-license-evidence-${suffix}`,
      assetVersionId,
      evidenceKind: "LICENSE_MANIFEST",
      contentHash: "8".repeat(64),
      evidenceObjectKey: `workspaces/${workspaceId}/rights/s10bis-012-license`,
      status: "VERIFIED",
      verifiedAt: "2026-08-20T08:00:00.000Z",
      validFrom: "2026-08-20T08:00:00.000Z",
      validUntil: null,
    }],
    humanDecision: null,
    parentDecisions: [],
    context: {
      workspaceId,
      channelProfileId: options.channelProfileId === undefined
        ? PILOT_FIXTURES.channelProfile.id
        : options.channelProfileId,
      usePurpose,
      useContext: options.useContext ?? {
        platform: "YOUTUBE",
        territory: "EU",
        transformations: [],
        attributionApplied: true,
      },
      evaluatedAt: decisionAt,
    },
  });
}

function ingestionDecision(item: Asset, rights: ReturnType<typeof rightsDecision>) {
  const sourceProfile = createAssetFetchSourceProfileV1({
    schemaVersion: "asset-fetch-source-profile.v1",
    profileId: "s10bis-012-fetch-source",
    profileVersion: "1.0.0",
    workspaceId,
    status: "VALIDATED",
    exactHosts: ["media.example.com"],
    allowQuery: false,
    validatedBy: "security-owner",
    validatedAt: "2026-08-20T08:00:00.000Z",
  });
  const request = prepareAssetFetchRequestV1({
    ingestionId: "s10bis-012-ingestion",
    assetVersionId,
    workspaceId,
    assetType: "IMAGE",
    sourceUrl: "https://media.example.com/files/asset.jpg",
    sourceProfile,
    expectedSha256: sha256,
  });
  const fetched: AssetFetchedCandidateV1 = {
    finalUrl: "https://media.example.com/files/asset.jpg",
    peerAddress: "93.184.216.34",
    redirects: [],
    declaredMimeType: "image/jpeg",
    declaredContentLength: item.metadata.sizeBytes,
    sizeBytes: item.metadata.sizeBytes,
    sha256,
    quarantineObjectKey: `workspaces/${workspaceId}/quarantine/s10bis-012-ingestion`,
    completedAt: evaluatedAt,
  };
  const inspection: AssetContentInspectionV1 = {
    detectedMimeType: "image/jpeg",
    extension: ".jpg",
    parserStatus: "VALID",
    malwareScanStatus: "CLEAN",
    activeContentDetected: false,
    archiveDetected: false,
    encryptedContentDetected: false,
    polyglotDetected: false,
    inspectorVersion: "isolated-inspector@1.0.0",
  };
  return evaluateAssetIngestionV1({
    policy: secureAssetIngestionPolicyV1,
    sourceProfile,
    request,
    fetched,
    inspection,
    provenanceComplete: true,
    rightsDecision: rights,
    rightsContext: {
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      useContext: rights.useContext,
      evaluatedAt,
    },
  });
}

function directCatalogInput() {
  const directIngestionId = "s10bis-019b2-ingestion";
  const directAssetVersionId = "s10bis-019b2-asset-version";
  const quarantineObject = {
    objectKey: `workspaces/${workspaceId}/quarantine/${directIngestionId}/image`,
    sha256: "6".repeat(64),
    sizeBytes: 2_048,
  };
  const receipt = createDirectAssetAcquisitionReceiptV1({
    schemaVersion: "direct-asset-acquisition-receipt.v1",
    ingestionId: directIngestionId,
    workspaceId,
    assetVersionId: directAssetVersionId,
    assetType: "IMAGE",
    acquisitionKind: "USER_UPLOAD",
    actor: { type: "USER", id: "s10bis-019b2-owner" },
    quarantineObject,
    createdAt: "2026-08-29T10:00:00.000Z",
    completedAt: "2026-08-29T10:01:00.000Z",
  });
  const report = createDirectImageInspectionReportV1({
    schemaVersion: "direct-image-inspection-report.v1",
    ingestionId: directIngestionId,
    workspaceId,
    assetVersionId: directAssetVersionId,
    quarantineObject,
    status: "PASSED",
    detectedMimeType: "image/png",
    parserStatus: "VALID",
    dimensions: { width: 1_920, height: 1_080 },
    flags: {
      activeContentDetected: false,
      archiveDetected: false,
      encryptedContentDetected: false,
      polyglotDetected: false,
      trailingDataDetected: false,
    },
    malware: { status: "CLEAN", engineVersion: "clamav-1", signaturesVersion: "sig-1" },
    reasons: [],
    inspectorVersion: "direct-image-inspector-v1",
    inspectedAt: "2026-08-29T10:02:00.000Z",
  });
  const directAssetId = createDirectImageAssetIdV1({
    workspaceId,
    ingestionId: directIngestionId,
    assetVersionId: directAssetVersionId,
    receiptContentHash: receipt.contentHash,
  });
  const originalObjectKey = directImageOriginalObjectKeyV1({
    workspaceId,
    assetId: directAssetId,
    assetVersionId: directAssetVersionId,
  });
  const directAsset = createAsset({
    id: directAssetId,
    workspaceId,
    assetType: "IMAGE",
    title: "S10BIS-019B2 direct image",
    metadata: {
      objectKey: originalObjectKey,
      mimeType: "image/png",
      sizeBytes: quarantineObject.sizeBytes,
      sha256: quarantineObject.sha256,
      dimensions: report.dimensions,
      durationMs: null,
    },
    provenance: createDirectUserUploadProvenanceV1({
      ingestionId: directIngestionId,
      receiptContentHash: receipt.contentHash,
      completedAt: receipt.completedAt,
      author: "Real creator",
    }),
    createdAt: new Date(receipt.completedAt),
  });
  const directContext = normalizeRightsUseContextV1({
    platform: "YOUTUBE",
    territory: "EU",
    transformations: ["SCALE", "CROP"],
    attributionApplied: true,
  });
  const evidenceId = "s10bis-019b2-rights-evidence";
  const rightsEvidence: RightsEvidenceV1 = {
    evidenceId,
    assetVersionId: directAssetVersionId,
    evidenceKind: "USER_UPLOAD_RIGHTS_DECLARATION_V1",
    contentHash: "9".repeat(64),
    evidenceObjectKey: `workspaces/${workspaceId}/assets/${directAssetId}/${directAssetVersionId}/rights-evidence/${evidenceId}.json`,
    status: "VERIFIED",
    verifiedAt: "2026-08-31T11:00:00.000Z",
    validFrom: "2026-08-31T11:00:00.000Z",
    validUntil: null,
  };
  const { policy, sourceProfile } = createDirectUserUploadRightsPolicyV1(workspaceId);
  const finalRights = (usePurpose: "SEARCH" | "RENDER_PLAN_FREEZE") => {
    const human = recordHumanRightsDecisionV1({
      schemaVersion: "human-rights-decision.v1",
      decisionId: createDirectUserUploadHumanDecisionIdV1(evidenceId, usePurpose),
      decisionVersion: "1.0.0",
      assetVersionId: directAssetVersionId,
      workspaceId,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      usePurpose,
      useContext: directContext,
      decision: "ALLOW",
      evidenceIds: [evidenceId],
      restrictions: [],
      decidedBy: "s10bis-019b2-owner",
      decidedAt: "2026-08-31T11:00:00.000Z",
      validFrom: "2026-08-31T11:00:00.000Z",
      validUntil: null,
    });
    return evaluateAssetRightsV1({
      decisionId: `s10bis-019b2-rights-${usePurpose.toLowerCase()}`,
      assetVersionId: directAssetVersionId,
      asset: directAsset,
      sourceCategory: "USER_UPLOAD",
      policy,
      workspaceSourceProfileId: sourceProfile.profileId,
      channelSourceProfileId: null,
      evidence: [rightsEvidence],
      humanDecision: human,
      parentDecisions: [],
      context: {
        workspaceId,
        channelProfileId: PILOT_FIXTURES.channelProfile.id,
        usePurpose,
        useContext: directContext,
        evaluatedAt: "2026-08-31T11:00:00.000Z",
      },
    });
  };
  const search = finalRights("SEARCH");
  const freeze = finalRights("RENDER_PLAN_FREEZE");
  const directIngestion = evaluateDirectImageAssetIngestionV1({
    receipt,
    acquisitionReceiptObject: {
      objectKey: `workspaces/${workspaceId}/quarantine/${directIngestionId}/acquisition-receipt.v1.json`,
      sha256: "a".repeat(64),
      sizeBytes: 1_024,
      contentHash: receipt.contentHash,
    },
    report,
    inspectionReportObject: {
      objectKey: `workspaces/${workspaceId}/quarantine/${directIngestionId}/inspection-report.v1.json`,
      sha256: "b".repeat(64),
      sizeBytes: 1_024,
      contentHash: report.contentHash,
    },
    asset: directAsset,
    assetVersionId: directAssetVersionId,
    destinationObjectKey: originalObjectKey,
    provenanceComplete: true,
    rightsDecision: search,
    rightsContext: {
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      useContext: directContext,
      evaluatedAt: "2026-08-31T11:00:00.000Z",
    },
  });
  return {
    assetVersionId: directAssetVersionId,
    asset: directAsset,
    tags: ["city", "direct"],
    entities: ["entity-ville"],
    provenanceComplete: true,
    ingestionDecision: directIngestion,
    rightsDecisions: [search, freeze],
    derivative: null,
  } as const;
}

test.before(async () => {
  await pool.query(
    "TRUNCATE asset_catalog_rights_decisions, asset_catalog_versions CASCADE",
  );
  await seedPilotProfile({ connectionString: databaseUrl });
});

test.after(async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "ALTER TABLE asset_catalog_rights_decisions DISABLE TRIGGER asset_catalog_rights_decisions_immutable",
    );
    await client.query(
      "ALTER TABLE asset_catalog_versions DISABLE TRIGGER asset_catalog_versions_immutable",
    );
    await client.query(
      "DELETE FROM asset_catalog_rights_decisions WHERE asset_version_id LIKE 's10bis-012-%' OR asset_version_id LIKE 's10bis-019b2-%'",
    );
    await client.query(
      "DELETE FROM asset_catalog_versions WHERE asset_version_id LIKE 's10bis-012-%' OR asset_version_id LIKE 's10bis-019b2-%'",
    );
    await client.query(
      "ALTER TABLE asset_catalog_rights_decisions ENABLE TRIGGER asset_catalog_rights_decisions_immutable",
    );
    await client.query(
      "ALTER TABLE asset_catalog_versions ENABLE TRIGGER asset_catalog_versions_immutable",
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
});

test("persists and rehydrates exact immutable ingested AssetVersion and ALLOW evidence", async () => {
  const item = asset();
  const rights = rightsDecision(item);
  const freezeRights = rightsDecision(item, "RENDER_PLAN_FREEZE");
  const ingestion = ingestionDecision(item, rights);
  assert.equal(ingestion.status, "APPROVED");
  assert.equal(ingestion.destinationObjectKey, item.metadata.objectKey);

  const input = {
    assetVersionId,
    asset: item,
    tags: boundaryTags,
    entities: boundaryEntities,
    provenanceComplete: true,
    ingestionDecision: ingestion,
    rightsDecisions: [rights, freezeRights],
    derivative: null,
  } as const;
  await repository.recordKnownVersion(input);
  await repository.recordKnownVersion(input);

  const versions = await repository.listKnownVersions({
    workspaceId,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    rightsUseContext: rights.useContext,
    maximumVersions: 2,
    maximumRightsDecisionsPerScope: 2,
  });
  assert.equal(versions.length, 1);
  assert.equal(versions[0]?.assetVersionId, assetVersionId);
  assert.equal(versions[0]?.asset.metadata.sha256, sha256);
  assert.equal(versions[0]?.ingestionDecision?.decisionHash, ingestion.decisionHash);
  assert.equal(versions[0]?.rightsDecisions.length, 2);
  assert.deepEqual(
    versions[0]?.rightsDecisions.map((decision) => decision.usePurpose).sort(),
    ["RENDER_PLAN_FREEZE", "SEARCH"],
  );
  assert.ok(
    versions[0]?.rightsDecisions.some(
      (decision) => decision.decisionHash === rights.decisionHash,
    ),
  );
  assert.equal(versions[0]?.tags.length, 32);
  assert.equal(versions[0]?.tags.every((label) => label.length === 128), true);
  assert.equal(versions[0]?.entities.length, 32);
  assert.equal(versions[0]?.entities.every((label) => label.length === 128), true);

  const measured = await pool.query<{
    asset_bytes: number;
    ingestion_bytes: number;
    tags_bytes: number;
    entities_bytes: number;
    decision_bytes: number;
    context_bytes: number;
  }>(
    `
      SELECT
        octet_length(version.asset_snapshot::text) AS asset_bytes,
        octet_length(version.ingestion_decision_snapshot::text) AS ingestion_bytes,
        octet_length(version.tags::text) AS tags_bytes,
        octet_length(version.entities::text) AS entities_bytes,
        octet_length(rights.decision_snapshot::text) AS decision_bytes,
        octet_length(rights.use_context_snapshot::text) AS context_bytes
      FROM asset_catalog_versions AS version
      JOIN asset_catalog_rights_decisions AS rights
        ON rights.asset_version_id = version.asset_version_id
      WHERE version.asset_version_id = $1
      ORDER BY rights.decision_id
      LIMIT 1
    `,
    [assetVersionId],
  );
  assert.ok(measured.rows[0]);
  assert.ok(measured.rows[0]!.asset_bytes <= 131_072);
  assert.ok(measured.rows[0]!.ingestion_bytes <= 131_072);
  assert.ok(measured.rows[0]!.tags_bytes <= 32_768);
  assert.ok(measured.rows[0]!.entities_bytes <= 32_768);
  assert.ok(measured.rows[0]!.decision_bytes <= 2_097_152);
  assert.ok(measured.rows[0]!.context_bytes <= 131_072);

  await assert.rejects(
    repository.recordKnownVersion({
      ...input,
      tags: ["divergent"],
    }),
    /divergent catalog evidence/,
  );
  await assert.rejects(
    pool.query(
      `UPDATE asset_catalog_rights_decisions
       SET decision_hash = $2
       WHERE decision_id = $1`,
      [rights.decisionId, "0".repeat(64)],
    ),
    /Asset catalog authority evidence is immutable/,
  );
});

test("persists one direct ingestion authority and two exact human Rights decisions under replay and concurrency", async () => {
  const input = directCatalogInput();
  assert.equal(input.ingestionDecision.schemaVersion, "direct-image-asset-ingestion-decision.v1");
  assert.equal(input.ingestionDecision.status, "APPROVED");
  assert.equal(input.ingestionDecision.usable, true);
  assert.ok(input.rightsDecisions.every((decision) => decision.decision === "ALLOW"));
  assert.ok(input.rightsDecisions.every((decision) => decision.decidedByType === "HUMAN"));

  // A pre-existing partial history is completed only by replaying the exact
  // independently persisted human authorities, never by inventing an ALLOW.
  await repository.recordKnownVersion({ ...input, rightsDecisions: [input.rightsDecisions[0]!] });
  const partial = await repository.listKnownVersions({
    workspaceId,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    rightsUseContext: input.rightsDecisions[0]!.useContext,
    maximumVersions: 20,
    maximumRightsDecisionsPerScope: 2,
  });
  assert.equal(partial.find((candidate) => candidate.assetVersionId === input.assetVersionId)?.rightsDecisions.length, 1);

  await Promise.all([
    repository.recordKnownVersion(input),
    repository.recordKnownVersion(input),
    repository.recordKnownVersion(input),
  ]);

  const versions = await repository.listKnownVersions({
    workspaceId,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    rightsUseContext: {
      platform: "YOUTUBE",
      territory: "EU",
      transformations: ["CROP", "SCALE"],
      attributionApplied: true,
    },
    maximumVersions: 20,
    maximumRightsDecisionsPerScope: 2,
  });
  const version = versions.find((candidate) => candidate.assetVersionId === input.assetVersionId);
  assert.ok(version);
  assert.equal(version.ingestionDecision?.schemaVersion, "direct-image-asset-ingestion-decision.v1");
  assert.equal(version.ingestionDecision?.decisionHash, input.ingestionDecision.decisionHash);
  assert.equal(version.rightsDecisions.length, 2);
  assert.deepEqual(
    version.rightsDecisions.map((decision) => decision.usePurpose).sort(),
    ["RENDER_PLAN_FREEZE", "SEARCH"],
  );
  assert.ok(version.rightsDecisions.every(
    (decision) => JSON.stringify(decision.useContext.transformations) === '["CROP","SCALE"]',
  ));

  await assert.rejects(
    repository.recordKnownVersion({ ...input, tags: ["divergent"] }),
    (error: unknown) => {
      assert.ok(error instanceof AssetCatalogIntegrityError);
      assert.equal(error.code, "ASSET_CATALOG_INTEGRITY_CONFLICT");
      assert.match(error.message, /divergent catalog evidence/u);
      return true;
    },
  );
  // The conflict rolled back, while the identical immutable winner still replays.
  await repository.recordKnownVersion(input);
});

test("PostgreSQL rejects every catalog JSONB payload above its hard byte bound", async () => {
  const item = asset();
  const rights = rightsDecision(item);
  const ingestion = ingestionDecision(item, rights);

  function rejectedByConstraint(expected: string) {
    return (error: unknown): boolean => {
      assert.equal(
        (error as Readonly<{ constraint?: unknown }>).constraint,
        expected,
      );
      return true;
    };
  }

  async function rejectVersionPayload(
    suffix: string,
    overrides: Readonly<{
      assetSnapshot?: unknown;
      tags?: unknown;
      entities?: unknown;
      ingestionDecision?: unknown;
      derivative?: unknown;
    }>,
    constraint: string,
  ): Promise<void> {
    const versionId = `s10bis-012-overbound-${suffix}`;
    const assetId = `s10bis-012-overbound-asset-${suffix}`;
    const snapshot = {
      ...JSON.parse(JSON.stringify(item)) as Record<string, unknown>,
      id: assetId,
      ...(overrides.assetSnapshot as Record<string, unknown> | undefined),
    };
    const ingestionSnapshot = overrides.ingestionDecision === undefined
      ? null
      : {
          ...(overrides.ingestionDecision as Record<string, unknown>),
          assetVersionId: versionId,
        };
    await assert.rejects(
      pool.query(
        `
          INSERT INTO asset_catalog_versions (
            asset_version_id, asset_id, workspace_id, asset_snapshot,
            tags, entities, provenance_complete,
            ingestion_decision_snapshot, derivative_snapshot
          ) VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8)
        `,
        [
          versionId,
          assetId,
          workspaceId,
          snapshot,
          JSON.stringify(overrides.tags ?? []),
          JSON.stringify(overrides.entities ?? []),
          ingestionSnapshot,
          overrides.derivative ?? null,
        ],
      ),
      rejectedByConstraint(constraint),
    );
  }

  await rejectVersionPayload(
    "asset",
    { assetSnapshot: { padding: "x".repeat(131_072) } },
    "asset_catalog_versions_snapshot_object",
  );
  await rejectVersionPayload(
    "tags",
    { tags: ["x".repeat(32_768)] },
    "asset_catalog_versions_labels_arrays",
  );
  await rejectVersionPayload(
    "entities",
    { entities: ["x".repeat(32_768)] },
    "asset_catalog_versions_labels_arrays",
  );
  await rejectVersionPayload(
    "ingestion",
    {
      ingestionDecision: {
        ...ingestion,
        padding: "x".repeat(131_072),
      },
    },
    "asset_catalog_versions_ingestion_object",
  );
  await rejectVersionPayload(
    "derivative",
    { derivative: { padding: "x".repeat(262_144) } },
    "asset_catalog_versions_derivative_object",
  );

  const versionId = "s10bis-012-overbound-rights-version";
  const assetId = "s10bis-012-overbound-rights-asset";
  await pool.query(
    `
      INSERT INTO asset_catalog_versions (
        asset_version_id, asset_id, workspace_id, asset_snapshot,
        tags, entities, provenance_complete
      ) VALUES ($1, $2, $3, $4, '[]'::jsonb, '[]'::jsonb, true)
    `,
    [
      versionId,
      assetId,
      workspaceId,
      {
        ...JSON.parse(JSON.stringify(item)) as Record<string, unknown>,
        id: assetId,
      },
    ],
  );

  async function rejectRightsPayload(
    suffix: string,
    useContext: Record<string, unknown>,
    paddingLength: number,
    constraint: string,
  ): Promise<void> {
    const decisionId = `s10bis-012-overbound-rights-${suffix}`;
    const decisionHash = (suffix === "context" ? "c" : "d").repeat(64);
    const decisionSnapshot = {
      ...rights,
      decisionId,
      decisionHash,
      assetVersionId: versionId,
      useContext,
      ...(paddingLength === 0 ? {} : { padding: "x".repeat(paddingLength) }),
    };
    await assert.rejects(
      pool.query(
        `
          INSERT INTO asset_catalog_rights_decisions (
            decision_id, asset_version_id, workspace_id,
            channel_profile_id, use_purpose, use_context_snapshot,
            decision_hash, decision_snapshot, evaluated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        `,
        [
          decisionId,
          versionId,
          workspaceId,
          rights.channelProfileId,
          rights.usePurpose,
          useContext,
          decisionHash,
          decisionSnapshot,
          rights.evaluatedAt,
        ],
      ),
      rejectedByConstraint(constraint),
    );
  }

  await rejectRightsPayload(
    "decision",
    { ...rights.useContext },
    2_097_152,
    "asset_catalog_rights_decisions_snapshot_valid",
  );
  const overboundContext = {
    ...rights.useContext,
    padding: "x".repeat(131_072),
  };
  await rejectRightsPayload(
    "context",
    overboundContext,
    0,
    "asset_catalog_rights_decisions_snapshot_valid",
  );
});

test("loads at most two decisions per exact SEARCH/freeze scope and filters unrelated history in SQL", async () => {
  const item = asset();
  const search = rightsDecision(item);
  const freeze = rightsDecision(item, "RENDER_PLAN_FREEZE");
  const exactHistory = [
    rightsDecision(item, "SEARCH", {
      suffix: "search-old",
      evaluatedAt: "2026-08-21T12:00:00.000Z",
    }),
    rightsDecision(item, "SEARCH", {
      suffix: "search-middle",
      evaluatedAt: "2026-08-22T12:00:00.000Z",
      decision: "REVIEW",
    }),
    rightsDecision(item, "RENDER_PLAN_FREEZE", {
      suffix: "freeze-old",
      evaluatedAt: "2026-08-21T12:00:00.000Z",
    }),
    rightsDecision(item, "RENDER_PLAN_FREEZE", {
      suffix: "freeze-middle",
      evaluatedAt: "2026-08-22T12:00:00.000Z",
      decision: "REVIEW",
    }),
  ];
  const unrelated = [
    rightsDecision(item, "SEARCH", {
      suffix: "wrong-channel",
      evaluatedAt: "2026-08-23T13:00:00.000Z",
      channelProfileId: null,
    }),
    rightsDecision(item, "RENDER_PLAN_FREEZE", {
      suffix: "wrong-context",
      evaluatedAt: "2026-08-23T13:00:00.000Z",
      useContext: {
        platform: "YOUTUBE",
        territory: "EU",
        transformations: ["CROP"],
        attributionApplied: true,
      },
    }),
  ];
  await repository.recordKnownVersion({
    assetVersionId,
    asset: item,
    tags: boundaryTags,
    entities: boundaryEntities,
    provenanceComplete: true,
    ingestionDecision: ingestionDecision(item, search),
    rightsDecisions: [search, freeze, ...exactHistory, ...unrelated],
    derivative: null,
  });

  const versions = await repository.listKnownVersions({
    workspaceId,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    rightsUseContext: search.useContext,
    maximumVersions: 2,
    maximumRightsDecisionsPerScope: 2,
  });
  const loaded = versions[0]?.rightsDecisions ?? [];
  assert.equal(loaded.length, 4);
  assert.equal(
    loaded.filter((decision) => decision.usePurpose === "SEARCH").length,
    2,
  );
  assert.equal(
    loaded.filter(
      (decision) => decision.usePurpose === "RENDER_PLAN_FREEZE",
    ).length,
    2,
  );
  assert.ok(
    loaded.every(
      (decision) =>
        decision.channelProfileId === PILOT_FIXTURES.channelProfile.id &&
        decision.useContext.transformations.length === 0,
    ),
  );
  assert.ok(
    loaded.every(
      (decision) =>
        !decision.decisionId.includes("old") &&
        !decision.decisionId.includes("wrong"),
    ),
  );

  await assert.rejects(
    repository.listKnownVersions({
      workspaceId,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      rightsUseContext: search.useContext,
      maximumVersions: 102,
      maximumRightsDecisionsPerScope: 2,
    }),
    /query is invalid/,
  );
});
