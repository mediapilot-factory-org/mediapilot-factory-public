import assert from "node:assert/strict";
import {
  cp,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  PublishPromptVersion,
  createPromptDefinitionId,
  createPromptVersionId,
} from "@mediapilot/application";
import { DomainError } from "@mediapilot/domain";

import {
  PostgresPromptVersionRepository,
  createDatabasePool,
  defaultPromptV1Directory,
  loadPromptSourceV1,
  loadPromptSourcesV1,
  promptV1Keys,
  publishPromptsV1,
} from "../src/index.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";

const databaseUrl = process.env.DATABASE_URL;
const destructiveTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const databaseName = new URL(databaseUrl).pathname.slice(1);

if (
  !destructiveTestsEnabled ||
  !databaseName.endsWith("_test")
) {
  throw new Error(
    "Prompt integration tests require MEDIAPILOT_DB_TESTS=1 " +
      "and a database name ending with _test",
  );
}

const pool = createDatabasePool({
  connectionString: databaseUrl,
  maxConnections: 3,
});
const publishedAt = new Date(
  "2026-07-22T12:00:00.000Z",
);
const secondWorkspaceId =
  "00000000-0000-4000-8000-000000000721";
const secondWorkspacePublisherId =
  "00000000-0000-4000-8000-000000000722";
const viewerPublisherId =
  "00000000-0000-4000-8000-000000000723";
const disabledReviewerId =
  "00000000-0000-4000-8000-000000000724";

async function ensureIdentityFixtures(): Promise<void> {
  await pool.query(
    `
      INSERT INTO workspaces (
        id, name, slug, status, default_timezone,
        created_at, updated_at
      )
      VALUES
      ($1, 'Prompt test workspace', 'prompt-test',
       'ACTIVE', 'Europe/Paris', $3, $3),
      ($2, 'Prompt isolation workspace', 'prompt-isolation-test',
       'ACTIVE', 'Europe/Paris', $3, $3)
      ON CONFLICT (id) DO NOTHING
    `,
    [
      PILOT_FIXTURES.workspace.id,
      secondWorkspaceId,
      PILOT_FIXTURES.workspace.createdAt,
    ],
  );

  await pool.query(
    `
      INSERT INTO users (
        id, email, display_name, status, created_at
      )
      VALUES
      ($1, $2, $3, 'ACTIVE', $4),
      ($5, 'workspace-b-publisher@mediapilot.test',
       'Workspace B publisher', 'ACTIVE', $4),
      ($6, 'prompt-viewer@mediapilot.test',
       'Prompt viewer', 'ACTIVE', $4),
      ($7, 'disabled-reviewer@mediapilot.test',
       'Disabled prompt reviewer', 'DISABLED', $4)
      ON CONFLICT (id) DO NOTHING
    `,
    [
      PILOT_FIXTURES.owner.id,
      PILOT_FIXTURES.owner.email,
      PILOT_FIXTURES.owner.displayName,
      PILOT_FIXTURES.owner.createdAt,
      secondWorkspacePublisherId,
      viewerPublisherId,
      disabledReviewerId,
    ],
  );

  await pool.query(
    `
      INSERT INTO workspace_memberships (
        workspace_id, user_id, role, created_at
      )
      VALUES
        ($1, $3, 'OWNER', $5),
        ($2, $3, 'OWNER', $5),
        ($2, $4, 'EDITOR', $5),
        ($1, $6, 'VIEWER', $5),
        ($1, $7, 'REVIEWER', $5)
      ON CONFLICT (workspace_id, user_id)
      DO UPDATE SET role = EXCLUDED.role
    `,
    [
      PILOT_FIXTURES.workspace.id,
      secondWorkspaceId,
      PILOT_FIXTURES.owner.id,
      secondWorkspacePublisherId,
      PILOT_FIXTURES.membership.createdAt,
      viewerPublisherId,
      disabledReviewerId,
    ],
  );
}

