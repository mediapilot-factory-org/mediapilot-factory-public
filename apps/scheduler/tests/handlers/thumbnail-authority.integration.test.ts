import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { Readable } from "node:stream";
import { PostgresStepWorkerRepository } from "@mediapilot/db";
import { ApproveStory, InspectDirectImageQuarantineBatch, ProvisionDirectImageRightsCatalogV1, ProvisionThumbnailAuthorityV1, QuarantineDirectImage, ReadProductionReviewEvidenceV1, ThumbnailExecutionAuthorityV1, ProductionObjectStorageThumbnailRenderer, createResolvedAssetsOutputV1, canonicalizeJsonValue, qualityControlPolicyAuthorityHash, type StepHandlerInput } from "@mediapilot/application";
import { createDatabasePool, PostgresApiActorRepository, PostgresAssetCatalogRepository, PostgresAssetGcRepository, PostgresAssetResolutionSnapshotRepository, PostgresDirectImageQuarantineRepository, PostgresPreThumbnailQualityEvidenceRepository, PostgresProductionReviewAuthorityReader, PostgresProductionReviewDecisionRepository, PostgresScriptReviewDecisionRepository, PostgresStoryRepository, PostgresThumbnailCandidateSetRepository, PostgresThumbnailPresentationProfileRepository, publishYoutubeLongformPreS11WorkflowV2 } from "@mediapilot/db";
import { createEditorialSourceReadinessV1, createTechnicalGateObservationsV1, evaluateEditorialQualityGateV1, evaluateRightsAutomationGateV1, evaluateTechnicalGatesV1, createThumbnailPresentationProfileV1, youtubeLongformPreS11WorkflowV2 } from "@mediapilot/domain";
import { S3ProductionObjectStorage, createS3ProductionObjectStorageConfig } from "@mediapilot/object-storage-s3";
import { ClamAvClient, FfmpegClamAvDirectImageInspector, PinnedVideoFfmpegDockerRunner, videoFfmpegDockerContainerNamePrefixes } from "@mediapilot/video-ffmpeg";
import { runMigrations } from "../../../../packages/db/src/migrations/migration-runner.js";
import { seedPilotProfile } from "../../../../packages/db/src/seed/seed-pilot-profile.js";
import { PILOT_FIXTURES } from "../../../../packages/db/src/seed/pilot-fixtures.js";
import { seedCurrentAuthorityPair } from "../../../../packages/db/tests/helpers/story-authority-fixture.js";
import { assertSafeS3IntegrationEnvironment, ensureTestBucketFromEnvironment } from "../../../../packages/object-storage-s3/tests/s3-integration-harness.js";
import { buildApp } from "../../../core-api/src/app.js";
import { createQcThumbnailProductionReviewHandlers } from "../../src/handlers/qc-thumbnail-production-review-handler-composition.js";

const enabled = process.env.MEDIAPILOT_019C_INTEGRATION_TESTS === "1";
const digest = (input: string) => createHash("sha256").update(input).digest("hex");

