import assert from "node:assert/strict";
import {
  randomUUID,
} from "node:crypto";
import test from "node:test";

import {
  RelayOutboxBatch,
} from "@mediapilot/application";
import {
  OUTBOX_QUEUE_NAME,
  type StoryApprovedV1Job,
} from "@mediapilot/contracts";
import {
  PostgresOutboxRepository,
  createDatabasePool,
} from "@mediapilot/db";
import {
  Queue,
} from "bullmq";

import {
  BullMqOutboxPublisher,
  parseRedisConnection,
} from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;

const databaseTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";

const redisTestsEnabled =
  process.env.MEDIAPILOT_REDIS_TESTS === "1";

if (
  databaseTestsEnabled &&
  !databaseUrl
) {
  throw new Error(
    "DATABASE_URL is required when " +
      "MEDIAPILOT_DB_TESTS=1",
  );
}

if (
  redisTestsEnabled &&
  !redisUrl
) {
  throw new Error(
    "REDIS_URL is required when " +
      "MEDIAPILOT_REDIS_TESTS=1",
  );
}

if (databaseUrl) {
  const databaseName =
    new URL(databaseUrl).pathname.slice(1);

  if (
    databaseTestsEnabled &&
    !databaseName.endsWith("_test")
  ) {
    throw new Error(
      "Scheduler database acceptance tests " +
        "require a database name ending in _test",
    );
  }
}

const acceptanceTest =
  databaseTestsEnabled &&
  redisTestsEnabled
    ? test
    : test.skip;

interface OutboxStateRow {
  status: string;
  attempt_count: number;
  locked_by: string | null;
  locked_until: Date | null;
  published_at: Date | null;
}

