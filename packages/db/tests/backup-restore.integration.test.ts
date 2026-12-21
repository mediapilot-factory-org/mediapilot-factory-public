import { authorizeProductionStartFixture, clearProductionStartFixtures } from "./helpers/production-start-fixture.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

import { Client } from "pg";

import {
  BootstrapPreS11Production,
  BuildStoryPromptContext,
  CreateScriptVersion,
  type PromptTokenEstimator,
  type StoryApprovedKickoffEventV1,
} from "@mediapilot/application";

import {
  approvedVarietyPolicyV1,
  createAsset,
  createAssetDerivativeV1,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  createStrategyVersionDraftV1,
  createTemplateVersionAuthorityDraftV1,
  createTemplateVersionV1,
  evaluateAssetRightsV1,
  evaluateVarietyV1,
  publishStrategyVersionV1,
  publishTemplateVersionAuthorityV1,
  publishRightsPolicyV1,
  rehydrateRenderPlanFreezeV1,
  rightsHumanReviewCategories,
  validateRightsSourceProfileV1,
  type Asset,
  type StrategyVersionV1,
  type TemplateVersionAuthorityV1,
} from "@mediapilot/domain";

import {
  PostgresProviderRunRepository,
  PostgresAssetUsageLedgerRepository,
  PostgresCurrentAuthorityRepository,
  PostgresProductionBootstrapRepository,
  PostgresRenderPlanFreezeRepository,
  PostgresScriptVersionRepository,
  PostgresStrategyVersionRepository,
  PostgresStoryApprovedKickoffRepository,
  PostgresStoryContextRepository,
  PostgresStoryRepository,
  PostgresTemplateVersionAuthorityRepository,
  createDatabasePool,
  publishPromptsV1,
  publishYoutubeLongformPreS11WorkflowV2,
} from "../src/index.js";
import {
  readAppliedMigrations,
  runMigrations,
} from "../src/migrations/migration-runner.js";
import {
  PILOT_FIXTURES,
} from "../src/seed/pilot-fixtures.js";
import {
  seedPilotProfile,
} from "../src/seed/seed-pilot-profile.js";

const allowAdmission = Object.freeze({ async assert() {} });

const databaseUrl = process.env.DATABASE_URL;
const destructiveTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";
const seedTestsEnabled =
  process.env.MEDIAPILOT_DB_SEED === "1";
const backupTestsEnabled =
  process.env.MEDIAPILOT_DB_BACKUP_TESTS === "1";
const postgresContainer =
  process.env.MEDIAPILOT_POSTGRES_CONTAINER;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

if (!postgresContainer) {
  throw new Error(
    "MEDIAPILOT_POSTGRES_CONTAINER is required",
  );
}

const connectionString = databaseUrl;
const containerName = postgresContainer;
const databaseName =
  new URL(connectionString).pathname.slice(1);

if (
  !destructiveTestsEnabled ||
  !seedTestsEnabled ||
  !backupTestsEnabled ||
  !databaseName.endsWith("_test")
) {
  throw new Error(
    "Backup integration tests require " +
      "MEDIAPILOT_DB_TESTS=1, " +
      "MEDIAPILOT_DB_SEED=1, " +
      "MEDIAPILOT_DB_BACKUP_TESTS=1 and " +
      "a database name ending with _test",
  );
}

const expectedMigrations = [
  "0001_identity",
  "0002_story",
  "0003_workflow",
  "0004_audit_costs",
  "0005_outbox",
  "0006_business_dlq",
  "0007_job_recovery",
  "0008_prompts",
  "0009_story_context",
  "0010_script_versions",
  "0011_provider_runs_costs",
  "0012_audio_master_artifacts",
  "0013_narrative_timing",
  "0014_audio_quality_assessments",
  "0015_tts_cost_ledger_quota",
  "0016_asset_usage_ledger",
  "0017_asset_retention_gc",
  "0018_render_plan_freeze",
  "0019_authority_versions",
  "0020_story_authority_freeze",
  "0021_story_approved_kickoff",
  "0022_production_bootstrap",
  "0023_voice_asset_runtime",
  "0024_qc_thumbnail_production_review",
  "0025_runtime_hardening",
  "0026_reconciled_voice_replay",
  "0027_partial_tts_reconciliation",
  "0028_bounded_second_voice_recovery",
  "0029_audio_quality_silence_bounds",
  "0030_bounded_fourth_voice_recovery",
  "0031_render_variety_recovery",
  "0032_render_video_recovery",
  "0033_render_video_continuation",
  "0034_render_video_subtitle_continuation",
  "0035_s10bis019_final_manual_retry_budget",
  "0036_s10bis019_warning_acceptance_retry_budget",
  "0037_s10bis019_subtitle_timeout_retry_budget",
  "0038_s10bis019_subtitle_stderr_retry_budget",
  "0039_s10bis019_subtitle_fontselect_retry_budget",
  "0040_template_only_rights_evidence",
  "0041_s10bis019_quality_retry_after_rights_schema",
  "0042_platform_connections_oauth_tokens",
  "0043_youtube_channel_verification",
  "0044_youtube_resumable_upload_sessions",
  "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo",
];

const pilotTables = [
  "asset_catalog_versions",
  "asset_catalog_rights_decisions",
  "strategy_versions",
  "template_versions",
  "render_plan_freeze_snapshots",
  "asset_gc_candidates",
  "asset_gc_runs",
  "asset_gc_holds",
  "asset_gc_objects",
  "asset_usage_ledger_entries",
  "workspaces",
  "users",
  "workspace_memberships",
  "channel_profiles",
  "sources",
  "source_subscriptions",
  "source_items",
  "topic_candidates",
  "topic_candidate_items",
  "stories",
  "story_sources",
  "story_facts",
  "prompt_definitions",
  "prompt_versions",
  "provider_runs",
  "cost_ledger_entries",
  "script_versions",
  "script_units",
  "outbox_events",
  "story_approved_kickoff_receipts",
  "production_runs",
  "workflow_runs",
  "step_runs",
  "job_attempts",
  "audit_logs",
  "artifacts",
  "audio_master_generations",
  "narrative_timings",
  "narrative_timing_units",
  "audio_quality_assessments",
  "audio_quality_silences",
  "audio_quality_rule_results",
  "tts_quota_period_counters",
  "tts_quota_allocations",
  "workflow_definitions",
  "thumbnail_presentation_profiles",
  "pre_thumbnail_quality_evidence",
  "thumbnail_candidate_sets",
  "production_review_decisions",
  "youtube_resumable_upload_sessions",
  "schema_migrations",
] as const;

