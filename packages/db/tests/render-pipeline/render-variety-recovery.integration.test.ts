import { pinLegacyThumbnailMigrationFixture } from "../helpers/thumbnail-profile-migration-fixture.js";
import { execFileSync } from "node:child_process";
import { rehydrateRenderVarietyRecoveryEvidenceV1, hashRenderRecoveryValueV1 } from "@mediapilot/application";
import assert from "node:assert/strict";
import test from "node:test";

import {
  PRE_S11_WORKFLOW_DEFINITION_ID, createResolvedAssetsOutputV1, buildRenderPlanSourceV1,
  type RenderAssetAuthorityReader,
} from "@mediapilot/application";
import {
  approvedVarietyPolicyV1, createAsset, createAssetFetchSourceProfileV1, evaluateAssetIngestionV1,
  evaluateAssetRightsV1, prepareAssetFetchRequestV1, publishRightsPolicyV1, rightsHumanReviewCategories,
  secureAssetIngestionPolicyV1, validateRightsSourceProfileV1, JobIdentityV1,
  type Asset, type AssetContentInspectionV1, type AssetFetchedCandidateV1, type RightsDecisionV1,
  computeNarrativeTimingContentHashV1,
  createNarrativeTiming,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  evaluateVarietyV1,
} from "@mediapilot/domain";
import { Client } from "pg";

import {
  PostgresRenderPipelineAuthorityReader, PostgresAssetCatalogRepository, PostgresAssetResolutionSnapshotRepository,
  PostgresWorkflowDeadLetterRepository,
  PostgresRenderPlanFreezeRepository,
  PostgresStoryRepository,
  createDatabasePool,
  publishPromptsV1,
  publishYoutubeLongformPreS11WorkflowV2,
} from "../../src/index.js";
import { runMigrations } from "../../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../../src/seed/seed-pilot-profile.js";
import { seedCurrentAuthorityPair } from "../helpers/story-authority-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1" || process.env.MEDIAPILOT_DB_SEED !== "1" || !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) {
  throw new Error("Render pipeline authority integration tests require disposable seeded PostgreSQL.");
}

const databaseName = `render_variety_recovery_${process.pid}_test`;
const ids = Object.freeze({
  asset:"8e000000-0000-4000-8000-000000000019", assetVersion:"8e000000-0000-4000-8000-000000000020",
  resolveStep:"8e000000-0000-4000-8000-000000000021", videoStep:"8e000000-0000-4000-8000-000000000022",
  strategy: "8e000000-0000-4000-8000-000000000001",
  template: "8e000000-0000-4000-8000-000000000002",
  production: "8e000000-0000-4000-8000-000000000003",
  workflow: "8e000000-0000-4000-8000-000000000004",
  buildStep: "8e000000-0000-4000-8000-000000000005",
  voiceStep: "8e000000-0000-4000-8000-000000000006",
  script: "8e000000-0000-4000-8000-000000000007",
  unit1: "8e000000-0000-4000-8000-000000000008",
  unit2: "8e000000-0000-4000-8000-000000000009",
  unit3: "8e000000-0000-4000-8000-000000000010",
  artifact: "8e000000-0000-4000-8000-000000000011",
  generation: "8e000000-0000-4000-8000-000000000012",
  timing: "8e000000-0000-4000-8000-000000000013",
  correlation: "8e000000-0000-4000-8000-000000000014",
});

function urlFor(name: string): string {
  const url = new URL(databaseUrl!);
  url.pathname = `/${name}`;
  return url.toString();
}

async function admin<T>(operation: (client: Client) => Promise<T>): Promise<T> {
  const url = new URL(databaseUrl!);
  url.pathname = "/postgres";
  const client = new Client({ connectionString: url.toString() });
  try { await client.connect(); return await operation(client); } finally { await client.end(); }
}

async function dropDatabase(): Promise<void> {
  await admin(async (client) => {
    await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [databaseName]);
    await client.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  });
}

async function createDatabase(): Promise<string> {
  await dropDatabase();
  await admin((client) => client.query(`CREATE DATABASE "${databaseName}"`));
  return urlFor(databaseName);
}


import * as db from "../../src/index.js";
import { createHash } from "node:crypto";
const evaluatedAt="2026-09-01T09:00:02.000Z";
const rightsUseContext={platform:"YOUTUBE",territory:"EU",transformations:[],attributionApplied:true};
function knownAsset(): Asset {
  return createAsset({
    id: ids.asset,
    workspaceId: PILOT_FIXTURES.workspace.id,
    assetType: "IMAGE",
    title: "Exact resolved render source",
    metadata: {
      objectKey: `workspaces/${PILOT_FIXTURES.workspace.id}/assets/${"2".repeat(64)}`,
      mimeType: "image/png",
      sizeBytes: 1_024,
      sha256: "2".repeat(64),
      dimensions: { width: 1_920, height: 1_080 },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Licensed library" },
      sourceUrl: { status: "KNOWN", value: "https://assets.example.test/render.png" },
      sourceIdentifier: { status: "KNOWN", value: ids.asset },
      occurredAt: { status: "KNOWN", value: new Date("2026-08-23T08:00:00.000Z") },
      author: { status: "KNOWN", value: "Creator" },
    },
    createdAt: new Date("2026-08-23T09:00:00.000Z"),
  });
}