async function resetPromptFixtures(): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      tts_quota_allocations,
      tts_quota_period_counters,
      cost_ledger_entries,
      audio_quality_rule_results,
      audio_quality_silences,
      audio_quality_assessments,
      narrative_timing_units,
      narrative_timings,
      provider_runs,
      audio_master_generations,
      artifacts,
      script_units,
      script_versions,
      prompt_versions,
      prompt_definitions
    CASCADE
  `);
  await ensureIdentityFixtures();
}

async function researchSource() {
  const sources = await loadPromptSourcesV1();
  const source = sources.find(
    (candidate) =>
      candidate.key === "research.youtube-long.fr",
  );

  assert.ok(source);
  return source;
}

function createPublisher(): PublishPromptVersion {
  return new PublishPromptVersion(
    new PostgresPromptVersionRepository(pool),
  );
}

async function publishResearch(
  overrides: Readonly<{
    workspaceId?: string;
    versionNumber?: number;
    versionId?: string;
    definitionId?: string;
    purpose?: string;
    content?: string;
    publishedBy?: string;
  }> = {},
) {
  const source = await researchSource();
  const workspaceId =
    overrides.workspaceId ?? PILOT_FIXTURES.workspace.id;
  const versionNumber = overrides.versionNumber ?? 1;

  return createPublisher().execute({
    definitionId:
      overrides.definitionId ??
      createPromptDefinitionId(workspaceId, source.key),
    versionId:
      overrides.versionId ??
      createPromptVersionId(
        workspaceId,
        source.key,
        versionNumber,
      ),
    workspaceId,
    key: source.key,
    purpose: overrides.purpose ?? source.purpose,
    versionNumber,
    sourceStatus: source.status,
    content: overrides.content ?? source.content,
    inputSchema: source.inputSchema,
    outputSchema: source.outputSchema,
    modelPolicy: source.modelPolicy,
    publishedBy:
      overrides.publishedBy ?? PILOT_FIXTURES.owner.id,
    publishedAt,
  });
}

test.beforeEach(async () => {
  await resetPromptFixtures();
});

test.after(async () => {
  await resetPromptFixtures();
  await pool.end();
});

test("the three reviewed prompt sources are valid and published atomically", async () => {
  const sources = await loadPromptSourcesV1();

  assert.deepEqual(
    sources.map((source) => source.key).sort(),
    [...promptV1Keys].sort(),
  );
  assert.equal(
    sources.every(
      (source) =>
        source.status === "REVIEW" &&
        source.fixtures.length > 0,
    ),
    true,
  );

  const stored = await publishPromptsV1(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    publishedBy: PILOT_FIXTURES.owner.id,
    publishedAt,
  });

  assert.equal(stored.length, 3);
  assert.equal(
    stored.every(
      (prompt) =>
        prompt.definition.status === "ACTIVE" &&
        prompt.version.status === "PUBLISHED" &&
        prompt.version.versionNumber === 1 &&
        prompt.version.publishedBy ===
          PILOT_FIXTURES.owner.id &&
        prompt.version.publishedAt?.getTime() ===
          publishedAt.getTime(),
    ),
    true,
  );

  const counts = await pool.query<{
    definitions: string;
    versions: string;
  }>(`
    SELECT
      (SELECT count(*) FROM prompt_definitions)::text
        AS definitions,
      (SELECT count(*) FROM prompt_versions)::text
        AS versions
  `);

  assert.deepEqual(counts.rows[0], {
    definitions: "3",
    versions: "3",
  });
});

test("the prompt tables expose every required PostgreSQL constraint", async () => {
  const result = await pool.query<{ constraint_name: string }>(`
    SELECT database_constraint.conname AS constraint_name
    FROM pg_constraint AS database_constraint
    INNER JOIN pg_class AS relation
      ON relation.oid = database_constraint.conrelid
    WHERE relation.relname IN (
      'prompt_definitions',
      'prompt_versions'
    )
      AND database_constraint.contype <> 'n'
    ORDER BY database_constraint.conname
  `);

  assert.deepEqual(
    result.rows.map((row) => row.constraint_name),
    [
      "prompt_definitions_key_not_blank",
      "prompt_definitions_pkey",
      "prompt_definitions_purpose_not_blank",
      "prompt_definitions_status_valid",
      "prompt_definitions_workspace_fk",
      "prompt_definitions_workspace_key_unique",
      "prompt_versions_content_hash_valid",
      "prompt_versions_content_not_blank",
      "prompt_versions_definition_fk",
      "prompt_versions_definition_hash_unique",
      "prompt_versions_definition_version_unique",
      "prompt_versions_input_schema_object",
      "prompt_versions_model_policy_object",
      "prompt_versions_output_schema_object",
      "prompt_versions_pkey",
      "prompt_versions_publication_metadata_valid",
      "prompt_versions_published_at_valid",
      "prompt_versions_published_by_fk",
      "prompt_versions_status_valid",
      "prompt_versions_version_positive",
    ],
  );
});

test("publishing all prompts twice is idempotent", async () => {
  const first = await publishPromptsV1(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    publishedBy: PILOT_FIXTURES.owner.id,
    publishedAt,
  });
  const second = await publishPromptsV1(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    publishedBy: PILOT_FIXTURES.owner.id,
    publishedAt: new Date(
      "2026-07-22T13:00:00.000Z",
    ),
  });

  assert.deepEqual(
    second.map((prompt) => prompt.version.id),
    first.map((prompt) => prompt.version.id),
  );
  assert.deepEqual(
    second.map((prompt) => prompt.version.publishedAt),
    first.map((prompt) => prompt.version.publishedAt),
  );
});

test("concurrent publication of the same prompt is idempotent", async () => {
  const [first, second] = await Promise.all([
    publishResearch(),
    publishResearch(),
  ]);

  assert.equal(first.version.id, second.version.id);
  const count = await pool.query<{ count: string }>(`
    SELECT count(*)::text AS count FROM prompt_versions
  `);
  assert.equal(count.rows[0]?.count, "1");
});

test("a failure on the third prompt rolls back the first two", async () => {
  const sources = await loadPromptSourcesV1();
  const script = sources.find(
    (source) => source.key === "script.youtube-long.fr",
  );
  assert.ok(script);

  await createPublisher().execute({
    definitionId: createPromptDefinitionId(
      PILOT_FIXTURES.workspace.id,
      script.key,
    ),
    versionId: createPromptVersionId(
      PILOT_FIXTURES.workspace.id,
      script.key,
      1,
    ),
    workspaceId: PILOT_FIXTURES.workspace.id,
    key: script.key,
    purpose: script.purpose,
    versionNumber: 1,
    sourceStatus: script.status,
    content: `${script.content}\nConflicting pre-existing payload.`,
    inputSchema: script.inputSchema,
    outputSchema: script.outputSchema,
    modelPolicy: script.modelPolicy,
    publishedBy: PILOT_FIXTURES.owner.id,
    publishedAt,
  });

  await assert.rejects(
    publishPromptsV1(pool, {
      workspaceId: PILOT_FIXTURES.workspace.id,
      publishedBy: PILOT_FIXTURES.owner.id,
      publishedAt,
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "PROMPT_VERSION_CONFLICT");
      return true;
    },
  );

  const persisted = await pool.query<{
    key: string;
  }>(`
    SELECT definition.key
    FROM prompt_versions AS version
    INNER JOIN prompt_definitions AS definition
      ON definition.id = version.prompt_definition_id
  `);
  assert.deepEqual(persisted.rows, [
    { key: "script.youtube-long.fr" },
  ]);
});

test("prompt publication requires an active authorized Workspace membership", async () => {
  const authorized = await publishResearch({
    workspaceId: secondWorkspaceId,
    publishedBy: secondWorkspacePublisherId,
  });
  assert.equal(
    authorized.version.publishedBy,
    secondWorkspacePublisherId,
  );

  for (const publishedBy of [
    secondWorkspacePublisherId,
    viewerPublisherId,
    disabledReviewerId,
  ]) {
    await assert.rejects(
      publishResearch({ publishedBy }),
      (error: unknown) => {
        assert.ok(error instanceof DomainError);
        assert.equal(
          error.code,
          "PROMPT_PUBLICATION_NOT_ALLOWED",
        );
        return true;
      },
    );
  }

  const source = await researchSource();
  const definitionId = createPromptDefinitionId(
    PILOT_FIXTURES.workspace.id,
    source.key,
  );
  await pool.query(
    `
      INSERT INTO prompt_definitions (
        id, workspace_id, key, purpose, status, created_at
      ) VALUES ($1, $2, $3, $4, 'ACTIVE', $5)
    `,
    [
      definitionId,
      PILOT_FIXTURES.workspace.id,
      source.key,
      source.purpose,
      publishedAt,
    ],
  );

  await assert.rejects(
    pool.query(
      `
        INSERT INTO prompt_versions (
          id, prompt_definition_id, version_number,
          status, content, input_schema, output_schema,
          model_policy, content_hash, published_by,
          published_at, created_at
        ) VALUES (
          $1, $2, 1, 'PUBLISHED', $3, $4, $5,
          $6, $7, $8, $9, $9
        )
      `,
      [
        createPromptVersionId(
          PILOT_FIXTURES.workspace.id,
          source.key,
          1,
        ),
        definitionId,
        source.content,
        source.inputSchema,
        source.outputSchema,
        source.modelPolicy,
        "a".repeat(64),
        secondWorkspacePublisherId,
        publishedAt,
      ],
    ),
    /must be an active OWNER, EDITOR or REVIEWER/,
  );
});

test("published versions are read exactly by id and key within a Workspace", async () => {
  const stored = await publishResearch();
  const repository = new PostgresPromptVersionRepository(pool);
  const byId = await repository.findPublishedById({
    workspaceId: PILOT_FIXTURES.workspace.id,
    promptVersionId: stored.version.id,
  });
  const byKey =
    await repository.findPublishedByKeyAndVersion({
      workspaceId: PILOT_FIXTURES.workspace.id,
      key: stored.definition.key,
      versionNumber: 1,
    });

  assert.deepEqual(byId, stored);
  assert.deepEqual(byKey, stored);
});

test("same number with a different payload is an explicit conflict", async () => {
  await publishResearch();

  await assert.rejects(
    publishResearch({
      content: "A different immutable prompt payload.",
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "PROMPT_VERSION_CONFLICT");
      return true;
    },
  );
});

test("the same payload under another number is an explicit conflict", async () => {
  await publishResearch();

  await assert.rejects(
    publishResearch({ versionNumber: 2 }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "PROMPT_VERSION_CONFLICT");
      return true;
    },
  );
});

test("a lower version cannot be published after a higher version", async () => {
  await publishResearch({
    versionNumber: 2,
    content: "A reviewed second prompt version.",
  });

  await assert.rejects(
    publishResearch({
      versionNumber: 1,
      content: "A late first prompt version.",
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "PROMPT_VERSION_CONFLICT");
      return true;
    },
  );
});

test("identifier and purpose collisions are explicit conflicts", async () => {
  const research = await publishResearch();
  const sources = await loadPromptSourcesV1();
  const script = sources.find(
    (source) => source.key === "script.youtube-long.fr",
  );
  assert.ok(script);

  await assert.rejects(
    createPublisher().execute({
      definitionId: createPromptDefinitionId(
        PILOT_FIXTURES.workspace.id,
        script.key,
      ),
      versionId: research.version.id,
      workspaceId: PILOT_FIXTURES.workspace.id,
      key: script.key,
      purpose: script.purpose,
      versionNumber: 1,
      sourceStatus: script.status,
      content: script.content,
      inputSchema: script.inputSchema,
      outputSchema: script.outputSchema,
      modelPolicy: script.modelPolicy,
      publishedBy: PILOT_FIXTURES.owner.id,
      publishedAt,
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "PROMPT_VERSION_CONFLICT");
      return true;
    },
  );

  await assert.rejects(
    publishResearch({ purpose: "Incompatible purpose." }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "PROMPT_VERSION_CONFLICT");
      return true;
    },
  );
});

test("PostgreSQL prevents update and deletion of a published version", async () => {
  const stored = await publishResearch();

  await assert.rejects(
    pool.query(
      `UPDATE prompt_versions SET content = 'changed' WHERE id = $1`,
      [stored.version.id],
    ),
    /cannot be modified or deleted/,
  );
  await assert.rejects(
    pool.query(
      `DELETE FROM prompt_versions WHERE id = $1`,
      [stored.version.id],
    ),
    /cannot be modified or deleted/,
  );
});

test("DRAFT and REVIEW rows are never returned by production reads", async () => {
  const source = await researchSource();
  const definitionId = createPromptDefinitionId(
    PILOT_FIXTURES.workspace.id,
    source.key,
  );

  await pool.query(
    `
      INSERT INTO prompt_definitions (
        id, workspace_id, key, purpose, status, created_at
      ) VALUES ($1, $2, $3, $4, 'ACTIVE', $5)
    `,
    [
      definitionId,
      PILOT_FIXTURES.workspace.id,
      source.key,
      source.purpose,
      publishedAt,
    ],
  );

  for (const [index, status] of [
    "DRAFT",
    "REVIEW",
  ].entries()) {
    await pool.query(
      `
        INSERT INTO prompt_versions (
          id, prompt_definition_id, version_number,
          status, content, input_schema, output_schema,
          model_policy, content_hash, created_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
        )
      `,
      [
        createPromptVersionId(
          PILOT_FIXTURES.workspace.id,
          source.key,
          index + 1,
        ),
        definitionId,
        index + 1,
        status,
        source.content,
        source.inputSchema,
        source.outputSchema,
        source.modelPolicy,
        String(index + 1).repeat(64),
        publishedAt,
      ],
    );
  }

  const repository = new PostgresPromptVersionRepository(pool);

  assert.equal(
    await repository.findPublishedByKeyAndVersion({
      workspaceId: PILOT_FIXTURES.workspace.id,
      key: source.key,
      versionNumber: 1,
    }),
    null,
  );
  assert.equal(
    await repository.findPublishedByKeyAndVersion({
      workspaceId: PILOT_FIXTURES.workspace.id,
      key: source.key,
      versionNumber: 2,
    }),
    null,
  );
});

test("prompt identities and reads remain isolated between Workspaces", async () => {
  const first = await publishResearch();
  const second = await publishResearch({
    workspaceId: secondWorkspaceId,
  });
  const repository = new PostgresPromptVersionRepository(pool);

  assert.notEqual(first.definition.id, second.definition.id);
  assert.notEqual(first.version.id, second.version.id);
  assert.equal(
    await repository.findPublishedById({
      workspaceId: secondWorkspaceId,
      promptVersionId: first.version.id,
    }),
    null,
  );
});

test("a later version preserves version 1", async () => {
  const first = await publishResearch();
  const second = await publishResearch({
    versionNumber: 2,
    content: first.version.content +
      "\nA reviewed and materially changed second version.",
  });
  const repository = new PostgresPromptVersionRepository(pool);

  assert.notEqual(first.version.id, second.version.id);
  assert.ok(
    await repository.findPublishedByKeyAndVersion({
      workspaceId: PILOT_FIXTURES.workspace.id,
      key: first.definition.key,
      versionNumber: 1,
    }),
  );
  assert.ok(
    await repository.findPublishedByKeyAndVersion({
      workspaceId: PILOT_FIXTURES.workspace.id,
      key: first.definition.key,
      versionNumber: 2,
    }),
  );
});

test("changing a local Markdown source cannot mutate an existing publication", async () => {
  const first = await publishResearch();
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "mediapilot-prompts-"),
  );

  try {
    await cp(defaultPromptV1Directory, temporaryDirectory, {
      recursive: true,
    });
    const markdownPath = join(
      temporaryDirectory,
      "research.youtube-long.fr.md",
    );
    const markdown = await readFile(markdownPath, "utf8");
    await writeFile(
      markdownPath,
      markdown.replace(
        "# Sortie",
        "# Modification locale après publication\n\nTexte différent.\n\n# Sortie",
      ),
      "utf8",
    );
    const changedSources = await loadPromptSourcesV1(
      temporaryDirectory,
    );
    const changed = changedSources.find(
      (source) => source.key === first.definition.key,
    );
    assert.ok(changed);

    await assert.rejects(
      createPublisher().execute({
        definitionId: first.definition.id,
        versionId: first.version.id,
        workspaceId: first.definition.workspaceId,
        key: changed.key,
        purpose: changed.purpose,
        versionNumber: 1,
        sourceStatus: changed.status,
        content: changed.content,
        inputSchema: changed.inputSchema,
        outputSchema: changed.outputSchema,
        modelPolicy: changed.modelPolicy,
        publishedBy: PILOT_FIXTURES.owner.id,
        publishedAt,
      }),
      (error: unknown) => {
        assert.ok(error instanceof DomainError);
        assert.equal(error.code, "PROMPT_VERSION_CONFLICT");
        return true;
      },
    );

    const persisted =
      await new PostgresPromptVersionRepository(
        pool,
      ).findPublishedById({
        workspaceId: first.definition.workspaceId,
        promptVersionId: first.version.id,
      });
    assert.equal(persisted?.version.content, first.version.content);
  } finally {
    await rm(temporaryDirectory, {
      recursive: true,
      force: true,
    });
  }
});

test("the source loader rejects ambiguous, missing, published and credential-like input", async () => {
  const cases = [
    {
      name: "missing field",
      change: (value: string) =>
        value.replace(/^purpose:[^\r\n]*\r?\n/m, ""),
      pattern: /required frontmatter field purpose/,
    },
    {
      name: "unknown field",
      change: (value: string) =>
        value.replace("version: 1", "version: 1\nunknown: value"),
      pattern: /unknown frontmatter field/,
    },
    {
      name: "duplicate field",
      change: (value: string) =>
        value.replace("version: 1", "version: 1\nversion: 1"),
      pattern: /duplicate frontmatter field/,
    },
    {
      name: "local published status",
      change: (value: string) =>
        value.replace("status: review", "status: published"),
      pattern: /cannot declare itself published/,
    },
    {
      name: "empty content",
      change: (value: string) =>
        value.slice(0, value.indexOf("---", 4) + 3),
      pattern: /content must not be empty/,
    },
    {
      name: "missing fixture",
      change: (value: string) =>
        value.replace(
          "fixtures/research.v1.json",
          "fixtures/missing.json",
        ),
      pattern: /does not exist/,
    },
    {
      name: "credential-like value",
      change: (value: string) =>
        value + "\napi_key = abcdefghijklmnopqrstuvwxyz123456",
      pattern: /credential-like value/,
    },
  ];

  for (const scenario of cases) {
    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), "mediapilot-prompt-invalid-"),
    );

    try {
      await cp(defaultPromptV1Directory, temporaryDirectory, {
        recursive: true,
      });
      const markdownPath = join(
        temporaryDirectory,
        "research.youtube-long.fr.md",
      );
      const markdown = await readFile(markdownPath, "utf8");
      await writeFile(
        markdownPath,
        scenario.change(markdown),
        "utf8",
      );

      await assert.rejects(
        loadPromptSourcesV1(temporaryDirectory),
        scenario.pattern,
        scenario.name,
      );
    } finally {
      await rm(temporaryDirectory, {
        recursive: true,
        force: true,
      });
    }
  }
});

test("the source loader rejects invalid referenced JSON", async () => {
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "mediapilot-prompt-json-"),
  );

  try {
    await cp(defaultPromptV1Directory, temporaryDirectory, {
      recursive: true,
    });
    await writeFile(
      join(
        temporaryDirectory,
        "schemas",
        "research-input.v1.json",
      ),
      "{invalid",
      "utf8",
    );

    await assert.rejects(
      loadPromptSourcesV1(temporaryDirectory),
      /invalid JSON/,
    );
  } finally {
    await rm(temporaryDirectory, {
      recursive: true,
      force: true,
    });
  }
});

test("the source loader validates fixtures against both schemas", async () => {
  const cases = [
    {
      name: "input outside the schema",
      change: (value: string) =>
        value.replace('"story":', '"unexpectedStory":'),
      pattern: /required property is missing|property is not allowed/,
    },
    {
      name: "incorrect output requirements",
      change: (value: string) =>
        value.replace('"establishedFacts"', '"unexpectedField"'),
      pattern: /must exactly match the output schema requirements/,
    },
    {
      name: "market signal confused with a fact",
      change: (value: string) =>
        value.replace('"kind": "MARKET_SIGNAL"', '"kind": "FACT"'),
      pattern: /does not match the required constant/,
    },
  ];

  for (const scenario of cases) {
    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), "mediapilot-prompt-fixture-"),
    );

    try {
      await cp(defaultPromptV1Directory, temporaryDirectory, {
        recursive: true,
      });
      const fixturePath = join(
        temporaryDirectory,
        "fixtures",
        "research.v1.json",
      );
      const fixture = await readFile(fixturePath, "utf8");
      await writeFile(
        fixturePath,
        scenario.change(fixture),
        "utf8",
      );

      await assert.rejects(
        loadPromptSourcesV1(temporaryDirectory),
        scenario.pattern,
        scenario.name,
      );
    } finally {
      await rm(temporaryDirectory, {
        recursive: true,
        force: true,
      });
    }
  }
});

test("the source loader rejects absolute and parent path references", async () => {
  const cases = [
    {
      name: "absolute reference",
      reference: join(
        defaultPromptV1Directory,
        "schemas",
        "research-input.v1.json",
      ),
      pattern: /absolute reference .* is forbidden/,
    },
    {
      name: "parent reference",
      reference: "../outside.json",
      pattern: /escapes the prompt directory/,
    },
  ];

  for (const scenario of cases) {
    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), "mediapilot-prompt-reference-"),
    );

    try {
      await cp(defaultPromptV1Directory, temporaryDirectory, {
        recursive: true,
      });
      const markdownPath = join(
        temporaryDirectory,
        "research.youtube-long.fr.md",
      );
      const markdown = await readFile(markdownPath, "utf8");
      await writeFile(
        markdownPath,
        markdown.replace(
          "input_schema: schemas/research-input.v1.json",
          `input_schema: ${scenario.reference}`,
        ),
        "utf8",
      );

      await assert.rejects(
        loadPromptSourcesV1(temporaryDirectory),
        scenario.pattern,
        scenario.name,
      );
    } finally {
      await rm(temporaryDirectory, {
        recursive: true,
        force: true,
      });
    }
  }
});

test("the source loader rejects symlink and junction escapes", async () => {
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "mediapilot-prompt-link-root-"),
  );
  const externalDirectory = await mkdtemp(
    join(tmpdir(), "mediapilot-prompt-link-target-"),
  );

  try {
    await cp(defaultPromptV1Directory, temporaryDirectory, {
      recursive: true,
    });
    await cp(
      join(
        defaultPromptV1Directory,
        "schemas",
        "research-input.v1.json",
      ),
      join(externalDirectory, "research-input.v1.json"),
    );
    await symlink(
      externalDirectory,
      join(temporaryDirectory, "external-schema"),
      "junction",
    );
    const markdownPath = join(
      temporaryDirectory,
      "research.youtube-long.fr.md",
    );
    const markdown = await readFile(markdownPath, "utf8");
    await writeFile(
      markdownPath,
      markdown.replace(
        "input_schema: schemas/research-input.v1.json",
        "input_schema: external-schema/research-input.v1.json",
      ),
      "utf8",
    );

    await assert.rejects(
      loadPromptSourcesV1(temporaryDirectory),
      /resolves outside the prompt directory/,
    );
  } finally {
    await rm(temporaryDirectory, {
      recursive: true,
      force: true,
    });
    await rm(externalDirectory, {
      recursive: true,
      force: true,
    });
  }
});

test("the source loader rejects a UTF-8 BOM and malformed UTF-8", async () => {
  const cases = [
    {
      name: "UTF-8 BOM",
      bytes: Buffer.from([0xef, 0xbb, 0xbf, 0x2d]),
      pattern: /must not contain a UTF-8 BOM/,
    },
    {
      name: "malformed UTF-8",
      bytes: Buffer.from([0xc3, 0x28]),
      pattern: /must be valid UTF-8/,
    },
  ];

  for (const scenario of cases) {
    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), "mediapilot-prompt-encoding-"),
    );

    try {
      await cp(defaultPromptV1Directory, temporaryDirectory, {
        recursive: true,
      });
      await writeFile(
        join(
          temporaryDirectory,
          "research.youtube-long.fr.md",
        ),
        scenario.bytes,
      );

      await assert.rejects(
        loadPromptSourcesV1(temporaryDirectory),
        scenario.pattern,
        scenario.name,
      );
    } finally {
      await rm(temporaryDirectory, {
        recursive: true,
        force: true,
      });
    }
  }
});

test("the source loader rejects Markdown outside its prompt directory", async () => {
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "mediapilot-prompt-boundary-"),
  );

  try {
    await assert.rejects(
      loadPromptSourceV1(
        join(
          defaultPromptV1Directory,
          "research.youtube-long.fr.md",
        ),
        temporaryDirectory,
      ),
      /outside the prompt directory/,
    );
  } finally {
    await rm(temporaryDirectory, {
      recursive: true,
      force: true,
    });
  }
});
