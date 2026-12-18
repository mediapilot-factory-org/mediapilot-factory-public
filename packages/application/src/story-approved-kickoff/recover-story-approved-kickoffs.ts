import {
  ReceiveStoryApprovedKickoff,
} from "./receive-story-approved-kickoff.js";

import type {
  StoryApprovedKickoffRepository,
} from "./story-approved-kickoff.repository.js";

export interface RecoverStoryApprovedKickoffsInput {
  readonly batchSize: number;
}

export interface StoryApprovedKickoffRecoveryFailure {
  readonly eventId: string;
  readonly error: unknown;
}

export interface RecoverStoryApprovedKickoffsResult {
  readonly selectedCount: number;
  readonly receivedCount: number;
  readonly failures:
    readonly StoryApprovedKickoffRecoveryFailure[];
}

export class RecoverStoryApprovedKickoffs {
  private readonly receiver:
    ReceiveStoryApprovedKickoff;

  public constructor(
    private readonly repository:
      StoryApprovedKickoffRepository,
  ) {
    this.receiver =
      new ReceiveStoryApprovedKickoff(repository);
  }

  public async execute(
    input: RecoverStoryApprovedKickoffsInput,
  ): Promise<RecoverStoryApprovedKickoffsResult> {
    if (
      !Number.isSafeInteger(input.batchSize) ||
      input.batchSize < 1 ||
      input.batchSize > 1000
    ) {
      throw new Error(
        "batchSize must be an integer between 1 and 1000",
      );
    }

    const events =
      await this.repository.listUnreceived(input);

    const failures:
      StoryApprovedKickoffRecoveryFailure[] = [];
    let receivedCount = 0;

    for (const event of events) {
      try {
        await this.receiver.execute(event);
        receivedCount += 1;
      } catch (error) {
        failures.push({
          eventId: event.eventId,
          error,
        });
      }
    }

    return {
      selectedCount: events.length,
      receivedCount,
      failures,
    };
  }
}
