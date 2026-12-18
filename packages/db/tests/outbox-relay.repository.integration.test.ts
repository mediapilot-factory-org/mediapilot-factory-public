import assert from "node:assert/strict";
import test from "node:test";

import {
  PostgresOutboxRepository,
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
      "MEDIAPILOT_DB_TESTS=1 and a database " +
      "name ending with _test",
  );
}

const workspaceId =
  "51000000-0000-4000-8000-000000000001";

const pool = createDatabasePool({
  connectionString: databaseUrl,
  maxConnections: 8,
});

interface InsertOutboxEventInput {
  id: string;
  availableAt: Date;
  createdAt?: Date;
  status?: "PENDING" | "FAILED" | "PUBLISHING";
  attemptCount?: number;
  lockedBy?: string;
  lockedUntil?: Date;
}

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
        'S4-003 Workspace',
        's4-003-workspace',
        'ACTIVE',
        'Europe/Paris'
      )
    `,
    [workspaceId],
  );
}

async function insertOutboxEvent(
  input: InsertOutboxEventInput,
): Promise<void> {
  const status = input.status ?? "PENDING";

  const lockedBy =
    status === "PUBLISHING"
      ? input.lockedBy ?? "previous-relay"
      : null;

  const lockedUntil =
    status === "PUBLISHING"
      ? input.lockedUntil ??
        new Date(input.availableAt.getTime() + 60_000)
      : null;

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
        attempt_count,
        available_at,
        locked_by,
        locked_until,
        created_at
      )
      VALUES (
        $1,
        $2,
        'StoryApproved.v1',
        'STORY',
        gen_random_uuid(),
        gen_random_uuid(),
        '{}'::jsonb,
        $3,
        $4,
        $5,
        $6,
        $7,
        $8
      )
    `,
    [
      input.id,
      workspaceId,
      status,
      input.attemptCount ?? 0,
      input.availableAt,
      lockedBy,
      lockedUntil,
      input.createdAt ?? input.availableAt,
    ],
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
  "claimBatch claims only an available bounded batch",
  async () => {
    const now =
      new Date("2026-07-17T09:00:00.000Z");

    const firstId =
      "52000000-0000-4000-8000-000000000001";
    const secondId =
      "52000000-0000-4000-8000-000000000002";
    const futureId =
      "52000000-0000-4000-8000-000000000003";

    await insertOutboxEvent({
      id: firstId,
      availableAt:
        new Date("2026-07-17T08:55:00.000Z"),
    });

    await insertOutboxEvent({
      id: secondId,
      availableAt:
        new Date("2026-07-17T08:56:00.000Z"),
    });

    await insertOutboxEvent({
      id: futureId,
      availableAt:
        new Date("2026-07-17T09:05:00.000Z"),
    });

    const repository =
      new PostgresOutboxRepository(pool);

    const claimed = await repository.claimBatch({
      relayId: "relay-a",
      batchSize: 2,
      lockDurationMs: 30_000,
      now,
    });

    assert.equal(claimed.length, 2);

    assert.deepEqual(
      claimed.map((event) => event.id).sort(),
      [firstId, secondId].sort(),
    );

    for (const event of claimed) {
      assert.equal(event.status, "PUBLISHING");
      assert.equal(event.lockedBy, "relay-a");
      assert.equal(event.attemptCount, 1);
      assert.equal(
        event.lockedUntil.getTime(),
        now.getTime() + 30_000,
      );
    }

    const futureResult = await pool.query<{
      status: string;
      attempt_count: number;
    }>(
      `
        SELECT status, attempt_count
        FROM outbox_events
        WHERE id = $1
      `,
      [futureId],
    );

    assert.equal(
      futureResult.rows[0]?.status,
      "PENDING",
    );
    assert.equal(
      futureResult.rows[0]?.attempt_count,
      0,
    );
  },
);

test(
  "concurrent Relays never claim the same event",
  async () => {
    const now =
      new Date("2026-07-17T09:10:00.000Z");

    const eventIds = [
      "53000000-0000-4000-8000-000000000001",
      "53000000-0000-4000-8000-000000000002",
      "53000000-0000-4000-8000-000000000003",
    ];

    for (const id of eventIds) {
      await insertOutboxEvent({
        id,
        availableAt:
          new Date("2026-07-17T09:00:00.000Z"),
      });
    }

    const firstRepository =
      new PostgresOutboxRepository(pool);
    const secondRepository =
      new PostgresOutboxRepository(pool);

    const [firstBatch, secondBatch] =
      await Promise.all([
        firstRepository.claimBatch({
          relayId: "relay-a",
          batchSize: 2,
          lockDurationMs: 30_000,
          now,
        }),
        secondRepository.claimBatch({
          relayId: "relay-b",
          batchSize: 2,
          lockDurationMs: 30_000,
          now,
        }),
      ]);

    const firstIds =
      firstBatch.map((event) => event.id);
    const secondIds =
      secondBatch.map((event) => event.id);

    const allClaimedIds = [
      ...firstIds,
      ...secondIds,
    ];

    assert.equal(allClaimedIds.length, 3);
    assert.equal(
      new Set(allClaimedIds).size,
      allClaimedIds.length,
    );

    assert.deepEqual(
      [...allClaimedIds].sort(),
      [...eventIds].sort(),
    );

    for (const event of firstBatch) {
      assert.equal(event.lockedBy, "relay-a");
    }

    for (const event of secondBatch) {
      assert.equal(event.lockedBy, "relay-b");
    }
  },
);