interface TableSnapshot {
  count: number;
  contentHash: string;
}

interface DatabaseSnapshot {
  migrations: string[];
  tables: Record<string, TableSnapshot>;
  story: {
    title: string;
    promise: string;
    whyNow: string;
    viewerValue: string;
    status: string;
    riskLevel: string;
    frozenStrategyVersionId: string | null;
    frozenTemplateVersionId: string | null;
    version: number;
  };
}

interface BackupAuthorityVersions {
  readonly strategy: StrategyVersionV1;
  readonly template: TemplateVersionAuthorityV1;
  readonly channelVersion: number;
}

interface BackupDurableBootstrapEvidence {
  readonly receiptId: string;
  readonly eventId: string;
  readonly storyId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly strategyVersionId: string;
  readonly templateVersionId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly workflowDefinitionId: string;
}

class FixedTokenEstimator implements PromptTokenEstimator {
  public estimate(): number {
    return 500;
  }
}

async function seedAuthorityVersions(
  targetConnectionString: string,
): Promise<BackupAuthorityVersions> {
  const pool = createDatabasePool({
    connectionString: targetConnectionString,
    maxConnections: 3,
  });
  const strategyDraft = createStrategyVersionDraftV1({
    strategyVersionId:
      "72000000-0000-4000-8000-000000000001",
    workspaceId: PILOT_FIXTURES.workspace.id,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    versionNumber: 1,
    content: {
      editorialLanguage: "fr-FR",
      targetAudience:
        "Public francophone qui attend une information fiable.",
      editorialPromise:
        "Expliquer les faits avec précision et sans spéculation.",
      contentPillars: [
        "Actualité vérifiée",
        "Contexte utile",
      ],
      editorialStyle: "Clair, factuel et accessible.",
      editorialConstraints: [
        "Distinguer les faits des hypothèses.",
      ],
    },
    createdAt: "2026-07-22T09:00:00.000Z",
    createdBy: PILOT_FIXTURES.owner.id,
  });
  const templateDraft = createTemplateVersionAuthorityDraftV1({
    content: createTemplateVersionV1({
      templateVersionId:
        "72000000-0000-4000-8000-000000000002",
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      versionNumber: 1,
      templateVersion: "1.0.0",
      status: "DRAFT",
      canvas: {
        width: 1920,
        height: 1080,
        aspectRatio: "16:9",
      },
      duration: {
        formatClass: "STANDARD",
        minimumDesiredMs: 510_000,
        targetMs: 555_000,
        maximumDesiredMs: 600_000,
        audioMasterAuthoritative: true,
      },
      maximumConcurrentAssets: 8,
      zones: [
        {
          name: "INTRO",
          layoutId: "layout-intro",
          typographyId: "type-intro",
          minimumDurationMs: 5_000,
          maximumDurationMs: 30_000,
        },
        {
          name: "BODY",
          layoutId: "layout-body",
          typographyId: "type-body",
          minimumDurationMs: 450_000,
          maximumDurationMs: 570_000,
        },
        {
          name: "OUTRO",
          layoutId: "layout-outro",
          typographyId: "type-outro",
          minimumDurationMs: 5_000,
          maximumDurationMs: 30_000,
        },
      ],
      createdAt: "2026-07-22T09:00:00.000Z",
      publishedBy: null,
      publishedAt: null,
    }),
    createdBy: PILOT_FIXTURES.owner.id,
  });

  try {
    const strategyRepository =
      new PostgresStrategyVersionRepository(pool);
    const templateRepository =
      new PostgresTemplateVersionAuthorityRepository(pool);
    await strategyRepository.insertDraft(strategyDraft);
    await templateRepository.insertDraft(templateDraft);
    const strategy = await strategyRepository.publish(
      publishStrategyVersionV1(strategyDraft, {
        publishedAt: "2026-07-22T09:30:00.000Z",
        publishedBy: PILOT_FIXTURES.owner.id,
      }),
    );
    const template = await templateRepository.publish(
      publishTemplateVersionAuthorityV1(templateDraft, {
        publishedAt: "2026-07-22T09:30:00.000Z",
        publishedBy: PILOT_FIXTURES.owner.id,
      }),
    );
    const current = await new PostgresCurrentAuthorityRepository(
      pool,
    ).setCurrent({
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
      expectedChannelVersion: PILOT_FIXTURES.channelProfile.version,
      strategy: {
        strategyVersionId: strategy.strategyVersionId,
        versionNumber: strategy.versionNumber,
        contentHash: strategy.contentHash,
      },
      template: {
        templateVersionId: template.templateVersionId,
        versionNumber: template.versionNumber,
        contentHash: template.contentHash,
      },
    });

    assert.deepEqual(current.strategy, strategy);
    assert.deepEqual(current.template, template);
    return {
      strategy,
      template,
      channelVersion: current.channelVersion,
    };
  } finally {
    await pool.end();
  }
}

function scriptWords(count: number): string {
  return Array.from(
    { length: count },
    (_, index) => `mot${index + 1}`,
  ).join(" ");
}

