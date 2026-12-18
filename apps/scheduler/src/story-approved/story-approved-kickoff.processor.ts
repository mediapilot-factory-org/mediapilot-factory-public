import type {
  StoryApprovedKickoffEventV1,
  StoryApprovedKickoffReceipt,
} from "@mediapilot/application";
import {
  STORY_APPROVED_V1_JOB_NAME,
  type StoryApprovedV1Job,
} from "@mediapilot/contracts";

export interface StoryApprovedKickoffReceiver {
  execute(
    event: StoryApprovedKickoffEventV1,
  ): Promise<StoryApprovedKickoffReceipt>;
}

export class StoryApprovedKickoffProcessor {
  public constructor(
    private readonly receiver:
      StoryApprovedKickoffReceiver,
  ) {}

  public async process(
    name: string,
    data: StoryApprovedV1Job,
  ): Promise<void> {
    if (name !== STORY_APPROVED_V1_JOB_NAME) {
      throw new Error(
        `Unsupported Story kickoff job name: ${name}`,
      );
    }

    await this.receiver.execute(data);
  }
}
