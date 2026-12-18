import type {
  ClaimedOutboxEvent,
  OutboxPublisher,
} from "@mediapilot/application";
import {
  STORY_APPROVED_V1_JOB_NAME,
  createStoryApprovedV1LegacyIdentity,
  type StoryApprovedV1Job,
} from "@mediapilot/contracts";
import type {
  JobsOptions,
} from "bullmq";

export interface BullMqOutboxQueue {
  add(
    name: typeof STORY_APPROVED_V1_JOB_NAME,
    data: StoryApprovedV1Job,
    options: JobsOptions,
  ): Promise<unknown>;

  close(): Promise<void>;
}

function readRequiredString(
  payload: Readonly<Record<string, unknown>>,
  property: string,
): string {
  const value = payload[property];

  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(
      `Outbox payload property ${property} ` +
        "must be a non-blank string.",
    );
  }

  return value;
}

function readRequiredVersion(
  payload: Readonly<Record<string, unknown>>,
): number {
  const value = payload.version;

  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1
  ) {
    throw new Error(
      "Outbox payload property version " +
        "must be a positive integer.",
    );
  }

  return value;
}

function toStoryApprovedV1Job(
  event: ClaimedOutboxEvent,
): StoryApprovedV1Job {
  if (
    event.eventType !==
    STORY_APPROVED_V1_JOB_NAME
  ) {
    throw new Error(
      `Unsupported Outbox event type: ${event.eventType}`,
    );
  }

  if (event.aggregateType !== "STORY") {
    throw new Error(
      "StoryApproved.v1 requires the STORY " +
        "aggregate type.",
    );
  }

  const storyId = readRequiredString(
    event.payload,
    "storyId",
  );

  if (storyId !== event.aggregateId) {
    throw new Error(
      "StoryApproved.v1 storyId must match " +
        "the Outbox aggregateId.",
    );
  }

  if (event.payload.status !== "APPROVED") {
    throw new Error(
      "StoryApproved.v1 status must be APPROVED.",
    );
  }

  return {
    schemaVersion: 1,
    eventId: event.id,
    eventType: STORY_APPROVED_V1_JOB_NAME,
    workspaceId: event.workspaceId,
    aggregateType: "STORY",
    aggregateId: event.aggregateId,
    correlationId: event.correlationId,
    causationId: event.causationId,
    createdAt: event.createdAt.toISOString(),
    payload: {
      storyId,
      status: "APPROVED",
      version: readRequiredVersion(
        event.payload,
      ),
      approvedBy: readRequiredString(
        event.payload,
        "approvedBy",
      ),
    },
  };
}

export class BullMqOutboxPublisher
  implements OutboxPublisher {
  public constructor(
    private readonly queue: BullMqOutboxQueue,
  ) {}

  public async publish(
    event: ClaimedOutboxEvent,
  ): Promise<void> {
    const job = toStoryApprovedV1Job(event);
    const identity =
      createStoryApprovedV1LegacyIdentity(
        event.id,
      );

    await this.queue.add(
      STORY_APPROVED_V1_JOB_NAME,
      job,
      {
        jobId: identity.jobId,
        attempts: 1,
        removeOnComplete: false,
        removeOnFail: false,
      },
    );
  }

  public async close(): Promise<void> {
    await this.queue.close();
  }
}