async function seedScriptVersion(
  targetConnectionString: string,
): Promise<void> {
  const pool = createDatabasePool({
    connectionString: targetConnectionString,
    maxConnections: 3,
  });

  try {
    const prompts = await publishPromptsV1(pool, {
      workspaceId: PILOT_FIXTURES.workspace.id,
      publishedBy: PILOT_FIXTURES.owner.id,
      publishedAt: new Date("2026-07-22T10:00:00.000Z"),
    });
    const prompt = prompts.find(
      (item) => item.definition.key === "script.youtube-long.fr",
    );
    assert.ok(prompt);

    await new PostgresStoryRepository(pool).approve({
      storyId: PILOT_FIXTURES.story.id,
      workspaceId: PILOT_FIXTURES.workspace.id,
      approvedBy: PILOT_FIXTURES.owner.id,
      expectedVersion: 1,
      correlationId:
        "70000000-0000-4000-8000-000000000098",
    });
    const context = await new BuildStoryPromptContext(
      new PostgresStoryContextRepository(pool),
      new FixedTokenEstimator(),
    ).execute({
      workspaceId: PILOT_FIXTURES.workspace.id,
      storyId: PILOT_FIXTURES.story.id,
      promptVersionId: prompt.version.id,
      kind: "SCRIPT",
      targetDurationMinutes: 7,
    });
    const providerRunId =
      "70000000-0000-4000-8000-000000000096";

    const providerRunRepository =
      new PostgresProviderRunRepository(pool);

    await providerRunRepository.start({
      id: providerRunId,
      workspaceId:
        PILOT_FIXTURES.workspace.id,
      providerType: "LLM",
      providerName: "backup-test",
      operation:
        "script.generate-version",
      requestFingerprint:
        "f".repeat(64),
      startedAt:
        new Date(
          "2026-07-22T10:01:00.000Z",
        ),
      metadata: {
        version: 1,
        model: "backup-test-v1",
        attemptNumber: 1,
        maxAttempts: 3,
        correlationId:
          "70000000-0000-4000-8000-000000000095",
        promptVersion:
          prompt.version.id,
        inputHash:
          context.inputHash,
      },
    });

    await providerRunRepository.finalize({
      id: providerRunId,
      workspaceId:
        PILOT_FIXTURES.workspace.id,
      providerType: "LLM",
      status: "SUCCEEDED",
      externalRequestId:
        "backup-provider-request",
      inputUnits: 100,
      outputUnits: 200,
      latencyMs: 250,
      errorClassification: null,
      errorCode: null,
      finishedAt:
        new Date(
          "2026-07-22T10:01:00.250Z",
        ),
      cost: {
        id:
          "70000000-0000-4000-8000-000000000097",
        costType: "LLM",
        amountMinor: 1,
        currency: "USD",
        quantity: 300,
        unit: "TOKEN",
        status: "CONFIRMED",
        pricingVersion:
          "backup-test-v1",
      },
    });


    await new CreateScriptVersion(
      new PostgresScriptVersionRepository(pool),
    ).execute({
      context,
      providerRunId,
      formatKey: "youtube-long",
      rawOutput: {
        titleCandidate: "Titre sauvegardé",
        hook: "Ouverture",
        sections: [{
          heading: "Partie",
          narration: scriptWords(898),
          factIds: [PILOT_FIXTURES.storyFacts[0].id],
          visualIntent: "Illustration originale",
        }],
        conclusion: "Conclusion",
        metadata: {
          wordCount: 900,
          estimatedDurationSeconds: 420,
        },
        warnings: [],
      },
    });
  } finally {
    await pool.end();
  }
}

async function seedDurableBootstrapEvidence(
  targetConnectionString: string,
): Promise<BackupDurableBootstrapEvidence> {
  const pool = createDatabasePool({
    connectionString: targetConnectionString,
    maxConnections: 3,
  });

  try {
    const eventResult = await pool.query<{
      id: string;
      workspace_id: string;
      aggregate_id: string;
      correlation_id: string;
      causation_id: string | null;
      created_at: Date;
      payload: StoryApprovedKickoffEventV1["payload"];
    }>(`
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
        AND aggregate_id = '${PILOT_FIXTURES.story.id}'
    `);
    const row = eventResult.rows[0];
    assert.ok(row);
    const receipt =
      await new PostgresStoryApprovedKickoffRepository(
        pool,
      ).receive({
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
      });
    await publishYoutubeLongformPreS11WorkflowV2(pool);
    await authorizeProductionStartFixture(pool,receipt.id);
    const runtime = await new BootstrapPreS11Production(
      new PostgresProductionBootstrapRepository(pool),
      allowAdmission,
    ).execute({ kickoffReceiptId: receipt.id });

    return {
      receiptId: receipt.id,
      eventId: row.id,
      storyId: runtime.storyId,
      workspaceId: runtime.workspaceId,
      channelProfileId: runtime.channelProfileId,
      strategyVersionId: runtime.strategyVersionId,
      templateVersionId: runtime.templateVersionId,
      productionRunId: runtime.productionRunId,
      workflowRunId: runtime.workflowRunId,
      workflowDefinitionId: runtime.workflowDefinitionId,
    };
  } finally {
    await pool.end();
  }
}

