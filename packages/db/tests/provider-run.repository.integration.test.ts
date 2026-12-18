import assert from "node:assert/strict";
import test from "node:test";

import type {
  FinalizeProviderRunInput,
  StartProviderRunInput,
} from "@mediapilot/application";

import {
  PostgresProviderRunRepository,
  createDatabasePool,
} from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL;

const enabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";

if (!databaseUrl) {
  throw new Error(
    "DATABASE_URL is required",
  );
}

if (
  !enabled ||
  !new URL(databaseUrl)
    .pathname
    .slice(1)
    .endsWith("_test")
) {
  throw new Error(
    "ProviderRun integration tests require disposable test PostgreSQL.",
  );
}

const connectionString = databaseUrl;

const pool = createDatabasePool({
  connectionString,
  maxConnections: 4,
});

const workspaceId =
  "76000000-0000-4000-8000-000000000001";

const providerRunId =
  "76000000-0000-4000-8000-000000000002";

const costEntryId =
  "76000000-0000-4000-8000-000000000003";

function startInput(
  overrides:
    Partial<StartProviderRunInput> = {},
): StartProviderRunInput {
  return {
    id: providerRunId,
    workspaceId,
    providerType: "LLM",
    providerName: "scripted",
    operation:
      "script.generate-version",
    requestFingerprint:
      "a".repeat(64),
    startedAt:
      new Date(
        "2026-07-23T10:00:00.000Z",
      ),
    metadata: {
      version: 1,
      model: "scripted-v1",
      attemptNumber: 1,
      maxAttempts: 3,
      correlationId:
        "76000000-0000-4000-8000-000000000004",
      promptVersion:
        "76000000-0000-4000-8000-000000000005",
      inputHash:
        "b".repeat(64),
    },
    ...overrides,
  };
}

function finalizeInput(
  overrides:
    Partial<FinalizeProviderRunInput> = {},
): FinalizeProviderRunInput {
  return {
    id: providerRunId,
    workspaceId,
    providerType: "LLM",
    status: "SUCCEEDED",
    externalRequestId:
      "provider-request-1",
    inputUnits: 100,
    outputUnits: 200,
    latencyMs: 250,
    errorClassification: null,
    errorCode: null,
    finishedAt:
      new Date(
        "2026-07-23T10:00:00.250Z",
      ),
    cost: {
      id: costEntryId,
      costType: "LLM",
      amountMinor: 1,
      currency: "USD",
      quantity: 300,
      unit: "TOKEN",
      status: "CONFIRMED",
      pricingVersion:
        "scripted-test-v1",
    },
    ...overrides,
  };
}

