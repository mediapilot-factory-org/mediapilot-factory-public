import type {
  ListUnreceivedStoryApprovedInput,
  StoryApprovedKickoffEventV1,
  StoryApprovedKickoffReceipt,
  StoryApprovedKickoffRepository,
} from "@mediapilot/application";
import {
  DomainError,
} from "@mediapilot/domain";
import type {
  Pool,
  PoolClient,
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
  created_at: Date;
}

interface ApprovedStoryRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  channel_profile_id: string;
  status: string;
  version: number;
  approved_by: string | null;
  frozen_strategy_version_id: string | null;
  frozen_template_version_id: string | null;
}

interface KickoffReceiptRow extends QueryResultRow {
  id: string;
  outbox_event_id: string;
  workspace_id: string;
  channel_profile_id: string;
  story_id: string;
  story_version: number;
  correlation_id: string;
  approved_by: string;
  strategy_version_id: string;
  template_version_id: string;
  received_at: Date;
}

interface UnreceivedOutboxRow
  extends OutboxEventRow {}

function invalid(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new DomainError(
    "STORY_APPROVED_KICKOFF_INVALID",
    message,
    details,
  );
}

function conflict(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new DomainError(
    "STORY_APPROVED_KICKOFF_CONFLICT",
    message,
    details,
  );
}

function mapReceipt(
  row: KickoffReceiptRow,
): StoryApprovedKickoffReceipt {
  return {
    id: row.id,
    outboxEventId: row.outbox_event_id,
    workspaceId: row.workspace_id,
    channelProfileId: row.channel_profile_id,
    storyId: row.story_id,
    storyVersion: row.story_version,
    correlationId: row.correlation_id,
    approvedBy: row.approved_by,
    strategyVersionId: row.strategy_version_id,
    templateVersionId: row.template_version_id,
    receivedAt: row.received_at,
  };
}

function mapOutboxEvent(
  row: OutboxEventRow,
): StoryApprovedKickoffEventV1 {
  const payload = row.payload;

  if (
    payload.status !== "APPROVED" ||
    typeof payload.storyId !== "string" ||
    typeof payload.version !== "number" ||
    typeof payload.approvedBy !== "string"
  ) {
    return invalid(
      "The durable StoryApproved.v1 Outbox payload is invalid.",
      { eventId: row.id },
    );
  }

  if (
    row.event_type !== "StoryApproved.v1" ||
    row.aggregate_type !== "STORY"
  ) {
    return invalid(
      "The durable Outbox record is not StoryApproved.v1.",
      { eventId: row.id },
    );
  }

  return {
    schemaVersion: 1,
    eventId: row.id,
    eventType: "StoryApproved.v1",
    workspaceId: row.workspace_id,
    aggregateType: "STORY",
    aggregateId: row.aggregate_id,
    correlationId: row.correlation_id,
    causationId: row.causation_id,
    createdAt: row.created_at.toISOString(),
    payload: {
      storyId: payload.storyId,
      status: "APPROVED",
      version: payload.version,
      approvedBy: payload.approvedBy,
    },
  };
}

function assertEnvelopeMatchesOutbox(
  event: StoryApprovedKickoffEventV1,
  row: OutboxEventRow,
): void {
  const durableEvent = mapOutboxEvent(row);

  if (
    durableEvent.eventId !== event.eventId ||
    durableEvent.workspaceId !== event.workspaceId ||
    durableEvent.aggregateId !== event.aggregateId ||
    durableEvent.correlationId !== event.correlationId ||
    durableEvent.causationId !== event.causationId ||
    durableEvent.createdAt !== event.createdAt ||
    durableEvent.payload.storyId !== event.payload.storyId ||
    durableEvent.payload.status !== event.payload.status ||
    durableEvent.payload.version !== event.payload.version ||
    durableEvent.payload.approvedBy !== event.payload.approvedBy
  ) {
    return conflict(
      "The delivered StoryApproved.v1 job does not match its durable Outbox event.",
      { eventId: event.eventId },
    );
  }
}

function assertStoryMatchesEvent(
  event: StoryApprovedKickoffEventV1,
  story: ApprovedStoryRow,
): asserts story is ApprovedStoryRow & {
  approved_by: string;
  frozen_strategy_version_id: string;
  frozen_template_version_id: string;
} {
  if (
    story.id !== event.payload.storyId ||
    story.workspace_id !== event.workspaceId ||
    story.status !== "APPROVED" ||
    story.version !== event.payload.version ||
    story.approved_by !== event.payload.approvedBy
  ) {
    return conflict(
      "StoryApproved.v1 does not match the current immutable approved Story.",
      {
        eventId: event.eventId,
        storyId: event.payload.storyId,
      },
    );
  }

  if (
    story.frozen_strategy_version_id === null ||
    story.frozen_template_version_id === null
  ) {
    return invalid(
      "The approved Story is missing its frozen StrategyVersion or TemplateVersion.",
      {
        eventId: event.eventId,
        storyId: event.payload.storyId,
      },
    );
  }
}

