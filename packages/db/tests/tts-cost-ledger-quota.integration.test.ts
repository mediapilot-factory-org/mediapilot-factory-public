import assert from "node:assert/strict";
import test from "node:test";

import type {
  Pool,
  PoolClient,
  QueryResult,
  QueryResultRow,
} from "pg";

import {
  PILOT_FIXTURES,
} from "../src/seed/pilot-fixtures.js";
import {
  seedPilotProfile,
} from "../src/seed/seed-pilot-profile.js";
import {
  createDatabasePool,
  publishPromptsV1,
} from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";

const databaseUrl = process.env.DATABASE_URL;

if (
  !databaseUrl ||
  process.env.MEDIAPILOT_DB_TESTS !== "1" ||
  process.env.MEDIAPILOT_DB_SEED !== "1" ||
  !new URL(databaseUrl).pathname.slice(1).endsWith("_test")
) {
  throw new Error(
    "TTS financial integration tests require disposable test PostgreSQL.",
  );
}

const pool = createDatabasePool({
  connectionString: databaseUrl,
  maxConnections: 4,
});

interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<R>>;
}

const workspaceId = PILOT_FIXTURES.workspace.id;
const ownerId = PILOT_FIXTURES.owner.id;
const storyId = PILOT_FIXTURES.story.id;
const channelProfileId = PILOT_FIXTURES.channelProfile.id;
const workflowDefinitionId =
  PILOT_FIXTURES.workflowDefinition.id;
const scriptVersionId =
  "97000000-0000-4000-8000-000000000001";
const productionRunId =
  "97000000-0000-4000-8000-000000000002";
const workflowRunId =
  "97000000-0000-4000-8000-000000000003";
const stepRunId =
  "97000000-0000-4000-8000-000000000004";
const generationId =
  "97000000-0000-4000-8000-000000000005";
const providerRunId =
  "97000000-0000-4000-8000-000000000006";
const costEntryId =
  "97000000-0000-4000-8000-000000000007";
const correlationId =
  "97000000-0000-4000-8000-000000000008";
const secondaryProviderRunId =
  "97000000-0000-4000-8000-000000000009";
const secondaryCostEntryId =
  "97000000-0000-4000-8000-000000000010";
const adjustmentEntryId =
  "97000000-0000-4000-8000-000000000034";
const secondaryProductionRunId =
  "97000000-0000-4000-8000-000000000040";
const secondaryWorkflowRunId =
  "97000000-0000-4000-8000-000000000041";
const secondaryStepRunId =
  "97000000-0000-4000-8000-000000000042";
const secondaryGenerationId =
  "97000000-0000-4000-8000-000000000043";
const sameProductionRunGenerationId =
  "97000000-0000-4000-8000-000000000047";
const nonCreatingGenerationId =
  "97000000-0000-4000-8000-000000000048";
const secondaryWorkspaceId =
  "97000000-0000-4000-8000-000000000060";
const secondaryChannelProfileId =
  "97000000-0000-4000-8000-000000000061";
const secondaryStoryId =
  "97000000-0000-4000-8000-000000000062";
const secondaryScriptVersionId =
  "97000000-0000-4000-8000-000000000063";
const workspaceBProductionRunId =
  "97000000-0000-4000-8000-000000000064";
const workspaceBWorkflowRunId =
  "97000000-0000-4000-8000-000000000065";
const workspaceBStepRunId =
  "97000000-0000-4000-8000-000000000066";
const workspaceBGenerationId =
  "97000000-0000-4000-8000-000000000067";
const workspaceBCorrelationId =
  "97000000-0000-4000-8000-000000000068";
const hashA = "a".repeat(64);
const hashB = "b".repeat(64);
const hashC = "c".repeat(64);
const hashD = "d".repeat(64);
const hashE = "e".repeat(64);
const startedAt = "2099-07-30T10:00:00.000Z";
const finishedAt = "2099-07-30T10:00:00.250Z";

function ttsMetadata(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    version: 1,
    family: "NEURAL2",
    sku: "FEBD-04B6-769B",
    attemptNumber: 1,
    maxAttempts: 3,
    correlationId,
    generationId,
    scriptVersionId,
    voiceConfigVersion: "voice-config-fr-mvp-v1",
    voiceConfigHash: hashA,
    ssmlHash: hashB,
    countingPolicyId: "google-ssml-billing-v1",
    countingPolicyVersion: "1",
    countingPolicyHash: hashC,
    pricingPolicyId: "google-neural2-pricing-v1",
    pricingPolicyVersion: "1",
    pricingPolicyHash: hashD,
    quotaPolicyId: "google-neural2-monthly-quota-v1",
    quotaPolicyVersion: "1",
    quotaPolicyHash: hashE,
    inputCharacters: 120,
    billableCharacters: 100,
    ...overrides,
  };
}

