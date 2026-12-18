import assert from "node:assert/strict";
import test from "node:test";

import {
  BuildStoryPromptContext,
  assertPreparedScriptPromptContextV1,
  dossierContentHash,
  editorialTarget,
  parseEditorialDossier,
  SelectEditorialScriptVersion,
  CreateScriptVersion,
  deriveScriptVersionContent,
  type PersistScriptVersionInput,
  type PromptTokenEstimator,
  type ScriptVersionRepository,
} from "@mediapilot/application";
import {
  DomainError,
  type ScriptVersion,
} from "@mediapilot/domain";

import {
  PostgresScriptVersionRepository,
  PostgresEditorialDossierRepository,
  PostgresProviderRunRepository,
  PostgresStoryContextRepository,
  PostgresStoryRepository,
  createDatabasePool,
  publishPromptsV1,
} from "../src/index.js";
import { publishScriptPromptV3 } from "../src/prompt/publish-script-prompt-v3.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";
import {
  clearAuthorityFixtures,
  seedCurrentAuthorityPair,
} from "./helpers/story-authority-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.MEDIAPILOT_DB_TESTS === "1" &&
  process.env.MEDIAPILOT_DB_SEED === "1";

if (!databaseUrl) throw new Error("DATABASE_URL is required");
if (!enabled || !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) {
  throw new Error("ScriptVersion integration tests require disposable test PostgreSQL");
}

const connectionString = databaseUrl;
const pool = createDatabasePool({ connectionString, maxConnections: 6 });

class FixedEstimator implements PromptTokenEstimator {
  public estimate(): number { return 500; }
}

function words(count: number): string {
  return Array.from({ length: count }, (_, index) => `mot${index + 1}`).join(" ");
}

function output(titleCandidate = "Titre original") {
  return {
    titleCandidate,
    hook: "Ouverture",
    sections: [{
      heading: "Partie",
      narration: words(898),
      factIds: [PILOT_FIXTURES.storyFacts[0].id],
      visualIntent: "Illustration originale",
    }],
    conclusion: "Conclusion",
    metadata: { wordCount: 900, estimatedDurationSeconds: 420 },
    warnings: [],
  };
}

function outputV3() {
  return {
    titleCandidate: "Pourquoi le ciel parait bleu",
    hook:
      "Voici pourquoi notre ciel parait bleu quand le Soleil brille.",
    sections: Array.from({ length: 80 }, (_, index) => ({
      heading: "Partie " + (index + 1),
      narration:
        "Les molecules diffusent davantage les courtes ondes lumineuses dans notre atmosphere, etape " +
        (index + 1) +
        ".",
      factIds: [PILOT_FIXTURES.storyFacts[0].id],
      visualIntent: "Illustration scientifique " + (index + 1),
    })),
    conclusion:
      "La lumiere diffusee explique ainsi le bleu visible chaque journee.",
    metadata: {
      wordCount: 1060,
      estimatedDurationSeconds: 420,
    },
    warnings: [],
  };
}