acceptanceTest(
  "the Relay resumes committed events and deduplicates crash recovery",
  async () => {
    if (!databaseUrl || !redisUrl) {
      throw new Error(
        "DATABASE_URL and REDIS_URL are required",
      );
    }

    const pool = createDatabasePool({
      connectionString: databaseUrl,
      maxConnections: 5,
    });

    const queueName =
      `${OUTBOX_QUEUE_NAME}-acceptance-${randomUUID()}`;

    const queue =
      new Queue<StoryApprovedV1Job>(
        queueName,
        {
          connection:
            parseRedisConnection(redisUrl),
        },
      );

    const publisher =
      new BullMqOutboxPublisher(queue);

    const repository =
      new PostgresOutboxRepository(pool);

    const workspaceId = randomUUID();
    const approvedBy = randomUUID();

    async function resetDatabase():
    Promise<void> {
      await pool.query(`
        TRUNCATE TABLE
          outbox_events,
          workspaces
        CASCADE
      `);
    }

    async function insertPendingEvent(
      eventId: string,
      storyId: string,
      correlationId: string,
      availableAt: Date,
      createdAt: Date,
    ): Promise<void> {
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
            available_at,
            created_at
          )
          VALUES (
            $1,
            $2,
            'StoryApproved.v1',
            'STORY',
            $3,
            $4,
            jsonb_build_object(
              'storyId', $3::uuid::text,
              'status', 'APPROVED',
              'version', 2,
              'approvedBy', $5::uuid::text
            ),
            $6,
            $7
          )
        `,
        [
          eventId,
          workspaceId,
          storyId,
          correlationId,
          approvedBy,
          availableAt,
          createdAt,
        ],
      );
    }

    async function readOutboxState(
      eventId: string,
    ): Promise<OutboxStateRow> {
      const result =
        await pool.query<OutboxStateRow>(
          `
            SELECT
              status,
              attempt_count,
              locked_by,
              locked_until,
              published_at
            FROM outbox_events
            WHERE id = $1
          `,
          [eventId],
        );

      const row = result.rows[0];

      if (!row) {
        throw new Error(
          `Outbox event ${eventId} was not found`,
        );
      }

      return row;
    }

    try {
      await resetDatabase();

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
            'S4-003 Acceptance Workspace',
            $2,
            'ACTIVE',
            'Europe/Paris'
          )
        `,
        [
          workspaceId,
          `s4-003-${workspaceId.slice(0, 8)}`,
        ],
      );

      /*
       * Scénario 1 :
       * PostgreSQL a commité l'événement alors que
       * le Relay n'était pas encore actif.
       */
      const startupEventId = randomUUID();
      const startupStoryId = randomUUID();

      const startupNow = new Date();

      await insertPendingEvent(
        startupEventId,
        startupStoryId,
        randomUUID(),
        new Date(
          startupNow.getTime() - 1_000,
        ),
        new Date(
          startupNow.getTime() - 2_000,
        ),
      );

      const startupRelay =
        new RelayOutboxBatch(
          repository,
          publisher,
          {
            now: () => startupNow,
            retryDelayMs: 5_000,
          },
        );

      const startupResult =
        await startupRelay.execute({
          relayId: "startup-relay",
          batchSize: 1,
          lockDurationMs: 30_000,
        });

      assert.deepEqual(
        startupResult,
        {
          claimedCount: 1,
          publishedCount: 1,
          failedCount: 0,
        },
      );

      const startupState =
        await readOutboxState(
          startupEventId,
        );

      assert.equal(
        startupState.status,
        "PUBLISHED",
      );

      assert.equal(
        startupState.attempt_count,
        1,
      );

      assert.ok(
        startupState.published_at,
      );

      const startupJob =
        await queue.getJob(
          startupEventId,
        );

      assert.ok(startupJob);

      /*
       * Scénario 2 :
       * BullMQ accepte le job, puis le Relay plante
       * avant d'acquitter PostgreSQL.
       */
      const crashEventId = randomUUID();
      const crashStoryId = randomUUID();

      const crashNow = new Date(
        startupNow.getTime() + 10_000,
      );

      await insertPendingEvent(
        crashEventId,
        crashStoryId,
        randomUUID(),
        new Date(
          crashNow.getTime() - 1_000,
        ),
        new Date(
          crashNow.getTime() - 2_000,
        ),
      );

      const firstClaim =
        await repository.claimBatch({
          relayId: "crashed-relay",
          batchSize: 1,
          lockDurationMs: 1_000,
          now: crashNow,
        });

      assert.equal(
        firstClaim.length,
        1,
      );

      const claimedEvent =
        firstClaim[0];

      assert.ok(claimedEvent);

      assert.equal(
        claimedEvent.id,
        crashEventId,
      );

      /*
       * Publication réussie, mais absence volontaire
       * de markPublished : simulation du crash.
       */
      await publisher.publish(
        claimedEvent,
      );

      const stateAfterCrash =
        await readOutboxState(
          crashEventId,
        );

      assert.equal(
        stateAfterCrash.status,
        "PUBLISHING",
      );

      assert.equal(
        stateAfterCrash.attempt_count,
        1,
      );

      assert.equal(
        stateAfterCrash.locked_by,
        "crashed-relay",
      );

      const waitingBeforeRecovery =
        await queue.getWaitingCount();

      assert.equal(
        waitingBeforeRecovery,
        2,
      );

      /*
       * Le lease expire et un second Relay reprend
       * exactement le même événement.
       */
      const recoveryNow = new Date(
        crashNow.getTime() + 1_001,
      );

      const recoveryRelay =
        new RelayOutboxBatch(
          repository,
          publisher,
          {
            now: () => recoveryNow,
            retryDelayMs: 5_000,
          },
        );

      const recoveryResult =
        await recoveryRelay.execute({
          relayId: "recovery-relay",
          batchSize: 1,
          lockDurationMs: 30_000,
        });

      assert.deepEqual(
        recoveryResult,
        {
          claimedCount: 1,
          publishedCount: 1,
          failedCount: 0,
        },
      );

      const recoveredState =
        await readOutboxState(
          crashEventId,
        );

      assert.equal(
        recoveredState.status,
        "PUBLISHED",
      );

      assert.equal(
        recoveredState.attempt_count,
        2,
      );

      assert.equal(
        recoveredState.locked_by,
        null,
      );

      assert.equal(
        recoveredState.locked_until,
        null,
      );

      assert.ok(
        recoveredState.published_at,
      );

      /*
       * Malgré deux appels de publication pour
       * crashEventId, BullMQ ne conserve qu'un job.
       */
      const waitingAfterRecovery =
        await queue.getWaitingCount();

      assert.equal(
        waitingAfterRecovery,
        2,
      );

      const recoveredJob =
        await queue.getJob(
          crashEventId,
        );

      assert.ok(recoveredJob);

      assert.equal(
        recoveredJob.id,
        crashEventId,
      );

      assert.equal(
        recoveredJob.data.eventId,
        crashEventId,
      );
    } finally {
      await queue.obliterate({
        force: true,
      });

      await publisher.close();

      await pool.query(`
        TRUNCATE TABLE
          outbox_events,
          workspaces
        CASCADE
      `);

      await pool.end();
    }
  },
);
