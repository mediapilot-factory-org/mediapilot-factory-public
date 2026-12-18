import assert from "node:assert/strict";
import test from "node:test";

import type { Story, StoryApprovalEvidence } from "@mediapilot/domain";

import { ApproveStory } from "../../src/story/approve-story.js";
import type {
  ApproveStoryInput,
  CreateStoryInput,
  StoryRepository,
} from "../../src/story/story.repository.js";

const input: ApproveStoryInput = {
  storyId: "91000000-0000-4000-8000-000000000001",
  workspaceId: "91000000-0000-4000-8000-000000000002",
  approvedBy: "91000000-0000-4000-8000-000000000003",
  expectedVersion: 1,
  correlationId: "91000000-0000-4000-8000-000000000004",
};

function readyStory(overrides: Partial<Story> = {}): Story {
  const now = new Date("2026-08-21T10:00:00.000Z");
  return {
    id: input.storyId,
    workspaceId: input.workspaceId,
    channelProfileId: "91000000-0000-4000-8000-000000000005",
    topicCandidateId: null,
    title: "Story approval D1",
    angle: "Prove the exact authority freeze.",
    promise: "Deliver a sourced explanation.",
    whyNow: "The authority decision is current.",
    viewerValue: "Know exactly which authority governed the Story.",
    editorialOpportunityRef: null,
    differentiationStatement: null,
    audience: "MediaPilot operators",
    summary: "A ready Story with complete approval evidence.",
    status: "READY_FOR_REVIEW",
    riskLevel: "LOW",
    factsVersion: 1,
    frozenStrategyVersionId: null,
    frozenTemplateVersionId: null,
    approvedBy: null,
    approvedAt: null,
    createdAt: now,
    updatedAt: now,
    version: 1,
    ...overrides,
  };
}

class Repository implements StoryRepository {
  public approveCalls = 0;

  public constructor(
    public story: Story | null = readyStory(),
    public evidence: StoryApprovalEvidence = {
      hasVerifiedPrimarySource: true,
      verifiedFactCount: 1,
      unresolvedFactCount: 0,
    },
  ) {}

  public async create(_input: CreateStoryInput): Promise<Story> {
    throw new Error("Not used");
  }

  public async findById(): Promise<Story | null> {
    return this.story;
  }

  public async getApprovalEvidence(): Promise<StoryApprovalEvidence> {
    return this.evidence;
  }

  public async approve(approval: ApproveStoryInput): Promise<Story> {
    this.approveCalls += 1;
    return readyStory({
      status: "APPROVED",
      approvedBy: approval.approvedBy,
      approvedAt: new Date("2026-08-21T10:01:00.000Z"),
      frozenStrategyVersionId:
        "91000000-0000-4000-8000-000000000006",
      frozenTemplateVersionId:
        "91000000-0000-4000-8000-000000000007",
      version: 2,
    });
  }
}

test("approval returns the repository's exact durable authority freeze", async () => {
  const repository = new Repository();
  const approved = await new ApproveStory(repository).execute(input);

  assert.equal(repository.approveCalls, 1);
  assert.equal(
    approved.frozenStrategyVersionId,
    "91000000-0000-4000-8000-000000000006",
  );
  assert.equal(
    approved.frozenTemplateVersionId,
    "91000000-0000-4000-8000-000000000007",
  );
});

test("a stale expected version never reaches the approval transaction", async () => {
  const repository = new Repository(readyStory({ version: 2 }));
  await assert.rejects(
    new ApproveStory(repository).execute(input),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "STORY_VERSION_CONFLICT",
  );
  assert.equal(repository.approveCalls, 0);
});

test("invalid approval evidence never reaches the approval transaction", async () => {
  const repository = new Repository(readyStory(), {
    hasVerifiedPrimarySource: false,
    verifiedFactCount: 1,
    unresolvedFactCount: 0,
  });
  await assert.rejects(
    new ApproveStory(repository).execute(input),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "STORY_MISSING_PRIMARY_SOURCE",
  );
  assert.equal(repository.approveCalls, 0);
});
