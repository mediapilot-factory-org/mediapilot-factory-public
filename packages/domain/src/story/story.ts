export const storyStatuses = [
  "DRAFT",
  "RESEARCHING",
  "READY_FOR_REVIEW",
  "APPROVED",
  "REJECTED",
  "ARCHIVED",
] as const;

export type StoryStatus = (typeof storyStatuses)[number];

export const storyRiskLevels = [
  "LOW",
  "MEDIUM",
  "HIGH",
  "BLOCKED",
] as const;

export type StoryRiskLevel = (typeof storyRiskLevels)[number];

export interface Story {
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
  approvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}