function assertReceiptMatchesStory(
  receipt: KickoffReceiptRow,
  story: ApprovedStoryRow & {
    approved_by: string;
    frozen_strategy_version_id: string;
    frozen_template_version_id: string;
  },
  event: StoryApprovedKickoffEventV1,
): void {
  if (
    receipt.workspace_id !== story.workspace_id ||
    receipt.channel_profile_id !== story.channel_profile_id ||
    receipt.story_id !== story.id ||
    receipt.story_version !== story.version ||
    receipt.correlation_id !== event.correlationId ||
    receipt.approved_by !== story.approved_by ||
    receipt.strategy_version_id !==
      story.frozen_strategy_version_id ||
    receipt.template_version_id !==
      story.frozen_template_version_id
  ) {
    return conflict(
      "The logical Story approval already has a different durable kickoff receipt.",
      {
        eventId: event.eventId,
        receiptId: receipt.id,
      },
    );
  }
}

async function rollbackQuietly(
  client: PoolClient,
): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the transaction failure that caused the rollback.
  }
}

export class PostgresStoryApprovedKickoffRepository
  implements StoryApprovedKickoffRepository {
  public constructor(
    private readonly pool: Pool,
  ) {}

  public async receive(
    event: StoryApprovedKickoffEventV1,
  ): Promise<StoryApprovedKickoffReceipt> {
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const outboxResult =
        await client.query<OutboxEventRow>(
          `
            SELECT
              id,
              workspace_id,
              event_type,
              aggregate_type,
              aggregate_id,
              correlation_id,
              causation_id,
              payload,
              created_at
            FROM outbox_events
            WHERE id = $1
            FOR UPDATE
          `,
          [event.eventId],
        );

      const outbox = outboxResult.rows[0];

      if (!outbox) {
        return invalid(
          "StoryApproved.v1 has no durable Outbox authority.",
          { eventId: event.eventId },
        );
      }

      assertEnvelopeMatchesOutbox(event, outbox);

      const storyResult =
        await client.query<ApprovedStoryRow>(
          `
            SELECT
              id,
              workspace_id,
              channel_profile_id,
              status,
              version,
              approved_by,
              frozen_strategy_version_id,
              frozen_template_version_id
            FROM stories
            WHERE id = $1
              AND workspace_id = $2
            FOR SHARE
          `,
          [event.payload.storyId, event.workspaceId],
        );

      const story = storyResult.rows[0];

      if (!story) {
        return invalid(
          "StoryApproved.v1 references no Story in its Workspace.",
          {
            eventId: event.eventId,
            storyId: event.payload.storyId,
          },
        );
      }

      assertStoryMatchesEvent(event, story);

      await client.query(
        `
          INSERT INTO story_approved_kickoff_receipts (
            id,
            outbox_event_id,
            workspace_id,
            channel_profile_id,
            story_id,
            story_version,
            correlation_id,
            approved_by,
            strategy_version_id,
            template_version_id
          )
          VALUES (
            $1, $1, $2, $3, $4,
            $5, $6, $7, $8, $9
          )
          ON CONFLICT (workspace_id, story_id, story_version)
          WHERE previous_kickoff_receipt_id IS NULL
          DO NOTHING
        `,
        [
          event.eventId,
          story.workspace_id,
          story.channel_profile_id,
          story.id,
          story.version,
          event.correlationId,
          story.approved_by,
          story.frozen_strategy_version_id,
          story.frozen_template_version_id,
        ],
      );

      const receiptResult =
        await client.query<KickoffReceiptRow>(
          `
            SELECT *
            FROM story_approved_kickoff_receipts
            WHERE workspace_id = $1
              AND story_id = $2
              AND story_version = $3
              AND previous_kickoff_receipt_id IS NULL
            FOR SHARE
          `,
          [
            story.workspace_id,
            story.id,
            story.version,
          ],
        );

      const receipt = receiptResult.rows[0];

      if (!receipt) {
        throw new Error(
          `Kickoff receipt for Story ${story.id} was not persisted.`,
        );
      }

      assertReceiptMatchesStory(
        receipt,
        story,
        event,
      );

      await client.query("COMMIT");

      return mapReceipt(receipt);
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async listUnreceived(
    input: ListUnreceivedStoryApprovedInput,
  ): Promise<readonly StoryApprovedKickoffEventV1[]> {
    const result =
      await this.pool.query<UnreceivedOutboxRow>(
        `
          SELECT
            event.id,
            event.workspace_id,
            event.event_type,
            event.aggregate_type,
            event.aggregate_id,
            event.correlation_id,
            event.causation_id,
            event.payload,
            event.created_at
          FROM outbox_events AS event
          WHERE event.event_type = 'StoryApproved.v1'
            AND event.aggregate_type = 'STORY'
            AND NOT EXISTS (
              SELECT 1
              FROM story_approved_kickoff_receipts AS receipt
              WHERE receipt.workspace_id = event.workspace_id
                AND receipt.story_id = event.aggregate_id
                AND receipt.previous_kickoff_receipt_id IS NULL
                AND receipt.story_version =
                  CASE
                    WHEN jsonb_typeof(event.payload -> 'version') = 'number'
                    THEN (event.payload ->> 'version')::integer
                    ELSE -1
                  END
            )
          ORDER BY event.created_at, event.id
          LIMIT $1
        `,
        [input.batchSize],
      );

    return result.rows.map(mapOutboxEvent);
  }
}
