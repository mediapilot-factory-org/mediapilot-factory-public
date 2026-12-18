import { DomainError } from "../errors.js";

import type { Story } from "./story.js";

export interface StoryApprovalEvidence {
  hasVerifiedPrimarySource: boolean;
  verifiedFactCount: number;
  unresolvedFactCount: number;
}

export function assertStoryCanStartResearch(story: Story): void {
  if (story.status !== "DRAFT") {
    throw new DomainError(
      "STORY_INVALID_STATE",
      "Only a draft Story can start research.",
      { currentStatus: story.status, expectedStatus: "DRAFT" },
    );
  }
}

export function assertChannelProfileAllowsStoryResearch(status: string): void {
  if (status === "BLOCKED" || status === "ARCHIVED") {
    throw new DomainError(
      "STORY_INVALID_STATE",
      "Research cannot start for a blocked or archived Channel Profile.",
      { channelProfileStatus: status },
    );
  }
}

function assertStoryEditorialEvidence(
  story: Story,
  evidence: StoryApprovalEvidence,
  purpose: "approval" | "review",
): void {
  if (story.riskLevel === "BLOCKED") {
    throw new DomainError(
      "STORY_BLOCKED",
      purpose === "approval"
        ? "A blocked Story cannot be approved."
        : "A blocked Story cannot be submitted for review.",
    );
  }

  for (const [field, value] of [
    ["promise", story.promise],
    ["whyNow", story.whyNow],
    ["viewerValue", story.viewerValue],
  ] as const) {
    if (value === null || value.trim() === "") {
      throw new DomainError(
        "STORY_INVALID_INPUT",
        purpose === "approval"
          ? `The Story field "${field}" is required for approval.`
          : `The Story field "${field}" is required for review.`,
        { field },
      );
    }
  }

  if (
    story.editorialOpportunityRef !== null &&
    (
      story.differentiationStatement === null ||
      story.differentiationStatement.trim() === ""
    )
  ) {
    throw new DomainError(
      "STORY_CONTEXT_DIFFERENTIATION_REQUIRED",
      "A Story linked to an editorial opportunity requires a Differentiation Statement.",
      { editorialOpportunityRef: story.editorialOpportunityRef },
    );
  }

  if (!evidence.hasVerifiedPrimarySource) {
    throw new DomainError(
      "STORY_MISSING_PRIMARY_SOURCE",
      "A verified primary source is required.",
    );
  }

  if (evidence.verifiedFactCount < 1) {
    throw new DomainError(
      "STORY_MISSING_VERIFIED_FACT",
      "At least one verified fact is required.",
    );
  }

  if (evidence.unresolvedFactCount > 0) {
    throw new DomainError(
      "STORY_HAS_UNRESOLVED_FACTS",
      purpose === "approval"
        ? "A Story with unresolved facts cannot be approved."
        : "A Story with unresolved facts cannot be submitted for review.",
      { unresolvedFactCount: evidence.unresolvedFactCount },
    );
  }
}

export function assertStoryCanBeMarkedReadyForReview(
  story: Story,
  evidence: StoryApprovalEvidence,
): void {
  if (story.status !== "RESEARCHING") {
    throw new DomainError(
      "STORY_INVALID_STATE",
      "Only a researching Story can be submitted for review.",
      {
        currentStatus: story.status,
        expectedStatus: "RESEARCHING",
      },
    );
  }

  assertStoryEditorialEvidence(story, evidence, "review");
}

export function assertStoryCanBeApproved(
  story: Story,
  evidence: StoryApprovalEvidence,
): void {
  if (story.status !== "READY_FOR_REVIEW") {
    throw new DomainError(
      "STORY_INVALID_STATE",
      "Only a Story ready for review can be approved.",
      {
        currentStatus: story.status,
        expectedStatus: "READY_FOR_REVIEW",
      },
    );
  }

  assertStoryEditorialEvidence(story, evidence, "approval");
}