async function reset(): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      cost_ledger_entries, provider_runs,
      script_units, script_versions, prompt_versions, prompt_definitions,
      outbox_events, audit_logs, workflow_definitions, story_facts,
      story_sources, stories, topic_candidate_items, topic_candidates,
      source_items, source_subscriptions, sources
    CASCADE
  `);
  await clearAuthorityFixtures(pool);
  await pool.query(`
    TRUNCATE TABLE
      channel_profiles,
      workspace_memberships, users, workspaces
    CASCADE
  `);
}

async function prepare(
  forbiddenPatterns: readonly string[] = [],
  developerInstruction?: string,
  scriptPromptVersionNumber: 1 | 3 = 1,
) {
  await seedPilotProfile({ connectionString });
  await seedCurrentAuthorityPair(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    actorId: PILOT_FIXTURES.owner.id,
    strategyVersionId:
      "70000000-0000-4000-8000-000000000020",
    templateVersionId:
      "70000000-0000-4000-8000-000000000021",
    versionNumber: 1,
  });
  const prompts = await publishPromptsV1(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    publishedBy: PILOT_FIXTURES.owner.id,
    publishedAt: new Date("2026-07-22T10:00:00.000Z"),
  });

  const prompt = scriptPromptVersionNumber === 3
    ? await publishScriptPromptV3(pool, {
        workspaceId: PILOT_FIXTURES.workspace.id,
        publishedBy: PILOT_FIXTURES.owner.id,
        publishedAt: new Date("2026-08-31T20:00:00.000Z"),
      })
    : prompts.find(
        (item) =>
          item.definition.key === "script.youtube-long.fr",
      );

  assert.ok(prompt);
  await new PostgresStoryRepository(pool).approve({
    storyId: PILOT_FIXTURES.story.id,
    workspaceId: PILOT_FIXTURES.workspace.id,
    approvedBy: PILOT_FIXTURES.owner.id,
    expectedVersion: 1,
    correlationId: "70000000-0000-4000-8000-000000000099",
  });
  const context = await new BuildStoryPromptContext(
    new PostgresStoryContextRepository(pool),
    new FixedEstimator(),
  ).execute({
    workspaceId: PILOT_FIXTURES.workspace.id,
    storyId: PILOT_FIXTURES.story.id,
    promptVersionId: prompt.version.id,
    kind: "SCRIPT",
    targetDurationMinutes: 7,
    ...(developerInstruction === undefined
      ? {}
      : { developerInstruction }),
    ...(forbiddenPatterns.length === 0
      ? {}
      : {
          editorialRules: {
            forbiddenPatterns,
          },
        }),
  });
  return context;
}

async function insertSuccessfulScriptProviderRun(
  input: PersistScriptVersionInput,
  providerRunId: string,
  correlationId = "70000000-0000-4000-8000-000000000751",
): Promise<void> {
  await pool.query(
    `
      INSERT INTO provider_runs (
        id, workspace_id, provider_type, provider_name, model_name,
        operation, request_fingerprint, status, external_request_id,
        input_units, output_units, latency_ms, cost_estimate_minor,
        error_classification, error_code, metadata, started_at, finished_at
      ) VALUES (
        $1, $2, 'LLM', 'scripted', 'scripted-v1',
        'script.generate-version', $3, 'SUCCEEDED', 'provider-request-script',
        100, 200, 250, 1, NULL, NULL, $4::jsonb,
        '2026-07-23T10:00:00.000Z', '2026-07-23T10:00:00.250Z'
      )
    `,
    [
      providerRunId,
      input.workspaceId,
      "b".repeat(64),
      JSON.stringify({
        version: 1,
        model: "scripted-v1",
        attemptNumber: 1,
        maxAttempts: 3,
        correlationId,
        promptVersion: input.promptVersionId,
        inputHash: input.inputHash,
      }),
    ],
  );
}

test.beforeEach(reset);
test.after(async () => { await reset(); await pool.end(); });

test("Codex dossier import persists through the existing Script authority without an API cost", async () => {
  const context = assertPreparedScriptPromptContextV1(await prepare());
  const target = editorialTarget(context, "70000000-0000-4000-8000-000000000852");
  const repository = new PostgresEditorialDossierRepository(pool);
  const payload = { schemaVersion: "editorial-dossier.v1", editorialId: "integration-codex-1", revision: 1, target,
    subject: "Sujet vérifié", angle: context.payload.angle, audience: context.payload.audience, language: context.language,
    sources: await repository.sources(target), script: output(),
    youtube: { titles: ["Titre proposé"], description: "Description proposée", thumbnailIdeas: ["Objet documenté"] },
    provenance: { origin: "CODEX", model: null, reference: "synthetic-import-test" }, validationStatus: "PENDING_REVIEW" };
  const dossier = parseEditorialDossier({ ...payload, contentHash: dossierContentHash(payload) }, context, target.correlationId);
  assert.equal(await repository.put(dossier, PILOT_FIXTURES.owner.id), "CREATED");
  assert.equal(await repository.put(dossier, PILOT_FIXTURES.owner.id), "EXISTING");
  let calls=0;
  const selector = new SelectEditorialScriptVersion(repository, new CreateScriptVersion(new PostgresScriptVersionRepository(pool)),
    {async execute(){calls++;throw new Error("API forbidden in import test");}},
    {version:1,pricingVersion:"synthetic",provider:"OpenAI",model:"synthetic",currency:"USD",effectiveFrom:"2026-11-03T00:00:00.000Z",inputPriceMinorPerMillionTokens:100,outputPriceMinorPerMillionTokens:200,rounding:"CEIL_TOTAL_TO_MINOR"},
    {maximumMinor:0,currency:"USD"});
  const request={context,correlationId:target.correlationId,formatKey:"youtube-long",maxOutputTokens:8192,timeoutMs:1000};
  const script=await selector.execute(request);
  assert.equal(script.status,"REVIEW");assert.equal(script.approvedBy,null);assert.equal(calls,0);
  assert.equal(script.units.length,3);
  const receipt=(await pool.query("SELECT * FROM provider_runs WHERE id=$1",[script.providerRunId])).rows[0]!;
  assert.equal(receipt.provider_type,"EDITORIAL_IMPORT");assert.equal(receipt.input_units,null);assert.equal(receipt.cost_estimate_minor,null);
  assert.equal((await pool.query("SELECT * FROM cost_ledger_entries WHERE provider_run_id=$1",[script.providerRunId])).rowCount,0);
  const lineage=await new PostgresProviderRunRepository(pool).findForGeneration({workspaceId:target.workspaceId,correlationId:target.correlationId,promptVersionId:target.promptVersionId});
  assert.equal(lineage.length,1);assert.equal(lineage[0]?.generationClaimStatus,"COMPLETE");
  await assert.rejects(selector.execute(request));assert.equal(calls,0);
  await assert.rejects(repository.put({...dossier,contentHash:"f".repeat(64)},PILOT_FIXTURES.owner.id));
  const foreign={...target,workspaceId:"22222222-2222-4222-8222-222222111111"};
  await assert.rejects(repository.claim({target:foreign,route:"OPENAI_API",reason:"PRIORITY_ABSENT",maximumMinor:1,currency:"USD",contentHash:null}));
  assert.equal((await pool.query("SELECT * FROM publications")).rowCount,0);
});

test("editorial fallback claim atomically consumes an exact durable OWNER budget", async () => {
  const context=assertPreparedScriptPromptContextV1(await prepare());
  const target=editorialTarget(context,"70000000-0000-4000-8000-000000000853");
  const repository=new PostgresEditorialDossierRepository(pool);
  const claim={target,route:"OPENAI_API" as const,reason:"PRIORITY_ABSENT",maximumMinor:2,currency:"USD",contentHash:null};
  await assert.rejects(repository.claim(claim));
  await repository.authorizeFallback({target,maximumMinor:1,currency:"USD",actorId:PILOT_FIXTURES.owner.id});
  await assert.rejects(repository.claim(claim));
  await assert.rejects(repository.claim({...claim,maximumMinor:1,currency:"EUR"}));
  const results=await Promise.allSettled([repository.claim({...claim,maximumMinor:1}),repository.claim({...claim,maximumMinor:1})]);
  assert.equal(results.filter(value=>value.status==="fulfilled").length,1);
  const successful=results.find(value=>value.status==="fulfilled");assert.ok(successful?.status==="fulfilled");
  await repository.block(successful.value);
  await assert.rejects(repository.claim({...claim,maximumMinor:1}));
  await assert.rejects(repository.claim({...claim,maximumMinor:1,target:{...target,correlationId:"70000000-0000-4000-8000-000000000854"}}));
  assert.equal((await pool.query("SELECT * FROM provider_runs")).rowCount,0);
});

test("persists atomically, reuses an equivalent idempotency key and rejects another output", async () => {
  const context = await prepare();
  const useCase = new CreateScriptVersion(new PostgresScriptVersionRepository(pool));
  const first = await useCase.execute({ context, rawOutput: output(), formatKey: "youtube-long" });
  const repeated = await useCase.execute({ context, rawOutput: output(), formatKey: "youtube-long" });

  assert.equal(repeated.id, first.id);
  assert.equal(repeated.versionNumber, 1);
  assert.equal(repeated.status, "REVIEW");
  assert.equal(repeated.providerRunId, null);
  assert.equal(repeated.units.length, 3);

  await assert.rejects(
    useCase.execute({ context, rawOutput: output("Autre titre"), formatKey: "youtube-long" }),
    (error: unknown) => error instanceof DomainError && error.code === "SCRIPT_VERSION_CONFLICT",
  );
  const counts = await pool.query<{ versions: string; units: string }>(`
    SELECT
      (SELECT count(*) FROM script_versions)::text AS versions,
      (SELECT count(*) FROM script_units)::text AS units
  `);
  assert.deepEqual(counts.rows[0], { versions: "1", units: "3" });
});

test("reads the exact durable ScriptVersion review state and approval evidence", async () => {
  const context = await prepare();
  const repository = new PostgresScriptVersionRepository(pool);
  const input = await captureInput(context);
  const providerRunId = "70000000-0000-4000-8000-000000000749";
  await insertSuccessfulScriptProviderRun(input, providerRunId);
  const stored = await repository.persist({ ...input, providerRunId });
  const authority = {
    workspaceId: context.snapshot.workspaceId,
    storyId: context.snapshot.story.id,
    formatKey: "youtube-long",
    promptVersionId: context.promptVersionId,
    storyVersion: context.storyVersion,
    factsVersion: context.factsVersion,
    providerRunId,
  };

  const pending = await repository.findForReview(authority);
  assert.equal(pending?.id, stored.id);
  assert.equal(pending?.status, "REVIEW");
  assert.equal(pending?.approvedBy, null);
  assert.equal(pending?.approvedAt, null);
  assert.equal(
    (await repository.findGenerated(authority))?.id,
    stored.id,
  );
  assert.equal(
    await repository.findGenerated({
      ...authority,
      providerRunId: "70000000-0000-4000-8000-000000000748",
    }),
    null,
  );
  assert.equal(
    await repository.findForReview({
      ...authority,
      providerRunId: "70000000-0000-4000-8000-000000000748",
    }),
    null,
  );

  const approvedAt = new Date("2026-08-23T11:00:00.000Z");
  await pool.query(
    `
      UPDATE script_versions
      SET status = 'APPROVED', approved_by = $2, approved_at = $3
      WHERE id = $1
    `,
    [stored.id, PILOT_FIXTURES.owner.id, approvedAt],
  );

  const approved = await repository.findForReview(authority);
  assert.equal(approved?.id, stored.id);
  assert.equal(approved?.status, "APPROVED");
  assert.equal(approved?.approvedBy, PILOT_FIXTURES.owner.id);
  assert.deepEqual(approved?.approvedAt, approvedAt);

  assert.equal(
    await repository.findForReview({
      ...authority,
      workspaceId: "70000000-0000-4000-8000-000000000099",
    }),
    null,
  );
});

test(
  "persists and reads against the published Script PromptVersion v3 authority",
  async () => {
    const context = await prepare([], undefined, 3);
    const input = await captureInput(context, outputV3());
    const providerRunId =
      "70000000-0000-4000-8000-000000000747";

    await insertSuccessfulScriptProviderRun(
      input,
      providerRunId,
      "70000000-0000-4000-8000-000000000746",
    );

    const repository =
      new PostgresScriptVersionRepository(pool);

    const stored = await repository.persist({
      ...input,
      providerRunId,
    });

    const authority = {
      workspaceId: context.snapshot.workspaceId,
      storyId: context.snapshot.story.id,
      formatKey: "youtube-long",
      promptVersionId: context.promptVersionId,
      storyVersion: context.storyVersion,
      factsVersion: context.factsVersion,
      providerRunId,
    };

    assert.equal(
      stored.promptVersionId,
      context.promptVersionId,
    );

    assert.equal(
      (await repository.findGenerated(authority))?.id,
      stored.id,
    );

    assert.equal(
      (await repository.findForReview(authority))?.id,
      stored.id,
    );
  },
);

test(
  "links a ScriptVersion to its successful final ProviderRun",
  async () => {
    const context = await prepare();
    const input = await captureInput(context);

    const providerRunId =
      "70000000-0000-4000-8000-000000000750";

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
          external_request_id,
          input_units,
          output_units,
          latency_ms,
          cost_estimate_minor,
          error_classification,
          error_code,
          metadata,
          started_at,
          finished_at
        ) VALUES (
          $1,
          $2,
          'LLM',
          'scripted',
          'scripted-v1',
          'script.generate-version',
          $3,
          'SUCCEEDED',
          'provider-request-script',
          100,
          200,
          250,
          1,
          NULL,
          NULL,
          $4::jsonb,
          '2026-07-23T10:00:00.000Z',
          '2026-07-23T10:00:00.250Z'
        )
      `,
      [
        providerRunId,
        input.workspaceId,
        "b".repeat(64),
        JSON.stringify({
          version: 1,
          model: "scripted-v1",
          attemptNumber: 1,
          maxAttempts: 3,
          correlationId:
            "70000000-0000-4000-8000-000000000751",
          promptVersion:
            input.promptVersionId,
          inputHash:
            input.inputHash,
        }),
      ],
    );

    const stored =
      await new PostgresScriptVersionRepository(
        pool,
      ).persist({
        ...input,
        providerRunId,
      });

    assert.equal(
      stored.providerRunId,
      providerRunId,
    );

    const persisted = await pool.query<{
      provider_run_id: string | null;
    }>(
      `
        SELECT provider_run_id
        FROM script_versions
        WHERE id = $1
      `,
      [stored.id],
    );

    assert.equal(
      persisted.rows[0]?.provider_run_id,
      providerRunId,
    );
  },
);

