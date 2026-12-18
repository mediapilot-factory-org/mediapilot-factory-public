import assert from "node:assert/strict";
import test from "node:test";

import {
  RelayOutboxBatch,
  type ClaimedOutboxEvent,
  type ClaimOutboxBatchInput,
  type MarkOutboxFailedInput,
  type MarkOutboxPublishedInput,
  type OutboxPublisher,
  type OutboxRepository,
} from "../../src/index.js";

function createEvent(
  id: string,
): ClaimedOutboxEvent {
  return {
    id,
    workspaceId:
      "61000000-0000-4000-8000-000000000001",
    eventType: "StoryApproved.v1",
    aggregateType: "STORY",
    aggregateId:
      "61000000-0000-4000-8000-000000000002",
    correlationId:
      "61000000-0000-4000-8000-000000000003",
    causationId: null,
    payload: {
      storyId:
        "61000000-0000-4000-8000-000000000002",
      status: "APPROVED",
      version: 2,
      approvedBy:
        "61000000-0000-4000-8000-000000000004",
    },
    status: "PUBLISHING",
    attemptCount: 1,
    availableAt:
      new Date("2026-07-17T10:00:00.000Z"),
    lockedBy: "relay-a",
    lockedUntil:
      new Date("2026-07-17T10:01:00.000Z"),
    createdAt:
      new Date("2026-07-17T09:59:00.000Z"),
  };
}

class FakeOutboxRepository
  implements OutboxRepository {
  public claimedEvents:
    readonly ClaimedOutboxEvent[] = [];

  public readonly claimInputs:
    ClaimOutboxBatchInput[] = [];

  public readonly publishedInputs:
    MarkOutboxPublishedInput[] = [];

  public readonly failedInputs:
    MarkOutboxFailedInput[] = [];

  public markPublishedResult = true;
  public markFailedResult = true;

  public async claimBatch(
    input: ClaimOutboxBatchInput,
  ): Promise<readonly ClaimedOutboxEvent[]> {
    this.claimInputs.push(input);
    return this.claimedEvents;
  }

  public async markPublished(
    input: MarkOutboxPublishedInput,
  ): Promise<boolean> {
    this.publishedInputs.push(input);
    return this.markPublishedResult;
  }

  public async markFailed(
    input: MarkOutboxFailedInput,
  ): Promise<boolean> {
    this.failedInputs.push(input);
    return this.markFailedResult;
  }
}

class FakeOutboxPublisher
  implements OutboxPublisher {
  public readonly publishedEvents:
    ClaimedOutboxEvent[] = [];

  public failingEventId: string | null = null;

  public async publish(
    event: ClaimedOutboxEvent,
  ): Promise<void> {
    if (event.id === this.failingEventId) {
      throw new Error("Injected publication failure");
    }

    this.publishedEvents.push(event);
  }
}

test(
  "the Relay publishes and acknowledges a claimed event",
  async () => {
    const now =
      new Date("2026-07-17T10:10:00.000Z");
    const event = createEvent(
      "62000000-0000-4000-8000-000000000001",
    );

    const repository =
      new FakeOutboxRepository();
    repository.claimedEvents = [event];

    const publisher =
      new FakeOutboxPublisher();

    const relay = new RelayOutboxBatch(
      repository,
      publisher,
      {
        now: () => now,
      },
    );

    const result = await relay.execute({
      relayId: "relay-a",
      batchSize: 10,
      lockDurationMs: 60_000,
    });

    assert.deepEqual(result, {
      claimedCount: 1,
      publishedCount: 1,
      failedCount: 0,
    });

    assert.deepEqual(
      publisher.publishedEvents,
      [event],
    );

    assert.deepEqual(
      repository.publishedInputs,
      [
        {
          eventId: event.id,
          relayId: "relay-a",
          publishedAt: now,
        },
      ],
    );

    assert.equal(
      repository.failedInputs.length,
      0,
    );
  },
);

test(
  "a publication failure schedules the event for retry",
  async () => {
    const now =
      new Date("2026-07-17T10:20:00.000Z");
    const event = createEvent(
      "63000000-0000-4000-8000-000000000001",
    );

    const repository =
      new FakeOutboxRepository();
    repository.claimedEvents = [event];

    const publisher =
      new FakeOutboxPublisher();
    publisher.failingEventId = event.id;

    const relay = new RelayOutboxBatch(
      repository,
      publisher,
      {
        now: () => now,
        retryDelayMs: 30_000,
      },
    );

    const result = await relay.execute({
      relayId: "relay-a",
      batchSize: 10,
      lockDurationMs: 60_000,
    });

    assert.deepEqual(result, {
      claimedCount: 1,
      publishedCount: 0,
      failedCount: 1,
    });

    assert.deepEqual(
      repository.failedInputs,
      [
        {
          eventId: event.id,
          relayId: "relay-a",
          availableAt:
            new Date(
              "2026-07-17T10:20:30.000Z",
            ),
        },
      ],
    );

    assert.equal(
      repository.publishedInputs.length,
      0,
    );
  },
);

test(
  "an empty batch performs no publication",
  async () => {
    const repository =
      new FakeOutboxRepository();
    const publisher =
      new FakeOutboxPublisher();

    const relay = new RelayOutboxBatch(
      repository,
      publisher,
    );

    const result = await relay.execute({
      relayId: "relay-a",
      batchSize: 10,
      lockDurationMs: 60_000,
    });

    assert.deepEqual(result, {
      claimedCount: 0,
      publishedCount: 0,
      failedCount: 0,
    });

    assert.equal(
      publisher.publishedEvents.length,
      0,
    );
  },
);

test(
  "lease loss after publication is surfaced",
  async () => {
    const event = createEvent(
      "64000000-0000-4000-8000-000000000001",
    );

    const repository =
      new FakeOutboxRepository();
    repository.claimedEvents = [event];
    repository.markPublishedResult = false;

    const publisher =
      new FakeOutboxPublisher();

    const relay = new RelayOutboxBatch(
      repository,
      publisher,
    );

    await assert.rejects(
      relay.execute({
        relayId: "relay-a",
        batchSize: 10,
        lockDurationMs: 60_000,
      }),
      /lost its lease after publication/,
    );

    assert.equal(
      publisher.publishedEvents.length,
      1,
    );

    assert.equal(
      repository.failedInputs.length,
      0,
    );
  },
);

test(
  "lease loss while recording failure is surfaced",
  async () => {
    const event = createEvent(
      "65000000-0000-4000-8000-000000000001",
    );

    const repository =
      new FakeOutboxRepository();
    repository.claimedEvents = [event];
    repository.markFailedResult = false;

    const publisher =
      new FakeOutboxPublisher();
    publisher.failingEventId = event.id;

    const relay = new RelayOutboxBatch(
      repository,
      publisher,
    );

    await assert.rejects(
      relay.execute({
        relayId: "relay-a",
        batchSize: 10,
        lockDurationMs: 60_000,
      }),
      /lost its lease while recording/,
    );
  },
);
