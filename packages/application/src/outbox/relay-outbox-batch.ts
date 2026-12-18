import type {
  OutboxPublisher,
} from "./outbox.publisher.js";
import type {
  OutboxRepository,
} from "./outbox.repository.js";

export interface RelayOutboxBatchInput {
  relayId: string;
  batchSize: number;
  lockDurationMs: number;
}

export interface RelayOutboxBatchResult {
  claimedCount: number;
  publishedCount: number;
  failedCount: number;
}

export interface RelayOutboxBatchOptions {
  retryDelayMs?: number;
  now?: () => Date;
}

function assertRetryDelay(
  retryDelayMs: number,
): void {
  if (
    !Number.isInteger(retryDelayMs) ||
    retryDelayMs < 1
  ) {
    throw new Error(
      "retryDelayMs must be a positive integer",
    );
  }
}

export class RelayOutboxBatch {
  private readonly retryDelayMs: number;
  private readonly now: () => Date;

  public constructor(
    private readonly repository: OutboxRepository,
    private readonly publisher: OutboxPublisher,
    options: RelayOutboxBatchOptions = {},
  ) {
    this.retryDelayMs =
      options.retryDelayMs ?? 5_000;

    assertRetryDelay(this.retryDelayMs);

    this.now =
      options.now ?? (() => new Date());
  }

  public async execute(
    input: RelayOutboxBatchInput,
  ): Promise<RelayOutboxBatchResult> {
    const claimedEvents =
      await this.repository.claimBatch({
        relayId: input.relayId,
        batchSize: input.batchSize,
        lockDurationMs: input.lockDurationMs,
        now: this.now(),
      });

    let publishedCount = 0;
    let failedCount = 0;

    for (const event of claimedEvents) {
      try {
        await this.publisher.publish(event);
      } catch (error) {
        const retryAt = new Date(
          this.now().getTime() +
            this.retryDelayMs,
        );

        const markedFailed =
          await this.repository.markFailed({
            eventId: event.id,
            relayId: input.relayId,
            availableAt: retryAt,
          });

        if (!markedFailed) {
          throw new Error(
            `Outbox event ${event.id} lost its lease ` +
              "while recording a publication failure.",
            { cause: error },
          );
        }

        failedCount += 1;
        continue;
      }

      const markedPublished =
        await this.repository.markPublished({
          eventId: event.id,
          relayId: input.relayId,
          publishedAt: this.now(),
        });

      if (!markedPublished) {
        throw new Error(
          `Outbox event ${event.id} lost its lease ` +
            "after publication.",
        );
      }

      publishedCount += 1;
    }

    return {
      claimedCount: claimedEvents.length,
      publishedCount,
      failedCount,
    };
  }
}
