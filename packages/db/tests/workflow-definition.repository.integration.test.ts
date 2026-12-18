import assert from "node:assert/strict";
import test from "node:test";

import {
  PublishWorkflowDefinition,
} from "@mediapilot/application";
import {
  DomainError,
  youtubeLongformPreS11WorkflowV2,
  youtubeLongformWorkflowV1,
  type WorkflowDefinition,
} from "@mediapilot/domain";

import {
  PostgresWorkflowDefinitionRepository,
  YOUTUBE_LONGFORM_PRE_S11_WORKFLOW_V2_ID,
  YOUTUBE_LONGFORM_WORKFLOW_V1_ID,
  createDatabasePool,
  publishYoutubeLongformPreS11WorkflowV2,
  publishYoutubeLongformWorkflowV1,
} from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL;
const destructiveTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const databaseName =
  new URL(databaseUrl).pathname.slice(1);

if (
  !destructiveTestsEnabled ||
  !databaseName.endsWith("_test")
) {
  throw new Error(
    "Destructive database tests require MEDIAPILOT_DB_TESTS=1 " +
      "and a database name ending with _test",
  );
}

const pool = createDatabasePool({
  connectionString: databaseUrl,
  maxConnections: 2,
});

async function resetFixture(): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE workflow_definitions CASCADE
  `);
}

function createPublisher(): PublishWorkflowDefinition {
  return new PublishWorkflowDefinition(
    new PostgresWorkflowDefinitionRepository(pool),
  );
}

test.beforeEach(async () => {
  await resetFixture();
});

test.after(async () => {
  await resetFixture();
  await pool.end();
});

test("youtube-longform v1 is published with its twelve steps and SHA-256 hash", async () => {
  const publisher = createPublisher();

  const result = await publisher.execute({
    id: "40000000-0000-4000-8000-000000000001",
    definition: youtubeLongformWorkflowV1,
  });

  assert.equal(result.key, "youtube-longform");
  assert.equal(result.versionNumber, 1);
  assert.equal(result.status, "PUBLISHED");
  assert.equal(result.graph.steps.length, 12);
  assert.match(result.contentHash, /^[0-9a-f]{64}$/);

  const stored = await pool.query<{
    key: string;
    version_number: number;
    status: string;
    step_count: number;
    content_hash: string;
  }>(
    `
      SELECT
        key,
        version_number,
        status,
        jsonb_array_length(graph -> 'steps')
          AS step_count,
        content_hash
      FROM workflow_definitions
      WHERE key = 'youtube-longform'
        AND version_number = 1
    `,
  );

  assert.equal(stored.rowCount, 1);
  assert.equal(stored.rows[0]?.key, "youtube-longform");
  assert.equal(stored.rows[0]?.version_number, 1);
  assert.equal(stored.rows[0]?.status, "PUBLISHED");
  assert.equal(stored.rows[0]?.step_count, 12);
  assert.equal(
    stored.rows[0]?.content_hash,
    result.contentHash,
  );
});

test("publishing the same workflow again is idempotent", async () => {
  const publisher = createPublisher();

  const first = await publisher.execute({
    id: "40000000-0000-4000-8000-000000000002",
    definition: youtubeLongformWorkflowV1,
  });

  const second = await publisher.execute({
    id: "40000000-0000-4000-8000-000000000003",
    definition: youtubeLongformWorkflowV1,
  });

  assert.equal(second.id, first.id);
  assert.equal(second.contentHash, first.contentHash);

  const count = await pool.query<{
    count: string;
  }>(
    `
      SELECT count(*)
      FROM workflow_definitions
      WHERE key = 'youtube-longform'
    `,
  );

  assert.equal(Number(count.rows[0]?.count), 1);
});

test("the same version cannot be published with different content", async () => {
  const publisher = createPublisher();

  await publisher.execute({
    id: "40000000-0000-4000-8000-000000000004",
    definition: youtubeLongformWorkflowV1,
  });

  const changedDefinition: WorkflowDefinition = {
    ...youtubeLongformWorkflowV1,
    graph: {
      steps: youtubeLongformWorkflowV1.graph.steps.map(
        (step) =>
          step.key === "quality.run"
            ? {
                ...step,
                expectedOutput:
                  "A different quality output.",
              }
            : step,
      ),
    },
  };

  await assert.rejects(
    publisher.execute({
      id: "40000000-0000-4000-8000-000000000005",
      definition: changedDefinition,
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(
        error.code,
        "WORKFLOW_DEFINITION_CONFLICT",
      );
      return true;
    },
  );
});

test("the same content cannot be republished under another version", async () => {
  const publisher = createPublisher();

  await publisher.execute({
    id: "40000000-0000-4000-8000-000000000006",
    definition: youtubeLongformWorkflowV1,
  });

  const versionTwo: WorkflowDefinition = {
    ...youtubeLongformWorkflowV1,
    versionNumber: 2,
  };

  await assert.rejects(
    publisher.execute({
      id: "40000000-0000-4000-8000-000000000007",
      definition: versionTwo,
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(
        error.code,
        "WORKFLOW_DEFINITION_CONFLICT",
      );
      return true;
    },
  );
});

test("PostgreSQL prevents modifying published workflow content", async () => {
  const publisher = createPublisher();

  await publisher.execute({
    id: "40000000-0000-4000-8000-000000000008",
    definition: youtubeLongformWorkflowV1,
  });

  await assert.rejects(
    pool.query(
      `
        UPDATE workflow_definitions
        SET graph = jsonb_set(
          graph,
          '{steps,0,key}',
          '"modified.step"'::jsonb
        )
        WHERE key = 'youtube-longform'
          AND version_number = 1
      `,
    ),
    /Published workflow definition content cannot be modified/,
  );

  const stored = await pool.query<{
    first_step_key: string;
  }>(
    `
      SELECT graph #>> '{steps,0,key}'
        AS first_step_key
      FROM workflow_definitions
      WHERE key = 'youtube-longform'
        AND version_number = 1
    `,
  );

  assert.equal(
    stored.rows[0]?.first_step_key,
    "editorial.ensure_story",
  );
});

test("the official publication helper is stable and idempotent", async () => {
  const first =
    await publishYoutubeLongformWorkflowV1(pool);

  const second =
    await publishYoutubeLongformWorkflowV1(pool);

  assert.equal(
    first.id,
    YOUTUBE_LONGFORM_WORKFLOW_V1_ID,
  );
  assert.equal(second.id, first.id);
  assert.equal(second.contentHash, first.contentHash);
  assert.equal(second.graph.steps.length, 12);

  const count = await pool.query<{
    count: string;
  }>(
    `
      SELECT count(*)
      FROM workflow_definitions
      WHERE key = 'youtube-longform'
        AND version_number = 1
    `,
  );

  assert.equal(Number(count.rows[0]?.count), 1);
});

test("the official PRE-S11 v2 publication is immutable, idempotent, and preserves v1", async () => {
  const historical =
    await publishYoutubeLongformWorkflowV1(pool);
  const first =
    await publishYoutubeLongformPreS11WorkflowV2(pool);
  const second =
    await publishYoutubeLongformPreS11WorkflowV2(pool);

  assert.equal(
    first.id,
    YOUTUBE_LONGFORM_PRE_S11_WORKFLOW_V2_ID,
  );
  assert.equal(second.id, first.id);
  assert.equal(first.versionNumber, 2);
  assert.equal(first.graph.steps.length, 10);
  assert.deepEqual(
    first.graph,
    youtubeLongformPreS11WorkflowV2.graph,
  );
  assert.equal(
    first.graph.steps.some(
      (step) =>
        [
          "platform.publish",
          "analytics.bootstrap",
        ].includes(step.key),
    ),
    false,
  );

  assert.equal(historical.id, YOUTUBE_LONGFORM_WORKFLOW_V1_ID);
  assert.equal(historical.versionNumber, 1);
  assert.equal(historical.graph.steps.length, 12);

  const stored = await pool.query<{
    version_number: number;
    step_count: number;
  }>(
    `
      SELECT
        version_number,
        jsonb_array_length(graph -> 'steps') AS step_count
      FROM workflow_definitions
      WHERE key = 'youtube-longform'
      ORDER BY version_number
    `,
  );

  assert.deepEqual(stored.rows, [
    { version_number: 1, step_count: 12 },
    { version_number: 2, step_count: 10 },
  ]);

  await assert.rejects(
    pool.query(
      `
        UPDATE workflow_definitions
        SET graph = jsonb_set(
          graph,
          '{steps,9,key}',
          '"platform.publish"'::jsonb
        )
        WHERE id = $1
      `,
      [YOUTUBE_LONGFORM_PRE_S11_WORKFLOW_V2_ID],
    ),
    /Published workflow definition content cannot be modified/,
  );
});
