import {
  DomainError,
  assertStoryCanBeApproved,
  type Story,
} from "@mediapilot/domain";

import type {
  ApproveStoryInput,
  StoryRepository,
} from "./story.repository.js";

export class ApproveStory {
  public constructor(
    private readonly repository: StoryRepository,
  ) {}

  public async execute(
    input: ApproveStoryInput,
  ): Promise<Story> {
    const story = await this.repository.findById(
      input.workspaceId,
      input.storyId,
    );

    if (!story) {
      throw new DomainError(
        "STORY_NOT_FOUND",
        "The Story was not found.",
        {
          storyId: input.storyId,
        },
      );
    }

    if (story.version !== input.expectedVersion) {
      throw new DomainError(
        "STORY_VERSION_CONFLICT",
        "The Story version does not match the expected version.",
        {
          expectedVersion: input.expectedVersion,
          currentVersion: story.version,
        },
      );
    }

    const evidence = await this.repository.getApprovalEvidence(
      input.workspaceId,
      input.storyId,
    );

    assertStoryCanBeApproved(story, evidence);

    return this.repository.approve(input);
  }
}
