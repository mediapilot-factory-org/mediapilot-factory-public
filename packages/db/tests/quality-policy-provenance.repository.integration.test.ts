import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "pg";

import {
  createAssetUsageLedgerEntryV1,
  createAsset,
  createEditorialQualityMeasurementV1,
  createEditorialSourceReadinessV1,
  createTechnicalGateObservationsV1,
  editorialQualityDimensionDefinitionsV1,
  evaluateAssetRightsV1,
  evaluateEditorialQualityGateV1,
  evaluateRightsAutomationGateV1,
  evaluateTechnicalGatesV1,
  type TemplateVersionV1,
  publishRightsPolicyV1,
  rightsHumanReviewCategories,
  validateRightsSourceProfileV1,
} from "@mediapilot/domain";

import {
  QualityRunStepHandler,
  type QualityRunAuthority,
} from "@mediapilot/application";

import {
  PostgresAssetUsageLedgerRepository,
  PostgresEditorialGoldenEvaluationRepository,
  PostgresPreThumbnailQualityEvidenceRepository,
  PostgresQualityPolicyEvaluationEvidenceRepository,
  PostgresQualityPolicyProvenanceMaterializer,
  PostgresQualityRunPolicyAuthorityRepository,
  PostgresStoryRepository,
  createDatabasePool,
  publishPromptsV1,
} from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";
import { seedCurrentAuthorityPair } from "./helpers/story-authority-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1") {
  throw new Error("Quality policy provenance integration requires disposable PostgreSQL.");
}
const requiredDatabaseUrl: string = databaseUrl;

const provenanceDatabaseName = `quality_policy_provenance_${process.pid}_test`;

