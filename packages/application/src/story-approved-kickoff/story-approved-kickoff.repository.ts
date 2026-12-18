export interface StoryApprovedKickoffEventV1 {
  readonly schemaVersion: 1;
  readonly eventId: string;
  readonly eventType: "StoryApproved.v1";
  readonly workspaceId: string;
  readonly aggregateType: "STORY";
  readonly aggregateId: string;
  readonly correlationId: string;
  readonly causationId: string | null;
  readonly createdAt: string;
  readonly payload: {
    readonly storyId: string;
    readonly status: "APPROVED";
    readonly version: number;
    readonly approvedBy: string;
  };
}

export interface StoryApprovedKickoffReceipt {
  readonly id: string;
  readonly outboxEventId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly storyId: string;
  readonly storyVersion: number;
  readonly correlationId: string;
  readonly approvedBy: string;
  readonly strategyVersionId: string;
  readonly templateVersionId: string;
  readonly receivedAt: Date;
}

export interface ListUnreceivedStoryApprovedInput {
  readonly batchSize: number;
}

export interface StoryApprovedKickoffRepository {
  receive(
    event: StoryApprovedKickoffEventV1,
  ): Promise<StoryApprovedKickoffReceipt>;

  listUnreceived(
    input: ListUnreceivedStoryApprovedInput,
  ): Promise<readonly StoryApprovedKickoffEventV1[]>;
}
