import type { Story } from "@mediapilot/domain";

export const editorialSourceTypes = [
  "RSS", "API", "WEBSITE", "YOUTUBE_CHANNEL", "MANUAL",
] as const;
export type EditorialSourceType = (typeof editorialSourceTypes)[number];
export const storySourceRoles = [
  "PRIMARY", "CORROBORATING", "CONTEXT", "CONTRADICTING",
] as const;
export type StorySourceRole = (typeof storySourceRoles)[number];
export const storyFactTypes = [
  "DATE", "NUMBER", "QUOTE", "CLAIM", "CONTEXT",
] as const;
export type StoryFactType = (typeof storyFactTypes)[number];
export type SourceItemSafetyDecision = "SAFE" | "BLOCKED";

interface MutationAuthority {
  workspaceId: string;
  actorId: string;
  correlationId: string;
}

export interface EditorialSource {
  id: string;
  workspaceId: string;
  name: string;
  sourceType: EditorialSourceType;
  baseUrl: string | null;
  language: string | null;
  trustScore: number;
  status: "ACTIVE";
  createdAt: Date;
}

export interface EditorialSourceItem {
  id: string;
  sourceId: string;
  externalId: string | null;
  canonicalUrl: string;
  title: string;
  publishedAt: Date | null;
  fetchedAt: Date;
  contentText: string;
  contentHash: string;
  safetyStatus: "PENDING" | SourceItemSafetyDecision;
}

export interface VerifiedStorySource {
  storyId: string;
  sourceItemId: string;
  role: StorySourceRole;
  claimNotes: string | null;
  verifiedAt: Date;
  verifiedBy: string;
  storyVersion: number;
}

export interface VerifiedStoryFact {
  id: string;
  storyId: string;
  statement: string;
  factType: StoryFactType;
  confidence: number;
  status: "VERIFIED";
  sourceRefs: readonly string[];
  createdAt: Date;
  verifiedAt: Date;
  verifiedBy: string;
  storyVersion: number;
  factsVersion: number;
}

export interface CreateEditorialSourceInput extends MutationAuthority {
  id: string;
  name: string;
  sourceType: EditorialSourceType;
  baseUrl: string | null;
  language: string | null;
  trustScore: number;
}

export interface CreateEditorialSourceItemInput extends MutationAuthority {
  id: string;
  sourceId: string;
  externalId: string | null;
  canonicalUrl: string;
  title: string;
  publishedAt: Date | null;
  contentText: string;
  contentHash: string;
}

export interface DecideSourceItemSafetyInput extends MutationAuthority {
  sourceItemId: string;
  decision: SourceItemSafetyDecision;
}

export interface VerifyStorySourceInput extends MutationAuthority {
  storyId: string;
  sourceItemId: string;
  role: StorySourceRole;
  claimNotes: string | null;
  expectedStoryVersion: number;
}

export interface CreateVerifiedStoryFactInput extends MutationAuthority {
  id: string;
  storyId: string;
  statement: string;
  factType: StoryFactType;
  confidence: number;
  sourceRefs: readonly string[];
  expectedStoryVersion: number;
}

export interface MarkStoryReadyForReviewInput extends MutationAuthority {
  storyId: string;
  expectedStoryVersion: number;
}

export interface StartStoryResearchInput extends MutationAuthority {
  storyId: string;
  expectedStoryVersion: number;
}

export interface EditorialProvisioningRepository {
  createSource(input: CreateEditorialSourceInput): Promise<EditorialSource>;
  createSourceItem(input: CreateEditorialSourceItemInput): Promise<EditorialSourceItem>;
  decideSourceItemSafety(input: DecideSourceItemSafetyInput): Promise<EditorialSourceItem>;
  startStoryResearch(input: StartStoryResearchInput): Promise<Story>;
  verifyStorySource(input: VerifyStorySourceInput): Promise<VerifiedStorySource>;
  createVerifiedStoryFact(input: CreateVerifiedStoryFactInput): Promise<VerifiedStoryFact>;
  markStoryReadyForReview(input: MarkStoryReadyForReviewInput): Promise<Story>;
}
