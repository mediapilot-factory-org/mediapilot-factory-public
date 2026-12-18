import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
} from "@mediapilot/domain";

import {
  ReceiveStoryApprovedKickoff,
  RecoverStoryApprovedKickoffs,
  type ListUnreceivedStoryApprovedInput,
  type StoryApprovedKickoffEventV1,
  type StoryApprovedKickoffReceipt,
  type StoryApprovedKickoffRepository,
} from "../../src/index.js";

function event(
  overrides: Partial<StoryApprovedKickoffEventV1> = {},
): StoryApprovedKickoffEventV1 {
  return {
    schemaVersion: 1,
    eventId: "71000000-0000-4000-8000-000000000001",
    eventType: "StoryApproved.v1",
    workspaceId: "71000000-0000-4000-8000-000000000002",
    aggregateType: "STORY",
    aggregateId: "71000000-0000-4000-8000-000000000003",
    correlationId: "71000000-0000-4000-8000-000000000004",
    causationId: null,
    createdAt: "2026-08-21T10:00:00.000Z",
    payload: {
      storyId: "71000000-0000-4000-8000-000000000003",
      status: "APPROVED",
      version: 2,
      approvedBy: "71000000-0000-4000-8000-000000000005",
    },
    ...overrides,
  };
}

function receipt(
  input: StoryApprovedKickoffEventV1,
): StoryApprovedKickoffReceipt {
  return {
    id: input.eventId,
    outboxEventId: input.eventId,
    workspaceId: input.workspaceId,
    channelProfileId: "71000000-0000-4000-8000-000000000006",
    storyId: input.payload.storyId,
    storyVersion: input.payload.version,
    correlationId: input.correlationId,
    approvedBy: input.payload.approvedBy,
    strategyVersionId: "71000000-0000-4000-8000-000000000007",
    templateVersionId: "71000000-0000-4000-8000-000000000008",
    receivedAt: new Date("2026-08-21T10:00:01.000Z"),
  };
}

class InMemoryKickoffRepository
  implements StoryApprovedKickoffRepository {
  public readonly received: StoryApprovedKickoffEventV1[] = [];
  public unreceived: StoryApprovedKickoffEventV1[] = [];
  public failEventId: string | null = null;
  public listInputs: ListUnreceivedStoryApprovedInput[] = [];

  public async receive(
    input: StoryApprovedKickoffEventV1,
  ): Promise<StoryApprovedKickoffReceipt> {
    this.received.push(input);

    if (input.eventId === this.failEventId) {
      throw new Error("durable receive failed");
    }

    return receipt(input);
  }

  public async listUnreceived(
    input: ListUnreceivedStoryApprovedInput,
  ): Promise<readonly StoryApprovedKickoffEventV1[]> {
    this.listInputs.push(input);
    return this.unreceived.slice(0, input.batchSize);
  }
}

test("a valid StoryApproved.v1 event reaches the durable repository", async () => {
  const repository = new InMemoryKickoffRepository();
  const receiver = new ReceiveStoryApprovedKickoff(repository);
  const input = event();

  const result = await receiver.execute(input);

  assert.deepEqual(repository.received, [input]);
  assert.deepEqual(result, receipt(input));
});

test("an envelope mismatch fails closed before persistence", async () => {
  const repository = new InMemoryKickoffRepository();
  const receiver = new ReceiveStoryApprovedKickoff(repository);
  const input = event({
    aggregateId: "71000000-0000-4000-8000-000000000099",
  });

  await assert.rejects(
    receiver.execute(input),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(
        error.code,
        "STORY_APPROVED_KICKOFF_INVALID",
      );
      return true;
    },
  );

  assert.deepEqual(repository.received, []);
});

test("PostgreSQL recovery receives every selected event and reports poison events", async () => {
  const repository = new InMemoryKickoffRepository();
  const first = event();
  const second = event({
    eventId: "71000000-0000-4000-8000-000000000009",
  });
  repository.unreceived = [first, second];
  repository.failEventId = second.eventId;

  const recovery =
    new RecoverStoryApprovedKickoffs(repository);

  const result = await recovery.execute({ batchSize: 10 });

  assert.deepEqual(repository.listInputs, [{ batchSize: 10 }]);
  assert.deepEqual(repository.received, [first, second]);
  assert.equal(result.selectedCount, 2);
  assert.equal(result.receivedCount, 1);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0]?.eventId, second.eventId);
  assert.match(
    String(result.failures[0]?.error),
    /durable receive failed/,
  );
});
