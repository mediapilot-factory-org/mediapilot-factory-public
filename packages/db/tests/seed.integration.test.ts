import assert from "node:assert/strict";
import test from "node:test";

import { createDatabasePool } from "../src/database.js";
import {
  PILOT_FIXTURES,
  PILOT_WORKSPACE_ID,
} from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
const destructiveTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";
const seedTestsEnabled =
  process.env.MEDIAPILOT_DB_SEED === "1";

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const databaseName = new URL(databaseUrl).pathname.slice(1);

if (
  !destructiveTestsEnabled ||
  !seedTestsEnabled ||
  !databaseName.endsWith("_test")
) {
  throw new Error(
    "Seed integration tests require MEDIAPILOT_DB_TESTS=1, " +
      "MEDIAPILOT_DB_SEED=1 and a database name ending with _test",
  );
}

const pool = createDatabasePool({
  connectionString: databaseUrl,
  maxConnections: 2,
});

async function resetDatabase(): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      cost_ledger_entries,
      audit_logs,
      job_attempts,
      step_runs,
      workflow_runs,
      production_runs,
      workflow_definitions,
      story_facts,
      story_sources,
      stories,
      topic_candidate_items,
      topic_candidates,
      source_items,
      source_subscriptions,
      sources,
      channel_profiles,
      workspace_memberships,
      users,
      workspaces
    CASCADE
  `);
}

async function countRows(
  tableName: string,
): Promise<number> {
  const allowedTables = new Set([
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
    "workflow_definitions",
  ]);

  if (!allowedTables.has(tableName)) {
    throw new Error(`Unsupported table: ${tableName}`);
  }

  const result = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM ${tableName}`,
  );

  return Number(result.rows[0]?.count ?? "0");
}

async function readPilotCounts(): Promise<
  Record<string, number>
> {
  const tableNames = [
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
    "workflow_definitions",
  ] as const;

  const entries = await Promise.all(
    tableNames.map(async (tableName) => [
      tableName,
      await countRows(tableName),
    ] as const),
  );

  return Object.fromEntries(entries);
}

test.beforeEach(async () => {
  await resetDatabase();
});

test.after(async () => {
  await resetDatabase();
  await pool.end();
});

test(
  "pilot seed recreation is deterministic",
  async () => {
    await seedPilotProfile({
      connectionString: databaseUrl,
    });

    const firstCounts = await readPilotCounts();

    assert.deepEqual(firstCounts, {
      workspaces: 1,
      users: 1,
      workspace_memberships: 1,
      channel_profiles: 1,
      sources: 2,
      source_subscriptions: 2,
      source_items: 3,
      topic_candidates: 1,
      topic_candidate_items: 3,
      stories: 1,
      story_sources: 2,
      story_facts: 2,
      workflow_definitions: 1,
    });

    await pool.query(
      `
        UPDATE stories
        SET title = 'Modified pilot title'
        WHERE id = $1
      `,
      [PILOT_FIXTURES.story.id],
    );

    await pool.query(
      `
        INSERT INTO sources (
          id,
          workspace_id,
          name,
          source_type,
          trust_score,
          fetch_policy,
          status
        )
        VALUES (
          '00000000-0000-4000-8000-000000000799',
          $1,
          'Parasite pilot source',
          'MANUAL',
          50,
          '{}'::jsonb,
          'ACTIVE'
        )
      `,
      [PILOT_WORKSPACE_ID],
    );

    await seedPilotProfile({
      connectionString: databaseUrl,
    });

    const secondCounts = await readPilotCounts();

    assert.deepEqual(secondCounts, firstCounts);

    const storyResult = await pool.query<{
      id: string;
      title: string;
      status: string;
      version: number;
    }>(
      `
        SELECT id, title, status, version
        FROM stories
        WHERE id = $1
      `,
      [PILOT_FIXTURES.story.id],
    );

    assert.equal(storyResult.rowCount, 1);
    assert.equal(
      storyResult.rows[0]?.title,
      PILOT_FIXTURES.story.title,
    );
    assert.equal(
      storyResult.rows[0]?.status,
      "READY_FOR_REVIEW",
    );
    assert.equal(storyResult.rows[0]?.version, 1);

    const parasiteResult = await pool.query(
      `
        SELECT id
        FROM sources
        WHERE id =
          '00000000-0000-4000-8000-000000000799'
      `,
    );

    assert.equal(parasiteResult.rowCount, 0);
  },
);

test(
  "pilot seed preserves data from another workspace",
  async () => {
    const externalWorkspaceId =
      "90000000-0000-4000-8000-000000000001";
    const externalUserId =
      "90000000-0000-4000-8000-000000000002";

    await pool.query(
      `
        INSERT INTO workspaces (
          id,
          name,
          slug,
          status,
          default_timezone
        )
        VALUES (
          $1,
          'External Workspace',
          'external-workspace',
          'ACTIVE',
          'Europe/Paris'
        )
      `,
      [externalWorkspaceId],
    );

    await pool.query(
      `
        INSERT INTO users (
          id,
          email,
          display_name,
          status
        )
        VALUES (
          $1,
          'external@example.com',
          'External User',
          'ACTIVE'
        )
      `,
      [externalUserId],
    );

    await pool.query(
      `
        INSERT INTO workspace_memberships (
          workspace_id,
          user_id,
          role
        )
        VALUES ($1, $2, 'OWNER')
      `,
      [externalWorkspaceId, externalUserId],
    );

    await seedPilotProfile({
      connectionString: databaseUrl,
    });

    await seedPilotProfile({
      connectionString: databaseUrl,
    });

    const externalWorkspaceResult = await pool.query(
      `
        SELECT id
        FROM workspaces
        WHERE id = $1
      `,
      [externalWorkspaceId],
    );

    const externalUserResult = await pool.query(
      `
        SELECT id
        FROM users
        WHERE id = $1
      `,
      [externalUserId],
    );

    assert.equal(externalWorkspaceResult.rowCount, 1);
    assert.equal(externalUserResult.rowCount, 1);
    assert.equal(await countRows("workspaces"), 2);
    assert.equal(await countRows("users"), 2);
  },
);

test(
  "pilot seed failure rolls back every change",
  async () => {
    await seedPilotProfile({
      connectionString: databaseUrl,
    });

    await pool.query(
      `
        UPDATE stories
        SET title = 'Title before failed recreation'
        WHERE id = $1
      `,
      [PILOT_FIXTURES.story.id],
    );

    await assert.rejects(
      seedPilotProfile({
        connectionString: databaseUrl,
        failBeforeCommit: true,
      }),
      /Intentional pilot seed failure/,
    );

    const storyResult = await pool.query<{
      title: string;
    }>(
      `
        SELECT title
        FROM stories
        WHERE id = $1
      `,
      [PILOT_FIXTURES.story.id],
    );

    assert.equal(storyResult.rowCount, 1);
    assert.equal(
      storyResult.rows[0]?.title,
      "Title before failed recreation",
    );

    assert.deepEqual(await readPilotCounts(), {
      workspaces: 1,
      users: 1,
      workspace_memberships: 1,
      channel_profiles: 1,
      sources: 2,
      source_subscriptions: 2,
      source_items: 3,
      topic_candidates: 1,
      topic_candidate_items: 3,
      stories: 1,
      story_sources: 2,
      story_facts: 2,
      workflow_definitions: 1,
    });
  },
);