async function reset(): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      tts_quota_period_counters,
      prompt_versions,
      prompt_definitions,
      workflow_definitions,
      workspaces
    CASCADE
  `);

  await seedPilotProfile({
    connectionString: databaseUrl as string,
  });

  const prompts = await publishPromptsV1(pool, {
    workspaceId,
    publishedBy: ownerId,
    publishedAt: new Date("2099-07-30T09:00:00.000Z"),
  });
  const prompt = prompts.find(
    (candidate) =>
      candidate.definition.key === "script.youtube-long.fr",
  );
  assert.ok(prompt);

  await pool.query(
    `
      INSERT INTO script_versions (
        id, story_id, version_number, format_key,
        prompt_version_id, provider_run_id, language,
        story_version, facts_version, output_schema_id,
        input_hash, output_hash, structured_output,
        title_candidate, script_text, word_count,
        estimated_duration_ms, fact_map, status,
        approved_by, approved_at
      ) VALUES (
        $1, $2, 1, 'youtube-long', $3, NULL, 'fr-FR',
        1, 1, 'mediapilot://prompts/script/output/v1',
        $4, $5, '{}'::jsonb, 'TTS migration test',
        'Texte de narration approuve.', 5, 3000,
        '{}'::jsonb, 'APPROVED', $6,
        '2099-07-30T09:05:00.000Z'
      )
    `,
    [
      scriptVersionId,
      storyId,
      prompt.version.id,
      hashA,
      hashB,
      ownerId,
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
        '97000000-0000-4000-8000-000000000011',
        '97000000-0000-4000-8000-000000000012',
        $5
      )
    `,
    [
      productionRunId,
      workspaceId,
      storyId,
      channelProfileId,
      ownerId,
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
        '2099-07-30T09:10:00.000Z'
      )
    `,
    [
      workflowRunId,
      workspaceId,
      workflowDefinitionId,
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

  await insertGeneration(pool, generationId);
}

async function insertGeneration(
  target: Queryable,
  id: string,
  options: {
    workspaceId?: string;
    productionRunId?: string;
    workflowRunId?: string;
    stepRunId?: string;
    scriptVersionId?: string;
    correlationId?: string;
    status?: "CREATING" | "INVALID";
  } = {},
): Promise<void> {
  const status = options.status ?? "CREATING";
  const isCreating = status === "CREATING";
  await target.query(
    `
      INSERT INTO audio_master_generations (
        id, workspace_id, production_run_id,
        workflow_run_id, step_run_id, script_version_id,
        artifact_id, generation_key, status,
        voice_config_version, voice_config_content_hash,
        voice_profile_key, ssml_builder_version, ssml_hash,
        input_characters, billable_characters,
        provider_request_id, manifest_schema_version,
        manifest_json, manifest_sha256,
        lease_owner, lease_expires_at, version,
        correlation_id, attempt_number,
        created_at, updated_at, ready_at,
        invalid_at, invalid_code, provider_run_id
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        NULL, $7, $8,
        'voice-config-fr-mvp-v1', $9,
        'french-mvp-v1', 'audio-master-ssml-v2', $10,
        120, NULL, NULL, NULL, NULL, NULL,
        $11, $12,
        1, $13, 1,
        '2099-07-30T09:55:00.000Z',
        '2099-07-30T09:55:00.000Z',
        NULL, $14, $15, NULL
      )
    `,
    [
      id,
      options.workspaceId ?? workspaceId,
      options.productionRunId ?? productionRunId,
      options.workflowRunId ?? workflowRunId,
      options.stepRunId ?? stepRunId,
      options.scriptVersionId ?? scriptVersionId,
      `amg-${id}`,
      status,
      hashA,
      hashB,
      isCreating ? "tts-test-worker" : null,
      isCreating ? "2099-07-30T10:10:00.000Z" : null,
      options.correlationId ?? correlationId,
      isCreating ? null : "2099-07-30T10:00:00.000Z",
      isCreating ? null : "TTS_TEST_INVALID",
    ],
  );
}

async function insertSecondaryGenerationContext(
  target: Queryable,
): Promise<void> {
  await target.query(
    `
      INSERT INTO production_runs (
        id, workspace_id, story_id, channel_profile_id,
        format_type, status, strategy_version_id,
        template_version_id, requested_by
      ) VALUES (
        $1, $2, $3, $4, 'YOUTUBE_LONG', 'COMPLETED',
        '97000000-0000-4000-8000-000000000044',
        '97000000-0000-4000-8000-000000000045',
        $5
      )
    `,
    [
      secondaryProductionRunId,
      workspaceId,
      storyId,
      channelProfileId,
      ownerId,
    ],
  );

  await target.query(
    `
      INSERT INTO workflow_runs (
        id, workspace_id, workflow_definition_id,
        production_run_id, status, current_stage,
        correlation_id, started_at
      ) VALUES (
        $1, $2, $3, $4, 'RUNNING',
        'media.generate_voice',
        '97000000-0000-4000-8000-000000000046',
        '2099-07-30T09:20:00.000Z'
      )
    `,
    [
      secondaryWorkflowRunId,
      workspaceId,
      workflowDefinitionId,
      secondaryProductionRunId,
    ],
  );

  await target.query(
    `
      UPDATE production_runs
      SET workflow_run_id = $2
      WHERE id = $1
    `,
    [secondaryProductionRunId, secondaryWorkflowRunId],
  );

  await target.query(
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
      secondaryStepRunId,
      secondaryWorkflowRunId,
      JSON.stringify({ scriptVersionId }),
    ],
  );

  await insertGeneration(target, secondaryGenerationId, {
    productionRunId: secondaryProductionRunId,
    workflowRunId: secondaryWorkflowRunId,
    stepRunId: secondaryStepRunId,
  });
}

async function insertWorkspaceBGenerationContext(
  target: Queryable,
): Promise<void> {
  await target.query(
    `
      INSERT INTO workspaces (
        id, name, slug, status, default_timezone
      ) VALUES ($1, 'Secondary test workspace', 'tts-relations-b', 'ACTIVE', 'UTC')
    `,
    [secondaryWorkspaceId],
  );
  await target.query(
    `
      INSERT INTO workspace_memberships (workspace_id, user_id, role)
      VALUES ($1, $2, 'OWNER')
    `,
    [secondaryWorkspaceId, ownerId],
  );
  await target.query(
    `
      INSERT INTO channel_profiles (
        id, workspace_id, name, slug, niche, language,
        timezone, status
      ) VALUES (
        $1, $2, 'Secondary test channel', 'tts-relations-b',
        'test', 'fr-FR', 'UTC', 'ACTIVE'
      )
    `,
    [secondaryChannelProfileId, secondaryWorkspaceId],
  );
  await target.query(
    `
      INSERT INTO stories (
        id, workspace_id, channel_profile_id, title, angle,
        promise, why_now, viewer_value, audience, summary,
        status, risk_level
      ) VALUES (
        $1, $2, $3, 'Secondary test story', 'Test relation',
        'Validate workspace isolation.', 'Now.', 'Correct relations.',
        'Test audience', 'A valid secondary story.', 'DRAFT', 'LOW'
      )
    `,
    [secondaryStoryId, secondaryWorkspaceId, secondaryChannelProfileId],
  );
  await target.query(
    `
      INSERT INTO script_versions (
        id, story_id, version_number, format_key,
        prompt_version_id, provider_run_id, language,
        story_version, facts_version, output_schema_id,
        input_hash, output_hash, structured_output,
        title_candidate, script_text, word_count,
        estimated_duration_ms, fact_map, status,
        approved_by, approved_at
      ) VALUES (
        $1, $2, 1, 'youtube-long',
        (SELECT id FROM prompt_versions ORDER BY created_at LIMIT 1),
        NULL, 'fr-FR', 1, 1,
        'mediapilot://prompts/script/output/v1',
        $3, $4, '{}'::jsonb, 'Secondary TTS test',
        'Texte de narration secondaire.', 4, 2400,
        '{}'::jsonb, 'APPROVED', $5,
        '2099-07-30T09:05:00.000Z'
      )
    `,
    [secondaryScriptVersionId, secondaryStoryId, hashA, hashB, ownerId],
  );
  await target.query(
    `
      INSERT INTO production_runs (
        id, workspace_id, story_id, channel_profile_id,
        format_type, status, strategy_version_id,
        template_version_id, requested_by
      ) VALUES (
        $1, $2, $3, $4, 'YOUTUBE_LONG', 'RUNNING',
        '97000000-0000-4000-8000-000000000069',
        '97000000-0000-4000-8000-000000000070', $5
      )
    `,
    [
      workspaceBProductionRunId,
      secondaryWorkspaceId,
      secondaryStoryId,
      secondaryChannelProfileId,
      ownerId,
    ],
  );
  await target.query(
    `
      INSERT INTO workflow_runs (
        id, workspace_id, workflow_definition_id,
        production_run_id, status, current_stage,
        correlation_id, started_at
      ) VALUES (
        $1, $2, $3, $4, 'RUNNING',
        'media.generate_voice', $5,
        '2099-07-30T09:10:00.000Z'
      )
    `,
    [
      workspaceBWorkflowRunId,
      secondaryWorkspaceId,
      workflowDefinitionId,
      workspaceBProductionRunId,
      workspaceBCorrelationId,
    ],
  );
  await target.query(
    `
      UPDATE production_runs
      SET workflow_run_id = $2
      WHERE id = $1
    `,
    [workspaceBProductionRunId, workspaceBWorkflowRunId],
  );
  await target.query(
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
      workspaceBStepRunId,
      workspaceBWorkflowRunId,
      JSON.stringify({ scriptVersionId: secondaryScriptVersionId }),
    ],
  );
  await insertGeneration(target, workspaceBGenerationId, {
    workspaceId: secondaryWorkspaceId,
    productionRunId: workspaceBProductionRunId,
    workflowRunId: workspaceBWorkflowRunId,
    stepRunId: workspaceBStepRunId,
    scriptVersionId: secondaryScriptVersionId,
    correlationId: workspaceBCorrelationId,
  });
}

async function insertStarted(
  target: Queryable = pool,
  options: {
    id?: string;
    workspaceId?: string;
    productionRunId?: string;
    generationId?: string;
    providerType?: string;
    modelName?: string | null;
    metadata?: Record<string, unknown>;
  } = {},
): Promise<void> {
  const id = options.id ?? providerRunId;
  const activeWorkspaceId = options.workspaceId ?? workspaceId;
  const activeProductionRunId =
    options.productionRunId ?? productionRunId;
  const activeGenerationId =
    options.generationId ?? generationId;
  const metadata =
    options.metadata ??
    ttsMetadata({
      generationId: activeGenerationId,
    });

  await target.query(
    `
      INSERT INTO provider_runs (
        id, workspace_id, provider_type, provider_name,
        model_name, operation, request_fingerprint,
        status, metadata, started_at,
        production_run_id, audio_master_generation_id,
        input_characters, billable_characters
      ) VALUES (
        $1, $2, $3, 'GOOGLE', $4,
        'audio-master.synthesize', $5,
        'STARTED', $6::jsonb, $7,
        $8, $9, NULL, NULL
      )
    `,
    [
      id,
      activeWorkspaceId,
      options.providerType ?? "TTS",
      options.modelName ?? null,
      hashC,
      JSON.stringify(metadata),
      startedAt,
      activeProductionRunId,
      activeGenerationId,
    ],
  );
}

async function finalize(
  target: Queryable = pool,
  options: {
    id?: string;
    status?: "SUCCEEDED" | "FAILED" | "UNKNOWN";
    exactUsage?: boolean;
    amountMinor?: number;
  } = {},
): Promise<void> {
  const status = options.status ?? "SUCCEEDED";
  const exactUsage = options.exactUsage ?? true;
  const failed = status !== "SUCCEEDED";
  const unknown = status === "UNKNOWN";

  await target.query(
    `
      UPDATE provider_runs
      SET
        status = $2,
        external_request_id = $3,
        input_characters = $4,
        billable_characters = $5,
        latency_ms = 250,
        cost_estimate_minor = $6,
        error_classification = $7,
        error_code = $8,
        finished_at = $9
      WHERE id = $1
    `,
    [
      options.id ?? providerRunId,
      status,
      failed ? null : "tts-request-1",
      exactUsage ? 120 : null,
      exactUsage ? 100 : null,
      options.amountMinor ?? 0,
      unknown
        ? "UNKNOWN_RESULT"
        : failed
          ? "PERMANENT"
          : null,
      failed ? "TTS_FAILED" : null,
      finishedAt,
    ],
  );
}

async function insertCost(
  target: Queryable = pool,
  options: {
    id?: string;
    providerRunId?: string;
    productionRunId?: string | null;
    costType?: string;
    unit?: string;
    status?: "CONFIRMED" | "ESTIMATED" | "ADJUSTMENT";
    amountMinor?: number;
    quantity?: number;
    workspaceId?: string;
  } = {},
): Promise<void> {
  await target.query(
    `
      INSERT INTO cost_ledger_entries (
        id, workspace_id, production_run_id,
        provider_run_id, cost_type, amount_minor,
        currency, status, quantity, unit,
        pricing_version, occurred_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        'USD', $7, $8, $9,
        'google-neural2-pricing-v1', $10
      )
    `,
    [
      options.id ?? costEntryId,
      options.workspaceId ?? workspaceId,
      options.productionRunId === undefined
        ? productionRunId
        : options.productionRunId,
      options.providerRunId ?? providerRunId,
      options.costType ?? "TTS",
      options.amountMinor ?? 0,
      options.status ?? "CONFIRMED",
      options.quantity ?? 100,
      options.unit ?? "CHARACTER",
      finishedAt,
    ],
  );
}

async function insertCounter(
  target: Queryable = pool,
  options: {
    scopeKey?: string;
    authority?: "DEDICATED" | "SHARED" | "UNKNOWN";
    allocated?: number;
    period?: string;
  } = {},
): Promise<void> {
  await target.query(
    `
      INSERT INTO tts_quota_period_counters (
        quota_scope_key, quota_period, provider_name,
        billing_family, sku, scope_authority,
        quota_policy_id, quota_policy_version,
        quota_policy_hash, free_characters_limit,
        free_characters_allocated, created_at, updated_at
      ) VALUES (
        $1, $2, 'GOOGLE', 'NEURAL2',
        'FEBD-04B6-769B', $3,
        'google-neural2-monthly-quota-v1', '1',
        $4, 1000000, $5,
        '2099-07-01T00:00:00.000Z',
        '2099-07-30T10:00:00.250Z'
      )
    `,
    [
      options.scopeKey ?? "google-test-scope",
      options.period ?? "2099-07-01",
      options.authority ?? "DEDICATED",
      hashE,
      options.allocated ?? 100,
    ],
  );
}

async function insertAllocation(
  target: Queryable = pool,
  options: {
    providerRunId?: string;
    costEntryId?: string;
    scopeKey?: string;
    authority?: "DEDICATED" | "SHARED" | "UNKNOWN";
    status?: "CONFIRMED" | "ESTIMATED";
    billable?: number;
    free?: number;
    paid?: number;
    before?: number;
    after?: number;
    pricingHash?: string;
    workspaceId?: string;
    productionRunId?: string;
    generationId?: string;
  } = {},
): Promise<void> {
  await target.query(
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
        $6, '2099-07-01', 'GOOGLE',
        'NEURAL2', 'FEBD-04B6-769B', $7,
        'google-ssml-billing-v1', '1', $8,
        'google-neural2-pricing-v1', '1', $9,
        'google-neural2-monthly-quota-v1', '1', $10,
        1000000, $11, $12, $13, $14, $15,
        0, 'USD', $16, $17, $17
      )
    `,
    [
      options.providerRunId ?? providerRunId,
      options.workspaceId ?? workspaceId,
      options.productionRunId ?? productionRunId,
      options.generationId ?? generationId,
      options.costEntryId ?? costEntryId,
      options.scopeKey ?? "google-test-scope",
      options.authority ?? "DEDICATED",
      hashC,
      options.pricingHash ?? hashD,
      hashE,
      options.billable ?? 100,
      options.free ?? 100,
      options.paid ?? 0,
      options.before ?? 1_000_000,
      options.after ?? 999_900,
      options.status ?? "CONFIRMED",
      finishedAt,
    ],
  );
}

