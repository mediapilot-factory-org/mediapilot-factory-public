import {
  DomainError,
  type Story,
} from "@mediapilot/domain";

import type {
  CreateStoryInput,
  StoryRepository,
} from "./story.repository.js";

function requireNonBlank(
  value: unknown,
  field: string,
): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0
  ) {
    throw new DomainError(
      "STORY_INVALID_INPUT",
      `The field "${field}" must not be blank.`,
      { field },
    );
  }

  return value.trim();
}

function optionalNonBlank(
  value: string | null,
  field: string,
): string | null {
  return value === null
    ? null
    : requireNonBlank(value, field);
}

export class CreateStory {
  public constructor(
    private readonly repository: StoryRepository,
  ) {}

  public async execute(
    input: CreateStoryInput,
    idempotent = false,
  ): Promise<Story> {
    return this.repository.create({
      ...input,
      title: requireNonBlank(input.title, "title"),
      angle: requireNonBlank(input.angle, "angle"),
      promise: requireNonBlank(input.promise, "promise"),
      whyNow: requireNonBlank(input.whyNow, "whyNow"),
      viewerValue: requireNonBlank(
        input.viewerValue,
        "viewerValue",
      ),
      editorialOpportunityRef: optionalNonBlank(
        input.editorialOpportunityRef,
        "editorialOpportunityRef",
      ),
      differentiationStatement: optionalNonBlank(
        input.differentiationStatement,
        "differentiationStatement",
      ),
      audience: requireNonBlank(input.audience, "audience"),
      summary: requireNonBlank(input.summary, "summary"),
    }, idempotent);
  }
}
