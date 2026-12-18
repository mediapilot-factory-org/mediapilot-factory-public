import assert from "node:assert/strict";
import test from "node:test";

import type {
  StoryApprovedKickoffEventV1,
  StoryApprovedKickoffReceipt,
} from "@mediapilot/application";
import type {
  StoryApprovedV1Job,
} from "@mediapilot/contracts";

import {
  StoryApprovedKickoffProcessor,
  type StoryApprovedKickoffReceiver,
} from "../src/index.js";

class RecordingReceiver
  implements StoryApprovedKickoffReceiver {
  public readonly events:
    StoryApprovedKickoffEventV1[] = [];

  public async execute(
    event: StoryApprovedKickoffEventV1,
  ): Promise<StoryApprovedKickoffReceipt> {
    this.events.push(event);

    return {
      id: event.eventId,
      outboxEventId: event.eventId,
      workspaceId: event.workspaceId,
      channelProfileId: "71000000-0000-4000-8000-000000000006",
      storyId: event.payload.storyId,
      storyVersion: event.payload.version,
      correlationId: event.correlationId,
      approvedBy: event.payload.approvedBy,
      strategyVersionId: "71000000-0000-4000-8000-000000000007",
      templateVersionId: "71000000-0000-4000-8000-000000000008",
      receivedAt: new Date(),
    };
  }
}

function job(): StoryApprovedV1Job {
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
  };
}

test("the real consumer processor delegates StoryApproved.v1 to durable receipt", async () => {
  const receiver = new RecordingReceiver();
  const processor =
    new StoryApprovedKickoffProcessor(receiver);
  const input = job();

  await processor.process("StoryApproved.v1", input);

  assert.deepEqual(receiver.events, [input]);
});

test("the consumer processor rejects unrelated Outbox jobs", async () => {
  const receiver = new RecordingReceiver();
  const processor =
    new StoryApprovedKickoffProcessor(receiver);

  await assert.rejects(
    processor.process("OtherEvent.v1", job()),
    /Unsupported Story kickoff job name/,
  );

  assert.deepEqual(receiver.events, []);
});