function rights(asset: Asset, usePurpose: "SEARCH" | "RENDER_PLAN_FREEZE"): RightsDecisionV1 {
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId: "render-adapter-profile",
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
    validatedBy: "rights-owner",
    validatedAt: "2026-08-20T08:00:00.000Z",
    validFrom: "2026-08-20T08:00:00.000Z",
    validUntil: null,
  });
  const policy = publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1",
    policyId: "render-adapter-policy",
    policyVersion: "1.0.0",
    workspaceId: PILOT_FIXTURES.workspace.id,
    status: "PUBLISHED",
    sourceProfiles: [profile],
    decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"],
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: "rights-owner",
    publishedAt: "2026-08-20T09:00:00.000Z",
  });
  return evaluateAssetRightsV1({
    decisionId: `render-adapter-${usePurpose.toLowerCase()}`,
    assetVersionId: ids.assetVersion,
    asset,
    sourceCategory: "LICENSED_LIBRARY",
    policy,
    workspaceSourceProfileId: profile.profileId,
    channelSourceProfileId: null,
    evidence: [{
      evidenceId: `render-adapter-evidence-${usePurpose.toLowerCase()}`,
      assetVersionId: ids.assetVersion,
      evidenceKind: "LICENSE_MANIFEST",
      contentHash: "3".repeat(64),
      evidenceObjectKey: `workspaces/${PILOT_FIXTURES.workspace.id}/rights/render-adapter`,
      status: "VERIFIED",
      verifiedAt: "2026-08-20T08:00:00.000Z",
      validFrom: "2026-08-20T08:00:00.000Z",
      validUntil: null,
    }],
    humanDecision: null,
    parentDecisions: [],
    context: {
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      usePurpose,
      useContext: rightsUseContext,
      evaluatedAt,
    },
  });
}

function ingestion(asset: Asset, search: RightsDecisionV1) {
  const sourceProfile = createAssetFetchSourceProfileV1({
    schemaVersion: "asset-fetch-source-profile.v1",
    profileId: "render-adapter-fetch-source",
    profileVersion: "1.0.0",
    workspaceId: PILOT_FIXTURES.workspace.id,
    status: "VALIDATED",
    exactHosts: ["assets.example.test"],
    allowQuery: false,
    validatedBy: "security-owner",
    validatedAt: "2026-08-20T08:00:00.000Z",
  });
  const request = prepareAssetFetchRequestV1({
    ingestionId: "render-adapter-ingestion",
    assetVersionId: ids.assetVersion,
    workspaceId: PILOT_FIXTURES.workspace.id,
    assetType: "IMAGE",
    sourceUrl: "https://assets.example.test/render.png",
    sourceProfile,
    expectedSha256: asset.metadata.sha256,
  });
  const fetched: AssetFetchedCandidateV1 = {
    finalUrl: "https://assets.example.test/render.png",
    peerAddress: "93.184.216.34",
    redirects: [],
    declaredMimeType: asset.metadata.mimeType,
    declaredContentLength: asset.metadata.sizeBytes,
    sizeBytes: asset.metadata.sizeBytes,
    sha256: asset.metadata.sha256,
    quarantineObjectKey: `workspaces/${PILOT_FIXTURES.workspace.id}/quarantine/render-adapter-ingestion`,
    completedAt: evaluatedAt,
  };
  const inspection: AssetContentInspectionV1 = {
    detectedMimeType: asset.metadata.mimeType,
    extension: ".png",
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
    rightsDecision: search,
    rightsContext: {
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      useContext: rightsUseContext,
      evaluatedAt,
    },
  });
}