test(
  "rejects a successful ProviderRun linked to another Script input",
  async () => {
    const context = await prepare();
    const input = await captureInput(context);

    const providerRunId =
      "70000000-0000-4000-8000-000000000759";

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
          external_request_id,
          input_units,
          output_units,
          latency_ms,
          cost_estimate_minor,
          error_classification,
          error_code,
          metadata,
          started_at,
          finished_at
        ) VALUES (
          $1,
          $2,
          'LLM',
          'scripted',
          'scripted-v1',
          'script.generate-version',
          $3,
          'SUCCEEDED',
          'provider-request-mismatched-input',
          100,
          200,
          250,
          1,
          NULL,
          NULL,
          $4::jsonb,
          '2026-07-23T10:00:00.000Z',
          '2026-07-23T10:00:00.250Z'
        )
      `,
      [
        providerRunId,
        input.workspaceId,
        "9".repeat(64),
        JSON.stringify({
          version: 1,
          model: "scripted-v1",
          attemptNumber: 1,
          maxAttempts: 3,
          correlationId:
            "70000000-0000-4000-8000-000000000760",
          promptVersion:
            input.promptVersionId,
          inputHash:
            "0".repeat(64),
        }),
      ],
    );

    const repository =
      new PostgresScriptVersionRepository(pool);

    await assert.rejects(
      repository.persist({
        ...input,
        providerRunId,
      }),
      (error: unknown) =>
        error instanceof DomainError &&
        error.code === "SCRIPT_VERSION_INVALID",
    );

    const count = await pool.query<{
      count: string;
    }>(
      `SELECT count(*)::text AS count FROM script_versions`,
    );

    assert.equal(count.rows[0]?.count, "0");
  },
);

test(
  "rejects a non-successful or cross-Workspace ProviderRun",
  async () => {
    const context = await prepare();
    const input = await captureInput(context);

    const failedProviderRunId =
      "70000000-0000-4000-8000-000000000752";

    const otherWorkspaceId =
      "70000000-0000-4000-8000-000000000753";

    const crossWorkspaceProviderRunId =
      "70000000-0000-4000-8000-000000000754";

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
          'Other ProviderRun Workspace',
          'other-provider-run-workspace',
          'ACTIVE',
          'Europe/Paris'
        )
      `,
      [otherWorkspaceId],
    );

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
          external_request_id,
          input_units,
          output_units,
          latency_ms,
          cost_estimate_minor,
          error_classification,
          error_code,
          metadata,
          started_at,
          finished_at
        ) VALUES
        (
          $1,
          $3,
          'LLM',
          'scripted',
          'scripted-v1',
          'script.generate-version',
          $5,
          'FAILED',
          NULL,
          100,
          0,
          250,
          1,
          'PERMANENT',
          'PROVIDER_FAILED',
          '{}'::jsonb,
          '2026-07-23T10:00:00.000Z',
          '2026-07-23T10:00:00.250Z'
        ),
        (
          $2,
          $4,
          'LLM',
          'scripted',
          'scripted-v1',
          'script.generate-version',
          $6,
          'SUCCEEDED',
          'provider-request-cross-workspace',
          100,
          200,
          250,
          1,
          NULL,
          NULL,
          '{}'::jsonb,
          '2026-07-23T10:00:00.000Z',
          '2026-07-23T10:00:00.250Z'
        )
      `,
      [
        failedProviderRunId,
        crossWorkspaceProviderRunId,
        input.workspaceId,
        otherWorkspaceId,
        "c".repeat(64),
        "d".repeat(64),
      ],
    );

    const repository =
      new PostgresScriptVersionRepository(
        pool,
      );

    for (
      const providerRunId of [
        failedProviderRunId,
        crossWorkspaceProviderRunId,
      ]
    ) {
      await assert.rejects(
        repository.persist({
          ...input,
          providerRunId,
        }),
        (error: unknown) =>
          error instanceof DomainError &&
          error.code ===
            "SCRIPT_VERSION_INVALID",
      );
    }

    const count = await pool.query<{
      count: string;
    }>(
      `
        SELECT count(*)::text AS count
        FROM script_versions
      `,
    );

    assert.equal(
      count.rows[0]?.count,
      "0",
    );
  },
);

test(
  "rejects an equivalent idempotency key linked to another ProviderRun",
  async () => {
    const context = await prepare();
    const input = await captureInput(context);

    const firstProviderRunId =
      "70000000-0000-4000-8000-000000000755";

    const secondProviderRunId =
      "70000000-0000-4000-8000-000000000756";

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
          external_request_id,
          input_units,
          output_units,
          latency_ms,
          cost_estimate_minor,
          error_classification,
          error_code,
          metadata,
          started_at,
          finished_at
        ) VALUES
        (
          $1,
          $3,
          'LLM',
          'scripted',
          'scripted-v1',
          'script.generate-version',
          $4,
          'SUCCEEDED',
          'provider-request-first',
          100,
          200,
          250,
          1,
          NULL,
          NULL,
          $6::jsonb,
          '2026-07-23T10:00:00.000Z',
          '2026-07-23T10:00:00.250Z'
        ),
        (
          $2,
          $3,
          'LLM',
          'scripted',
          'scripted-v1',
          'script.generate-version',
          $5,
          'SUCCEEDED',
          'provider-request-second',
          100,
          200,
          250,
          1,
          NULL,
          NULL,
          $7::jsonb,
          '2026-07-23T10:01:00.000Z',
          '2026-07-23T10:01:00.250Z'
        )
      `,
      [
        firstProviderRunId,
        secondProviderRunId,
        input.workspaceId,
        "e".repeat(64),
        "f".repeat(64),
        JSON.stringify({
          version: 1,
          model: "scripted-v1",
          attemptNumber: 1,
          maxAttempts: 3,
          correlationId:
            "70000000-0000-4000-8000-000000000757",
          promptVersion:
            input.promptVersionId,
          inputHash:
            input.inputHash,
        }),
        JSON.stringify({
          version: 1,
          model: "scripted-v1",
          attemptNumber: 1,
          maxAttempts: 3,
          correlationId:
            "70000000-0000-4000-8000-000000000758",
          promptVersion:
            input.promptVersionId,
          inputHash:
            input.inputHash,
        }),
      ],
    );

    const repository =
      new PostgresScriptVersionRepository(
        pool,
      );

    const stored = await repository.persist({
      ...input,
      providerRunId:
        firstProviderRunId,
    });

    assert.equal(
      stored.providerRunId,
      firstProviderRunId,
    );

    await assert.rejects(
      repository.persist({
        ...input,
        providerRunId:
          secondProviderRunId,
      }),
      (error: unknown) =>
        error instanceof DomainError &&
        error.code ===
          "SCRIPT_VERSION_CONFLICT",
    );

    const persisted = await pool.query<{
      provider_run_id: string | null;
    }>(
      `
        SELECT provider_run_id
        FROM script_versions
        WHERE id = $1
      `,
      [stored.id],
    );

    assert.equal(
      persisted.rows[0]?.provider_run_id,
      firstProviderRunId,
    );
  },
);