async function reset(): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      provider_runs,
      cost_ledger_entries,
      workspaces
    CASCADE
  `);

  await pool.query(
    `
      INSERT INTO workspaces (
        id,
        name,
        slug,
        status,
        default_timezone
      ) VALUES (
        $1,
        'ProviderRun Test',
        'provider-run-test',
        'ACTIVE',
        'Europe/Paris'
      )
    `,
    [workspaceId],
  );
}

test.beforeEach(reset);

test.after(async () => {
  await reset();
  await pool.end();
});

test(
  "persists a safe STARTED ProviderRun before the provider call",
  async () => {
    const repository =
      new PostgresProviderRunRepository(
        pool,
      );

    const input = startInput();

    await repository.start(input);

    const stored = await pool.query<{
      provider_type: string;
      provider_name: string;
      model_name: string;
      operation: string;
      request_fingerprint: string;
      status: string;
      metadata_text: string;
      finished_at: Date | null;
    }>(
      `
        SELECT
          provider_type,
          provider_name,
          model_name,
          operation,
          request_fingerprint,
          status,
          metadata::text AS metadata_text,
          finished_at
        FROM provider_runs
        WHERE id = $1
      `,
      [providerRunId],
    );

    const storedRow = stored.rows[0];

    assert.ok(storedRow);

    const {
      metadata_text: metadataText,
      ...storedWithoutMetadata
    } = storedRow;

    assert.deepEqual(
      storedWithoutMetadata,
      {
        provider_type: "LLM",
        provider_name: "scripted",
        model_name: "scripted-v1",
        operation:
          "script.generate-version",
        request_fingerprint:
          "a".repeat(64),
        status: "STARTED",
        finished_at: null,
      },
    );

    const metadata =
      JSON.parse(metadataText) as unknown;

    assert.deepEqual(
      metadata,
      input.metadata,
    );
  },
);

test(
  "reads exact production Script ProviderRun identity and terminal evidence",
  async () => {
    const repository =
      new PostgresProviderRunRepository(pool);
    const started = startInput();
    await repository.start(started);

    assert.deepEqual(
      await repository.findById(providerRunId),
      {
        id: providerRunId,
        workspaceId,
        providerType: "LLM",
        operation: "script.generate-version",
        status: "STARTED",
        errorClassification: null,
        generationClaimStatus: null,
        correlationId: started.metadata.correlationId,
        inputHash: started.metadata.inputHash,
        promptVersionId: started.metadata.promptVersion,
      },
    );
    assert.deepEqual(
      await repository.findForGeneration({
        workspaceId,
        correlationId: started.metadata.correlationId,
        promptVersionId: started.metadata.promptVersion,
      }),
      [await repository.findById(providerRunId)],
    );
    assert.deepEqual(
      await repository.findForGeneration({
        workspaceId,
        correlationId: "76000000-0000-4000-8000-000000000099",
        promptVersionId: started.metadata.promptVersion,
      }),
      [],
    );

    await repository.finalize(finalizeInput());
    assert.equal(
      (await repository.findById(providerRunId))?.status,
      "SUCCEEDED",
    );
  },
);

test(
  "finalizes a successful run and its confirmed cost atomically",
  async () => {
    const repository =
      new PostgresProviderRunRepository(
        pool,
      );

    await repository.start(
      startInput(),
    );

    await repository.finalize(
      finalizeInput(),
    );

    const stored = await pool.query<{
      status: string;
      external_request_id: string | null;
      input_units: string;
      output_units: string;
      latency_ms: string;
      cost_estimate_minor: string;
      cost_count: string;
      amount_minor: string;
      currency: string;
      cost_status: string;
      quantity: string;
      unit: string;
      pricing_version: string;
    }>(
      `
        SELECT
          provider_run.status,
          provider_run.external_request_id,
          provider_run.input_units::text,
          provider_run.output_units::text,
          provider_run.latency_ms::text,
          provider_run.cost_estimate_minor::text,
          count(cost.id)::text AS cost_count,
          min(cost.amount_minor)::text
            AS amount_minor,
          min(cost.currency)::text
            AS currency,
          min(cost.status)::text
            AS cost_status,
          min(cost.quantity)::text
            AS quantity,
          min(cost.unit)::text
            AS unit,
          min(cost.pricing_version)::text
            AS pricing_version
        FROM provider_runs
          AS provider_run
        LEFT JOIN cost_ledger_entries
          AS cost
          ON cost.provider_run_id =
            provider_run.id
        WHERE provider_run.id = $1
        GROUP BY provider_run.id
      `,
      [providerRunId],
    );

    assert.deepEqual(
      stored.rows[0],
      {
        status: "SUCCEEDED",
        external_request_id:
          "provider-request-1",
        input_units: "100",
        output_units: "200",
        latency_ms: "250",
        cost_estimate_minor: "1",
        cost_count: "1",
        amount_minor: "1",
        currency: "USD",
        cost_status: "CONFIRMED",
        quantity: "300",
        unit: "TOKEN",
        pricing_version:
          "scripted-test-v1",
      },
    );
  },
);

test(
  "persists UNKNOWN_RESULT and an estimated bounded cost",
  async () => {
    const repository =
      new PostgresProviderRunRepository(
        pool,
      );

    await repository.start(
      startInput(),
    );

    await repository.finalize(
      finalizeInput({
        status: "UNKNOWN",
        externalRequestId: null,
        inputUnits: null,
        outputUnits: null,
        latencyMs: 30_000,
        errorClassification:
          "UNKNOWN_RESULT",
        errorCode:
          "PROVIDER_RESULT_UNKNOWN",
        finishedAt:
          new Date(
            "2026-07-23T10:00:30.000Z",
          ),
        cost: {
          id: costEntryId,
          costType: "LLM",
          amountMinor: 2,
          currency: "USD",
          quantity: 10_000,
          unit: "TOKEN",
          status: "ESTIMATED",
          pricingVersion:
            "scripted-test-v1",
        },
      }),
    );

    const stored = await pool.query<{
      run_status: string;
      input_units: string | null;
      output_units: string | null;
      cost_estimate_minor: string;
      classification: string | null;
      error_code: string | null;
      cost_status: string;
    }>(
      `
        SELECT
          provider_run.status
            AS run_status,
          provider_run.input_units::text,
          provider_run.output_units::text,
          provider_run.cost_estimate_minor::text,
          provider_run.error_classification
            AS classification,
          provider_run.error_code,
          cost.status
            AS cost_status
        FROM provider_runs
          AS provider_run
        INNER JOIN cost_ledger_entries
          AS cost
          ON cost.provider_run_id =
            provider_run.id
        WHERE provider_run.id = $1
      `,
      [providerRunId],
    );

    assert.deepEqual(
      stored.rows[0],
      {
        run_status: "UNKNOWN",
        input_units: null,
        output_units: null,
        cost_estimate_minor: "2",
        classification:
          "UNKNOWN_RESULT",
        error_code:
          "PROVIDER_RESULT_UNKNOWN",
        cost_status: "ESTIMATED",
      },
    );
  },
);

test(
  "rolls the ProviderRun back to STARTED when cost insertion fails",
  async () => {
    const repository =
      new PostgresProviderRunRepository(
        pool,
      );

    await repository.start(
      startInput(),
    );

    const valid =
      finalizeInput();

    await assert.rejects(
      repository.finalize({
        ...valid,
        cost: {
          ...valid.cost,
          currency: "EURO",
        },
      }),
    );

    const state = await pool.query<{
      status: string;
      cost_estimate_minor: string | null;
      finished_at: Date | null;
      cost_count: string;
    }>(
      `
        SELECT
          provider_run.status,
          provider_run.cost_estimate_minor::text,
          provider_run.finished_at,
          (
            SELECT count(*)::text
            FROM cost_ledger_entries
            WHERE provider_run_id =
              provider_run.id
          ) AS cost_count
        FROM provider_runs
          AS provider_run
        WHERE provider_run.id = $1
      `,
      [providerRunId],
    );

    assert.deepEqual(
      state.rows[0],
      {
        status: "STARTED",
        cost_estimate_minor: null,
        finished_at: null,
        cost_count: "0",
      },
    );
  },
);

test(
  "refuses a second finalization and preserves exactly one cost",
  async () => {
    const repository =
      new PostgresProviderRunRepository(
        pool,
      );

    await repository.start(
      startInput(),
    );

    await repository.finalize(
      finalizeInput(),
    );

    await assert.rejects(
      repository.finalize({
        ...finalizeInput(),
        cost: {
          ...finalizeInput().cost,
          id:
            "76000000-0000-4000-8000-000000000006",
        },
      }),
      /already terminal/,
    );

    const counts = await pool.query<{
      runs: string;
      costs: string;
    }>(
      `
        SELECT
          (
            SELECT count(*)::text
            FROM provider_runs
            WHERE id = $1
          ) AS runs,
          (
            SELECT count(*)::text
            FROM cost_ledger_entries
            WHERE provider_run_id = $1
          ) AS costs
      `,
      [providerRunId],
    );

    assert.deepEqual(
      counts.rows[0],
      {
        runs: "1",
        costs: "1",
      },
    );
  },
);

test(
  "allows adjustments while preserving one base cost",
  async () => {
    const repository =
      new PostgresProviderRunRepository(
        pool,
      );

    await repository.start(
      startInput(),
    );

    await repository.finalize(
      finalizeInput(),
    );

    await pool.query(
      `
        INSERT INTO cost_ledger_entries (
          id,
          workspace_id,
          production_run_id,
          provider_run_id,
          cost_type,
          amount_minor,
          currency,
          status,
          quantity,
          unit,
          pricing_version,
          occurred_at
        ) VALUES (
          $1,
          $2,
          NULL,
          $3,
          'LLM',
          -1,
          'USD',
          'ADJUSTMENT',
          0,
          'TOKEN',
          'scripted-adjustment-v1',
          '2026-07-23T10:01:00.000Z'
        )
      `,
      [
        "76000000-0000-4000-8000-000000000007",
        workspaceId,
        providerRunId,
      ],
    );

    await assert.rejects(
      pool.query(
        `
          INSERT INTO cost_ledger_entries (
            id,
            workspace_id,
            production_run_id,
            provider_run_id,
            cost_type,
            amount_minor,
            currency,
            status,
            quantity,
            unit,
            pricing_version,
            occurred_at
          ) VALUES (
            $1,
            $2,
            NULL,
            $3,
            'LLM',
            1,
            'USD',
            'ESTIMATED',
            300,
            'TOKEN',
            'duplicate-base-v1',
            '2026-07-23T10:02:00.000Z'
          )
        `,
        [
          "76000000-0000-4000-8000-000000000008",
          workspaceId,
          providerRunId,
        ],
      ),
    );

    const counts = await pool.query<{
      base_count: string;
      adjustment_count: string;
    }>(
      `
        SELECT
          count(*) FILTER (
            WHERE status IN (
              'ESTIMATED',
              'CONFIRMED'
            )
          )::text AS base_count,
          count(*) FILTER (
            WHERE status = 'ADJUSTMENT'
          )::text AS adjustment_count
        FROM cost_ledger_entries
        WHERE provider_run_id = $1
      `,
      [providerRunId],
    );

    assert.deepEqual(
      counts.rows[0],
      {
        base_count: "1",
        adjustment_count: "1",
      },
    );
  },
);

test(
  "keeps ProviderRun types extensible and publishes the provider/date index",
  async () => {
    const ttsProductionRunId =
      "76000000-0000-4000-8000-000000000010";
    const ttsGenerationId =
      "76000000-0000-4000-8000-000000000011";
    const ttsScriptVersionId =
      "76000000-0000-4000-8000-000000000012";
    const ttsCorrelationId =
      "76000000-0000-4000-8000-000000000013";

    await pool.query(
      "SET session_replication_role = replica",
    );

    try {
      await pool.query(
        `
          INSERT INTO production_runs (
            id,
            workspace_id,
            story_id,
            channel_profile_id,
            format_type,
            status,
            strategy_version_id,
            template_version_id
          ) VALUES (
            $1,
            $2,
            '76000000-0000-4000-8000-000000000014',
            '76000000-0000-4000-8000-000000000015',
            'YOUTUBE_LONG',
            'RUNNING',
            '76000000-0000-4000-8000-000000000016',
            '76000000-0000-4000-8000-000000000017'
          )
        `,
        [
          ttsProductionRunId,
          workspaceId,
        ],
      );

      await pool.query(
        `
          INSERT INTO audio_master_generations (
            id,
            workspace_id,
            production_run_id,
            workflow_run_id,
            step_run_id,
            script_version_id,
            generation_key,
            status,
            voice_config_version,
            voice_config_content_hash,
            voice_profile_key,
            ssml_builder_version,
            ssml_hash,
            input_characters,
            lease_owner,
            lease_expires_at,
            correlation_id,
            attempt_number,
            created_at,
            updated_at
          ) VALUES (
            $1,
            $2,
            $3,
            '76000000-0000-4000-8000-000000000018',
            '76000000-0000-4000-8000-000000000019',
            $4,
            'provider-run-tts-test',
            'CREATING',
            'voice-config-v1',
            $5,
            'french-mvp-v1',
            'audio-master-ssml-v2',
            $6,
            120,
            'provider-run-test',
            '2026-07-23T10:05:00.000Z',
            $7,
            1,
            '2026-07-23T10:00:00.000Z',
            '2026-07-23T10:00:00.000Z'
          )
        `,
        [
          ttsGenerationId,
          workspaceId,
          ttsProductionRunId,
          ttsScriptVersionId,
          "b".repeat(64),
          "c".repeat(64),
          ttsCorrelationId,
        ],
      );
    } finally {
      await pool.query(
        "SET session_replication_role = origin",
      );
    }

    await pool.query(
      `
        INSERT INTO provider_runs (
          id,
          workspace_id,
          provider_type,
          provider_name,
          model_name,
          operation,
          request_fingerprint,
          status,
          metadata,
          started_at,
          production_run_id,
          audio_master_generation_id
        ) VALUES (
          $1,
          $2,
          'TTS',
          'future-provider',
          NULL,
          'audio.generate',
          $3,
          'STARTED',
          $4::jsonb,
          '2026-07-23T10:00:00.000Z',
          $5,
          $6
        )
      `,
      [
        "76000000-0000-4000-8000-000000000009",
        workspaceId,
        "e".repeat(64),
        JSON.stringify({
          version: 1,
          family: "Neural2",
          sku: "FEBD-04B6-769B",
          attemptNumber: 1,
          maxAttempts: 3,
          correlationId: ttsCorrelationId,
          generationId: ttsGenerationId,
          scriptVersionId: ttsScriptVersionId,
          voiceConfigVersion:
            "voice-config-v1",
          voiceConfigHash:
            "b".repeat(64),
          ssmlHash: "c".repeat(64),
          countingPolicyId:
            "google-ssml-billing-v1",
          countingPolicyVersion: "1",
          countingPolicyHash:
            "d".repeat(64),
          pricingPolicyId:
            "google-neural2-pricing-v1",
          pricingPolicyVersion: "1",
          pricingPolicyHash:
            "e".repeat(64),
          quotaPolicyId:
            "google-neural2-monthly-quota-v1",
          quotaPolicyVersion: "1",
          quotaPolicyHash:
            "f".repeat(64),
          inputCharacters: 120,
          billableCharacters: 100,
        }),
        ttsProductionRunId,
        ttsGenerationId,
      ],
    );

    const index = await pool.query<{
      indexname: string;
    }>(
      `
        SELECT indexname
        FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename = 'provider_runs'
          AND indexname =
            'provider_runs_provider_started_idx'
      `,
    );

    assert.equal(
      index.rows[0]?.indexname,
      "provider_runs_provider_started_idx",
    );
  },
);