async function seedFixture(connectionString:string,pool:ReturnType<typeof createDatabasePool>) {
    await runMigrations({ connectionString, direction: "up" });
    await seedPilotProfile({ connectionString });
    const prompts = await publishPromptsV1(pool, { workspaceId: PILOT_FIXTURES.workspace.id, publishedBy: PILOT_FIXTURES.owner.id, publishedAt: new Date("2026-09-01T08:00:00.000Z") });
    const prompt = prompts.find((item) => item.definition.key === "script.youtube-long.fr");
    assert.ok(prompt);
    const authorityPair = await seedCurrentAuthorityPair(pool, {
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      actorId: PILOT_FIXTURES.owner.id,
      strategyVersionId: ids.strategy,
      templateVersionId: ids.template,
      versionNumber: 1,
    });
    await new PostgresStoryRepository(pool).approve({
      workspaceId: PILOT_FIXTURES.workspace.id,
      storyId: PILOT_FIXTURES.story.id,
      approvedBy: PILOT_FIXTURES.owner.id,
      expectedVersion: PILOT_FIXTURES.story.version,
      correlationId: ids.correlation,
    });
    await publishYoutubeLongformPreS11WorkflowV2(pool);

    const scriptOutputHash = "c".repeat(64);
    const artifactSha256 = "e".repeat(64);
    const audioDurationMs = 18_000;
    const units=Array.from({length:18},(_,i)=>({
      id:`8e000000-0000-4000-8000-${String(201+i).padStart(12,"0")}`,position:i+1,
      unitType:i===0?"HOOK" as const:i===17?"OUTRO" as const:"FACT" as const,
      text:`Unit ${i+1}`,markName:`nt-v1-p${String(i+1).padStart(6,"0")}-${String(i+1).padStart(16,"0")}`,
    }));
    const timingBase = {
      timingId: ids.timing,
      workspaceId: PILOT_FIXTURES.workspace.id,
      generationId: ids.generation,
      artifactId: ids.artifact,
      scriptVersionId: ids.script,
      schemaVersion: "narrative-timing-v1",
      mapperVersion: "narrative-timing-mapper-v1",
      estimationAlgorithmVersion: "segment-estimate-codepoints-pauses-largest-remainder-v1",
      ssmlBuilderVersion: "audio-master-ssml-v2",
      provenance: "SEGMENT_ESTIMATE" as const,
      audioDurationMs,
      unitCount: units.length,
      status: "READY" as const,
      units: units.map((unit, index) => ({ scriptUnitId: unit.id, position: unit.position, unitType: unit.unitType, markName: unit.markName, startMs: index * 1_000, endMs: (index + 1) * 1_000, durationMs: 1_000, provenance: "SEGMENT_ESTIMATE" as const, providerTimeMs: null })),
      createdAt: new Date("2026-09-01T09:00:00.000Z"),
      readyAt: new Date("2026-09-01T09:00:01.000Z"),
      invalidAt: null,
      invalidCode: null,
    };
    const timing = createNarrativeTiming({ ...timingBase, timingHash: computeNarrativeTimingContentHashV1(timingBase) });

    const client = await pool.connect();
    try {
      await client.query("SET session_replication_role = replica");
      await client.query(
        `INSERT INTO production_runs (id, workspace_id, story_id, channel_profile_id, format_type, status, strategy_version_id, template_version_id, requested_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'YOUTUBE_LONG', 'RUNNING', $5, $6, $7, $8, $8)`,
        [ids.production, PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.story.id, PILOT_FIXTURES.channelProfile.id, ids.strategy, ids.template, PILOT_FIXTURES.owner.id, "2026-09-01T08:30:00.000Z"],
      );
      await pinLegacyThumbnailMigrationFixture(client, ids.production);
      await client.query(
        `INSERT INTO workflow_runs (id, workspace_id, workflow_definition_id, production_run_id, status, current_stage, correlation_id, started_at, created_at)
         VALUES ($1, $2, $3, $4, 'RUNNING', 'render.build_plan', $5, $6, $6)`,
        [ids.workflow, PILOT_FIXTURES.workspace.id, PRE_S11_WORKFLOW_DEFINITION_ID, ids.production, ids.correlation, "2026-09-01T08:31:00.000Z"],
      );
      await client.query("UPDATE production_runs SET workflow_run_id = $2 WHERE id = $1", [ids.production, ids.workflow]);
      const inputRef = JSON.stringify({ workspaceId: PILOT_FIXTURES.workspace.id, productionRunId: ids.production, storyId: PILOT_FIXTURES.story.id, correlationId: ids.correlation, frozenStrategyVersionId: ids.strategy, frozenTemplateVersionId: ids.template });
      await client.query(
        `INSERT INTO step_runs (id, workflow_run_id, step_key, status, attempt_count, max_attempts, max_manual_retries, lease_owner, lease_expires_at, input_ref, started_at, created_at)
         VALUES ($1, $2, 'render.build_plan', 'RUNNING', 1, 1, 1, 'integration-worker', $4, $3::jsonb, $5, $5)`,
        [ids.buildStep, ids.workflow, inputRef, new Date(Date.now()+3600000).toISOString(), "2026-09-01T08:32:00.000Z"],
      );
      await client.query(
        `INSERT INTO step_runs (id, workflow_run_id, step_key, status, attempt_count, max_attempts, max_manual_retries, input_ref, started_at, finished_at, created_at)
         VALUES ($1, $2, 'media.generate_voice', 'SUCCEEDED', 1, 1, 0, '{}'::jsonb, $3, $4, $3)`,
        [ids.voiceStep, ids.workflow, "2026-09-01T08:32:00.000Z", "2026-09-01T08:50:00.000Z"],
      );
      await client.query(
        `INSERT INTO script_versions (id, story_id, version_number, format_key, prompt_version_id, provider_run_id, language, story_version, facts_version, output_schema_id, input_hash, output_hash, structured_output, title_candidate, script_text, word_count, estimated_duration_ms, fact_map, status, approved_by, approved_at, created_at)
         VALUES ($1, $2, 1, 'youtube-long', $3, NULL, 'fr-FR', 1, 1, 'mediapilot://prompts/script/output/v1', $4, $5, '{}'::jsonb, 'Titre durable', $6, 36, 18000, '{"version":1,"units":[]}'::jsonb, 'APPROVED', $7, $8, $8)`,
        [ids.script, PILOT_FIXTURES.story.id, prompt.version.id, "b".repeat(64), scriptOutputHash, units.map((unit) => unit.text).join("\n\n"), PILOT_FIXTURES.owner.id, "2026-09-01T08:40:00.000Z"],
      );
      for (const unit of units) {
        await client.query(
          `INSERT INTO script_units (id, script_version_id, position, unit_type, text, visual_intent, fact_ids, estimated_duration_ms)
           VALUES ($1, $2, $3, $4, $5, 'Illustration durable', '[]'::jsonb, 1000)`,
          [unit.id, ids.script, unit.position, unit.unitType, unit.text],
        );
      }
      await client.query(
        `INSERT INTO artifacts (id, workspace_id, production_run_id, artifact_type, object_key, mime_type, size_bytes, sha256, duration_ms, metadata, status, created_at, ready_at)
         VALUES ($1, $2, $3, 'AUDIO', $4, 'audio/wav', 48044, $5, $6, $7::jsonb, 'READY', $8, $8)`,
        [ids.artifact, PILOT_FIXTURES.workspace.id, ids.production, `workspaces/${PILOT_FIXTURES.workspace.id}/audio/${ids.artifact}.wav`, artifactSha256, audioDurationMs, JSON.stringify({ artifactId: ids.artifact, generationKey: `audio-master.v1:${"d".repeat(64)}`, scriptVersionId: ids.script, voiceConfigVersion: "voice-v1" }), "2026-09-01T08:50:00.000Z"],
      );
      await client.query(
        `INSERT INTO audio_master_generations (id, workspace_id, production_run_id, workflow_run_id, step_run_id, script_version_id, artifact_id, generation_key, status, voice_config_version, voice_config_content_hash, voice_profile_key, ssml_builder_version, ssml_hash, input_characters, billable_characters, provider_request_id, manifest_schema_version, manifest_json, manifest_sha256, lease_owner, lease_expires_at, version, correlation_id, attempt_number, created_at, updated_at, ready_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'READY', 'voice-v1', $9, 'french-mvp-v1', $10, $11, 54, 54, 'provider-request-1', 'audio-master-manifest.v1', '{}'::jsonb, $12, NULL, NULL, 1, $13, 1, $14, $14, $14)`,
        [ids.generation, PILOT_FIXTURES.workspace.id, ids.production, ids.workflow, ids.voiceStep, ids.script, ids.artifact, `audio-master.v1:${"d".repeat(64)}`, "1".repeat(64), timing.ssmlBuilderVersion, "2".repeat(64), "3".repeat(64), ids.correlation, "2026-09-01T08:50:00.000Z"],
      );
      await client.query(
        `INSERT INTO narrative_timings (id, workspace_id, generation_id, artifact_id, script_version_id, schema_version, mapper_version, estimation_algorithm_version, ssml_builder_version, provenance, audio_duration_ms, unit_count, timing_hash, status, manifest_schema_version, manifest_json, manifest_sha256, created_at, updated_at, ready_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'READY', 'narrative-timing-manifest.v1', '{}'::jsonb, $14, $15, $16, $16)`,
        [timing.timingId, timing.workspaceId, timing.generationId, timing.artifactId, timing.scriptVersionId, timing.schemaVersion, timing.mapperVersion, timing.estimationAlgorithmVersion, timing.ssmlBuilderVersion, timing.provenance, timing.audioDurationMs, timing.unitCount, timing.timingHash, "4".repeat(64), timing.createdAt, timing.readyAt],
      );
      for (const unit of timing.units) {
        await client.query(
          `INSERT INTO narrative_timing_units (timing_id, workspace_id, script_version_id, script_unit_id, position, unit_type, mark_name, start_ms, end_ms, duration_ms, provenance, provider_time_ms)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL)`,
          [timing.timingId, timing.workspaceId, timing.scriptVersionId, unit.scriptUnitId, unit.position, unit.unitType, unit.markName, unit.startMs, unit.endMs, unit.durationMs, unit.provenance],
        );
      }
    } finally {
      await client.query("SET session_replication_role = origin");
      client.release();
    }

  const asset=knownAsset(), search=rights(asset,"SEARCH"), freezeRights=rights(asset,"RENDER_PLAN_FREEZE");
  await new PostgresAssetCatalogRepository(pool).recordKnownVersion({assetVersionId:ids.assetVersion,
    asset,tags:["render"],entities:[],provenanceComplete:true,ingestionDecision:ingestion(asset,search),
    rightsDecisions:[search,freezeRights],derivative:null});
  await pool.query(`INSERT INTO step_runs(id,workflow_run_id,step_key,status,attempt_count,max_attempts,lease_owner,lease_expires_at,started_at)
    VALUES($1,$2,'media.resolve_assets','RUNNING',1,1,'fixture-worker',now()+interval '1 hour',now())`,[ids.resolveStep,ids.workflow]);
  const snapshot=createResolvedAssetsOutputV1({stepRunId:ids.resolveStep,workflowRunId:ids.workflow,
    workspaceId:PILOT_FIXTURES.workspace.id,productionRunId:ids.production,channelProfileId:PILOT_FIXTURES.channelProfile.id,
    scriptVersionId:ids.script,scriptOutputHash,evaluatedAt,rightsUseContext,
    selections:units.map((unit,i)=>({association:{kind:"SCRIPT_UNIT" as const,scriptUnitId:unit.id,position:unit.position,
      selectionAuthorityId:`scene-v1-${String(i+1).padStart(6,"0")}`,usageSlot:"primary",
      visualIntentHash:createHash("sha256").update("Illustration durable").digest("hex")},
      ...(i===15||i===17?{outcome:"ASSET" as const,reasonCode:null,
        searchAuthority:{rightsDecisionId:search.decisionId,rightsDecisionHash:search.decisionHash},
        asset:{assetId:ids.asset,assetVersionId:ids.assetVersion,assetSha256:asset.metadata.sha256,
          rightsDecisionId:freezeRights.decisionId,rightsDecisionHash:freezeRights.decisionHash,derivativeParent:null}}
        :{outcome:"TEMPLATE_ONLY" as const,reasonCode:"NO_ELIGIBLE_ASSET" as const,searchAuthority:null,asset:null})}))});
  await new PostgresAssetResolutionSnapshotRepository(pool).record(snapshot);
  await pool.query("UPDATE step_runs SET status='SUCCEEDED',lease_owner=NULL,lease_expires_at=NULL,finished_at=now(),output_ref=$2 WHERE id=$1",[ids.resolveStep,snapshot]);
  await pool.query(`UPDATE step_runs SET status='BLOCKED',lease_owner=NULL,lease_expires_at=NULL,finished_at=now(),
    error_code='RENDER_PLAN_FREEZE_INVALID',error_details='{"message":"A BLOCK VarietyReport prevents RenderPlan freeze.","classification":"PERMANENT","retryable":false}'::jsonb WHERE id=$1`,[ids.buildStep]);
  const key="fixture-build-plan",queueName="mediapilot-steps";
  const jobId=JobIdentityV1.derive({queueName,jobType:"render.build_plan",stepRunId:ids.buildStep,idempotencyKey:key,attemptNumber:1});
  await pool.query(`INSERT INTO job_attempts(id,step_run_id,job_id,queue_name,attempt_number,status,recovery_policy,job_payload,error_code,finished_at)
    VALUES(gen_random_uuid(),$1,$2,$3,1,'FAILED','AUTOMATIC',$4,'RENDER_PLAN_FREEZE_INVALID',now())`,[ids.buildStep,jobId,queueName,
    {contractVersion:1,jobType:"render.build_plan",stepKey:"render.build_plan",stepRunId:ids.buildStep,workflowRunId:ids.workflow,
      workspaceId:PILOT_FIXTURES.workspace.id,correlationId:ids.correlation,resourceId:ids.production,idempotencyKey:key,attemptNumber:1,jobId}]);
  return {snapshot,timing,authorityPair};
}