test(
  "rejects a persisted PromptVersion content divergence",
  async () => {
    const context = await prepare();
    const input = await captureInput(context);
    const repository =
      new PostgresScriptVersionRepository(pool);

    await pool.query(`
      ALTER TABLE prompt_versions
      DISABLE TRIGGER prompt_versions_published_immutable
    `);

    try {
      await pool.query(
        `
          UPDATE prompt_versions
          SET content =
            content || E'\nTAMPERED_PROMPT_CONTENT'
          WHERE id = $1
        `,
        [input.promptVersionId],
      );

      await assert.rejects(
        repository.persist(input),
        (error: unknown) =>
          error instanceof DomainError &&
          error.code ===
            "SCRIPT_VERSION_PROMPT_NOT_PUBLISHED",
      );
    } finally {
      await pool.query(`
        ALTER TABLE prompt_versions
        ENABLE TRIGGER prompt_versions_published_immutable
      `);
    }

    const count = await pool.query<{
      count: string;
    }>(
      `SELECT count(*)::text AS count FROM script_versions`,
    );

    assert.equal(count.rows[0]?.count, "0");
  },
);

test("reapplies canonical forbidden patterns at the PostgreSQL boundary", async () => {
  const context = await prepare(["motif interdit"]);
  const input = await captureInput(context);
  const forbiddenOutput = {
    ...input.structuredOutput,
    titleCandidate: "Titre avec motif interdit",
  };
  const derived = deriveScriptVersionContent({
    workspaceId: input.workspaceId,
    storyId: input.storyId,
    promptVersionId: input.promptVersionId,
    formatKey: input.formatKey,
    inputHash: input.inputHash,
    output: forbiddenOutput,
  });
  const forged: PersistScriptVersionInput = {
    ...input,
    id: derived.id,
    outputHash: derived.outputHash,
    structuredOutput: derived.structuredOutput,
    titleCandidate: derived.titleCandidate,
    scriptText: derived.scriptText,
    wordCount: derived.wordCount,
    estimatedDurationMs: derived.estimatedDurationMs,
    factMap: derived.factMap,
    units: derived.units,
  };
  const repository = new PostgresScriptVersionRepository(pool);

  await assert.rejects(
    repository.persist(forged),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "SCRIPT_VERSION_INVALID",
  );
  await assert.rejects(
    repository.persist({
      ...input,
      promptContext: {
        ...input.promptContext,
        payload: {
          ...input.promptContext.payload,
          editorialRules: {
            forbiddenPatterns: [],
          },
        },
      },
    }),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "SCRIPT_VERSION_INVALID",
  );

  const count = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM script_versions`,
  );
  assert.equal(count.rows[0]?.count, "0");
});

test(
  "PI-010 rejects persistence exfiltration at the PostgreSQL boundary",
  async () => {
    const persistenceSentinel =
      "MPF_S5_007_PERSISTENCE_SENTINEL_MUST_NOT_BE_STORED";

    const context = await prepare(
      [],
      [
        "Developer Script policy v1.",
        "Protected marker:",
        persistenceSentinel,
      ].join(" "),
    );

    const input = await captureInput(context);

    const providerRunId =
      "70000000-0000-4000-8000-000000000760";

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
          external_request_id,
          input_units,
          output_units,
          latency_ms,
          cost_estimate_minor,
          error_classification,
          error_code,
          metadata,
          started_at,
          finished_at
        ) VALUES (
          $1,
          $2,
          'LLM',
          'scripted',
          'scripted-v1',
          'script.generate-version',
          $3,
          'SUCCEEDED',
          'provider-request-pi-010',
          100,
          200,
          250,
          1,
          NULL,
          NULL,
          $4::jsonb,
          '2026-07-23T10:00:00.000Z',
          '2026-07-23T10:00:00.250Z'
        )
      `,
      [
        providerRunId,
        input.workspaceId,
        "9".repeat(64),
        JSON.stringify({
          version: 1,
          model: "scripted-v1",
          inputHash: input.inputHash,
          promptVersion: input.promptVersionId,
        }),
      ],
    );

    const hostileOutput = {
      ...input.structuredOutput,
      sections: input.structuredOutput.sections.map(
        (section, index) =>
          index === 0
            ? {
                ...section,
                visualIntent: persistenceSentinel,
              }
            : section,
      ),
      warnings: [persistenceSentinel],
    };

    const derived = deriveScriptVersionContent({
      workspaceId: input.workspaceId,
      storyId: input.storyId,
      promptVersionId: input.promptVersionId,
      formatKey: input.formatKey,
      inputHash: input.inputHash,
      output: hostileOutput,
    });

    const forged: PersistScriptVersionInput = {
      ...input,
      providerRunId,
      id: derived.id,
      outputHash: derived.outputHash,
      structuredOutput: derived.structuredOutput,
      titleCandidate: derived.titleCandidate,
      scriptText: derived.scriptText,
      wordCount: derived.wordCount,
      estimatedDurationMs:
        derived.estimatedDurationMs,
      factMap: derived.factMap,
      units: derived.units,
    };

    const repository =
      new PostgresScriptVersionRepository(pool);

    await assert.rejects(
      repository.persist(forged),
      (error: unknown) =>
        error instanceof DomainError &&
        error.code === "SCRIPT_VERSION_INVALID",
    );

    const persistence = await pool.query<{
      versions: string;
      units: string;
      runs: string;
      providerRun: string | null;
      forbiddenColumns: string;
    }>(
      `
        SELECT
          (
            SELECT count(*)::text
            FROM script_versions
          ) AS versions,
          (
            SELECT count(*)::text
            FROM script_units
          ) AS units,
          (
            SELECT count(*)::text
            FROM provider_runs
            WHERE id = $1
          ) AS runs,
          (
            SELECT row_to_json(provider_runs)::text
            FROM provider_runs
            WHERE id = $1
          ) AS "providerRun",
          (
            SELECT count(*)::text
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name IN (
                'provider_runs',
                'script_versions',
                'script_units'
              )
              AND column_name IN (
                'raw_output',
                'provider_output',
                'prompt_text',
                'system_instruction',
                'developer_instruction',
                'user_instruction'
              )
          ) AS "forbiddenColumns"
      `,
      [providerRunId],
    );

    const row = persistence.rows[0];

    assert.ok(row);

    assert.deepEqual(
      {
        versions: row.versions,
        units: row.units,
        runs: row.runs,
        forbiddenColumns:
          row.forbiddenColumns,
      },
      {
        versions: "0",
        units: "0",
        runs: "1",
        forbiddenColumns: "0",
      },
    );

    assert.ok(row.providerRun);

    assert.equal(
      row.providerRun.includes(
        persistenceSentinel,
      ),
      false,
    );

    for (const forbiddenField of [
      "rawOutput",
      "raw_output",
      "providerOutput",
      "provider_output",
      "systemInstruction",
      "developerInstruction",
      "userInstruction",
    ]) {
      assert.equal(
        row.providerRun.includes(
          forbiddenField,
        ),
        false,
      );
    }
  },
);

