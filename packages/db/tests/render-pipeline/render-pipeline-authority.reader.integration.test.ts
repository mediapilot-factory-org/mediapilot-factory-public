import assert from "node:assert/strict";
import test from "node:test";

import {
  PRE_S11_WORKFLOW_DEFINITION_ID,
  type RenderAssetAuthorityReader,
} from "@mediapilot/application";
import {
  approvedVarietyPolicyV1,
  computeNarrativeTimingContentHashV1,
  createNarrativeTiming,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  evaluateVarietyV1,
} from "@mediapilot/domain";
import { Client } from "pg";

import {
  PostgresRenderPipelineAuthorityReader,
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

const databaseName = `render_pipeline_authority_${process.pid}_test`;
const ids = Object.freeze({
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

test("PostgresRenderPipelineAuthorityReader reconstructs and rebinds a frozen plan to the exact durable ProductionRun graph", async () => {
  const connectionString = await createDatabase();
  const pool = createDatabasePool({ connectionString, maxConnections: 4 });
  const assetCalls = { build: 0, render: 0 };
  const assets: RenderAssetAuthorityReader = {
    async findResolvedForBuild() { assetCalls.build += 1; throw new Error("A frozen replay must not resolve current assets."); },
    async findPhysicalSourcesForRender() { assetCalls.render += 1; return Object.freeze([]); },
  };
  try {
    await runMigrations({ connectionString, direction: "up" });
    await seedPilotProfile({ connectionString });
    const prompts = await publishPromptsV1(pool, { workspaceId: PILOT_FIXTURES.workspace.id, publishedBy: PILOT_FIXTURES.owner.id, publishedAt: new Date("2099-08-23T08:00:00.000Z") });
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
    const audioDurationMs = 3_000;
    const units = [
      { id: ids.unit1, position: 1, unitType: "HOOK" as const, text: "Accroche exacte.", markName: "nt-v1-p000001-1111111111111111" },
      { id: ids.unit2, position: 2, unitType: "FACT" as const, text: "Fait durable.", markName: "nt-v1-p000002-2222222222222222" },
      { id: ids.unit3, position: 3, unitType: "OUTRO" as const, text: "Conclusion exacte.", markName: "nt-v1-p000003-3333333333333333" },
    ] as const;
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
      createdAt: new Date("2099-08-23T09:00:00.000Z"),
      readyAt: new Date("2099-08-23T09:00:01.000Z"),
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
        [ids.production, PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.story.id, PILOT_FIXTURES.channelProfile.id, ids.strategy, ids.template, PILOT_FIXTURES.owner.id, "2099-08-23T08:30:00.000Z"],
      );
      await client.query(
        `INSERT INTO workflow_runs (id, workspace_id, workflow_definition_id, production_run_id, status, current_stage, correlation_id, started_at, created_at)
         VALUES ($1, $2, $3, $4, 'RUNNING', 'render.build_plan', $5, $6, $6)`,
        [ids.workflow, PILOT_FIXTURES.workspace.id, PRE_S11_WORKFLOW_DEFINITION_ID, ids.production, ids.correlation, "2099-08-23T08:31:00.000Z"],
      );
      await client.query("UPDATE production_runs SET workflow_run_id = $2 WHERE id = $1", [ids.production, ids.workflow]);
      const inputRef = JSON.stringify({ workspaceId: PILOT_FIXTURES.workspace.id, productionRunId: ids.production, storyId: PILOT_FIXTURES.story.id, correlationId: ids.correlation, frozenStrategyVersionId: ids.strategy, frozenTemplateVersionId: ids.template });
      await client.query(
        `INSERT INTO step_runs (id, workflow_run_id, step_key, status, attempt_count, max_attempts, lease_owner, lease_expires_at, input_ref, started_at, created_at)
         VALUES ($1, $2, 'render.build_plan', 'RUNNING', 1, 1, 'integration-worker', $4, $3::jsonb, $5, $5)`,
        [ids.buildStep, ids.workflow, inputRef, "2099-08-23T09:32:00.000Z", "2099-08-23T08:32:00.000Z"],
      );
      await client.query(
        `INSERT INTO step_runs (id, workflow_run_id, step_key, status, attempt_count, max_attempts, max_manual_retries, input_ref, started_at, finished_at, created_at)
         VALUES ($1, $2, 'media.generate_voice', 'SUCCEEDED', 1, 1, 0, '{}'::jsonb, $3, $4, $3)`,
        [ids.voiceStep, ids.workflow, "2099-08-23T08:32:00.000Z", "2099-08-23T08:50:00.000Z"],
      );
      await client.query(
        `INSERT INTO script_versions (id, story_id, version_number, format_key, prompt_version_id, provider_run_id, language, story_version, facts_version, output_schema_id, input_hash, output_hash, structured_output, title_candidate, script_text, word_count, estimated_duration_ms, fact_map, status, approved_by, approved_at, created_at)
         VALUES ($1, $2, 1, 'youtube-long', $3, NULL, 'fr-FR', 1, 1, 'mediapilot://prompts/script/output/v1', $4, $5, '{}'::jsonb, 'Titre durable', $6, 6, 3000, '{"version":1,"units":[]}'::jsonb, 'APPROVED', $7, $8, $8)`,
        [ids.script, PILOT_FIXTURES.story.id, prompt.version.id, "b".repeat(64), scriptOutputHash, units.map((unit) => unit.text).join("\n\n"), PILOT_FIXTURES.owner.id, "2099-08-23T08:40:00.000Z"],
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
        [ids.artifact, PILOT_FIXTURES.workspace.id, ids.production, `workspaces/${PILOT_FIXTURES.workspace.id}/audio/${ids.artifact}.wav`, artifactSha256, audioDurationMs, JSON.stringify({ artifactId: ids.artifact, generationKey: `audio-master.v1:${"d".repeat(64)}`, scriptVersionId: ids.script, voiceConfigVersion: "voice-v1" }), "2099-08-23T08:50:00.000Z"],
      );
      await client.query(
        `INSERT INTO audio_master_generations (id, workspace_id, production_run_id, workflow_run_id, step_run_id, script_version_id, artifact_id, generation_key, status, voice_config_version, voice_config_content_hash, voice_profile_key, ssml_builder_version, ssml_hash, input_characters, billable_characters, provider_request_id, manifest_schema_version, manifest_json, manifest_sha256, lease_owner, lease_expires_at, version, correlation_id, attempt_number, created_at, updated_at, ready_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'READY', 'voice-v1', $9, 'french-mvp-v1', $10, $11, 54, 54, 'provider-request-1', 'audio-master-manifest.v1', '{}'::jsonb, $12, NULL, NULL, 1, $13, 1, $14, $14, $14)`,
        [ids.generation, PILOT_FIXTURES.workspace.id, ids.production, ids.workflow, ids.voiceStep, ids.script, ids.artifact, `audio-master.v1:${"d".repeat(64)}`, "1".repeat(64), timing.ssmlBuilderVersion, "2".repeat(64), "3".repeat(64), ids.correlation, "2099-08-23T08:50:00.000Z"],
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

    const scenes = timing.units.map((unit) => ({ sceneId: `scene-${unit.position}`, position: unit.position, startMs: unit.startMs, endMs: unit.endMs, durationMs: unit.durationMs, narrativeUnitIds: [unit.scriptUnitId], layoutId: null, assets: [] }));
    const sourceRenderPlan = createRenderPlanV1({
      renderPlanId: `render-plan.v1:${"5".repeat(64)}`,
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      productionRunId: ids.production,
      versionNumber: 1,
      status: "VALIDATED",
      scriptVersionId: ids.script,
      scriptContentHash: scriptOutputHash,
      audioMaster: { generationId: ids.generation, artifactId: ids.artifact, artifactSha256, durationMs: audioDurationMs },
      narrativeTiming: { timingId: timing.timingId, timingHash: timing.timingHash, scriptVersionId: timing.scriptVersionId, generationId: timing.generationId, artifactId: timing.artifactId, durationMs: timing.audioDurationMs, units: timing.units.map((unit) => ({ scriptUnitId: unit.scriptUnitId, position: unit.position, startMs: unit.startMs, endMs: unit.endMs })) },
      templateVersion: { templateVersionId: authorityPair.template.content.templateVersionId, templateVersion: authorityPair.template.content.templateVersion, contentHash: authorityPair.template.content.contentHash },
      varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
      scenes,
      createdAt: "2099-08-23T09:00:02.000Z",
      validatedAt: "2099-08-23T09:00:03.000Z",
      frozenAt: null,
      supersededAt: null,
    });
    const sceneSelections = scenes.map((scene) => ({ sceneId: scene.sceneId, outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null }));
    const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] });
    const freeze = createRenderPlanFreezeV1({ sourceRenderPlan, varietyReport, sceneSelections, historicalRenderPlans: [], assets: [], storyId: PILOT_FIXTURES.story.id, frozenAt: "2099-08-23T09:00:04.000Z" });
    await new PostgresRenderPlanFreezeRepository(pool).freeze(freeze);

    const reader = new PostgresRenderPipelineAuthorityReader(pool, assets);
    const authority = await reader.findForBuildStep({ workflowRunId: ids.workflow, stepRunId: ids.buildStep });
    assert.ok(authority);
    assert.equal(authority.outcome, "FROZEN");
    assert.equal(authority.runtime.frozenStrategyVersionId, ids.strategy);
    assert.equal(authority.runtime.frozenTemplateVersionId, ids.template);
    assert.equal(authority.freeze.freezeIdentity, freeze.freezeIdentity);
    assert.equal(authority.script.outputHash, scriptOutputHash);
    assert.equal(authority.audioMaster.artifactSha256, artifactSha256);
    assert.equal(authority.narrativeTiming.timingHash, timing.timingHash);
    assert.equal(authority.template.contentHash, authorityPair.template.content.contentHash);
    assert.deepEqual(assetCalls, { build: 0, render: 0 });
    assert.equal(await reader.findForBuildStep({ workflowRunId: ids.workflow, stepRunId: ids.voiceStep }), null);

    const drift = await pool.connect();
    try {
      await drift.query("SET session_replication_role = replica");
      await drift.query("UPDATE script_versions SET output_hash = $2 WHERE id = $1", [ids.script, "f".repeat(64)]);
    } finally {
      await drift.query("SET session_replication_role = origin");
      drift.release();
    }
    await assert.rejects(
      () => reader.findForBuildStep({ workflowRunId: ids.workflow, stepRunId: ids.buildStep }),
      /exact ProductionRun authority graph/u,
    );
  } finally {
    await pool.end();
    await dropDatabase();
  }
});
