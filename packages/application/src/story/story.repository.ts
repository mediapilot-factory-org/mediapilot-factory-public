import type {
  Story,
  StoryApprovalEvidence,
  StoryRiskLevel,
} from "@mediapilot/domain";

export interface CreateStoryInput {
  id: string;
  workspaceId: string;
  channelProfileId: string;
  topicCandidateId: string | null;
  title: string;
  angle: string;
  promise: string;
  whyNow: string;
  viewerValue: string;
  editorialOpportunityRef: string | null;
  differentiationStatement: string | null;
  audience: string;
  summary: string;
  riskLevel: StoryRiskLevel;
}

export interface ApproveStoryInput {
  storyId: string;
  workspaceId: string;
  approvedBy: string;
  expectedVersion: number;
  correlationId: string;
}

export interface StoryRepository {
  create(input: CreateStoryInput, idempotent?: boolean): Promise<Story>;

  findById(
    workspaceId: string,
    storyId: string,
  ): Promise<Story | null>;

  getApprovalEvidence(
    workspaceId: string,
    storyId: string,
  ): Promise<StoryApprovalEvidence>;

  approve(
    input: ApproveStoryInput,
  ): Promise<Story>;
}