test("real PostgreSQL recovery preserves source, rejects bad scope, is idempotent and reaches ordinary freeze",async()=>{
  const connectionString=await createDatabase();
  const pool=createDatabasePool({connectionString,maxConnections:4});
  try {
    const {snapshot}=await seedFixture(connectionString,pool);
    const unchanged=async()=>(await pool.query(`SELECT
      (SELECT to_jsonb(s)-ARRAY['google_data_erased_at','google_data_erasure_request_id'] FROM step_runs s WHERE id=$1) AS source,
      (SELECT to_jsonb(g) FROM audio_master_generations g WHERE id=$2) AS audio,
      (SELECT count(*)::int FROM workflow_runs) AS workflows`,[ids.resolveStep,ids.generation])).rows;
    const privacyColumns=async()=>(await pool.query("SELECT google_data_erased_at,google_data_erasure_request_id FROM step_runs WHERE id=$1",[ids.resolveStep])).rows;
    const emptyPrivacy=[{google_data_erased_at:null,google_data_erasure_request_id:null}];
    assert.deepEqual(await privacyColumns(),emptyPrivacy);
    const before=await unchanged();
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0079_academy_isolated_business_demo");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0078_academy_collective_exam_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0077_academy_audiovisual_exam_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0076_academy_vps_attestation_provider");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0075_academy_official_exam_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0074_academy_codex_verified_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0069_specialist_workflow_scope");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0068_supertonic_f1_voice_receipts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0063z_piper_internal_voice_receipts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0063_channel_private_test_receipts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0061_channel_provisioning_drafts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0060_cockpit_browser_auth");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0059_youtube_oauth_audit_expiry");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0058_editorial_dossier_revisions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0057_production_start_successors");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0056_thumbnail_profile_versions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0055_explicit_production_start");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0054_editorial_browser_auth");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0053_editorial_review_decisions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0052_editorial_dossiers");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0051_google_readiness_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0050_youtube_approved_upload_v2");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0049_youtube_authorized_data_erasure");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0048_youtube_quota");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0047_youtube_analytics");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0046_youtube_video_details");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0045_publication_attempts");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0044_youtube_resumable_upload_sessions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0043_youtube_channel_verification");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0042_platform_connections_oauth_tokens");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0041_s10bis019_quality_retry_after_rights_schema");
assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0040_template_only_rights_evidence");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0039_s10bis019_subtitle_fontselect_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0038_s10bis019_subtitle_stderr_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0037_s10bis019_subtitle_timeout_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0036_s10bis019_warning_acceptance_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0035_s10bis019_final_manual_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0034_render_video_subtitle_continuation");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0033_render_video_continuation");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0032_render_video_recovery");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0031_render_variety_recovery");
    assert.deepEqual(await unchanged(),before);
    assert.deepEqual((await runMigrations({connectionString,direction:"up"})).applied,["0031_render_variety_recovery","0032_render_video_recovery","0033_render_video_continuation","0034_render_video_subtitle_continuation", "0035_s10bis019_final_manual_retry_budget","0036_s10bis019_warning_acceptance_retry_budget", "0037_s10bis019_subtitle_timeout_retry_budget", "0038_s10bis019_subtitle_stderr_retry_budget", "0039_s10bis019_subtitle_fontselect_retry_budget", "0040_template_only_rights_evidence", "0041_s10bis019_quality_retry_after_rights_schema", "0042_platform_connections_oauth_tokens", "0043_youtube_channel_verification", "0044_youtube_resumable_upload_sessions", "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
    assert.deepEqual(await unchanged(),before);
    assert.deepEqual(await privacyColumns(),emptyPrivacy);
    const rawAuthority=await new PostgresRenderPipelineAuthorityReader(pool).findForVarietyRecovery({workflowRunId:ids.workflow,stepRunId:ids.buildStep});
    assert.ok(rawAuthority && rawAuthority.outcome==="READY_TO_BUILD");
    const rawSource=buildRenderPlanSourceV1(rawAuthority);
    const blockedReport=evaluateVarietyV1({policy:approvedVarietyPolicyV1,renderPlan:rawSource,
      sceneSelections:rawAuthority.resolvedAssets.sceneSelections,historicalRenderPlans:rawAuthority.historicalRenderPlans});
    assert.equal(blockedReport.decision,"BLOCK");
    assert.throws(()=>createRenderPlanFreezeV1({sourceRenderPlan:rawSource,varietyReport:blockedReport,
      sceneSelections:rawAuthority.resolvedAssets.sceneSelections,historicalRenderPlans:rawAuthority.historicalRenderPlans,
      assets:rawAuthority.resolvedAssets.assets,storyId:rawAuthority.runtime.storyId,frozenAt:rawAuthority.resolvedAssets.resolvedAt}),/BLOCK VarietyReport/u);

    const version=(await pool.query("SELECT version FROM step_runs WHERE id=$1",[ids.buildStep])).rows[0].version;
    const request={workspaceId:PILOT_FIXTURES.workspace.id,workflowRunId:ids.workflow,stepRunId:ids.buildStep,
      sourceSnapshotHash:snapshot.contentHash,expectedVersion:version,requestedBy:PILOT_FIXTURES.owner.id,
      correlationId:ids.correlation,reason:"Approved bounded duplicate recovery in disposable test",now:new Date()};
    assert.equal(typeof db.PostgresRenderVarietyRecoveryRepository,"function","Durable recovery authority is missing");
    const repository=new db.PostgresRenderVarietyRecoveryRepository(pool);
    for(const patch of [{sourceSnapshotHash:"0".repeat(64)},{expectedVersion:999},{requestedBy:ids.asset},
      {workflowRunId:ids.production},{correlationId:ids.production},{stepRunId:ids.voiceStep}]) {
      await assert.rejects(repository.authorize({...request,...patch}));
      assert.deepEqual(await unchanged(),before);
    }
    const [first,second]=await Promise.all([repository.authorize(request),repository.authorize(request)]);
    assert.deepEqual(first,second);
    const {evidenceHash:_hash,...changed}=structuredClone(first);
    changed.requestHash="0".repeat(64);
    assert.throws(()=>rehydrateRenderVarietyRecoveryEvidenceV1({...changed,evidenceHash:hashRenderRecoveryValueV1(changed)}),/request hash/u);

    assert.equal(first.originalReport.decision,"BLOCK");
    assert.equal(first.derivedReport.decision,"PASS");
    assert.deepEqual(first.downgradedSceneIds,["scene-v1-000018"]);
    assert.deepEqual(await unchanged(),before);
    await assert.rejects(repository.authorize({...request,reason:"contradictory approval"}));
    assert.equal((await pool.query("SELECT count(*)::int n FROM job_attempts WHERE step_run_id=$1",[ids.buildStep])).rows[0].n,1);
    await assert.rejects(pool.query("UPDATE render_variety_recoveries SET evidence_hash=$2 WHERE build_step_run_id=$1",[ids.buildStep,"0".repeat(64)]),/immutable/i);
    await assert.rejects(pool.query("DELETE FROM render_variety_recoveries WHERE build_step_run_id=$1",[ids.buildStep]),/immutable/i);
    await assert.rejects(pool.query("TRUNCATE render_variety_recoveries"),/immutable/i);
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0079_academy_isolated_business_demo");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0078_academy_collective_exam_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0077_academy_audiovisual_exam_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0076_academy_vps_attestation_provider");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0075_academy_official_exam_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0074_academy_codex_verified_admission");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0069_specialist_workflow_scope");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0068_supertonic_f1_voice_receipts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0063z_piper_internal_voice_receipts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0063_channel_private_test_receipts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0061_channel_provisioning_drafts");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0060_cockpit_browser_auth");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0059_youtube_oauth_audit_expiry");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0058_editorial_dossier_revisions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0057_production_start_successors");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0056_thumbnail_profile_versions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0055_explicit_production_start");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0054_editorial_browser_auth");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0053_editorial_review_decisions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0052_editorial_dossiers");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0051_google_readiness_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0050_youtube_approved_upload_v2");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0049_youtube_authorized_data_erasure");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0048_youtube_quota");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0047_youtube_analytics");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0046_youtube_video_details");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack, "0045_publication_attempts");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0044_youtube_resumable_upload_sessions");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0043_youtube_channel_verification");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0042_platform_connections_oauth_tokens");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0041_s10bis019_quality_retry_after_rights_schema");
assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0040_template_only_rights_evidence");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0039_s10bis019_subtitle_fontselect_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0038_s10bis019_subtitle_stderr_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0037_s10bis019_subtitle_timeout_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0036_s10bis019_warning_acceptance_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0035_s10bis019_final_manual_retry_budget");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0034_render_video_subtitle_continuation");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0033_render_video_continuation");
    assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0032_render_video_recovery");
    await assert.rejects(runMigrations({connectionString,direction:"down"}),/retained Variety recovery/i);
    const retried=await new PostgresWorkflowDeadLetterRepository(pool).retry({workspaceId:request.workspaceId,
      workflowRunId:ids.workflow,stepRunId:ids.buildStep,expectedVersion:version,requestedBy:request.requestedBy,
      correlationId:ids.correlation,reason:"Retry after verified exact recovery authority"});
    assert.equal(retried.outcome,"RETRIED");
    const job=(await pool.query("SELECT job_id FROM job_attempts WHERE step_run_id=$1 AND attempt_number=2",[ids.buildStep])).rows[0];
    const claim=await new db.PostgresStepWorkerRepository(pool).claim({workspaceId:request.workspaceId,
      workflowRunId:ids.workflow,stepRunId:ids.buildStep,stepKey:"render.build_plan",jobId:job.job_id,
      queueName:"mediapilot-steps",attemptNumber:2,workerId:"recovery-worker",leaseDurationMs:300000});
    assert.equal(claim.outcome,"CLAIMED");
    const authority=await new PostgresRenderPipelineAuthorityReader(pool).findForBuildStep({workflowRunId:ids.workflow,stepRunId:ids.buildStep});
    assert.ok(authority && authority.outcome==="READY_TO_BUILD");
    const source=buildRenderPlanSourceV1(authority);
    const variety=evaluateVarietyV1({policy:approvedVarietyPolicyV1,renderPlan:source,
      sceneSelections:authority.resolvedAssets.sceneSelections,historicalRenderPlans:authority.historicalRenderPlans});
    assert.equal(variety.decision,"PASS");
    const freeze=createRenderPlanFreezeV1({sourceRenderPlan:source,varietyReport:variety,
      sceneSelections:authority.resolvedAssets.sceneSelections,historicalRenderPlans:authority.historicalRenderPlans,
      assets:authority.resolvedAssets.assets,storyId:authority.runtime.storyId,frozenAt:authority.resolvedAssets.resolvedAt});
    assert.equal(freeze.freezeContentHash,first.expectedFreezeHash);
    await new PostgresRenderPlanFreezeRepository(pool).freeze(freeze);
    await pool.query("UPDATE step_runs SET status='SUCCEEDED',lease_owner=NULL,lease_expires_at=NULL,finished_at=now() WHERE id=$1",[ids.buildStep]);
    const sources=await new db.PostgresRenderAssetAuthorityReader(pool).findPhysicalSourcesForRender({
      runtime:{...authority.runtime,stepKey:"render.video",stepRunId:ids.videoStep},freeze});
    assert.deepEqual(sources.map(source=>source.sceneId),["scene-v1-000016"]);
    await verifyBackupRestore(request,first);
    assert.deepEqual(await unchanged(),before);
  } finally {await pool.end();await dropDatabase();}
});