test(
  "an expired publishing lease is reclaimed",
  async () => {
    const now =
      new Date("2026-07-17T09:20:00.000Z");

    const activeId =
      "54000000-0000-4000-8000-000000000001";
    const expiredId =
      "54000000-0000-4000-8000-000000000002";

    await insertOutboxEvent({
      id: activeId,
      status: "PUBLISHING",
      attemptCount: 1,
      availableAt:
        new Date("2026-07-17T09:00:00.000Z"),
      lockedBy: "active-relay",
      lockedUntil:
        new Date("2026-07-17T09:21:00.000Z"),
    });

    await insertOutboxEvent({
      id: expiredId,
      status: "PUBLISHING",
      attemptCount: 1,
      availableAt:
        new Date("2026-07-17T09:00:00.000Z"),
      lockedBy: "dead-relay",
      lockedUntil:
        new Date("2026-07-17T09:19:59.000Z"),
    });

    const repository =
      new PostgresOutboxRepository(pool);

    const claimed = await repository.claimBatch({
      relayId: "recovery-relay",
      batchSize: 10,
      lockDurationMs: 60_000,
      now,
    });

    assert.equal(claimed.length, 1);
    assert.equal(claimed[0]?.id, expiredId);
    assert.equal(
      claimed[0]?.lockedBy,
      "recovery-relay",
    );
    assert.equal(claimed[0]?.attemptCount, 2);

    const activeResult = await pool.query<{
      locked_by: string;
      attempt_count: number;
    }>(
      `
        SELECT locked_by, attempt_count
        FROM outbox_events
        WHERE id = $1
      `,
      [activeId],
    );

    assert.equal(
      activeResult.rows[0]?.locked_by,
      "active-relay",
    );
    assert.equal(
      activeResult.rows[0]?.attempt_count,
      1,
    );
  },
);

test(
  "only the lock owner can mark an event published",
  async () => {
    const now =
      new Date("2026-07-17T09:30:00.000Z");
    const publishedAt =
      new Date("2026-07-17T09:30:05.000Z");
    const eventId =
      "55000000-0000-4000-8000-000000000001";

    await insertOutboxEvent({
      id: eventId,
      availableAt: now,
    });

    const repository =
      new PostgresOutboxRepository(pool);

    await repository.claimBatch({
      relayId: "relay-owner",
      batchSize: 1,
      lockDurationMs: 30_000,
      now,
    });

    const rejected =
      await repository.markPublished({
        eventId,
        relayId: "other-relay",
        publishedAt,
      });

    assert.equal(rejected, false);

    const accepted =
      await repository.markPublished({
        eventId,
        relayId: "relay-owner",
        publishedAt,
      });

    assert.equal(accepted, true);

    const repeated =
      await repository.markPublished({
        eventId,
        relayId: "relay-owner",
        publishedAt,
      });

    assert.equal(repeated, false);

    const result = await pool.query<{
      status: string;
      locked_by: string | null;
      locked_until: Date | null;
      published_at: Date | null;
    }>(
      `
        SELECT
          status,
          locked_by,
          locked_until,
          published_at
        FROM outbox_events
        WHERE id = $1
      `,
      [eventId],
    );

    assert.equal(
      result.rows[0]?.status,
      "PUBLISHED",
    );
    assert.equal(
      result.rows[0]?.locked_by,
      null,
    );
    assert.equal(
      result.rows[0]?.locked_until,
      null,
    );
    assert.equal(
      result.rows[0]?.published_at?.getTime(),
      publishedAt.getTime(),
    );
  },
);

test(
  "a failed event becomes claimable at its retry time",
  async () => {
    const now =
      new Date("2026-07-17T09:40:00.000Z");
    const retryAt =
      new Date("2026-07-17T09:45:00.000Z");
    const eventId =
      "56000000-0000-4000-8000-000000000001";

    await insertOutboxEvent({
      id: eventId,
      availableAt: now,
    });

    const repository =
      new PostgresOutboxRepository(pool);

    await repository.claimBatch({
      relayId: "relay-a",
      batchSize: 1,
      lockDurationMs: 30_000,
      now,
    });

    const failed = await repository.markFailed({
      eventId,
      relayId: "relay-a",
      availableAt: retryAt,
    });

    assert.equal(failed, true);

    const tooEarly = await repository.claimBatch({
      relayId: "relay-b",
      batchSize: 1,
      lockDurationMs: 30_000,
      now:
        new Date("2026-07-17T09:44:59.000Z"),
    });

    assert.equal(tooEarly.length, 0);

    const retried = await repository.claimBatch({
      relayId: "relay-b",
      batchSize: 1,
      lockDurationMs: 30_000,
      now: retryAt,
    });

    assert.equal(retried.length, 1);
    assert.equal(retried[0]?.id, eventId);
    assert.equal(retried[0]?.attemptCount, 2);
    assert.equal(
      retried[0]?.lockedBy,
      "relay-b",
    );
  },
);
