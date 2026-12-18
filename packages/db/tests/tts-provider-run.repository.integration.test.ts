import assert from "node:assert/strict";
import test from "node:test";

import {
  TTSProviderRunReconciliationError,
  TTSProviderRunValidationError,
  type FinalizeTTSProviderRunFinancialInput,
  type TTSProviderRunFinancialEvidence,
  type TTSProviderRunMetadataV1,
  type TTSProviderRunStartInput,
} from "@mediapilot/application";
import type {
  Pool,
  PoolClient,
  QueryResult,
  QueryResultRow,
} from "pg";

import {
  officialGoogleNeural2TtsPricingPolicyV1,
} from "../../application/src/tts/tts-pricing-policy.js";
import {
  officialGoogleNeural2TtsQuotaPolicyV1,
} from "../../application/src/tts/tts-quota-policy.js";
import {
  createDatabasePool,
  publishPromptsV1,
} from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import {
  PILOT_FIXTURES,
} from "../src/seed/pilot-fixtures.js";
import {
  seedPilotProfile,
} from "../src/seed/seed-pilot-profile.js";
import {
  PostgresTTSProviderRunRepository,
} from "../src/tts/postgres-tts-provider-run.repository.js";

const databaseUrl = process.env.DATABASE_URL;

if (
  !databaseUrl ||
  process.env.MEDIAPILOT_DB_TESTS !== "1" ||
  process.env.MEDIAPILOT_DB_SEED !== "1" ||
  !new URL(databaseUrl).pathname.slice(1).endsWith("_test")
) {
  throw new Error(
    "TTS repository integration tests require disposable test PostgreSQL.",
  );
}

interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<R>>;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

interface QueryHooks {
  readonly onConnect?: (client: PoolClient) => Promise<void>;
  readonly onRelease?: (client: PoolClient) => void;
  readonly beforeQuery?: (sql: string, client: PoolClient) => Promise<void>;
  readonly afterQuery?: (sql: string, client: PoolClient) => Promise<void>;
}

const pool = createDatabasePool({
  connectionString: databaseUrl,
  maxConnections: 6,
});
const repository = new PostgresTTSProviderRunRepository(pool);

const workspaceId = PILOT_FIXTURES.workspace.id;
const ownerId = PILOT_FIXTURES.owner.id;
const storyId = PILOT_FIXTURES.story.id;
const channelProfileId = PILOT_FIXTURES.channelProfile.id;
const workflowDefinitionId = PILOT_FIXTURES.workflowDefinition.id;
const scriptVersionId = uuid(1);
const productionRunId = uuid(2);
const workflowRunId = uuid(3);
const stepRunId = uuid(4);
const generationId = uuid(5);
const providerRunId = uuid(6);
const costEntryId = uuid(7);
const correlationId = uuid(8);
const secondaryGenerationId = uuid(9);
const secondaryProviderRunId = uuid(10);
const secondaryCostEntryId = uuid(11);
const concurrencyGenerationAId = uuid(14);
const secondaryWorkspaceId = uuid(100);
const secondaryChannelProfileId = uuid(101);
const secondaryStoryId = uuid(102);
const secondaryScriptVersionId = uuid(103);
const secondaryProductionRunId = uuid(104);
const secondaryWorkflowRunId = uuid(105);
const secondaryStepRunId = uuid(106);
const secondaryCorrelationId = uuid(107);
const secondaryWorkspaceGenerationId = uuid(108);
const hashA = "a".repeat(64);
const hashB = "b".repeat(64);
const countingPolicyHash = "c".repeat(64);
const startedAt = new Date("2099-07-30T10:00:00.000Z");
const finishedAt = new Date("2099-07-30T10:00:00.250Z");