function databaseUrlFor(name: string): string {
  const url = new URL(requiredDatabaseUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

async function withAdmin<T>(operation: (client: Client) => Promise<T>): Promise<T> {
  const url = new URL(requiredDatabaseUrl);
  url.pathname = "/postgres";
  const client = new Client({ connectionString: url.toString() });
  try {
    await client.connect();
    return await operation(client);
  } finally {
    await client.end();
  }
}

async function dropDatabase(): Promise<void> {
  await withAdmin(async (client) => {
    await client.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
      [provenanceDatabaseName],
    );
    await client.query(`DROP DATABASE IF EXISTS "${provenanceDatabaseName}"`);
  });
}

const provenanceDatabaseUrl = databaseUrlFor(provenanceDatabaseName);
const pool = createDatabasePool({ connectionString: provenanceDatabaseUrl, maxConnections: 4 });
const golden = new PostgresEditorialGoldenEvaluationRepository(pool);
const evidence = new PostgresQualityPolicyEvaluationEvidenceRepository(pool);
const authorities = new PostgresQualityRunPolicyAuthorityRepository(pool);
const productionRunId = "9c000000-0000-4000-8000-000000000001";
const workflowRunId = "9c000000-0000-4000-8000-000000000002";
const qualityStepRunId = "9c000000-0000-4000-8000-000000000007";
const scriptVersionId = "9c000000-0000-4000-8000-000000000003";
const reviewDecisionId = "9c000000-0000-4000-8000-000000000004";
const correlationId = "9c000000-0000-4000-8000-000000000005";
const artifactId = "9c000000-0000-4000-8000-000000000006";
const assetVersionId = "s10bis-017-quality-provenance-asset-v1";
const rightsDecisionId = "s10bis-017-quality-provenance-rights-v1";
const finalMediaIdentity = `final-media.v1:${"a".repeat(64)}`;
const finalMediaManifestHash = "b".repeat(64);
const finalMediaSha256 = "c".repeat(64);
const finalMediaBytes = 4_096;
const finalMediaDurationMs = 650_000;
const renderPlanId = "s10bis-017-quality-render-plan-v1";
const renderPlanHash = "4".repeat(64);
const audioMixManifestHash = "5".repeat(64);
const strategyVersionId = "9c000000-0000-4000-8000-000000000011";
const templateVersionId = "9c000000-0000-4000-8000-000000000012";

async function clearFixture(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query("DELETE FROM pre_thumbnail_quality_evidence WHERE production_run_id = $1", [productionRunId]);
    await client.query("DELETE FROM production_quality_policy_authorities WHERE production_run_id = $1", [productionRunId]);
    await client.query("DELETE FROM quality_policy_evaluation_evidence WHERE production_run_id = $1", [productionRunId]);
    await client.query("DELETE FROM editorial_golden_evaluations WHERE script_version_id = $1", [scriptVersionId]);
    await client.query("DELETE FROM script_review_decisions WHERE script_version_id = $1", [scriptVersionId]);
    await client.query("DELETE FROM artifacts WHERE production_run_id = $1", [productionRunId]);
    await client.query("DELETE FROM asset_usage_ledger_entries WHERE production_run_id = $1", [productionRunId]);
    await client.query(
      "DELETE FROM step_runs WHERE id = ANY($1::uuid[])",
      [[qualityStepRunId]],
    );
    await client.query("UPDATE production_runs SET workflow_run_id = NULL WHERE id = $1", [productionRunId]);
    await client.query("DELETE FROM workflow_runs WHERE id = $1", [workflowRunId]);
    await client.query("DELETE FROM production_runs WHERE id = $1", [productionRunId]);
    await client.query("DELETE FROM script_versions WHERE id = $1", [scriptVersionId]);
    await client.query("DELETE FROM asset_catalog_rights_decisions WHERE decision_id = $1", [rightsDecisionId]);
    await client.query("DELETE FROM asset_catalog_versions WHERE asset_version_id = $1", [assetVersionId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

function rightsEvidence() {
  const useContext = Object.freeze({
    platform: "YOUTUBE",
    territory: "AE",
    transformations: Object.freeze(["CROP"]),
    attributionApplied: true,
  });
  const item = createAsset({
    id: "s10bis-017-quality-provenance-asset",
    workspaceId: PILOT_FIXTURES.workspace.id,
    assetType: "IMAGE",
    title: "Immutable quality provenance asset",
    metadata: {
      objectKey: `workspaces/${PILOT_FIXTURES.workspace.id}/assets/quality-provenance.jpg`,
      mimeType: "image/jpeg",
      sizeBytes: 1_024,
      sha256: "d".repeat(64),
      dimensions: { width: 1_920, height: 1_080 },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Licensed library" },
      sourceUrl: { status: "KNOWN", value: "https://assets.example.test/quality.jpg" },
      sourceIdentifier: { status: "KNOWN", value: "quality-asset-001" },
      occurredAt: { status: "KNOWN", value: new Date("2026-08-20T08:00:00.000Z") },
      author: { status: "KNOWN", value: "Licensed creator" },
    },
    createdAt: new Date("2026-08-20T09:00:00.000Z"),
  });
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId: "s10bis-017-quality-rights-profile",
    profileVersion: "1.0.0",
    workspaceId: PILOT_FIXTURES.workspace.id,
    scope: "WORKSPACE",
    channelProfileId: null,
    sourceCategory: "LICENSED_LIBRARY",
    status: "VALIDATED",
    defaultDecision: "ALLOW",
    requiredEvidenceKinds: ["LICENSE_MANIFEST"],
    requiredProvenanceFields: ["source"],
    restrictions: [],
    validatedBy: PILOT_FIXTURES.owner.id,
    validatedAt: "2026-08-20T10:00:00.000Z",
    validFrom: "2026-08-20T10:00:00.000Z",
    validUntil: null,
  });
  const policy = publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1",
    policyId: "s10bis-017-quality-rights-policy",
    policyVersion: "1.0.0",
    workspaceId: PILOT_FIXTURES.workspace.id,
    status: "PUBLISHED",
    sourceProfiles: [profile],
    decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"],
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: PILOT_FIXTURES.owner.id,
    publishedAt: "2026-08-20T11:00:00.000Z",
  });
  const decision = evaluateAssetRightsV1({
    decisionId: rightsDecisionId,
    assetVersionId,
    asset: item,
    sourceCategory: "LICENSED_LIBRARY",
    policy,
    workspaceSourceProfileId: profile.profileId,
    channelSourceProfileId: null,
    evidence: [{
      evidenceId: "s10bis-017-quality-license",
      assetVersionId,
      evidenceKind: "LICENSE_MANIFEST",
      contentHash: "e".repeat(64),
      evidenceObjectKey: `workspaces/${PILOT_FIXTURES.workspace.id}/rights/quality-license`,
      status: "VERIFIED",
      verifiedAt: "2026-08-20T10:00:00.000Z",
      validFrom: "2026-08-20T10:00:00.000Z",
      validUntil: null,
    }],
    humanDecision: null,
    parentDecisions: [],
    context: {
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      usePurpose: "RENDER_PLAN_FREEZE",
      useContext,
      evaluatedAt: "2026-08-21T12:00:00.000Z",
    },
  });
  return {
    item,
    decision,
    report: evaluateRightsAutomationGateV1({
      decision,
      assetVersionId,
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      usePurpose: "RENDER_PLAN_FREEZE",
      useContext,
      at: decision.evaluatedAt,
    }),
  };
}