for (const physicalState of ["healthy", "missing", "corrupt"] as const) test(`019C real PostgreSQL/MinIO/Core/Scheduler: scanned B1 → B2 → authenticated C → freeze/SVG/candidates → private review read (${physicalState})`, { skip: !enabled, timeout: 180000 }, async () => {
  const rawUrl = process.env.DATABASE_URL;
  assert.ok(rawUrl && process.env.MEDIAPILOT_DB_TESTS === "1" && process.env.MEDIAPILOT_DB_SEED === "1");
  const base = new URL(rawUrl);
  assert.ok(["127.0.0.1", "localhost"].includes(base.hostname) && base.pathname.endsWith("_test"));
  const safe = assertSafeS3IntegrationEnvironment(process.env);
  await ensureTestBucketFromEnvironment(process.env);
  const databaseName = `thumbnail_019c_${process.pid}_${randomUUID().replaceAll("-", "")}_test`;
  assert.match(databaseName, /^thumbnail_019c_[a-z0-9_]+_test$/u);
  const admin = createDatabasePool({ connectionString: rawUrl });
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  base.pathname = `/${databaseName}`;
  let pool: ReturnType<typeof createDatabasePool> | undefined;
  let app: ReturnType<typeof buildApp> | undefined;
  const keys: string[] = [];
  const storage = new S3ProductionObjectStorage({ config: createS3ProductionObjectStorageConfig({ endpoint: safe.endpoint, region: process.env.MEDIAPILOT_S3_REGION!, bucket: safe.bucket, accessKeyId: process.env.MEDIAPILOT_S3_ACCESS_KEY_ID!, secretAccessKey: process.env.MEDIAPILOT_S3_SECRET_ACCESS_KEY!, forcePathStyle: true, keyPrefix: `thumbnail-019c-${randomUUID()}` }) });
  const put = storage.putIfAbsent.bind(storage);
  let svgWrites = 0; let failSecond = true; let lostWrite = true;
  storage.putIfAbsent = async (request) => {
    if (request.objectKey.endsWith("thumbnail.svg")) {
      if (failSecond && svgWrites === 1) throw new Error("Injected unavailable provider before second SVG");
      svgWrites++;
    }
    const result = await put(request); keys.push(request.objectKey);
    if (request.objectKey.includes("thumbnail-authorizations") && lostWrite) { lostWrite = false; throw new Error("Injected lost successful S3 response"); }
    return result;
  };
  try {
    await runMigrations({ connectionString: base.toString(), direction: "up" });
    await seedPilotProfile({ connectionString: base.toString() });
    pool = createDatabasePool({ connectionString: base.toString(), maxConnections: 8 });
    const lostCommits = new Set(["thumbnail_presentation_profiles", "thumbnail_candidate_sets"]);
    const uncertainPool = new Proxy(pool, { get(target, property) {
      if (property === "query") return async (...args: unknown[]) => {
        const result = await Reflect.apply(target.query, target, args);
        const sql = typeof args[0] === "string" ? args[0] : "";
        for (const table of lostCommits) if (sql.includes(`INSERT INTO ${table}`)) { lostCommits.delete(table); throw new Error("Injected lost PostgreSQL autocommit response"); }
        return result;
      };
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const workspaceId = PILOT_FIXTURES.workspace.id, channelProfileId = PILOT_FIXTURES.channelProfile.id, storyId = PILOT_FIXTURES.story.id, actorId = PILOT_FIXTURES.owner.id;
    const correlationId = randomUUID(), ingestionId = randomUUID(), parentProvisioningId = randomUUID();
    const strategyVersionId = randomUUID(), templateVersionId = randomUUID();
    await seedCurrentAuthorityPair(pool, { workspaceId, channelProfileId, actorId, strategyVersionId, templateVersionId, versionNumber: 1 });
    await new ApproveStory(new PostgresStoryRepository(pool)).execute({ workspaceId, storyId, approvedBy: actorId, expectedVersion: PILOT_FIXTURES.story.version, correlationId });
    const token = randomUUID() + randomUUID();
    await pool.query("INSERT INTO api_credentials (id,user_id,token_hash,label) VALUES ($1,$2,$3,'019C disposable integration')", [randomUUID(), actorId, digest(token)]);
    const headers = { authorization: `Bearer ${token}`, "x-correlation-id": correlationId };
    const useContext = { platform: "YOUTUBE", territory: "FR", transformations: ["CROP", "SCALE"], attributionApplied: true };
    const clock = () => new Date("2026-08-31T10:00:00.000Z");
    const quarantine = new PostgresDirectImageQuarantineRepository(pool);
    await new QuarantineDirectImage(quarantine, storage, () => new Date("2026-08-31T08:00:00.000Z")).execute({ workspaceId, ingestionId, acquisitionKind: "USER_UPLOAD", actor: { type: "USER", id: actorId }, correlationId, bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
    const clamPort = Number(process.env.MEDIAPILOT_019C_CLAMAV_PORT);
    assert.ok(Number.isInteger(clamPort) && clamPort > 0 && clamPort < 65536);
    const inspector = new FfmpegClamAvDirectImageInspector({ clamAv: new ClamAvClient({ host: "127.0.0.1", port: clamPort }), runner: new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: videoFfmpegDockerContainerNamePrefixes.qualityGate }) });
    await inspector.checkReadiness();
    await new InspectDirectImageQuarantineBatch(quarantine, storage, inspector, () => new Date("2026-08-31T08:01:00.000Z")).execute();
    const inspection = await quarantine.findInspection({ workspaceId, ingestionId });
    assert.equal(inspection?.status, "PASSED", JSON.stringify(inspection?.reasons));
    assert.equal(inspection.malware.status, "CLEAN"); assert.ok(inspection.malware.signaturesVersion);
    const registry = new PostgresAssetGcRepository(pool), catalog = new PostgresAssetCatalogRepository(pool), profiles = new PostgresThumbnailPresentationProfileRepository(uncertainPool);
    const parent = await new ProvisionDirectImageRightsCatalogV1(storage, registry, catalog, useContext, () => new Date("2026-08-31T09:00:00.000Z")).execute({ workspaceId, channelProfileId, ingestionId, provisioningId: parentProvisioningId, actorId, correlationId, title: "Scanned test image", tags: ["verified"], entities: ["fact-image"], author: "Test image creator", rightsDeclaration: { basis: "UPLOADER_IS_RIGHTSHOLDER", rightsHolder: "Test image creator", authorizationReference: null, accepted: true, perpetual: true, validUntil: null, restrictions: [] }, useContext });
    const reviewReader = new PostgresProductionReviewAuthorityReader(pool), decisions = new PostgresProductionReviewDecisionRepository(pool);
    app = buildApp({ logger: false, apiActorRepository: new PostgresApiActorRepository(pool), thumbnailProvisioning: new ProvisionThumbnailAuthorityV1(storage, registry, catalog, profiles, useContext, clock), productionReviewAuthorityReader: reviewReader, productionReviewDecisionRepository: decisions, scriptReviewDecisionRepository: new PostgresScriptReviewDecisionRepository(pool), productionReviewEvidence: new ReadProductionReviewEvidenceV1(reviewReader, decisions, new ThumbnailExecutionAuthorityV1(storage, registry), new ProductionObjectStorageThumbnailRenderer(storage)) });
    const provisioningId = randomUUID();
    const url = `/api/v1/workspaces/${workspaceId}/channels/${channelProfileId}/assets/${parent.assetVersionId}/thumbnail-provisions/${provisioningId}`;
    const body = { schemaVersion: "thumbnail-provisioning-request.v1", parentDirectImageProvision: { ingestionId, provisioningId: parentProvisioningId }, presentation: { profileId: "integration-profile", profileVersion: "1", foreground: "#ffffff", background: "#102030" }, authorization: { usePurpose: "THUMBNAIL_COMPOSITION", accepted: true, justification: "Human authorizes this exact scanned image." } };
    const [first, concurrent] = await Promise.all([app.inject({ method: "PUT", url, headers, payload: body }), app.inject({ method: "PUT", url: url.replace(provisioningId, randomUUID()), headers, payload: body })]);
    assert.ok([200, 201].includes(first.statusCode), first.body); assert.ok([200, 201].includes(concurrent.statusCode), concurrent.body);
    assert.equal(first.json().evidenceSha256, concurrent.json().evidenceSha256);
    const profile = (await profiles.findExactlyOne({ workspaceId, channelProfileId }))!;
    const later = createThumbnailPresentationProfileV1({ ...profile, publishedAt: "2027-01-01T00:00:00.000Z" });
    assert.deepEqual(await profiles.provision(later), profile);
    await assert.rejects(profiles.provision(createThumbnailPresentationProfileV1({ ...profile, foreground: "#eeeeee" })), { code: "THUMBNAIL_INTEGRITY_CONFLICT" });
    await assert.rejects(pool.query("UPDATE thumbnail_presentation_profiles SET profile_version='2' WHERE workspace_id=$1", [workspaceId]), /immutable/u);
    const version = (await catalog.findExactProvisionedVersion({ workspaceId, channelProfileId, assetVersionId: parent.assetVersionId, useContext }))!;
    assert.equal(version.rightsDecisions.length, 3);
    const foreignWorkspace = randomUUID();
    assert.equal(await catalog.findExactProvisionedVersion({ workspaceId: foreignWorkspace, channelProfileId, assetVersionId: parent.assetVersionId, useContext }), null);
    assert.equal(await profiles.findExactlyOne({ workspaceId: foreignWorkspace, channelProfileId }), null);
    const workflow = await publishYoutubeLongformPreS11WorkflowV2(pool);
    const productionRunId = randomUUID(), workflowRunId = randomUUID();
    // Upstream runtime test fixture only. All 019C profile/legal/SVG/candidate effects
    // above and below are exclusively real commands, repositories and storage.
    await pool.query("INSERT INTO production_runs (id,workspace_id,story_id,channel_profile_id,format_type,status,strategy_version_id,template_version_id,requested_by,thumbnail_presentation_profile_hash) VALUES ($1,$2,$3,$4,'YOUTUBE_LONG','RUNNING',$5,$6,$7,$8)", [productionRunId, workspaceId, storyId, channelProfileId, strategyVersionId, templateVersionId, actorId, profile.contentHash]);
    await pool.query("INSERT INTO workflow_runs (id,workspace_id,workflow_definition_id,production_run_id,status,current_stage,correlation_id,started_at) VALUES ($1,$2,$3,$4,'RUNNING','media.thumbnail',$5,now())", [workflowRunId, workspaceId, workflow.id, productionRunId, correlationId]);
    await pool.query("UPDATE production_runs SET workflow_run_id=$2 WHERE id=$1", [productionRunId, workflowRunId]);
    const steps = new Map(youtubeLongformPreS11WorkflowV2.graph.steps.map((step) => [step.key, randomUUID()]));
    for (const [key, stepId] of steps) await pool.query("INSERT INTO step_runs (id,workflow_run_id,step_key,status,max_attempts) VALUES ($1,$2,$3,'BLOCKED',1)", [stepId, workflowRunId, key]);
    const stepRunId = steps.get("media.thumbnail")!, resolvedStep = steps.get("media.resolve_assets")!;
    await pool.query("UPDATE step_runs SET status='QUEUED' WHERE id = ANY($1::uuid[])", [[resolvedStep, stepRunId]]);
    await pool.query("UPDATE step_runs SET status='RUNNING',attempt_count=1,started_at=now(),lease_owner='019c-worker',lease_expires_at=now()+interval '10 minutes' WHERE id = ANY($1::uuid[])", [[resolvedStep, stepRunId]]);
    const search = version.rightsDecisions.find((r) => r.usePurpose === "SEARCH")!, freezeRight = version.rightsDecisions.find((r) => r.usePurpose === "RENDER_PLAN_FREEZE")!;
    await new PostgresAssetResolutionSnapshotRepository(pool).record(createResolvedAssetsOutputV1({ workspaceId, channelProfileId, productionRunId, workflowRunId, stepRunId: resolvedStep, scriptVersionId: "upstream-script-fixture", scriptOutputHash: "a".repeat(64), evaluatedAt: clock().toISOString(), rightsUseContext: useContext, selections: [{ association: { kind: "SCRIPT_UNIT", scriptUnitId: "unit-1", position: 1, selectionAuthorityId: "scene-v1-000001", usageSlot: "primary", visualIntentHash: "b".repeat(64) }, outcome: "ASSET", reasonCode: null, searchAuthority: { rightsDecisionId: search.decisionId, rightsDecisionHash: search.decisionHash }, asset: { assetId: version.asset.id, assetVersionId: version.assetVersionId, assetSha256: version.asset.metadata.sha256, derivativeParent: null, rightsDecisionId: freezeRight.decisionId, rightsDecisionHash: freezeRight.decisionHash } }] }));
    await pool.query("UPDATE step_runs SET status='SUCCEEDED',finished_at=now(),lease_owner=NULL,lease_expires_at=NULL WHERE id=$1", [resolvedStep]);
    const handlers = createQcThumbnailProductionReviewHandlers({ pool: uncertainPool, storage, thumbnailClock: clock, qualityPolicyAuthorities: { async findForQualityRun() { return null; } }, qualityPolicyMaterializer: { async materializeForQualityRun() { throw new Error("QC is upstream test fixture, not a 019C effect"); } } });
    const handler = handlers.find((item) => item.stepKey === "media.thumbnail")!.handler;
    const job: StepHandlerInput = { stepRun: { id: stepRunId, workflowRunId, stepKey: "media.thumbnail", status: "RUNNING", attemptCount: 1, maxAttempts: 1, manualRetryCount: 0, manualRetry: false, leaseOwner: "019c-worker", leaseExpiresAt: new Date("2026-08-31T12:00:00Z"), inputRef: null, version: 1, jobAttemptId: randomUUID() }, signal: new AbortController().signal };
    await assert.rejects(handler.execute(job), { code: "THUMBNAIL_RECONCILIATION_REQUIRED" }); assert.equal(svgWrites, 1);
    await assert.rejects(pool.query("UPDATE stories SET title='Changed after first SVG' WHERE id=$1", [storyId]), /Approved story content.*cannot be modified/u);
    failSecond = false;
    const outputs = await Promise.all([handler.execute(job), handler.execute(job)]);
    assert.deepEqual(outputs[0], outputs[1]);
    assert.equal(lostCommits.size, 0);
    const candidates = new PostgresThumbnailCandidateSetRepository(pool), candidate = (await candidates.find({ workspaceId, productionRunId }))!;
    assert.equal(candidate.title, PILOT_FIXTURES.story.title); assert.equal(candidate.variants.length, 3);
    assert.equal(await candidates.find({ workspaceId: foreignWorkspace, productionRunId }), null);
    await assert.rejects(candidates.persist({ ...candidate, title: "Conflicting winner" }), { code: "THUMBNAIL_INTEGRITY_CONFLICT" });
    const writesBefore = svgWrites; await handler.execute(job); assert.equal(svgWrites, writesBefore);
    // Review intentionally receives honest failing upstream QC gates: REJECT must
    // remain usable without fabricating a passing final production qualification.
    const productionRun = { productionRunId, workspaceId, channelProfileId, storyId, formatType: "YOUTUBE_LONG" as const, strategyVersionId, templateVersionId };
    const rights = evaluateRightsAutomationGateV1({ decision: version.rightsDecisions.find((r) => r.usePurpose === "THUMBNAIL_COMPOSITION")!, assetVersionId: version.assetVersionId, workspaceId, channelProfileId, usePurpose: "THUMBNAIL_COMPOSITION", useContext, at: clock().toISOString() });
    const editorial = evaluateEditorialQualityGateV1({ sourceReadiness: createEditorialSourceReadinessV1({ schemaVersion: "editorial-source-readiness.v1", subject: { storyId }, authority: { evaluatorId: "mediapilot.golden-evaluator", evaluatorVersion: 1, preflightSchemaVersion: 1 }, execution: "BLOCK", reasonCode: "INSUFFICIENT_VERIFIED_FACTS", verifiedFactIds: ["upstream-fact-fixture"] }), measurement: null });
    const technical = evaluateTechnicalGatesV1(createTechnicalGateObservationsV1({ schemaVersion: "technical-gate-observations.v1", workspaceId, audio: { evidenceStatus: "MISSING", entirelySilent: null, decision: null, assessmentHash: null }, video: { evidenceStatus: "MISSING", verdict: null, qualityReportHash: null }, duration: { evidenceStatus: "MISSING", durationMs: null }, file: { evidenceStatus: "MISSING", declaredSha256: null, declaredBytes: null, observedSha256: null, observedBytes: null } }));
    const qualityControlInput = { schemaVersion: "create-quality-control-report.v1" as const, productionRun, rights: [rights], editorial, technical };
    const payload = { schemaVersion: "pre-thumbnail-quality-evidence.v1" as const, workspaceId, productionRunId, workflowRunId, stepRunId: steps.get("quality.run")!, finalMediaIdentity: "upstream-final-media-fixture", finalMediaObjectKey: `workspaces/${workspaceId}/upstream-fixture.mp4`, finalMediaSha256: "c".repeat(64), finalMediaBytes: 100, finalMediaManifestHash: "d".repeat(64), qualityReport: { verdict: "FAIL" }, qualityControlInput, qualityControlInputHash: qualityControlPolicyAuthorityHash(qualityControlInput) };
    const evidenceHash = digest(canonicalizeJsonValue(payload));
    await new PostgresPreThumbnailQualityEvidenceRepository(pool).persist({ ...payload, evidenceId: `pre-thumbnail-quality-evidence.v1:${evidenceHash}`, evidenceHash });
    const readUrl = `/api/v1/productions/${productionRunId}/review-evidence?workspaceId=${workspaceId}`;
    let response = await app.inject({ url: readUrl, headers }); assert.equal(response.statusCode, 200, response.body); assert.equal(response.json().thumbnail.variants.length, 3);
    for (const item of candidate.variants) { response = await app.inject({ url: `/api/v1/productions/${productionRunId}/thumbnail-candidates/${item.variant.variantId}?workspaceId=${workspaceId}`, headers }); assert.equal(response.statusCode, 200, response.body); assert.equal(digest(response.body), item.sha256); }
    await pool.query("UPDATE production_runs SET status='READY_FOR_REVIEW' WHERE id=$1", [productionRunId]);
    await pool.query("UPDATE workflow_runs SET status='WAITING_REVIEW' WHERE id=$1", [workflowRunId]);
    // Direct POST cannot bypass the same physical evidence required by GET.
    const head = storage.head.bind(storage);
    const damaged = candidate.variants[1]!;
    if (physicalState === "healthy") storage.head = async (key) => key === damaged.objectKey ? { exists: false } : head(key);
    else {
      // Adversarial loss/corruption only in this test's unique disposable prefix.
      await storage.delete(damaged.objectKey);
      if (physicalState === "corrupt") {
        const bytes = Buffer.from("<svg>physically corrupted thumbnail-b</svg>"); const sha256 = digest(bytes.toString());
        await put({ objectKey: damaged.objectKey, body: Readable.from([bytes]), mimeType: "image/svg+xml", sizeBytes: bytes.length, sha256, metadata: { sha256, "artifact-id": "thumbnail-variant-v1", "generation-key": damaged.variant.variantIdentity } });
      }
    }
    response = await app.inject({ method: "POST", url: `/api/v1/productions/${productionRunId}/review`, headers, payload: { workspaceId, decision: "APPROVE", reason: "Attempt with unavailable physical candidate", selectedVariantId: "thumbnail-a", selectionExplanation: "Must not be accepted without verified bytes" } });
    assert.equal(response.statusCode, 500);
    assert.equal(await decisions.find({ workspaceId, productionRunId }), null);
    assert.equal((await pool.query("SELECT count(*) AS n FROM job_attempts WHERE step_run_id=$1", [steps.get("review.production")!])).rows[0]!.n, "0");
    storage.head = head;
    response = await app.inject({ url: readUrl, headers }); assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().thumbnail.physicalIntegrity, physicalState === "healthy" ? "VERIFIED" : "DEGRADED");
    if (physicalState !== "healthy") {
      assert.equal(response.json().thumbnail.variants[1].physicalIntegrity.status, physicalState === "missing" ? "MISSING" : "CORRUPT");
      assert.equal(response.json().thumbnail.variants[1].sha256, damaged.sha256);
      response = await app.inject({ url: `/api/v1/productions/${productionRunId}/thumbnail-candidates/thumbnail-b?workspaceId=${workspaceId}`, headers });
      assert.equal(response.statusCode, physicalState === "missing" ? 503 : 409);
    }
    response = await app.inject({ method: "POST", url: `/api/v1/productions/${productionRunId}/review`, headers, payload: { workspaceId, decision: "REJECT", reason: "Upstream QC is incomplete; no publication is authorized." } });
    assert.equal(response.statusCode, 200, response.body);
    const queuedReview = response.json();
    assert.equal((await decisions.find({ workspaceId, productionRunId }))!.thumbnailSelection, null);
    response = await app.inject({ url: readUrl, headers }); assert.equal(response.statusCode, 200, response.body); assert.equal(response.json().decision.outcome, "REJECT"); assert.ok(response.json().decision.decisionId);
    assert.equal(response.json().decision.decisionId, queuedReview.decisionId);
    const worker = new PostgresStepWorkerRepository(pool);
    const claimed = await worker.claim({ workspaceId, workflowRunId, stepRunId: steps.get("review.production")!, stepKey: "review.production", jobId: queuedReview.jobId, queueName: "mediapilot-steps", attemptNumber: 1, workerId: "019c-review-worker", leaseDurationMs: 60000 });
    assert.equal(claimed.outcome, "CLAIMED");
    if (claimed.outcome !== "CLAIMED") throw new Error("Expected real review.production worker claim");
    const reviewHandler = handlers.find((item) => item.stepKey === "review.production")!.handler;
    const reviewJob = { stepRun: claimed.stepRun, signal: new AbortController().signal };
    const writesBeforeReview = svgWrites;
    const finalized = await reviewHandler.execute(reviewJob);
    assert.equal((finalized.outputRef as { decision: string }).decision, "REJECT");
    assert.equal((await pool.query("SELECT status FROM production_runs WHERE id=$1", [productionRunId])).rows[0]!.status, "REJECTED");
    assert.deepEqual(await reviewHandler.execute(reviewJob), finalized);
    assert.equal(svgWrites, writesBeforeReview);
    assert.equal(await worker.complete({ stepRunId: claimed.stepRun.id, jobAttemptId: claimed.stepRun.jobAttemptId, workerId: claimed.stepRun.leaseOwner, expectedVersion: claimed.stepRun.version, outputRef: finalized.outputRef }), true);
    response = await app.inject({ url: readUrl, headers }); assert.equal(response.statusCode, 200, response.body); assert.equal(response.json().decision.decisionId, queuedReview.decisionId);
    response = await app.inject({ url: readUrl.replace(workspaceId, foreignWorkspace), headers }); assert.equal(response.statusCode, 403);
    await storage.delete(candidate.variants[0]!.objectKey);
    response = await app.inject({ url: readUrl, headers }); assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().decision.decisionId, queuedReview.decisionId);
    assert.equal(response.json().thumbnail.variants[0].physicalIntegrity.status, "MISSING");
    response = await app.inject({ url: `/api/v1/productions/${productionRunId}/thumbnail-candidates/thumbnail-a?workspaceId=${workspaceId}`, headers }); assert.equal(response.statusCode, 503);
    assert.equal((await storage.head(candidate.variants[0]!.objectKey)).exists, false);
    assert.equal((await pool.query("SELECT count(*) AS n FROM thumbnail_candidate_sets")).rows[0]!.n, "1");
  } finally {
    if (app) await app.close();
    if (pool) await pool.end();
    // These keys are confined to this test's unique private prefix and disposable bucket.
    for (const key of new Set(keys)) await storage.delete(key);
    await admin.query(`DROP DATABASE "${databaseName}"`); await admin.end();
  }
});
