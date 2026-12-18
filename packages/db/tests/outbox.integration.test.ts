import assert from "node:assert/strict";
import test from "node:test";

import {
  createDatabasePool,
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
    "Destructive database tests require " +
      "MEDIAPILOT_DB_TESTS=1 and a database name " +
      "ending with _test",
  );
}

const workspaceId =
  "40000000-0000-4000-8000-000000000001";

const pool = createDatabasePool({
  connectionString: databaseUrl,
  maxConnections: 2,
});

async function resetFixture(): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      outbox_events,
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
      )
      VALUES (
        $1,
        'S4-002 Workspace',
        's4-002-workspace',
        'ACTIVE',
        'Europe/Paris'
      )
    `,
    [workspaceId],
  );
}

test.beforeEach(async () => {
  await resetFixture();
});

test.after(async () => {
  await resetFixture();
  await pool.end();
});

test(
  "a new Outbox event starts in a durable PENDING state",
  async () => {
    const result = await pool.query<{
      status: string;
      attempt_count: number;
      available_at: Date;
      created_at: Date;
    }>(
      `
        INSERT INTO outbox_events (
          id,
          workspace_id,
          event_type,
          aggregate_type,
          aggregate_id,
          correlation_id,
          payload
        )
        VALUES (
          '40000000-0000-4000-8000-000000000002',
          $1,
          'StoryApproved.v1',
          'STORY',
          '40000000-0000-4000-8000-000000000003',
          '40000000-0000-4000-8000-000000000004',
          jsonb_build_object(
            'storyId',
            '40000000-0000-4000-8000-000000000003'
          )
        )
        RETURNING
          status,
          attempt_count,
          available_at,
          created_at
      `,
      [workspaceId],
    );

    const row = result.rows[0];

    assert.equal(row?.status, "PENDING");
    assert.equal(row?.attempt_count, 0);
    assert.ok(row?.available_at instanceof Date);
    assert.ok(row?.created_at instanceof Date);
  },
);

test(
  "invalid Outbox states and payloads are rejected",
  async () => {
    await assert.rejects(
      pool.query(
        `
          INSERT INTO outbox_events (
            id,
            workspace_id,
            event_type,
            aggregate_type,
            aggregate_id,
            correlation_id,
            payload
          )
          VALUES (
            gen_random_uuid(),
            $1,
            'StoryApproved.v1',
            'STORY',
            gen_random_uuid(),
            gen_random_uuid(),
            '[]'::jsonb
          )
        `,
        [workspaceId],
      ),
    );

    await assert.rejects(
      pool.query(
        `
          INSERT INTO outbox_events (
            id,
            workspace_id,
            event_type,
            aggregate_type,
            aggregate_id,
            correlation_id,
            payload,
            status
          )
          VALUES (
            gen_random_uuid(),
            $1,
            'StoryApproved.v1',
            'STORY',
            gen_random_uuid(),
            gen_random_uuid(),
            '{}'::jsonb,
            'UNKNOWN'
          )
        `,
        [workspaceId],
      ),
    );

    await assert.rejects(
      pool.query(
        `
          INSERT INTO outbox_events (
            id,
            workspace_id,
            event_type,
            aggregate_type,
            aggregate_id,
            correlation_id,
            payload,
            attempt_count
          )
          VALUES (
            gen_random_uuid(),
            $1,
            'StoryApproved.v1',
            'STORY',
            gen_random_uuid(),
            gen_random_uuid(),
            '{}'::jsonb,
            -1
          )
        `,
        [workspaceId],
      ),
    );

    await assert.rejects(
      pool.query(
        `
          INSERT INTO outbox_events (
            id,
            workspace_id,
            event_type,
            aggregate_type,
            aggregate_id,
            correlation_id,
            payload,
            status
          )
          VALUES (
            gen_random_uuid(),
            $1,
            'StoryApproved.v1',
            'STORY',
            gen_random_uuid(),
            gen_random_uuid(),
            '{}'::jsonb,
            'PUBLISHING'
          )
        `,
        [workspaceId],
      ),
    );
  },
);

test(
  "a PUBLISHED Outbox event is immutable",
  async () => {
    const eventId =
      "40000000-0000-4000-8000-000000000005";

    await pool.query(
      `
        INSERT INTO outbox_events (
          id,
          workspace_id,
          event_type,
          aggregate_type,
          aggregate_id,
          correlation_id,
          payload,
          status,
          published_at
        )
        VALUES (
          $1,
          $2,
          'StoryApproved.v1',
          'STORY',
          gen_random_uuid(),
          gen_random_uuid(),
          '{}'::jsonb,
          'PUBLISHED',
          now()
        )
      `,
      [eventId, workspaceId],
    );

    await assert.rejects(
      pool.query(
        `
          UPDATE outbox_events
          SET available_at = now()
          WHERE id = $1
        `,
        [eventId],
      ),
    );

    await assert.rejects(
      pool.query(
        `
          DELETE FROM outbox_events
          WHERE id = $1
        `,
        [eventId],
      ),
    );

    const result = await pool.query(
      `
        SELECT id
        FROM outbox_events
        WHERE id = $1
      `,
      [eventId],
    );

    assert.equal(result.rowCount, 1);
  },
);

test(
  "the Outbox migration creates its relay indexes",
  async () => {
    const expectedIndexes = [
      "outbox_events_aggregate_idx",
      "outbox_events_correlation_idx",
      "outbox_events_status_available_idx",
    ];

    const result = await pool.query<{
      indexname: string;
    }>(
      `
        SELECT indexname
        FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname = ANY($1::text[])
        ORDER BY indexname
      `,
      [expectedIndexes],
    );

    assert.deepEqual(
      result.rows.map((row) => row.indexname),
      expectedIndexes,
    );
  },
);
