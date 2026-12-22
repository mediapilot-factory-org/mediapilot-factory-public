import { runMigrations } from "../src/migrations/migration-runner.js";
import { authorizeProductionStartFixture, clearProductionStartFixtures } from "./helpers/production-start-fixture.js";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";

import {
  BootstrapPreS11Production,
  PRE_S11_STEP_QUEUE_NAME,
  PRE_S11_WORKFLOW_DEFINITION_ID,
  ProductionAdmission,
  RecoverProductionBootstraps,
  computeWorkflowContentHash,
  type StoryApprovedKickoffEventV1,
} from "@mediapilot/application";

import {
  createAsset,
  createDirectAssetAcquisitionReceiptV1,
  createDirectImageAssetIdV1,
  createDirectImageInspectionReportV1,
  createDirectUserUploadProvenanceV1,
  createDirectUserUploadRightsPolicyV1,
  createThumbnailPresentationProfileV1,
  directImageOriginalObjectKeyV1,
  DomainError,
  evaluateAssetRightsV1,
  evaluateDirectImageAssetIngestionV1,
  recordHumanRightsDecisionV1,
  youtubeLongformPreS11WorkflowV2,
  type RightsEvidenceV1,
  type RightsUsePurpose,
} from "@mediapilot/domain";

import {
  PostgresAssetCatalogRepository,
  PostgresProductionBootstrapRepository,
  PostgresProductionAdmissionAuthorityReader,
  PostgresEditorialRuntimeAuthorityReader,
  PostgresStoryApprovedKickoffRepository,
  PostgresStoryRepository,
  PostgresThumbnailPresentationProfileRepository,
  createDatabasePool,
  publishYoutubeLongformPreS11WorkflowV2,
} from "../src/index.js";
import {
  publishScriptPromptV6,
} from "../src/prompt/publish-script-prompt-v6.js";
import {
  PILOT_FIXTURES,
} from "../src/seed/pilot-fixtures.js";
import {
  seedPilotProfile,
} from "../src/seed/seed-pilot-profile.js";
import {
  clearAuthorityFixtures,
  seedCurrentAuthorityPair,
} from "./helpers/story-authority-fixture.js";

const allowAdmission = Object.freeze({ async assert() {} });
const admissionAssetVersionId = "s10bis-019-b04-asset-version";

const databaseUrl = process.env.DATABASE_URL;
const destructiveTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const requiredDatabaseUrl: string = databaseUrl;
const databaseName =
  new URL(requiredDatabaseUrl).pathname.slice(1);

if (
  !destructiveTestsEnabled ||
  !databaseName.endsWith("_test")
) {
  throw new Error(
    "Production bootstrap integration tests require " +
      "MEDIAPILOT_DB_TESTS=1 and a database name ending with _test",
  );
}

const pool = createDatabasePool({
  connectionString: requiredDatabaseUrl,
  maxConnections: 8,
});

const strategyVersionId =
  "85000000-0000-4000-8000-000000000001";
const templateVersionId =
  "85000000-0000-4000-8000-000000000002";

interface DurableEventRow {
  id: string;
  workspace_id: string;
  aggregate_id: string;
  correlation_id: string;
  causation_id: string | null;
  created_at: Date;
  payload: {
    storyId: string;
    status: "APPROVED";
    version: number;
    approvedBy: string;
  };
}

async function readEvent(): Promise<StoryApprovedKickoffEventV1> {
  const result = await pool.query<DurableEventRow>(`
    SELECT
      id,
      workspace_id,
      aggregate_id,
      correlation_id,
      causation_id,
      created_at,
      payload
    FROM outbox_events
    WHERE event_type = 'StoryApproved.v1'
    ORDER BY created_at DESC
    LIMIT 1
  `);
  const row = result.rows[0];

  if (!row) {
    throw new Error("StoryApproved.v1 fixture was not created");
  }

  return {
    schemaVersion: 1,
    eventId: row.id,
    eventType: "StoryApproved.v1",
    workspaceId: row.workspace_id,
    aggregateType: "STORY",
    aggregateId: row.aggregate_id,
    correlationId: row.correlation_id,
    causationId: row.causation_id,
    createdAt: row.created_at.toISOString(),
    payload: row.payload,
  };
}

async function resetFixture(authorizeStart=true, editorialLanguage?:string): Promise<string> {
  await clearProductionStartFixtures(pool);
  await pool.query(`
    TRUNCATE TABLE
      job_attempts,
      step_runs,
      workflow_runs,
      production_runs,
      story_approved_kickoff_receipts,
      outbox_events,
      audit_logs,
      stories
    CASCADE
  `);
  await clearAuthorityFixtures(pool);
  await pool.query(`
    TRUNCATE TABLE
      workflow_definitions,
      workspaces
    CASCADE
  `);
  await seedPilotProfile({
    connectionString: requiredDatabaseUrl,
  });
  await seedCurrentAuthorityPair(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    actorId: PILOT_FIXTURES.owner.id,
    strategyVersionId,
    templateVersionId,
    versionNumber: 1,
    ...(editorialLanguage===undefined?{}:{editorialLanguage}),
  });
  await new PostgresStoryRepository(pool).approve({
    workspaceId: PILOT_FIXTURES.workspace.id,
    storyId: PILOT_FIXTURES.story.id,
    approvedBy: PILOT_FIXTURES.owner.id,
    expectedVersion: PILOT_FIXTURES.story.version,
    correlationId:
      "85000000-0000-4000-8000-000000000003",
  });

  const receipt =
    await new PostgresStoryApprovedKickoffRepository(
      pool,
    ).receive(await readEvent());
  await publishYoutubeLongformPreS11WorkflowV2(pool);

  if(authorizeStart)await authorizeProductionStartFixture(pool,receipt.id);
  return receipt.id;
}

test.after(async () => {
  await clearProductionStartFixtures(pool);
  await pool.query(`
    TRUNCATE TABLE
      job_attempts,
      step_runs,
      workflow_runs,
      production_runs,
      story_approved_kickoff_receipts,
      outbox_events,
      audit_logs,
      stories
    CASCADE
  `);
  await clearAuthorityFixtures(pool);
  await pool.query(`
    TRUNCATE TABLE workflow_definitions, workspaces CASCADE
  `);
  await pool.end();
});

