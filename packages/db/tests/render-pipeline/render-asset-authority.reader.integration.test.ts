import assert from "node:assert/strict";
import test from "node:test";

import {
  createResolvedAssetsOutputV1,
  type FindResolvedRenderPlanAssetsInput,
  type RenderPipelineRuntimeAuthority,
} from "@mediapilot/application";
import {
  approvedVarietyPolicyV1,
  createAsset,
  createAssetFetchSourceProfileV1,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  evaluateAssetIngestionV1,
  evaluateAssetRightsV1,
  prepareAssetFetchRequestV1,
  evaluateVarietyV1,
  publishRightsPolicyV1,
  rightsHumanReviewCategories,
  secureAssetIngestionPolicyV1,
  validateRightsSourceProfileV1,
  type Asset,
  type AssetContentInspectionV1,
  type AssetFetchedCandidateV1,
  type RightsDecisionV1,
} from "@mediapilot/domain";
import { Client } from "pg";

import {
  PostgresAssetCatalogRepository,
  PostgresAssetResolutionSnapshotRepository,
  PostgresRenderAssetAuthorityReader,
  createDatabasePool,
} from "../../src/index.js";
import { runMigrations } from "../../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1" || process.env.MEDIAPILOT_DB_SEED !== "1" || !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) {
  throw new Error("Render asset authority integration tests require disposable seeded PostgreSQL.");
}

const databaseName = `render_asset_authority_${process.pid}_test`;
const ids = Object.freeze({
  production: "8f000000-0000-4000-8000-000000000001",
  workflow: "8f000000-0000-4000-8000-000000000002",
  resolveStep: "8f000000-0000-4000-8000-000000000003",
  correlation: "8f000000-0000-4000-8000-000000000004",
  script: "8f000000-0000-4000-8000-000000000005",
  unit: "8f000000-0000-4000-8000-000000000006",
  asset: "8f000000-0000-4000-8000-000000000007",
  assetVersion: "8f000000-0000-4000-8000-000000000008",
  strategy: "8f000000-0000-4000-8000-000000000009",
  template: "8f000000-0000-4000-8000-000000000010",
});
const evaluatedAt = "2026-08-24T08:00:00.000Z";
const scriptOutputHash = "1".repeat(64);
const rightsUseContext = Object.freeze({
  platform: "YOUTUBE",
  territory: "EU",
  transformations: Object.freeze([]),
  attributionApplied: true,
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
  try {
    await client.connect();
    return await operation(client);
  } finally {
    await client.end();
  }
}

async function dropDatabase(): Promise<void> {
  await admin(async (client) => {
    await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [databaseName]);
    await client.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  });
}

function knownAsset(assetId: string = ids.asset, digest = "2".repeat(64)): Asset {
  return createAsset({
    id: assetId,
    workspaceId: PILOT_FIXTURES.workspace.id,
    assetType: "IMAGE",
    title: "Exact resolved render source",
    metadata: {
      objectKey: `workspaces/${PILOT_FIXTURES.workspace.id}/assets/${digest}`,
      mimeType: "image/png",
      sizeBytes: 1_024,
      sha256: digest,
      dimensions: { width: 1_920, height: 1_080 },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Licensed library" },
      sourceUrl: { status: "KNOWN", value: "https://assets.example.test/render.png" },
      sourceIdentifier: { status: "KNOWN", value: assetId },
      occurredAt: { status: "KNOWN", value: new Date("2026-08-23T08:00:00.000Z") },
      author: { status: "KNOWN", value: "Creator" },
    },
    createdAt: new Date("2026-08-23T09:00:00.000Z"),
  });
}