async function verifyBackupRestore(request: Parameters<db.PostgresRenderVarietyRecoveryRepository["authorize"]>[0],
  expected: Awaited<ReturnType<db.PostgresRenderVarietyRecoveryRepository["authorize"]>>):Promise<void> {
  const container=process.env.MEDIAPILOT_POSTGRES_CONTAINER;
  assert.ok(container,"Recovery backup test requires the disposable PostgreSQL container name");
  const restoredName=`render_variety_restored_${process.pid}_test`;
  const dumpPath=`/tmp/render-variety-recovery-${process.pid}.dump`;
  const docker=(...args:string[])=>execFileSync("docker",["exec",container,...args],{stdio:["ignore","pipe","pipe"],timeout:60000});
  await admin(client=>client.query(`CREATE DATABASE "${restoredName}"`));
  const restored=createDatabasePool({connectionString:urlFor(restoredName),maxConnections:4});
  try {
    docker("pg_dump","-U","mediapilot","-d",databaseName,"--format=custom","--no-owner","--no-privileges",`--file=${dumpPath}`);
    docker("pg_restore","-U","mediapilot","-d",restoredName,"--no-owner","--no-privileges","--exit-on-error",dumpPath);
    const row=(await restored.query("SELECT evidence FROM render_variety_recoveries WHERE build_step_run_id=$1",[ids.buildStep])).rows[0];
    assert.deepEqual(row.evidence,expected);
    assert.deepEqual(await new db.PostgresRenderVarietyRecoveryRepository(restored).authorize(request),expected);
    await assert.rejects(restored.query("DELETE FROM render_variety_recoveries WHERE build_step_run_id=$1",[ids.buildStep]),/immutable/i);
    await assert.rejects(runMigrations({connectionString:urlFor(restoredName),direction:"down"}),/retained Variety recovery/i);
    assert.equal((await restored.query("SELECT count(*)::int n FROM job_attempts WHERE step_run_id=$1",[ids.buildStep])).rows[0].n,2);
  } finally {
    await restored.end();
    await admin(client=>client.query(`DROP DATABASE "${restoredName}" WITH (FORCE)`));
    docker("rm","-f",dumpPath);
  }
}


