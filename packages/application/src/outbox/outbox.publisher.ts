import type {
  ClaimedOutboxEvent,
} from "./outbox.repository.js";

export interface OutboxPublisher {
  publish(
    event: ClaimedOutboxEvent,
  ): Promise<void>;
}
