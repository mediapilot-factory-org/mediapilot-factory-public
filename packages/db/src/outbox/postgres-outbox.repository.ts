import type {
  ClaimedOutboxEvent,
  ClaimOutboxBatchInput,
  MarkOutboxFailedInput,
  MarkOutboxPublishedInput,
  OutboxRepository,
} from "@mediapilot/application";
import type {
  Pool,
  QueryResultRow,
} from "pg";

interface OutboxEventRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  correlation_id: string;
  causation_id: string | null;
  payload: Record<string, unknown>;
  status: "PUBLISHING";
  attempt_count: number;
  available_at: Date;
  locked_by: string;
  locked_until: Date;
  published_at: null;
  created_at: Date;
}

function mapOutboxEvent(
  row: OutboxEventRow,
): ClaimedOutboxEvent {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    eventType: row.event_type,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    correlationId: row.correlation_id,
    causationId: row.causation_id,
    payload: row.payload,
    status: row.status,
    attemptCount: row.attempt_count,
    availableAt: row.available_at,
    lockedBy: row.locked_by,
    lockedUntil: row.locked_until,
    createdAt: row.created_at,
  };
}

function assertRelayId(relayId: string): void {
  if (relayId.trim() === "") {
    throw new Error("relayId must not be blank");
  }
}

function assertBatchSize(batchSize: number): void {
  if (
    !Number.isInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > 1000
  ) {
    throw new Error(
      "batchSize must be an integer between 1 and 1000",
    );
  }
}

function assertLockDuration(
  lockDurationMs: number,
): void {
  if (
    !Number.isInteger(lockDurationMs) ||
    lockDurationMs < 1
  ) {
    throw new Error(
      "lockDurationMs must be a positive integer",
    );
  }
}

export class PostgresOutboxRepository
  implements OutboxRepository {
  public constructor(
    private readonly pool: Pool,
  ) {}

  public async claimBatch(
    input: ClaimOutboxBatchInput,
  ): Promise<readonly ClaimedOutboxEvent[]> {
    assertRelayId(input.relayId);
    assertBatchSize(input.batchSize);
    assertLockDuration(input.lockDurationMs);

    const now = input.now ?? new Date();
    const lockedUntil = new Date(
      now.getTime() + input.lockDurationMs,
    );

    const result =
      await this.pool.query<OutboxEventRow>(
        `
          WITH candidates AS (
            SELECT id
            FROM outbox_events
            WHERE (
              status IN ('PENDING', 'FAILED')
              AND available_at <= $3
            )
            OR (
              status = 'PUBLISHING'
              AND locked_until <= $3
            )
            ORDER BY
              available_at ASC,
              created_at ASC,
              id ASC
            FOR UPDATE SKIP LOCKED
            LIMIT $2
          )
          UPDATE outbox_events AS event
          SET
            status = 'PUBLISHING',
            attempt_count =
              event.attempt_count + 1,
            locked_by = $1,
            locked_until = $4,
            published_at = NULL
          FROM candidates
          WHERE event.id = candidates.id
          RETURNING event.*
        `,
        [
          input.relayId,
          input.batchSize,
          now,
          lockedUntil,
        ],
      );

    return result.rows.map(mapOutboxEvent);
  }

  public async markPublished(
    input: MarkOutboxPublishedInput,
  ): Promise<boolean> {
    assertRelayId(input.relayId);

    const publishedAt =
      input.publishedAt ?? new Date();

    const result = await this.pool.query(
      `
        UPDATE outbox_events
        SET
          status = 'PUBLISHED',
          locked_by = NULL,
          locked_until = NULL,
          published_at = $3
        WHERE id = $1
          AND status = 'PUBLISHING'
          AND locked_by = $2
        RETURNING id
      `,
      [
        input.eventId,
        input.relayId,
        publishedAt,
      ],
    );

    return result.rowCount === 1;
  }

  public async markFailed(
    input: MarkOutboxFailedInput,
  ): Promise<boolean> {
    assertRelayId(input.relayId);

    const result = await this.pool.query(
      `
        UPDATE outbox_events
        SET
          status = 'FAILED',
          locked_by = NULL,
          locked_until = NULL,
          published_at = NULL,
          available_at = $3
        WHERE id = $1
          AND status = 'PUBLISHING'
          AND locked_by = $2
        RETURNING id
      `,
      [
        input.eventId,
        input.relayId,
        input.availableAt,
      ],
    );

    return result.rowCount === 1;
  }
}