async function seedTtsFinancialEvidence(
  targetConnectionString: string,
): Promise<void> {
  const pool = createDatabasePool({
    connectionString: targetConnectionString,
    maxConnections: 3,
  });
  const productionRunId =
    "70000000-0000-4000-8000-000000000081";
  const workflowRunId =
    "70000000-0000-4000-8000-000000000082";
  const stepRunId =
    "70000000-0000-4000-8000-000000000083";
  const generationId =
    "70000000-0000-4000-8000-000000000084";
  const providerRunId =
    "70000000-0000-4000-8000-000000000085";
  const costEntryId =
    "70000000-0000-4000-8000-000000000086";
  const correlationId =
    "70000000-0000-4000-8000-000000000087";
  const hashA = "a".repeat(64);
  const hashB = "b".repeat(64);
  const hashC = "c".repeat(64);
  const hashD = "d".repeat(64);
  const hashE = "e".repeat(64);
  const finishedAt =
    "2099-07-30T10:00:00.250Z";

  try {
    const script = await pool.query<{
      id: string;
    }>(
      `
        SELECT id
        FROM script_versions
        WHERE story_id = $1
        ORDER BY version_number DESC
        LIMIT 1
      `,
      [PILOT_FIXTURES.story.id],
    );
    const scriptVersionId = script.rows[0]?.id;
    assert.ok(scriptVersionId);

    await pool.query(
      `
        UPDATE script_versions
        SET
          status = 'APPROVED',
          approved_by = $2,
          approved_at = '2099-07-30T09:00:00.000Z'
        WHERE id = $1
      `,
      [
        scriptVersionId,
        PILOT_FIXTURES.owner.id,
      ],
    );

    await pool.query(
      `
        INSERT INTO production_runs (
          id, workspace_id, story_id, channel_profile_id,
          format_type, status, strategy_version_id,
          template_version_id, requested_by
        ) VALUES (
          $1, $2, $3, $4, 'YOUTUBE_LONG', 'RUNNING',
          '70000000-0000-4000-8000-000000000088',
          '70000000-0000-4000-8000-000000000089',
          $5
        )
      `,
      [
        productionRunId,
        PILOT_FIXTURES.workspace.id,
        PILOT_FIXTURES.story.id,
        PILOT_FIXTURES.channelProfile.id,
        PILOT_FIXTURES.owner.id,
      ],
    );

    await pool.query(
      `
        INSERT INTO workflow_runs (
          id, workspace_id, workflow_definition_id,
          production_run_id, status, current_stage,
          correlation_id, started_at
        ) VALUES (
          $1, $2, $3, $4, 'RUNNING',
          'media.generate_voice', $5,
          '2099-07-30T09:05:00.000Z'
        )
      `,
      [
        workflowRunId,
        PILOT_FIXTURES.workspace.id,
        PILOT_FIXTURES.workflowDefinition.id,
        productionRunId,
        correlationId,
      ],
    );

    await pool.query(
      `
        UPDATE production_runs
        SET workflow_run_id = $2
        WHERE id = $1
      `,
      [productionRunId, workflowRunId],
    );

    await pool.query(
      `
        INSERT INTO step_runs (
          id, workflow_run_id, step_key, status,
          max_attempts, input_ref
        ) VALUES (
          $1, $2, 'media.generate_voice', 'QUEUED',
          1, $3::jsonb
        )
      `,
      [
        stepRunId,
        workflowRunId,
        JSON.stringify({ scriptVersionId }),
      ],
    );

    await pool.query(
      `
        INSERT INTO audio_master_generations (
          id, workspace_id, production_run_id,
          workflow_run_id, step_run_id, script_version_id,
          generation_key, status, voice_config_version,
          voice_config_content_hash, voice_profile_key,
          ssml_builder_version, ssml_hash, input_characters,
          lease_owner, lease_expires_at, correlation_id,
          attempt_number, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          'backup-tts-generation', 'CREATING',
          'voice-config-fr-mvp-v1', $7,
          'french-mvp-v1', 'audio-master-ssml-v2',
          $8, 120, 'backup-test',
          '2099-07-30T10:10:00.000Z', $9, 1,
          '2099-07-30T09:50:00.000Z',
          '2099-07-30T09:50:00.000Z'
        )
      `,
      [
        generationId,
        PILOT_FIXTURES.workspace.id,
        productionRunId,
        workflowRunId,
        stepRunId,
        scriptVersionId,
        hashA,
        hashB,
        correlationId,
      ],
    );

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `
          INSERT INTO provider_runs (
            id, workspace_id, provider_type, provider_name,
            model_name, operation, request_fingerprint,
            status, metadata, started_at,
            production_run_id, audio_master_generation_id
          ) VALUES (
            $1, $2, 'TTS', 'GOOGLE', NULL,
            'audio-master.synthesize', $3, 'STARTED',
            $4::jsonb, '2099-07-30T10:00:00.000Z',
            $5, $6
          )
        `,
        [
          providerRunId,
          PILOT_FIXTURES.workspace.id,
          hashC,
          JSON.stringify({
            version: 1,
            family: "NEURAL2",
            sku: "FEBD-04B6-769B",
            attemptNumber: 1,
            maxAttempts: 3,
            correlationId,
            generationId,
            scriptVersionId,
            voiceConfigVersion:
              "voice-config-fr-mvp-v1",
            voiceConfigHash: hashA,
            ssmlHash: hashB,
            countingPolicyId:
              "google-ssml-billing-v1",
            countingPolicyVersion: "1",
            countingPolicyHash: hashC,
            pricingPolicyId:
              "google-neural2-pricing-v1",
            pricingPolicyVersion: "1",
            pricingPolicyHash: hashD,
            quotaPolicyId:
              "google-neural2-monthly-quota-v1",
            quotaPolicyVersion: "1",
            quotaPolicyHash: hashE,
            inputCharacters: 120,
            billableCharacters: 100,
          }),
          productionRunId,
          generationId,
        ],
      );
      await client.query(
        `
          UPDATE provider_runs
          SET status = 'SUCCEEDED',
            external_request_id = 'backup-tts-request',
            input_characters = 120,
            billable_characters = 100,
            latency_ms = 250,
            cost_estimate_minor = 0,
            finished_at = $2
          WHERE id = $1
        `,
        [providerRunId, finishedAt],
      );
      await client.query(
        `
          INSERT INTO cost_ledger_entries (
            id, workspace_id, production_run_id,
            provider_run_id, cost_type, amount_minor,
            currency, status, quantity, unit,
            pricing_version, occurred_at
          ) VALUES (
            $1, $2, $3, $4, 'TTS', 0,
            'USD', 'CONFIRMED', 100, 'CHARACTER',
            'google-neural2-pricing-v1', $5
          )
        `,
        [
          costEntryId,
          PILOT_FIXTURES.workspace.id,
          productionRunId,
          providerRunId,
          finishedAt,
        ],
      );
      await client.query(
        `
          INSERT INTO tts_quota_period_counters (
            quota_scope_key, quota_period, provider_name,
            billing_family, sku, scope_authority,
            quota_policy_id, quota_policy_version,
            quota_policy_hash, free_characters_limit,
            free_characters_allocated, created_at, updated_at
          ) VALUES (
            'backup-google-scope', '2099-07-01',
            'GOOGLE', 'NEURAL2', 'FEBD-04B6-769B',
            'DEDICATED',
            'google-neural2-monthly-quota-v1', '1',
            $1, 1000000, 100,
            '2099-07-01T00:00:00.000Z', $2
          )
        `,
        [hashE, finishedAt],
      );
      await client.query(
        `
          INSERT INTO tts_quota_allocations (
            provider_run_id, workspace_id, production_run_id,
            audio_master_generation_id, cost_ledger_entry_id,
            quota_scope_key, quota_period, provider_name,
            billing_family, sku, scope_authority,
            counting_policy_id, counting_policy_version,
            counting_policy_hash, pricing_policy_id,
            pricing_policy_version, pricing_policy_hash,
            quota_policy_id, quota_policy_version,
            quota_policy_hash, free_characters_limit,
            billable_characters, free_characters,
            paid_characters, quota_remaining_before,
            quota_remaining_after, amount_minor, currency,
            status, occurred_at, created_at
          ) VALUES (
            $1, $2, $3, $4, $5,
            'backup-google-scope', '2099-07-01',
            'GOOGLE', 'NEURAL2', 'FEBD-04B6-769B',
            'DEDICATED',
            'google-ssml-billing-v1', '1', $6,
            'google-neural2-pricing-v1', '1', $7,
            'google-neural2-monthly-quota-v1', '1', $8,
            1000000, 100, 100, 0, 1000000, 999900,
            0, 'USD', 'CONFIRMED', $9, $9
          )
        `,
        [
          providerRunId,
          PILOT_FIXTURES.workspace.id,
          productionRunId,
          generationId,
          costEntryId,
          hashC,
          hashD,
          hashE,
          finishedAt,
        ],
      );
      await client.query(
        `
          UPDATE audio_master_generations
          SET provider_run_id = $2
          WHERE id = $1
        `,
        [generationId, providerRunId],
      );
      await client.query(
        `
          UPDATE production_runs
          SET status = 'CANCELED', updated_at = now()
          WHERE id = $1
        `,
        [productionRunId],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

const backupFreezeRunId = "70000000-0000-4000-8000-000000000081";

function backupAsset(id: string, sha256: string, width: number, height: number): Asset {
  return createAsset({
    id, workspaceId: PILOT_FIXTURES.workspace.id, assetType: "IMAGE", title: `Sauvegarde média — 東京 ${id}`,
    metadata: { objectKey: `workspaces/${PILOT_FIXTURES.workspace.id}/assets/${id}`, mimeType: "image/png", sizeBytes: 2048, sha256, dimensions: { width, height }, durationMs: null },
    provenance: { source: { status: "KNOWN", value: "Bibliothèque licenciée" }, sourceUrl: { status: "KNOWN", value: "https://assets.example.test/backup" }, sourceIdentifier: { status: "KNOWN", value: id }, occurredAt: { status: "KNOWN", value: new Date("2099-07-30T09:00:00.000Z") }, author: { status: "KNOWN", value: "Créateur" } },
    createdAt: new Date("2099-07-30T09:00:00.000Z"),
  });
}

function backupDecision(asset: Asset, assetVersionId: string, decisionId: string, transformations: readonly string[] = []) {
  const workspaceId = PILOT_FIXTURES.workspace.id;
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1", profileId: `${decisionId}-profile`, profileVersion: "1.0.0", workspaceId, scope: "WORKSPACE", channelProfileId: null,
    sourceCategory: "LICENSED_LIBRARY", status: "VALIDATED", defaultDecision: "ALLOW", requiredEvidenceKinds: ["LICENSE_MANIFEST"], requiredProvenanceFields: ["source"], restrictions: [],
    validatedBy: "owner", validatedAt: "2099-07-30T09:00:00.000Z", validFrom: "2099-07-30T09:00:00.000Z", validUntil: null,
  });
  const policy = publishRightsPolicyV1({ schemaVersion: "rights-policy.v1", policyId: `${decisionId}-policy`, policyVersion: "1.0.0", workspaceId, status: "PUBLISHED", sourceProfiles: [profile], decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"], humanReviewCategories: rightsHumanReviewCategories, publishedBy: "owner", publishedAt: "2099-07-30T09:00:00.000Z" });
  return evaluateAssetRightsV1({
    decisionId, assetVersionId, asset, sourceCategory: "LICENSED_LIBRARY", policy, workspaceSourceProfileId: profile.profileId, channelSourceProfileId: null,
    evidence: [{ evidenceId: `${decisionId}-evidence`, assetVersionId, evidenceKind: "LICENSE_MANIFEST", contentHash: "9".repeat(64), evidenceObjectKey: `workspaces/${workspaceId}/rights/${decisionId}`, status: "VERIFIED", verifiedAt: "2099-07-30T09:00:00.000Z", validFrom: "2099-07-30T09:00:00.000Z", validUntil: null }],
    humanDecision: null, parentDecisions: [], context: { workspaceId, channelProfileId: PILOT_FIXTURES.channelProfile.id, usePurpose: "RENDER_PLAN_FREEZE", useContext: { platform: "YOUTUBE", territory: "EU", transformations, attributionApplied: true }, evaluatedAt: "2099-07-30T10:00:00.000Z" },
  });
}

async function seedBackupRenderPlanFreeze(targetConnectionString: string) {
  const workspaceId = PILOT_FIXTURES.workspace.id;
  const channelProfileId = PILOT_FIXTURES.channelProfile.id;
  const original = backupAsset("backup-freeze-original", "5".repeat(64), 1920, 1080);
  const derivativeAsset = backupAsset("backup-freeze-derivative", "6".repeat(64), 1280, 720);
  const originalDecision = backupDecision(original, "backup-original-version", "backup-original-rights", ["RESIZE"]);
  const derivative = createAssetDerivativeV1({ derivativeId: "backup-derivative-proof", parentAssetVersionId: "backup-original-version", parentAsset: original, derivativeAsset, transformation: { kind: "RESIZE", width: 1280, height: 720 }, parentRightsDecision: originalDecision, createdAt: "2099-07-30T10:00:00.000Z" });
  const derivativeDecision = backupDecision(derivativeAsset, "backup-derivative-version", "backup-derivative-rights");
  const sourceRenderPlan = createRenderPlanV1({
    renderPlanId: "backup-freeze-plan", workspaceId, channelProfileId, productionRunId: backupFreezeRunId, versionNumber: 1, status: "VALIDATED", scriptVersionId: "backup-freeze-script", scriptContentHash: "a".repeat(64),
    audioMaster: { generationId: "backup-freeze-generation", artifactId: "backup-freeze-artifact", artifactSha256: "b".repeat(64), durationMs: 2000 },
    narrativeTiming: { timingId: "backup-freeze-timing", timingHash: "c".repeat(64), scriptVersionId: "backup-freeze-script", generationId: "backup-freeze-generation", artifactId: "backup-freeze-artifact", durationMs: 2000, units: [{ scriptUnitId: "backup-freeze-unit-1", position: 1, startMs: 0, endMs: 1000 }, { scriptUnitId: "backup-freeze-unit-2", position: 2, startMs: 1000, endMs: 2000 }] },
    templateVersion: { templateVersionId: "backup-freeze-template", templateVersion: "1.0.0", contentHash: "d".repeat(64) },
    varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds },
    scenes: [{ sceneId: "backup-freeze-scene", position: 1, startMs: 0, endMs: 1000, durationMs: 1000, narrativeUnitIds: ["backup-freeze-unit-1"], layoutId: null, assets: [
      { usageSlot: "primary", assetVersionId: "backup-derivative-version", assetSha256: derivativeAsset.metadata.sha256, rightsDecisionId: derivativeDecision.decisionId, rightsDecisionHash: derivativeDecision.decisionHash },
      { usageSlot: "background", assetVersionId: "backup-original-version", assetSha256: original.metadata.sha256, rightsDecisionId: originalDecision.decisionId, rightsDecisionHash: originalDecision.decisionHash },
    ] }, { sceneId: "backup-freeze-scene-template", position: 2, startMs: 1000, endMs: 2000, durationMs: 1000, narrativeUnitIds: ["backup-freeze-unit-2"], layoutId: "mise-en-page-unicode-é", assets: [] }], createdAt: "2099-07-30T09:00:00.000Z", validatedAt: "2099-07-30T09:30:00.000Z", frozenAt: null, supersededAt: null,
  });
  const sceneSelections = [
    { sceneId: "backup-freeze-scene", outcome: "ASSET" as const, reasonCode: null, asset: { assetId: derivativeAsset.id, assetVersionId: "backup-derivative-version", assetSha256: derivativeAsset.metadata.sha256, rightsDecisionId: derivativeDecision.decisionId, rightsDecisionHash: derivativeDecision.decisionHash, derivativeParent: { parentAssetId: original.id, parentAssetVersionId: "backup-original-version", parentAssetSha256: original.metadata.sha256 } } },
    { sceneId: "backup-freeze-scene-template", outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null },
  ];
  const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] });
  const freeze = createRenderPlanFreezeV1({ sourceRenderPlan, varietyReport, sceneSelections, historicalRenderPlans: [], storyId: PILOT_FIXTURES.story.id, frozenAt: "2099-07-30T10:00:00.000Z", assets: [
    { sceneId: "backup-freeze-scene", usageSlot: "background", assetId: original.id, assetVersionId: "backup-original-version", assetSha256: original.metadata.sha256, rightsDecision: originalDecision, derivative: null },
    { sceneId: "backup-freeze-scene", usageSlot: "primary", assetId: derivativeAsset.id, assetVersionId: "backup-derivative-version", assetSha256: derivativeAsset.metadata.sha256, rightsDecision: derivativeDecision, derivative },
  ] });
  const pool = createDatabasePool({ connectionString: targetConnectionString, maxConnections: 2 });
  try {
    assert.equal((await new PostgresRenderPlanFreezeRepository(pool).freeze(freeze)).outcome, "FROZEN");
  } finally {
    await pool.end();
  }
  return freeze;
}