function uuid(value: number): string {
  return `98000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function withTimeout<T>(
  promise: Promise<T>,
  label: string,
  timeoutMs = 10_000,
): Promise<T> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error(`${label} timed out`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}

function metadata(
  activeGenerationId = generationId,
  inputCharacters = 120,
  billableCharacters = 100,
  activeCorrelationId = correlationId,
  activeScriptVersionId = scriptVersionId,
): TTSProviderRunMetadataV1 {
  return Object.freeze({
    version: 1,
    family: "NEURAL2",
    sku: officialGoogleNeural2TtsPricingPolicyV1.sku,
    attemptNumber: 1,
    maxAttempts: 3,
    correlationId: activeCorrelationId,
    generationId: activeGenerationId,
    scriptVersionId: activeScriptVersionId,
    voiceConfigVersion: "voice-config-fr-mvp-v1",
    voiceConfigHash: hashA,
    ssmlHash: hashB,
    countingPolicyId: "google-ssml-billing-v1",
    countingPolicyVersion: "1",
    countingPolicyHash,
    pricingPolicyId: officialGoogleNeural2TtsPricingPolicyV1.id,
    pricingPolicyVersion: String(officialGoogleNeural2TtsPricingPolicyV1.version),
    pricingPolicyHash: officialGoogleNeural2TtsPricingPolicyV1.contentHash,
    quotaPolicyId: officialGoogleNeural2TtsQuotaPolicyV1.id,
    quotaPolicyVersion: String(officialGoogleNeural2TtsQuotaPolicyV1.version),
    quotaPolicyHash: officialGoogleNeural2TtsQuotaPolicyV1.contentHash,
    inputCharacters,
    billableCharacters,
  });
}

function startInput(options: {
  id?: string;
  workspaceId?: string;
  productionRunId?: string;
  generationId?: string;
  correlationId?: string;
  scriptVersionId?: string;
  inputCharacters?: number;
  billableCharacters?: number;
  operation?: string;
  startedAt?: Date;
} = {}): TTSProviderRunStartInput {
  const activeGenerationId = options.generationId ?? generationId;
  return Object.freeze({
    id: options.id ?? providerRunId,
    workspaceId: options.workspaceId ?? workspaceId,
    productionRunId: options.productionRunId ?? productionRunId,
    providerType: "TTS",
    providerName: "GOOGLE",
    operation: options.operation ?? "audio-master.synthesize",
    requestFingerprint: hashA,
    startedAt: options.startedAt ?? startedAt,
    metadata: metadata(
      activeGenerationId,
      options.inputCharacters ?? 120,
      options.billableCharacters ?? 100,
      options.correlationId ?? correlationId,
      options.scriptVersionId ?? scriptVersionId,
    ),
  });
}

function expectedCostStatus(
  status: "SUCCEEDED" | "FAILED" | "UNKNOWN",
  exactUsage: boolean,
  authority: "DEDICATED" | "SHARED" | "UNKNOWN",
): "CONFIRMED" | "ESTIMATED" {
  return status !== "UNKNOWN" && exactUsage && authority === "DEDICATED"
    ? "CONFIRMED"
    : "ESTIMATED";
}

function finalizeInput(options: {
  id?: string;
  costLedgerEntryId?: string;
  workspaceId?: string;
  productionRunId?: string;
  status?: "SUCCEEDED" | "FAILED" | "UNKNOWN";
  exactUsage?: boolean;
  partialUsage?: "INPUT_ONLY" | "BILLABLE_ONLY";
  inputCharacters?: number;
  billableCharacters?: number;
  chargeableCharacters?: number;
  costStatus?: "CONFIRMED" | "ESTIMATED";
  scopeAuthority?: "DEDICATED" | "SHARED" | "UNKNOWN";
  quotaScopeKey?: string;
  quotaPeriod?: string;
  latencyMs?: number;
  finishedAt?: Date;
  errorClassification?: string | null;
  errorCode?: string | null;
} = {}): FinalizeTTSProviderRunFinancialInput {
  const status = options.status ?? "SUCCEEDED";
  const exactUsage = options.exactUsage ?? true;
  const authority = options.scopeAuthority ?? "DEDICATED";
  const inputCharacters = options.partialUsage === "BILLABLE_ONLY"
    ? null
    : exactUsage || options.partialUsage === "INPUT_ONLY"
      ? options.inputCharacters ?? 120
      : null;
  const billableCharacters = options.partialUsage === "INPUT_ONLY"
    ? null
    : exactUsage || options.partialUsage === "BILLABLE_ONLY"
      ? options.billableCharacters ?? 100
      : null;
  const unknown = status === "UNKNOWN";
  const failed = status === "FAILED";
  return Object.freeze({
    id: options.id ?? providerRunId,
    costLedgerEntryId: options.costLedgerEntryId ?? costEntryId,
    workspaceId: options.workspaceId ?? workspaceId,
    productionRunId: options.productionRunId ?? productionRunId,
    providerType: "TTS",
    status,
    externalRequestId: status === "SUCCEEDED" ? "tts-request-1" : null,
    inputCharacters,
    billableCharacters,
    chargeableCharacters: options.chargeableCharacters ?? options.billableCharacters ?? 100,
    latencyMs: options.latencyMs ?? 250,
    errorClassification: options.errorClassification === undefined
      ? unknown
        ? "UNKNOWN_RESULT"
        : failed
          ? "PERMANENT"
          : null
      : options.errorClassification,
    errorCode: options.errorCode === undefined
      ? status === "SUCCEEDED"
        ? null
        : "TTS_TEST_FAILURE"
      : options.errorCode,
    finishedAt: options.finishedAt ?? finishedAt,
    costStatus: options.costStatus ?? expectedCostStatus(status, exactUsage, authority),
    quotaScopeKey: options.quotaScopeKey ?? "google-test-scope",
    quotaPeriod: options.quotaPeriod ?? "2099-07",
    scopeAuthority: authority,
    pricingPolicy: officialGoogleNeural2TtsPricingPolicyV1,
    quotaPolicy: officialGoogleNeural2TtsQuotaPolicyV1,
  });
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
    inputCharacters?: number;
  } = {},
): Promise<void> {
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
        NULL, $7, 'CREATING',
        'voice-config-fr-mvp-v1', $8,
        'french-mvp-v1', 'audio-master-ssml-v2', $9,
        $10, NULL, NULL, NULL, NULL, NULL,
        'tts-test-worker', '2099-07-30T10:10:00.000Z', 1,
        $11, 1, '2099-07-30T09:55:00.000Z',
        '2099-07-30T09:55:00.000Z', NULL,
        NULL, NULL, NULL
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
      hashA,
      hashB,
      options.inputCharacters ?? 120,
      options.correlationId ?? correlationId,
    ],
  );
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
  await seedPilotProfile({ connectionString: databaseUrl as string });
  const prompts = await publishPromptsV1(pool, {
    workspaceId,
    publishedBy: ownerId,
    publishedAt: new Date("2099-07-30T09:00:00.000Z"),
  });
  const prompt = prompts.find(
    (candidate) => candidate.definition.key === "script.youtube-long.fr",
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
        $4, $5, '{}'::jsonb, 'TTS repository test',
        'Texte de narration approuve.', 5, 3000,
        '{}'::jsonb, 'APPROVED', $6,
        '2099-07-30T09:05:00.000Z'
      )
    `,
    [scriptVersionId, storyId, prompt.version.id, hashA, hashB, ownerId],
  );
  await pool.query(
    `
      INSERT INTO production_runs (
        id, workspace_id, story_id, channel_profile_id,
        format_type, status, strategy_version_id,
        template_version_id, requested_by
      ) VALUES (
        $1, $2, $3, $4, 'YOUTUBE_LONG', 'RUNNING',
        $5, $6, $7
      )
    `,
    [productionRunId, workspaceId, storyId, channelProfileId, uuid(12), uuid(13), ownerId],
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
    [workflowRunId, workspaceId, workflowDefinitionId, productionRunId, correlationId],
  );
  await pool.query(
    "UPDATE production_runs SET workflow_run_id = $2 WHERE id = $1",
    [productionRunId, workflowRunId],
  );
  await pool.query(
    `
      INSERT INTO step_runs (
        id, workflow_run_id, step_key, status,
        max_attempts, input_ref
      ) VALUES (
        $1, $2, 'media.generate_voice', 'QUEUED', 1, $3::jsonb
      )
    `,
    [stepRunId, workflowRunId, JSON.stringify({ scriptVersionId })],
  );
  await insertGeneration(pool, generationId);
}

