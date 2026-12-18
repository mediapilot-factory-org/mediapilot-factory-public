import type {
  StoryRiskLevel,
  StoryStatus,
} from "@mediapilot/domain";

export interface CreateStoryRequest {
  workspaceId: string;
  channelProfileId: string;
  topicCandidateId?: string | null;
  title: string;
  angle: string;
  promise: string;
  whyNow: string;
  viewerValue: string;
  editorialOpportunityRef?: string | null;
  differentiationStatement?: string | null;
  audience: string;
  summary: string;
  riskLevel: StoryRiskLevel;
}

export interface ApproveStoryRequest {
  workspaceId: string;
  expectedVersion: number;
}

export interface StoryResponse {
  id: string;
  workspaceId: string;
  channelProfileId: string;
  topicCandidateId: string | null;
  title: string;
  angle: string;
  promise: string | null;
  whyNow: string | null;
  viewerValue: string | null;
  editorialOpportunityRef: string | null;
  differentiationStatement: string | null;
  audience: string;
  summary: string;
  status: StoryStatus;
  riskLevel: StoryRiskLevel;
  factsVersion: number;
  frozenStrategyVersionId: string | null;
  frozenTemplateVersionId: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: Readonly<Record<string, unknown>>;
    correlationId?: string;
  };
}