const dimensions = editorialQualityDimensionDefinitionsV1.map((definition) => ({
  key: definition.key,
  score: definition.weight,
  notes: [`${definition.key} passed the authoritative Golden evaluation.`],
}));
const sourceReadiness = createEditorialSourceReadinessV1({
  schemaVersion: "editorial-source-readiness.v1",
  subject: { storyId: PILOT_FIXTURES.story.id },
  authority: {
    evaluatorId: "mediapilot.golden-evaluator",
    evaluatorVersion: 1,
    preflightSchemaVersion: 1,
  },
  execution: "GENERATE",
  reasonCode: null,
  verifiedFactIds: [PILOT_FIXTURES.storyFacts[0]!.id, PILOT_FIXTURES.storyFacts[1]!.id],
});
const measurement = createEditorialQualityMeasurementV1({
  schemaVersion: "editorial-quality-measurement.v1",
  subject: { scriptVersionId },
  authority: {
    evaluatorId: "mediapilot.golden-evaluator",
    evaluatorVersion: 1,
    policyId: "mediapilot-editorial-score-v1",
    policySchemaVersion: 1,
  },
  score: 100,
  dimensions,
  hardFailures: [],
  reviewReasons: [],
});
const technicalObservations = createTechnicalGateObservationsV1({
  schemaVersion: "technical-gate-observations.v1",
  workspaceId: PILOT_FIXTURES.workspace.id,
  audio: {
    evidenceStatus: "VALID",
    entirelySilent: false,
    decision: "PASS",
    assessmentHash: "f".repeat(64),
  },
  video: {
    evidenceStatus: "VALID",
    verdict: "PASS",
    qualityReportHash: "1".repeat(64),
  },
  duration: { evidenceStatus: "VALID", durationMs: finalMediaDurationMs },
  file: {
    evidenceStatus: "VALID",
    declaredSha256: finalMediaSha256,
    declaredBytes: finalMediaBytes,
    observedSha256: finalMediaSha256,
    observedBytes: finalMediaBytes,
  },
});
let frozenTemplate: TemplateVersionV1;
const technicalReport = () => evaluateTechnicalGatesV1(technicalObservations, frozenTemplate);

