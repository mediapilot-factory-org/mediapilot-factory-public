export interface ClaimedOutboxEvent {
  id: string;
  workspaceId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  correlationId: string;
  causationId: string | null;
  payload: Readonly<Record<string, unknown>>;
  status: "PUBLISHING";
  attemptCount: number;
  availableAt: Date;
  lockedBy: string;
  lockedUntil: Date;
  createdAt: Date;
}

export interface ClaimOutboxBatchInput {
  relayId: string;
  batchSize: number;
  lockDurationMs: number;
  now?: Date;
}

export interface MarkOutboxPublishedInput {
  eventId: string;
  relayId: string;
  publishedAt?: Date;
}

export interface MarkOutboxFailedInput {
  eventId: string;
  relayId: string;
  availableAt: Date;
}

export interface OutboxRepository {
  claimBatch(
    input: ClaimOutboxBatchInput,
  ): Promise<readonly ClaimedOutboxEvent[]>;

  markPublished(
    input: MarkOutboxPublishedInput,
  ): Promise<boolean>;

  markFailed(
    input: MarkOutboxFailedInput,
  ): Promise<boolean>;
}
