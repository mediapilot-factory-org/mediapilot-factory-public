import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import {
  AdmitDirectImagePublicationV1,
  DirectImageProvisioningError,
  InspectDirectImageQuarantineBatch,
  ProductionResolveAssetsStepHandler,
  ProvisionDirectImageRightsCatalogV1,
  QuarantineDirectImage,
  type ApprovedStoryAuthorityResolver,
  type ProductionApprovedScriptAuthority,
  type ProductionObjectStorage,
  type ResolvedAssetsOutputV1,
  type StepHandlerInput,
} from "@mediapilot/application";
import {
  PILOT_FIXTURES,
  PostgresAssetCatalogRepository,
  PostgresAssetGcRepository,
  PostgresDirectImageQuarantineRepository,
  createDatabasePool,
  seedPilotProfile,
} from "@mediapilot/db";
import {
  S3ProductionObjectStorage,
  createS3ProductionObjectStorageConfig,
} from "@mediapilot/object-storage-s3";
import { inspectDirectImageStructureV1 } from "@mediapilot/video-ffmpeg";

import { runMigrations } from "../../../../packages/db/src/migrations/migration-runner.js";
import {
  assertSafeS3IntegrationEnvironment,
  ensureTestBucketFromEnvironment,
} from "../../../../packages/object-storage-s3/tests/s3-integration-harness.js";

import { waitForPostgresFixtureDisconnect } from "../postgres-fixture-cleanup.js";