test.before(async () => {
  await dropDatabase();
  await withAdmin(async (client) => {
    await client.query(`CREATE DATABASE "${provenanceDatabaseName}"`);
  });
  await runMigrations({ connectionString: provenanceDatabaseUrl, direction: "up" });
  await seedPilotProfile({ connectionString: provenanceDatabaseUrl });
  await clearFixture();
  await pool.query(
    "UPDATE channel_profiles SET language = 'fr-FR' WHERE id = $1",
    [PILOT_FIXTURES.channelProfile.id],
  );
  const frozenPair = await seedCurrentAuthorityPair(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    actorId: PILOT_FIXTURES.owner.id,
    strategyVersionId,
    templateVersionId,
    versionNumber: 1,
    editorialLanguage: "fr-FR",
    templateDuration: {
      formatClass: "DOCUMENTARY_LAUNCH",
      minimumDesiredMs: 480_000,
      targetMs: 600_000,
      maximumDesiredMs: 720_000,
      audioMasterAuthoritative: true,
    },
  });
  frozenTemplate = frozenPair.template.content;
  const prompts = await publishPromptsV1(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    publishedBy: PILOT_FIXTURES.owner.id,
    publishedAt: new Date("2026-08-23T09:00:00.000Z"),
  });
  const scriptPrompt = prompts.find(
    (prompt) => prompt.definition.key === "script.youtube-long.fr",
  );
  assert.ok(scriptPrompt);
  await new PostgresStoryRepository(pool).approve({
    workspaceId: PILOT_FIXTURES.workspace.id,
    storyId: PILOT_FIXTURES.story.id,
    approvedBy: PILOT_FIXTURES.owner.id,
    expectedVersion: PILOT_FIXTURES.story.version,
    correlationId,
  });
  const rights = rightsEvidence();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(
      `INSERT INTO production_runs (
         id, workspace_id, channel_profile_id, story_id, format_type, status,
         strategy_version_id, template_version_id, requested_by
       ) VALUES ($1,$2,$3,$4,'YOUTUBE_LONG','RUNNING',$5,$6,$7)`,
      [productionRunId, PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.channelProfile.id,
        PILOT_FIXTURES.story.id, strategyVersionId,
        templateVersionId, PILOT_FIXTURES.owner.id],
    );
    await client.query(
      `INSERT INTO workflow_runs (
         id, workspace_id, workflow_definition_id, production_run_id, status,
         current_stage, correlation_id, started_at
       ) VALUES ($1,$2,$3,$4,'RUNNING','quality.run',$5,now())`,
      [workflowRunId, PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.workflowDefinition.id,
        productionRunId, correlationId],
    );
    await client.query("UPDATE production_runs SET workflow_run_id = $2 WHERE id = $1", [productionRunId, workflowRunId]);
    await client.query(
      `INSERT INTO step_runs (
         id, workflow_run_id, step_key, status, attempt_count, max_attempts,
         max_manual_retries, lease_owner, lease_expires_at, started_at
       ) VALUES ($1,$2,'quality.run','RUNNING',1,1,0,'quality-worker',
         now() + interval '5 minutes',now())`,
      [qualityStepRunId, workflowRunId],
    );
    await client.query(
      `INSERT INTO script_versions (
         id, story_id, version_number, format_key, prompt_version_id,
         provider_run_id, language, story_version, facts_version,
         output_schema_id, input_hash, output_hash, structured_output,
         title_candidate, script_text, word_count, estimated_duration_ms,
         fact_map, status, approved_by, approved_at
       ) VALUES (
         $1,$2,1,'youtube-long',$3,NULL,'fr-FR',$4,$5,
         'mediapilot://prompts/script/output/v1',$6,$7,$8::jsonb,
         'Repository provenance contract','Durable approved repository fixture.',
         4,$9,'{}'::jsonb,'APPROVED',$10,now()
       )`,
      [
        scriptVersionId,
        PILOT_FIXTURES.story.id,
        scriptPrompt.version.id,
        PILOT_FIXTURES.story.version,
        PILOT_FIXTURES.story.factsVersion,
        "7".repeat(64),
        "8".repeat(64),
        JSON.stringify({ titleCandidate: "Repository provenance contract" }),
        finalMediaDurationMs,
        PILOT_FIXTURES.owner.id,
      ],
    );
    const decisionSnapshot = {
      schemaVersion: "script-review-decision.v1",
      decisionId: reviewDecisionId,
      workspaceId: PILOT_FIXTURES.workspace.id,
      scriptVersionId,
      reviewerId: PILOT_FIXTURES.owner.id,
      decision: "APPROVE",
      reason: "Repository contract fixture approval.",
      correlationId,
    };
    await client.query(
      `INSERT INTO script_review_decisions (
         id, workspace_id, script_version_id, reviewer_id, decision,
         reason, correlation_id, decision_snapshot
       ) VALUES ($1,$2,$3,$4,'APPROVE',$5,$6,$7::jsonb)`,
      [reviewDecisionId, PILOT_FIXTURES.workspace.id, scriptVersionId,
        PILOT_FIXTURES.owner.id, decisionSnapshot.reason, correlationId,
        JSON.stringify(decisionSnapshot)],
    );
    await client.query(
      `INSERT INTO asset_catalog_versions (
         asset_version_id, asset_id, workspace_id, asset_snapshot, tags,
         entities, provenance_complete
       ) VALUES ($1,$2,$3,$4::jsonb,'[]'::jsonb,'[]'::jsonb,true)`,
      [assetVersionId, rights.item.id, PILOT_FIXTURES.workspace.id,
        JSON.stringify({ id: rights.item.id, workspaceId: PILOT_FIXTURES.workspace.id })],
    );
    await client.query(
      `INSERT INTO asset_catalog_rights_decisions (
         decision_id, asset_version_id, workspace_id, channel_profile_id,
         use_purpose, use_context_snapshot, decision_hash, decision_snapshot,
         evaluated_at
       ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb,$9)`,
      [rights.decision.decisionId, assetVersionId, PILOT_FIXTURES.workspace.id,
        PILOT_FIXTURES.channelProfile.id, rights.decision.usePurpose,
        JSON.stringify(rights.decision.useContext), rights.decision.decisionHash,
        JSON.stringify(rights.decision), rights.decision.evaluatedAt],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  await pool.query(
    `INSERT INTO artifacts (
       id, workspace_id, production_run_id, artifact_type, object_key,
       mime_type, size_bytes, sha256, duration_ms, metadata, status,
       created_at, ready_at
     ) VALUES ($1,$2,$3,'VIDEO_MASTER',$4,'video/mp4',$5,$6,$7,$8::jsonb,
       'READY',now(),now())`,
    [artifactId, PILOT_FIXTURES.workspace.id, productionRunId,
      `workspaces/${PILOT_FIXTURES.workspace.id}/quality/final.mp4`, finalMediaBytes,
      finalMediaSha256, finalMediaDurationMs, JSON.stringify({
        artifactId,
        generationKey: `render-video.v1:${"4".repeat(64)}`,
        scriptVersionId,
        voiceConfigVersion: "voice-v1",
        renderPlanId,
        frozenRenderPlanContentHash: renderPlanHash,
        finalMediaIdentity,
        finalMediaManifestContentHash: finalMediaManifestHash,
        audioMixManifestContentHash: audioMixManifestHash,
        audioMixQualityAssessmentHash: "f".repeat(64),
        audioMixQualityDecision: "PASS",
        audioMixEntirelySilent: false,
      })],
  );
  const recorded = await new PostgresAssetUsageLedgerRepository(pool).record(
    createAssetUsageLedgerEntryV1({
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      usageKind: "RENDER_PLAN",
      assetId: rights.item.id,
      assetVersionId,
      assetSha256: rights.item.metadata.sha256,
      derivative: null,
      context: {
        storyId: PILOT_FIXTURES.story.id,
        sceneId: "quality-scene-1",
        usageSlot: "primary",
        renderPlanId,
        renderPlanVersion: "1",
        renderPlanHash,
        productionRunId,
        publicationId: null,
        publicationVersion: null,
        publicationHash: null,
      },
      rightsDecision: rights.decision,
      occurredAt: "2026-08-21T12:05:00.000Z",
    }),
  );
  assert.equal(recorded.outcome, "RECORDED");
});