async function assertRestoredRenderPlanFreeze(targetConnectionString: string, expected: ReturnType<typeof createRenderPlanFreezeV1>): Promise<void> {
  const pool = createDatabasePool({ connectionString: targetConnectionString, maxConnections: 2 });
  try {
    const repository = new PostgresRenderPlanFreezeRepository(pool);
    const restored = await repository.findByRenderPlan({ workspaceId: expected.workspaceId, renderPlanId: expected.renderPlanId });
    assert.ok(restored);
    assert.deepEqual(rehydrateRenderPlanFreezeV1(JSON.parse(JSON.stringify(restored))), expected);
    assert.deepEqual(
      [restored.sourceRenderPlanContentHash, restored.frozenRenderPlanContentHash, restored.varietyReportContentHash, restored.freezeIdentity, restored.freezeContentHash],
      [expected.sourceRenderPlanContentHash, expected.frozenRenderPlanContentHash, expected.varietyReportContentHash, expected.freezeIdentity, expected.freezeContentHash],
    );
    assert.deepEqual(restored.assets.map((item) => item.rightsDecision.decisionHash), expected.assets.map((item) => item.rightsDecision.decisionHash));
    assert.equal(restored.assets.find((item) => item.derivative !== null)?.derivative?.contentHash, expected.assets.find((item) => item.derivative !== null)?.derivative?.contentHash);
    const ledger = await new PostgresAssetUsageLedgerRepository(pool).list({ workspaceId: expected.workspaceId, channelProfileId: expected.channelProfileId, renderPlanId: expected.renderPlanId, limit: 10 });
    assert.deepEqual(ledger.items.map((item) => [item.usageIdentity, item.contentHash]).sort(), expected.expectedUsageLedgerEntries.map((item) => [item.usageIdentity, item.contentHash]).sort());
    const measured = await pool.query<{ bytes: number }>("SELECT octet_length(snapshot::text) AS bytes FROM render_plan_freeze_snapshots WHERE workspace_id = $1 AND render_plan_id = $2", [expected.workspaceId, expected.renderPlanId]);
    assert.ok(measured.rows[0]!.bytes <= 1_048_576);
    await assert.rejects(() => pool.query("UPDATE render_plan_freeze_snapshots SET frozen_at = frozen_at WHERE workspace_id = $1 AND render_plan_id = $2", [expected.workspaceId, expected.renderPlanId]), /immutable/i);
  } finally {
    await pool.end();
  }
}

