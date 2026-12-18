import assert from "node:assert/strict";
import {
  randomUUID,
} from "node:crypto";
import test from "node:test";

import type {
  ClaimedOutboxEvent,
} from "@mediapilot/application";
import {
  OUTBOX_QUEUE_NAME,
  STORY_APPROVED_V1_JOB_NAME,
  type StoryApprovedV1Job,
} from "@mediapilot/contracts";
import {
  Queue,
  type ConnectionOptions,
} from "bullmq";

import {
  BullMqOutboxPublisher,
} from "../src/index.js";

const redisTestsEnabled =
  process.env.MEDIAPILOT_REDIS_TESTS === "1";

const redisUrl = process.env.REDIS_URL;

if (redisTestsEnabled && !redisUrl) {
  throw new Error(
    "REDIS_URL is required when " +
      "MEDIAPILOT_REDIS_TESTS=1",
  );
}

const integrationTest =
  redisTestsEnabled ? test : test.skip;

function parseRedisConnection(
  value: string,
): ConnectionOptions {
  const url = new URL(value);

  if (url.protocol !== "redis:") {
    throw new Error(
      "REDIS_URL must use the redis protocol",
    );
  }

  const port =
    url.port === "" ? 6379 : Number(url.port);

  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535
  ) {
    throw new Error(
      "REDIS_URL contains an invalid port",
    );
  }

  const databaseText =
    url.pathname.replace(/^\//, "");

  const database =
    databaseText === ""
      ? 0
      : Number(databaseText);

  if (
    !Number.isInteger(database) ||
    database < 0
  ) {
    throw new Error(
      "REDIS_URL contains an invalid database",
    );
  }

  return {
    host: url.hostname,
    port,
    db: database,
    ...(url.username !== ""
      ? {
          username:
            decodeURIComponent(url.username),
        }
      : {}),
    ...(url.password !== ""
      ? {
          password:
            decodeURIComponent(url.password),
        }
      : {}),
  };
}

function createEvent(): ClaimedOutboxEvent {
  return {
    id:
      "72000000-0000-4000-8000-000000000001",
    workspaceId:
      "72000000-0000-4000-8000-000000000002",
    eventType: STORY_APPROVED_V1_JOB_NAME,
    aggregateType: "STORY",
    aggregateId:
      "72000000-0000-4000-8000-000000000003",
    correlationId:
      "72000000-0000-4000-8000-000000000004",
    causationId: null,
    payload: {
      storyId:
        "72000000-0000-4000-8000-000000000003",
      status: "APPROVED",
      version: 2,
      approvedBy:
        "72000000-0000-4000-8000-000000000005",
    },
    status: "PUBLISHING",
    attemptCount: 1,
    availableAt:
      new Date("2026-07-17T12:00:00.000Z"),
    lockedBy: "redis-integration-test",
    lockedUntil:
      new Date("2026-07-17T12:01:00.000Z"),
    createdAt:
      new Date("2026-07-17T11:59:00.000Z"),
  };
}

integrationTest(
  "Redis keeps only one BullMQ job for the same Outbox event",
  async () => {
    if (!redisUrl) {
      throw new Error("REDIS_URL is required");
    }

    const queueName =
      `${OUTBOX_QUEUE_NAME}-test-${randomUUID()}`;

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

    const event = createEvent();

    try {
      await publisher.publish(event);
      await publisher.publish(event);

      const waitingCount =
        await queue.getWaitingCount();

      assert.equal(waitingCount, 1);

      const storedJob =
        await queue.getJob(event.id);

      assert.ok(storedJob);
      assert.equal(storedJob.id, event.id);
      assert.equal(
        storedJob.name,
        STORY_APPROVED_V1_JOB_NAME,
      );

      assert.equal(
        storedJob.data.eventId,
        event.id,
      );

      assert.deepEqual(
        storedJob.data.payload,
        {
          storyId: event.aggregateId,
          status: "APPROVED",
          version: 2,
          approvedBy:
            "72000000-0000-4000-8000-000000000005",
        },
      );
    } finally {
      await queue.obliterate({
        force: true,
      });

      await publisher.close();
    }
  },
);