test("PostgreSQL pedagogical review preserves all source images, requires individual decisions and uses the existing retry/freeze",async()=>{
 const connectionString=await createDatabase(),pool=createDatabasePool({connectionString,maxConnections:6});
 try {
  const {snapshot}=await seedFixture(connectionString,pool);
  const version=(await pool.query("SELECT version FROM step_runs WHERE id=$1",[ids.buildStep])).rows[0].version;
  const repository=new db.PostgresRenderVarietyRecoveryRepository(pool);
  const request={workspaceId:PILOT_FIXTURES.workspace.id,workflowRunId:ids.workflow,stepRunId:ids.buildStep,expectedVersion:version,sourceSnapshotHash:snapshot.contentHash,requestedBy:PILOT_FIXTURES.owner.id,correlationId:ids.correlation,reason:"Comparaisons pédagogiques du contenu exact",now:new Date(),reviewSetId:"8e000000-0000-4000-8000-000000000099"};
  const prepared=await repository.prepareReview({...request,dossierHash:"1".repeat(64),storyboardHash:"2".repeat(64)});
  assert.equal(prepared.status,"CREATED");
  assert.equal((await repository.prepareReview({...request,dossierHash:"1".repeat(64),storyboardHash:"2".repeat(64)})).status,"EXISTING");
  assert.equal((await pool.query("SELECT count(*)::int n FROM render_variety_recoveries")).rows[0].n,0);
  await assert.rejects(repository.authorize({...request,now:new Date()}));
  const reviews=new db.PostgresEditorialReviewRepository(pool),scope={workspaceId:request.workspaceId,channelProfileId:prepared.set.channelProfileId,reviewSetId:request.reviewSetId};
  for(const p of prepared.set.proposals) {
   const current=(await reviews.read(scope))!;
   await reviews.decide(scope,{commandId:crypto.randomUUID(),proposalId:p.id,dossierHash:prepared.set.dossierHash,storyboardHash:prepared.set.storyboardHash,expectedHead:current.head,decision:"ACCEPT",reason:request.reason},{actorId:request.requestedBy,correlationId:request.correlationId});
  }
  const [first,second]=await Promise.all([repository.authorize({...request,now:new Date()}),repository.authorize({...request,now:new Date()})]);
  assert.deepEqual(first,second);assert.deepEqual(first.downgradedSceneIds,[]);assert.equal(first.derivedReport.contentHash,first.originalReport.contentHash);assert.equal(first.derivedReport.decision,"BLOCK");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0079_academy_isolated_business_demo");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0078_academy_collective_exam_admission");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0077_academy_audiovisual_exam_admission");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0076_academy_vps_attestation_provider");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0075_academy_official_exam_admission");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0074_academy_codex_verified_admission");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0069_specialist_workflow_scope");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0068_supertonic_f1_voice_receipts");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0063z_piper_internal_voice_receipts");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0063_channel_private_test_receipts");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0061_channel_provisioning_drafts");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0060_cockpit_browser_auth");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0059_youtube_oauth_audit_expiry");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0058_editorial_dossier_revisions");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0057_production_start_successors");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0056_thumbnail_profile_versions");
  await assert.rejects(runMigrations({connectionString,direction:"down"}),/pedagogical review authority/);
  assert.deepEqual((await runMigrations({connectionString,direction:"up"})).applied,["0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
  const retried=await new PostgresWorkflowDeadLetterRepository(pool).retry({workspaceId:request.workspaceId,workflowRunId:ids.workflow,stepRunId:ids.buildStep,expectedVersion:version,requestedBy:request.requestedBy,correlationId:ids.correlation,reason:"Reprise après revue groupée durable"});
  assert.equal(retried.outcome,"RETRIED");
  const job=(await pool.query("SELECT job_id FROM job_attempts WHERE step_run_id=$1 AND attempt_number=2",[ids.buildStep])).rows[0];
  await new db.PostgresStepWorkerRepository(pool).claim({workspaceId:request.workspaceId,workflowRunId:ids.workflow,stepRunId:ids.buildStep,stepKey:"render.build_plan",jobId:job.job_id,queueName:"mediapilot-steps",attemptNumber:2,workerId:"pedagogical-worker",leaseDurationMs:300000});
  const authority=await new PostgresRenderPipelineAuthorityReader(pool).findForBuildStep({workflowRunId:ids.workflow,stepRunId:ids.buildStep});
  assert.ok(authority && authority.outcome==="READY_TO_BUILD");assert.ok(authority.varietyReview);
  const source=buildRenderPlanSourceV1(authority),variety=evaluateVarietyV1({policy:approvedVarietyPolicyV1,renderPlan:source,sceneSelections:authority.resolvedAssets.sceneSelections,historicalRenderPlans:authority.historicalRenderPlans});
  const freeze=createRenderPlanFreezeV1({sourceRenderPlan:source,varietyReport:variety,varietyReview:authority.varietyReview,sceneSelections:authority.resolvedAssets.sceneSelections,historicalRenderPlans:authority.historicalRenderPlans,assets:authority.resolvedAssets.assets,storyId:authority.runtime.storyId,frozenAt:authority.freezeAt!});
  assert.equal(freeze.freezeContentHash,first.expectedFreezeHash);
  await new PostgresRenderPlanFreezeRepository(pool).freeze(freeze);
  assert.equal(freeze.assets.length,2);
  const stored=(await pool.query("SELECT snapshot,octet_length(snapshot::text) bytes FROM render_plan_freeze_snapshots WHERE render_plan_id=$1",[freeze.renderPlanId])).rows[0];
  assert.equal(stored.snapshot.evidenceEncoding,"deflate-raw-json.v1");assert.ok(stored.bytes<=1048576);
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0079_academy_isolated_business_demo");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0078_academy_collective_exam_admission");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0077_academy_audiovisual_exam_admission");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0076_academy_vps_attestation_provider");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0075_academy_official_exam_admission");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0074_academy_codex_verified_admission");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0069_specialist_workflow_scope");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0068_supertonic_f1_voice_receipts");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0063z_piper_internal_voice_receipts");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0063_channel_private_test_receipts");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0061_channel_provisioning_drafts");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0060_cockpit_browser_auth");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0059_youtube_oauth_audit_expiry");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0058_editorial_dossier_revisions");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0057_production_start_successors");
  assert.equal((await runMigrations({connectionString,direction:"down"})).rolledBack,"0056_thumbnail_profile_versions");
  await assert.rejects(runMigrations({connectionString,direction:"down"}),/pedagogical freeze evidence/);
  assert.deepEqual((await runMigrations({connectionString,direction:"up"})).applied,["0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);

  const latest=(await reviews.read(scope))!;
  await reviews.decide(scope,{commandId:crypto.randomUUID(),proposalId:prepared.set.proposals[0]!.id,dossierHash:prepared.set.dossierHash,storyboardHash:prepared.set.storyboardHash,expectedHead:latest.head,decision:"REJECT",reason:"Nouvelle décision après le freeze historique"},{actorId:request.requestedBy,correlationId:request.correlationId});
  const replay=await new PostgresRenderPlanFreezeRepository(pool).freeze(freeze);
  assert.equal(replay.outcome,"REPLAYED");assert.equal(replay.freeze.freezeContentHash,freeze.freezeContentHash);
 } finally {await pool.end();await dropDatabase();}
});
