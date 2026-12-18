export const OUTBOX_QUEUE_NAME =
  "mediapilot-outbox";

export const STORY_APPROVED_V1_JOB_NAME =
  "StoryApproved.v1";

export interface StoryApprovedV1LegacyIdentity {
  jobId: string;
  idempotencyKey: string;
  attemptNumber: 1;
}

export function createStoryApprovedV1LegacyIdentity(
  eventId: string,
): StoryApprovedV1LegacyIdentity {
  if (eventId.trim() === "") {
    throw new Error("eventId must not be blank");
  }

  return {
    jobId: eventId,
    idempotencyKey: eventId,
    attemptNumber: 1,
  };
}

export interface OutboxJobEnvelopeV1<
  TEventType extends string,
  TAggregateType extends string,
  TPayload,
> {
  schemaVersion: 1;
  eventId: string;
  eventType: TEventType;
  workspaceId: string;
  aggregateType: TAggregateType;
  aggregateId: string;
  correlationId: string;
  causationId: string | null;
  createdAt: string;
  payload: TPayload;
}

export interface StoryApprovedV1Payload {
  storyId: string;
  status: "APPROVED";
  version: number;
  approvedBy: string;
}

export type StoryApprovedV1Job =
  OutboxJobEnvelopeV1<
    typeof STORY_APPROVED_V1_JOB_NAME,
    "STORY",
    StoryApprovedV1Payload
  >;