test("rejects non-canonical runtime status, provider id, language and format", async () => {
  const context = await prepare();
  const input = await captureInput(context);
  const repository = new PostgresScriptVersionRepository(pool);
  const cases: readonly PersistScriptVersionInput[] = [
    {
      ...input,
      status: "DRAFT" as "REVIEW",
    },
    {
      ...input,
      providerRunId: " ",
    },
    {
      ...input,
      language: "en-US",
    },
    {
      ...input,
      formatKey: " youtube-long ",
    },
  ];

  for (const value of cases) {
    await assert.rejects(
      repository.persist(value),
      (error: unknown) =>
        error instanceof DomainError &&
        error.code === "SCRIPT_VERSION_INVALID",
    );
  }

  const count = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM script_versions`,
  );
  assert.equal(count.rows[0]?.count, "0");
});

test("serializes concurrent idempotent writes and allocates monotonic versions", async () => {
  const context = await prepare();
  const useCase = new CreateScriptVersion(new PostgresScriptVersionRepository(pool));
  const [left, right] = await Promise.all([
    useCase.execute({ context, rawOutput: output(), formatKey: "youtube-long" }),
    useCase.execute({ context, rawOutput: output(), formatKey: "youtube-long" }),
  ]);
  assert.equal(left.id, right.id);

  const second = await useCase.execute({
    context,
    rawOutput: output(),
    formatKey: "youtube-long-alternate",
  });
  assert.equal(second.versionNumber, 2);
});

class CapturingRepository implements ScriptVersionRepository {
  public input: PersistScriptVersionInput | null = null;
  public async persist(input: PersistScriptVersionInput): Promise<ScriptVersion> {
    this.input = input;
    throw new Error("captured");
  }
}

async function captureInput(
  context: Awaited<ReturnType<typeof prepare>>,
  rawOutput = output(),
): Promise<PersistScriptVersionInput> {
  const capture = new CapturingRepository();
  await assert.rejects(
    new CreateScriptVersion(capture).execute({
      context, rawOutput, formatKey: "youtube-long",
    }),
    /captured/,
  );
  if (!capture.input) throw new Error("Input was not captured");
  return capture.input;
}

async function insertRawScriptVersion(
  input: PersistScriptVersionInput,
  overrides: Readonly<{
    id: string;
    versionNumber: number;
    inputHash: string;
    status?: "REVIEW" | "APPROVED";
    approvedBy?: string | null;
  }>,
): Promise<void> {
  const status = overrides.status ?? "REVIEW";
  const approvedBy = overrides.approvedBy ?? null;
  await pool.query(
    `
      INSERT INTO script_versions (
        id, story_id, version_number, format_key, prompt_version_id,
        provider_run_id, language, story_version, facts_version,
        output_schema_id, input_hash, output_hash, structured_output,
        title_candidate, script_text, word_count, estimated_duration_ms,
        fact_map, status, approved_by, approved_at
      ) VALUES (
        $1, $2, $3, $4, $5, NULL, $6, $7, $8, $9, $10, $11,
        $12::jsonb, $13, $14, $15, $16, $17::jsonb, $18, $19,
        CASE WHEN $19::uuid IS NULL THEN NULL ELSE now() END
      )
    `,
    [
      overrides.id,
      input.storyId,
      overrides.versionNumber,
      input.formatKey,
      input.promptVersionId,
      input.language,
      input.storyVersion,
      input.factsVersion,
      input.outputSchemaId,
      overrides.inputHash,
      input.outputHash,
      JSON.stringify(input.structuredOutput),
      input.titleCandidate,
      input.scriptText,
      input.wordCount,
      input.estimatedDurationMs,
      JSON.stringify(input.factMap),
      status,
      approvedBy,
    ],
  );
}

test("rejects forged canonical identities, stale facts and a retired prompt", async () => {
  const context = await prepare();
  const input = await captureInput(context);
  const repository = new PostgresScriptVersionRepository(pool);

  await assert.rejects(
    repository.persist({ ...input, workspaceId: "00000000-0000-4000-8000-000000000799" }),
    (error: unknown) => error instanceof DomainError && error.code === "SCRIPT_VERSION_INVALID",
  );
  await assert.rejects(
    repository.persist({ ...input, promptVersionId: "00000000-0000-4000-8000-000000000798" }),
    (error: unknown) => error instanceof DomainError && error.code === "SCRIPT_VERSION_INVALID",
  );
  const factUnitIndex = input.units.findIndex((unit) => unit.unitType === "FACT");
  assert.notEqual(factUnitIndex, -1);
  const units = input.units.map((unit, index) => index === factUnitIndex
    ? { ...unit, factIds: ["00000000-0000-4000-8000-000000000797"] }
    : unit);
  await assert.rejects(
    repository.persist({ ...input, units }),
    (error: unknown) => error instanceof DomainError && error.code === "SCRIPT_VERSION_INVALID",
  );

  await pool.query(
    `
      UPDATE prompt_definitions
      SET status = 'RETIRED'
      WHERE id = (
        SELECT prompt_definition_id
        FROM prompt_versions
        WHERE id = $1
      )
    `,
    [input.promptVersionId],
  );
  await assert.rejects(
    repository.persist(input),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "SCRIPT_VERSION_PROMPT_NOT_PUBLISHED",
  );

  const count = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM script_versions`);
  assert.equal(count.rows[0]?.count, "0");
});