test.afterEach(async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(
      "DELETE FROM asset_catalog_rights_decisions WHERE asset_version_id = $1",
      [admissionAssetVersionId],
    );
    await client.query(
      "DELETE FROM asset_catalog_versions WHERE asset_version_id = $1",
      [admissionAssetVersionId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

test("production admission reads the exact current receipt and published PRE-S11 authority without writes", async () => {
  const receiptId = await resetFixture(false);
  const reader = new PostgresProductionAdmissionAuthorityReader(pool);
  const query = {
    kickoffReceiptId: receiptId,
    workflow: {
      definitionId: PRE_S11_WORKFLOW_DEFINITION_ID,
      key: youtubeLongformPreS11WorkflowV2.key,
      version: youtubeLongformPreS11WorkflowV2.versionNumber,
      contentHash: computeWorkflowContentHash(youtubeLongformPreS11WorkflowV2.graph),
      graph: youtubeLongformPreS11WorkflowV2.graph,
    },
    scriptPrompt: { key: "script.youtube-long.fr", version: 6 },
  };

  const snapshot = await reader.load(query);
  assert.ok(snapshot);
  assert.equal(snapshot.kickoffReceiptId, receiptId);
  assert.equal(snapshot.workspaceId, PILOT_FIXTURES.workspace.id);
  assert.equal(snapshot.channelProfileId, PILOT_FIXTURES.channelProfile.id);
  assert.equal(snapshot.channelStatus, "ACTIVE");
  assert.equal(snapshot.currentStrategyVersionId, strategyVersionId);
  assert.equal(snapshot.currentTemplateVersionId, templateVersionId);
  assert.equal(snapshot.strategyStatus, "PUBLISHED");
  assert.equal(snapshot.templateStatus, "PUBLISHED");
  assert.equal(snapshot.exactPublishedWorkflowCount, 1);
  assert.equal(snapshot.exactPublishedScriptPromptCount, 0);
  assert.deepEqual(snapshot.presentationProfiles, []);

  const wrongWorkflow = await reader.load({
    ...query,
    workflow: { ...query.workflow, contentHash: "0".repeat(64) },
  });
  assert.equal(wrongWorkflow?.exactPublishedWorkflowCount, 0);
  assert.equal(await reader.load({ ...query, kickoffReceiptId: "00000000-0000-4000-8000-000000000099" }), null);
});

test("production admission composes persisted authority, catalog rights, ingestion, and physical image evidence", async () => {
  const receiptId = await resetFixture(false);
  const workspaceId = PILOT_FIXTURES.workspace.id;
  const channelProfileId = PILOT_FIXTURES.channelProfile.id;
  const imageBytes = Buffer.from("persisted-production-admission-image", "utf8");
  const imageSha256 = createHash("sha256").update(imageBytes).digest("hex");
  const assetVersionId = admissionAssetVersionId;
  const ingestionId = "s10bis-019-b04-ingestion";
  const quarantineObject = {
    objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/image`,
    sha256: imageSha256,
    sizeBytes: imageBytes.byteLength,
  };
  const acquisitionReceipt = createDirectAssetAcquisitionReceiptV1({
    schemaVersion: "direct-asset-acquisition-receipt.v1",
    ingestionId,
    workspaceId,
    assetVersionId,
    assetType: "IMAGE",
    acquisitionKind: "USER_UPLOAD",
    actor: { type: "USER", id: PILOT_FIXTURES.owner.id },
    quarantineObject,
    createdAt: "2026-09-03T08:00:00.000Z",
    completedAt: "2026-09-03T08:01:00.000Z",
  });
  const inspectionReport = createDirectImageInspectionReportV1({
    schemaVersion: "direct-image-inspection-report.v1",
    ingestionId,
    workspaceId,
    assetVersionId,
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
    malware: {
      status: "CLEAN",
      engineVersion: "clamav-test-1",
      signaturesVersion: "signatures-test-1",
    },
    reasons: [],
    inspectorVersion: "admission-test-inspector@1.0.0",
    inspectedAt: "2026-09-03T08:02:00.000Z",
  });
  const assetId = createDirectImageAssetIdV1({
    workspaceId,
    ingestionId,
    assetVersionId,
    receiptContentHash: acquisitionReceipt.contentHash,
  });
  const objectKey = directImageOriginalObjectKeyV1({
    workspaceId,
    assetId,
    assetVersionId,
  });
  const rightsUseContext = {
    platform: "YOUTUBE",
    territory: "EU",
    transformations: ["CROP", "RESIZE"],
    attributionApplied: true,
  } as const;

  await publishScriptPromptV6(pool, {
    workspaceId,
    publishedBy: PILOT_FIXTURES.owner.id,
    publishedAt: new Date("2026-09-03T09:00:00.000Z"),
  });
  await new PostgresThumbnailPresentationProfileRepository(pool).provision(
    createThumbnailPresentationProfileV1({
      workspaceId,
      channelProfileId,
      profileId: "s10bis-019-b04-thumbnail-profile",
      profileVersion: "1",
      status: "PUBLISHED",
      foreground: "#ffffff",
      background: "#102030",
      titleSource: "APPROVED_STORY_TITLE",
      rightsUseContext,
      publishedAt: "2026-09-03T09:05:00.000Z",
    }),
  );

  const selectedPresentation = (await new PostgresThumbnailPresentationProfileRepository(pool).findExactlyOne({ workspaceId, channelProfileId, profileId: "s10bis-019-b04-thumbnail-profile", profileVersion: "1" }))!;
  await authorizeProductionStartFixture(pool, receiptId, true, undefined, { profileId: selectedPresentation.profileId, profileVersion: selectedPresentation.profileVersion, contentHash: selectedPresentation.contentHash });

  const image = createAsset({
    id: assetId,
    workspaceId,
    assetType: "IMAGE",
    title: "Persisted admission image",
    metadata: {
      objectKey,
      mimeType: "image/png",
      sizeBytes: imageBytes.byteLength,
      sha256: imageSha256,
      dimensions: { width: 1_920, height: 1_080 },
      durationMs: null,
    },
    provenance: {
      ...createDirectUserUploadProvenanceV1({
        ingestionId,
        receiptContentHash: acquisitionReceipt.contentHash,
        completedAt: acquisitionReceipt.completedAt,
        author: "Fixture rights owner",
      }),
    },
    createdAt: new Date("2026-09-03T08:00:00.000Z"),
  });
  const { policy: rightsPolicy, sourceProfile: rightsProfile } =
    createDirectUserUploadRightsPolicyV1(workspaceId);
  const rightsEvidence: RightsEvidenceV1 = {
    evidenceId: "s10bis-019-b04-rights-evidence",
    assetVersionId,
    evidenceKind: "USER_UPLOAD_RIGHTS_DECLARATION_V1",
    contentHash: "8".repeat(64),
    evidenceObjectKey: `workspaces/${workspaceId}/assets/${assetId}/${assetVersionId}/rights/evidence.json`,
    status: "VERIFIED",
    verifiedAt: "2026-09-03T08:05:00.000Z",
    validFrom: "2026-09-03T08:05:00.000Z",
    validUntil: null,
  };
  const right = (purpose: RightsUsePurpose) => evaluateAssetRightsV1({
    decisionId: `s10bis-019-b04-${purpose.toLowerCase()}`,
    assetVersionId,
    asset: image,
    sourceCategory: "USER_UPLOAD",
    policy: rightsPolicy,
    workspaceSourceProfileId: rightsProfile.profileId,
    channelSourceProfileId: null,
    evidence: [rightsEvidence],
    humanDecision: recordHumanRightsDecisionV1({
      schemaVersion: "human-rights-decision.v1",
      decisionId: `s10bis-019-b04-human-${purpose.toLowerCase()}`,
      decisionVersion: "1.0.0",
      assetVersionId,
      workspaceId,
      channelProfileId,
      usePurpose: purpose,
      useContext: rightsUseContext,
      decision: "ALLOW",
      evidenceIds: [rightsEvidence.evidenceId],
      restrictions: [],
      decidedBy: PILOT_FIXTURES.owner.id,
      decidedAt: "2026-09-03T08:05:00.000Z",
      validFrom: "2026-09-03T08:05:00.000Z",
      validUntil: null,
    }),
    parentDecisions: [],
    context: {
      workspaceId,
      channelProfileId,
      usePurpose: purpose,
      useContext: rightsUseContext,
      evaluatedAt: "2026-09-03T08:10:00.000Z",
    },
  });
  const searchRight = right("SEARCH");
  const ingestionDecision = evaluateDirectImageAssetIngestionV1({
    receipt: acquisitionReceipt,
    acquisitionReceiptObject: {
      objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/acquisition-receipt.v1.json`,
      sha256: "a".repeat(64),
      sizeBytes: 1_024,
      contentHash: acquisitionReceipt.contentHash,
    },
    report: inspectionReport,
    inspectionReportObject: {
      objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/inspection-report.v1.json`,
      sha256: "b".repeat(64),
      sizeBytes: 1_024,
      contentHash: inspectionReport.contentHash,
    },
    asset: image,
    assetVersionId,
    destinationObjectKey: objectKey,
    provenanceComplete: true,
    rightsDecision: searchRight,
    rightsContext: {
      channelProfileId,
      useContext: rightsUseContext,
      evaluatedAt: "2026-09-03T08:10:00.000Z",
    },
  });
  const catalog = new PostgresAssetCatalogRepository(pool);
  await catalog.recordKnownVersion({
    assetVersionId,
    asset: image,
    tags: ["admission"],
    entities: ["fact-admission"],
    provenanceComplete: true,
    ingestionDecision,
    rightsDecisions: [
      searchRight,
      right("RENDER_PLAN_FREEZE"),
      right("THUMBNAIL_COMPOSITION"),
    ],
    derivative: null,
  });

  const admission = new ProductionAdmission(
    new PostgresProductionAdmissionAuthorityReader(pool),
    catalog,
    {
      async head(requestedKey) {
        assert.equal(requestedKey, objectKey);
        return {
          exists: true as const,
          object: {
            objectKey,
            mimeType: "image/png",
            sizeBytes: imageBytes.byteLength,
            sha256: imageSha256,
            metadata: {
              "artifact-id": assetVersionId,
              "generation-key": `original-${assetVersionId}`,
              sha256: imageSha256,
            },
          },
        };
      },
      async download(requestedKey) {
        assert.equal(requestedKey, objectKey);
        return Readable.from([imageBytes]);
      },
    },
    {
      async inspect() {
        return {
          ready: true,
          dependencies: [
            { name: "postgresql-authorities", ready: true },
            { name: "object-storage", ready: true },
          ],
        };
      },
    },
    {
      rightsUseContext,
      maximumCatalogVersions: 20,
      requiredReadinessDependencies: ["postgresql-authorities", "object-storage"],
      workflow: {
        definitionId: PRE_S11_WORKFLOW_DEFINITION_ID,
        key: youtubeLongformPreS11WorkflowV2.key,
        version: youtubeLongformPreS11WorkflowV2.versionNumber,
        contentHash: computeWorkflowContentHash(youtubeLongformPreS11WorkflowV2.graph),
        graph: youtubeLongformPreS11WorkflowV2.graph,
      },
      scriptPrompt: { key: "script.youtube-long.fr", version: 6 },
    },
    () => new Date("2026-09-03T10:00:00.000Z"),
  );

  const decision = await admission.evaluate({ kickoffReceiptId: receiptId });
  assert.equal(decision.decision, "ALLOW", JSON.stringify(decision));
  assert.equal(decision.admittedAssetVersionId, assetVersionId);
});

test("bootstrap atomically creates the exact PRE-S11 production runtime and initial StepJobV1", async () => {
  const receiptId = await resetFixture();
  const bootstrap = new BootstrapPreS11Production(
    new PostgresProductionBootstrapRepository(pool),
    allowAdmission,
  );

  const result = await bootstrap.execute({
    kickoffReceiptId: receiptId,
  });

  assert.equal(result.created, true);
  assert.equal(
    result.workflowDefinitionId,
    PRE_S11_WORKFLOW_DEFINITION_ID,
  );
  assert.equal(result.strategyVersionId, strategyVersionId);
  assert.equal(result.templateVersionId, templateVersionId);
  assert.deepEqual(
    result.stepRuns.map((step) => step.stepKey),
    youtubeLongformPreS11WorkflowV2.graph.steps.map(
      (step) => step.key,
    ),
  );
  assert.deepEqual(
    result.stepRuns.map((step) => step.status),
    ["QUEUED", ...Array<string>(9).fill("BLOCKED")],
  );
  assert.ok(
    result.stepRuns.every((step) => step.maxAttempts === 1),
  );
  assert.equal(result.initialJob.contractVersion, 1);
  assert.equal(
    result.initialJob.stepKey,
    "editorial.ensure_story",
  );
  assert.equal(result.initialJob.workspaceId, result.workspaceId);
  assert.equal(result.initialJob.resourceId, result.storyId);

  const stored = await pool.query<{
    production_count: string;
    workflow_count: string;
    step_count: string;
    job_count: string;
  }>(`
    SELECT
      (SELECT count(*) FROM production_runs) AS production_count,
      (SELECT count(*) FROM workflow_runs) AS workflow_count,
      (SELECT count(*) FROM step_runs) AS step_count,
      (SELECT count(*) FROM job_attempts) AS job_count
  `);
  assert.deepEqual(stored.rows[0], {
    production_count: "1",
    workflow_count: "1",
    step_count: "10",
    job_count: "1",
  });

  const queue = await pool.query<{ queue_name: string }>(
    `SELECT queue_name FROM job_attempts`,
  );
  assert.equal(
    queue.rows[0]?.queue_name,
    PRE_S11_STEP_QUEUE_NAME,
  );

  const durableAuthority =
    await new PostgresEditorialRuntimeAuthorityReader(pool).findForStep({
      workflowRunId: result.workflowRunId,
      stepRunId: result.stepRuns[0]?.id ?? "missing-step",
    });
  assert.deepEqual(durableAuthority, {
    workflowRunId: result.workflowRunId,
    productionRunId: result.productionRunId,
    workspaceId: result.workspaceId,
    storyId: result.storyId,
    correlationId: result.correlationId,
    strategyVersionId,
    templateVersionId,
  });
  assert.equal(
    await new PostgresEditorialRuntimeAuthorityReader(pool).findForStep({
      workflowRunId: result.workflowRunId,
      stepRunId: "85000000-0000-4000-8000-000000000099",
    }),
    null,
  );

  const stepInputs = await pool.query<{
    input_ref: Record<string, unknown>;
  }>(
    `
      SELECT input_ref
      FROM step_runs
      WHERE workflow_run_id = $1
      ORDER BY created_at, id
    `,
    [result.workflowRunId],
  );
  assert.equal(stepInputs.rowCount, 10);
  for (const row of stepInputs.rows) {
    assert.deepEqual(row.input_ref, {
      storyId: result.storyId,
      productionRunId: result.productionRunId,
      workspaceId: result.workspaceId,
      correlationId: result.initialJob.correlationId,
      frozenStrategyVersionId: strategyVersionId,
      frozenTemplateVersionId: templateVersionId,
    });
  }

  const audit = await pool.query<{
    resource_id: string;
    correlation_id: string;
    after_summary: {
      kickoffReceiptId: string;
      workflowRunId: string;
      workflowDefinitionId: string;
      stepCount: number;
    };
  }>(`
    SELECT resource_id, correlation_id, after_summary
    FROM audit_logs
    WHERE action = 'PRODUCTION_BOOTSTRAPPED'
  `);
  assert.equal(audit.rowCount, 1);
  assert.equal(
    audit.rows[0]?.resource_id,
    result.productionRunId,
  );
  assert.deepEqual(audit.rows[0]?.after_summary, {
    kickoffReceiptId: receiptId,
    workflowRunId: result.workflowRunId,
    workflowDefinitionId:
      PRE_S11_WORKFLOW_DEFINITION_ID,
    stepCount: 10,
  });
});

test("duplicate and concurrent bootstrap replay reuse one durable runtime", async () => {
  const receiptId = await resetFixture();
  const repository =
    new PostgresProductionBootstrapRepository(pool);
  const first = new BootstrapPreS11Production(repository, allowAdmission);
  const second = new BootstrapPreS11Production(repository, allowAdmission);

  const results = await Promise.all([
    first.execute({ kickoffReceiptId: receiptId }),
    second.execute({ kickoffReceiptId: receiptId }),
  ]);

  assert.equal(
    results[0]?.productionRunId,
    results[1]?.productionRunId,
  );
  assert.equal(
    results.filter((result) => result.created).length,
    1,
  );

  const counts = await pool.query<{
    productions: string;
    workflows: string;
    steps: string;
    jobs: string;
  }>(`
    SELECT
      (SELECT count(*) FROM production_runs) AS productions,
      (SELECT count(*) FROM workflow_runs) AS workflows,
      (SELECT count(*) FROM step_runs) AS steps,
      (SELECT count(*) FROM job_attempts) AS jobs
  `);
  assert.deepEqual(counts.rows[0], {
    productions: "1",
    workflows: "1",
    steps: "10",
    jobs: "1",
  });
});

test("PostgreSQL reconstructs production bootstrap after total Redis loss", async () => {
  await resetFixture();
  const repository =
    new PostgresProductionBootstrapRepository(pool);
  const recovery = new RecoverProductionBootstraps(repository, allowAdmission);

  const first = await recovery.execute({ batchSize: 10 });
  assert.equal(first.selectedCount, 1);
  assert.equal(first.bootstrappedCount, 1);
  assert.deepEqual(first.failures, []);

  const replay = await recovery.execute({ batchSize: 10 });
  assert.equal(replay.selectedCount, 0);
  assert.equal(replay.bootstrappedCount, 0);
});

test("a transactional crash leaves no partial runtime and replay succeeds", async () => {
  const receiptId = await resetFixture();
  const bootstrap = new BootstrapPreS11Production(
    new PostgresProductionBootstrapRepository(pool),
    allowAdmission,
  );

  await pool.query(`
    CREATE FUNCTION fail_production_bootstrap_for_test()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF NEW.step_key = 'media.generate_voice' THEN
        RAISE EXCEPTION 'simulated production bootstrap crash';
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER fail_production_bootstrap_for_test
    BEFORE INSERT ON step_runs
    FOR EACH ROW
    EXECUTE FUNCTION fail_production_bootstrap_for_test();
  `);

  try {
    await assert.rejects(
      bootstrap.execute({ kickoffReceiptId: receiptId }),
      /simulated production bootstrap crash/,
    );

    const counts = await pool.query<{ count: string }>(`
      SELECT
        (SELECT count(*) FROM production_runs) +
        (SELECT count(*) FROM workflow_runs) +
        (SELECT count(*) FROM step_runs) +
        (SELECT count(*) FROM job_attempts) AS count
    `);
    assert.equal(Number(counts.rows[0]?.count), 0);
  } finally {
    await pool.query(`
      DROP TRIGGER IF EXISTS fail_production_bootstrap_for_test
        ON step_runs;
      DROP FUNCTION IF EXISTS fail_production_bootstrap_for_test();
    `);
  }

  const replay = await bootstrap.execute({
    kickoffReceiptId: receiptId,
  });
  assert.equal(replay.created, true);
});

test("bootstrap rejects missing durable authority without side effects", async () => {
  await resetFixture();
  const bootstrap = new BootstrapPreS11Production(
    new PostgresProductionBootstrapRepository(pool),
    allowAdmission,
  );

  await assert.rejects(
    bootstrap.execute({
      kickoffReceiptId:
        "85000000-0000-4000-8000-000000000099",
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "PRODUCTION_BOOTSTRAP_INVALID");
      return true;
    },
  );

  const count = await pool.query<{ count: string }>(
    `SELECT count(*) FROM production_runs`,
  );
  assert.equal(Number(count.rows[0]?.count), 0);
});

test("a RETIRED PRE-S11 definition cannot authorize a new bootstrap", async () => {
  const receiptId = await resetFixture();
  await pool.query(
    `
      UPDATE workflow_definitions
      SET status = 'RETIRED'
      WHERE id = $1
    `,
    [PRE_S11_WORKFLOW_DEFINITION_ID],
  );

  await assert.rejects(
    new BootstrapPreS11Production(
      new PostgresProductionBootstrapRepository(pool),
      allowAdmission,
    ).execute({ kickoffReceiptId: receiptId }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "PRODUCTION_BOOTSTRAP_INVALID");
      return true;
    },
  );

  const counts = await pool.query<{
    production_count: string;
    workflow_count: string;
  }>(`
    SELECT
      (SELECT count(*) FROM production_runs) AS production_count,
      (SELECT count(*) FROM workflow_runs) AS workflow_count
  `);
  assert.deepEqual(counts.rows[0], {
    production_count: "0",
    workflow_count: "0",
  });
});

test("approval and kickoff receipt alone cannot bootstrap or enqueue; explicit authorization permits one concurrent production",async()=>{
 const receiptId=await resetFixture(false),repository=new PostgresProductionBootstrapRepository(pool),bootstrap=new BootstrapPreS11Production(repository,allowAdmission);
 assert.deepEqual(await repository.listPendingReceiptIds({batchSize:10}),[]);
 await assert.rejects(bootstrap.execute({kickoffReceiptId:receiptId}),(e:unknown)=>e instanceof DomainError&&e.code==="PRODUCTION_START_NOT_ALLOWED");
 for(const table of ["production_runs","workflow_runs","job_attempts"])assert.equal((await pool.query(`SELECT count(*)::int n FROM ${table}`)).rows[0].n,0);
 const before=(await pool.query("SELECT to_jsonb(r) snapshot FROM story_approved_kickoff_receipts r WHERE id=$1",[receiptId])).rows[0].snapshot;
 const readEvidenceCheck=async()=>{
  const rows=(await pool.query("SELECT pg_get_constraintdef(oid) definition FROM pg_constraint WHERE conrelid='production_start_authorizations'::regclass AND conname='production_start_authorizations_check' AND contype='c'")).rows;
  assert.equal(rows.length,1);return rows[0].definition as string;
 };
 const evidenceCheck=await readEvidenceCheck();
 assert.match(evidenceCheck,/1048576/u);
 const migrations=["0055_explicit_production_start","0056_thumbnail_profile_versions","0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"];
 for(const name of migrations.toReversed()) {
  assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,name);
  if(name==="0057_production_start_successors")assert.equal(await readEvidenceCheck(),evidenceCheck.replace("1048576","262144"));
 }
 assert.deepEqual((await runMigrations({connectionString:requiredDatabaseUrl,direction:"up"})).applied,migrations);
 assert.equal(await readEvidenceCheck(),evidenceCheck);
 assert.deepEqual((await pool.query("SELECT to_jsonb(r) snapshot FROM story_approved_kickoff_receipts r WHERE id=$1",[receiptId])).rows[0].snapshot,before);
 const command=await authorizeProductionStartFixture(pool,receiptId);
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0079_academy_isolated_business_demo");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0078_academy_collective_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0077_academy_audiovisual_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0076_academy_vps_attestation_provider");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0075_academy_official_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0074_academy_codex_verified_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0069_specialist_workflow_scope");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0068_supertonic_f1_voice_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0063z_piper_internal_voice_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0063_channel_private_test_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0061_channel_provisioning_drafts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0060_cockpit_browser_auth");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0059_youtube_oauth_audit_expiry");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0058_editorial_dossier_revisions");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0057_production_start_successors");
 await assert.rejects(runMigrations({connectionString:requiredDatabaseUrl,direction:"down"}),/0056.*preserv/);
 assert.deepEqual((await runMigrations({connectionString:requiredDatabaseUrl,direction:"up"})).applied,migrations.slice(2));
 for(const sql of ["DELETE FROM production_start_authorizations","UPDATE production_start_authorizations SET command_id=command_id","TRUNCATE production_start_authorizations"])await assert.rejects(pool.query(sql));
 const {PostgresProductionStartRepository}=await import("../src/index.js");
 const start=new PostgresProductionStartRepository(pool),actor={actorId:PILOT_FIXTURES.owner.id,correlationId:"85000000-0000-4000-8000-000000000003"};
 const approvals=await Promise.all([start.authorize(command,actor),start.authorize(command,actor)]);
 assert.ok(approvals.every(a=>a.status==="EXISTING"));
 await assert.rejects(start.authorize({...command,maximumMinor:51},actor));
 assert.deepEqual(await repository.listPendingReceiptIds({batchSize:10}),[receiptId]);
 const [first,second]=await Promise.all([bootstrap.execute({kickoffReceiptId:receiptId}),bootstrap.execute({kickoffReceiptId:receiptId})]);
 assert.equal(first.productionRunId,second.productionRunId);assert.equal(first.workflowRunId,second.workflowRunId);
 assert.equal((await pool.query("SELECT count(*)::int n FROM production_runs")).rows[0].n,1);
 assert.equal((await pool.query("SELECT count(*)::int n FROM job_attempts")).rows[0].n,1);
});
test("historical production replay remains unchanged without retrofitting a start authorization",async()=>{
 const receiptId=await resetFixture(),bootstrap=new BootstrapPreS11Production(new PostgresProductionBootstrapRepository(pool),allowAdmission);
 const first=await bootstrap.execute({kickoffReceiptId:receiptId});
 await clearProductionStartFixtures(pool);
 const before=(await pool.query("SELECT to_jsonb(p) snapshot FROM production_runs p WHERE id=$1",[first.productionRunId])).rows[0].snapshot;
 const replay=await bootstrap.execute({kickoffReceiptId:receiptId});
 assert.equal(replay.productionRunId,first.productionRunId);
 assert.deepEqual((await pool.query("SELECT to_jsonb(p) snapshot FROM production_runs p WHERE id=$1",[first.productionRunId])).rows[0].snapshot,before);
});

/** Arrange workflow position only; all script creation, approval and start operations run with normal guards. */
async function stageScriptReviewFixture(workflowRunId:string,reference:{scriptVersionId:string;outputHash:string},pending:boolean):Promise<void> {
 const client=await pool.connect();
 try {
  await client.query("BEGIN");
  await client.query("SET LOCAL session_replication_role=replica");
  await client.query("UPDATE step_runs SET status='SUCCEEDED',output_ref=$2,finished_at=now() WHERE workflow_run_id=$1 AND step_key='editorial.generate_script'",[workflowRunId,reference]);
  if(pending)await client.query("UPDATE step_runs SET status='FAILED',output_ref=NULL,error_code='SCRIPT_REVIEW_PENDING',finished_at=now() WHERE workflow_run_id=$1 AND step_key='review.script'",[workflowRunId]);
  else await client.query("UPDATE step_runs SET status='SUCCEEDED',output_ref=$2,error_code=NULL,finished_at=now() WHERE workflow_run_id=$1 AND step_key='review.script'",[workflowRunId,reference]);
  await client.query("COMMIT");
 }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
 assert.equal((await pool.query("SHOW session_replication_role")).rows[0].session_replication_role,"origin");
}

async function proveApprovedStorySuccessor(revision: boolean): Promise<void> {
 const receiptId=await resetFixture(false,revision?PILOT_FIXTURES.channelProfile.language:undefined);
 const prompt=await publishScriptPromptV6(pool,{workspaceId:PILOT_FIXTURES.workspace.id,publishedBy:PILOT_FIXTURES.owner.id});
 const storyboardJson=JSON.stringify({
  assets:[{id:"example",imageSHA256:"a".repeat(64)}],
  units:[{narration:"Approved fixture script",startMs:0,endMs:1000,layout:"SUCCESSIVE_SHOTS",manufactureDisclaimer:null,
   shots:[{assetId:"example",imageSHA256:"a".repeat(64),startMs:0,endMs:1000,durationMs:1000,cropNormalizedXYWH:[0,0,1,1],scaleLabel:null}]}],
 });
 let realContext: import("@mediapilot/application").PreparedScriptPromptContextV1 | undefined;
 if(revision) {
  const app=await import("@mediapilot/application"),db=await import("../src/index.js");
  const story=await new db.PostgresStoryRepository(pool).findById(PILOT_FIXTURES.workspace.id,PILOT_FIXTURES.story.id);
  assert.ok(story?.frozenStrategyVersionId && story.frozenTemplateVersionId);
  const authorities=await new app.ResolveApprovedStoryAuthorities(new db.PostgresEditorialRuntimeAuthorityReader(pool),new db.PostgresStoryRepository(pool),new db.PostgresStrategyVersionRepository(pool),new db.PostgresTemplateVersionAuthorityRepository(pool)).resolve({workspaceId:PILOT_FIXTURES.workspace.id,storyId:story.id,strategyVersionId:story.frozenStrategyVersionId,templateVersionId:story.frozenTemplateVersionId});
  realContext=app.assertPreparedScriptPromptContextV1(await new app.BuildCanonicalEditorialScriptContext(new app.BuildStoryPromptContext(new db.PostgresStoryContextRepository(pool),new app.ConservativeUtf8TokenEstimator()),8,false,6).execute({workspaceId:PILOT_FIXTURES.workspace.id,storyId:story.id,authorities}));
  const target=app.editorialTarget(realContext,"85000000-0000-4000-8000-000000000003");
  const [dateFact,sourceFact]=realContext.facts;assert.ok(dateFact && sourceFact);
  const script={titleCandidate:"Comprendre le pilote documentaire",hook:"Deux faits vérifiés permettent de suivre le pilote sans confondre les documents et leur interprétation.",
    sections:Array.from({length:64},(_,i)=>({heading:"Repère "+(i+1),
      narration:i<32?`Le point ${i+1} rappelle la date du premier janvier 2026 et replace cet événement dans son contexte.`:`Le point ${i+1} compare les deux sources indépendantes et précise la lecture de leurs documents vérifiés.`,
      factIds:[i<32?dateFact.id:sourceFact.id],visualIntent:"Illustration documentaire du pilote"})),
    conclusion:"Ces repères éclairent le pilote et la manière de lire les sources avec attention et prudence.",
    metadata:{wordCount:0,estimatedDurationSeconds:420},warnings:[]};
  script.metadata.wordCount=app.countScriptWords([script.hook,...script.sections.map(section=>section.narration),script.conclusion].join("\n\n"));
  const dossiers=new db.PostgresEditorialDossierRepository(pool);
  const parent={schemaVersion:"editorial-dossier.v1",editorialId:"ADR-032 disposable integration fixture:"+randomUUID(),revision:1,target,
    subject:script.titleCandidate,angle:realContext.payload.angle,audience:realContext.payload.audience,language:realContext.language,
    sources:await dossiers.sources(target),script,youtube:{titles:[script.titleCandidate],description:script.hook,thumbnailIdeas:["Illustration documentaire du pilote"]},
    provenance:{origin:"CODEX",model:null,reference:"Disposable canonical editorial revision fixture"},validationStatus:"PENDING_REVIEW",contentHash:""};
  parent.contentHash=app.dossierContentHash(parent);
  try {
    await new app.ImportEditorialDossier(dossiers).execute({context:realContext,correlationId:target.correlationId,formatKey:"youtube-long",maxOutputTokens:8192,timeoutMs:120000,dossier:parent,actorId:PILOT_FIXTURES.owner.id});
  } catch(error) {
    if(error instanceof app.LLMProviderError)throw new Error("Canonical disposable revision fixture: "+JSON.stringify(error.details),{cause:error});
    throw error;
  }
 }
 const command=await authorizeProductionStartFixture(pool,receiptId,true,prompt.version.id,undefined,storyboardJson);
 assert.equal((await pool.query("SELECT count(*)::int n FROM story_approved_kickoff_receipts WHERE previous_kickoff_receipt_id IS NOT NULL")).rows[0].n,0);
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0079_academy_isolated_business_demo");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0078_academy_collective_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0077_academy_audiovisual_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0076_academy_vps_attestation_provider");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0075_academy_official_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0074_academy_codex_verified_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0069_specialist_workflow_scope");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0068_supertonic_f1_voice_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0063z_piper_internal_voice_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0063_channel_private_test_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0061_channel_provisioning_drafts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0060_cockpit_browser_auth");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0059_youtube_oauth_audit_expiry");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0058_editorial_dossier_revisions");
 await assert.rejects(runMigrations({connectionString:requiredDatabaseUrl,direction:"down"}),/Cannot remove durable explicit storyboard start evidence/u);
 assert.deepEqual((await runMigrations({connectionString:requiredDatabaseUrl,direction:"up"})).applied,["0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
 assert.equal((await pool.query("SELECT evidence#>>'{command,storyboardJson}' storyboard FROM production_start_authorizations WHERE kickoff_receipt_id=$1",[receiptId])).rows[0].storyboard,storyboardJson);
 const {BootstrapS11PrivateProduction,S11_UPLOAD_WORKFLOW_AUTHORITY_V2}=await import("@mediapilot/application");
 const {PostgresEditorialDossierRepository,PostgresProductionStartRepository,publishYoutubeLongformS11PrivateWorkflowV1}=await import("../src/index.js");
 const repository=new PostgresProductionBootstrapRepository(pool);
 const preS11=new BootstrapPreS11Production(repository,allowAdmission);
 const start=new PostgresProductionStartRepository(pool);
 const actor={actorId:PILOT_FIXTURES.owner.id,correlationId:randomUUID()};
 let repeat: import("@mediapilot/application").ProductionStartCommandV1={...command,commandId:randomUUID(),previousKickoffReceiptId:receiptId,storyboardJson};
 await assert.rejects(start.authorize(repeat,actor),(error:unknown)=>error instanceof DomainError&&error.code==="PRODUCTION_START_NOT_ALLOWED");
 const first=await preS11.execute({kickoffReceiptId:receiptId});
 const storyBefore=(await pool.query("SELECT to_jsonb(story) snapshot FROM stories story WHERE id=$1",[first.storyId])).rows[0].snapshot;
 const firstBefore=(await pool.query("SELECT to_jsonb(production) snapshot FROM production_runs production WHERE id=$1",[first.productionRunId])).rows[0].snapshot;
 assert.equal(firstBefore.status,"RUNNING");
 assert.equal(firstBefore.previous_kickoff_receipt_id,null);
 const insertCopy=(patch:Record<string,unknown>)=>pool.query("INSERT INTO production_runs SELECT (jsonb_populate_record(NULL::production_runs,$1::jsonb)).*",[JSON.stringify({...firstBefore,id:randomUUID(),kickoff_receipt_id:null,workflow_run_id:null,...patch})]);
 await assert.rejects(insertCopy({}),(error:unknown)=>Boolean(error&&typeof error==="object"&&"code" in error&&error.code==="23505"&&"constraint" in error&&error.constraint==="production_runs_active_unique"));
 await assert.rejects(insertCopy({previous_kickoff_receipt_id:receiptId}),/successor production requires its exact durable kickoff receipt/u);
 await assert.rejects(pool.query("UPDATE production_runs SET previous_kickoff_receipt_id=$2 WHERE id=$1",[first.productionRunId,receiptId]),/successor receipt scope cannot be changed/u);
 const receiptBefore=(await pool.query("SELECT to_jsonb(receipt) snapshot FROM story_approved_kickoff_receipts receipt WHERE id=$1",[receiptId])).rows[0].snapshot;
 const dossier=(await pool.query("SELECT dossier FROM editorial_dossiers WHERE content_hash=$1",[command.editorialDossierContentHash])).rows[0].dossier;
 const dossiers=new PostgresEditorialDossierRepository(pool);
 const claimId=await dossiers.claim({target:dossier.target,route:"IMPORT",reason:"PRIORITY_PRESENT",maximumMinor:0,currency:"USD",contentHash:dossier.contentHash});
 const providerRunId=await dossiers.recordImport(dossier.target,dossier,claimId);
 const realParent=realContext?await new (await import("@mediapilot/application")).CreateScriptVersion(new (await import("../src/index.js")).PostgresScriptVersionRepository(pool)).execute({context:realContext,rawOutput:dossier.script,formatKey:"youtube-long",providerRunId}):undefined;
 const scriptVersionId=realParent?.id??randomUUID();
 const outputHash=realParent?.outputHash??"d".repeat(64);
 // Model the already completed editorial steps of the first run in the disposable DB.
 const client=await pool.connect();
 try {
  await client.query("BEGIN");
  await client.query("SET LOCAL session_replication_role=replica");
  if(!realParent)await client.query(`INSERT INTO script_versions
    (id,story_id,version_number,format_key,prompt_version_id,provider_run_id,language,story_version,facts_version,
     output_schema_id,input_hash,output_hash,structured_output,title_candidate,script_text,word_count,
     estimated_duration_ms,fact_map,status,approved_by,approved_at)
    VALUES($1,$2,1,'YOUTUBE_LONG',$3,$4,'fr',$5,$6,'mediapilot://prompts/script/output/v1',$7,$8,
     '{}','Approved fixture script','Approved fixture script',3,1000,'{}','APPROVED',$9,now())`,
    [scriptVersionId,first.storyId,prompt.version.id,providerRunId,command.expectedStoryVersion,command.expectedFactsVersion,dossier.target.inputHash,outputHash,actor.actorId]);
  const decision={schemaVersion:"script-review-decision.v1",decisionId:randomUUID(),workspaceId:first.workspaceId,scriptVersionId,
   reviewerId:actor.actorId,decision:"APPROVE",reason:"Disposable script review fixture",correlationId:first.correlationId};
  if(!realParent)await client.query(`INSERT INTO script_review_decisions(id,workspace_id,script_version_id,reviewer_id,decision,reason,correlation_id,decision_snapshot)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
    [decision.decisionId,decision.workspaceId,scriptVersionId,decision.reviewerId,decision.decision,decision.reason,decision.correlationId,JSON.stringify(decision)]);
  await client.query(`UPDATE step_runs SET status='SUCCEEDED', output_ref=$2, finished_at=now()
    WHERE workflow_run_id=$1 AND step_key='review.script'`,[first.workflowRunId,{scriptVersionId,outputHash}]);
  await client.query("COMMIT");
 } catch (error) {
  await client.query("ROLLBACK");
  throw error;
 } finally {
  client.release();
 }
 if(realParent) {
  const db=await import("../src/index.js");
  await stageScriptReviewFixture(first.workflowRunId,{scriptVersionId,outputHash},true);
  await new db.PostgresScriptReviewDecisionRepository(pool).record({schemaVersion:"script-review-decision.v1",decisionId:randomUUID(),workspaceId:first.workspaceId,scriptVersionId,reviewerId:actor.actorId,decision:"APPROVE",reason:"Explicit disposable parent approval",correlationId:first.correlationId});
  await stageScriptReviewFixture(first.workflowRunId,{scriptVersionId,outputHash},false);
 }
 await dossiers.finish(claimId,scriptVersionId,dossier);
 let corrected: import("@mediapilot/application").EditorialDossier | undefined;
 if (revision) {
  const {dossierContentHash}=await import("@mediapilot/application");
  const {editorialReviewHash,parseEditorialReviewSet}=await import("@mediapilot/domain");
  const {PostgresEditorialReviewRepository}=await import("../src/index.js");
  const target={...dossier.target,correlationId:randomUUID()};
  const next={...dossier,target,revision:dossier.revision+1,sources:await dossiers.sources(target),script:{...dossier.script,hook:"Corrected narration without the excluded object"},contentHash:""};
  const {countScriptWords}=await import("@mediapilot/application");
  next.script.metadata={...next.script.metadata,wordCount:countScriptWords([next.script.hook,...next.script.sections.map((u:{narration:string})=>u.narration),next.script.conclusion].join("\n\n"))};
  next.contentHash=dossierContentHash(next);corrected=next;
  await assert.rejects(dossiers.put(next,actor.actorId));
  await assert.rejects(dossiers.putRevision(next,"0".repeat(64),actor.actorId));
  const imported=await Promise.all([dossiers.putRevision(next,dossier.contentHash,actor.actorId),dossiers.putRevision(next,dossier.contentHash,actor.actorId)]);
  assert.deepEqual(imported.sort(),["CREATED","EXISTING"]);
  assert.equal((await dossiers.load(target) as {contentHash:string}).contentHash,dossier.contentHash,"no implicit latest revision");
  await assert.rejects(dossiers.claim({target,route:"IMPORT",reason:"PRIORITY_PRESENT",maximumMinor:0,currency:"USD",contentHash:next.contentHash}));
  // Both pending revisions exist before any workflow/provider uses this new correlation.
  const {editorialTargetKey}=await import("@mediapilot/application");
  const otherStoryId=randomUUID();
  // Arrange a second valid approved Story without disabling its source/freeze constraints.
  const otherStory={...storyBefore,id:otherStoryId,topic_candidate_id:null,status:"DRAFT",
    approved_by:null,approved_at:null,frozen_strategy_version_id:null,frozen_template_version_id:null};
  const other=await pool.connect();
  try {
    await other.query("BEGIN");
    await other.query("INSERT INTO stories SELECT (jsonb_populate_record(NULL::stories,$1::jsonb)).*",[JSON.stringify(otherStory)]);
    await other.query("INSERT INTO story_sources(story_id,source_item_id,role,claim_notes,verified_at,verified_by) SELECT $1,source_item_id,role,claim_notes,verified_at,verified_by FROM story_sources WHERE story_id=$2",[otherStoryId,first.storyId]);
    await other.query("INSERT INTO story_facts(id,story_id,statement,fact_type,confidence,status,source_refs,created_at) SELECT gen_random_uuid(),$1,statement,fact_type,confidence,status,source_refs,created_at FROM story_facts WHERE story_id=$2",[otherStoryId,first.storyId]);
    await other.query("UPDATE stories SET status='APPROVED',approved_by=$2,approved_at=now(),frozen_strategy_version_id=$3,frozen_template_version_id=$4 WHERE id=$1",
      [otherStoryId,actor.actorId,storyBefore.frozen_strategy_version_id,storyBefore.frozen_template_version_id]);
    await other.query("COMMIT");
  }catch(error){await other.query("ROLLBACK");throw error;}finally{other.release();}
  const otherParent={...dossier,editorialId:"ADR-032 disposable integration fixture:"+randomUUID(),target:{...dossier.target,storyId:otherStoryId,correlationId:randomUUID(),inputHash:"f".repeat(64)},sources:[],contentHash:""};
  otherParent.contentHash=dossierContentHash(otherParent);
  await pool.query("INSERT INTO editorial_dossiers(target_key,workspace_id,story_id,target,dossier,content_hash,editorial_id,revision,imported_by) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9)",[editorialTargetKey(otherParent.target),command.workspaceId,otherStoryId,JSON.stringify(otherParent.target),JSON.stringify(otherParent),otherParent.contentHash,otherParent.editorialId,otherParent.revision,actor.actorId]);
  const sameCorrelation={...otherParent,revision:otherParent.revision+1,target:{...otherParent.target,correlationId:target.correlationId},contentHash:""};
  sameCorrelation.contentHash=dossierContentHash(sameCorrelation);
  await assert.rejects(dossiers.putRevision(sameCorrelation,otherParent.contentHash,actor.actorId),"a pending revision already owns this workspace correlation");
  const racingCorrelation=randomUUID();
  const left={...next,revision:next.revision+1,target:{...next.target,correlationId:racingCorrelation},contentHash:""};left.contentHash=dossierContentHash(left);
  const right={...sameCorrelation,target:{...sameCorrelation.target,correlationId:racingCorrelation},contentHash:""};right.contentHash=dossierContentHash(right);
  const reserved=await Promise.allSettled([dossiers.putRevision(left,next.contentHash,actor.actorId),dossiers.putRevision(right,otherParent.contentHash,actor.actorId)]);
  assert.deepEqual(reserved.map(r=>r.status).sort(),["fulfilled","rejected"]);
  assert.equal((await pool.query("SELECT count(*)::int n FROM editorial_dossiers WHERE workspace_id=$1 AND target->>'correlationId'=$2",[command.workspaceId,racingCorrelation])).rows[0].n,1);
  const wrong={...next,subject:"Conflicting revision",contentHash:""};wrong.contentHash=dossierContentHash(wrong);
  await assert.rejects(dossiers.putRevision(wrong,dossier.contentHash,actor.actorId));
  const revisedCommand={...repeat,sourceDossier:next,dossierHash:next.contentHash,editorialDossierContentHash:next.contentHash,previousEditorialDossierContentHash:dossier.contentHash};
  await assert.rejects(start.authorize(revisedCommand,actor),"the historical review cannot approve changed content");
  const set=parseEditorialReviewSet({id:randomUUID(),workspaceId:command.workspaceId,channelProfileId:command.channelProfileId,dossierHash:next.contentHash,storyboardHash:command.storyboardHash,proposals:[{id:"revision",kind:"JUSTIFICATION",title:"Disposable correction review",detail:"Exact corrected dossier and storyboard only",advice:"REVIEW",adviceSource:"ADR-032 disposable integration fixture"}]});
  const reviews=new PostgresEditorialReviewRepository(pool);await reviews.prepare(set,actor);
  const decision=await reviews.decide({workspaceId:set.workspaceId,channelProfileId:set.channelProfileId,reviewSetId:set.id},{commandId:randomUUID(),proposalId:"revision",dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:null,decision:"ACCEPT",reason:"Explicit synthetic test approval"},actor);
  repeat={...revisedCommand,reviewSetId:set.id,expectedReviewHead:decision.hash,expectedSetHash:editorialReviewHash(set)};
  await assert.rejects(start.authorize({...repeat,previousEditorialDossierContentHash:"0".repeat(64)},actor));
 }
 await publishYoutubeLongformS11PrivateWorkflowV1(pool,2);
 const [authorized,replayed]=await Promise.all([start.authorize(repeat,actor),start.authorize(repeat,actor)]);
 assert.deepEqual([authorized.status,replayed.status].sort(),["AUTHORIZED","EXISTING"]);
 assert.equal(authorized.kickoffReceiptId,replayed.kickoffReceiptId);
 assert.notEqual(authorized.kickoffReceiptId,receiptId);
 assert.equal(authorized.runtimeCreatedByCommand,false);
 assert.equal((await pool.query("SELECT count(*)::int n FROM production_runs")).rows[0].n,1);
 assert.deepEqual(await repository.listPendingReceiptIds({batchSize:10}),[]);
 assert.deepEqual(await repository.listPendingReceiptIds({batchSize:10,includeSuccessors:true}),[authorized.kickoffReceiptId]);
 assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE action='PRODUCTION_START_AUTHORIZED' AND after_summary->>'previousKickoffReceiptId'=$1",[receiptId])).rows[0].n,1);
 await assert.rejects(start.authorize({...repeat,commandId:randomUUID()},actor),(error:unknown)=>error instanceof DomainError&&error.code==="PRODUCTION_START_CONFLICT");
 await assert.rejects(preS11.execute({kickoffReceiptId:authorized.kickoffReceiptId}),/S11 v2/);
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0079_academy_isolated_business_demo");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0078_academy_collective_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0077_academy_audiovisual_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0076_academy_vps_attestation_provider");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0075_academy_official_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0074_academy_codex_verified_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0069_specialist_workflow_scope");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0068_supertonic_f1_voice_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0063z_piper_internal_voice_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0063_channel_private_test_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0061_channel_provisioning_drafts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0060_cockpit_browser_auth");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0059_youtube_oauth_audit_expiry");
 if(revision) {
  await assert.rejects(runMigrations({connectionString:requiredDatabaseUrl,direction:"down"}),/durable editorial revision successor evidence/);
  assert.deepEqual((await runMigrations({connectionString:requiredDatabaseUrl,direction:"up"})).applied,["0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
 } else {
  assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0058_editorial_dossier_revisions");
  await assert.rejects(runMigrations({connectionString:requiredDatabaseUrl,direction:"down"}),/successor kickoff evidence/);
  await runMigrations({connectionString:requiredDatabaseUrl,direction:"up"});
 }
 await assert.rejects(insertCopy({kickoff_receipt_id:authorized.kickoffReceiptId,previous_kickoff_receipt_id:randomUUID()}),/successor production requires its exact durable kickoff receipt/u);

 const second=await new BootstrapS11PrivateProduction(repository,allowAdmission,undefined,S11_UPLOAD_WORKFLOW_AUTHORITY_V2)
  .execute({kickoffReceiptId:authorized.kickoffReceiptId});
 assert.notEqual(second.productionRunId,first.productionRunId);
 assert.notEqual(second.workflowRunId,first.workflowRunId);
 assert.equal(second.storyId,first.storyId);
 if(revision)assert.notEqual(second.correlationId,first.correlationId);else assert.equal(second.correlationId,first.correlationId);
 assert.equal(second.stepRuns.length,11);
 assert.equal(second.stepRuns.find(step=>step.stepKey==="platform.upload")?.status,"BLOCKED");
 const secondProduction=(await pool.query("SELECT status,previous_kickoff_receipt_id FROM production_runs WHERE id=$1",[second.productionRunId])).rows[0];
 assert.deepEqual(secondProduction,{status:"RUNNING",previous_kickoff_receipt_id:receiptId});
 const readSecondProduction=async()=>(await pool.query("SELECT to_jsonb(production) snapshot FROM production_runs production WHERE id=$1",[second.productionRunId])).rows[0].snapshot;
 const secondBefore=await readSecondProduction();
 await assert.rejects(pool.query("UPDATE production_runs SET previous_kickoff_receipt_id=NULL WHERE id=$1",[second.productionRunId]),/successor receipt scope cannot be changed/u);
 assert.deepEqual(await readSecondProduction(),secondBefore);
 await assert.rejects(pool.query("UPDATE production_runs SET kickoff_receipt_id=$2 WHERE id=$1",[second.productionRunId,receiptId]),{code:"P0001",message:"A successor production requires its exact durable kickoff receipt"});
 assert.deepEqual(await readSecondProduction(),secondBefore);
 assert.equal((await pool.query("SELECT count(*)::int n FROM provider_runs WHERE operation='script.generate-version'")).rows[0].n,1);
 assert.deepEqual((await pool.query("SELECT to_jsonb(story) snapshot FROM stories story WHERE id=$1",[first.storyId])).rows[0].snapshot,storyBefore);
 assert.deepEqual((await pool.query("SELECT to_jsonb(production) snapshot FROM production_runs production WHERE id=$1",[first.productionRunId])).rows[0].snapshot,firstBefore);
 assert.deepEqual((await pool.query("SELECT to_jsonb(receipt) snapshot FROM story_approved_kickoff_receipts receipt WHERE id=$1",[receiptId])).rows[0].snapshot,receiptBefore);
 assert.equal((await new PostgresStoryApprovedKickoffRepository(pool).receive(await readEvent())).id,receiptId);
 if(corrected) {
  assert.equal((await dossiers.load(corrected.target) as {contentHash:string}).contentHash,corrected.contentHash);
  const runtime=await new PostgresEditorialRuntimeAuthorityReader(pool).findForStep({workflowRunId:second.workflowRunId,stepRunId:second.stepRuns[0]!.id});
  assert.equal(runtime?.previousEditorialDossierContentHash,dossier.contentHash);
  await assert.rejects(dossiers.claim({target:corrected.target,route:"OPENAI_API",reason:"PRIORITY_ABSENT",maximumMinor:1,currency:"USD",contentHash:null}));
  const id=await dossiers.claim({target:corrected.target,route:"IMPORT",reason:"PRIORITY_PRESENT",maximumMinor:0,currency:"USD",contentHash:corrected.contentHash});
  const revisionProvider=await dossiers.recordImport(corrected.target,corrected,id);
  const app=await import("@mediapilot/application"),db=await import("../src/index.js");
  assert.ok(realContext);
  const revisionKey=await dossiers.revisionKeyForClaim(id);assert.ok(revisionKey);
  const creator=new app.CreateScriptVersion(new db.PostgresScriptVersionRepository(pool));
  await assert.rejects(creator.execute({context:realContext,rawOutput:corrected.script,formatKey:"youtube-long",providerRunId:revisionProvider}),"a revision cannot borrow the legacy generation identity");
  await assert.rejects(creator.execute({context:realContext,rawOutput:corrected.script,formatKey:"youtube-long",providerRunId:revisionProvider,editorialRevisionKey:"0".repeat(64)}),"a caller cannot invent the revision identity");
  const correctedScript=await creator.execute({context:realContext,rawOutput:corrected.script,formatKey:"youtube-long",providerRunId:revisionProvider,editorialRevisionKey:revisionKey});
  assert.equal(correctedScript.status,"REVIEW");assert.notEqual(correctedScript.id,scriptVersionId);
  assert.equal((await creator.execute({context:realContext,rawOutput:corrected.script,formatKey:"youtube-long",providerRunId:revisionProvider,editorialRevisionKey:revisionKey})).id,correctedScript.id);
  await dossiers.finish(id,correctedScript.id,corrected);
  assert.equal((await pool.query("SELECT status FROM script_versions WHERE id=$1",[scriptVersionId])).rows[0].status,"APPROVED");
  const reference={scriptVersionId:correctedScript.id,outputHash:correctedScript.outputHash};
  await stageScriptReviewFixture(second.workflowRunId,reference,true);
  const approvals=new db.PostgresScriptReviewDecisionRepository(pool);
  const approval={schemaVersion:"script-review-decision.v1" as const,decisionId:randomUUID(),workspaceId:second.workspaceId,scriptVersionId:correctedScript.id,reviewerId:actor.actorId,decision:"APPROVE" as const,reason:"Explicit disposable corrected revision approval",correlationId:second.correlationId};
  await approvals.record(approval);await approvals.record(approval);
  assert.deepEqual((await pool.query("SELECT status FROM script_versions WHERE id=ANY($1::uuid[]) ORDER BY id",[[scriptVersionId,correctedScript.id]])).rows.map(r=>r.status),["APPROVED","APPROVED"]);
  await stageScriptReviewFixture(second.workflowRunId,reference,false);
  const {previousEditorialDossierContentHash:_parentHash,...sameRevision}=repeat;
  const thirdCommand={...sameRevision,commandId:randomUUID(),previousKickoffReceiptId:authorized.kickoffReceiptId};
  const thirdReceipt=await start.authorize(thirdCommand,actor);
  await new BootstrapS11PrivateProduction(repository,allowAdmission,undefined,S11_UPLOAD_WORKFLOW_AUTHORITY_V2).execute({kickoffReceiptId:thirdReceipt.kickoffReceiptId});
  assert.equal((await dossiers.load(corrected.target) as {contentHash:string}).contentHash,corrected.contentHash,"ordinary successor keeps explicit corrected lineage");
  assert.equal((await pool.query("SELECT count(*)::int n FROM provider_runs WHERE operation='script.generate-version'")).rows[0].n,2);
  assert.deepEqual((await pool.query("SELECT dossier FROM editorial_dossiers WHERE content_hash=$1",[dossier.contentHash])).rows[0].dossier,dossier);
 }
}
test("an approved Story can issue one fresh S11 v2 kickoff against its exact consumed receipt",()=>proveApprovedStorySuccessor(false));
test("a reviewed correction selects its immutable new dossier and fresh script lineage while preserving the historical run",()=>proveApprovedStorySuccessor(true));

 test("start rejects a reviewed source that differs from imported content and rechecks claim identity",async()=>{
 const receiptId=await resetFixture(false);
 const prompt=await publishScriptPromptV6(pool,{workspaceId:PILOT_FIXTURES.workspace.id,publishedBy:PILOT_FIXTURES.owner.id});
 const presentation=await new PostgresThumbnailPresentationProfileRepository(pool).provision(createThumbnailPresentationProfileV1({workspaceId:PILOT_FIXTURES.workspace.id,channelProfileId:PILOT_FIXTURES.channelProfile.id,profileId:"reviewed-source-test",profileVersion:"1",status:"PUBLISHED",foreground:"#ffffff",background:"#111827",rightsUseContext:{platform:"YOUTUBE",territory:"EU",transformations:[],attributionApplied:true},titleSource:"APPROVED_STORY_TITLE",publishedAt:"2026-01-01T00:00:00.000Z"}));
 const c=await authorizeProductionStartFixture(pool,receiptId,false,prompt.version.id,{profileId:presentation.profileId,profileVersion:presentation.profileVersion,contentHash:presentation.contentHash});
 const {PostgresProductionStartRepository,PostgresEditorialDossierRepository}=await import("../src/index.js");
 const {dossierContentHash}=await import("@mediapilot/application");
 const actor={actorId:PILOT_FIXTURES.owner.id,correlationId:"85000000-0000-4000-8000-000000000003"};
 const start=new PostgresProductionStartRepository(pool);
 const original=(await pool.query("SELECT dossier FROM editorial_dossiers WHERE content_hash=$1",[c.editorialDossierContentHash])).rows[0].dossier;
 const other={...original,editorialId:original.editorialId+"-foreign",script:{...original.script,hook:"A different unreviewed narration"},contentHash:""};other.contentHash=dossierContentHash(other);
 await pool.query(`INSERT INTO editorial_dossiers(target_key,workspace_id,story_id,target,dossier,content_hash,editorial_id,revision,imported_by)VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9)`,["c".repeat(64),c.workspaceId,c.storyId,JSON.stringify(other.target),JSON.stringify(other),other.contentHash,other.editorialId,other.revision,actor.actorId]);
 await assert.rejects(start.authorize({...c,editorialDossierContentHash:other.contentHash},actor),(e:unknown)=>e instanceof DomainError&&e.code==="PRODUCTION_START_CONFLICT");
 assert.equal((await pool.query("SELECT count(*)::int n FROM production_start_authorizations")).rows[0].n,0);
 await start.authorize(c,actor);
 const dossiers=new PostgresEditorialDossierRepository(pool);
 // Any new fallback or foreign content must fail before a provider side effect.
 await assert.rejects(dossiers.claim({target:original.target,route:"OPENAI_API",reason:"PRIORITY_ABSENT",maximumMinor:1,currency:"EUR",contentHash:null}));
 await assert.rejects(dossiers.claim({target:original.target,route:"IMPORT",reason:"PRIORITY_PRESENT",maximumMinor:0,currency:"USD",contentHash:other.contentHash}));
 assert.equal((await pool.query("SELECT count(*)::int n FROM editorial_generation_claims")).rows[0].n,0);
 });

test("explicit profile id/version/hash is validated and pinned once during production bootstrap",async()=>{
 const receiptId=await resetFixture(false);
 const {PostgresProductionStartRepository}=await import("../src/index.js");
 const profiles=new PostgresThumbnailPresentationProfileRepository(pool);
 const make=(profileVersion:string)=>createThumbnailPresentationProfileV1({workspaceId:PILOT_FIXTURES.workspace.id,channelProfileId:PILOT_FIXTURES.channelProfile.id,profileId:"explicit-start-profile",profileVersion,status:"PUBLISHED",foreground:"#ffffff",background:"#111827",rightsUseContext:{platform:"YOUTUBE",territory:profileVersion==="1"?"EU":profileVersion==="3"?"US":"FR",transformations:["RESIZE"],attributionApplied:true},titleSource:"APPROVED_STORY_TITLE",publishedAt:"2026-11-09T00:00:00.000Z"});
 const v1=await profiles.provision(make("1")),v2=await profiles.provision(make("2"));
 const source=await authorizeProductionStartFixture(pool,receiptId,false);
 await assert.rejects(new PostgresProductionStartRepository(pool).authorize(source,{actorId:PILOT_FIXTURES.owner.id,correlationId:"85000000-0000-4000-8000-000000000003"}),(error:unknown)=>error instanceof DomainError&&error.code==="PRODUCTION_START_NOT_ALLOWED");
 assert.equal((await pool.query("SELECT count(*)::int n FROM production_start_authorizations")).rows[0].n,0);
 const actor={actorId:PILOT_FIXTURES.owner.id,correlationId:"85000000-0000-4000-8000-000000000003"};
 const start=new PostgresProductionStartRepository(pool);
 for(const reference of [{profileId:v2.profileId,profileVersion:"missing",contentHash:v2.contentHash},{profileId:v2.profileId,profileVersion:"2",contentHash:"0".repeat(64)}])await assert.rejects(start.authorize({...source,thumbnailPresentationProfile:reference},actor),(error:unknown)=>error instanceof DomainError&&error.code==="PRODUCTION_START_NOT_ALLOWED");
 assert.equal((await pool.query("SELECT count(*)::int n FROM production_start_authorizations")).rows[0].n,0);
 const command={...source,thumbnailPresentationProfile:{profileId:v2.profileId,profileVersion:"2",contentHash:v2.contentHash}};
 await pool.query("UPDATE channel_profiles SET production_start_paused_at=now() WHERE id=$1",[command.channelProfileId]);
 try {
  await assert.rejects(start.authorize(command,actor),(error:unknown)=>error instanceof DomainError&&error.code==="PRODUCTION_START_NOT_ALLOWED");
 } finally {
  await pool.query("UPDATE channel_profiles SET production_start_paused_at=NULL WHERE id=$1",[command.channelProfileId]);
 }
 assert.equal((await start.authorize(command,actor)).status,"AUTHORIZED");
 const admissionQuery={kickoffReceiptId:receiptId,workflow:{definitionId:PRE_S11_WORKFLOW_DEFINITION_ID,key:youtubeLongformPreS11WorkflowV2.key,version:youtubeLongformPreS11WorkflowV2.versionNumber,contentHash:computeWorkflowContentHash(youtubeLongformPreS11WorkflowV2.graph),graph:youtubeLongformPreS11WorkflowV2.graph},scriptPrompt:{key:"script.youtube-long.fr",version:6}};
 const admissionReader=new PostgresProductionAdmissionAuthorityReader(pool);
 assert.deepEqual((await admissionReader.load(admissionQuery))!.presentationProfiles.map(p=>p.rightsUseContext.territory),["FR"]);
 const bootstrap=new BootstrapPreS11Production(new PostgresProductionBootstrapRepository(pool),allowAdmission);
 const result=await bootstrap.execute({kickoffReceiptId:receiptId});
 const scope={workspaceId:PILOT_FIXTURES.workspace.id,channelProfileId:PILOT_FIXTURES.channelProfile.id,productionRunId:result.productionRunId};
 assert.deepEqual(await profiles.findForProduction(scope),v2);
 await profiles.provision(make("3"));
 assert.deepEqual((await admissionReader.load(admissionQuery))!.presentationProfiles.map(p=>p.rightsUseContext.territory),["FR"]);
 assert.equal((await bootstrap.execute({kickoffReceiptId:receiptId})).productionRunId,result.productionRunId);
 assert.deepEqual(await profiles.findForProduction(scope),v2);
 assert.equal((await start.authorize(command,actor)).status,"EXISTING");
 await assert.rejects(start.authorize({...command,thumbnailPresentationProfile:{profileId:v1.profileId,profileVersion:"1",contentHash:v1.contentHash}},actor));
 await assert.rejects(pool.query("UPDATE production_runs SET thumbnail_presentation_profile_hash=$2 WHERE id=$1",[result.productionRunId,v1.contentHash]),/immutable/u);
});

test("an unadmitted nested channel voice cannot authorize or start a new production", async () => {
  const receiptId = await resetFixture(false);
  const { PostgresProductionStartRepository } = await import("../src/index.js");
  const { piperSiwisQualificationV1 } = await import("@mediapilot/application");
  const command = await authorizeProductionStartFixture(pool, receiptId, false);
  const profile = await new PostgresThumbnailPresentationProfileRepository(pool).provision(
    createThumbnailPresentationProfileV1({
      workspaceId: command.workspaceId, channelProfileId: command.channelProfileId,
      profileId: "voice-admission-start-test", profileVersion: "1", status: "PUBLISHED",
      foreground: "#ffffff", background: "#111827", titleSource: "APPROVED_STORY_TITLE",
      rightsUseContext: { platform: "YOUTUBE", territory: "EU", transformations: [], attributionApplied: true },
      publishedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  const startCommand = { ...command, thumbnailPresentationProfile: {
    profileId: profile.profileId, profileVersion: profile.profileVersion, contentHash: profile.contentHash,
  } };
  const actor = { actorId: PILOT_FIXTURES.owner.id, correlationId: "85000000-0000-4000-8000-000000000003" };
  const start = new PostgresProductionStartRepository(pool);
  const bootstrap = new BootstrapPreS11Production(new PostgresProductionBootstrapRepository(pool), allowAdmission);
  const notAllowed = (error: unknown) => error instanceof DomainError && error.code === "PRODUCTION_START_NOT_ALLOWED";
  const setVoice = (voiceProfileKey: unknown) => pool.query(
    "UPDATE channel_profiles SET provisioning_settings=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [command.workspaceId, command.channelProfileId, JSON.stringify({
      schemaVersion: "channel-provisioning-draft.v1", proposedHandle: "@test", description: "Test",
      expectedYoutubeChannelId: null, settings: { voiceProfileKey },
    })],
  );

  try {
    await setVoice("piper-siwis-fr-v1");
    await assert.rejects(start.authorize(startCommand, actor), notAllowed);
    await setVoice(null);
    await assert.rejects(start.authorize(startCommand, actor), notAllowed);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM production_start_authorizations WHERE kickoff_receipt_id=$1", [receiptId])).rows[0].count, 0);

    await setVoice("french-mvp-v1");
    await assert.rejects(start.authorize({ ...startCommand, voiceQualification: piperSiwisQualificationV1 }, actor), notAllowed);
    assert.equal((await start.authorize(startCommand, actor)).status, "AUTHORIZED");
    await setVoice("piper-siwis-fr-v1");
    await assert.rejects(bootstrap.execute({ kickoffReceiptId: receiptId }), notAllowed);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM production_runs WHERE kickoff_receipt_id=$1", [receiptId])).rows[0].count, 0);

    await setVoice("french-mvp-v1");
    const first = await bootstrap.execute({ kickoffReceiptId: receiptId });
    await setVoice("piper-siwis-fr-v1");
    assert.equal((await start.authorize(startCommand, actor)).status, "EXISTING");
    assert.equal((await bootstrap.execute({ kickoffReceiptId: receiptId })).productionRunId, first.productionRunId);
  } finally {
    await pool.query("UPDATE channel_profiles SET provisioning_settings=NULL WHERE workspace_id=$1 AND id=$2", [command.workspaceId, command.channelProfileId]);
  }
});

for (const provider of ["PIPER", "SUPERTONIC"] as const) test(provider + " qualification and its one unbilled native receipt follow the exact OWNER start and production", async () => {
  const isPiper = provider === "PIPER";
  const receiptId = await resetFixture(false);
  const { PostgresProductionStartRepository, PostgresAudioMasterRepository, PostgresCockpitRepository, PostgresEditorialDossierRepository,
    PostgresPiperProviderRunRepository, PostgresNativeVoiceProviderRunRepository, nativeSupertonicProviderName,
    PostgresProductionTTSProviderRunReader, PostgresStepJobReconciliationRepository, publishYoutubeLongformS11PrivateWorkflowV1,
    readNativeProductionStartQualification, readPiperProductionStartQualification } = await import("../src/index.js");
  const { BootstrapS11PrivateProduction, S11_UPLOAD_WORKFLOW_AUTHORITY_V2, createAudioMasterGenerationKey,
    createVoiceSynthesisRequest, piperSiwisAudioMasterVoiceConfigV1, piperSiwisQualificationV1,
    supertonicF1AudioMasterVoiceConfigV1, supertonicF1QualificationV1,
    toVoiceSynthesisConfig } = await import("@mediapilot/application");
  const storyboardJson = JSON.stringify({ assets: [{ id: "example", imageSHA256: "a".repeat(64) }],
    units: [{ narration: "Narration.", startMs: 0, endMs: 1000, layout: "SUCCESSIVE_SHOTS", manufactureDisclaimer: null,
      shots: [{ assetId: "example", imageSHA256: "a".repeat(64), startMs: 0, endMs: 1000, durationMs: 1000,
        cropNormalizedXYWH: [0, 0, 1, 1], scaleLabel: null }] }],
  });
  const prompt = await publishScriptPromptV6(pool, { workspaceId: PILOT_FIXTURES.workspace.id, publishedBy: PILOT_FIXTURES.owner.id });
  const command = await authorizeProductionStartFixture(pool, receiptId, false, prompt.version.id, undefined, storyboardJson);
  const profile = await new PostgresThumbnailPresentationProfileRepository(pool).provision(
    createThumbnailPresentationProfileV1({
      workspaceId: command.workspaceId, channelProfileId: command.channelProfileId,
      profileId: "piper-qualification-start-test", profileVersion: "1", status: "PUBLISHED",
      foreground: "#ffffff", background: "#111827", titleSource: "APPROVED_STORY_TITLE",
      rightsUseContext: { platform: "YOUTUBE", territory: "EU", transformations: [], attributionApplied: true },
      publishedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  const selection = isPiper ? piperSiwisQualificationV1 : supertonicF1QualificationV1;
  const startCommand = { ...command, voiceQualification: selection, thumbnailPresentationProfile: {
    profileId: profile.profileId, profileVersion: profile.profileVersion, contentHash: profile.contentHash,
  } };
  const actor = { actorId: PILOT_FIXTURES.owner.id, correlationId: "85000000-0000-4000-8000-000000000003" };
  const start = new PostgresProductionStartRepository(pool, !isPiper);
  const setVoice = (voiceProfileKey: string) => pool.query(
    "UPDATE channel_profiles SET provisioning_settings=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [command.workspaceId, command.channelProfileId, JSON.stringify({
      schemaVersion: "channel-provisioning-draft.v1", proposedHandle: "@test", description: "Test",
      expectedYoutubeChannelId: null, settings: { voiceProfileKey },
    })],
  );
  try {
    await setVoice(selection.profileKey);
    const cockpit = new PostgresCockpitRepository(pool, !isPiper);
    const cockpitInput = () => cockpit.editorialInputs(command.workspaceId, command.storyId, command.editorialDossierContentHash);
    if (isPiper) {
      assert.deepEqual((await cockpitInput())?.voiceQualification, piperSiwisQualificationV1);
    } else {
      const disabled = await new PostgresCockpitRepository(pool).editorialInputs(command.workspaceId, command.storyId, command.editorialDossierContentHash);
      assert.equal(disabled?.supertonicRuntimeEnabled, false);
      assert.equal(disabled?.supertonicVoiceQualification, undefined);
      assert.deepEqual((await cockpitInput())?.supertonicVoiceQualification, supertonicF1QualificationV1);
      await assert.rejects(new PostgresProductionStartRepository(pool).authorize(startCommand, actor), { code: "PRODUCTION_START_NOT_ALLOWED" });
      await assert.rejects(start.authorize({ ...startCommand, voiceQualification: piperSiwisQualificationV1 }, actor),
        { code: "PRODUCTION_START_NOT_ALLOWED" });
    }
    assert.equal((await start.authorize(startCommand, actor)).status, "AUTHORIZED");
    const stored = await pool.query("SELECT evidence,authorization_hash FROM production_start_authorizations WHERE kickoff_receipt_id=$1", [receiptId]);
    assert.deepEqual(stored.rows[0].evidence.command.voiceQualification, selection);

    await setVoice("french-mvp-v1");
    assert.equal((await cockpit.editorialInputs(command.workspaceId, command.storyId, command.editorialDossierContentHash))?.voiceQualification, undefined);
    const bootstrap = new BootstrapPreS11Production(new PostgresProductionBootstrapRepository(pool), allowAdmission);
    const result = await bootstrap.execute({ kickoffReceiptId: receiptId });
    const scope = { workspaceId: command.workspaceId, channelProfileId: command.channelProfileId, productionRunId: result.productionRunId };
    assert.deepEqual(await readNativeProductionStartQualification(pool, scope), {
      ...selection, productionRunId: result.productionRunId, startAuthorizationHash: stored.rows[0].authorization_hash,
    });
    assert.equal(await readNativeProductionStartQualification(pool, { ...scope, workspaceId: randomUUID() }), null);
    assert.equal(await readNativeProductionStartQualification(pool, { ...scope, productionRunId: randomUUID() }), null);
    const dossier = (await pool.query("SELECT dossier FROM editorial_dossiers WHERE content_hash=$1", [command.editorialDossierContentHash])).rows[0].dossier;
    const dossiers = new PostgresEditorialDossierRepository(pool);
    const claimId = await dossiers.claim({ target: dossier.target, route: "IMPORT", reason: "PRIORITY_PRESENT", maximumMinor: 0, currency: "USD", contentHash: dossier.contentHash });
    const editorialRun = await dossiers.recordImport(dossier.target, dossier, claimId);
    const scriptVersionId = randomUUID();
    const fixture = await pool.connect();
    try {
      await fixture.query("BEGIN");
      await fixture.query("SET LOCAL session_replication_role=replica");
      await fixture.query(`INSERT INTO script_versions
        (id,story_id,version_number,format_key,prompt_version_id,provider_run_id,language,story_version,facts_version,
        output_schema_id,input_hash,output_hash,structured_output,title_candidate,script_text,word_count,estimated_duration_ms,
        fact_map,status,approved_by,approved_at) VALUES ($1,$2,1,'YOUTUBE_LONG',$3,$4,'fr',$5,$6,
        'mediapilot://prompts/script/output/v1',$7,$8,'{}','Fixt.','Narration.',1,1000,'{}','APPROVED',$9,now())`,
      [scriptVersionId, result.storyId, prompt.version.id, editorialRun, command.expectedStoryVersion,
        command.expectedFactsVersion, dossier.target.inputHash, "d".repeat(64), actor.actorId]);
      const approval = { schemaVersion: "script-review-decision.v1", decisionId: randomUUID(), workspaceId: scope.workspaceId,
        scriptVersionId, reviewerId: actor.actorId, decision: "APPROVE", reason: "Disposable script review", correlationId: result.correlationId };
      await fixture.query(`INSERT INTO script_review_decisions(id,workspace_id,script_version_id,reviewer_id,decision,reason,correlation_id,decision_snapshot)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`, [approval.decisionId, scope.workspaceId, scriptVersionId, actor.actorId,
        approval.decision, approval.reason, approval.correlationId, JSON.stringify(approval)]);
      await fixture.query("COMMIT");
    } finally { fixture.release(); }
    const voiceStep = (await pool.query("SELECT id FROM step_runs WHERE workflow_run_id=$1 AND step_key='media.generate_voice'", [result.workflowRunId])).rows[0];
    const config = isPiper ? piperSiwisAudioMasterVoiceConfigV1 : supertonicF1AudioMasterVoiceConfigV1;
    const content = '<speak><mark name="fixture"/>Narration.</speak>';
    const ssmlHash = createHash("sha256").update(content).digest("hex");
    const audio = new PostgresAudioMasterRepository(pool);
    const acquired = await audio.acquire({ id: randomUUID(), ...scope, workflowRunId: result.workflowRunId, stepRunId: voiceStep.id, scriptVersionId,
      generationKey: createAudioMasterGenerationKey({ scriptVersionId, voiceConfigVersion: config.version, ssmlHash, productionRunId: scope.productionRunId }),
      voiceConfigVersion: config.version, voiceConfigContentHash: config.contentHash, voiceProfileKey: config.profileKey,
      ssmlBuilderVersion: "audio-master-ssml-v2", ssmlHash, inputCharacters: content.length, leaseOwner: "test-piper-worker",
      leaseDurationMs: 180_000, correlationId: result.correlationId, attemptNumber: 1, now: new Date(),
    });
    assert.equal(acquired.outcome, "ACQUIRED");
    const request = createVoiceSynthesisRequest({ input: { kind: "SSML", content }, config: toVoiceSynthesisConfig(config),
      limits: { maxInputCharacters: 5000, maxAudioBytes: 100000, timeoutMs: 10000, attemptNumber: 1, maxAttempts: 1 },
      trace: { operationName: "media.generate_voice", correlationId: result.correlationId, inputHash: ssmlHash,
        scriptVersionId, voiceConfigVersion: config.version, productionRunId: scope.productionRunId },
    });
    const native = isPiper ? new PostgresPiperProviderRunRepository(pool) : new PostgresNativeVoiceProviderRunRepository(pool, nativeSupertonicProviderName);
    await assert.rejects(native.start({ ...scope, channelProfileId: randomUUID() }, request), { code: provider + "_QUALIFICATION_REQUIRED" });
    const attempts = await Promise.allSettled([native.start(scope, request), native.start(scope, request)]);
    const dispatch = attempts.find(attempt => attempt.status === "fulfilled");
    assert.ok(dispatch && dispatch.status === "fulfilled");
    assert.equal(attempts.filter(attempt => attempt.status === "fulfilled").length, 1);
    const wav = Buffer.alloc(4844);
    wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
    const observation = {
      audio: { bytes: wav, encoding: "WAV_PCM_S16LE" as const, sampleRateHertz: 24000, durationMs: 100 },
      timepoints: [{ markName: "fixture", timeMs: 0 }], usage: { inputCharacters: request.inputCharacters, billableCharacters: 0 }, metadata: { provider },
    };
    const checkpoint = {
      objectKey: `workspaces/${scope.workspaceId}/productions/${scope.productionRunId}/native-voice-checkpoints/${dispatch.value}.wav`,
      sizeBytes: wav.length, sha256: createHash("sha256").update(wav).digest("hex"),
    };
    const completed = { result: observation, ...(!isPiper ? { checkpoint } : {}) };
    await assert.rejects(native.finish({ ...scope, channelProfileId: randomUUID() }, dispatch.value, completed), /diverges/);
    const reconciliation = new PostgresStepJobReconciliationRepository(pool);
    const replayId = randomUUID();
    const reconciliationInput = { workspaceId:scope.workspaceId, workflowRunId:result.workflowRunId, stepRunId:voiceStep.id,
      jobAttemptId:replayId,reconciledBy:actor.actorId,correlationId:result.correlationId,
      reason:"Reprendre la narration de ce reçu exact." };
    const generationLeaseExpiry = acquired.generation.leaseExpiresAt;
    assert.ok(generationLeaseExpiry);
    const beforeGenerationLeaseExpiry = { ...reconciliationInput,now:new Date(generationLeaseExpiry.getTime()-1_000) };
    if (!isPiper) {
      await assert.rejects(native.finish(scope, dispatch.value, { result: { ...observation, metadata: { provider: "PIPER" } } }),
        { code: "SUPERTONIC_RECEIPT_INVALID" });
      await assert.rejects(native.finish(scope, dispatch.value, { result: observation }), { code: "SUPERTONIC_CHECKPOINT_REQUIRED" });
      const { JobIdentityV1 } = await import("@mediapilot/domain");
      const queueName = "mediapilot-steps", jobType = "media.generate_voice", attemptNumber = 1;
      const idempotencyKey = "supertonic-checkpoint:" + voiceStep.id;
      const jobId = JobIdentityV1.derive({ queueName,jobType,stepRunId:voiceStep.id,idempotencyKey,attemptNumber });
      const payload = { contractVersion:1,jobType,stepKey:jobType,workspaceId:scope.workspaceId,workflowRunId:result.workflowRunId,
        stepRunId:voiceStep.id,resourceId:result.storyId,attemptNumber,correlationId:result.correlationId,idempotencyKey,jobId };
      const interrupted = await pool.connect();
      try {
        await interrupted.query("BEGIN");
        const queued = await interrupted.query(`UPDATE step_runs SET status='QUEUED'
          WHERE workflow_run_id=$1 AND step_key IN ('review.script','media.generate_voice') AND status='BLOCKED'`, [result.workflowRunId]);
        assert.equal(queued.rowCount,2);
        const started = await interrupted.query<{ key: string; leaseExpiresAt: Date }>(`UPDATE step_runs SET status='RUNNING',
          attempt_count=attempt_count+1,started_at=now(),lease_owner='interrupted-voice-worker',lease_expires_at=now()+interval '1 minute'
          WHERE workflow_run_id=$1 AND step_key IN ('review.script','media.generate_voice') AND status='QUEUED'
          RETURNING step_key AS key,lease_expires_at AS "leaseExpiresAt"`,[result.workflowRunId]);
        assert.equal(started.rowCount,2);
        const voiceLease = started.rows.find(step=>step.key==="media.generate_voice")?.leaseExpiresAt;
        assert.ok(voiceLease && voiceLease < beforeGenerationLeaseExpiry.now);
        const reviewed = await interrupted.query(`UPDATE step_runs SET status='SUCCEEDED',output_ref=jsonb_build_object('scriptVersionId',$2::text),
          finished_at=now(),lease_owner=NULL,lease_expires_at=NULL
          WHERE workflow_run_id=$1 AND step_key='review.script'`, [result.workflowRunId,scriptVersionId]);
        assert.equal(reviewed.rowCount,1);
        await interrupted.query(`INSERT INTO job_attempts(id,step_run_id,job_id,queue_name,attempt_number,worker_id,status,started_at,recovery_policy,job_payload)
          VALUES($1,$2,$3,$4,1,'interrupted-voice-worker','ACTIVE',now(),'RECONCILE_BEFORE_REPLAY',$5)`,
        [replayId,voiceStep.id,jobId,queueName,payload]);
        await interrupted.query("COMMIT");
      } catch (error) {
        await interrupted.query("ROLLBACK");
        throw error;
      } finally { interrupted.release(); }
      assert.equal((await reconciliation.reconcile(beforeGenerationLeaseExpiry)).outcome, "EXTERNAL_RECONCILIATION_REQUIRED");
    }
    await native.finish(scope, dispatch.value, completed);
    const consumed = (await pool.query(`SELECT billable_characters::int AS billable, cost_estimate_minor::int AS cost,
      local_audio_sha256 AS sha256, local_audio_duration_ms::int AS duration, latency_ms::int AS latency FROM provider_runs WHERE id=$1`,
    [dispatch.value])).rows[0];
    assert.deepEqual(consumed, { billable: 0, cost: 0, sha256: createHash("sha256").update(wav).digest("hex"), duration: 100, latency: consumed.latency });
    assert.ok(consumed.latency >= 0);
    await native.finish(scope, dispatch.value, completed);
    const different = Buffer.from(wav);
    different.writeInt16LE(14, 44);
    const differentCheckpoint = { ...checkpoint, sha256:createHash("sha256").update(different).digest("hex") };
    await assert.rejects(native.finish(scope, dispatch.value, { result: { ...observation, audio: { ...observation.audio, bytes: different } },
      ...(!isPiper ? { checkpoint: differentCheckpoint } : {}) }), /diverges/);
    const providers = await new PostgresProductionTTSProviderRunReader(pool).findForVoice({ ...scope, correlationId: result.correlationId, scriptVersionId });
    assert.equal(providers.length, 1);
    assert.equal(providers[0]?.winnerProviderRunId, dispatch.value);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM tts_quota_allocations WHERE provider_run_id=$1", [dispatch.value])).rows[0].count, 0);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM cost_ledger_entries WHERE provider_run_id=$1", [dispatch.value])).rows[0].count, 0);
    if (!isPiper) {
      assert.equal((await reconciliation.reconcile(beforeGenerationLeaseExpiry)).outcome, "EXTERNAL_RECONCILIATION_REQUIRED");
      assert.deepEqual(await native.readSupertonicCheckpoint(scope, dispatch.value, request),
        { ...checkpoint, durationMs:100, timepoints:observation.timepoints });
      const afterGenerationLeaseExpiry = { ...reconciliationInput, now:new Date(generationLeaseExpiry.getTime()+1_000) };
      const resumed = await reconciliation.reconcile(afterGenerationLeaseExpiry);
      assert.equal(resumed.outcome, "AUTHORIZED");
      if (resumed.outcome !== "AUTHORIZED") assert.fail("Expected same-attempt native checkpoint recovery");
      assert.equal(resumed.value.outcome, "REUSABLE_SUCCESS");
      const [replay] = await new PostgresProductionTTSProviderRunReader(pool).findForVoice({
        ...scope,correlationId:result.correlationId,scriptVersionId,replayJobAttemptId:replayId,
      });
      assert.equal(replay?.reconciledSupertonicReceiptId, dispatch.value);
      assert.equal((await reconciliation.reconcile(afterGenerationLeaseExpiry)).outcome, "AUTHORIZED");
      assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0079_academy_isolated_business_demo");
      assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0078_academy_collective_exam_admission");
      assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0077_academy_audiovisual_exam_admission");
      assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0076_academy_vps_attestation_provider");
      assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0075_academy_official_exam_admission");
      assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0074_academy_codex_verified_admission");
      assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0069_specialist_workflow_scope");
      await assert.rejects(runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" }), /refuses to remove frozen Supertonic authority or consumption receipts/);
      assert.deepEqual((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "up" })).applied, ["0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
      return;
    }
    assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0079_academy_isolated_business_demo");
    assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0078_academy_collective_exam_admission");
    assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0077_academy_audiovisual_exam_admission");
    assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0076_academy_vps_attestation_provider");
    assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0075_academy_official_exam_admission");
    assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0074_academy_codex_verified_admission");
    assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0069_specialist_workflow_scope");
    try {
      assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0068_supertonic_f1_voice_receipts");
      await assert.rejects(runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" }), /refuses to remove frozen Piper authority or consumption receipts/);
    } finally {
      assert.deepEqual((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "up" })).applied, ["0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
    }

    await setVoice("piper-siwis-fr-v1");
    await stageScriptReviewFixture(result.workflowRunId, { scriptVersionId, outputHash: "d".repeat(64) }, false);
    await dossiers.finish(claimId, scriptVersionId, dossier);
    const successorCommand = { ...startCommand, commandId: randomUUID(), previousKickoffReceiptId: receiptId };
    const successorInput = () => cockpit.editorialInputs(command.workspaceId, command.storyId, command.editorialDossierContentHash);
    assert.equal((await successorInput())?.piperSuccessor, undefined);
    await assert.rejects(start.authorize(successorCommand, actor), { code: "PRODUCTION_START_NOT_ALLOWED" });

    // Model a stopped worker in the disposable DB. The authorization below goes through the normal guarded path.
    const interrupted = await pool.connect();
    try {
      await interrupted.query("BEGIN");
      await interrupted.query("SET LOCAL session_replication_role=replica");
      await interrupted.query("UPDATE step_runs SET status='FAILED',error_code='VOICE_PROVIDER_RECONCILIATION_REQUIRED',finished_at=now() WHERE id=$1", [voiceStep.id]);
      await interrupted.query("COMMIT");
    } catch (error) { await interrupted.query("ROLLBACK"); throw error; } finally { interrupted.release(); }
    assert.equal((await successorInput())?.piperSuccessor, undefined);
    await pool.query("UPDATE audio_master_generations SET lease_expires_at=clock_timestamp() WHERE id=$1", [acquired.generation.id]);
    assert.deepEqual((await successorInput())?.piperSuccessor, {
      productionRunId: scope.productionRunId, kickoffReceiptId: receiptId, storyboardHash: startCommand.storyboardHash,
      storyboardJson, thumbnailPresentationProfile: startCommand.thumbnailPresentationProfile,
    });
    await assert.rejects(start.authorize({ ...successorCommand, thumbnailPresentationProfile: {
      ...startCommand.thumbnailPresentationProfile, contentHash: "0".repeat(64),
    } }, actor), { code: "PRODUCTION_START_NOT_ALLOWED" });
    const successor = await start.authorize(successorCommand, actor);
    assert.equal(successor.status, "AUTHORIZED");
    assert.equal((await start.authorize(successorCommand, actor)).status, "EXISTING");
    assert.equal((await successorInput())?.piperSuccessor, undefined);
    const superseded = (await pool.query("SELECT status,invalid_code,provider_run_id FROM audio_master_generations WHERE id=$1", [acquired.generation.id])).rows[0];
    assert.deepEqual(superseded, { status: "INVALID", invalid_code: "PIPER_SUPERSEDED_BY_OWNER", provider_run_id: dispatch.value });
    await publishYoutubeLongformS11PrivateWorkflowV1(pool, 2);
    const next = await new BootstrapS11PrivateProduction(new PostgresProductionBootstrapRepository(pool), allowAdmission, undefined,
      S11_UPLOAD_WORKFLOW_AUTHORITY_V2).execute({ kickoffReceiptId: successor.kickoffReceiptId });
    assert.notEqual(next.productionRunId, scope.productionRunId);
    assert.equal(next.correlationId, result.correlationId);
    assert.equal((await readPiperProductionStartQualification(pool, { ...scope, productionRunId: next.productionRunId }))?.use, "INTERNAL_QUALIFICATION");
    assert.equal(next.stepRuns.find(step => step.stepKey === "platform.upload")?.status, "BLOCKED");
  } finally {
    await pool.query("UPDATE channel_profiles SET provisioning_settings=NULL WHERE workspace_id=$1 AND id=$2", [command.workspaceId, command.channelProfileId]);
  }
});

test("legacy start authorization without a thumbnail reference remains byte-for-byte replayable",async()=>{
 const receiptId=await resetFixture(false);
 const {PostgresProductionStartRepository}=await import("../src/index.js");
 const command=await authorizeProductionStartFixture(pool,receiptId,false);
 const actor={actorId:PILOT_FIXTURES.owner.id,correlationId:"85000000-0000-4000-8000-000000000003"};
 const evidence={schemaVersion:"production-start.v1",command,actorId:actor.actorId,correlationId:actor.correlationId,kickoffReceiptId:receiptId,authorizedAt:"2026-11-05T00:00:00.000Z"};
 // Explicit pre-0056 stored fixture; no current authorize command may create this shape.
 const {canonicalizeJsonValue}=await import("@mediapilot/application");
 const hash=createHash("sha256").update(canonicalizeJsonValue(evidence)).digest("hex");
 await pool.query("INSERT INTO production_start_authorizations(kickoff_receipt_id,command_id,authorized_by,authorized_at,authorization_hash,evidence)VALUES($1,$2,$3,$4,$5,$6::jsonb)",[receiptId,command.commandId,actor.actorId,evidence.authorizedAt,hash,JSON.stringify(evidence)]);
 const before=(await pool.query("SELECT to_jsonb(a) AS value FROM production_start_authorizations a WHERE kickoff_receipt_id=$1",[receiptId])).rows[0].value;
 assert.equal((await new PostgresProductionStartRepository(pool).authorize(command,actor)).status,"EXISTING");
 assert.deepEqual((await pool.query("SELECT to_jsonb(a) AS value FROM production_start_authorizations a WHERE kickoff_receipt_id=$1",[receiptId])).rows[0].value,before);
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0079_academy_isolated_business_demo");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0078_academy_collective_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0077_academy_audiovisual_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0076_academy_vps_attestation_provider");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0075_academy_official_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0074_academy_codex_verified_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0069_specialist_workflow_scope");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0068_supertonic_f1_voice_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0063z_piper_internal_voice_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0063_channel_private_test_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0061_channel_provisioning_drafts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0060_cockpit_browser_auth");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0059_youtube_oauth_audit_expiry");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0058_editorial_dossier_revisions");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0057_production_start_successors");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0056_thumbnail_profile_versions");
 await assert.rejects(runMigrations({connectionString:requiredDatabaseUrl,direction:"down"}),/production start evidence/);
 assert.deepEqual((await pool.query("SELECT to_jsonb(a) AS value FROM production_start_authorizations a WHERE kickoff_receipt_id=$1",[receiptId])).rows[0].value,before);
 assert.deepEqual((await runMigrations({connectionString:requiredDatabaseUrl,direction:"up"})).applied,["0056_thumbnail_profile_versions","0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
});
