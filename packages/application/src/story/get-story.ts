import {
  DomainError,
  type Story,
} from "@mediapilot/domain";

import type { StoryRepository } from "./story.repository.js";

export interface GetStoryInput {
  workspaceId: string;
  storyId: string;
}

export class GetStory {
  public constructor(
    private readonly repository: StoryRepository,
  ) {}

  public async execute(
    input: GetStoryInput,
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

    return story;
  }
}