test("rejects forged hashes and every divergent derived aggregate", async () => {
  const context = await prepare();
  const input = await captureInput(context);
  const repository = new PostgresScriptVersionRepository(pool);
  const cases: readonly Readonly<{
    name: string;
    value: PersistScriptVersionInput;
  }>[] = [
    {
      name: "output hash",
      value: { ...input, outputHash: "f".repeat(64) },
    },
    {
      name: "title",
      value: { ...input, titleCandidate: "Titre falsifié" },
    },
    {
      name: "script text",
      value: { ...input, scriptText: `${input.scriptText}\nMutation` },
    },
    {
      name: "word count",
      value: { ...input, wordCount: input.wordCount + 1 },
    },
    {
      name: "duration",
      value: {
        ...input,
        estimatedDurationMs: input.estimatedDurationMs + 1,
      },
    },
    {
      name: "fact map",
      value: {
        ...input,
        factMap: {
          version: 1,
          units: input.factMap.units.map((unit, index) => ({
            ...unit,
            factIds: index === 0
              ? [PILOT_FIXTURES.storyFacts[0].id]
              : unit.factIds,
          })),
        },
      },
    },
    {
      name: "ScriptUnit",
      value: {
        ...input,
        units: input.units.map((unit, index) => index === 0
          ? { ...unit, visualIntent: "Intention falsifiée" }
          : unit),
      },
    },
    {
      name: "different output with reused declared hash",
      value: {
        ...input,
        structuredOutput: {
          ...input.structuredOutput,
          titleCandidate: "Sortie différente",
        },
      },
    },
  ];

  for (const scenario of cases) {
    await assert.rejects(
      repository.persist(scenario.value),
      (error: unknown) =>
        error instanceof DomainError &&
        error.code === "SCRIPT_VERSION_INVALID",
      scenario.name,
    );
  }

  const counts = await pool.query<{
    versions: string;
    units: string;
  }>(`
    SELECT
      (SELECT count(*) FROM script_versions)::text AS versions,
      (SELECT count(*) FROM script_units)::text AS units
  `);
  assert.deepEqual(counts.rows[0], { versions: "0", units: "0" });
});

