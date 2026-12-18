import assert from "node:assert/strict";
import test from "node:test";

import type {
  ClaimedOutboxEvent,
} from "@mediapilot/application";
import {
  STORY_APPROVED_V1_JOB_NAME,
  createStoryApprovedV1LegacyIdentity,
  type StoryApprovedV1Job,
} from "@mediapilot/contracts";
import type {
  JobsOptions,
} from "bullmq";

import {
  BullMqOutboxPublisher,
  type BullMqOutboxQueue,
} from "../src/index.js";

interface QueueAddCall {
  name: typeof STORY_APPROVED_V1_JOB_NAME;
  data: StoryApprovedV1Job;
  options: JobsOptions;
}

class FakeBullMqOutboxQueue
  implements BullMqOutboxQueue {
  public readonly addCalls: QueueAddCall[] = [];
  public closeCount = 0;

  public async add(
    name: typeof STORY_APPROVED_V1_JOB_NAME,
    data: StoryApprovedV1Job,
    options: JobsOptions,
  ): Promise<unknown> {
    this.addCalls.push({
      name,
      data,
      options,
    });

    return {
      id: options.jobId,
    };
  }

  public async close(): Promise<void> {
    this.closeCount += 1;
  }
}

function createEvent(): ClaimedOutboxEvent {
  return {
    id:
      "71000000-0000-4000-8000-000000000001",
    workspaceId:
      "71000000-0000-4000-8000-000000000002",
    eventType: "StoryApproved.v1",
    aggregateType: "STORY",
    aggregateId:
      "71000000-0000-4000-8000-000000000003",
    correlationId:
      "71000000-0000-4000-8000-000000000004",
    causationId: null,
    payload: {
      storyId:
        "71000000-0000-4000-8000-000000000003",
      status: "APPROVED",
      version: 2,
      approvedBy:
        "71000000-0000-4000-8000-000000000005",
    },
    status: "PUBLISHING",
    attemptCount: 1,
    availableAt:
      new Date("2026-07-17T11:00:00.000Z"),
    lockedBy: "scheduler-test",
    lockedUntil:
      new Date("2026-07-17T11:01:00.000Z"),
    createdAt:
      new Date("2026-07-17T10:59:00.000Z"),
  };
}

test(
  "the publisher adds a versioned BullMQ job",
  async () => {
    const queue =
      new FakeBullMqOutboxQueue();

    const publisher =
      new BullMqOutboxPublisher(queue);

    const event = createEvent();

    await publisher.publish(event);

    assert.equal(queue.addCalls.length, 1);

    assert.deepEqual(
      queue.addCalls[0],
      {
        name: STORY_APPROVED_V1_JOB_NAME,
        data: {
          schemaVersion: 1,
          eventId: event.id,
          eventType:
            STORY_APPROVED_V1_JOB_NAME,
          workspaceId: event.workspaceId,
          aggregateType: "STORY",
          aggregateId: event.aggregateId,
          correlationId:
            event.correlationId,
          causationId: null,
          createdAt:
            event.createdAt.toISOString(),
          payload: {
            storyId: event.aggregateId,
            status: "APPROVED",
            version: 2,
            approvedBy:
              "71000000-0000-4000-8000-000000000005",
          },
        },
        options: {
          jobId: event.id,
          attempts: 1,
          removeOnComplete: false,
          removeOnFail: false,
        },
      },
    );
  },
);

test(
  "the Outbox event id is the stable job id",
  async () => {
    const queue =
      new FakeBullMqOutboxQueue();

    const publisher =
      new BullMqOutboxPublisher(queue);

    const event = createEvent();

    await publisher.publish(event);
    await publisher.publish(event);

    assert.equal(queue.addCalls.length, 2);

    assert.equal(
      queue.addCalls[0]?.options.jobId,
      event.id,
    );

    assert.equal(
      queue.addCalls[1]?.options.jobId,
      event.id,
    );

    assert.deepEqual(
      createStoryApprovedV1LegacyIdentity(
        event.id,
      ),
      {
        jobId: event.id,
        idempotencyKey: event.id,
        attemptNumber: 1,
      },
    );
  },
);

test(
  "an unsupported event type is rejected",
  async () => {
    const queue =
      new FakeBullMqOutboxQueue();

    const publisher =
      new BullMqOutboxPublisher(queue);

    const event = {
      ...createEvent(),
      eventType: "UnknownEvent.v1",
    };

    await assert.rejects(
      publisher.publish(event),
      /Unsupported Outbox event type/,
    );

    assert.equal(queue.addCalls.length, 0);
  },
);

test(
  "an invalid Story payload is rejected",
  async () => {
    const queue =
      new FakeBullMqOutboxQueue();

    const publisher =
      new BullMqOutboxPublisher(queue);

    const event = {
      ...createEvent(),
      payload: {
        storyId: "wrong-story-id",
        status: "APPROVED",
        version: 2,
        approvedBy: "reviewer",
      },
    };

    await assert.rejects(
      publisher.publish(event),
      /storyId must match/,
    );

    assert.equal(queue.addCalls.length, 0);
  },
);

test(
  "closing the publisher closes its queue",
  async () => {
    const queue =
      new FakeBullMqOutboxQueue();

    const publisher =
      new BullMqOutboxPublisher(queue);

    await publisher.close();

    assert.equal(queue.closeCount, 1);
  },
);