test.after(async () => {
  try {
    await clearFixture();
  } finally {
    await pool.end();
    await dropDatabase();
  }
});

test("rejects a self-consistent passing Editorial report without exact Golden source evidence", async () => {
  const fabricatedReport = evaluateEditorialQualityGateV1({ sourceReadiness, measurement });
  await assert.rejects(
    evidence.record({
      workspaceId: PILOT_FIXTURES.workspace.id,
      productionRunId,
      workflowRunId,
      gate: "EDITORIAL",
      report: fabricatedReport,
      sourceType: "GOLDEN_EDITORIAL_EVALUATION",
      sourceEvidenceId: `golden-editorial:${scriptVersionId}:${measurement.measurementHash}`,
      sourceEvidenceHash: measurement.measurementHash,
    }),
    /no matching immutable upstream provenance/,
  );
});

function qualityRunHandler() {
  const manifest = {
    contentHash: finalMediaManifestHash,
    media: {
      container: "mp4" as const,
      durationMs: finalMediaDurationMs,
      videoStreamCount: 1 as const,
      audioStreamCount: 1 as const,
      subtitleStreamCount: 0 as const,
      video: {
        codecName: "h264" as const,
        profile: "High" as const,
        pixelFormat: "yuv420p" as const,
        width: 1_920 as const,
        height: 1_080 as const,
        frameRate: "30/1" as const,
        timeBase: "1/90000" as const,
      },
      audio: {
        codecName: "aac" as const,
        profile: "LC" as const,
        sampleRateHertz: 48_000 as const,
        channels: 2 as const,
        channelLayout: "stereo" as const,
      },
    },
  } as QualityRunAuthority["finalMediaManifest"];
  const authority: QualityRunAuthority = {
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId,
    workflowRunId,
    stepRunId: qualityStepRunId,
    finalMediaIdentity,
    finalMediaObjectKey: `workspaces/${PILOT_FIXTURES.workspace.id}/quality/final.mp4`,
    finalMediaSha256,
    finalMediaManifest: manifest,
    finalMediaFile: {
      path: "/controlled/quality/final.mp4",
      sha256: finalMediaSha256,
      bytes: finalMediaBytes,
      async cleanup() {},
    },
    runtime: { reportHash: "6".repeat(64) } as QualityRunAuthority["runtime"],
  };
  let inspections = 0;
  const handler = new QualityRunStepHandler(
    { async findForQualityRun() { return authority; } },
    new PostgresPreThumbnailQualityEvidenceRepository(pool),
    {
      async inspect() {
        inspections += 1;
        return {
          schemaVersion: "ffprobe-media-observations.v1" as const,
          container: "mp4" as const,
          durationMs: finalMediaDurationMs,
          videoStreamCount: 1,
          audioStreamCount: 1,
          subtitleStreamCount: 0,
          video: {
            codec: "h264" as const,
            profile: "High" as const,
            pixelFormat: "yuv420p" as const,
            width: 1_920,
            height: 1_080,
            frameRate: "30/1" as const,
            timeBase: "1/90000" as const,
          },
        };
      },
    },
    authorities,
    new PostgresQualityPolicyProvenanceMaterializer(pool),
  );
  return {
    handler,
    inspections: () => inspections,
    input: {
      stepRun: {
        id: qualityStepRunId,
        workflowRunId,
        stepKey: "quality.run",
        status: "RUNNING" as const,
        attemptCount: 1,
        maxAttempts: 1,
        manualRetryCount: 0,
        manualRetry: false,
        leaseOwner: "quality-worker",
        leaseExpiresAt: new Date("2099-08-25T12:00:00.000Z"),
        inputRef: null,
        version: 1,
        jobAttemptId: "quality-attempt-1",
      },
      signal: new AbortController().signal,
    },
  };
}