async function assertRestoredAuthorityVersions(
  targetConnectionString: string,
  expected: BackupAuthorityVersions,
): Promise<void> {
  const pool = createDatabasePool({
    connectionString: targetConnectionString,
    maxConnections: 2,
  });

  try {
    const strategy = await new PostgresStrategyVersionRepository(
      pool,
    ).getExact({
      workspaceId: expected.strategy.workspaceId,
      channelProfileId: expected.strategy.channelProfileId,
      strategyVersionId: expected.strategy.strategyVersionId,
    });
    const template =
      await new PostgresTemplateVersionAuthorityRepository(
        pool,
      ).getExact({
        workspaceId: expected.template.workspaceId,
        channelProfileId: expected.template.channelProfileId,
        templateVersionId: expected.template.templateVersionId,
      });
    assert.deepEqual(strategy, expected.strategy);
    assert.deepEqual(template, expected.template);

    const restoredCurrent =
      await new PostgresCurrentAuthorityRepository(pool).setCurrent({
        workspaceId: expected.strategy.workspaceId,
        channelProfileId: expected.strategy.channelProfileId,
        expectedChannelVersion: expected.channelVersion,
        strategy: {
          strategyVersionId: expected.strategy.strategyVersionId,
          versionNumber: expected.strategy.versionNumber,
          contentHash: expected.strategy.contentHash,
        },
        template: {
          templateVersionId: expected.template.templateVersionId,
          versionNumber: expected.template.versionNumber,
          contentHash: expected.template.contentHash,
        },
      });
    assert.deepEqual(restoredCurrent, {
      channelVersion: expected.channelVersion,
      strategy: expected.strategy,
      template: expected.template,
    });

    const current = await pool.query<{
      current_strategy_version_id: string | null;
      current_template_version_id: string | null;
      version: number;
    }>(
      `
        SELECT
          current_strategy_version_id,
          current_template_version_id,
          version
        FROM channel_profiles
        WHERE workspace_id = $1 AND id = $2
      `,
      [
        PILOT_FIXTURES.workspace.id,
        PILOT_FIXTURES.channelProfile.id,
      ],
    );
    assert.deepEqual(current.rows[0], {
      current_strategy_version_id:
        expected.strategy.strategyVersionId,
      current_template_version_id:
        expected.template.templateVersionId,
      version: expected.channelVersion,
    });
  } finally {
    await pool.end();
  }
}