async function insertSecondaryWorkspaceContext(): Promise<void> {
  await pool.query(
    `INSERT INTO workspaces (id, name, slug, status, default_timezone)
     VALUES ($1, 'Secondary TTS workspace', 'secondary-tts-repository', 'ACTIVE', 'UTC')`,
    [secondaryWorkspaceId],
  );
  await pool.query(
    `INSERT INTO workspace_memberships (workspace_id, user_id, role)
     VALUES ($1, $2, 'OWNER')`,
    [secondaryWorkspaceId, ownerId],
  );
  await pool.query(
    `
      INSERT INTO channel_profiles (
        id, workspace_id, name, slug, niche, language, timezone, status
      ) VALUES (
        $1, $2, 'Secondary TTS channel', 'secondary-tts-repository',
        'test', 'fr-FR', 'UTC', 'ACTIVE'
      )
    `,
    [secondaryChannelProfileId, secondaryWorkspaceId],
  );
  await pool.query(
    `
      INSERT INTO stories (
        id, workspace_id, channel_profile_id, title, angle,
        promise, why_now, viewer_value, audience, summary,
        status, risk_level
      ) VALUES (
        $1, $2, $3, 'Secondary story', 'Test', 'Test.', 'Now.',
        'Evidence.', 'Test', 'Secondary TTS story.', 'DRAFT', 'LOW'
      )
    `,
    [secondaryStoryId, secondaryWorkspaceId, secondaryChannelProfileId],
  );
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
        $1, $2, 1, 'youtube-long',
        (SELECT id FROM prompt_versions ORDER BY created_at LIMIT 1),
        NULL, 'fr-FR', 1, 1,
        'mediapilot://prompts/script/output/v1', $3, $4,
        '{}'::jsonb, 'Secondary TTS test',
        'Texte secondaire.', 2, 1200, '{}'::jsonb,
        'APPROVED', $5, '2099-07-30T09:05:00.000Z'
      )
    `,
    [secondaryScriptVersionId, secondaryStoryId, hashA, hashB, ownerId],
  );
  await pool.query(
    `
      INSERT INTO production_runs (
        id, workspace_id, story_id, channel_profile_id,
        format_type, status, strategy_version_id,
        template_version_id, requested_by
      ) VALUES (
        $1, $2, $3, $4, 'YOUTUBE_LONG', 'RUNNING', $5, $6, $7
      )
    `,
    [secondaryProductionRunId, secondaryWorkspaceId, secondaryStoryId,
      secondaryChannelProfileId, uuid(109), uuid(110), ownerId],
  );
  await pool.query(
    `
      INSERT INTO workflow_runs (
        id, workspace_id, workflow_definition_id,
        production_run_id, status, current_stage,
        correlation_id, started_at
      ) VALUES (
        $1, $2, $3, $4, 'RUNNING', 'media.generate_voice', $5,
        '2099-07-30T09:10:00.000Z'
      )
    `,
    [secondaryWorkflowRunId, secondaryWorkspaceId, workflowDefinitionId,
      secondaryProductionRunId, secondaryCorrelationId],
  );
  await pool.query(
    "UPDATE production_runs SET workflow_run_id = $2 WHERE id = $1",
    [secondaryProductionRunId, secondaryWorkflowRunId],
  );
  await pool.query(
    `INSERT INTO step_runs (id, workflow_run_id, step_key, status, max_attempts, input_ref)
     VALUES ($1, $2, 'media.generate_voice', 'QUEUED', 1, $3::jsonb)`,
    [secondaryStepRunId, secondaryWorkflowRunId,
      JSON.stringify({ scriptVersionId: secondaryScriptVersionId })],
  );
  await insertGeneration(pool, secondaryWorkspaceGenerationId, {
    workspaceId: secondaryWorkspaceId,
    productionRunId: secondaryProductionRunId,
    workflowRunId: secondaryWorkflowRunId,
    stepRunId: secondaryStepRunId,
    scriptVersionId: secondaryScriptVersionId,
    correlationId: secondaryCorrelationId,
  });
}

async function insertCounter(options: {
  allocated?: bigint;
  authority?: "DEDICATED" | "SHARED" | "UNKNOWN";
  scopeKey?: string;
  period?: string;
} = {}): Promise<void> {
  await pool.query(
    `
      INSERT INTO tts_quota_period_counters (
        quota_scope_key, quota_period, provider_name,
        billing_family, sku, scope_authority,
        quota_policy_id, quota_policy_version,
        quota_policy_hash, free_characters_limit,
        free_characters_allocated, created_at, updated_at
      ) VALUES (
        $1, $2::date, 'GOOGLE', 'NEURAL2', $3, $4,
        $5, '1', $6, $7::bigint, $8::bigint,
        '2099-07-01T00:00:00.000Z',
        '2099-07-01T00:00:00.000Z'
      )
    `,
    [
      options.scopeKey ?? "google-test-scope",
      options.period ?? "2099-07-01",
      officialGoogleNeural2TtsQuotaPolicyV1.sku,
      options.authority ?? "DEDICATED",
      officialGoogleNeural2TtsQuotaPolicyV1.id,
      officialGoogleNeural2TtsQuotaPolicyV1.contentHash,
      officialGoogleNeural2TtsQuotaPolicyV1.freeCharactersPerPeriod,
      (options.allocated ?? 0n).toString(),
    ],
  );
}

async function storedRun(id = providerRunId): Promise<{
  status: string;
  input_characters: string | null;
  billable_characters: string | null;
}> {
  const result = await pool.query<{
    status: string;
    input_characters: string | null;
    billable_characters: string | null;
  }>(
    `SELECT status, input_characters::text, billable_characters::text
     FROM provider_runs WHERE id = $1`,
    [id],
  );
  const row = result.rows[0];
  assert.ok(row);
  return row;
}

async function proofCounts(id = providerRunId): Promise<{
  costs: string;
  allocations: string;
}> {
  const result = await pool.query<{ costs: string; allocations: string }>(
    `
      SELECT
        (SELECT count(*)::text FROM cost_ledger_entries
         WHERE provider_run_id = $1 AND status IN ('CONFIRMED', 'ESTIMATED')) AS costs,
        (SELECT count(*)::text FROM tts_quota_allocations
         WHERE provider_run_id = $1) AS allocations
    `,
    [id],
  );
  const row = result.rows[0];
  assert.ok(row);
  return row;
}

async function assertNoPartialProof(id = providerRunId): Promise<void> {
  assert.deepEqual(await storedRun(id), {
    status: "STARTED",
    input_characters: null,
    billable_characters: null,
  });
  assert.deepEqual(await proofCounts(id), { costs: "0", allocations: "0" });
}

function interceptedPool(base: Pool, hooks: QueryHooks): Pool {
  return new Proxy(base, {
    get(target, property, receiver) {
      if (property === "connect") {
        return async () => {
          const client = await target.connect();
          await hooks.onConnect?.(client);
          return new Proxy(client, {
            get(clientTarget, clientProperty, clientReceiver) {
              if (clientProperty === "query") {
                return async (...args: unknown[]) => {
                  const sql = typeof args[0] === "string" ? args[0] : "";
                  await hooks.beforeQuery?.(sql, clientTarget);
                  const query = clientTarget.query as unknown as
                    (...queryArgs: unknown[]) => Promise<unknown>;
                  const result = await query.apply(clientTarget, args);
                  await hooks.afterQuery?.(sql, clientTarget);
                  return result;
                };
              }
              if (clientProperty === "release") {
                return (...args: unknown[]) => {
                  hooks.onRelease?.(clientTarget);
                  const release = clientTarget.release as unknown as
                    (...releaseArgs: unknown[]) => unknown;
                  return release.apply(clientTarget, args);
                };
              }
              const value = Reflect.get(clientTarget, clientProperty, clientReceiver) as unknown;
              return typeof value === "function"
                ? (value as (...args: unknown[]) => unknown).bind(clientTarget)
                : value;
            },
          });
        };
      }
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  }) as Pool;
}

async function waitForBlocking(blockedPid: number, blockerPid: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const result = await pool.query<{ blockers: number[] }>(
      "SELECT pg_blocking_pids($1)::int[] AS blockers",
      [blockedPid],
    );
    if (result.rows[0]?.blockers.includes(blockerPid)) {
      return;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("PostgreSQL did not expose the expected blocking relation");
}

test.before(async () => {
  await runMigrations({ connectionString: databaseUrl, direction: "up" });
});

test.after(async () => {
  await pool.end();
});

test("PostgresTTSProviderRunRepository contract", async (context) => {
  await context.test("01 persists a valid TTS STARTED run", async () => {
    await reset();
    await repository.start(startInput());
    assert.deepEqual(await storedRun(), {
      status: "STARTED", input_characters: null, billable_characters: null,
    });
  });

  await context.test("02 accepts an identical repeated start", async () => {
    await reset();
    const input = startInput();
    await repository.start(input);
    await repository.start(input);
    const count = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM provider_runs WHERE id = $1", [input.id],
    );
    assert.equal(count.rows[0]?.count, "1");
  });

  await context.test("03 rejects a divergent repeated start", async () => {
    await reset();
    await repository.start(startInput());
    await assert.rejects(
      repository.start(startInput({ operation: "audio-master.other" })),
      TTSProviderRunValidationError,
    );
    assert.equal((await storedRun()).status, "STARTED");

    const sqlFailure = new Error("TEST_START_SQL_FAILURE");
    let sqlRollbackAttempted = false;
    let sqlReleases = 0;
    const sqlRepository = new PostgresTTSProviderRunRepository(
      interceptedPool(pool, {
        onRelease: () => {
          sqlReleases += 1;
        },
        beforeQuery: async (sql) => {
          if (sql.trim() === "ROLLBACK") {
            sqlRollbackAttempted = true;
          }
          if (/INSERT INTO provider_runs/u.test(sql)) {
            throw sqlFailure;
          }
        },
      }),
    );
    await assert.rejects(
      sqlRepository.start(startInput({ id: uuid(12) })),
      (error: unknown) => {
        assert.ok(error instanceof TTSProviderRunReconciliationError);
        assert.ok(!(error instanceof TTSProviderRunValidationError));
        assert.equal(error.cause, sqlFailure);
        return true;
      },
    );
    assert.equal(sqlRollbackAttempted, true);
    assert.equal(sqlReleases, 1);
    assert.deepEqual(await proofCounts(uuid(12)), { costs: "0", allocations: "0" });

    await reset();
    const commitFailure = new Error("TEST_START_COMMIT_FAILURE");
    let commitRollbackAttempted = false;
    let commitReleases = 0;
    const commitRepository = new PostgresTTSProviderRunRepository(
      interceptedPool(pool, {
        onRelease: () => {
          commitReleases += 1;
        },
        beforeQuery: async (sql) => {
          if (sql.trim() === "ROLLBACK") {
            commitRollbackAttempted = true;
          }
          if (sql.trim() === "COMMIT") {
            throw commitFailure;
          }
        },
      }),
    );
    await assert.rejects(
      commitRepository.start(startInput({ id: uuid(13) })),
      (error: unknown) => {
        assert.ok(error instanceof TTSProviderRunReconciliationError);
        assert.ok(!(error instanceof TTSProviderRunValidationError));
        assert.equal(error.cause, commitFailure);
        return true;
      },
    );
    assert.equal(commitRollbackAttempted, true);
    assert.equal(commitReleases, 1);
    assert.deepEqual(await proofCounts(uuid(13)), { costs: "0", allocations: "0" });
  });

  await context.test("04 detects the same id in another Workspace", async () => {
    await reset();
    await insertSecondaryWorkspaceContext();
    await repository.start(startInput());
    await assert.rejects(
      repository.start(startInput({
        workspaceId: secondaryWorkspaceId,
        productionRunId: secondaryProductionRunId,
        generationId: secondaryWorkspaceGenerationId,
        correlationId: secondaryCorrelationId,
        scriptVersionId: secondaryScriptVersionId,
      })),
      TTSProviderRunValidationError,
    );
  });

  for (const [number, authority, costStatus] of [
    ["05", "DEDICATED", "CONFIRMED"],
    ["06", "SHARED", "ESTIMATED"],
    ["07", "UNKNOWN", "ESTIMATED"],
  ] as const) {
    await context.test(`${number} finalizes exact success for ${authority}`, async () => {
      await reset();
      await repository.start(startInput());
      const evidence = await repository.finalize(finalizeInput({ scopeAuthority: authority }));
      assert.equal(evidence.terminalStatus, "SUCCEEDED");
      assert.equal(evidence.costStatus, costStatus);
      assert.equal(evidence.chargeableCharacters, "100");
      const winner = await pool.query<{ provider_run_id: string | null }>(
        "SELECT provider_run_id FROM audio_master_generations WHERE id = $1", [generationId],
      );
      assert.equal(winner.rows[0]?.provider_run_id, providerRunId);
    });
  }

  await context.test("08 rejects SUCCEEDED without exact usage before mutation", async () => {
    await reset();
    await repository.start(startInput());
    await assert.rejects(
      repository.finalize(finalizeInput({ exactUsage: false, costStatus: "ESTIMATED" })),
      TTSProviderRunReconciliationError,
    );
    await assertNoPartialProof();
  });

  await context.test("09 rejects a partial SUCCEEDED usage pair", async () => {
    for (const partialUsage of ["INPUT_ONLY", "BILLABLE_ONLY"] as const) {
      await reset();
      await repository.start(startInput());
      await assert.rejects(
        repository.finalize(finalizeInput({ partialUsage })),
        TTSProviderRunReconciliationError,
      );
      await assertNoPartialProof();
    }
  });

  await context.test("10 finalizes FAILED without exact usage as ESTIMATED", async () => {
    await reset();
    await repository.start(startInput());
    const evidence = await repository.finalize(finalizeInput({
      status: "FAILED", exactUsage: false,
    }));
    assert.equal(evidence.costStatus, "ESTIMATED");
    assert.deepEqual(await storedRun(), {
      status: "FAILED", input_characters: null, billable_characters: null,
    });
  });

  await context.test("11 finalizes FAILED with exact usage", async () => {
    await reset();
    await repository.start(startInput());
    const evidence = await repository.finalize(finalizeInput({ status: "FAILED" }));
    assert.equal(evidence.costStatus, "CONFIRMED");
    assert.equal((await storedRun()).billable_characters, "100");
  });

  await context.test("12 finalizes UNKNOWN without exact usage", async () => {
    await reset();
    await repository.start(startInput());
    const evidence = await repository.finalize(finalizeInput({
      status: "UNKNOWN", exactUsage: false,
    }));
    assert.equal(evidence.costStatus, "ESTIMATED");
    assert.equal((await storedRun()).input_characters, null);
  });

  await context.test("13 finalizes UNKNOWN with exact usage as ESTIMATED", async () => {
    await reset();
    await repository.start(startInput());
    const evidence = await repository.finalize(finalizeInput({ status: "UNKNOWN" }));
    assert.equal(evidence.costStatus, "ESTIMATED");
    assert.equal((await storedRun()).input_characters, "120");
  });

  await context.test("14 rejects UNKNOWN without UNKNOWN_RESULT", async () => {
    await reset();
    await repository.start(startInput());
    await assert.rejects(
      repository.finalize(finalizeInput({
        status: "UNKNOWN", exactUsage: false, errorClassification: "TRANSIENT",
      })),
      TTSProviderRunReconciliationError,
    );
    await assertNoPartialProof();
  });

  await context.test("15 rejects a divergent input costStatus", async () => {
    await reset();
    await repository.start(startInput());
    await assert.rejects(
      repository.finalize(finalizeInput({ costStatus: "ESTIMATED" })),
      TTSProviderRunReconciliationError,
    );
    await assertNoPartialProof();
  });

  await context.test("16 allocates a fully free quota", async () => {
    await reset();
    await repository.start(startInput());
    const evidence = await repository.finalize(finalizeInput());
    assert.deepEqual(
      [evidence.freeCharacters, evidence.paidCharacters, evidence.amountMinor],
      ["100", "0", "0"],
    );
  });

  await context.test("17 allocates a partially free quota", async () => {
    await reset();
    await insertCounter({ allocated: 999_950n });
    await repository.start(startInput());
    const evidence = await repository.finalize(finalizeInput());
    assert.deepEqual(
      [evidence.freeCharacters, evidence.paidCharacters, evidence.amountMinor],
      ["50", "50", "1"],
    );
  });

  await context.test("18 allocates an exhausted quota", async () => {
    await reset();
    await insertCounter({ allocated: 1_000_000n });
    await repository.start(startInput());
    const evidence = await repository.finalize(finalizeInput());
    assert.deepEqual(
      [evidence.freeCharacters, evidence.paidCharacters, evidence.amountMinor],
      ["0", "100", "1"],
    );
  });

  await context.test("19 consumes an already existing counter", async () => {
    await reset();
    await insertCounter({ allocated: 10n });
    await repository.start(startInput());
    const evidence = await repository.finalize(finalizeInput());
    assert.equal(evidence.quotaRemainingBefore, "999990");
  });

  await context.test("20 creates an absent counter exactly once", async () => {
    await reset();
    await repository.start(startInput());
    await repository.finalize(finalizeInput());
    const count = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM tts_quota_period_counters",
    );
    assert.equal(count.rows[0]?.count, "1");
  });

  await context.test("21 isolates a new calendar month", async () => {
    await reset();
    await insertCounter();
    await repository.start(startInput());
    const evidence = await repository.finalize(finalizeInput({ quotaPeriod: "2099-08" }));
    assert.equal(evidence.quotaPeriod, "2099-08");
    const count = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM tts_quota_period_counters",
    );
    assert.equal(count.rows[0]?.count, "2");
  });

  await context.test("22 returns persisted evidence for an identical retry", async () => {
    await reset();
    const input = finalizeInput();
    await repository.start(startInput());
    const first = await repository.finalize(input);
    const second = await repository.finalize(input);
    assert.deepEqual(second, first);
    assert.deepEqual(await proofCounts(), { costs: "1", allocations: "1" });
  });

  await context.test("23 rejects a divergent terminal retry", async () => {
    await reset();
    const input = finalizeInput();
    await repository.start(startInput());
    await repository.finalize(input);
    await assert.rejects(
      repository.finalize(finalizeInput({ latencyMs: 251 })),
      TTSProviderRunReconciliationError,
    );
    assert.deepEqual(await proofCounts(), { costs: "1", allocations: "1" });
  });

  await context.test("24 serializes concurrent finalization of one ProviderRun", async () => {
    await reset();
    await repository.start(startInput());
    const poolA = createDatabasePool({ connectionString: databaseUrl, maxConnections: 1 });
    const poolB = createDatabasePool({ connectionString: databaseUrl, maxConnections: 1 });
    try {
      const input = finalizeInput();
      const [first, second] = await Promise.all([
        new PostgresTTSProviderRunRepository(poolA).finalize(input),
        new PostgresTTSProviderRunRepository(poolB).finalize(input),
      ]);
      assert.deepEqual(second, first);
      assert.deepEqual(await proofCounts(), { costs: "1", allocations: "1" });
    } finally {
      await Promise.all([poolA.end(), poolB.end()]);
    }
  });

  await context.test("25 proves two transactions serialize an initially absent quota", async () => {
    await reset();
    await insertGeneration(pool, concurrencyGenerationAId, { inputCharacters: 600_000 });
    await insertGeneration(pool, secondaryGenerationId, { inputCharacters: 600_000 });
    await repository.start(startInput({
      id: providerRunId, generationId: concurrencyGenerationAId,
      inputCharacters: 600_000, billableCharacters: 600_000,
    }));
    await repository.start(startInput({
      id: secondaryProviderRunId, generationId: secondaryGenerationId,
      inputCharacters: 600_000, billableCharacters: 600_000,
    }));

    const baseA = createDatabasePool({ connectionString: databaseUrl, maxConnections: 1 });
    const baseB = createDatabasePool({ connectionString: databaseUrl, maxConnections: 1 });
    const aLocked = deferred<void>();
    const releaseA = deferred<void>();
    const bAtCounterInsert = deferred<void>();
    let aPid = 0;
    let bPid = 0;
    let firstPromise: Promise<TTSProviderRunFinancialEvidence> | undefined;
    let secondPromise: Promise<TTSProviderRunFinancialEvidence> | undefined;
    try {
      const poolA = interceptedPool(baseA, {
        onConnect: async (client) => {
          const result = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
          aPid = result.rows[0]?.pid ?? 0;
          await client.query("SET application_name = 'tts-quota-concurrency-a'");
        },
        afterQuery: async (sql) => {
          if (/FROM tts_quota_period_counters[\s\S]*FOR UPDATE/u.test(sql)) {
            aLocked.resolve();
            await releaseA.promise;
          }
        },
      });
      const poolB = interceptedPool(baseB, {
        onConnect: async (client) => {
          const result = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
          bPid = result.rows[0]?.pid ?? 0;
          await client.query("SET application_name = 'tts-quota-concurrency-b'");
        },
        beforeQuery: async (sql) => {
          if (/INSERT INTO tts_quota_period_counters/u.test(sql)) {
            bAtCounterInsert.resolve();
          }
        },
      });
      firstPromise = new PostgresTTSProviderRunRepository(poolA).finalize(finalizeInput({
        status: "FAILED", exactUsage: false,
        inputCharacters: 600_000, billableCharacters: 600_000,
        chargeableCharacters: 600_000,
      }));
      await withTimeout(aLocked.promise, "ProviderRun A counter lock barrier");
      secondPromise = new PostgresTTSProviderRunRepository(poolB).finalize(finalizeInput({
        id: secondaryProviderRunId,
        costLedgerEntryId: secondaryCostEntryId,
        status: "FAILED", exactUsage: false,
        inputCharacters: 600_000, billableCharacters: 600_000,
        chargeableCharacters: 600_000,
        finishedAt: new Date("2099-07-30T10:00:01.000Z"),
      }));
      await withTimeout(bAtCounterInsert.promise, "ProviderRun B counter insert barrier");
      await waitForBlocking(bPid, aPid);
      releaseA.resolve();
      const [first, second] = await Promise.all([firstPromise, secondPromise]);
      assert.deepEqual(
        [first.freeCharacters, first.paidCharacters], ["600000", "0"],
      );
      assert.deepEqual(
        [second.freeCharacters, second.paidCharacters], ["400000", "200000"],
      );
      const state = await pool.query<{
        allocated: string; free_sum: string; costs: string; allocations: string;
      }>(
        `
          SELECT
            (SELECT free_characters_allocated::text FROM tts_quota_period_counters) AS allocated,
            (SELECT sum(free_characters)::text FROM tts_quota_allocations) AS free_sum,
            (SELECT count(*)::text FROM cost_ledger_entries
             WHERE provider_run_id IN ($1, $2)) AS costs,
            (SELECT count(*)::text FROM tts_quota_allocations
             WHERE provider_run_id IN ($1, $2)) AS allocations
        `,
        [providerRunId, secondaryProviderRunId],
      );
      assert.deepEqual(state.rows[0], {
        allocated: "1000000", free_sum: "1000000", costs: "2", allocations: "2",
      });
    } finally {
      releaseA.resolve();
      await Promise.allSettled([
        ...(firstPromise ? [firstPromise] : []),
        ...(secondPromise ? [secondPromise] : []),
      ]);
      await Promise.all([baseA.end(), baseB.end()]);
    }
  });

  await context.test("26 rolls back a Cost Ledger id conflict", async () => {
    await reset();
    await insertGeneration(pool, secondaryGenerationId);
    await repository.start(startInput());
    await repository.finalize(finalizeInput());
    await repository.start(startInput({ id: secondaryProviderRunId, generationId: secondaryGenerationId }));
    await assert.rejects(
      repository.finalize(finalizeInput({
        id: secondaryProviderRunId, costLedgerEntryId: costEntryId,
        status: "FAILED", exactUsage: false,
      })),
      TTSProviderRunReconciliationError,
    );
    await assertNoPartialProof(secondaryProviderRunId);
  });

  await context.test("27 rolls back after the counter update", async () => {
    await reset();
    await repository.start(startInput());
    const failing = interceptedPool(pool, {
      beforeQuery: async (sql) => {
        if (/INSERT INTO tts_quota_allocations/u.test(sql)) {
          throw new Error("TEST_ALLOCATION_FAILPOINT");
        }
      },
    });
    await assert.rejects(
      new PostgresTTSProviderRunRepository(failing).finalize(finalizeInput()),
      TTSProviderRunReconciliationError,
    );
    await assertNoPartialProof();
    const counters = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM tts_quota_period_counters",
    );
    assert.equal(counters.rows[0]?.count, "0");
  });

  await context.test("28 rolls back when the winner link fails", async () => {
    await reset();
    await repository.start(startInput());
    const failing = interceptedPool(pool, {
      beforeQuery: async (sql) => {
        if (/UPDATE audio_master_generations[\s\S]*SET provider_run_id/u.test(sql)) {
          throw new Error("TEST_WINNER_FAILPOINT");
        }
      },
    });
    await assert.rejects(
      new PostgresTTSProviderRunRepository(failing).finalize(finalizeInput()),
      TTSProviderRunReconciliationError,
    );
    await assertNoPartialProof();
  });

  await context.test("29 rejects a second successful winner", async () => {
    await reset();
    await repository.start(startInput());
    await repository.finalize(finalizeInput());
    await repository.start(startInput({ id: secondaryProviderRunId }));
    await assert.rejects(
      repository.finalize(finalizeInput({
        id: secondaryProviderRunId, costLedgerEntryId: secondaryCostEntryId,
      })),
      TTSProviderRunReconciliationError,
    );
    await assertNoPartialProof(secondaryProviderRunId);
  });

  await context.test("30 rereads old proof after the counter advances", async () => {
    await reset();
    await insertGeneration(pool, secondaryGenerationId);
    const firstInput = finalizeInput({ status: "FAILED", exactUsage: false });
    await repository.start(startInput());
    const first = await repository.finalize(firstInput);
    await repository.start(startInput({ id: secondaryProviderRunId, generationId: secondaryGenerationId }));
    await repository.finalize(finalizeInput({
      id: secondaryProviderRunId, costLedgerEntryId: secondaryCostEntryId,
      status: "FAILED", exactUsage: false,
    }));
    const retried = await repository.finalize(firstInput);
    assert.deepEqual(retried, first);
    assert.equal(retried.quotaRemainingBefore, "1000000");
  });

  await context.test("31 never double allocates free characters", async () => {
    await reset();
    await insertGeneration(pool, concurrencyGenerationAId, { inputCharacters: 600_000 });
    await insertGeneration(pool, secondaryGenerationId, { inputCharacters: 600_000 });
    await repository.start(startInput({
      generationId: concurrencyGenerationAId,
      inputCharacters: 600_000, billableCharacters: 600_000,
    }));
    await repository.start(startInput({
      id: secondaryProviderRunId, generationId: secondaryGenerationId,
      inputCharacters: 600_000, billableCharacters: 600_000,
    }));
    await repository.finalize(finalizeInput({
      status: "FAILED", exactUsage: false,
      chargeableCharacters: 600_000,
    }));
    await repository.finalize(finalizeInput({
      id: secondaryProviderRunId, costLedgerEntryId: secondaryCostEntryId,
      status: "FAILED", exactUsage: false,
      chargeableCharacters: 600_000,
      finishedAt: new Date("2099-07-30T10:00:01.000Z"),
    }));
    const totals = await pool.query<{ free: string; allocated: string }>(
      `SELECT
         (SELECT sum(free_characters)::text FROM tts_quota_allocations) AS free,
         (SELECT free_characters_allocated::text FROM tts_quota_period_counters) AS allocated`,
    );
    assert.deepEqual(totals.rows[0], { free: "1000000", allocated: "1000000" });
  });

  await context.test("32 leaves no partial financial proof after rejection", async () => {
    await reset();
    await repository.start(startInput());
    await assert.rejects(
      repository.finalize(finalizeInput({ costStatus: "ESTIMATED" })),
      TTSProviderRunReconciliationError,
    );
    await assertNoPartialProof();
  });

  await context.test("33 releases every repository connection", async () => {
    await reset();
    await repository.start(startInput());
    await repository.finalize(finalizeInput());
    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.idleCount, pool.totalCount);
  });
});