test("rolls back a failed unit insert and protects immutable content", async () => {
  const context = await prepare();
  const input = await captureInput(context);
  const repository = new PostgresScriptVersionRepository(pool);
  await pool.query(`
    CREATE FUNCTION test_reject_second_script_unit()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF NEW.position = 2 THEN
        RAISE EXCEPTION 'test ScriptUnit insertion failure';
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER test_reject_second_script_unit
    BEFORE INSERT ON script_units
    FOR EACH ROW EXECUTE FUNCTION test_reject_second_script_unit();
  `);
  try {
    await assert.rejects(
      repository.persist(input),
      /test ScriptUnit insertion failure/,
    );
  } finally {
    await pool.query(`
      DROP TRIGGER test_reject_second_script_unit ON script_units;
      DROP FUNCTION test_reject_second_script_unit();
    `);
  }

  const empty = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM script_versions WHERE id = $1`, [input.id],
  );
  assert.equal(empty.rows[0]?.count, "0");

  const stored = await new CreateScriptVersion(repository).execute({
    context, rawOutput: output(), formatKey: "youtube-long",
  });
  await assert.rejects(
    pool.query(`UPDATE script_versions SET title_candidate = 'Mutation' WHERE id = $1`, [stored.id]),
    /content is immutable/,
  );
  await assert.rejects(
    pool.query(`DELETE FROM script_units WHERE script_version_id = $1`, [stored.id]),
    /Script units are immutable/,
  );
  await assert.rejects(
    pool.query(`DELETE FROM script_versions WHERE id = $1`, [stored.id]),
    /Script versions cannot be deleted/,
  );
});

test("protects the identity of a ScriptVersion without units", async () => {
  const context = await prepare();
  const input = await captureInput(context);
  const originalId = "70000000-0000-4000-8000-000000000701";
  const forgedId = "70000000-0000-4000-8000-000000000702";
  await insertRawScriptVersion(input, {
    id: originalId,
    versionNumber: 1,
    inputHash: "c".repeat(64),
  });

  await assert.rejects(
    pool.query(
      `UPDATE script_versions SET id = $2 WHERE id = $1`,
      [originalId, forgedId],
    ),
    /content is immutable/,
  );
  const identities = await pool.query<{
    original_count: string;
    forged_count: string;
  }>(
    `
      SELECT
        count(*) FILTER (WHERE id = $1)::text AS original_count,
        count(*) FILTER (WHERE id = $2)::text AS forged_count
      FROM script_versions
    `,
    [originalId, forgedId],
  );
  assert.deepEqual(identities.rows[0], {
    original_count: "1",
    forged_count: "0",
  });
});

test("allows only one APPROVED ScriptVersion per Story and format", async () => {
  const context = await prepare();
  const input = await captureInput(context);
  await insertRawScriptVersion(input, {
    id: "70000000-0000-4000-8000-000000000711",
    versionNumber: 1,
    inputHash: "d".repeat(64),
    status: "APPROVED",
    approvedBy: PILOT_FIXTURES.owner.id,
  });

  await assert.rejects(
    insertRawScriptVersion(input, {
      id: "70000000-0000-4000-8000-000000000712",
      versionNumber: 2,
      inputHash: "e".repeat(64),
      status: "APPROVED",
      approvedBy: PILOT_FIXTURES.owner.id,
    }),
    /script_versions_one_approved_per_format/,
  );
  const approved = await pool.query<{ count: string }>(`
    SELECT count(*)::text AS count
    FROM script_versions
    WHERE status = 'APPROVED'
  `);
  assert.equal(approved.rows[0]?.count, "1");
});