async function assertDurableBootstrapEvidence(
  targetConnectionString: string,
  expected: BackupDurableBootstrapEvidence,
): Promise<void> {
  const pool = createDatabasePool({
    connectionString: targetConnectionString,
    maxConnections: 2,
  });

  try {
    const result = await pool.query<{
      receipt_id: string;
      event_id: string;
      story_id: string;
      workspace_id: string;
      channel_profile_id: string;
      strategy_version_id: string;
      template_version_id: string;
      production_run_id: string;
      kickoff_receipt_id: string;
      workflow_run_id: string;
      workflow_definition_id: string;
    }>(
      `
        SELECT
          receipt.id AS receipt_id,
          receipt.outbox_event_id AS event_id,
          receipt.story_id,
          receipt.workspace_id,
          receipt.channel_profile_id,
          receipt.strategy_version_id,
          receipt.template_version_id,
          production.id AS production_run_id,
          production.kickoff_receipt_id,
          workflow.id AS workflow_run_id,
          workflow.workflow_definition_id
        FROM story_approved_kickoff_receipts AS receipt
        JOIN production_runs AS production
          ON production.kickoff_receipt_id = receipt.id
        JOIN workflow_runs AS workflow
          ON workflow.id = production.workflow_run_id
          AND workflow.production_run_id = production.id
        WHERE receipt.id = $1
      `,
      [expected.receiptId],
    );
    assert.deepEqual(result.rows[0], {
      receipt_id: expected.receiptId,
      event_id: expected.eventId,
      story_id: expected.storyId,
      workspace_id: expected.workspaceId,
      channel_profile_id: expected.channelProfileId,
      strategy_version_id: expected.strategyVersionId,
      template_version_id: expected.templateVersionId,
      production_run_id: expected.productionRunId,
      kickoff_receipt_id: expected.receiptId,
      workflow_run_id: expected.workflowRunId,
      workflow_definition_id: expected.workflowDefinitionId,
    });
  } finally {
    await pool.end();
  }
}

function assertSafeDatabaseName(name: string): void {
  if (!/^[a-z0-9_]+$/.test(name)) {
    throw new Error(`Unsafe database name: ${name}`);
  }
}