test("quality.run fails closed without genuine Golden evidence and creates no policy authority", async () => {
  const golden = await pool.query(
    "SELECT 1 FROM editorial_golden_evaluations WHERE script_version_id = $1",
    [scriptVersionId],
  );
  assert.equal(golden.rowCount, 0);
  const runtime = qualityRunHandler();
  await assert.rejects(
    runtime.handler.execute(runtime.input),
    { code: "QUALITY_RUN_FAILED" },
  );
  const persisted = await pool.query(
    "SELECT 1 FROM production_quality_policy_authorities WHERE production_run_id = $1",
    [productionRunId],
  );
  assert.equal(persisted.rowCount, 0);
});

test("rejects fabricated Technical audio provenance against the immutable FinalMedia metadata", async () => {
  const fabricated = evaluateTechnicalGatesV1(createTechnicalGateObservationsV1({
    schemaVersion: "technical-gate-observations.v1",
    workspaceId: PILOT_FIXTURES.workspace.id,
    audio: {
      evidenceStatus: "VALID",
      entirelySilent: false,
      decision: "PASS",
      assessmentHash: "0".repeat(64),
    },
    video: technicalObservations.video,
    duration: technicalObservations.duration,
    file: technicalObservations.file,
  }), frozenTemplate);
  await assert.rejects(
    evidence.record({
      workspaceId: PILOT_FIXTURES.workspace.id,
      productionRunId,
      workflowRunId,
      gate: "TECHNICAL",
      report: fabricated,
      sourceType: "FINAL_MEDIA_TECHNICAL_EVIDENCE",
      sourceEvidenceId: finalMediaIdentity,
      sourceEvidenceHash: finalMediaManifestHash,
    }),
    /no matching immutable upstream provenance/,
  );
});

test("rejects a valid historical duration report for a run frozen to the documentary profile", async () => {
  const historical = evaluateTechnicalGatesV1(technicalObservations);
  assert.equal(historical.verdict, "WARNING");
  await assert.rejects(evidence.record({
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId,
    workflowRunId,
    gate: "TECHNICAL",
    report: historical,
    sourceType: "FINAL_MEDIA_TECHNICAL_EVIDENCE",
    sourceEvidenceId: finalMediaIdentity,
    sourceEvidenceHash: finalMediaManifestHash,
  }), { code: "TECHNICAL_GATE_EVIDENCE_INVALID" });
});