async function prepareFinancialEvidence(
  target: Queryable,
  options: {
    providerRunId?: string;
    costEntryId?: string;
    status?: "CONFIRMED" | "ESTIMATED";
    terminalStatus?: "SUCCEEDED" | "FAILED" | "UNKNOWN";
    exactUsage?: boolean;
    includeCounter?: boolean;
    productionRunId?: string;
    generationId?: string;
  } = {},
): Promise<void> {
  const activeProviderRunId =
    options.providerRunId ?? providerRunId;
  const activeCostEntryId =
    options.costEntryId ?? costEntryId;
  const evidenceStatus = options.status ?? "CONFIRMED";

  await finalize(target, {
    id: activeProviderRunId,
    status: options.terminalStatus ?? "SUCCEEDED",
    exactUsage: options.exactUsage ?? true,
  });
  await insertCost(target, {
    id: activeCostEntryId,
    providerRunId: activeProviderRunId,
    status: evidenceStatus,
    productionRunId:
      options.productionRunId ?? productionRunId,
  });
  if (options.includeCounter ?? true) {
    await insertCounter(target);
  }
  await insertAllocation(target, {
    providerRunId: activeProviderRunId,
    costEntryId: activeCostEntryId,
    status: evidenceStatus,
    productionRunId:
      options.productionRunId ?? productionRunId,
    generationId: options.generationId ?? generationId,
  });
}