function createDatabaseUrl(name: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${name}`;

  return url.toString();
}

function runDocker(args: string[]): string {
  return execFileSync(
    "docker",
    args,
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  ).trim();
}

async function withAdminClient<T>(
  operation: (client: Client) => Promise<T>,
): Promise<T> {
  const adminUrl = new URL(connectionString);
  adminUrl.pathname = "/postgres";

  const client = new Client({
    connectionString: adminUrl.toString(),
  });

  try {
    await client.connect();
    return await operation(client);
  } finally {
    await client.end();
  }
}

async function dropDatabase(name: string): Promise<void> {
  assertSafeDatabaseName(name);

  await withAdminClient(async (client) => {
    await client.query(
      `
        SELECT pg_terminate_backend(pid)
        FROM pg_stat_activity
        WHERE datname = $1
          AND pid <> pg_backend_pid()
      `,
      [name],
    );

    await client.query(
      `DROP DATABASE IF EXISTS "${name}"`,
    );
  });
}

async function createDatabase(name: string): Promise<void> {
  assertSafeDatabaseName(name);

  await dropDatabase(name);

  await withAdminClient(async (client) => {
    await client.query(`CREATE DATABASE "${name}"`);
  });
}

async function readDatabaseSnapshot(
  targetConnectionString: string,
): Promise<DatabaseSnapshot> {
  const client = new Client({
    connectionString: targetConnectionString,
  });

  try {
    await client.connect();

    const tableEntries: Array<
      readonly [string, TableSnapshot]
    > = [];

    for (const tableName of pilotTables) {
      const result = await client.query<{
        count: number;
        content_hash: string;
      }>(`
        SELECT
          count(*)::integer AS count,
          md5(
            COALESCE(
              string_agg(
                to_jsonb(row_data)::text,
                E'\n'
                ORDER BY to_jsonb(row_data)::text
              ),
              ''
            )
          ) AS content_hash
        FROM (
          SELECT *
          FROM ${tableName}
        ) AS row_data
      `);

      const row = result.rows[0];

      if (!row) {
        throw new Error(
          `Unable to snapshot table ${tableName}`,
        );
      }

      tableEntries.push([
        tableName,
        {
          count: row.count,
          contentHash: row.content_hash,
        },
      ] as const);
    }

    const storyResult = await client.query<{
      title: string;
      promise: string;
      why_now: string;
      viewer_value: string;
      status: string;
      risk_level: string;
      frozen_strategy_version_id: string | null;
      frozen_template_version_id: string | null;
      version: number;
    }>(
      `
        SELECT
          title,
          promise,
          why_now,
          viewer_value,
          status,
          risk_level,
          frozen_strategy_version_id,
          frozen_template_version_id,
          version
        FROM stories
        WHERE id = $1
      `,
      [PILOT_FIXTURES.story.id],
    );

    const story = storyResult.rows[0];

    if (!story) {
      throw new Error("Pilot Story was not restored");
    }

    return {
      migrations: await readAppliedMigrations(client),
      tables: Object.fromEntries(tableEntries),
      story: {
        title: story.title,
        promise: story.promise,
        whyNow: story.why_now,
        viewerValue: story.viewer_value,
        status: story.status,
        riskLevel: story.risk_level,
        frozenStrategyVersionId:
          story.frozen_strategy_version_id,
        frozenTemplateVersionId:
          story.frozen_template_version_id,
        version: story.version,
      },
    };
  } finally {
    await client.end();
  }
}

test(
  "seeded database backup restores identical fixtures",
  async () => {
    const sourceDatabase =
      "mediapilot_backup_source_test";
    const restoredDatabase =
      "mediapilot_backup_restored_test";
    const dumpPath =
      "/tmp/mediapilot-s3-008-backup.dump";

    await createDatabase(sourceDatabase);
    await createDatabase(restoredDatabase);

    const sourceConnectionString =
      createDatabaseUrl(sourceDatabase);
    const restoredConnectionString =
      createDatabaseUrl(restoredDatabase);

    try {
      await runMigrations({
        connectionString: sourceConnectionString,
        direction: "up",
      });

      await seedPilotProfile({
        connectionString: sourceConnectionString,
      });
      const expectedAuthorities =
        await seedAuthorityVersions(sourceConnectionString);
      await seedScriptVersion(sourceConnectionString);
      await seedTtsFinancialEvidence(
        sourceConnectionString,
      );
      const expectedBootstrap =
        await seedDurableBootstrapEvidence(
          sourceConnectionString,
        );
      await assertDurableBootstrapEvidence(
        sourceConnectionString,
        expectedBootstrap,
      );
      const expectedFreeze = await seedBackupRenderPlanFreeze(
        sourceConnectionString,
      );

      const sourceSnapshot =
        await readDatabaseSnapshot(
          sourceConnectionString,
        );

      assert.deepEqual(
        sourceSnapshot.migrations,
        expectedMigrations,
      );

      runDocker([
        "exec",
        containerName,
        "rm",
        "-f",
        dumpPath,
      ]);

      runDocker([
        "exec",
        containerName,
        "pg_dump",
        "-U",
        "mediapilot",
        "-d",
        sourceDatabase,
        "--format=custom",
        "--no-owner",
        "--no-privileges",
        `--file=${dumpPath}`,
      ]);

      const dumpSize = Number(
        runDocker([
          "exec",
          containerName,
          "stat",
          "-c",
          "%s",
          dumpPath,
        ]),
      );

      assert.ok(
        Number.isInteger(dumpSize) && dumpSize > 0,
        "The PostgreSQL dump must not be empty",
      );

      const dumpChecksum = runDocker([
        "exec",
        containerName,
        "sha256sum",
        dumpPath,
      ]).split(/\s+/)[0];

      assert.match(
        dumpChecksum ?? "",
        /^[0-9a-f]{64}$/,
      );

      runDocker([
        "exec",
        containerName,
        "pg_restore",
        "-U",
        "mediapilot",
        "-d",
        restoredDatabase,
        "--no-owner",
        "--no-privileges",
        "--exit-on-error",
        dumpPath,
      ]);

      const restoredSnapshot =
        await readDatabaseSnapshot(
          restoredConnectionString,
        );

      assert.deepEqual(
        restoredSnapshot,
        sourceSnapshot,
      );
      assert.deepEqual(
        restoredSnapshot.migrations,
        expectedMigrations,
      );
      await assertRestoredRenderPlanFreeze(
        restoredConnectionString,
        expectedFreeze,
      );
      await assertRestoredAuthorityVersions(
        restoredConnectionString,
        expectedAuthorities,
      );
      await assertDurableBootstrapEvidence(
        restoredConnectionString,
        expectedBootstrap,
      );
    } finally {
      try {
        runDocker([
          "exec",
          containerName,
          "rm",
          "-f",
          dumpPath,
        ]);
      } catch {
        // The dump may not exist if creation failed.
      }

      await dropDatabase(restoredDatabase);
      await dropDatabase(sourceDatabase);
    }
  },
);
