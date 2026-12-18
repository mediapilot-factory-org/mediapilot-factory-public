import {
  DomainError,
} from "@mediapilot/domain";

import type {
  StoryApprovedKickoffEventV1,
  StoryApprovedKickoffReceipt,
  StoryApprovedKickoffRepository,
} from "./story-approved-kickoff.repository.js";

function assertNonBlank(
  property: string,
  value: string,
): void {
  if (value.trim() === "") {
    throw new DomainError(
      "STORY_APPROVED_KICKOFF_INVALID",
      `StoryApproved.v1 ${property} must not be blank.`,
      { property },
    );
  }
}

export function assertStoryApprovedKickoffEventV1(
  event: StoryApprovedKickoffEventV1,
): void {
  if (
    event.schemaVersion !== 1 ||
    event.eventType !== "StoryApproved.v1" ||
    event.aggregateType !== "STORY" ||
    event.payload.status !== "APPROVED"
  ) {
    throw new DomainError(
      "STORY_APPROVED_KICKOFF_INVALID",
      "The kickoff event is not a supported StoryApproved.v1 envelope.",
    );
  }

  assertNonBlank("eventId", event.eventId);
  assertNonBlank("workspaceId", event.workspaceId);
  assertNonBlank("aggregateId", event.aggregateId);
  assertNonBlank("correlationId", event.correlationId);
  assertNonBlank("payload.storyId", event.payload.storyId);
  assertNonBlank("payload.approvedBy", event.payload.approvedBy);

  if (
    event.causationId !== null &&
    event.causationId.trim() === ""
  ) {
    throw new DomainError(
      "STORY_APPROVED_KICKOFF_INVALID",
      "StoryApproved.v1 causationId must be null or non-blank.",
    );
  }

  if (event.aggregateId !== event.payload.storyId) {
    throw new DomainError(
      "STORY_APPROVED_KICKOFF_INVALID",
      "StoryApproved.v1 aggregateId must match payload.storyId.",
    );
  }

  if (
    !Number.isSafeInteger(event.payload.version) ||
    event.payload.version < 1
  ) {
    throw new DomainError(
      "STORY_APPROVED_KICKOFF_INVALID",
      "StoryApproved.v1 payload.version must be a positive safe integer.",
    );
  }

  const createdAt = new Date(event.createdAt);

  if (Number.isNaN(createdAt.getTime())) {
    throw new DomainError(
      "STORY_APPROVED_KICKOFF_INVALID",
      "StoryApproved.v1 createdAt must be a valid timestamp.",
    );
  }
}

export class ReceiveStoryApprovedKickoff {
  public constructor(
    private readonly repository:
      StoryApprovedKickoffRepository,
  ) {}

  public async execute(
    event: StoryApprovedKickoffEventV1,
  ): Promise<StoryApprovedKickoffReceipt> {
    assertStoryApprovedKickoffEventV1(event);

    return this.repository.receive(event);
  }
}