test("assembles only system-produced reports bound to immutable Rights, Golden, and FinalMedia evidence", async () => {
  const rights = rightsEvidence();
  const editorial = await golden.record({
    workspaceId: PILOT_FIXTURES.workspace.id,
    storyId: PILOT_FIXTURES.story.id,
    scriptVersionId,
    sourceReadiness,
    measurement,
  });
  await evidence.record({
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId,
    workflowRunId,
    gate: "RIGHTS",
    report: rights.report,
    sourceType: "ASSET_RIGHTS_LEDGER",
    sourceEvidenceId: rights.decision.decisionId,
    sourceEvidenceHash: rights.decision.decisionHash,
  });
  await evidence.record({
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId,
    workflowRunId,
    gate: "EDITORIAL",
    report: editorial.report,
    sourceType: "GOLDEN_EDITORIAL_EVALUATION",
    sourceEvidenceId: editorial.sourceEvidenceId,
    sourceEvidenceHash: editorial.sourceEvidenceHash,
  });
  await evidence.record({
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId,
    workflowRunId,
    gate: "TECHNICAL",
    report: technicalReport(),
    sourceType: "FINAL_MEDIA_TECHNICAL_EVIDENCE",
    sourceEvidenceId: finalMediaIdentity,
    sourceEvidenceHash: finalMediaManifestHash,
  });

  const authority = await authorities.findForQualityRun({
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId,
    workflowRunId,
  });
  assert.ok(authority);
  assert.equal(authority.editorial.reportHash, editorial.report.reportHash);
  assert.equal(authority.rights[0]?.reportHash, rights.report.reportHash);
  assert.equal(authority.technical.reportHash, technicalReport().reportHash);
  assert.equal(authority.technical.policyVersion, "1.1.0");
  assert.equal(authority.technical.verdict, "PASS");

  const producers = await pool.query<{
    produced_by_type: string;
    produced_by_id: string;
  }>(
    `SELECT produced_by_type, produced_by_id
     FROM quality_policy_evaluation_evidence
     WHERE production_run_id = $1 ORDER BY gate`,
    [productionRunId],
  );
  assert.equal(producers.rowCount, 3);
  assert.equal(producers.rows.every((row) => row.produced_by_type === "SYSTEM"), true);
  assert.deepEqual(
    new Set(producers.rows.map((row) => row.produced_by_id)),
    new Set([
      "mediapilot.rights-automation",
      "mediapilot.golden-evaluator",
      "mediapilot.technical-master-gates",
    ]),
  );
  await assert.rejects(
    pool.query(
      "UPDATE editorial_golden_evaluations SET report_hash = $2 WHERE script_version_id = $1",
      [scriptVersionId, "0".repeat(64)],
    ),
    /immutable/,
  );
});

test("rejects a different valid passing Editorial report against an existing Golden identity", async () => {
  const divergentDimensions = dimensions.map((dimension, index) => ({
    ...dimension,
    score: index === 0 ? dimension.score - 1 : dimension.score,
  }));
  const divergentMeasurement = createEditorialQualityMeasurementV1({
    schemaVersion: "editorial-quality-measurement.v1",
    subject: { scriptVersionId },
    authority: measurement.authority,
    score: 99,
    dimensions: divergentDimensions,
    hardFailures: [],
    reviewReasons: [],
  });
  const divergentReport = evaluateEditorialQualityGateV1({
    sourceReadiness,
    measurement: divergentMeasurement,
  });
  await assert.rejects(
    evidence.record({
      workspaceId: PILOT_FIXTURES.workspace.id,
      productionRunId,
      workflowRunId,
      gate: "EDITORIAL",
      report: divergentReport,
      sourceType: "GOLDEN_EDITORIAL_EVALUATION",
      sourceEvidenceId: `golden-editorial:${scriptVersionId}:${divergentMeasurement.measurementHash}`,
      sourceEvidenceHash: divergentMeasurement.measurementHash,
    }),
    /no matching immutable upstream provenance/,
  );
});
