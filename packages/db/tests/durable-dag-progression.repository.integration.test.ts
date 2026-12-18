import { authorizeProductionStartFixture, clearProductionStartFixtures } from "./helpers/production-start-fixture.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { MemoryStorage } from "../../application/tests/production-review/thumbnail-authority-fixture.js";

import {
  BootstrapPreS11Production,
  ProgressPreS11Workflow,
  RecoverPreS11DagProgression,
  ReviewProductionStepHandler,
  ProductionObjectStorageThumbnailRenderer,
  type HumanProductionReviewAuthority,
  SubmitProductionReview,
  canonicalizeJsonValue,
  qualityControlPolicyAuthorityHash,
  RetryWorkflowStep,
  thumbnailObjectKeyV1,
  type BootstrappedProductionRuntime,
  type StoryApprovedKickoffEventV1,
} from "@mediapilot/application";

import {
  composeThumbnailVariantsV1,
  createAsset,
  createEditorialQualityMeasurementV1,
  createEditorialSourceReadinessV1,
  createTechnicalGateObservationsV1,
  editorialQualityDimensionDefinitionsV1,
  evaluateAssetRightsV1,
  evaluateEditorialQualityGateV1,
  evaluateRightsAutomationGateV1,
  evaluateTechnicalGatesV1,
  officialThumbnailTemplateV1,
  publishRightsPolicyV1,
  rehydrateQualityControlReportV1,
  rightsHumanReviewCategories,
  validateRightsSourceProfileV1,
  youtubeLongformPreS11WorkflowV2,
} from "@mediapilot/domain";

import {
  PostgresDurableDagProgressionRepository,
  PostgresPreThumbnailQualityEvidenceRepository,
  PostgresProductionReviewAuthorityReader,
  PostgresProductionReviewDecisionRepository,
  PostgresProductionBootstrapRepository,
  PostgresStepJobRecoveryRepository,
  PostgresStepWorkerRepository,
  PostgresStoryApprovedKickoffRepository,
  PostgresStoryRepository,
  PostgresThumbnailCandidateSetRepository,
  PostgresWorkflowDeadLetterRepository,
  createDatabasePool,
  publishYoutubeLongformPreS11WorkflowV2,
} from "../src/index.js";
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

const databaseUrl = process.env.DATABASE_URL;
const destructiveTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";
const seedTestsEnabled =
  process.env.MEDIAPILOT_DB_SEED === "1";

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const requiredDatabaseUrl: string = databaseUrl;
const databaseName =
  new URL(requiredDatabaseUrl).pathname.slice(1);

if (
  !destructiveTestsEnabled ||
  !seedTestsEnabled ||
  !databaseName.endsWith("_test")
) {
  throw new Error(
    "DAG progression integration tests require " +
      "MEDIAPILOT_DB_TESTS=1, MEDIAPILOT_DB_SEED=1 " +
      "and a database name ending with _test",
  );
}

const pool = createDatabasePool({
  connectionString: requiredDatabaseUrl,
  maxConnections: 10,
});
const strategyVersionId =
  "86000000-0000-4000-8000-000000000001";
const templateVersionId =
  "86000000-0000-4000-8000-000000000002";