async function inTransaction(
  work: (client: PoolClient) => Promise<void>,
): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await work(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function expectCommitRejected(
  work: (client: PoolClient) => Promise<void>,
  expectedMessage?: RegExp,
): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await work(client);
    if (expectedMessage) {
      await assert.rejects(
        client.query("COMMIT"),
        expectedMessage,
      );
    } else {
      await assert.rejects(client.query("COMMIT"));
    }
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

async function expectStatementRejected(
  client: PoolClient,
  savepoint: string,
  work: () => Promise<void>,
): Promise<void> {
  await client.query(`SAVEPOINT ${savepoint}`);
  await assert.rejects(work());
  await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
}

test.before(async () => {
  await runMigrations({
    connectionString: databaseUrl,
    direction: "up",
  });
});

test.beforeEach(reset);

test.after(async () => {
  await pool.end();
});

test("accepts only a relation-bound, strict TTS STARTED run", async () => {
  await insertStarted();

  await assert.rejects(
    insertStarted(pool, {
      id: "97000000-0000-4000-8000-000000000021",
      metadata: ttsMetadata({ rawSsml: "<speak>secret</speak>" }),
    }),
    /provider_runs_type_scope_valid_0015/,
  );
  await assert.rejects(
    insertStarted(pool, {
      id: "97000000-0000-4000-8000-000000000022",
      metadata: ttsMetadata({ pricingPolicyHash: "bad" }),
    }),
    /provider_runs_type_scope_valid_0015/,
  );
  await assert.rejects(
    insertStarted(pool, {
      id: "97000000-0000-4000-8000-000000000023",
      providerType: "STORAGE",
    }),
    (error: unknown) => {
      assert.ok(error !== null && typeof error === "object");
      const pgError = error as {
        code?: unknown;
        constraint?: unknown;
      };
      assert.equal(pgError.code, "23514");
      assert.ok(
        pgError.constraint === "provider_runs_type_valid_0015"
          || pgError.constraint === "provider_runs_state_valid",
      );
      return true;
    },
  );
  await assert.rejects(
    insertStarted(pool, {
      id: "97000000-0000-4000-8000-000000000024",
      modelName: "Neural2",
    }),
    /provider_runs_type_scope_valid_0015/,
  );

  await insertSecondaryGenerationContext(pool);
  await insertGeneration(pool, sameProductionRunGenerationId);
  await insertGeneration(pool, nonCreatingGenerationId, {
    status: "INVALID",
  });
  await insertWorkspaceBGenerationContext(pool);

  await assert.rejects(
    insertStarted(pool, {
      id: "97000000-0000-4000-8000-000000000025",
      productionRunId: productionRunId,
      generationId: secondaryGenerationId,
    }),
    /TTS ProviderRun must match one CREATING Audio Master generation/,
  );
  await assert.rejects(
    insertStarted(pool, {
      id: "97000000-0000-4000-8000-000000000026",
      metadata: ttsMetadata({
        generationId: sameProductionRunGenerationId,
      }),
    }),
    /TTS ProviderRun must match one CREATING Audio Master generation/,
  );
  await assert.rejects(
    insertStarted(pool, {
      id: "97000000-0000-4000-8000-000000000027",
      generationId: workspaceBGenerationId,
    }),
    (error: unknown) => {
      assert.ok(error !== null && typeof error === "object");
      const pgError = error as {
        code?: unknown;
        constraint?: unknown;
        message?: unknown;
      };
      const workspaceFkRejected =
        pgError.code === "23503"
        && pgError.constraint ===
          "provider_runs_audio_master_workspace_fk_0015";
      const relationTriggerRejected =
        pgError.code === "P0001"
        && typeof pgError.message === "string"
        && /TTS ProviderRun must match one CREATING Audio Master generation/
          .test(pgError.message);

      assert.ok(workspaceFkRejected || relationTriggerRejected);
      return true;
    },
  );
  await assert.rejects(
    insertStarted(pool, {
      id: "97000000-0000-4000-8000-000000000028",
      generationId: nonCreatingGenerationId,
    }),
    /TTS ProviderRun must match one CREATING Audio Master generation/,
  );
});

test("enforces paired exact-or-absent terminal usage and immutability", async () => {
  await insertStarted();

  await assert.rejects(
    pool.query(
      `
        UPDATE provider_runs
        SET status = 'FAILED',
          input_characters = 120,
          billable_characters = NULL,
          latency_ms = 1,
          cost_estimate_minor = 0,
          error_classification = 'PERMANENT',
          error_code = 'TTS_FAILED',
          finished_at = $2
        WHERE id = $1
      `,
      [providerRunId, finishedAt],
    ),
  );

  await inTransaction(async (client) => {
    await prepareFinancialEvidence(client, {
      status: "ESTIMATED",
      terminalStatus: "UNKNOWN",
      exactUsage: false,
    });
  });

  await assert.rejects(
    pool.query(
      "UPDATE provider_runs SET latency_ms = 251 WHERE id = $1",
      [providerRunId],
    ),
  );
  await assert.rejects(
    pool.query(
      "DELETE FROM provider_runs WHERE id = $1",
      [providerRunId],
    ),
  );
});

test("enforces TTS and LLM Cost Ledger relations and immutable base costs", async () => {
  await insertStarted();

  await assert.rejects(insertCost());

  await inTransaction(async (client) => {
    await prepareFinancialEvidence(client);
    const winnerLink = await client.query(
      `
        UPDATE audio_master_generations
        SET provider_run_id = $4
        WHERE id = $1
          AND workspace_id = $2
          AND production_run_id = $3
      `,
      [generationId, workspaceId, productionRunId, providerRunId],
    );
    assert.equal(winnerLink.rowCount, 1);
  });

  await assert.rejects(
    insertCost(pool, {
      id: "97000000-0000-4000-8000-000000000031",
      unit: "TOKEN",
    }),
  );
  await assert.rejects(
    insertCost(pool, {
      id: "97000000-0000-4000-8000-000000000032",
      productionRunId: null,
    }),
  );

  await assert.rejects(
    insertCost(pool, {
      id: "97000000-0000-4000-8000-000000000033",
      status: "ESTIMATED",
    }),
  );

  await insertCost(pool, {
    id: adjustmentEntryId,
    status: "ADJUSTMENT",
    amountMinor: -1,
    quantity: 0,
  });

  await inTransaction(async (client) => {
    await insertSecondaryGenerationContext(client);
    await insertStarted(client, {
      id: secondaryProviderRunId,
      productionRunId: secondaryProductionRunId,
      generationId: secondaryGenerationId,
    });
    await prepareFinancialEvidence(client, {
      providerRunId: secondaryProviderRunId,
      costEntryId: secondaryCostEntryId,
      includeCounter: false,
      productionRunId: secondaryProductionRunId,
      generationId: secondaryGenerationId,
    });
    const secondaryWinnerLink = await client.query(
      `
        UPDATE audio_master_generations
        SET provider_run_id = $4
        WHERE id = $1
          AND workspace_id = $2
          AND production_run_id = $3
      `,
      [
        secondaryGenerationId,
        workspaceId,
        secondaryProductionRunId,
        secondaryProviderRunId,
      ],
    );
    assert.equal(secondaryWinnerLink.rowCount, 1);
  });

  await assert.rejects(
    pool.query(
      `
        UPDATE cost_ledger_entries
        SET provider_run_id = $2
        WHERE id = $1
      `,
      [adjustmentEntryId, secondaryProviderRunId],
    ),
  );
  await assert.rejects(
    pool.query(
      `
        UPDATE cost_ledger_entries
        SET production_run_id = $2
        WHERE id = $1
      `,
      [adjustmentEntryId, secondaryProductionRunId],
    ),
  );
  await assert.rejects(
    pool.query(
      `
        UPDATE cost_ledger_entries
        SET provider_run_id = $2,
          production_run_id = $3
        WHERE id = $1
      `,
      [
        adjustmentEntryId,
        secondaryProviderRunId,
        secondaryProductionRunId,
      ],
    ),
  );
  await assert.rejects(
    pool.query(
      `
        UPDATE cost_ledger_entries
        SET workspace_id =
          '97000000-0000-4000-8000-000000000099'
        WHERE id = $1
      `,
      [adjustmentEntryId],
    ),
  );
  await assert.rejects(
    pool.query(
      `
        UPDATE cost_ledger_entries
        SET cost_type = 'STORAGE'
        WHERE id = $1
      `,
      [adjustmentEntryId],
    ),
  );
  await assert.rejects(
    pool.query(
      `
        UPDATE cost_ledger_entries
        SET status = 'ESTIMATED'
        WHERE id = $1
      `,
      [adjustmentEntryId],
    ),
  );
  await assert.rejects(
    pool.query(
      `
        UPDATE cost_ledger_entries
        SET status = 'CONFIRMED'
        WHERE id = $1
      `,
      [adjustmentEntryId],
    ),
  );

  await pool.query(
    `
      UPDATE cost_ledger_entries
      SET amount_minor = -2
      WHERE id = $1
    `,
    [adjustmentEntryId],
  );
  const adjustment = await pool.query<{
    amount_minor: string;
    provider_run_id: string;
    status: string;
  }>(
    `
      SELECT amount_minor::text, provider_run_id, status
      FROM cost_ledger_entries
      WHERE id = $1
    `,
    [adjustmentEntryId],
  );
  assert.deepEqual(adjustment.rows[0], {
    amount_minor: "-2",
    provider_run_id: providerRunId,
    status: "ADJUSTMENT",
  });

  await assert.rejects(
    pool.query(
      "UPDATE cost_ledger_entries SET amount_minor = 1 WHERE id = $1",
      [costEntryId],
    ),
  );
  await assert.rejects(
    pool.query(
      "DELETE FROM cost_ledger_entries WHERE id = $1",
      [costEntryId],
    ),
  );

  const llmId =
    "97000000-0000-4000-8000-000000000035";
  await pool.query(
    `
      INSERT INTO provider_runs (
        id, workspace_id, provider_type, provider_name,
        model_name, operation, request_fingerprint,
        status, metadata, started_at
      ) VALUES (
        $1, $2, 'LLM', 'scripted', 'scripted-v1',
        'script.generate', $3, 'STARTED',
        '{}'::jsonb, $4
      )
    `,
    [llmId, workspaceId, hashA, startedAt],
  );

  await assert.rejects(
    insertCost(pool, {
      id: "97000000-0000-4000-8000-000000000036",
      providerRunId: llmId,
      productionRunId: null,
      costType: "LLM",
      unit: "CHARACTER",
    }),
  );
});

test("guards the monthly counter and publishes its lock key index", async () => {
  await insertCounter();

  await assert.rejects(
    insertCounter(pool, {
      scopeKey: "bad-period",
      period: "2099-07-02",
    }),
  );
  await assert.rejects(
    insertCounter(pool, {
      scopeKey: "bad-limit",
      allocated: 1_000_001,
    }),
  );

  await pool.query(
    `
      UPDATE tts_quota_period_counters
      SET free_characters_allocated = 101,
        updated_at = '2099-07-30T10:00:01.000Z'
      WHERE quota_scope_key = 'google-test-scope'
    `,
  );
  await assert.rejects(
    pool.query(
      `
        UPDATE tts_quota_period_counters
        SET free_characters_allocated = 100
        WHERE quota_scope_key = 'google-test-scope'
      `,
    ),
  );
  await assert.rejects(
    pool.query(
      `
        UPDATE tts_quota_period_counters
        SET quota_policy_id = 'changed'
        WHERE quota_scope_key = 'google-test-scope'
      `,
    ),
  );
  await assert.rejects(
    pool.query(
      `
        DELETE FROM tts_quota_period_counters
        WHERE quota_scope_key = 'google-test-scope'
      `,
    ),
  );

  const index = await pool.query<{ indexname: string }>(
    `
      SELECT indexname
      FROM pg_indexes
      WHERE tablename = 'tts_quota_period_counters'
        AND indexname =
          'tts_quota_period_counters_provider_period_idx'
    `,
  );
  assert.equal(index.rowCount, 1);
});

test("accepts coherent allocations and rejects false authoritative evidence", async () => {
  await insertStarted();

  await inTransaction(async (client) => {
    await finalize(client);
    await insertCost(client);
    await insertCounter(client);

    await expectStatementRejected(
      client,
      "invalid_arithmetic",
      () => insertAllocation(client, { free: 99 }),
    );
    await expectStatementRejected(
      client,
      "invalid_pricing",
      () => insertAllocation(client, { pricingHash: hashA }),
    );
    await expectStatementRejected(
      client,
      "invalid_shared_authority",
      () =>
        insertAllocation(client, {
          authority: "SHARED",
          status: "CONFIRMED",
        }),
    );
    await expectStatementRejected(
      client,
      "invalid_unknown_authority",
      () =>
        insertAllocation(client, {
          authority: "UNKNOWN",
          status: "CONFIRMED",
        }),
    );

    await insertAllocation(client);
    const winnerLink = await client.query(
      `
        UPDATE audio_master_generations
        SET provider_run_id = $4
        WHERE id = $1
          AND workspace_id = $2
          AND production_run_id = $3
      `,
      [generationId, workspaceId, productionRunId, providerRunId],
    );
    assert.equal(winnerLink.rowCount, 1);
  });

  await assert.rejects(insertAllocation());
  await assert.rejects(
    pool.query(
      `
        UPDATE tts_quota_allocations
        SET amount_minor = 1
        WHERE provider_run_id = $1
      `,
      [providerRunId],
    ),
  );
  await assert.rejects(
    pool.query(
      `
        DELETE FROM tts_quota_allocations
        WHERE provider_run_id = $1
      `,
      [providerRunId],
    ),
  );
});

test("defers terminal TTS financial completeness until commit", async () => {
  await insertStarted();

  await assert.rejects(insertCost());

  await expectCommitRejected(async (client) => {
    await finalize(client);
  });

  await expectCommitRejected(async (client) => {
    await finalize(client);
    await insertCost(client);
  });

  await insertCounter();
  await assert.rejects(
    insertAllocation(pool, {
      costEntryId:
        "97000000-0000-4000-8000-000000000098",
    }),
  );

  await inTransaction(async (client) => {
    await prepareFinancialEvidence(client, {
      includeCounter: false,
    });
    const winnerLink = await client.query(
      `
        UPDATE audio_master_generations
        SET provider_run_id = $4
        WHERE id = $1
          AND workspace_id = $2
          AND production_run_id = $3
      `,
      [generationId, workspaceId, productionRunId, providerRunId],
    );
    assert.equal(winnerLink.rowCount, 1);
  });

  const evidence = await pool.query<{
    run_status: string;
    cost_count: string;
    allocation_count: string;
  }>(
    `
      SELECT
        provider_run.status AS run_status,
        (
          SELECT count(*)::text
          FROM cost_ledger_entries
          WHERE provider_run_id = provider_run.id
            AND status IN ('CONFIRMED', 'ESTIMATED')
        ) AS cost_count,
        (
          SELECT count(*)::text
          FROM tts_quota_allocations
          WHERE provider_run_id = provider_run.id
        ) AS allocation_count
      FROM provider_runs AS provider_run
      WHERE provider_run.id = $1
    `,
    [providerRunId],
  );
  assert.deepEqual(evidence.rows[0], {
    run_status: "SUCCEEDED",
    cost_count: "1",
    allocation_count: "1",
  });
});

test("links one successful winner only after financial allocation", async () => {
  await insertStarted();

  await assert.rejects(
    pool.query(
      `
        UPDATE audio_master_generations
        SET provider_run_id = $2
        WHERE id = $1
      `,
      [generationId, providerRunId],
    ),
  );

  await inTransaction(async (client) => {
    await prepareFinancialEvidence(client);
    const winnerLink = await client.query(
      `
        UPDATE audio_master_generations
        SET provider_run_id = $4
        WHERE id = $1
          AND workspace_id = $2
          AND production_run_id = $3
      `,
      [generationId, workspaceId, productionRunId, providerRunId],
    );
    assert.equal(winnerLink.rowCount, 1);
  });

  await assert.rejects(
    pool.query(
      `
        UPDATE audio_master_generations
        SET provider_run_id = NULL
        WHERE id = $1
      `,
      [generationId],
    ),
  );

  const linked = await pool.query<{
    provider_run_id: string | null;
  }>(
    `
      SELECT provider_run_id
      FROM audio_master_generations
      WHERE id = $1
    `,
    [generationId],
  );
  assert.equal(
    linked.rows[0]?.provider_run_id,
    providerRunId,
  );
});

test("rejects a financially complete successful run without a winner link at commit", async () => {
  await expectCommitRejected(
    async (client) => {
      await insertStarted(client);
      await prepareFinancialEvidence(client);
    },
    /successful TTS ProviderRun must be linked as the winning Audio Master ProviderRun/,
  );
});

test("rejects a second financially complete success when the first run remains winner", async () => {
  await inTransaction(async (client) => {
    await insertStarted(client);
    await prepareFinancialEvidence(client);
    await client.query(
      `
        UPDATE audio_master_generations
        SET provider_run_id = $2
        WHERE id = $1
      `,
      [generationId, providerRunId],
    );
  });

  await expectCommitRejected(
    async (client) => {
      await insertStarted(client, {
        id: secondaryProviderRunId,
      });
      await finalize(client, {
        id: secondaryProviderRunId,
      });
      await insertCost(client, {
        id: secondaryCostEntryId,
        providerRunId: secondaryProviderRunId,
      });
      await client.query(
        `
          UPDATE tts_quota_period_counters
          SET free_characters_allocated = 200,
            updated_at = '2099-07-30T10:00:01.000Z'
          WHERE quota_scope_key = 'google-test-scope'
        `,
      );
      await insertAllocation(client, {
        providerRunId: secondaryProviderRunId,
        costEntryId: secondaryCostEntryId,
        before: 999_900,
        after: 999_800,
      });
    },
    /successful TTS ProviderRun must be linked as the winning Audio Master ProviderRun/,
  );
});

test("accepts a financially complete failed run without a winner link", async () => {
  await inTransaction(async (client) => {
    await insertStarted(client);
    await prepareFinancialEvidence(client, {
      status: "ESTIMATED",
      terminalStatus: "FAILED",
    });
  });

  const run = await pool.query<{ status: string }>(
    "SELECT status FROM provider_runs WHERE id = $1",
    [providerRunId],
  );
  assert.equal(run.rows[0]?.status, "FAILED");
});

test("commits the required financial finalization order atomically", async () => {
  await inTransaction(async (client) => {
    await insertStarted(client);
    await prepareFinancialEvidence(client);
    await client.query(
      `
        UPDATE audio_master_generations
        SET provider_run_id = $2
        WHERE id = $1
      `,
      [generationId, providerRunId],
    );
  });

  const evidence = await pool.query<{
    run_status: string;
    cost_count: string;
    allocation_count: string;
    linked_provider_run_id: string | null;
  }>(
    `
      SELECT
        provider_run.status AS run_status,
        (
          SELECT count(*)::text
          FROM cost_ledger_entries
          WHERE provider_run_id = provider_run.id
            AND status IN ('CONFIRMED', 'ESTIMATED')
        ) AS cost_count,
        (
          SELECT count(*)::text
          FROM tts_quota_allocations
          WHERE provider_run_id = provider_run.id
        ) AS allocation_count,
        generation.provider_run_id AS linked_provider_run_id
      FROM provider_runs AS provider_run
      INNER JOIN audio_master_generations AS generation
        ON generation.id =
          provider_run.audio_master_generation_id
      WHERE provider_run.id = $1
    `,
    [providerRunId],
  );

  assert.deepEqual(evidence.rows[0], {
    run_status: "SUCCEEDED",
    cost_count: "1",
    allocation_count: "1",
    linked_provider_run_id: providerRunId,
  });
});