function rights(asset: Asset, usePurpose: "SEARCH" | "RENDER_PLAN_FREEZE", assetVersionId: string = ids.assetVersion): RightsDecisionV1 {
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
    decisionId: `render-adapter-${assetVersionId}-${usePurpose.toLowerCase()}`,
    assetVersionId,
    asset,
    sourceCategory: "LICENSED_LIBRARY",
    policy,
    workspaceSourceProfileId: profile.profileId,
    channelSourceProfileId: null,
    evidence: [{
      evidenceId: `render-adapter-evidence-${assetVersionId}-${usePurpose.toLowerCase()}`,
      assetVersionId,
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

function ingestion(asset: Asset, search: RightsDecisionV1, assetVersionId: string = ids.assetVersion) {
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
    ingestionId: "render-adapter-ingestion-" + assetVersionId,
    assetVersionId,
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
    quarantineObjectKey: `workspaces/${PILOT_FIXTURES.workspace.id}/quarantine/render-adapter-ingestion-${assetVersionId}`,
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

for (const withStoryboard of [false, true]) test(
  "real 012 snapshot adapter preserves exact Rights and physical sources" + (withStoryboard ? " for every storyboard slot" : " for legacy selections"),
  async () => {
  await dropDatabase();
  await admin((client) => client.query(`CREATE DATABASE "${databaseName}"`));
  const connectionString = urlFor(databaseName);
  await runMigrations({ connectionString, direction: "up" });
  await seedPilotProfile({ connectionString });
  const pool = createDatabasePool({ connectionString, maxConnections: 4 });
  try {
    const asset = knownAsset();
    const search = rights(asset, "SEARCH");
    const freezeRights = rights(asset, "RENDER_PLAN_FREEZE");
    const secondary = knownAsset("8f000000-0000-4000-8000-000000000012", "4".repeat(64));
    const secondaryVersionId = "8f000000-0000-4000-8000-000000000013";
    const secondarySearch = rights(secondary, "SEARCH", secondaryVersionId);
    const secondaryFreeze = rights(secondary, "RENDER_PLAN_FREEZE", secondaryVersionId);
    await new PostgresAssetCatalogRepository(pool).recordKnownVersion({
      assetVersionId: ids.assetVersion,
      asset,
      tags: ["render"],
      entities: [],
      provenanceComplete: true,
      ingestionDecision: ingestion(asset, search),
      rightsDecisions: [search, freezeRights],
      derivative: null,
    });
    if (withStoryboard) await new PostgresAssetCatalogRepository(pool).recordKnownVersion({
      assetVersionId: secondaryVersionId,
      asset: secondary,
      tags: ["render"],
      entities: [],
      provenanceComplete: true,
      ingestionDecision: ingestion(secondary, secondarySearch, secondaryVersionId),
      rightsDecisions: [secondarySearch, secondaryFreeze],
      derivative: null,
    });
    await pool.query(
      `INSERT INTO production_runs (
         id, workspace_id, story_id, channel_profile_id, format_type, status,
         strategy_version_id, template_version_id, requested_by, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, 'YOUTUBE_LONG', 'RUNNING', $5, $6, $7, $8, $8)`,
      [ids.production, PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.story.id, PILOT_FIXTURES.channelProfile.id, ids.strategy, ids.template, PILOT_FIXTURES.owner.id, "2026-08-24T07:00:00.000Z"],
    );
    await pool.query(
      `INSERT INTO workflow_runs (
         id, workspace_id, workflow_definition_id, production_run_id, status,
         current_stage, correlation_id, started_at, created_at
       ) VALUES ($1, $2, $3, $4, 'RUNNING', 'render.build_plan', $5, $6, $6)`,
      [ids.workflow, PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.workflowDefinition.id, ids.production, ids.correlation, "2026-08-24T07:01:00.000Z"],
    );
    await pool.query("UPDATE production_runs SET workflow_run_id = $2 WHERE id = $1", [ids.production, ids.workflow]);
    await pool.query(
      `INSERT INTO step_runs (
         id, workflow_run_id, step_key, status, attempt_count, max_attempts,
         lease_owner, lease_expires_at, output_ref, started_at, created_at
       ) VALUES ($1, $2, 'media.resolve_assets', 'RUNNING', 1, 1,
         'render-adapter-worker', $4, '{"mutable":"not-authority"}'::jsonb, $3, $3)`,
       [ids.resolveStep, ids.workflow, "2026-08-24T07:02:00.000Z", new Date(Date.now() + 60 * 60 * 1000).toISOString()],
    );
    const snapshot = createResolvedAssetsOutputV1({
      stepRunId: ids.resolveStep,
      workflowRunId: ids.workflow,
      workspaceId: PILOT_FIXTURES.workspace.id,
      productionRunId: ids.production,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      scriptVersionId: ids.script,
      scriptOutputHash,
      evaluatedAt,
      rightsUseContext,
      selections: [{
        association: {
          kind: "SCRIPT_UNIT",
          scriptUnitId: ids.unit,
          position: 1,
          selectionAuthorityId: "scene-v1-000001",
          usageSlot: "primary",
          visualIntentHash: "8".repeat(64),
        },
        outcome: "ASSET",
        reasonCode: null,
        searchAuthority: { rightsDecisionId: search.decisionId, rightsDecisionHash: search.decisionHash },
        asset: {
          assetId: ids.asset,
          assetVersionId: ids.assetVersion,
          assetSha256: asset.metadata.sha256,
          rightsDecisionId: freezeRights.decisionId,
          rightsDecisionHash: freezeRights.decisionHash,
          derivativeParent: null,
        },
      }],
    });
    const primary = snapshot.selections[0]!;
    const durableSnapshot = withStoryboard ? createResolvedAssetsOutputV1({
      ...snapshot,
      storyboard: {
        storyboardHash: "c".repeat(64),
        units: [{
          scene: {
            layout: "PANELS_SIMULTANEOUS",
            shots: ["primary", "shot-2"].map((usageSlot) => ({
              usageSlot, durationMs: 1_000, cropNormalizedXYWH: [0, 0, 1, 1] as const, scaleLabel: null, attribution: "Creator",
            })),
            manufactureDisclaimer: null,
          },
          shots: [{
            asset: primary.asset!,
            searchAuthority: primary.searchAuthority!,
          }, {
            asset: {
              assetId: secondary.id,
              assetVersionId: secondaryVersionId,
              assetSha256: secondary.metadata.sha256,
              rightsDecisionId: secondaryFreeze.decisionId,
              rightsDecisionHash: secondaryFreeze.decisionHash,
              derivativeParent: null,
            },
            searchAuthority: {
              rightsDecisionId: secondarySearch.decisionId,
              rightsDecisionHash: secondarySearch.decisionHash,
            },
          }],
        }],
      },
    }) : snapshot;
    await new PostgresAssetResolutionSnapshotRepository(pool).record(durableSnapshot);
    await pool.query(
      `UPDATE step_runs
       SET status = 'SUCCEEDED', lease_owner = NULL, lease_expires_at = NULL,
           finished_at = $2
       WHERE id = $1`,
      [ids.resolveStep, "2026-08-24T08:01:00.000Z"],
    );

    const runtime: RenderPipelineRuntimeAuthority = {
      workflowRunId: ids.workflow,
      productionRunId: ids.production,
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      storyId: PILOT_FIXTURES.story.id,
      stepRunId: "8f000000-0000-4000-8000-000000000011",
      stepKey: "render.build_plan",
      correlationId: ids.correlation,
      frozenStrategyVersionId: ids.strategy,
      frozenTemplateVersionId: ids.template,
      productionCreatedAt: "2026-08-24T07:00:00.000Z",
      workflowStatus: "RUNNING",
      productionStatus: "RUNNING",
    };
    const timingUnits = [{ scriptUnitId: ids.unit, position: 1, startMs: 0, endMs: 1_000 }];
    const buildInput = {
      runtime,
      script: { id: ids.script, workspaceId: runtime.workspaceId, storyId: runtime.storyId, status: "APPROVED", outputHash: scriptOutputHash, units: [{ id: ids.unit, position: 1 }] },
      audioMaster: {},
      narrativeTiming: { units: timingUnits },
      template: {},
    } as unknown as FindResolvedRenderPlanAssetsInput;
    const reader = new PostgresRenderAssetAuthorityReader(pool);
    const resolved = await reader.findResolvedForBuild(buildInput);
    assert.ok(resolved);
    assert.equal(resolved.scenes[0]?.sceneId, "scene-v1-000001");
    assert.equal(resolved.sceneSelections[0]?.asset?.rightsDecisionId, freezeRights.decisionId);
    assert.equal(resolved.assets[0]?.rightsDecision.decisionId, freezeRights.decisionId);
    assert.notEqual(search.decisionId, freezeRights.decisionId);
    assert.equal(resolved.assets.length, withStoryboard ? 2 : 1);
    assert.equal(resolved.scenes[0]?.storyboard?.shots.length, withStoryboard ? 2 : undefined);

    const sourcePlan = createRenderPlanV1({
      renderPlanId: "render-adapter-plan",
      workspaceId: runtime.workspaceId,
      channelProfileId: runtime.channelProfileId,
      productionRunId: runtime.productionRunId,
      versionNumber: 1,
      status: "VALIDATED",
      scriptVersionId: ids.script,
      scriptContentHash: scriptOutputHash,
      audioMaster: { generationId: "generation-adapter", artifactId: "audio-adapter", artifactSha256: "9".repeat(64), durationMs: 1_000 },
      narrativeTiming: { timingId: "timing-adapter", timingHash: "a".repeat(64), scriptVersionId: ids.script, generationId: "generation-adapter", artifactId: "audio-adapter", durationMs: 1_000, units: timingUnits },
      templateVersion: { templateVersionId: runtime.frozenTemplateVersionId, templateVersion: "1.0.0", contentHash: "b".repeat(64) },
      varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
      scenes: resolved.scenes,
      createdAt: evaluatedAt,
      validatedAt: evaluatedAt,
      frozenAt: null,
      supersededAt: null,
    });
    const variety = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourcePlan, sceneSelections: resolved.sceneSelections, historicalRenderPlans: [] });
    assert.equal(variety.decision, "PASS");
    const freeze = createRenderPlanFreezeV1({ sourceRenderPlan: sourcePlan, varietyReport: variety, sceneSelections: resolved.sceneSelections, historicalRenderPlans: [], assets: resolved.assets, storyId: runtime.storyId, frozenAt: evaluatedAt });
    const sources = await reader.findPhysicalSourcesForRender({ runtime: { ...runtime, stepKey: "render.video" }, freeze });
    const expectedSource = {
      sceneId: "scene-v1-000001",
      assetId: ids.asset,
      assetVersionId: ids.assetVersion,
      assetSha256: asset.metadata.sha256,
      rightsDecisionId: freezeRights.decisionId,
      rightsDecisionHash: freezeRights.decisionHash,
      objectKey: asset.metadata.objectKey,
      mimeType: "image/png",
      sizeBytes: asset.metadata.sizeBytes,
    };
    assert.deepEqual(sources, withStoryboard ? [
      { ...expectedSource, usageSlot: "primary", attribution: "Creator" },
      {
        ...expectedSource, usageSlot: "shot-2", attribution: "Creator",
        assetId: secondary.id, assetVersionId: secondaryVersionId, assetSha256: secondary.metadata.sha256,
        rightsDecisionId: secondaryFreeze.decisionId, rightsDecisionHash: secondaryFreeze.decisionHash,
        objectKey: secondary.metadata.objectKey,
      },
    ] : [expectedSource]);

    // The foreign output_ref was present before the immutable snapshot was
    // recorded. The adapter deliberately reads only the snapshot columns.
    assert.deepEqual(await reader.findResolvedForBuild(buildInput), resolved);
    await assert.rejects(
      reader.findResolvedForBuild({ ...buildInput, script: { ...buildInput.script, outputHash: "f".repeat(64) } }),
      /snapshot WorkflowRun\/Workspace\/ProductionRun\/ChannelProfile\/Script identity is not exact/,
    );
  } finally {
    await pool.end();
    await dropDatabase();
  }
});