function passingReviewAuthorities(runtime: BootstrappedProductionRuntime) {
  const workspaceId = runtime.workspaceId;
  const channelProfileId = PILOT_FIXTURES.channelProfile.id;
  const assetId = "review-thumbnail-asset";
  const assetVersionId = "review-thumbnail-asset-version";
  const assetBytes = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL9NwAAAABJRU5ErkJggg==", "base64"));
  const assetSha256 = createHash("sha256").update(assetBytes).digest("hex");
  const useContext = Object.freeze({ platform: "YOUTUBE", territory: "AE", transformations: Object.freeze(["CROP"]), attributionApplied: true });
  const profile = validateRightsSourceProfileV1({ schemaVersion: "rights-source-profile.v1", profileId: "review-thumbnail-profile", profileVersion: "1.0.0", workspaceId, scope: "WORKSPACE", channelProfileId: null, sourceCategory: "LICENSED_LIBRARY", status: "VALIDATED", defaultDecision: "ALLOW", requiredEvidenceKinds: ["LICENSE_MANIFEST"], requiredProvenanceFields: ["source", "sourceIdentifier", "occurredAt", "author"], restrictions: [], validatedBy: PILOT_FIXTURES.owner.id, validatedAt: "2026-08-01T08:00:00.000Z", validFrom: "2026-08-01T09:00:00.000Z", validUntil: null });
  const policy = publishRightsPolicyV1({ schemaVersion: "rights-policy.v1", policyId: "review-thumbnail-rights-policy", policyVersion: "1.0.0", workspaceId, status: "PUBLISHED", sourceProfiles: [profile], decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"], humanReviewCategories: rightsHumanReviewCategories, publishedBy: PILOT_FIXTURES.owner.id, publishedAt: "2026-08-02T18:00:00.000Z" });
  const asset = createAsset({ id: assetId, workspaceId, assetType: "IMAGE", title: "review-thumbnail-image", metadata: { objectKey: `workspaces/${workspaceId}/assets/${assetId}/versions/${assetVersionId}`, mimeType: "image/png", sizeBytes: assetBytes.byteLength, sha256: assetSha256, dimensions: { width: 1, height: 1 }, durationMs: null }, provenance: { source: { status: "KNOWN", value: "Validated library" }, sourceUrl: { status: "KNOWN", value: "https://assets.example.test/review-thumbnail" }, sourceIdentifier: { status: "KNOWN", value: "review-thumbnail-001" }, occurredAt: { status: "KNOWN", value: new Date("2026-08-01T10:00:00.000Z") }, author: { status: "KNOWN", value: "Example creator" } }, createdAt: new Date("2026-08-02T10:00:00.000Z") });
  const decision = evaluateAssetRightsV1({ decisionId: "review-thumbnail-rights-decision", assetVersionId, asset, sourceCategory: "LICENSED_LIBRARY", policy, workspaceSourceProfileId: profile.profileId, channelSourceProfileId: null, evidence: [{ evidenceId: "review-thumbnail-license", assetVersionId, evidenceKind: "LICENSE_MANIFEST", contentHash: "9".repeat(64), evidenceObjectKey: `workspaces/${workspaceId}/rights/review-thumbnail-license`, status: "VERIFIED", verifiedAt: "2026-08-01T08:00:00.000Z", validFrom: "2026-08-01T09:00:00.000Z", validUntil: null }], humanDecision: null, parentDecisions: [], context: { workspaceId, channelProfileId, usePurpose: "THUMBNAIL_COMPOSITION", useContext, evaluatedAt: "2026-08-03T10:00:00.000Z" } });
  const rights = evaluateRightsAutomationGateV1({ decision, assetVersionId, workspaceId, channelProfileId, usePurpose: "THUMBNAIL_COMPOSITION", useContext, at: "2026-08-03T10:00:00.000Z" });
  const dimensions = editorialQualityDimensionDefinitionsV1.map((definition) => ({ key: definition.key, score: definition.weight, notes: [`${definition.key} passed frozen editorial measurement.`] }));
  const editorial = evaluateEditorialQualityGateV1({ sourceReadiness: createEditorialSourceReadinessV1({ schemaVersion: "editorial-source-readiness.v1", subject: { storyId: PILOT_FIXTURES.story.id }, authority: { evaluatorId: "mediapilot.golden-evaluator", evaluatorVersion: 1, preflightSchemaVersion: 1 }, execution: "GENERATE", reasonCode: null, verifiedFactIds: ["review-fact-001", "review-fact-002"] }), measurement: createEditorialQualityMeasurementV1({ schemaVersion: "editorial-quality-measurement.v1", subject: { scriptVersionId: "review-script-version" }, authority: { evaluatorId: "mediapilot.golden-evaluator", evaluatorVersion: 1, policyId: "mediapilot-editorial-score-v1", policySchemaVersion: 1 }, score: 100, dimensions, hardFailures: [], reviewReasons: [] }) });
  const technical = evaluateTechnicalGatesV1(createTechnicalGateObservationsV1({ schemaVersion: "technical-gate-observations.v1", workspaceId, audio: { evidenceStatus: "VALID", entirelySilent: false, decision: "PASS", assessmentHash: "a".repeat(64) }, video: { evidenceStatus: "VALID", verdict: "PASS", qualityReportHash: "b".repeat(64) }, duration: { evidenceStatus: "VALID", durationMs: 555_000 }, file: { evidenceStatus: "VALID", declaredSha256: "c".repeat(64), declaredBytes: 100, observedSha256: "c".repeat(64), observedBytes: 100 } }));
  const variants = composeThumbnailVariantsV1({ schemaVersion: "thumbnail-request.v1", workspaceId, channelProfileId, template: officialThumbnailTemplateV1, title: "REVUE HUMAINE", foreground: "#ffffff", background: "#102030", visual: { assetId, assetVersionId, assetSha256, objectKey: asset.metadata.objectKey, mimeType: "image/png", assetBytesBase64: Buffer.from(assetBytes).toString("base64"), rightsDecision: decision, useContext, evaluatedAt: "2026-08-03T10:00:00.000Z" } });
  return { rights, editorial, technical, candidates: variants.map((variant) => ({ variant, objectKey: thumbnailObjectKeyV1(workspaceId, channelProfileId, variant), sha256: variant.svgSha256, bytes: variant.svgBytes })) };
}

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

interface QueuedJobRow {
  id: string;
  job_id: string;
  queue_name: string;
  attempt_number: number;
  job_payload: {
    workspaceId: string;
    workflowRunId: string;
    stepRunId: string;
    stepKey: string;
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

async function createRuntime():
Promise<BootstrappedProductionRuntime> {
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
  });
  await new PostgresStoryRepository(pool).approve({
    workspaceId: PILOT_FIXTURES.workspace.id,
    storyId: PILOT_FIXTURES.story.id,
    approvedBy: PILOT_FIXTURES.owner.id,
    expectedVersion: PILOT_FIXTURES.story.version,
    correlationId:
      "86000000-0000-4000-8000-000000000003",
  });
  const receipt =
    await new PostgresStoryApprovedKickoffRepository(
      pool,
    ).receive(await readEvent());
  await publishYoutubeLongformPreS11WorkflowV2(pool);

  await authorizeProductionStartFixture(pool,receipt.id);
  return new BootstrapPreS11Production(
    new PostgresProductionBootstrapRepository(pool),
    allowAdmission,
  ).execute({ kickoffReceiptId: receipt.id });
}

async function claimQueuedStep(
  runtime: BootstrappedProductionRuntime,
  stepKey: string,
) {
  const result = await pool.query<QueuedJobRow>(
    `
      SELECT
        attempt.id,
        attempt.job_id,
        attempt.queue_name,
        attempt.attempt_number,
        attempt.job_payload
      FROM job_attempts AS attempt
      JOIN step_runs AS step
        ON step.id = attempt.step_run_id
      WHERE step.workflow_run_id = $1
        AND step.step_key = $2
        AND attempt.status = 'QUEUED'
    `,
    [runtime.workflowRunId, stepKey],
  );
  const job = result.rows[0];

  if (!job) {
    throw new Error(`No queued job for ${stepKey}`);
  }

  const claimed =
    await new PostgresStepWorkerRepository(pool).claim({
      workspaceId: job.job_payload.workspaceId,
      workflowRunId: runtime.workflowRunId,
      stepRunId: job.job_payload.stepRunId,
      stepKey,
      jobId: job.job_id,
      queueName: job.queue_name,
      attemptNumber: job.attempt_number,
      workerId: `test-worker:${stepKey}`,
      leaseDurationMs: 60_000,
    });
  assert.equal(claimed.outcome, "CLAIMED");

  if (claimed.outcome !== "CLAIMED") {
    throw new Error(`Step ${stepKey} was not claimable`);
  }

  return claimed.stepRun;
}

async function completeQueuedStep(
  runtime: BootstrappedProductionRuntime,
  stepKey: string,
): Promise<boolean> {
  const claimed = await claimQueuedStep(runtime, stepKey);

  return new PostgresStepWorkerRepository(pool).complete({
    stepRunId: claimed.id,
    jobAttemptId: claimed.jobAttemptId,
    workerId: claimed.leaseOwner,
    expectedVersion: claimed.version,
    outputRef: { status: "test-success", stepKey },
  });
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

test("completion-to-enqueue crash rolls back and PostgreSQL reconstructs work after Redis loss", async () => {
  const runtime = await createRuntime();
  assert.equal(
    await completeQueuedStep(
      runtime,
      "editorial.ensure_story",
    ),
    true,
  );
  const progression = new ProgressPreS11Workflow(
    new PostgresDurableDagProgressionRepository(pool),
  );

  await pool.query(`
    CREATE FUNCTION fail_dag_enqueue_for_test()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF NEW.job_payload ->> 'stepKey' =
        'editorial.generate_script'
      THEN
        RAISE EXCEPTION 'simulated DAG enqueue crash';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER fail_dag_enqueue_for_test
    BEFORE INSERT ON job_attempts
    FOR EACH ROW EXECUTE FUNCTION fail_dag_enqueue_for_test();
  `);

  try {
    await assert.rejects(
      progression.execute({
        workflowRunId: runtime.workflowRunId,
      }),
      /simulated DAG enqueue crash/,
    );
  } finally {
    await pool.query(`
      DROP TRIGGER IF EXISTS fail_dag_enqueue_for_test
        ON job_attempts;
      DROP FUNCTION IF EXISTS fail_dag_enqueue_for_test();
    `);
  }

  const afterCrash = await pool.query<{
    status: string;
    job_count: string;
  }>(
    `
      SELECT
        step.status,
        (
          SELECT count(*)
          FROM job_attempts AS attempt
          WHERE attempt.step_run_id = step.id
        ) AS job_count
      FROM step_runs AS step
      WHERE step.workflow_run_id = $1
        AND step.step_key = 'editorial.generate_script'
    `,
    [runtime.workflowRunId],
  );
  assert.deepEqual(afterCrash.rows[0], {
    status: "BLOCKED",
    job_count: "0",
  });

  const recovery = await new RecoverPreS11DagProgression(
    new PostgresDurableDagProgressionRepository(pool),
  ).execute({ batchSize: 10 });
  assert.equal(recovery.progressedCount, 1);
  assert.equal(recovery.queuedJobCount, 1);
  assert.deepEqual(recovery.failures, []);

  const reconstructible =
    await new PostgresStepJobRecoveryRepository(
      pool,
    ).listReconstructible({
      batchSize: 10,
      now: new Date(),
    });
  assert.equal(reconstructible.length, 1);
  assert.equal(
    reconstructible[0]?.jobPayload["stepKey"],
    "editorial.generate_script",
  );
});

test("duplicate completion and concurrent progression create one next job", async () => {
  const runtime = await createRuntime();
  const claimed = await claimQueuedStep(
    runtime,
    "editorial.ensure_story",
  );
  const workers = new PostgresStepWorkerRepository(pool);
  const completeInput = {
    stepRunId: claimed.id,
    jobAttemptId: claimed.jobAttemptId,
    workerId: claimed.leaseOwner,
    expectedVersion: claimed.version,
    outputRef: { status: "test-success" },
  };
  assert.equal(await workers.complete(completeInput), true);
  assert.equal(await workers.complete(completeInput), false);

  const repository =
    new PostgresDurableDagProgressionRepository(pool);
  const [first, second] = await Promise.all([
    new ProgressPreS11Workflow(repository).execute({
      workflowRunId: runtime.workflowRunId,
    }),
    new ProgressPreS11Workflow(repository).execute({
      workflowRunId: runtime.workflowRunId,
    }),
  ]);
  assert.equal(
    first.newlyQueuedJobs.length +
      second.newlyQueuedJobs.length,
    1,
  );

  const count = await pool.query<{ count: string }>(
    `
      SELECT count(*)
      FROM job_attempts AS attempt
      JOIN step_runs AS step ON step.id = attempt.step_run_id
      WHERE step.workflow_run_id = $1
        AND step.step_key = 'editorial.generate_script'
    `,
    [runtime.workflowRunId],
  );
  assert.equal(Number(count.rows[0]?.count), 1);
});

test("unsatisfied dependencies stay blocked while fan-out and joins queue exact work", async () => {
  const runtime = await createRuntime();
  const progress = new ProgressPreS11Workflow(
    new PostgresDurableDagProgressionRepository(pool),
  );

  await completeQueuedStep(runtime, "editorial.ensure_story");
  await progress.execute({ workflowRunId: runtime.workflowRunId });
  await completeQueuedStep(runtime, "editorial.generate_script");
  await progress.execute({ workflowRunId: runtime.workflowRunId });
  await completeQueuedStep(runtime, "review.script");
  const fanOut = await progress.execute({
    workflowRunId: runtime.workflowRunId,
  });
  assert.deepEqual(
    fanOut.newlyQueuedJobs.map((job) => job.stepKey),
    ["media.generate_voice", "media.resolve_assets"],
  );

  await completeQueuedStep(runtime, "media.generate_voice");
  const blockedJoin = await progress.execute({
    workflowRunId: runtime.workflowRunId,
  });
  assert.deepEqual(blockedJoin.newlyQueuedJobs, []);
  assert.deepEqual(
    blockedJoin.steps.find(
      (step) => step.stepKey === "render.build_plan",
    )?.missingDependencies,
    ["media.resolve_assets"],
  );

  await completeQueuedStep(runtime, "media.resolve_assets");
  const joined = await progress.execute({
    workflowRunId: runtime.workflowRunId,
  });
  assert.deepEqual(
    joined.newlyQueuedJobs.map((job) => job.stepKey),
    ["render.build_plan", "media.thumbnail"],
  );
});

test("a recoverable step error does not terminalize its WorkflowRun or ProductionRun", async () => {
  const runtime = await createRuntime();
  const progress = new ProgressPreS11Workflow(
    new PostgresDurableDagProgressionRepository(pool),
  );
  await completeQueuedStep(runtime, "editorial.ensure_story");
  await progress.execute({ workflowRunId: runtime.workflowRunId });
  const claimed = await claimQueuedStep(
    runtime,
    "editorial.generate_script",
  );

  const failed = await new PostgresStepWorkerRepository(pool).fail({
    stepRunId: claimed.id,
    jobAttemptId: claimed.jobAttemptId,
    workerId: claimed.leaseOwner,
    expectedVersion: claimed.version,
    errorCode: "TRANSIENT_TEST",
    errorDetails: { classification: "TRANSIENT" },
    retryable: true,
    terminalStatus: "FAILED",
    retryDelayMs: 1,
  });
  assert.equal(failed?.status, "FAILED");

  const result = await progress.execute({
    workflowRunId: runtime.workflowRunId,
  });
  assert.equal(result.workflowStatus, "RUNNING");
  assert.equal(result.productionStatus, "RUNNING");
  assert.equal(result.terminal, false);
  assert.deepEqual(result.newlyQueuedJobs, []);
  assert.deepEqual(
    result.steps.find(
      (step) => step.stepKey === "review.script",
    )?.missingDependencies,
    ["editorial.generate_script"],
  );
});

test("a retried human review resumes durable DAG progression", async () => {
  const runtime = await createRuntime();
  const progress = new ProgressPreS11Workflow(
    new PostgresDurableDagProgressionRepository(pool),
  );
  await completeQueuedStep(runtime, "editorial.ensure_story");
  await progress.execute({ workflowRunId: runtime.workflowRunId });
  await completeQueuedStep(runtime, "editorial.generate_script");
  await progress.execute({ workflowRunId: runtime.workflowRunId });

  const claimed = await claimQueuedStep(runtime, "review.script");
  const failed = await new PostgresStepWorkerRepository(pool).fail({
    stepRunId: claimed.id,
    jobAttemptId: claimed.jobAttemptId,
    workerId: claimed.leaseOwner,
    expectedVersion: claimed.version,
    errorCode: "SCRIPT_REVIEW_PENDING",
    errorDetails: { classification: "PERMANENT" },
    retryable: false,
    terminalStatus: "BLOCKED",
  });
  assert.equal(failed?.status, "BLOCKED");

  const blocked = await progress.execute({
    workflowRunId: runtime.workflowRunId,
  });
  assert.deepEqual(blocked.newlyQueuedJobs, []);
  assert.equal(blocked.workflowStatus, "RUNNING");
  assert.equal(blocked.productionStatus, "RUNNING");
  assert.equal(
    blocked.steps.find(
      (step) => step.stepKey === "review.script",
    )?.status,
    "BLOCKED",
  );
  assert.deepEqual(
    blocked.steps.find(
      (step) => step.stepKey === "media.generate_voice",
    )?.missingDependencies,
    ["review.script"],
  );

  const state = await pool.query<{
    version: number;
    input_ref: Record<string, unknown>;
  }>(
    `
      SELECT version, input_ref
      FROM step_runs
      WHERE id = $1
    `,
    [claimed.id],
  );
  const row = state.rows[0];
  if (!row) {
    throw new Error("Blocked review StepRun was not found");
  }

  const retried = await new RetryWorkflowStep(
    new PostgresWorkflowDeadLetterRepository(pool),
  ).execute({
    workspaceId: runtime.workspaceId,
    workflowRunId: runtime.workflowRunId,
    stepRunId: claimed.id,
    expectedVersion: row.version,
    requestedBy: PILOT_FIXTURES.owner.id,
    correlationId: runtime.correlationId,
    reason: "The ScriptVersion now carries durable human approval.",
  });
  assert.equal(retried.status, "QUEUED");
  assert.deepEqual(retried.inputRef, row.input_ref);
  assert.equal(retried.manualRetryCount, 1);

  assert.equal(
    await completeQueuedStep(runtime, "review.script"),
    true,
  );
  const resumed = await progress.execute({
    workflowRunId: runtime.workflowRunId,
  });
  assert.deepEqual(
    resumed.newlyQueuedJobs.map((job) => job.stepKey),
    ["media.generate_voice", "media.resolve_assets"],
  );
  assert.equal(
    resumed.steps.find(
      (step) => step.stepKey === "review.script",
    )?.status,
    "SUCCEEDED",
  );
});

test("a materialized WorkflowRun recovers against its exact RETIRED definition", async () => {
  const runtime = await createRuntime();
  const before = await pool.query<{
    id: string;
    key: string;
    version_number: number;
    status: string;
    content_hash: string;
    graph: unknown;
  }>(
    `
      SELECT id, key, version_number, status, content_hash, graph
      FROM workflow_definitions
      WHERE id = $1
    `,
    [runtime.workflowDefinitionId],
  );
  assert.equal(before.rows[0]?.status, "PUBLISHED");

  await pool.query(
    `
      UPDATE workflow_definitions
      SET status = 'RETIRED'
      WHERE id = $1
    `,
    [runtime.workflowDefinitionId],
  );
  await completeQueuedStep(runtime, "editorial.ensure_story");

  const recovery = await new RecoverPreS11DagProgression(
    new PostgresDurableDagProgressionRepository(pool),
  ).execute({ batchSize: 10 });
  assert.equal(recovery.progressedCount, 1);
  assert.equal(recovery.queuedJobCount, 1);
  assert.deepEqual(recovery.failures, []);

  const recovered = await pool.query<{
    workflow_definition_id: string;
    id: string;
    key: string;
    version_number: number;
    status: string;
    content_hash: string;
    graph: unknown;
    queued_step: string;
  }>(
    `
      SELECT
        workflow.workflow_definition_id,
        definition.id,
        definition.key,
        definition.version_number,
        definition.status,
        definition.content_hash,
        definition.graph,
        step.step_key AS queued_step
      FROM workflow_runs AS workflow
      JOIN workflow_definitions AS definition
        ON definition.id = workflow.workflow_definition_id
      JOIN step_runs AS step
        ON step.workflow_run_id = workflow.id
        AND step.status = 'QUEUED'
      WHERE workflow.id = $1
    `,
    [runtime.workflowRunId],
  );
  assert.deepEqual(recovered.rows[0], {
    ...before.rows[0],
    status: "RETIRED",
    workflow_definition_id: runtime.workflowDefinitionId,
    queued_step: "editorial.generate_script",
  });
});

test("ADR-029 stops at the durable human barrier after media.thumbnail without queuing review.production", async () => {
  const runtime = await createRuntime();
  const progress = new ProgressPreS11Workflow(
    new PostgresDurableDagProgressionRepository(pool),
  );
  let waiting = false;

  for (let iteration = 0; iteration < 20; iteration += 1) {
    const queued = await pool.query<{ step_key: string }>(
      `
        SELECT step_key
        FROM step_runs
        WHERE workflow_run_id = $1
          AND status = 'QUEUED'
        ORDER BY created_at, id
        LIMIT 1
      `,
      [runtime.workflowRunId],
    );
    const stepKey = queued.rows[0]?.step_key;

    if (!stepKey) break;

    await completeQueuedStep(runtime, stepKey);
    const result = await progress.execute({
      workflowRunId: runtime.workflowRunId,
    });
    waiting = result.workflowStatus === "WAITING_REVIEW";

    if (waiting) {
      assert.equal(result.productionStatus, "READY_FOR_REVIEW");
      const review = result.steps.find((step) => step.stepKey === "review.production");
      assert.equal(review?.status, "BLOCKED");
      break;
    }
  }

  assert.equal(waiting, true);

  const reviewAttempts = await pool.query<{ count: string }>(
    `SELECT count(*) FROM job_attempts AS attempt JOIN step_runs AS step ON step.id = attempt.step_run_id WHERE step.workflow_run_id = $1 AND step.step_key = 'review.production'`,
    [runtime.workflowRunId],
  );
  assert.equal(reviewAttempts.rows[0]?.count, "0");

  const expectedStepKeys =
    youtubeLongformPreS11WorkflowV2.graph.steps.map(
      (step) => step.key,
    );
  const storedKeys = await pool.query<{ step_key: string }>(
    `
      SELECT step_key
      FROM step_runs
      WHERE workflow_run_id = $1
      ORDER BY array_position($2::text[], step_key)
    `,
    [runtime.workflowRunId, expectedStepKeys],
  );
  assert.deepEqual(
    storedKeys.rows.map((row) => row.step_key),
    expectedStepKeys,
  );
  assert.ok(
    storedKeys.rows.every(
      (row) =>
        row.step_key !== "platform.publish" &&
        row.step_key !== "analytics.bootstrap",
    ),
  );

  const auditBefore = await pool.query<{ count: string }>(`SELECT count(*) FROM audit_logs WHERE action = 'WORKFLOW_DAG_PROGRESSED'`);
  const replay = await progress.execute({
    workflowRunId: runtime.workflowRunId,
  });
  assert.equal(replay.terminal, false);
  assert.deepEqual(replay.newlyQueuedJobs, []);
  const auditAfter = await pool.query<{ count: string }>(`
    SELECT count(*)
    FROM audit_logs
    WHERE action = 'WORKFLOW_DAG_PROGRESSED'
  `);
  assert.equal(
    auditAfter.rows[0]?.count,
    auditBefore.rows[0]?.count,
  );

  const steps = await pool.query<{ id: string; step_key: string }>(
    `SELECT id, step_key FROM step_runs WHERE workflow_run_id = $1 AND step_key IN ('quality.run', 'media.thumbnail')`,
    [runtime.workflowRunId],
  );
  const qualityStepId = steps.rows.find((row) => row.step_key === "quality.run")?.id;
  const thumbnailStepId = steps.rows.find((row) => row.step_key === "media.thumbnail")?.id;
  assert.ok(qualityStepId);
  assert.ok(thumbnailStepId);

  const productionRun = {
    productionRunId: runtime.productionRunId,
    workspaceId: runtime.workspaceId,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    storyId: PILOT_FIXTURES.story.id,
    formatType: "YOUTUBE_LONG" as const,
    strategyVersionId,
    templateVersionId,
  };
  const rights = evaluateRightsAutomationGateV1({
    decision: null,
    assetVersionId: "barrier-asset-version",
    workspaceId: runtime.workspaceId,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    usePurpose: "THUMBNAIL_COMPOSITION",
    useContext: { platform: "YOUTUBE", territory: "AE", transformations: ["CROP"], attributionApplied: false },
    at: "2026-08-25T12:00:00.000Z",
  });
  const editorial = evaluateEditorialQualityGateV1({
    sourceReadiness: createEditorialSourceReadinessV1({ schemaVersion: "editorial-source-readiness.v1", subject: { storyId: PILOT_FIXTURES.story.id }, authority: { evaluatorId: "mediapilot.golden-evaluator", evaluatorVersion: 1, preflightSchemaVersion: 1 }, execution: "BLOCK", reasonCode: "INSUFFICIENT_VERIFIED_FACTS", verifiedFactIds: ["barrier-fact-001"] }),
    measurement: null,
  });
  const technical = evaluateTechnicalGatesV1(createTechnicalGateObservationsV1({
    schemaVersion: "technical-gate-observations.v1",
    workspaceId: runtime.workspaceId,
    audio: { evidenceStatus: "MISSING", entirelySilent: null, decision: null, assessmentHash: null },
    video: { evidenceStatus: "MISSING", verdict: null, qualityReportHash: null },
    duration: { evidenceStatus: "MISSING", durationMs: null },
    file: { evidenceStatus: "MISSING", declaredSha256: null, declaredBytes: null, observedSha256: null, observedBytes: null },
  }));
  const qualityControlInput = { schemaVersion: "create-quality-control-report.v1" as const, productionRun, rights: [rights], editorial, technical };
  const qualityControlInputHash = qualityControlPolicyAuthorityHash(qualityControlInput);
  const evidencePayload = { schemaVersion: "pre-thumbnail-quality-evidence.v1" as const, workspaceId: runtime.workspaceId, productionRunId: runtime.productionRunId, workflowRunId: runtime.workflowRunId, stepRunId: qualityStepId, finalMediaIdentity: "final-media.v1:barrier-proof", finalMediaObjectKey: "workspaces/barrier/final.mp4", finalMediaSha256: "a".repeat(64), finalMediaBytes: 100, finalMediaManifestHash: "b".repeat(64), qualityReport: { verdict: "PASS" }, qualityControlInput, qualityControlInputHash };
  const evidenceHash = createHash("sha256").update(canonicalizeJsonValue(evidencePayload), "utf8").digest("hex");
  const qualityEvidence = { ...evidencePayload, evidenceId: `pre-thumbnail-quality-evidence.v1:${evidenceHash}`, evidenceHash };
  await new PostgresPreThumbnailQualityEvidenceRepository(pool).persist(qualityEvidence);

  await new PostgresThumbnailCandidateSetRepository(pool).persist({
    schemaVersion: "thumbnail-candidate-set.v1", workspaceId: runtime.workspaceId,
    channelProfileId: PILOT_FIXTURES.channelProfile.id, productionRunId: runtime.productionRunId,
    workflowRunId: runtime.workflowRunId, stepRunId: thumbnailStepId,
    storyId: PILOT_FIXTURES.story.id, title: "REVUE HUMAINE",
    presentationProfileId: "barrier-profile", presentationProfileHash: "c".repeat(64),
    templateHash: officialThumbnailTemplateV1.contentHash,
    variants: passingReviewAuthorities(runtime).candidates,
  });

  const authorities = new PostgresProductionReviewAuthorityReader(pool);
  const frozen = await authorities.findForHumanDecision({ workspaceId: runtime.workspaceId, productionRunId: runtime.productionRunId });
  assert.equal(frozen?.qualityEvidence.qualityControlInputHash, qualityControlInputHash);
  assert.equal((frozen?.qualityControlInput.editorial as { reportHash?: string }).reportHash, editorial.reportHash);
  assert.equal(await authorities.findReviewerRole({ workspaceId: runtime.workspaceId, reviewerId: PILOT_FIXTURES.owner.id }), "OWNER");

  const decisions = new PostgresProductionReviewDecisionRepository(pool);
  await assert.rejects(() => new SubmitProductionReview(authorities, decisions).execute({ workspaceId: runtime.workspaceId, productionRunId: runtime.productionRunId, reviewerId: PILOT_FIXTURES.owner.id, decision: "REJECT", reason: "Divergent correlation must fail.", correlationId: "86000000-0000-4000-8000-000000000099", createId: () => "production-review-divergent-correlation" }), /WorkflowRun correlation authority/);
  const afterDivergent = await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM production_review_decisions WHERE production_run_id = $1", [runtime.productionRunId]);
  assert.equal(afterDivergent.rows[0]?.count, "0");
  const submitted = await new SubmitProductionReview(authorities, decisions).execute({ workspaceId: runtime.workspaceId, productionRunId: runtime.productionRunId, reviewerId: PILOT_FIXTURES.owner.id, decision: "REJECT", reason: "Human reviewer rejected the production.", correlationId: runtime.correlationId, createId: () => "production-review-reject-barrier-proof" });
  assert.equal(submitted.decision.thumbnailSelection, null);
  const correlations = await pool.query<{ decision_correlation: string; audit_correlation: string; job_correlation: string }>(`SELECT decision.decision_snapshot ->> 'correlationId' AS decision_correlation, audit.correlation_id AS audit_correlation, attempt.job_payload ->> 'correlationId' AS job_correlation FROM production_review_decisions AS decision JOIN audit_logs AS audit ON audit.resource_id = decision.production_run_id::text AND audit.action = 'PRODUCTION_REVIEW_DECISION_RECORDED' JOIN job_attempts AS attempt ON attempt.step_run_id = $2 WHERE decision.production_run_id = $1`, [runtime.productionRunId, submitted.job.stepRunId]);
  assert.deepEqual(correlations.rows[0], { decision_correlation: runtime.correlationId, audit_correlation: runtime.correlationId, job_correlation: runtime.correlationId });
  const queuedAttempt = await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM job_attempts WHERE step_run_id = $1 AND attempt_number = 1 AND status = 'QUEUED'", [submitted.job.stepRunId]);
  assert.equal(queuedAttempt.rows[0]?.count, "1");

  const reviewStep = await claimQueuedStep(runtime, "review.production");
  const reviewResult = await new ReviewProductionStepHandler(authorities, decisions).execute({ stepRun: reviewStep, signal: new AbortController().signal });
  assert.equal((reviewResult.outputRef as { decision: string }).decision, "REJECT");
  const versionAfterTerminalization = await pool.query<{ version: number }>("SELECT version FROM production_runs WHERE id = $1", [runtime.productionRunId]);
  const replayedReviewResult = await new ReviewProductionStepHandler(authorities, decisions).execute({ stepRun: reviewStep, signal: new AbortController().signal });
  assert.deepEqual(replayedReviewResult, reviewResult);
  const versionAfterReplay = await pool.query<{ version: number }>("SELECT version FROM production_runs WHERE id = $1", [runtime.productionRunId]);
  assert.deepEqual(versionAfterReplay.rows[0], versionAfterTerminalization.rows[0]);
  const rejectedEvidence = await pool.query<{ decision_count: string; qc_count: string }>("SELECT count(*)::text AS decision_count, count(quality_control_report)::text AS qc_count FROM production_review_decisions WHERE production_run_id = $1", [runtime.productionRunId]);
  assert.deepEqual(rejectedEvidence.rows[0], { decision_count: "1", qc_count: "0" });
  assert.equal(await new PostgresStepWorkerRepository(pool).complete({ stepRunId: reviewStep.id, jobAttemptId: reviewStep.jobAttemptId, workerId: reviewStep.leaseOwner, expectedVersion: reviewStep.version, outputRef: replayedReviewResult.outputRef }), true);
  const beforeTerminalProgress = await pool.query<{ step_key: string; status: string }>("SELECT step_key, status FROM step_runs WHERE workflow_run_id = $1 ORDER BY created_at, id", [runtime.workflowRunId]);
  assert.deepEqual(beforeTerminalProgress.rows.map((row) => row.status), beforeTerminalProgress.rows.map(() => "SUCCEEDED"), JSON.stringify(beforeTerminalProgress.rows));
  const terminal = await progress.execute({ workflowRunId: runtime.workflowRunId });
  assert.equal(terminal.productionStatus, "REJECTED");
  assert.equal(terminal.workflowStatus, "SUCCEEDED");
  const finalReviewStep = await pool.query<{ status: string }>("SELECT status FROM step_runs WHERE id = $1", [reviewStep.id]);
  assert.equal(finalReviewStep.rows[0]?.status, "SUCCEEDED");
});

test("PostgreSQL APPROVE reconciles the crash window with exact frozen QC and one durable correlation", async () => {
  const runtime = await createRuntime();
  const progress = new ProgressPreS11Workflow(new PostgresDurableDagProgressionRepository(pool));
  let waiting = false;
  for (let iteration = 0; iteration < 20; iteration += 1) {
    const queued = await pool.query<{ step_key: string }>("SELECT step_key FROM step_runs WHERE workflow_run_id = $1 AND status = 'QUEUED' ORDER BY created_at, id LIMIT 1", [runtime.workflowRunId]);
    const stepKey = queued.rows[0]?.step_key;
    if (stepKey === undefined) break;
    assert.equal(await completeQueuedStep(runtime, stepKey), true);
    const result = await progress.execute({ workflowRunId: runtime.workflowRunId });
    if (result.workflowStatus === "WAITING_REVIEW") { waiting = true; break; }
  }
  assert.equal(waiting, true);

  const steps = await pool.query<{ id: string; step_key: string }>("SELECT id, step_key FROM step_runs WHERE workflow_run_id = $1 AND step_key IN ('quality.run', 'media.thumbnail')", [runtime.workflowRunId]);
  const qualityStepId = steps.rows.find((row) => row.step_key === "quality.run")?.id;
  const thumbnailStepId = steps.rows.find((row) => row.step_key === "media.thumbnail")?.id;
  assert.ok(qualityStepId); assert.ok(thumbnailStepId);
  const frozen = passingReviewAuthorities(runtime);
  assert.equal(frozen.rights.verdict, "PASS"); assert.equal(frozen.editorial.verdict, "PASS"); assert.equal(frozen.technical.verdict, "PASS");
  const productionRun = { productionRunId: runtime.productionRunId, workspaceId: runtime.workspaceId, channelProfileId: PILOT_FIXTURES.channelProfile.id, storyId: PILOT_FIXTURES.story.id, formatType: "YOUTUBE_LONG" as const, strategyVersionId, templateVersionId };
  const qualityControlInput = { schemaVersion: "create-quality-control-report.v1" as const, productionRun, rights: [frozen.rights], editorial: frozen.editorial, technical: frozen.technical };
  const qualityControlInputHash = qualityControlPolicyAuthorityHash(qualityControlInput);
  const evidencePayload = { schemaVersion: "pre-thumbnail-quality-evidence.v1" as const, workspaceId: runtime.workspaceId, productionRunId: runtime.productionRunId, workflowRunId: runtime.workflowRunId, stepRunId: qualityStepId, finalMediaIdentity: "final-media.v1:approve-crash-proof", finalMediaObjectKey: "workspaces/approve/final.mp4", finalMediaSha256: "d".repeat(64), finalMediaBytes: 100, finalMediaManifestHash: "e".repeat(64), qualityReport: { verdict: "PASS", proof: "physical-final-media" }, qualityControlInput, qualityControlInputHash };
  const evidenceHash = createHash("sha256").update(canonicalizeJsonValue(evidencePayload), "utf8").digest("hex");
  await new PostgresPreThumbnailQualityEvidenceRepository(pool).persist({ ...evidencePayload, evidenceId: `pre-thumbnail-quality-evidence.v1:${evidenceHash}`, evidenceHash });
  await new PostgresThumbnailCandidateSetRepository(pool).persist({ schemaVersion: "thumbnail-candidate-set.v1", workspaceId: runtime.workspaceId, channelProfileId: PILOT_FIXTURES.channelProfile.id, productionRunId: runtime.productionRunId, workflowRunId: runtime.workflowRunId, stepRunId: thumbnailStepId, storyId: PILOT_FIXTURES.story.id, title: PILOT_FIXTURES.story.title, presentationProfileId: "approve-profile", presentationProfileHash: "f".repeat(64), templateHash: officialThumbnailTemplateV1.contentHash, variants: frozen.candidates });

  const authorities = new PostgresProductionReviewAuthorityReader(pool);
  const decisions = new PostgresProductionReviewDecisionRepository(pool);
  // This database/QC test uses a controlled storage port with real renderer checks.
  // The 019C composed test separately proves the production MinIO verifier.
  const thumbnailRenderer = new ProductionObjectStorageThumbnailRenderer(new MemoryStorage());
  const candidateScope = { workspaceId: runtime.workspaceId, channelProfileId: PILOT_FIXTURES.channelProfile.id };
  for (const item of frozen.candidates) await thumbnailRenderer.render(item.variant, candidateScope);
  const physicalVerifier = { async verifyAuthority(authority: HumanProductionReviewAuthority) { for (const item of authority.candidates.variants) await thumbnailRenderer.verify(item.variant, authority.candidates); } };
  const submitted = await new SubmitProductionReview(authorities, decisions, physicalVerifier).execute({ workspaceId: runtime.workspaceId, productionRunId: runtime.productionRunId, reviewerId: PILOT_FIXTURES.owner.id, decision: "APPROVE", reason: "Human reviewer approved exact frozen authorities.", correlationId: runtime.correlationId, selectedVariantId: "thumbnail-b", selectionExplanation: "The editor selected thumbnail B from the exact three durable candidates.", createId: () => "production-review-approve-crash-proof" });
  assert.equal(submitted.decision.thumbnailSelection?.selectedVariantId, "thumbnail-b");
  const correlations = await pool.query<{ decision_correlation: string; audit_correlation: string; job_correlation: string }>(`SELECT decision.decision_snapshot ->> 'correlationId' AS decision_correlation, audit.correlation_id AS audit_correlation, attempt.job_payload ->> 'correlationId' AS job_correlation FROM production_review_decisions AS decision JOIN audit_logs AS audit ON audit.resource_id = decision.production_run_id::text AND audit.action = 'PRODUCTION_REVIEW_DECISION_RECORDED' JOIN job_attempts AS attempt ON attempt.step_run_id = $2 WHERE decision.production_run_id = $1`, [runtime.productionRunId, submitted.job.stepRunId]);
  assert.deepEqual(correlations.rows[0], { decision_correlation: runtime.correlationId, audit_correlation: runtime.correlationId, job_correlation: runtime.correlationId });

  const reviewStep = await claimQueuedStep(runtime, "review.production");
  const handler = new ReviewProductionStepHandler(authorities, decisions, physicalVerifier);
  const first = await handler.execute({ stepRun: reviewStep, signal: new AbortController().signal });
  const firstOutput = first.outputRef as { decision: string; qualityControlReport: unknown };
  assert.equal(firstOutput.decision, "APPROVE");
  const firstReport = rehydrateQualityControlReportV1(firstOutput.qualityControlReport);
  assert.equal(firstReport.verdict, "PASS");
  const versionAfterTerminalization = await pool.query<{ version: number; status: string }>("SELECT version, status FROM production_runs WHERE id = $1", [runtime.productionRunId]);
  assert.equal(versionAfterTerminalization.rows[0]?.status, "COMPLETED");
  await assert.rejects(() => decisions.terminalize({ decision: { ...submitted.decision, reason: "divergent decision" }, qcReport: firstReport }), /decision disappeared or diverged/);
  await assert.rejects(() => decisions.terminalize({ decision: submitted.decision, qcReport: { ...firstReport, reportHash: "0".repeat(64) } }), /QC report diverges/);

  const replay = await handler.execute({ stepRun: reviewStep, signal: new AbortController().signal });
  assert.deepEqual(replay, first);
  const versionAfterReplay = await pool.query<{ version: number; status: string }>("SELECT version, status FROM production_runs WHERE id = $1", [runtime.productionRunId]);
  assert.deepEqual(versionAfterReplay.rows[0], versionAfterTerminalization.rows[0]);
  const stored = await pool.query<{ decision_count: string; qc_count: string; quality_control_report: unknown }>("SELECT count(*) OVER ()::text AS decision_count, count(quality_control_report) OVER ()::text AS qc_count, quality_control_report FROM production_review_decisions WHERE production_run_id = $1", [runtime.productionRunId]);
  assert.equal(stored.rows[0]?.decision_count, "1"); assert.equal(stored.rows[0]?.qc_count, "1");
  const storedReport = rehydrateQualityControlReportV1(stored.rows[0]?.quality_control_report);
  assert.deepEqual(storedReport, firstReport);
  assert.equal(storedReport.gates.rights.policyReports[0]?.reportHash, frozen.rights.reportHash);
  assert.equal(storedReport.gates.editorial.policyReports[0]?.reportHash, frozen.editorial.reportHash);
  assert.equal(storedReport.gates.technical.policyReports[0]?.reportHash, frozen.technical.reportHash);
  assert.equal(storedReport.gates.thumbnail.selection?.selectionHash, submitted.decision.thumbnailSelection?.selectionHash);

  assert.equal(await new PostgresStepWorkerRepository(pool).complete({ stepRunId: reviewStep.id, jobAttemptId: reviewStep.jobAttemptId, workerId: reviewStep.leaseOwner, expectedVersion: reviewStep.version, outputRef: replay.outputRef }), true);
  const terminal = await progress.execute({ workflowRunId: runtime.workflowRunId });
  assert.equal(terminal.productionStatus, "COMPLETED"); assert.equal(terminal.workflowStatus, "SUCCEEDED");
  const finalReviewStep = await pool.query<{ status: string }>("SELECT status FROM step_runs WHERE id = $1", [reviewStep.id]);
  assert.equal(finalReviewStep.rows[0]?.status, "SUCCEEDED");
});