const enabled = process.env.MEDIAPILOT_DB_TESTS === "1" &&
  process.env.MEDIAPILOT_DB_SEED === "1" &&
  process.env.MEDIAPILOT_S3_INTEGRATION_TESTS === "1";

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is required for disposable 019B2 integration.`);
  return value;
}

test("019B1 S3+GC authority provisions Rights and ORIGINAL in PostgreSQL/MinIO and the real handler selects it", { skip: !enabled }, async () => {
  const sourceUrl = new URL(required("DATABASE_URL"));
  assert.ok(sourceUrl.pathname.endsWith("_test"));
  assert.notEqual(process.env.NODE_ENV, "production");
  const databaseName = `s10bis019b2_${randomUUID().replaceAll("-", "")}_test`;
  assert.match(databaseName, /^s10bis019b2_[0-9a-f]{32}_test$/u);
  const adminUrl = new URL(sourceUrl);
  adminUrl.pathname = "/postgres";
  const admin = createDatabasePool({ connectionString: adminUrl.toString(), maxConnections: 1 });
  const testUrl = new URL(sourceUrl);
  testUrl.pathname = `/${databaseName}`;
  const connectionString = testUrl.toString();
  const createdKeys = new Set<string>();
  let pool: ReturnType<typeof createDatabasePool> | undefined;
  let storage: S3ProductionObjectStorage | undefined;
  let createdDatabase = false;

  try {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    createdDatabase = true;
    await runMigrations({ connectionString, direction: "up" });
    await seedPilotProfile({ connectionString });
    pool = createDatabasePool({ connectionString, maxConnections: 4 });
    const safeS3 = assertSafeS3IntegrationEnvironment(process.env);
    await ensureTestBucketFromEnvironment(process.env);
    storage = new S3ProductionObjectStorage({
      config: createS3ProductionObjectStorageConfig({
        endpoint: safeS3.endpoint,
        region: required("MEDIAPILOT_S3_REGION"),
        bucket: safeS3.bucket,
        accessKeyId: required("MEDIAPILOT_S3_ACCESS_KEY_ID"),
        secretAccessKey: required("MEDIAPILOT_S3_SECRET_ACCESS_KEY"),
        forcePathStyle: process.env.MEDIAPILOT_S3_FORCE_PATH_STYLE === "1",
        keyPrefix: `${safeS3.runtimeKeyPrefixRoot}/s10bis-019b2-${randomUUID()}`,
      }),
    });
    const realStorage = storage;
    const observedStorage: ProductionObjectStorage = {
      async putIfAbsent(input) {
        createdKeys.add(input.objectKey);
        return realStorage.putIfAbsent(input);
      },
      head: (key) => realStorage.head(key),
      download: (key) => realStorage.download(key),
      verifyObject: (input) => realStorage.verifyObject(input),
      delete: (key) => realStorage.delete(key),
    };
    const workspaceId = PILOT_FIXTURES.workspace.id;
    const channelProfileId = PILOT_FIXTURES.channelProfile.id;
    const ingestionId = "b2000000-0000-4000-8000-000000000001";
    const provisioningId = "b2000000-0000-4000-8000-000000000002";
    const correlationId = "b2000000-0000-4000-8000-000000000003";
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    const quarantineRepository = new PostgresDirectImageQuarantineRepository(pool);
    const quarantine = await new QuarantineDirectImage(
      quarantineRepository,
      observedStorage,
      () => new Date("2026-08-31T08:00:00.000Z"),
    ).execute({
      workspaceId,
      ingestionId,
      acquisitionKind: "USER_UPLOAD",
      actor: { type: "USER", id: "019b2-authorized-owner" },
      correlationId,
      bytes: png,
    });
    const inspection = await new InspectDirectImageQuarantineBatch(
      quarantineRepository,
      observedStorage,
      {
        async checkReadiness() {},
        async inspect(bytes) {
          assert.deepEqual(Buffer.from(bytes), png);
          const structure = inspectDirectImageStructureV1(bytes);
          assert.equal(structure.parserStatus, "VALID");
          // The scanner is the controlled trusted boundary for this B2 test;
          // B1's scanner/runtime has its own security and decode tests.
          return {
            detectedMimeType: structure.mime,
            parserStatus: structure.parserStatus,
            dimensions: structure.dimensions,
            flags: {
              activeContentDetected: structure.active,
              archiveDetected: structure.archive,
              encryptedContentDetected: structure.encrypted,
              polyglotDetected: structure.polyglot,
              trailingDataDetected: structure.trailing,
            },
            malware: { status: "CLEAN" as const, engineVersion: "019b2-test-boundary", signaturesVersion: "019b2-test-signatures" },
            reasons: structure.reasons,
            inspectorVersion: "019b2-test-inspector-v1",
          };
        },
      },
      () => new Date("2026-08-31T08:01:00.000Z"),
    ).execute();
    assert.deepEqual(inspection.failures, []);
    const report = await quarantineRepository.findInspection({ workspaceId, ingestionId });
    assert.equal(report?.status, "PASSED");
    const registry = new PostgresAssetGcRepository(pool);
    const catalog = new PostgresAssetCatalogRepository(pool);
    const useContext = {
      platform: "YOUTUBE",
      territory: "FR",
      transformations: ["CROP", "SCALE"],
      attributionApplied: true,
    };
    let clockCalls = 0;
    const provision = new ProvisionDirectImageRightsCatalogV1(
      observedStorage,
      registry,
      catalog,
      useContext,
      () => { clockCalls += 1; return new Date("2026-08-31T09:00:00.000Z"); },
    );
    const request = {
      workspaceId,
      channelProfileId,
      ingestionId,
      provisioningId,
      actorId: "019b2-authorized-owner",
      correlationId,
      title: "Verified city visual",
      tags: ["city"],
      entities: ["fact-city"],
      author: "Real creator",
      rightsDeclaration: {
        basis: "UPLOADER_IS_RIGHTSHOLDER" as const,
        rightsHolder: "Real creator",
        authorizationReference: null,
        accepted: true as const,
        perpetual: true,
        validUntil: null,
        restrictions: [],
      },
      useContext: { ...useContext, transformations: ["SCALE", "CROP"] },
    };
    const first = await provision.execute(request);
    const replay = await provision.execute(request);
    assert.equal(first.outcome, "RECORDED");
    assert.equal(replay.outcome, "REPLAYED");
    assert.equal(replay.evidenceSha256, first.evidenceSha256);
    assert.equal(clockCalls, 1);
    const originalChunks: Buffer[] = [];
    for await (const chunk of await realStorage.download(first.originalObjectKey)) originalChunks.push(Buffer.from(chunk));
    assert.deepEqual(Buffer.concat(originalChunks), png);
    assert.equal((await realStorage.head(quarantine.receipt.quarantineObject.objectKey)).exists, true);
    const originalGc = await registry.findRegisteredObject({ workspaceId, objectId: `direct-image-original-${first.assetVersionId}` });
    const evidenceGc = await registry.findRegisteredObject({ workspaceId, objectId: `rights-evidence-${first.evidenceId}` });
    assert.equal(originalGc?.kind, "ORIGINAL");
    assert.equal(originalGc?.status, "ACTIVE");
    assert.equal(evidenceGc?.kind, "RIGHTS_EVIDENCE");
    assert.equal(evidenceGc?.status, "ACTIVE");
    assert.equal(evidenceGc?.sha256, first.evidenceSha256);
    const versions = await catalog.listKnownVersions({
      workspaceId,
      channelProfileId,
      rightsUseContext: request.useContext,
      maximumVersions: 10,
      maximumRightsDecisionsPerScope: 2,
    });
    assert.equal(versions.length, 1);
    assert.equal(versions[0]?.ingestionDecision?.schemaVersion, "direct-image-asset-ingestion-decision.v1");
    assert.equal(versions[0]?.rightsDecisions.length, 2);

    const workflowRunId = "b2000000-0000-4000-8000-000000000004";
    const productionRunId = "b2000000-0000-4000-8000-000000000005";
    const storyId = PILOT_FIXTURES.story.id;
    const approvedScript: ProductionApprovedScriptAuthority = {
      id: "b2000000-0000-4000-8000-000000000006",
      storyId,
      storyVersion: 1,
      factsVersion: 1,
      outputHash: "a".repeat(64),
      providerRunId: "019b2-test-script-provider",
      approvedBy: "019b2-authorized-owner",
      approvedAt: new Date("2026-08-31T09:30:00.000Z"),
      units: [{ id: "city-unit", position: 1, visualIntent: "City visual", factIds: ["fact-city"] }],
    };
    const resolver: ApprovedStoryAuthorityResolver = {
      async resolve() { throw new Error("Not used by resolve_assets."); },
      async resolveForStep() {
        return {
          runtime: {
            workflowRunId, productionRunId, workspaceId, storyId, correlationId,
            strategyVersionId: "019b2-test-strategy", templateVersionId: "019b2-test-template",
          },
          approved: { story: { channelProfileId }, strategy: {}, template: {} },
        } as Awaited<ReturnType<ApprovedStoryAuthorityResolver["resolveForStep"]>>;
      },
    };
    let snapshot: ResolvedAssetsOutputV1 | null = null;
    const handler = new ProductionResolveAssetsStepHandler(
      resolver,
      { findForWorkflow: async () => approvedScript },
      catalog,
      { findByStepRun: async () => snapshot, record: async (candidate) => { snapshot ??= candidate; return snapshot; } },
      { rightsUseContext: useContext, maximumCatalogVersions: 10 },
      () => new Date("2026-08-31T10:00:00.000Z"),
    );
    const stepInput: StepHandlerInput = {
      stepRun: {
        id: "b2000000-0000-4000-8000-000000000007",
        workflowRunId,
        stepKey: "media.resolve_assets",
        status: "RUNNING",
        attemptCount: 1,
        maxAttempts: 3,
        manualRetryCount: 0,
        manualRetry: false,
        leaseOwner: "019b2-test-worker",
        leaseExpiresAt: new Date("2026-08-31T10:01:00.000Z"),
        inputRef: {
          productionRunId, workspaceId, storyId, correlationId,
          frozenStrategyVersionId: "019b2-test-strategy", frozenTemplateVersionId: "019b2-test-template",
        },
        version: 1,
        jobAttemptId: "019b2-test-job-attempt",
      },
      signal: new AbortController().signal,
    };
    const selected = await handler.execute(stepInput);
    const output = selected.outputRef as unknown as ResolvedAssetsOutputV1;
    assert.equal(output.selections[0]?.outcome, "ASSET");
    assert.equal(output.selections[0]?.asset?.assetVersionId, first.assetVersionId);
    assert.equal(output.selections[0]?.asset?.assetSha256, createHash("sha256").update(png).digest("hex"));
    assert.equal(output.selections[0]?.searchAuthority?.rightsDecisionId, first.searchRightsDecisionId);
    assert.equal(output.selections[0]?.asset?.rightsDecisionId, first.renderPlanFreezeRightsDecisionId);
    assert.deepEqual((await handler.execute(stepInput)).outputRef, selected.outputRef);

    // Same installed use case against real PostgreSQL and disposable MinIO.
    // Publication is a new OWNER claim; the old FR SEARCH/freeze rows are untouched.
    let publicationAt = "2026-09-01T10:00:00.000Z";
    const publication = new AdmitDirectImagePublicationV1(observedStorage, registry, catalog, () => new Date(publicationAt));
    const publicationInput = {
      workspaceId, channelProfileId, ingestionId, provisioningId,
      admissionId: "b2000000-0000-4000-8000-000000000008",
      actorId: request.actorId, correlationId, assetVersionId: first.assetVersionId,
      assetSha256: createHash("sha256").update(png).digest("hex"), parentEvidenceSha256: first.evidenceSha256,
      rightsDeclaration: {
        basis: "LICENSE_COVERS_DECLARED_USE" as const, rightsHolder: "Test institution CC0",
        authorizationReference: "https://institution.example/exact-file — CC0 explicitly covers worldwide publication and the declared transformations",
        accepted: true as const, perpetual: false, validUntil: "2026-12-09T23:59:59.000Z", restrictions: [],
      },
      useContext: { ...useContext, territory: "WORLD" },
    };
    await pool.query(`
      CREATE FUNCTION test_publication_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action='DIRECT_IMAGE_PUBLICATION_ADMITTED' THEN RAISE EXCEPTION 'controlled audit failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_publication_audit_failure BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION test_publication_audit_failure();
    `);
    try {
      await assert.rejects(publication.execute(publicationInput),
        (error: unknown) => error instanceof DirectImageProvisioningError && error.code === "DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED");
      assert.equal(Number((await pool.query("SELECT count(*) FROM asset_catalog_rights_decisions WHERE use_purpose='PUBLICATION'")).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("SELECT count(*) FROM audit_logs WHERE action='DIRECT_IMAGE_PUBLICATION_ADMITTED'")).rows[0]!.count), 0);
    } finally {
      await pool.query("DROP TRIGGER test_publication_audit_failure ON audit_logs; DROP FUNCTION test_publication_audit_failure();");
    }
    publicationAt = "2026-09-01T10:01:00.000Z";
    const admissions = await Promise.all([
      publication.execute(publicationInput),
      publication.execute(publicationInput),
      publication.execute(publicationInput),
    ]);
    assert.deepEqual(admissions.map(a => a.outcome).sort(), ["RECORDED", "REPLAYED", "REPLAYED"]);
    assert.equal(new Set(admissions.map(a => a.publicationRightsDecisionHash)).size, 1);
    const pub = (await pool.query("SELECT decision_snapshot FROM asset_catalog_rights_decisions WHERE use_purpose='PUBLICATION'")).rows;
    assert.equal(pub.length, 1);
    assert.equal(pub[0]!.decision_snapshot.usePurpose, "PUBLICATION");
    assert.equal(pub[0]!.decision_snapshot.useContext.territory, "WORLD");
    assert.equal(pub[0]!.decision_snapshot.assetSha256, publicationInput.assetSha256);
    assert.equal(pub[0]!.decision_snapshot.decidedById, request.actorId);
    assert.equal(pub[0]!.decision_snapshot.evaluatedAt, "2026-09-01T10:00:00.000Z");
    const audits = (await pool.query("SELECT actor_type,actor_id,after_summary FROM audit_logs WHERE action='DIRECT_IMAGE_PUBLICATION_ADMITTED'")).rows;
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.actor_type, "USER");
    assert.equal(audits[0]!.actor_id, request.actorId);
    assert.equal(audits[0]!.after_summary.humanDecision.usePurpose, "PUBLICATION");
    assert.equal(audits[0]!.after_summary.parentEvidence.sha256, first.evidenceSha256);
    const publicationGc = await registry.findRegisteredObject({ workspaceId, objectId: admissions[0]!.evidenceId });
    assert.equal(publicationGc?.kind, "RIGHTS_EVIDENCE");
    assert.equal(publicationGc?.sha256, admissions[0]!.evidenceSha256);
    await assert.rejects(publication.execute({ ...publicationInput, rightsDeclaration: { ...publicationInput.rightsDeclaration, rightsHolder: "Changed" } }),
      (error: unknown) => error instanceof DirectImageProvisioningError && error.code === "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT");
    await assert.rejects(publication.execute({ ...publicationInput, assetSha256: "f".repeat(64) }));
    await assert.rejects(publication.execute({ ...publicationInput, parentEvidenceSha256: "e".repeat(64) }));
    // A frozen thumbnail context can have its own explicit PUBLICATION decision
    // without mutating that context or treating it as worldwide clearance.
    await assert.rejects(publication.execute({ ...publicationInput, useContext }),
      (error: unknown) => error instanceof DirectImageProvisioningError && error.code === "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT");
    const thumbnailScope = await publication.execute({
      ...publicationInput, admissionId: "b2000000-0000-4000-8000-000000000009", useContext,
    });
    assert.notEqual(thumbnailScope.publicationRightsDecisionId, admissions[0]!.publicationRightsDecisionId);
    const competing = [
      { ...publicationInput, admissionId: "b2000000-0000-4000-8000-000000000010", useContext: { ...useContext, territory: "DE" } },
      { ...publicationInput, admissionId: "b2000000-0000-4000-8000-000000000010", useContext: { ...useContext, territory: "NL" } },
    ];
    const competingResults = await Promise.allSettled(competing.map(input => publication.execute(input)));
    assert.equal(competingResults.filter(r => r.status === "fulfilled").length, 1);
    const losing = competingResults.findIndex(r => r.status === "rejected");
    assert.notEqual(losing, -1);
    assert.equal((await publication.execute({ ...competing[losing]!, admissionId: "b2000000-0000-4000-8000-000000000011" })).outcome, "RECORDED");

    const oldVersion = await catalog.findExactProvisionedVersion({ workspaceId, channelProfileId, assetVersionId: first.assetVersionId, useContext });
    assert.deepEqual(oldVersion?.rightsDecisions.map(d => d.decisionId).sort(), [first.searchRightsDecisionId, first.renderPlanFreezeRightsDecisionId].sort());
    assert.deepEqual((await handler.execute(stepInput)).outputRef, selected.outputRef);

  } finally {
    // Exact keys and this randomly named disposable database belong only to this test.
    if (storage !== undefined) for (const key of createdKeys) await storage.delete(key);
    await pool?.end();
    if (createdDatabase) {
      await waitForPostgresFixtureDisconnect(admin, databaseName);
      await admin.query(`DROP DATABASE "${databaseName}"`);
    }
    await admin.end();
  }
});
